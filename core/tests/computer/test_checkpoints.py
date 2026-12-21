import errno
import hashlib
import json
import os
import stat
import tempfile
import time
from pathlib import Path

import pytest

from raphael_core.computer import checkpoints, files_guest
from raphael_core.computer.checkpoints import CheckpointStore
from .test_vm import desktop, Bridge, EmptyHub


in_the_computer = pytest.mark.skipif(os.name == "nt", reason="the store runs in the Linux computer; Windows keeps no time a file was put in place")


@pytest.fixture(autouse=True)
def exact_ends(monkeypatch):
    monkeypatch.setattr(checkpoints, "END_SLACK", 0)


async def test_workspace_commands_take_the_guest_checkpoint_path(desktop, tmp_path):
    from raphael_core.computer.vm_tools import VmTools, vm_scope
    from raphael_core.services.attachment_store import AttachmentStore
    vm, target, runtime = desktop
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=Bridge)
    await hub.prepare()
    tool = next(item for item in hub.offered() if item.name == "vm_exec")
    with vm_scope(("turn", 0, 7), turn_id=7):
        assert (await hub.call(tool.key, {"command": "echo changed > report.txt"}, approver="auto")).ok
    commands = [args[-1] for args, _ in runtime.calls if "-lc" in args]
    assert commands and commands[0] == "cd /home/cua/workspace && echo changed > report.txt"
    assert any(b"class CheckpointStore" in (kwargs.get("input") or b"") for _, kwargs in runtime.calls)


async def test_checkpoint_internals_do_not_shorten_the_members_command_budget(desktop, tmp_path):
    from raphael_core.computer.vm_tools import VmTools, vm_scope
    from raphael_core.services.attachment_store import AttachmentStore
    vm, _, _ = desktop
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=Bridge)
    await hub.prepare()
    tool = next(item for item in hub.offered() if item.name == "vm_exec")
    with vm_scope(("turn", 0, 7), turn_id=7):
        result = await hub.call(tool.key, {"command": "true #" + "x" * 15000}, approver="auto")
    assert result.ok


def test_a_read_only_operation_leaves_no_checkpoint_and_changes_can_be_reviewed_and_restored(tmp_path):
    work, team, archive = (tmp_path / name for name in ("workspace", "team", "archive"))
    work.mkdir(); team.mkdir()
    file = work / "report.txt"
    file.write_text("before")
    store = CheckpointStore(archive, [work, team])
    ticket = store.begin(member=2, turn=7, run="turn-7")
    assert store.list(member=2) == []
    file.write_text("after")
    (team / "new.txt").write_text("new")
    checkpoint = ticket
    store = ended(store, "turn-7")
    view = store.list(member=2)[0]
    assert view["id"] == checkpoint and len(view["files"]) == 2 and "before" in view["files"][0]["diff"]
    result = store.restore(checkpoint, member=2)
    assert len(result["restored"]) == 2 and file.read_text() == "before" and not (team / "new.txt").exists()


def test_each_changed_file_says_whether_it_is_new_gone_or_changed_and_counts_only_lines_it_could_compare(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    (root / "edit.txt").write_text("one\ntwo\nthree\n")
    (root / "gone.txt").write_text("old\n")
    (root / "same-bytes.bin").write_bytes(b"\0\1\2")
    store = CheckpointStore(tmp_path / "archive", [root])
    store.begin(member=2, turn=7)
    (root / "edit.txt").write_text("one\nTWO\nthree\nfour\n")
    (root / "gone.txt").unlink()
    (root / "new.txt").write_text("a\nb\n")
    (root / "same-bytes.bin").write_bytes(b"\0\1\2\3")
    (root / "picture.png").write_bytes(b"\x89PNG\0\0")
    files = {Path(file["path"]).name: file for file in store.list(member=2)[0]["files"]}
    assert (files["edit.txt"]["change"], files["edit.txt"]["added"], files["edit.txt"]["removed"]) == ("changed", 2, 1)
    assert (files["gone.txt"]["change"], files["gone.txt"]["added"], files["gone.txt"]["removed"]) == ("removed", 0, 1)
    assert (files["new.txt"]["change"], files["new.txt"]["added"], files["new.txt"]["removed"]) == ("added", 2, 0)
    for name, change in (("same-bytes.bin", "changed"), ("picture.png", "added")):
        assert (files[name]["change"], files[name]["added"], files[name]["removed"], files[name]["diff"]) == (change, None, None, "")


def test_a_long_change_is_counted_whole_while_only_its_first_part_is_kept_to_read(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    (root / "log.txt").write_text("")
    store = CheckpointStore(tmp_path / "archive", [root])
    store.begin(member=2, turn=7)
    (root / "log.txt").write_text("".join(f"line number {number}\n" for number in range(3000)))
    file = store.list(member=2)[0]["files"][0]
    assert len(file["diff"]) == 12000 and file["added"] == 3000 and file["removed"] == 0


def test_more_than_twenty_files_still_list_each_one_with_a_plain_kind(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    store.begin(member=2, turn=7)
    for number in range(53):
        (root / f"file-{number:02d}.txt").write_text("text\n")
    files = store.list(member=2)[0]["files"]
    assert len(files) == 53 and {file["change"] for file in files} == {"added"}
    assert sum(file["added"] is None for file in files) == 33 and all(file["diff"] == "" for file in files if file["added"] is None)


def test_restore_preserves_later_owner_changes_and_refuses_another_member(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    file = root / "a.txt"; file.write_text("original")
    store = CheckpointStore(tmp_path / "archive", [root])
    ticket = store.begin(member=2, turn=7)
    file.write_text("member")
    checkpoint = ticket
    store.list(member=2)
    file.write_text("owner later")
    assert store.restore(checkpoint, member=2)["skipped"] == [str(file)]
    assert file.read_text() == "owner later"
    import pytest
    with pytest.raises(ValueError):
        store.restore(checkpoint, member=3)


def test_member_history_lists_checkpoint_metadata_and_show_returns_text_without_binary_bytes(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    (root / "note.txt").write_text("before\n")
    utf16 = root / "notes.txt"
    utf16.write_bytes(b"\xff\xfe" + "older\n".encode("utf-16-le"))
    store = CheckpointStore(tmp_path / "archive", [root])
    ticket = store.begin(member=2, turn=7)
    (root / "note.txt").write_text("after\n")
    utf16.write_bytes(b"\xff\xfe" + "newer\n".encode("utf-16-le"))
    (root / "image.bin").write_bytes(b"\0\xffsecret")
    history = store.list(member=2)
    assert len(history) == 1
    item = history[0]
    assert item["id"] == ticket and item["turn"] == 7 and item["state"] == "ready"
    assert isinstance(item["created"], int)
    assert {file["path"] for file in item["files"]} == {str(root / "note.txt"), str(utf16), str(root / "image.bin")}
    compact = store.list(member=2, compact=True)[0]
    assert all("diff" not in file for file in compact["files"])
    text = store.show(ticket, member=2, path=str(root / "note.txt"))
    assert text["text"].replace("\r\n", "\n") == "before\n"
    assert text["is_text"] is True and "-before" in text["diff"] and "+after" in text["diff"]
    binary = store.show(ticket, member=2, path=str(root / "image.bin"))
    assert binary["is_text"] is False and binary["text"] is None and binary["diff"] == ""
    assert binary["message"] == "This file is not text; its bytes are not shown."
    older = store.show(ticket, member=2, path=str(utf16))
    assert older["is_text"] is True and older["text"] == "older\n" and "-older" in older["diff"]


def test_restore_can_select_paths_and_leave_the_rest_for_a_later_restore(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    first, second = root / "first.txt", root / "second.txt"
    first.write_text("first before")
    second.write_text("second before")
    store = CheckpointStore(tmp_path / "archive", [root])
    ticket = store.begin(member=2, turn=7, run="turn-7")
    first.write_text("first after")
    second.write_text("second after")
    store = ended(store, "turn-7")
    store.list(member=2)
    result = store.restore(ticket, member=2, paths=[str(first)])
    assert result["restored"] == [str(first)] and first.read_text() == "first before"
    assert second.read_text() == "second after"
    remaining = store.list(member=2)[0]
    assert remaining["state"] == "ready" and {file["path"] for file in remaining["files"]} == {str(first), str(second)}
    result = store.restore(ticket, member=2)
    assert result["restored"] == [str(second)] and second.read_text() == "second before"
    assert store.list(member=2)[0]["state"] == "restored"


def test_a_later_file_change_is_reported_and_kept_during_partial_restore(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    file = root / "document.txt"; file.write_text("before")
    store = CheckpointStore(tmp_path / "archive", [root])
    ticket = store.begin(member=2, turn=7, run="turn-7")
    file.write_text("turn change")
    store = ended(store, "turn-7")
    store.list(member=2)
    file.write_text("later change")
    result = store.restore(ticket, member=2)
    assert result["skipped"] == [str(file)]
    assert result["reasons"] == {str(file): "changed_since_checkpoint"}
    assert file.read_text() == "later change"
    assert store.list(member=2)[0]["state"] == "ready"


def test_shared_archive_lists_each_members_own_checkpoints_only(tmp_path):
    root = tmp_path / "shared-workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10)
    (root / "one.txt").write_text("one")
    second = store.begin(member=2, turn=20)
    (root / "two.txt").write_text("two")
    first_files = store.list(member=1)
    second_files = store.list(member=2)
    assert [item["id"] for item in first_files] == [first]
    assert [item["id"] for item in second_files] == [second]
    import pytest
    with pytest.raises(ValueError, match="unknown_checkpoint"):
        store.restore(first, member=2)


def test_open_checkpoint_history_tracks_new_changes_until_a_restore_begins(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    ticket = store.begin(member=2, turn=7)
    (root / "first.txt").write_text("first")
    assert {file["path"] for file in store.list(member=2)[0]["files"]} == {str(root / "first.txt")}
    (root / "second.txt").write_text("second")
    assert {file["path"] for file in store.list(member=2)[0]["files"]} == {str(root / "first.txt"), str(root / "second.txt")}
    store.restore(ticket, member=2, paths=[])
    (root / "third.txt").write_text("third")
    assert {file["path"] for file in store.list(member=2)[0]["files"]} == {
        str(root / "first.txt"), str(root / "second.txt")}


def test_a_forged_restore_path_cannot_change_anything_outside_the_workspace(tmp_path):
    import json
    root = tmp_path / "work"; root.mkdir()
    file = root / "a"; file.write_text("before")
    outside = tmp_path / "owner.txt"; outside.write_text("owner")
    store = CheckpointStore(tmp_path / "archive", [root])
    ticket = store.begin(member=2, turn=7, run="turn-7"); file.write_text("after"); store = ended(store, "turn-7"); store.list(member=2)
    path = store.archive / (ticket + ".json")
    data = json.loads(path.read_text()); data["review"][0]["path"] = str(outside); path.write_text(json.dumps(data))
    assert store.restore(ticket, member=2)["skipped"] == [str(outside)]
    assert outside.read_text() == "owner"


def test_background_work_has_no_pending_state_and_later_changes_are_kept(tmp_path):
    root = tmp_path / "work"; root.mkdir()
    file = root / "a"; file.write_text("before")
    store = CheckpointStore(tmp_path / "archive", [root])
    ticket = store.begin(member=2, turn=7)
    file.write_text("after"); store.list(member=2)
    store.begin(member=2, turn=8)
    file.write_text("background update")
    assert store.restore(ticket, member=2)["skipped"] == [str(file)]
    assert file.read_text() == "background update"


def chrome_profile(base, files=12):
    (base / "Default" / "Extensions" / "abc" / "1.0" / "_metadata").mkdir(parents=True)
    (base / "OptGuideOnDeviceModel" / "2025.1").mkdir(parents=True)
    (base / "Local State").write_text("{}")
    (base / "First Run").write_text("")
    (base / "Default" / "Preferences").write_text("{}")
    (base / "Default" / "Extensions" / "abc" / "1.0" / "_metadata" / "verified_contents.json").write_text("{}")
    (base / "SingletonLock").write_text("host-1")
    for number in range(files):
        (base / "OptGuideOnDeviceModel" / "2025.1" / f"summarizer_{number}_solution_config.binarypb").write_bytes(b"\0\1" * 50)


def test_a_turn_whose_only_changes_are_a_browsers_own_files_leaves_no_work_card(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    (root / "doc.odt").write_text("kept")
    store = CheckpointStore(tmp_path / "archive", [root])
    store.begin(member=2, turn=7)
    chrome_profile(root / "member-b17ef6d19c0a4e11" / "chrome-data")
    (root / ".config" / "google-chrome").mkdir(parents=True)
    (root / ".config" / "google-chrome" / "Local State").write_text("{}")
    (root / ".cache" / "pip").mkdir(parents=True)
    (root / ".cache" / "pip" / "wheel").write_bytes(b"x")
    (root / ".~lock.doc.odt#").write_text("member,host,1")
    assert store.list(member=2) == []


def test_a_file_the_member_wrote_is_listed_and_the_browsers_files_beside_it_are_not(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    store.begin(member=2, turn=7)
    chrome_profile(root / "profile")
    (root / "OptGuideOnDeviceModel" / "x").mkdir(parents=True)
    (root / "OptGuideOnDeviceModel" / "x" / "model.binarypb").write_bytes(b"\0")
    (root / "Downloads").mkdir()
    (root / "Downloads" / "invoice.pdf").write_bytes(b"%PDF\0")
    (root / "report.txt").write_text("done\n")
    checkpoints = store.list(member=2)
    assert [Path(file["path"]).name for file in checkpoints[0]["files"]] == ["invoice.pdf", "report.txt"]
    assert not checkpoints[0]["partial"]


def test_a_browsers_folder_is_not_walked_so_it_cannot_make_a_checkpoint_partial(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    chrome_profile(root / "profile", files=60)
    store = CheckpointStore(tmp_path / "archive", [root])
    store.begin(member=2, turn=7)
    record = json.loads(next(store.archive.glob("*.json")).read_text())
    assert record["manifest"] == {} and not record["partial"] and record["uncovered"] == []


def test_undoing_the_changes_leaves_the_browsers_profile_alone_even_in_a_review_kept_before(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    (root / "a.txt").write_text("before")
    store = CheckpointStore(tmp_path / "archive", [root])
    ticket = store.begin(member=2, turn=7, run="turn-7")
    (root / "a.txt").write_text("after")
    (root / "new.txt").write_text("new")
    chrome_profile(root / "profile")
    store = ended(store, "turn-7")
    store.list(member=2)
    path = store.archive / (ticket + ".json")
    data = json.loads(path.read_text())
    profile = sorted(str(file) for file in (root / "profile").rglob("*") if file.is_file())
    real = data["review"][0]
    data["review"] += [{**real, "path": name, "before": None, "after": real["after"]} for name in profile]
    data["reviews"] = {key: data["review"] for key in data["reviews"]}
    path.write_text(json.dumps(data))
    token = next(iter(data["reviews"]))
    result = store.restore(ticket, member=2, review_token=token)
    assert (root / "a.txt").read_text() == "before" and not (root / "new.txt").exists()
    assert all(Path(name).exists() for name in profile) and set(result["restored"]) == {str(root / "a.txt"), str(root / "new.txt")}
    assert result["skipped"] == []


def test_a_checkpoint_kept_before_shows_no_browser_files_once_read_again(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    ticket = store.begin(member=2, turn=7)
    (root / "a.txt").write_text("a")
    chrome_profile(root / "member-1" / "profile")
    store.list(member=2)
    path = store.archive / (ticket + ".json")
    data = json.loads(path.read_text())
    for file in (root / "member-1").rglob("*"):
        if file.is_file():
            info = file.stat()
            data["review"].append({"path": str(file), "before": None, "diff": "", "added": None, "removed": None,
                                   "after": {"digest": "0" * 64, "mode": 0o644, "size": info.st_size, "mtime": info.st_mtime_ns}})
    data.pop("review_after", None)
    path.write_text(json.dumps(data))
    assert [Path(file["path"]).name for file in store.list(member=2)[0]["files"]] == ["a.txt"]


def test_a_folder_the_carry_over_published_is_not_the_members_work_but_later_edits_to_it_are(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    store.begin(member=2, turn=7)
    carried = root / "member-b17ef6d19c0a4e11"
    (carried / "notes").mkdir(parents=True)
    (carried / ".raphael-carried-member").write_text("b17ef6d19c0a4e11")
    (carried / "notes" / "old.txt").write_text("from the old computer\n")
    (root / "mine.txt").write_text("mine\n")
    assert [Path(file["path"]).name for file in store.list(member=2)[0]["files"]] == ["mine.txt"]
    store.begin(member=2, turn=8)
    (carried / "notes" / "old.txt").write_text("edited by the member\n")
    (carried / "notes" / "new.txt").write_text("written by the member\n")
    names = {Path(file["path"]).name: file["change"] for file in store.list(member=2)[0]["files"]}
    assert names == {"old.txt": "changed", "new.txt": "added"}


def test_a_marker_that_is_not_the_carry_overs_hides_nothing(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    store.begin(member=2, turn=7)
    (root / "folder").mkdir()
    (root / "folder" / ".raphael-carried-member").write_text("anything but sixteen bytes long")
    (root / "folder" / "work.txt").write_text("work\n")
    assert {Path(file["path"]).name for file in store.list(member=2)[0]["files"]} == {".raphael-carried-member", "work.txt"}


def test_the_change_view_does_not_read_a_binary_or_a_large_file_to_compare_it(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    store.begin(member=2, turn=7)
    for number in range(110):
        (root / f"model-{number:03d}.bin").write_bytes(b"\0" * 2048)
    (root / "large.txt").write_text("line\n" * 400_000)
    (root / "small.txt").write_text("one\ntwo\n")
    read = []
    original = store._bytes
    store._bytes = lambda value: read.append(value) or original(value)
    files = {Path(file["path"]).name: file for file in store.list(member=2)[0]["files"]}
    assert len(files) == 112
    assert len(read) == 1 and files["small.txt"]["added"] == 2
    assert all(files[name]["diff"] == "" and files[name]["added"] is None for name in files if name != "small.txt")


def test_binary_files_do_not_use_up_the_twenty_text_comparisons(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    store.begin(member=2, turn=7)
    for number in range(30):
        (root / f"a-{number:02d}.bin").write_bytes(b"\0\1")
    for number in range(25):
        (root / f"b-{number:02d}.txt").write_text("text\n")
    files = store.list(member=2)[0]["files"]
    assert sum(file["added"] == 1 for file in files) == 20


def test_what_lies_between_two_checkpoints_is_compared_once(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    calls = []
    original = store._changes
    store._changes = lambda *args: calls.append(args[1:]) or original(*args)
    store.begin(member=2, turn=7)
    (root / "a.txt").write_text("a\n")
    store.begin(member=2, turn=8)
    (root / "b.txt").write_text("b\n")
    first = store.list(member=2)
    assert len(calls) == 2
    again = store.list(member=2)
    assert len(calls) == 3 and again == first
    assert [Path(file["path"]).name for file in again[0]["files"]] == ["b.txt"] and [Path(file["path"]).name for file in again[1]["files"]] == ["a.txt"]


def test_the_checkpoints_marker_for_a_carried_folder_is_the_one_the_carry_over_writes():
    from raphael_core.computer import carry_runtime, checkpoints
    source = Path(carry_runtime.__file__).read_text(encoding="utf-8")
    assert f"folder / '{checkpoints.CARRIED}'" in source and "write_text(args['key'])" in source
    assert checkpoints.CARRIED == ".raphael-carried-member"


def tool_leftovers(root):
    digest = "acc20f9519bca6400afa6a868abca8258e7bc15ef7d0b1e2" * 2
    leftovers = [
        ".npm-cache/_cacache/content-v2/sha512/ac/c2/" + digest[4:], ".npm-cache/_cacache/index-v5/5f/d9/" + digest[:60],
        "npm-store/_cacache/tmp/a1b2c3", "film/node_modules/remotion/package.json", "film/src/__pycache__/render.cpython-313.pyc",
        "venv/lib/python3.13/site-packages/numpy/__init__.py", "film/.next/cache/webpack/client.pack", "film/.git/objects/3f/" + digest[:38],
        "film/tool.egg-info/PKG-INFO", "film/tmp/frame-0001.png", "film/Cache/state.bin", "film/package-lock.json", "film/yarn.lock",
        "film/draft.mp4.part", "Downloads/clip.mp4.crdownload", "film/.Promo.tsx.swp", "film/render.pid", "notes.txt~",
        digest[:64], digest[:32] + ".json", digest[:40].upper() + ".tar.gz",
    ]
    for name in leftovers:
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_bytes(b"\0tool")
    return [str(root / name) for name in leftovers]


def test_a_turn_whose_only_changes_are_what_tools_leave_behind_has_no_work_card(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    (root / "brief.md").write_text("kept\n")
    store = CheckpointStore(tmp_path / "archive", [root])
    store.begin(member=2, turn=7)
    tool_leftovers(root)
    assert store.list(member=2) == []


def test_the_card_lists_the_works_files_and_none_of_what_tools_left_beside_them(tmp_path):
    root, team = tmp_path / "workspace", tmp_path / "team"
    root.mkdir(); team.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root, team])
    store.begin(member=2, turn=7)
    tool_leftovers(root)
    tool_leftovers(team)
    (root / "film" / "src" / "Promo.tsx").write_text("export const Promo = () => null;\n")
    (root / "film" / "package.json").write_text("{}\n")
    (root / "film" / ".gitignore").write_text("node_modules\n")
    (team / "film" / "launch-film.mp4").write_bytes(b"\0video")
    (team / "film" / "frames").mkdir()
    (team / "film" / "frames" / "0001.png").write_bytes(b"\0png")
    work = {".gitignore", "0001.png", "Promo.tsx", "launch-film.mp4", "package.json"}
    view = store.list(member=2)[0]
    assert sorted(Path(file["path"]).name for file in view["files"]) == sorted(work)
    assert not view["partial"] and view["uncovered"] == []
    store.begin(member=2, turn=8)
    record = max((json.loads(path.read_text()) for path in store.archive.glob("*.json")), key=lambda item: item["order"])
    assert {Path(path).name for path in record["manifest"]} == work


def test_a_name_is_a_bare_hash_only_when_it_is_all_hex_of_thirty_two_or_more():
    from raphael_core.computer.checkpoints import noise_file, noise_folder
    hashed = ["a" * 32, "0123456789ABCDEF" * 2 + ".mp4", "5fd9c360eeb8025899f109d27e177577f4ef2285bdfb" + ".tar.gz"]
    named = ["0123456789abcdef0123456789abcde.png", "report-" + "a" * 32 + ".png", "g" * 40, "launch-film.mp4", "README", ".gitignore"]
    assert all(noise_file(name) for name in hashed) and not any(noise_file(name) for name in named)
    assert all(noise_folder(name) for name in [".npm-cache", "node_modules", "__pycache__", "venv", "_cacache", "Cache", "TMP", "pkg.egg-info"])
    assert not any(noise_folder(name) for name in ["src", "film", "frames", "dist", "build", "out", "Downloads"])


def test_undoing_the_changes_leaves_what_tools_left_alone_even_in_a_review_kept_before(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    (root / "a.txt").write_text("before")
    store = CheckpointStore(tmp_path / "archive", [root])
    ticket = store.begin(member=2, turn=7, run="turn-7")
    (root / "a.txt").write_text("after")
    (root / "new.txt").write_text("new")
    leftovers = tool_leftovers(root)
    store = ended(store, "turn-7")
    store.list(member=2)
    path = store.archive / (ticket + ".json")
    data = json.loads(path.read_text())
    real = next(file for file in data["review"] if file["path"].endswith("new.txt"))
    data["review"] += [{**real, "path": name} for name in leftovers]
    data["reviews"] = {key: data["review"] for key in data["reviews"]}
    path.write_text(json.dumps(data))
    result = store.restore(ticket, member=2, review_token=next(iter(data["reviews"])))
    assert (root / "a.txt").read_text() == "before" and not (root / "new.txt").exists()
    assert all(Path(name).exists() for name in leftovers) and set(result["restored"]) == {str(root / "a.txt"), str(root / "new.txt")}
    assert result["skipped"] == []


def test_a_review_kept_before_lists_none_of_what_tools_left_once_read_again(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    ticket = store.begin(member=2, turn=7)
    (root / "a.txt").write_text("a\n")
    store.begin(member=2, turn=8)
    (root / "b.txt").write_text("b\n")
    store.list(member=2)
    path = store.archive / (ticket + ".json")
    data = json.loads(path.read_text())
    assert data["review_after"]
    data["review"] += [{"path": name, "before": None, "diff": "", "added": None, "removed": None,
                        "after": {"digest": "0" * 64, "mode": 0o644, "size": 5, "mtime": 1}} for name in tool_leftovers(root)]
    path.write_text(json.dumps(data))
    views = store.list(member=2)
    assert [Path(file["path"]).name for file in views[1]["files"]] == ["a.txt"]
    assert views[1]["review_token"] in json.loads(path.read_text())["reviews"]


def test_checkpoints_keep_the_order_they_began_in_when_the_clock_does_not_move(tmp_path, monkeypatch):
    root = tmp_path / "workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    monkeypatch.setattr(checkpoints.time, "time_ns", lambda: 1_700_000_000_000_000_000)
    began = []
    for turn in range(1, 7):
        began.append(store.begin(member=turn, turn=turn, run=f"turn-{turn}", others=[f"turn-{turn - 1}"][:turn - 1]))
        (root / f"{turn}.txt").write_text(str(turn))
    assert [record["id"] for record in store._records()] == began
    for member, checkpoint in zip(range(1, 6), began):
        [item] = store.list(member=member)
        assert item["id"] == checkpoint and item["others"] is True


def test_work_that_overlapped_keeps_its_own_checkpoint_and_undoes_only_the_files_it_names(tmp_path):
    root = tmp_path / "shared-workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    second = store.begin(member=2, turn=20, run="turn-20", others=["turn-10"])
    assert first and second
    (root / "one.txt").write_text("one")
    (root / "two.txt").write_text("two")
    for member, checkpoint in ((1, first), (2, second)):
        [item] = store.list(member=member)
        assert item["id"] == checkpoint and item["others"] is True
        assert {Path(file["path"]).name for file in item["files"]} == {"one.txt", "two.txt"}
        assert store.restore(checkpoint, member=member) == {"refused": "others_worked"}
    two = str(root / "two.txt")
    assert store.restore(second, member=2, paths=[two])["reasons"] == {two: "others_may_have_changed"}
    shown = {two: store.show(second, member=2, path=two)["now"]}
    assert store.restore(second, member=2, paths=[two], shown=shown)["restored"] == [two]
    assert (root / "one.txt").read_text() == "one" and not (root / "two.txt").exists()


def test_work_that_was_over_before_the_next_began_ends_where_the_next_begins(tmp_path):
    root = tmp_path / "shared-workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    (root / "one.txt").write_text("one")
    store.begin(member=2, turn=20, run="turn-20")
    (root / "two.txt").write_text("two")
    store = ended(store, "turn-10")
    [item] = store.list(member=1)
    assert item["others"] is False and [Path(file["path"]).name for file in item["files"]] == ["one.txt"]
    assert store.restore(first, member=1)["restored"] == [str(root / "one.txt")] and (root / "two.txt").exists()


def test_each_background_job_has_its_own_checkpoint_though_none_has_a_turn(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    assert store.begin(member=2, turn=0, run="task-1")
    (root / "one.txt").write_text("one")
    second = store.begin(member=2, turn=0, run="task-2")
    (root / "two.txt").write_text("two")
    assert second and store.begin(member=2, turn=0, run="task-2") == {"exists": "task-2"}
    assert [Path(file["path"]).name for file in store.list(member=2)[0]["files"]] == ["two.txt"]
    assert ended(store, "task-1", "task-2").restore(second, member=2)["restored"] == [str(root / "two.txt")] and (root / "one.txt").exists()


def test_undoing_a_named_file_keeps_what_another_member_wrote_into_it_afterwards(tmp_path):
    root = tmp_path / "shared-workspace"; root.mkdir()
    report = root / "report.md"
    report.write_text("original")
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    report.write_text("by the first")
    (root / "own.txt").write_text("own")
    second = store.begin(member=2, turn=20, run="turn-20", others=["turn-10"])
    report.write_text("by the second")
    store = ended(store, "turn-10", "turn-20")
    [item] = store.list(member=1)
    assert {Path(file["path"]).name for file in item["files"]} == {"report.md", "own.txt"}
    assert "by the second" not in next(file["diff"] for file in item["files"] if file["path"].endswith("report.md"))
    result = store.restore(first, member=1, paths=[str(report), str(root / "own.txt")])
    assert result["reasons"] == {str(report): "changed_since_checkpoint"} and result["restored"] == [str(root / "own.txt")]
    assert report.read_text() == "by the second"
    shown = {str(report): store.show(second, member=2, path=str(report))["now"]}
    assert store.restore(second, member=2, paths=[str(report)], shown=shown)["restored"] == [str(report)]
    assert report.read_text() == "by the first"


def test_a_members_undo_stays_its_own_after_the_checkpoints_it_was_compared_with_are_dropped(tmp_path):
    root = tmp_path / "shared-workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    (root / "one.txt").write_text("one")
    second = store.begin(member=2, turn=20, run="turn-20", others=["turn-10"])
    (root / "one.txt").write_text("changed by the second")
    (root / "two.txt").write_text("two")
    for number in range(30, 30 + 21):
        assert store.begin(member=2, turn=number, run=f"turn-{number}")
        (root / f"{number}.txt").write_text(str(number))
    assert not (store.archive / (second + ".json")).exists()
    store = ended(store, "turn-10")
    [item] = store.list(member=1)
    assert item["others"] is True and {Path(file["path"]).name for file in item["files"]} == {"one.txt", "two.txt"}
    assert store.restore(first, member=1) == {"refused": "others_worked"}
    assert store.restore(first, member=1, paths=[str(root / "one.txt")])["reasons"] == {str(root / "one.txt"): "changed_since_checkpoint"}
    assert (root / "one.txt").read_text() == "changed by the second"


def test_work_compared_with_a_dropped_checkpoint_still_ends_where_that_one_began(tmp_path):
    root = tmp_path / "shared-workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    (root / "one.txt").write_text("one")
    for number in range(20, 20 + 22):
        assert store.begin(member=2, turn=number, run=f"turn-{number}")
        (root / f"{number}.txt").write_text(str(number))
    store = ended(store, "turn-10")
    [item] = store.list(member=1)
    assert item["others"] is False and [Path(file["path"]).name for file in item["files"]] == ["one.txt"]
    assert store.show(first, member=1, path=str(root / "one.txt"))["is_text"]
    assert store.restore(first, member=1)["restored"] == [str(root / "one.txt")] and (root / "20.txt").exists()


def test_an_undo_waits_for_no_write_in_progress_and_keeps_a_save_made_while_it_prepared(tmp_path, monkeypatch):
    root = tmp_path / "workspace"; root.mkdir()
    file = root / "a.txt"
    file.write_text("before")
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    file.write_text("after")
    store = ended(store, "turn-10")
    monkeypatch.setattr(checkpoints, "ALONE_SECONDS", 0.1)
    if checkpoints.fcntl is not None:
        with checkpoints.alone(root):
            assert store.restore(first, member=1)["reasons"] == {str(file): "file_unavailable"}
        assert file.read_text() == "after"
    staged = store._staged

    def saved_meanwhile(path, content):
        temporary = staged(path, content)
        if path == file:
            file.write_text("the owner's")
        return temporary

    monkeypatch.setattr(store, "_staged", saved_meanwhile)
    assert store.restore(first, member=1)["reasons"] == {str(file): "changed_since_checkpoint"}
    assert file.read_text() == "the owner's" and [entry.name for entry in root.iterdir()] == ["a.txt"]


def ended(store, *runs, ago=0.0, **facts):
    return CheckpointStore(store.archive, store.roots, ago=dict.fromkeys(runs, [[3600.0, ago]]), apart=store.apart, **facts)


def overlapping(tmp_path, text="original"):
    root = tmp_path / "shared-workspace"; root.mkdir()
    (root / "report.md").write_text(text)
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    second = store.begin(member=2, turn=20, run="turn-20", others=["turn-10"])
    return store, root / "report.md", first, second


def test_a_file_two_works_may_have_written_is_not_undone_before_its_difference_was_looked_at(tmp_path):
    store, report, first, _ = overlapping(tmp_path)
    report.write_text("by the first")
    report.write_text("by the second")
    path = str(report)
    assert store.restore(first, member=1, paths=[path])["reasons"] == {path: "others_may_have_changed"}
    shown = store.show(first, member=1, path=path)
    assert shown["unsure"] and "by the second" in shown["diff"] and report.read_text() == "by the second"
    report.write_text("by the second, later")
    assert store.restore(first, member=1, paths=[path], shown={path: shown["now"]})["restored"] == []
    assert report.read_text() == "by the second, later"


def test_a_checkpoint_of_an_earlier_version_does_not_claim_what_others_did(tmp_path):
    store, report, first, second = overlapping(tmp_path)
    report.write_text("changed")
    for identifier in (first, second):
        record = store._get(identifier)
        store._write(identifier, {name: value for name, value in record.items() if name not in ("run", "others", "stopped")})
    assert store.restore(first, member=1) == {"refused": "others_worked"}
    assert store.restore(second, member=2) == {"refused": "others_worked"} and report.read_text() == "changed"


def test_a_file_a_cut_short_walk_never_reached_is_not_taken_for_a_new_one(tmp_path, monkeypatch):
    root = tmp_path / "workspace"; root.mkdir()
    for name in ("a", "y", "z"):
        (root / name).write_text("the owner's")
    (root / "folder").mkdir()
    (root / "folder" / "kept").write_text("the owner's")
    store = CheckpointStore(tmp_path / "archive", [root])
    monkeypatch.setattr(checkpoints, "MAX_FILES", 2)
    first = store.begin(member=1, turn=10, run="turn-10")
    monkeypatch.setattr(checkpoints, "MAX_FILES", 10_000)
    (root / "a").write_text("changed")
    [item] = store.list(member=1)
    assert [file["path"] for file in item["files"]] == [str(root / "a")] and item["partial"] and item["uncovered"]
    assert ended(store, "turn-10").restore(first, member=1)["restored"] == [str(root / "a")]
    assert sorted(path.name for path in root.rglob("*")) == ["a", "folder", "kept", "y", "z"]


def test_a_new_file_in_a_part_the_cut_short_walk_did_reach_is_still_listed(tmp_path, monkeypatch):
    root = tmp_path / "workspace"
    for name in ("first", "second"):
        (root / name).mkdir(parents=True)
        (root / name / "old").write_text("old")
    store = CheckpointStore(tmp_path / "archive", [root])
    monkeypatch.setattr(checkpoints, "MAX_FILES", 1)
    store.begin(member=1, turn=10, run="turn-10")
    monkeypatch.setattr(checkpoints, "MAX_FILES", 10_000)
    (root / "first" / "new").write_text("new")
    (root / "second" / "new").write_text("new")
    assert [file["path"] for file in store.list(member=1)[0]["files"]] == [str(root / "first" / "new")]


def test_a_version_a_cut_short_walk_missed_is_not_passed_off_as_this_works(tmp_path, monkeypatch):
    root = tmp_path / "shared-workspace"; root.mkdir()
    report = root / "report.md"
    report.write_text("original")
    (root / "a").write_text("a")
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    report.write_text("by the first")
    monkeypatch.setattr(checkpoints, "MAX_FILES", 1)
    store.begin(member=2, turn=20, run="turn-20", others=["turn-10"])
    monkeypatch.setattr(checkpoints, "MAX_FILES", 10_000)
    report.write_text("by the second")
    [item] = store.list(member=1)
    assert item["files"] == [] and item["partial"] and item["uncovered"]
    assert store.restore(first, member=1) == {"refused": "others_worked"} and report.read_text() == "by the second"


def test_what_the_owner_saved_or_added_after_the_work_was_over_is_kept(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    for name in ("a", "b"):
        (root / name).write_text("before")
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    for name in ("a", "b"):
        (root / name).write_text("by the member")
    time.sleep(0.05)
    over = time.time()
    time.sleep(0.05)
    (root / "b").write_text("saved by the owner")
    (root / "notes").write_text("new from the owner")
    later = ended(store, "turn-10", ago=time.time() - over)
    later.begin(member=1, turn=11, run="turn-11")
    assert {Path(file["path"]).name: file.get("later", False) for file in later.list(member=1)[0]["files"]} == {
        "a": False, "b": True, "notes": True}
    result = CheckpointStore(tmp_path / "archive", [root]).restore(first, member=1)
    assert result["restored"] == [str(root / "a")] and set(result["reasons"].values()) == {"changed_since_checkpoint"}
    assert (root / "b").read_text() == "saved by the owner" and (root / "notes").read_text() == "new from the owner"


@in_the_computer
def test_a_file_from_a_faster_clock_is_judged_by_when_it_was_put_in_place(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    copied = root / "owner.md"
    copied.write_text("the owner's")
    arrived = time.time()
    os.utime(copied, (arrived + 0.3,) * 2)
    time.sleep(0.2)
    began = time.time()
    time.sleep(0.2)
    (root / "a").write_text("by the work")
    time.sleep(0.05)
    now = time.time()
    store = CheckpointStore(store.archive, [root], ago={"turn-10": [[now - began, 0.0]]}, asked=now)
    time.sleep(0.05)
    store.begin(member=1, turn=11, run="turn-11", keep=first)
    result = store.restore(first, member=1, by="turn-11")
    assert result["restored"] == [str(root / "a")] and result["reasons"] == {str(copied): "others_may_have_changed"}
    assert copied.read_text() == "the owner's"


@in_the_computer
@pytest.mark.parametrize("ahead", [0, 0.4])
def test_a_file_of_the_owner_the_work_only_made_executable_is_not_taken_away(tmp_path, ahead):
    root = tmp_path / "workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    script = root / "owner.sh"
    script.write_text("the owner's")
    os.utime(script, (time.time() + ahead,) * 2)
    time.sleep(0.2)
    began = time.time()
    time.sleep(0.05)
    script.chmod(0o755)
    (root / "a").write_text("by the work")
    time.sleep(0.3)
    later = CheckpointStore(store.archive, [root], ago={"turn-10": [[time.time() - began, 0.0]]}, asked=time.time())
    time.sleep(0.05)
    result = later.restore(first, member=1)
    assert result["restored"] == [str(root / "a")] and result["reasons"] == {str(script): "others_may_have_changed"}
    assert script.read_text() == "the owner's"


@in_the_computer
def test_an_old_file_copied_in_after_the_work_is_not_taken_for_its_own(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    copied = root / "photo.txt"
    copied.write_text("the owner's")
    os.utime(copied, (time.time() - 86_400,) * 2)
    later = ended(store, "turn-10")
    later.ended = {"turn-10": [[0, copied.stat().st_ctime_ns - 1]]}
    assert later.restore(first, member=1)["reasons"] == {str(copied): "others_may_have_changed"} and copied.exists()


def test_a_folder_shared_with_other_computers_is_not_undone_unseen(tmp_path):
    root, team = tmp_path / "workspace", tmp_path / "team"
    root.mkdir(); team.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root, team], apart=[team])
    first = store.begin(member=1, turn=10, run="turn-10")
    (root / "own").write_text("own")
    (team / "theirs").write_text("from another computer")
    store = ended(store, "turn-10")
    result = store.restore(first, member=1)
    assert result["restored"] == [str(root / "own")] and result["reasons"] == {str(team / "theirs"): "others_may_have_changed"}
    shown = {str(team / "theirs"): store.show(first, member=1, path=str(team / "theirs"))["now"]}
    assert store.restore(first, member=1, paths=[str(team / "theirs")], shown=shown)["restored"] == [str(team / "theirs")]


def test_a_list_after_a_partial_undo_never_takes_a_later_save_for_the_works_own(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    for name in ("a", "b"):
        (root / name).write_text("before")
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    for name in ("a", "b"):
        (root / name).write_text("by the member")
    store = ended(store, "turn-10")
    store.list(member=1)
    (root / "b").write_text("saved by the owner")
    store.begin(member=1, turn=11, run="turn-11")
    assert store.restore(first, member=1)["restored"] == [str(root / "a")]
    for _ in range(2):
        store.list(member=1)
        result = store.restore(first, member=1, paths=[str(root / "b")])
        assert result["reasons"] == {str(root / "b"): "changed_since_checkpoint"}
    assert (root / "b").read_text() == "saved by the owner"


def test_undoing_an_undo_brings_back_all_it_put_back_though_it_was_listed_between(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    for name in ("a", "b"):
        (root / name).write_text("before")
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    for name in ("a", "b"):
        (root / name).write_text("by the member")
    store = ended(store, "turn-10")
    undo = store.begin(member=1, turn=11, run="turn-11")
    store.restore(first, member=1, paths=[str(root / "a")])
    store.list(member=1)
    store.restore(first, member=1, paths=[str(root / "b")])
    store.begin(member=1, turn=12, run="turn-12")
    assert set(ended(store, "turn-10", "turn-11").restore(undo, member=1)["restored"]) == {str(root / "a"), str(root / "b")}
    assert (root / "a").read_text() == (root / "b").read_text() == "by the member"


def test_the_checkpoint_about_to_be_restored_is_not_dropped_for_the_undos_own(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    (root / "a").write_text("0")
    store = CheckpointStore(tmp_path / "archive", [root])
    ids = []
    for number in range(1, checkpoints.MAX_CHECKPOINTS + 1):
        ids.append(store.begin(member=1, turn=number, run=f"turn-{number}"))
        (root / "a").write_text(str(number))
    store.begin(member=1, turn=99, run="turn-99", keep=ids[0])
    assert (store.archive / (ids[0] + ".json")).exists()
    store.begin(member=1, turn=100, run="turn-100")
    assert not (store.archive / (ids[0] + ".json")).exists()


@pytest.mark.skipif(checkpoints.fcntl is None, reason="the store runs in the Linux computer")
def test_where_a_folder_cannot_be_locked_a_lock_beside_it_still_lets_one_in_at_a_time(tmp_path, monkeypatch):
    folder, flock = tmp_path / "folder", checkpoints.fcntl.flock
    folder.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    monkeypatch.setattr(checkpoints, "ALONE_SECONDS", 0.1)
    monkeypatch.setattr(files_guest, "ALONE_SECONDS", 0.1)

    def unsupported(descriptor, how):
        if stat.S_ISDIR(os.fstat(descriptor).st_mode):
            raise OSError(errno.ENOLCK, "no locks")
        return flock(descriptor, how)

    monkeypatch.setattr(checkpoints.fcntl, "flock", unsupported)
    place, _ = files_guest.locate(str(folder / "a"), [str(folder)])
    try:
        with checkpoints.alone(folder), pytest.raises(BlockingIOError), files_guest.alone(place, str(folder / "a")):
            pass
        with files_guest.alone(place, str(folder / "a")), pytest.raises(BlockingIOError), checkpoints.alone(folder):
            pass
        monkeypatch.setattr(checkpoints.fcntl, "flock", lambda *_: (_ for _ in ()).throw(OSError(errno.ENOLCK, "no locks")))
        with pytest.raises(BlockingIOError), checkpoints.alone(folder):
            pass
        with pytest.raises(BlockingIOError), files_guest.alone(place, str(folder / "a")):
            pass
    finally:
        place.close()


def test_an_end_not_known_after_a_restart_makes_every_file_uncertain(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    (root / "a").write_text("before")
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    (root / "a").write_text("by the member")
    (root / "a").write_text("saved by the owner")
    (root / "notes").write_text("new from the owner")
    result = CheckpointStore(store.archive, [root]).restore(first, member=1)
    assert result["restored"] == [] and set(result["reasons"].values()) == {"others_may_have_changed"}
    assert (root / "a").read_text() == "saved by the owner" and (root / "notes").exists()


def test_what_the_owner_saved_between_two_commands_of_the_work_is_not_taken_for_its_own(tmp_path, monkeypatch):
    monkeypatch.setattr(checkpoints, "START_SLACK", 0)
    root = tmp_path / "workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    spans = []
    for name in ("first", "theirs", "second"):
        time.sleep(0.2)
        began = time.time()
        (root / name).write_text(name)
        time.sleep(0.2)
        if name != "theirs":
            spans.append([began - 0.1, time.time()])
    now = time.time()
    later = CheckpointStore(store.archive, [root], ago={"turn-10": [[now - at for at in span] for span in spans]})
    result = later.restore(first, member=1)
    assert {Path(path).name for path in result["restored"]} == {"first", "second"}
    assert result["reasons"] == {str(root / "theirs"): "others_may_have_changed"} and (root / "theirs").exists()


@in_the_computer
def test_a_file_replaced_by_an_older_copy_after_the_work_is_kept(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    report, copy = root / "report.md", tmp_path / "copy"
    report.write_text("before")
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    report.write_text("by the member")
    time.sleep(0.05)
    over = time.time()
    time.sleep(0.05)
    copy.write_text("the owner's older copy")
    os.utime(copy, (over - 60,) * 2)
    os.replace(copy, report)
    later = ended(store, "turn-10", ago=time.time() - over)
    assert later.restore(first, member=1)["reasons"] == {str(report): "others_may_have_changed"}
    assert report.read_text() == "the owner's older copy"


def test_what_changed_after_work_that_left_a_job_running_is_uncertain_not_later(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    time.sleep(0.05)
    over = time.time()
    time.sleep(0.05)
    built = root / "built"
    built.write_text("by the job, or by the owner")
    for facts, reason in ((dict(jobs=["turn-10"]), "others_may_have_changed"), ({}, "others_may_have_changed")):
        later = ended(store, "turn-10", ago=time.time() - over, **facts)
        assert later.restore(first, member=1)["reasons"] == {str(built): reason}
        later.begin(member=2, turn=99, run=f"turn-99-{len(facts)}")


def test_an_undo_leaves_a_file_whose_present_version_could_not_be_kept(tmp_path, monkeypatch):
    root = tmp_path / "workspace"; root.mkdir()
    for name in ("a", "b"):
        (root / name).write_text("before")
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    (root / "a").write_text("short")
    (root / "b").write_text("long " * 100)
    store = ended(store, "turn-10")
    store.list(member=1)
    monkeypatch.setattr(checkpoints, "MAX_ARCHIVE_BYTES", 60)
    store.begin(member=1, turn=11, run="turn-11", keep=first)
    result = store.restore(first, member=1, by="turn-11")
    assert result["restored"] == [str(root / "a")] and result["reasons"] == {str(root / "b"): "no_way_back"}
    assert (root / "b").read_text() == "long " * 100
    with pytest.raises(ValueError):
        store.restore(first, member=1, by="turn-12")


def test_making_room_for_a_checkpoint_never_turns_another_members_file_into_ones_own(tmp_path, monkeypatch):
    root = tmp_path / "workspace"; root.mkdir()
    (root / "a").write_text("base")
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    (root / "a").write_text("first A")
    second = store.begin(member=2, turn=20, run="turn-20", others=["turn-10"])
    (root / "theirs").write_text("BY B")
    (root / "a").write_text("second A")
    store = ended(store, "turn-10", "turn-20")
    monkeypatch.setattr(checkpoints, "MAX_ARCHIVE_BYTES", 16)
    store.begin(member=1, turn=11, run="turn-11", keep=first)
    assert not (store.archive / (second + ".json")).exists()
    assert store.restore(first, member=1, by="turn-11") == {"refused": "others_worked"}
    assert store.restore(first, member=1, by="turn-11", paths=[str(root / "a")])["restored"] == []
    assert (root / "theirs").read_text() == "BY B" and (root / "a").read_text() == "second A"


def test_a_review_kept_by_an_earlier_version_is_looked_at_again_before_any_undo(tmp_path, monkeypatch):
    root = tmp_path / "workspace"; root.mkdir()
    for name in ("a", "z"):
        (root / name).write_text("the owner's")
    store = CheckpointStore(tmp_path / "archive", [root])
    monkeypatch.setattr(checkpoints, "MAX_FILES", 1)
    first = store.begin(member=1, turn=10, run="turn-10")
    monkeypatch.setattr(checkpoints, "MAX_FILES", 10_000)
    (root / "a").write_text("changed")
    second = store.begin(member=2, turn=20, run="turn-20")
    record = store._get(first)
    following = store._get(second)["manifest"]
    review = [{"path": str(root / name), "before": record["manifest"].get(str(root / name)), "after": following[str(root / name)],
               "diff": "", "added": None, "removed": None} for name in ("a", "z")]
    record.update(review=review, history=review, reviews={"0" * 64: review}, review_after=second)
    store._write(first, {name: value for name, value in record.items() if name != "reviewed"})
    with pytest.raises(ValueError, match="unknown_file"):
        store.restore(first, member=1, paths=[str(root / "z")])
    assert store.restore(first, member=1, paths=[str(root / "a")])["reasons"] == {str(root / "a"): "others_may_have_changed"}
    assert (root / "z").read_text() == "the owner's" and (root / "a").read_text() == "changed"


@pytest.mark.skipif(checkpoints.fcntl is None, reason="the store runs in the Linux computer")
def test_a_folder_lock_one_writer_is_refused_does_not_let_another_in(tmp_path, monkeypatch):
    folder, flock, refused = tmp_path / "folder", checkpoints.fcntl.flock, []
    folder.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    monkeypatch.setattr(checkpoints, "ALONE_SECONDS", 0.1)

    def refused_once(descriptor, how):
        if stat.S_ISDIR(os.fstat(descriptor).st_mode) and not refused:
            refused.append(True)
            raise OSError(errno.ENOLCK, "no locks")
        return flock(descriptor, how)

    monkeypatch.setattr(checkpoints.fcntl, "flock", refused_once)
    place, _ = files_guest.locate(str(folder / "a"), [str(folder)])
    try:
        with files_guest.alone(place, str(folder / "a")), pytest.raises(BlockingIOError), checkpoints.alone(folder):
            pass
    finally:
        place.close()
    assert refused


def test_a_slow_start_of_the_store_never_makes_a_later_save_the_works_own(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    for name in ("a", "b"):
        (root / name).write_text("before")
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    (root / "a").write_text("by the work")
    time.sleep(0.05)
    over = time.time()
    time.sleep(0.25)
    (root / "b").write_text("by the owner")
    time.sleep(0.5)
    store = CheckpointStore(store.archive, [root], ago={"turn-10": [[60.0, 0.0]]}, asked=over)
    store.begin(member=1, turn=11, run="turn-11", keep=first)
    result = store.restore(first, member=1, by="turn-11")
    assert result["restored"] == [str(root / "a")]
    assert result["reasons"] == {str(root / "b"): "changed_since_checkpoint"}


def test_a_save_a_while_before_the_work_went_on_is_not_taken_for_its_own(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    (root / "owner.md").write_text("by the owner")
    time.sleep(0.5)
    began = time.time()
    time.sleep(0.05)
    (root / "a").write_text("by the work")
    time.sleep(0.05)
    asked = time.time()
    time.sleep(0.05)
    store = CheckpointStore(store.archive, [root], ago={"turn-10": [[asked - began, 0.0]]}, asked=asked)
    store.begin(member=1, turn=11, run="turn-11", keep=first)
    result = store.restore(first, member=1, by="turn-11")
    assert result["restored"] == [str(root / "a")]
    assert result["reasons"] == {str(root / "owner.md"): "others_may_have_changed"} and (root / "owner.md").exists()


def test_a_clock_that_jumped_is_not_trusted_for_the_end_of_the_work(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    (root / "a").write_text("by the work")
    for asked in (time.time() - 3_600, time.time() + 3_600):
        store = CheckpointStore(store.archive, [root], ago={"turn-10": [[60.0, 0.0]]}, asked=asked)
        [file] = store.list(member=1)[0]["files"]
        assert not file.get("later") and not file.get("unsure")
    assert first


@pytest.mark.parametrize("damage", [b"", b"damaged...."])
def test_an_undo_writes_over_nothing_whose_kept_copy_is_damaged(tmp_path, monkeypatch, damage):
    root = tmp_path / "workspace"; root.mkdir()
    (root / "a").write_text("base")
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    (root / "a").write_text("replacement")
    store = ended(store, "turn-10")
    store.begin(member=1, turn=11, run="turn-11", keep=first)
    copy = store.archive / "objects" / hashlib.sha256(b"replacement").hexdigest()
    copy.write_bytes(damage)
    result = store.restore(first, member=1, by="turn-11")
    assert result["reasons"] == {str(root / "a"): "no_way_back"} and (root / "a").read_text() == "replacement"


def test_a_kept_copy_that_lost_its_content_is_kept_again(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    (root / "a").write_text("words")
    store = CheckpointStore(tmp_path / "archive", [root])
    store.begin(member=1, turn=10, run="turn-10")
    copy = store.archive / "objects" / hashlib.sha256(b"words").hexdigest()
    copy.write_bytes(b"")
    (root / "b").write_text("new")
    store.begin(member=1, turn=11, run="turn-11")
    assert copy.read_bytes() == b"words"


def test_a_checkpoint_of_an_earlier_version_that_names_no_work_is_uncertain(tmp_path):
    root = tmp_path / "workspace"; root.mkdir()
    (root / "a").write_text("before")
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10)
    (root / "a").write_text("by the owner")
    (root / "owner.md").write_text("mine")
    store = ended(store, "turn-11")
    store.begin(member=1, turn=11, run="turn-11", keep=first)
    result = store.restore(first, member=1, by="turn-11")
    assert result["restored"] == [] and set(result["reasons"].values()) == {"others_may_have_changed"}
    assert (root / "owner.md").read_text() == "mine" and (root / "a").read_text() == "by the owner"


def test_a_file_written_as_the_work_ends_is_its_own_though_the_clocks_differ_a_little(tmp_path, monkeypatch):
    monkeypatch.undo()
    root = tmp_path / "workspace"; root.mkdir()
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    (root / "a").write_text("by the work")
    store = CheckpointStore(store.archive, [root], ago={"turn-10": [[60.0, 0.0]]}, asked=(root / "a").stat().st_mtime - 0.05)
    store.begin(member=1, turn=11, run="turn-11", keep=first)
    assert store.restore(first, member=1, by="turn-11")["restored"] == [str(root / "a")]
