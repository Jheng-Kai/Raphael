import asyncio
import base64
import contextlib
import hashlib
import json
import os
import random
import re
import subprocess
import sys
import threading

import httpx
import pytest

from raphael_core.agent.mcp_server import RaphaelMcp
from raphael_core.brain.settings import SettingsStore
from raphael_core.computer import file_tools, files_guest
from raphael_core.computer.logins import LoginVault
from raphael_core.computer.vm import GUEST, SHARED, LocalVm, Result
from raphael_core.computer.vm_tools import VmTools, vm_scope
from raphael_core.services.attachment_store import AttachmentStore, attachment_access
from raphael_core.worker.guards import FILE_ARGUMENT_CHARS, MAX_ARGUMENT_CHARS, argument_refusal, result_limit
from raphael_core.worker.loop import ToolOutcome, result_text

from .test_login_vault import Vault
from .test_vm import HELPER, Bridge, EmptyHub, Runtime, container


class GuestRuntime(Runtime):
    def __init__(self, root):
        super().__init__()
        self.folders = {GUEST: root / "workspace", SHARED: root / "team"}
        for folder in self.folders.values():
            folder.mkdir(parents=True)

    def host(self, path):
        for guest, folder in self.folders.items():
            if path == guest or path.startswith(guest + "/"):
                return str(folder) + path[len(guest):]
        raise AssertionError(f"Outside the test's computer: {path}")

    async def __call__(self, args, **kwargs):
        if args[:1] == ["--host"]:
            args = args[2:]
        if args[0] == "exec" and "-c" in args and args[args.index("-c") + 1].startswith(HELPER):
            self.calls.append((args, kwargs))
            request = json.loads(kwargs["input"])
            if request["action"] == "write" and request["path"].startswith("/home/cua/projects/"):
                return Result(0, json.dumps({"error": "EROFS"}))
            request.update(path=self.host(request["path"]), roots=[str(self.folders[root]) for root in request["roots"]])
            if "allowed" in request:
                request["allowed"] = [self.host(folder) for folder in request["allowed"]]
            if "refused" in request:
                request["refused"] = [self.host(folder) for folder in request["refused"]]
            if "inside" in request:
                request["inside"] = [self.host(folder) for folder in request["inside"]]
            return Result(0, json.dumps(files_guest.handle(request)))
        return await super().__call__(args, **kwargs)


@pytest.fixture
async def computer(tmp_path, conn):
    settings = SettingsStore(conn)
    settings.set("computer_vm_mode", "per-bot")
    runtime = GuestRuntime(tmp_path / "guest")
    vm = LocalVm(tmp_path / "data", settings=settings, runner=runtime, clock=lambda: 0)
    target = await vm.seat()
    runtime.raw = container(vm, target, runtime)
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path / "attachments"), bridge=Bridge)
    await hub.prepare()
    return hub, runtime


async def use(hub, name, *, turn=7, **arguments):
    tool = next(tool for tool in hub.offered() if tool.name == name)
    with vm_scope(("turn", 0, 1), turn_id=turn):
        return await hub.call(tool.key, arguments, approver="auto")


def workspace(runtime, name=""):
    return runtime.folders[GUEST] / name


def helper_calls(runtime, action=None):
    return [kwargs for args, kwargs in runtime.calls
            if "-c" in args and args[args.index("-c") + 1].startswith(HELPER)
            and (action is None or json.loads(kwargs["input"])["action"] == action)]


def checkpoints(runtime):
    return [kwargs for _, kwargs in runtime.calls if kwargs.get("input") and json.loads(kwargs["input"])["action"] == "checkpoint"]


async def test_write_file_makes_the_file_and_its_folders_and_sends_the_text_over_stdin(computer):
    hub, runtime = computer
    text = "".join(f"line {number}: {'x' * 60}\n" for number in range(700))
    result = await use(hub, "write_file", path="notes/plan.md", content=text)
    assert result.ok, result.text
    assert result.text == f"File created successfully at: {GUEST}/notes/plan.md (700 lines, {len(text):,} bytes)"
    assert workspace(runtime, "notes/plan.md").read_text(encoding="utf-8") == text
    write = helper_calls(runtime, "write")
    assert len(write) == 1 and text not in json.dumps([args for args, _ in runtime.calls if "-c" in args])
    exec_args = next(args for args, kwargs in runtime.calls if kwargs is write[0])
    assert exec_args[:2] == ["exec", "-i"], "the text goes over the command's stdin"


async def test_writing_over_a_file_this_run_has_not_read_is_refused_in_claude_codes_words(computer):
    hub, runtime = computer
    workspace(runtime, "report.txt").write_text("the owner's draft", encoding="utf-8")
    result = await use(hub, "write_file", path=f"{GUEST}/report.txt", content="replaced")
    assert not result.ok and result.kind == "not_read"
    assert result.text == "File has not been read yet. Read it first before writing to it."
    assert workspace(runtime, "report.txt").read_text(encoding="utf-8") == "the owner's draft"
    assert not helper_calls(runtime, "write") and not checkpoints(runtime)


async def test_a_file_this_run_wrote_can_be_written_again_but_not_by_another_run(computer):
    hub, runtime = computer
    assert (await use(hub, "write_file", path="a.txt", content="one\n")).ok
    again = await use(hub, "write_file", path="a.txt", content="two\nlines\n")
    assert again.ok and again.text == f"The file {GUEST}/a.txt has been overwritten (2 lines, 10 bytes)."
    other = await use(hub, "write_file", turn=8, path="a.txt", content="three\n")
    assert other.kind == "not_read", "a read in one turn is not a read in another"
    assert workspace(runtime, "a.txt").read_text(encoding="utf-8") == "two\nlines\n"


async def test_a_file_changed_since_this_run_saw_it_is_never_written_over(computer):
    hub, runtime = computer
    assert (await use(hub, "write_file", path="shared.md", content="mine\n")).ok
    workspace(runtime, "shared.md").write_text("a colleague's edit\n", encoding="utf-8")
    for name, arguments in (("write_file", {"content": "mine again\n"}),
                            ("edit_file", {"old_string": "mine", "new_string": "ours"})):
        result = await use(hub, name, path="shared.md", **arguments)
        assert not result.ok and result.kind == "changed_since_read", name
        assert result.text.startswith("File has been modified since read") and "Read it again" in result.text
    assert workspace(runtime, "shared.md").read_text(encoding="utf-8") == "a colleague's edit\n"


async def test_a_folder_or_a_link_is_not_written_as_a_file(computer, tmp_path):
    hub, runtime = computer
    workspace(runtime, "folder").mkdir()
    assert (await use(hub, "write_file", path="folder", content="x")).kind == "not_a_file"
    outside = tmp_path / "outside.txt"
    outside.write_text("the owner's file on the host", encoding="utf-8")
    try:
        os.symlink(outside, workspace(runtime, "link.txt"))
        os.symlink(tmp_path, workspace(runtime, "linked-folder"), target_is_directory=True)
    except OSError:
        pytest.skip("This host cannot make links")
    assert (await use(hub, "write_file", path="link.txt", content="x")).kind == "not_a_file"
    assert (await use(hub, "write_file", path="linked-folder/outside.txt", content="x")).kind == "link"
    assert outside.read_text(encoding="utf-8") == "the owner's file on the host"


async def written(hub, runtime, name, text):
    assert (await use(hub, "write_file", path=name, content=text)).ok
    return workspace(runtime, name)


async def test_edit_replaces_the_one_exact_string_and_shows_the_numbered_lines_around_it(computer):
    hub, runtime = computer
    path = await written(hub, runtime, "app.py", "".join(f"value_{number} = {number}\n" for number in range(1, 21)))
    result = await use(hub, "edit_file", path="app.py", old_string="value_10 = 10\n", new_string="value_10 = 'ten'\nvalue_10b = 10\n")
    assert result.ok, result.text
    assert path.read_text(encoding="utf-8").splitlines()[9:11] == ["value_10 = 'ten'", "value_10b = 10"]
    lines = result.text.splitlines()
    assert lines[0].startswith(f"The file {GUEST}/app.py has been updated.")
    assert lines[1:] == [f"{number:6}\t{text}" for number, text in [
        (6, "value_6 = 6"), (7, "value_7 = 7"), (8, "value_8 = 8"), (9, "value_9 = 9"), (10, "value_10 = 'ten'"),
        (11, "value_10b = 10"), (12, "value_11 = 11"), (13, "value_12 = 12"), (14, "value_13 = 13"), (15, "value_14 = 14"),
        (16, "value_15 = 15")]]
    assert (await use(hub, "edit_file", path="app.py", old_string="value_20 = 20", new_string="value_20 = 0")).ok


async def test_a_string_found_more_than_once_needs_more_context_or_replace_all(computer):
    hub, runtime = computer
    path = await written(hub, runtime, "list.txt", "todo\ndone\ntodo\ntodo\n")
    result = await use(hub, "edit_file", path="list.txt", old_string="todo", new_string="done")
    assert result.kind == "string_not_unique"
    assert result.text.startswith("Found 3 matches of the string to replace, but replace_all is false.")
    assert "provide more context to uniquely identify the instance" in result.text and result.text.endswith("String: todo")
    assert path.read_text(encoding="utf-8") == "todo\ndone\ntodo\ntodo\n"
    every = await use(hub, "edit_file", path="list.txt", old_string="todo", new_string="done", replace_all=True)
    assert every.ok and "3 occurrences were replaced" in every.text
    assert path.read_text(encoding="utf-8") == "done\ndone\ndone\ndone\n"


async def test_what_is_not_there_or_changes_nothing_is_refused(computer):
    hub, runtime = computer
    await written(hub, runtime, "a.txt", "alpha\n")
    missing = await use(hub, "edit_file", path="a.txt", old_string="beta", new_string="gamma")
    assert missing.kind == "string_not_found" and missing.text == "String to replace not found in file.\nString: beta"
    same = await use(hub, "edit_file", path="a.txt", old_string="alpha", new_string="alpha")
    assert same.kind == "no_change" and same.text == "No changes to make: old_string and new_string are exactly the same."
    long = await use(hub, "edit_file", path="a.txt", old_string="z" * 5000, new_string="y")
    assert long.kind == "string_not_found" and len(long.text) < 600, "a long old_string is shown in part"
    gone = await use(hub, "edit_file", path="b.txt", old_string="alpha", new_string="beta")
    assert gone.kind == "file_missing" and gone.text == "File does not exist. Names near it: a.txt."
    assert (await use(hub, "edit_file", path="a.txt", old_string="", new_string="x")).kind == "file_exists"
    made = await use(hub, "edit_file", path="new/c.txt", old_string="", new_string="made by an edit\n")
    assert made.ok and workspace(runtime, "new/c.txt").read_text(encoding="utf-8") == "made by an edit\n"


async def test_an_edit_without_a_read_in_this_run_is_refused(computer):
    hub, runtime = computer
    workspace(runtime, "notes.md").write_text("first\n", encoding="utf-8")
    result = await use(hub, "edit_file", path="notes.md", old_string="first", new_string="second")
    assert result.kind == "not_read" and result.text == "File has not been read yet. Read it first before writing to it."
    assert workspace(runtime, "notes.md").read_text(encoding="utf-8") == "first\n" and not checkpoints(runtime)


async def test_crlf_line_ends_and_a_byte_order_mark_are_kept(computer):
    hub, runtime = computer
    path = await written(hub, runtime, "win.txt", "﻿one\r\ntwo\r\nthree\r\n")
    result = await use(hub, "edit_file", path="win.txt", old_string="one\ntwo", new_string="one\n2")
    assert result.ok, result.text
    assert path.read_bytes() == b"\xef\xbb\xbfone\r\n2\r\nthree\r\n"


async def test_a_file_that_is_not_text_or_is_too_large_is_left_to_vm_exec(computer, monkeypatch):
    hub, runtime = computer
    await written(hub, runtime, "data.bin", "seed")
    workspace(runtime, "data.bin").write_bytes(b"\x89PNG\r\n\x1a\n\xff\xfe\x00")
    run = next(iter(hub.file_reads.runs))
    hub.file_reads.saw(run, f"{GUEST}/data.bin", hashlib.sha256(workspace(runtime, "data.bin").read_bytes()).hexdigest())
    assert (await use(hub, "edit_file", path="data.bin", old_string="PNG", new_string="JPG")).kind == "not_text"
    monkeypatch.setattr(file_tools, "MAX_EDIT_BYTES", 8)
    big = await use(hub, "edit_file", path="data.bin", old_string="PNG", new_string="JPG")
    assert big.kind == "too_large" and big.text.startswith("This file is 11 bytes")


async def test_each_change_takes_the_runs_checkpoint_before_it_writes(computer):
    hub, runtime = computer
    await written(hub, runtime, "a.txt", "one\n")
    assert (await use(hub, "edit_file", path="a.txt", old_string="one", new_string="two")).ok
    order = [json.loads(kwargs["input"])["action"] for _, kwargs in runtime.calls if kwargs.get("input")]
    assert order == ["read", "checkpoint", "write", "read", "write"]


async def test_the_file_tools_are_listed_whole_without_the_outward_sentence(computer):
    hub, _ = computer
    tools = {tool.name: tool for tool in hub.offered()}
    for name in ("write_file", "edit_file"):
        tool = tools[name]
        assert tool.server == "computer" and tool.whole and tool.pinned and tool.deferred
        assert tool.description == "Isolated Docker computer. " + file_tools.DEFINITIONS[name]["description"]
        assert "Claude Code" in tool.description and "read_file" in tool.description
    assert hub.kind_of("computer", "write_file") == hub.kind_of("computer", "edit_file") == "write"
    history = tools["file_history"]
    assert history.tier.name == "T0" and history.whole and history.pinned and history.deferred
    assert history.description == "Isolated Docker computer. " + file_tools.DEFINITIONS["file_history"]["description"]
    assert all(word in history.description.lower() for word in ("undo", "revert", "put back", "remove", "workspace", "team folder"))
    schema = history.schema
    assert schema["properties"]["action"]["enum"] == ["list", "show", "restore"]
    assert set(schema["properties"]) == {"action", "checkpoint", "path", "paths"}
    assert hub.kind_of("computer", "file_history") == "write"


async def test_file_history_is_offered_to_the_cli_computer_server(computer):
    hub, _ = computer
    from raphael_core.background.snapshot import take_snapshot
    snapshot = take_snapshot(hub)
    async with RaphaelMcp(lambda: snapshot.definitions, lambda *_: ToolOutcome(True)) as server, httpx.AsyncClient() as client:
        answer = (await client.post(server.computer_url, headers={"Authorization": "Bearer " + server.token},
                                    json={"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}})).json()
    assert {tool["name"] for tool in answer["result"]["tools"]} == {"computer__vm_exec", "computer__computer_status"}
    [history], _ = snapshot.find("computer__file_history")
    assert history["function"]["parameters"] == snapshot.pool.by_alias["computer__file_history"].schema


async def test_file_history_lists_shows_and_restores_with_an_undo_checkpoint(computer, tmp_path):
    from raphael_core.computer.checkpoints import CheckpointStore
    hub, runtime = computer
    file = workspace(runtime, "note.txt")
    file.write_text("before\n")
    store = CheckpointStore(tmp_path / "checkpoints", list(runtime.folders.values()))
    calls = []

    def host_path(path):
        for guest, root in runtime.folders.items():
            if path.startswith(guest + "/"):
                return str(root / path[len(guest) + 1:])
        return path

    def guest_path_for(path):
        for guest, root in runtime.folders.items():
            try:
                return guest + "/" + os.path.relpath(path, root).replace("\\", "/")
            except ValueError:
                pass
        return path

    async def checkpoint(target, action, **metadata):
        calls.append(action)
        store.ago, store.ended = {"turn-1": [[3600.0, 0.0]], **metadata.get("ago", {})}, None
        if action == "begin":
            return store.begin(member=metadata["member"], turn=metadata["turn"], run=metadata["run"])
        if action == "list":
            result = store.list(member=metadata["member"])
            for item in result:
                for changed in item["files"]:
                    changed["path"] = guest_path_for(changed["path"])
            return result
        if action == "show":
            return store.show(metadata["id"], member=metadata["member"], path=host_path(metadata["path"]))
        if action == "restore":
            paths = metadata.get("paths")
            result = store.restore(metadata["id"], member=metadata["member"],
                                   paths=[host_path(path) for path in paths] if paths is not None else None)
            result["restored"] = [guest_path_for(path) for path in result["restored"]]
            result["skipped"] = [guest_path_for(path) for path in result["skipped"]]
            result["reasons"] = {guest_path_for(path): reason for path, reason in result["reasons"].items()}
            return result
        raise AssertionError(action)

    hub.vm.checkpoint = checkpoint
    original = store.begin(member=0, turn=1, run="turn-1")
    file.write_text("changed\n")
    store.list(member=0)
    list_result = await use(hub, "file_history", turn=7, action="list")
    assert list_result.ok, (list_result.kind, list_result.text)
    listed = json.loads(list_result.text)
    assert listed[0]["id"] == original and listed[0]["restored"] is False
    assert listed[0]["when"].endswith("+00:00") and listed[0]["files"][0]["path"] == GUEST + "/note.txt"
    shown = json.loads((await use(hub, "file_history", turn=7, action="show", checkpoint=original,
                                  path="note.txt")).text)
    assert shown["is_text"] is True and shown["text"].replace("\r\n", "\n") == "before\n"
    restored = json.loads((await use(hub, "file_history", turn=7, action="restore", checkpoint=original)).text)
    assert restored["restored"] == [GUEST + "/note.txt"] and file.read_text().replace("\r\n", "\n") == "before\n"
    undo = store.list(member=0)[0]["id"]
    assert undo != original and "begin" in calls
    assert (await use(hub, "file_history", turn=8, action="restore", checkpoint=undo)).ok
    assert file.read_text().replace("\r\n", "\n") == "changed\n"


async def test_undoing_all_of_a_time_others_worked_in_asks_for_the_files_by_name(computer):
    hub, _ = computer

    async def checkpoint(target, action, **metadata):
        if action == "list":
            return [{"id": "0" * 32, "turn": 7, "created": 0, "state": "ready", "others": True, "files": []}]
        return {"refused": "others_worked"} if action == "restore" else None

    hub.vm.checkpoint = checkpoint
    assert json.loads((await use(hub, "file_history", action="list")).text)[0]["others_worked_meanwhile"] is True
    refused = await use(hub, "file_history", action="restore", checkpoint="0" * 32)
    assert not refused.ok and refused.kind == "others_worked" and "with paths" in refused.text


async def test_file_history_refuses_while_the_owner_holds_control(computer):
    hub, _ = computer
    target = hub.vm.target(0)
    hub.vm.held.add(target.key)
    result = await use(hub, "file_history", action="list")
    assert result.ok and result.kind == "waiting_for_owner"


def test_a_whole_file_is_taken_for_write_file_but_not_a_long_command_and_a_refusal_says_the_size_and_the_limit():
    text = "x" * 60_000
    assert argument_refusal("computer__write_file", {"path": "a", "content": text}) is None
    assert argument_refusal("computer__edit_file", {"path": "a", "old_string": "y", "new_string": text}) is None
    command = argument_refusal("computer__vm_exec", {"command": text})
    assert "60,015 characters" in command and f"(limit: {MAX_ARGUMENT_CHARS:,})" in command
    whole = argument_refusal("computer__write_file", {"path": "a", "content": "x" * 250_000})
    assert f"(limit: {FILE_ARGUMENT_CHARS:,})" in whole and "several parts" in whole


async def test_a_cli_brain_sends_a_whole_file_through_the_computer_server():
    called = []

    async def execute(identifier, name, args):
        called.append((name, len(args.get("content", args.get("command", "")))))
        return ToolOutcome(True)
    definitions = [{"function": {"name": name, "parameters": {"type": "object"}}}
                   for name in ("computer__write_file", "computer__vm_exec")]
    async with RaphaelMcp(lambda: definitions, execute) as server, httpx.AsyncClient() as client:
        headers = {"Authorization": "Bearer " + server.token}
        for name, arguments in (("computer__write_file", {"path": "a", "content": "x" * 60_000}),
                                ("computer__vm_exec", {"command": "x" * 60_000})):
            packet = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": arguments}}
            answer = (await client.post(server.computer_url, headers=headers, json=packet)).json()
            assert answer["result"]["isError"] is False
    assert called == [("computer__write_file", 60_000), ("computer__vm_exec", 60_000)], "the host judges the size"


async def test_a_file_read_in_part_is_not_written_whole_until_the_rest_was_shown(computer):
    hub, runtime = computer
    path = workspace(runtime, "big.py")
    path.write_text("".join(f"line {number}\n" for number in range(1, 5001)), encoding="utf-8")
    before = path.read_bytes()
    assert (await use(hub, "read_file", path="big.py", limit=10)).ok
    refused = await use(hub, "write_file", path="big.py", content="line 1\n")
    assert refused.kind == "partly_read" and "line 11 of 5,000" in refused.text and "offset 11" in refused.text
    assert (await use(hub, "read_file", path="big.py", offset=9000)).ok
    assert (await use(hub, "write_file", path="big.py", content="line 1\n")).kind == "partly_read"
    for offset in (4001, 11, 2011):
        assert path.read_bytes() == before and not helper_calls(runtime, "write") and not checkpoints(runtime)
        assert (await use(hub, "read_file", path="big.py", offset=offset)).ok
    assert (await use(hub, "write_file", path="big.py", content="line 1\n")).ok
    assert path.read_text(encoding="utf-8") == "line 1\n"


async def test_an_edit_after_a_read_in_part_does_not_stand_for_a_read_of_the_whole(computer):
    hub, runtime = computer
    path = workspace(runtime, "big.py")
    path.write_text("".join(f"line {number}\n" for number in range(1, 101)), encoding="utf-8")
    assert (await use(hub, "read_file", path="big.py", limit=10)).ok
    assert (await use(hub, "edit_file", path="big.py", old_string="line 5\n", new_string="line 5\nadded\nadded too\n")).ok
    refused = await use(hub, "write_file", path="big.py", content="line 1\n")
    assert refused.kind == "partly_read" and "line 13 of 102" in refused.text
    assert (await use(hub, "read_file", path="big.py", offset=13)).ok
    assert (await use(hub, "write_file", path="big.py", content="line 1\n")).ok


@pytest.mark.parametrize("old, new, replace_all, unread", [
    ("line 3\n", "line 3 changed\n", False, None), ("line 2\nline 3\n", "", False, None),
    ("line", "row", True, None), ("line ", "new\nline ", True, None)])
async def test_lines_already_shown_stay_shown_where_an_edit_moves_them(computer, old, new, replace_all, unread):
    hub, runtime = computer
    workspace(runtime, "small.txt").write_text("".join(f"line {number}\n" for number in range(1, 10)), encoding="utf-8")
    assert (await use(hub, "read_file", path="small.txt", limit=5)).ok
    assert (await use(hub, "read_file", path="small.txt", offset=6)).ok
    assert (await use(hub, "edit_file", path="small.txt", old_string=old, new_string=new, replace_all=replace_all)).ok
    written_again = await use(hub, "write_file", path="small.txt", content="all of it\n")
    assert written_again.ok is (unread is None), written_again.text


async def test_a_line_that_a_read_cut_short_is_not_lost_to_a_whole_write(computer):
    hub, runtime = computer
    path = workspace(runtime, "notes.md")
    path.write_text("title\n" + "x" * 2500 + "\nend\n", encoding="utf-8")
    assert (await use(hub, "read_file", path="notes.md")).ok
    refused = await use(hub, "write_file", path="notes.md", content="title\n" + "x" * 2000 + "\nend\n")
    assert refused.kind == "partly_read" and "line 2 of this file whole" in refused.text and "edit_file" in refused.text
    assert (await use(hub, "edit_file", path="notes.md", old_string="end", new_string="the end")).ok
    path.unlink()
    assert (await use(hub, "write_file", path="notes.md", content="title\n")).ok


def test_a_line_with_something_withheld_counts_as_not_shown():
    files = file_tools.Files(None, None, file_tools.FileReads(), None, None, redact=lambda text: text.replace("abc123", "[private]"))
    _, part = files._text(b"one\nkey = abc123\nthree\n", {"size": 23, "total_lines": 3}, 1, None)
    assert part.unread() == (2, file_tools.NOT_SHOWN)


async def test_two_writes_from_the_same_read_never_both_land(tmp_path, monkeypatch):
    path = tmp_path / "shared.py"
    path.write_text("one\ntwo\n", encoding="utf-8")
    seen = hashlib.sha256(path.read_bytes()).hexdigest()
    digest_of, gate = files_guest.digest_of, threading.Barrier(2)

    def slow(*arguments):
        with contextlib.suppress(threading.BrokenBarrierError):
            gate.wait(0.5)
        return digest_of(*arguments)

    monkeypatch.setattr(files_guest, "digest_of", slow)
    answers = await asyncio.gather(*(asyncio.to_thread(files_guest.handle, {
        "action": "write", "path": path.as_posix(), "roots": [tmp_path.as_posix()], "expected": seen,
        "data": base64.b64encode(text).decode()}) for text in (b"ONE\ntwo\n", b"one\nTWO\n")))
    assert sorted(answer.get("error", "") for answer in answers) == ["", "changed"]


@pytest.mark.skipif(not files_guest.SAFE, reason="the computer's own helper runs on Linux")
def test_the_write_lock_is_the_folders_and_ends_with_the_write(tmp_path):
    folder, _ = files_guest.locate(str(tmp_path / "a.txt"), [str(tmp_path)])
    other, _ = files_guest.locate(str(tmp_path / "a.txt"), [str(tmp_path)])
    import fcntl
    try:
        with files_guest.alone(folder, str(tmp_path / "a.txt")):
            with pytest.raises(BlockingIOError):
                fcntl.flock(other.ref, fcntl.LOCK_EX | fcntl.LOCK_NB)
        folder.close()
        with files_guest.alone(other, str(tmp_path / "a.txt")):
            pass
    finally:
        folder.close()
        other.close()


HELD = '''
import fcntl, os, sys, time
folder = os.open(sys.argv[1], os.O_RDONLY)
fcntl.flock(folder, fcntl.LOCK_EX)
print("held", flush=True)
time.sleep(60)
'''


@pytest.mark.skipif(not files_guest.SAFE, reason="the computer's own helper runs on Linux")
def test_a_file_another_helper_is_writing_is_refused_and_left_as_it_is(tmp_path, monkeypatch):
    path = tmp_path / "shared.py"
    path.write_text("one\n", encoding="utf-8")
    monkeypatch.setattr(files_guest, "ALONE_SECONDS", 0.1)
    request = {"action": "write", "path": path.as_posix(), "roots": [tmp_path.as_posix()], "data": base64.b64encode(b"two\n").decode(),
               "expected": hashlib.sha256(path.read_bytes()).hexdigest()}
    with subprocess.Popen([sys.executable, "-c", HELD, str(tmp_path)], stdout=subprocess.PIPE, text=True) as other:
        try:
            assert other.stdout.readline() == "held\n"
            assert files_guest.handle(request)["error"] == "busy"
            assert path.read_text(encoding="utf-8") == "one\n" and os.listdir(tmp_path) == ["shared.py"]
        finally:
            other.kill()
    assert "error" not in files_guest.handle(request) and path.read_text(encoding="utf-8") == "two\n"


def test_a_save_made_while_the_new_content_was_being_written_is_kept(tmp_path, monkeypatch):
    path = tmp_path / "notes.txt"
    path.write_text("read\n", encoding="utf-8")
    seen, fsync = hashlib.sha256(path.read_bytes()).hexdigest(), os.fsync

    def saved_meanwhile(descriptor):
        fsync(descriptor)
        path.write_text("the owner's\n", encoding="utf-8")

    monkeypatch.setattr(files_guest.os, "fsync", saved_meanwhile)
    answer = files_guest.handle({"action": "write", "path": path.as_posix(), "roots": [tmp_path.as_posix()], "expected": seen,
                                 "data": base64.b64encode(b"the member's\n").decode()})
    assert answer["error"] == "changed" and path.read_text(encoding="utf-8") == "the owner's\n"
    assert os.listdir(tmp_path) == ["notes.txt"]


async def test_an_edit_of_one_line_into_several_keeps_the_files_crlf(computer):
    hub, runtime = computer
    path = await written(hub, runtime, "windows.txt", "one\r\ntwo\r\n")
    assert (await use(hub, "edit_file", path="windows.txt", old_string="one", new_string="one\ninserted")).ok
    assert path.read_bytes() == b"one\r\ninserted\r\ntwo\r\n"
    mixed = await written(hub, runtime, "mixed.txt", "one\r\ntwo\nthree\n")
    assert (await use(hub, "edit_file", path="mixed.txt", old_string="three", new_string="three\nfour")).ok
    assert mixed.read_bytes() == b"one\r\ntwo\nthree\nfour\n"


async def test_only_the_lines_that_reach_the_member_count_as_read(computer, conn, tmp_path):
    hub, runtime = computer
    store = AttachmentStore(tmp_path / "kept", conn)
    path = workspace(runtime, "long.txt")
    path.write_text("a long but ordinary line here\n" * 1510 + "END-SENTINEL\n", encoding="utf-8")
    read = await use(hub, "read_file", path="long.txt")
    with attachment_access("conversation:1", 12, store=store):
        shown = result_text("read_file", ToolOutcome(True, content=read.text, effect_tool="read_file"), call_id="call")
    assert "END-SENTINEL" not in shown and "Full result in attachment" not in shown and "cut_short" not in shown
    refused = await use(hub, "write_file", path="long.txt", content="short\n")
    assert refused.kind == "partly_read"
    [offset] = re.findall(r"offset (\d+)", refused.text)
    assert f"offset {offset}" in read.text
    rest = await use(hub, "read_file", path="long.txt", offset=int(offset))
    assert "END-SENTINEL" in rest.text
    assert (await use(hub, "write_file", path="long.txt", content="short\n")).ok


async def test_a_small_models_read_is_cut_at_whole_lines_to_what_its_window_takes(computer):
    hub, runtime = computer
    workspace(runtime, "long.txt").write_text("".join(f"line {number} of the file\n" for number in range(1, 1501)), encoding="utf-8")
    tool = next(tool for tool in hub.offered() if tool.name == "read_file")
    with vm_scope(("turn", 0, 1), turn_id=7, window=16_000):
        read = await hub.call(tool.key, {"path": "long.txt"}, approver="auto")
    assert len(read.text) < result_limit("read_file", 16_000) < len(workspace(runtime, "long.txt").read_text(encoding="utf-8"))
    assert (await use(hub, "write_file", path="long.txt", content="short\n")).kind == "partly_read"


async def test_a_line_whose_saved_key_was_withheld_is_not_lost_to_a_whole_write(computer):
    hub, runtime = computer
    value = "-".join(("made", "up", "value", "2468"))
    hub.logins = LoginVault(Vault())
    hub.logins.values[0] = {value}
    path = workspace(runtime, "settings.ini")
    path.write_text(f"one\nkey = {value}\nthree\n", encoding="utf-8")
    read = await use(hub, "read_file", path="settings.ini")
    assert read.ok and value not in read.text and "key = [private]" in read.text
    refused = await use(hub, "write_file", path="settings.ini", content="one\nkey = [private]\nthree\n")
    assert refused.kind == "partly_read" and value in path.read_text(encoding="utf-8")
    assert (await use(hub, "edit_file", path="settings.ini", old_string="three", new_string="four")).ok
    assert path.read_text(encoding="utf-8") == f"one\nkey = {value}\nfour\n"


async def test_a_pdf_or_a_picture_that_was_looked_at_is_not_replaced_by_text(computer, monkeypatch):
    from raphael_core.services import pdf
    hub, runtime = computer
    path = workspace(runtime, "report.pdf")
    path.write_bytes(b"%PDF-1.7\n" + b"x" * 64)
    monkeypatch.setattr(pdf, "page_texts", lambda data: (2, [(1, "one"), (2, "two")], []))
    for pages in ("99", "1", "1-2"):
        await use(hub, "read_file", path="report.pdf", pages=pages)
        refused = await use(hub, "write_file", path="report.pdf", content="cut")
        assert not refused.ok and refused.kind == "not_text", pages
    assert path.read_bytes().startswith(b"%PDF-1.7")


async def test_an_edit_that_names_a_bare_line_end_keeps_the_files_crlf(computer):
    hub, runtime = computer
    path = await written(hub, runtime, "windows.txt", "a\r\nb")
    assert (await use(hub, "edit_file", path="windows.txt", old_string="\nb", new_string="\nc")).ok
    assert path.read_bytes() == b"a\r\nc"
    same = await use(hub, "edit_file", path="windows.txt", old_string="a\nc", new_string="a\r\nc")
    assert not same.ok and path.read_bytes() == b"a\r\nc"


async def test_a_first_line_too_long_for_the_reply_is_cut_and_counts_as_not_shown(computer):
    hub, runtime = computer
    path = workspace(runtime, "odd.txt")
    path.write_text("\x01" * 1992 + "NEVERSAW\n" + ("x" * 99 + "\n") * 1150, encoding="utf-8")
    tool = next(tool for tool in hub.offered() if tool.name == "read_file")
    with vm_scope(("turn", 0, 1), turn_id=7, window=16_000):
        for arguments in ({"limit": 1}, *({"offset": offset, "limit": 50} for offset in range(2, 1152, 50))):
            read = await hub.call(tool.key, {"path": "odd.txt", **arguments}, approver="auto")
            assert read.ok and "NEVERSAW" not in read.text
            assert len(json.dumps(read.text, ensure_ascii=False)) < result_limit("read_file", 16_000)
    refused = await use(hub, "write_file", path="odd.txt", content="short\n")
    assert refused.kind == "partly_read" and "line 1 of this file whole" in refused.text


@pytest.mark.skipif(os.name == "nt", reason="a path this long is one of the Linux computer")
async def test_lines_an_edits_reply_had_no_room_for_do_not_count_as_shown(computer):
    hub, runtime = computer
    path = "dir/" * 180 + "f"
    file = workspace(runtime, path)
    file.parent.mkdir(parents=True)
    file.write_text("a\n" + ("y" * 2150 + "\n") * 3 + "SENTINEL\n", encoding="utf-8")
    edit = next(tool for tool in hub.offered() if tool.name == "edit_file")
    assert (await use(hub, "read_file", path=path, limit=1)).ok
    with vm_scope(("turn", 0, 1), turn_id=7, window=16_000):
        assert (await hub.call(edit.key, {"path": path, "old_string": "a", "new_string": "A"}, approver="auto")).ok
    assert (await use(hub, "write_file", path=path, content="short\n")).kind == "partly_read"


async def test_a_piece_of_a_saved_key_withheld_at_the_end_of_a_read_counts_as_not_shown(computer):
    hub, runtime = computer
    hub.logins = LoginVault(Vault())
    hub.logins.values[0] = {"ABCDEFGH" + "abcdefgh"}
    path = workspace(runtime, "settings.ini")
    path.write_text("key=ABCDEFGH\n", encoding="utf-8")
    read = await use(hub, "read_file", path="settings.ini")
    assert "[private]" in read.text
    assert (await use(hub, "write_file", path="settings.ini", content="key=[private]\n")).kind == "partly_read"
    assert path.read_text(encoding="utf-8") == "key=ABCDEFGH\n"


async def test_a_pdf_made_of_plain_letters_is_not_edited_as_text(computer, monkeypatch):
    from raphael_core.services import pdf
    hub, runtime = computer
    path = workspace(runtime, "report.pdf")
    path.write_bytes(b"%PDF-1.7\r% ABCD\r")
    monkeypatch.setattr(pdf, "page_texts", lambda data: (2, [(1, "one"), (2, "two")], []))
    await use(hub, "read_file", path="report.pdf", pages="99")
    assert (await use(hub, "edit_file", path="report.pdf", old_string="ABCD", new_string="EFGH")).kind == "not_text"
    assert (await use(hub, "write_file", path="report.pdf", content="cut")).kind == "not_text"
    assert path.read_bytes() == b"%PDF-1.7\r% ABCD\r"


async def test_an_edit_across_lines_of_a_mixed_file_keeps_the_line_ends_it_matched(computer):
    hub, runtime = computer
    path = await written(hub, runtime, "mixed.txt", "a\r\nb\nc")
    same = await use(hub, "edit_file", path="mixed.txt", old_string="a\nb", new_string="a\r\nb")
    assert same.kind == "no_change"
    assert (await use(hub, "edit_file", path="mixed.txt", old_string="a\nb", new_string="A\nB")).ok
    assert path.read_bytes() == b"A\r\nB\nc"


async def test_many_replacements_move_what_was_shown_and_a_later_read_fills_the_rest(computer):
    hub, runtime = computer
    path = workspace(runtime, "small.txt")
    path.write_text("".join(f"line {number}\n" for number in range(1, 10)), encoding="utf-8")
    assert (await use(hub, "read_file", path="small.txt", limit=8)).ok
    assert (await use(hub, "edit_file", path="small.txt", old_string="line ", new_string="new\nline ", replace_all=True)).ok
    refused = await use(hub, "write_file", path="small.txt", content="short\n")
    assert refused.kind == "partly_read" and "line 17 of 18" in refused.text
    assert (await use(hub, "read_file", path="small.txt", offset=17)).ok
    assert (await use(hub, "write_file", path="small.txt", content="short\n")).ok


async def test_a_long_line_made_short_is_seen_once_the_file_is_read_again(computer):
    hub, runtime = computer
    path = workspace(runtime, "notes.md")
    path.write_text("start\n" + "a" * 2500 + "\nend\n", encoding="utf-8")
    assert (await use(hub, "read_file", path="notes.md")).ok
    assert (await use(hub, "edit_file", path="notes.md", old_string="a" * 2500, new_string="short")).ok
    assert (await use(hub, "read_file", path="notes.md")).ok
    assert (await use(hub, "write_file", path="notes.md", content="start\n")).ok


def seen_by_brute_force(text, shown, hidden, old, new, every):
    marks, at, output = [], 0, []
    for number, line in enumerate(text.splitlines(keepends=True), 1):
        marks += [number in shown and number not in hidden] * len(line)
    while (found := text.find(old, at)) != -1:
        output += [(character, seen) for character, seen in zip(text[at:found], marks[at:found])] + [(character, True) for character in new]
        at = found + len(old)
        if not every:
            break
    output += list(zip(text[at:], marks[at:]))
    lines, whole = [], True
    for character, seen in output:
        whole = whole and seen
        if character == "\n":
            lines.append(whole)
            whole = True
    return [number for number, seen in enumerate(lines, 1) if not seen]


def test_what_counts_as_shown_after_an_edit_is_never_more_than_what_was_shown():
    chance = random.Random(7)
    for _ in range(3_000):
        total = chance.randint(1, 12)
        text = "".join(chance.choice(("ab", "a", "b", "ba", "")) + "\n" for _ in range(total))
        old, new = (chance.choice(("a", "b", "ab", "a\n", "\n", "b\na", "\n\n")) for _ in range(2))
        if old == new or old not in text:
            continue
        every = chance.random() < 0.5
        shown = {number for number in range(1, total + 1) if chance.random() < 0.7}
        hidden = {number for number in shown if chance.random() < 0.1}
        part = file_tools.Part(total).joined(file_tools.Part(total, tuple((number, number) for number in sorted(shown)), frozenset(hidden)))
        changed = text.replace(old, new) if every else text.replace(old, new, 1)
        if not changed.endswith("\n"):
            continue
        after = part.edited(changed, file_tools.edited_spans(text, old, new, every), None)
        for number in seen_by_brute_force(text, shown, hidden, old, new, every):
            assert not after.showed(number), (text, shown, hidden, old, new, every, number)


async def test_an_edit_that_breaks_the_code_says_so_in_its_own_result_and_is_still_made(computer):
    hub, runtime = computer
    path = await written(hub, runtime, "app.py", "def total(items):\n    return sum(items)\n")
    result = await use(hub, "edit_file", path="app.py", old_string="sum(items)", new_string="sum(items")
    assert result.ok and path.read_text(encoding="utf-8") == "def total(items):\n    return sum(items\n"
    assert result.text.splitlines()[-1] == ("Syntax check (Python 3.12): the file now has an error at line 2: '(' was never "
                                            "closed. It had none before this change; fix it before you go on.")
    fixed = await use(hub, "edit_file", path="app.py", old_string="sum(items", new_string="sum(items)")
    assert fixed.ok and "Syntax check" not in fixed.text


async def test_a_whole_write_is_checked_against_the_file_it_replaces_and_reads_it_only_then(computer):
    hub, runtime = computer
    await written(hub, runtime, "app.js", "function f() {\n  return 1;\n}\n")
    reads = len(helper_calls(runtime, "read"))
    assert "Syntax check" not in (await use(hub, "write_file", path="app.js", content="function f() {\n  return 2;\n}\n")).text
    assert len(helper_calls(runtime, "read")) == reads + 1
    broken = await use(hub, "write_file", path="app.js", content="function f() {\n  return 3;\n")
    assert broken.ok and workspace(runtime, "app.js").read_text(encoding="utf-8") == "function f() {\n  return 3;\n"
    assert broken.text.endswith("Syntax check (brackets, strings and comments only): the file now has an error at line 1: "
                                "the '{' here is never closed. It had none before this change; fix it before you go on.")
    assert len(helper_calls(runtime, "read")) == reads + 3


async def test_an_error_the_file_already_had_and_a_document_are_not_told(computer):
    hub, runtime = computer
    new = await use(hub, "write_file", path="old.py", content="x = (\n")
    assert new.text.endswith("Syntax check (Python 3.12): the file has an error at line 1: '(' was never closed. "
                             "Fix it before you go on.")
    assert "Syntax check" not in (await use(hub, "write_file", path="old.py", content="y = (\n")).text
    assert "Syntax check" not in (await use(hub, "edit_file", path="old.py", old_string="y", new_string="z")).text
    for name in ("notes.md", "plan.txt"):
        assert "Syntax check" not in (await use(hub, "write_file", path=name, content="(unfinished { thought\n")).text
