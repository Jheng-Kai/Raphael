import json
import subprocess
import sys

import pytest

from raphael_core.computer import checkpoints
from raphael_core.computer.checkpoints import CheckpointStore
from raphael_core.computer.vm import VmError
from raphael_core.computer.vm_tools import VmTools, vm_scope
from raphael_core.services.attachment_store import AttachmentStore
from .test_checkpoints import ended
from .test_vm import desktop, Bridge, EmptyHub


@pytest.mark.parametrize("failure", ["large", "many", "broken", "timeout"])
async def test_archive_failure_never_stops_a_command(desktop, tmp_path, failure):
    vm, target, runtime = desktop
    root = tmp_path / "work"; root.mkdir()
    if failure == "large":
        with (root / "video.mp4").open("wb") as stream:
            stream.truncate(60 * 1024**2)
    if failure == "many":
        for index in range(5000):
            (root / str(index)).touch()
    store = CheckpointStore(tmp_path / "archive", [root])
    async def checkpoint(*args, **kwargs):
        if failure == "broken":
            raise OSError("archive unavailable")
        if failure == "timeout":
            raise TimeoutError()
        return store.begin(member=kwargs["member"], turn=kwargs["turn"])
    vm.checkpoint = checkpoint
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=Bridge)
    await hub.prepare()
    tool = next(item for item in hub.offered() if item.name == "vm_exec")
    with vm_scope(("turn", 0, 7), turn_id=7):
        result = await hub.call(tool.key, {"command": "echo changed > report.txt"}, approver="auto")
    assert result.ok
    assert any(args[-1].endswith("echo changed > report.txt") and "CheckpointStore" not in args[-1]
               for args, _ in runtime.calls if "-lc" in args)


async def test_one_bounded_snapshot_per_turn_and_no_gesture_snapshot(desktop, tmp_path):
    vm, _, _ = desktop
    calls = []
    async def checkpoint(*args, **kwargs): calls.append((args, kwargs))
    vm.checkpoint = checkpoint
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=Bridge)
    await hub.prepare()
    with vm_scope(("turn", 0, 7), turn_id=7):
        command = next(item for item in hub.offered() if item.name == "vm_exec")
        for text in ("pwd", "echo one > a", "echo two >> a"):
            assert (await hub.call(command.key, {"command": text}, approver="auto")).ok
        screen = next(item for item in hub.offered() if item.name == "get_desktop_state")
        assert (await hub.call(screen.key, {}, approver="auto")).ok
        click = next(item for item in hub.offered() if item.name == "click")
        assert (await hub.call(click.key, {"pid": 1, "window_id": 1, "x": 1, "y": 1}, approver="auto")).ok
    assert len(calls) == 1 and calls[0][1] == {"member": 0, "turn": 7, "run": "turn-7"}
    with vm_scope(("turn", 0, 8), turn_id=8):
        assert (await hub.call(command.key, {"command": "echo next > a"}, approver="auto")).ok
    assert len(calls) == 2


@pytest.mark.parametrize("background", [False, True])
async def test_original_command_bytes_reach_the_original_executor(desktop, tmp_path, background):
    vm, _, runtime = desktop
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=Bridge)
    await hub.prepare()
    tool = next(item for item in hub.offered() if item.name == "vm_exec")
    command = "printf '%s\\n' 'a; b' > result.txt & wait"
    with vm_scope(("turn", 0, 7), turn_id=7):
        assert (await hub.call(tool.key, {"command": command, "background": background}, approver="auto")).ok
    expected = "cd /home/cua/workspace && " + command
    assert any(expected in args for args, _ in runtime.calls)
    assert not any("signal.signal" in str(args) for args, _ in runtime.calls)
    snapshots = [kwargs for args, kwargs in runtime.calls if b"class CheckpointStore" in (kwargs.get("input") or b"")]
    from raphael_core.computer.checkpoints import GUEST_SECONDS
    assert len(snapshots) == 1 and snapshots[0]["timeout"] <= GUEST_SECONDS + 2


def test_unchanged_manifests_reuse_objects_without_reading_files(tmp_path, monkeypatch):
    root = tmp_path / "work"; root.mkdir()
    file = root / "a"; file.write_text("original")
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=2, turn=7)
    assert store.list(member=2) == []
    def unexpected(*_args, **_kwargs): raise AssertionError("unchanged contents read twice")
    monkeypatch.setattr(store, "_read", unexpected)
    monkeypatch.setattr(store, "_write", unexpected)
    assert store.begin(member=2, turn=8) is None
    assert len(list(store.archive.glob("*.json"))) == 1
    assert len(list((store.archive / "objects").iterdir())) == 1
    data = json.loads((store.archive / (first + ".json")).read_text())
    assert "data" not in repr(data) and "pending" not in repr(data)


def test_restore_keeps_later_edits_and_pruning_preserves_referenced_objects(tmp_path, monkeypatch):
    import raphael_core.computer.checkpoints as module
    monkeypatch.setattr(module, "MAX_CHECKPOINTS", 3)
    root = tmp_path / "work"; root.mkdir()
    file = root / "a"; file.write_text("original")
    store = CheckpointStore(tmp_path / "archive", [root])
    for turn in range(8):
        store.begin(member=2, turn=turn, run=f"turn-{turn}")
        file.write_text(str(turn))
    store = ended(store, "turn-7")
    views = store.list(member=2)
    assert len(list(store.archive.glob("*.json"))) == 3
    file.write_text("owner later")
    assert store.restore(views[0]["id"], member=2)["skipped"] == [str(file)]
    file.write_text("7")
    store = ended(store, "turn-7")
    result = store.restore(views[0]["id"], member=2)
    assert result["restored"] == [str(file)] and file.read_text() == "6"
    digests = {entry["digest"] for path in store.archive.glob("*.json")
               for entry in json.loads(path.read_text())["manifest"].values() if entry.get("digest")}
    assert digests <= {path.name for path in (store.archive / "objects").iterdir()}


def test_partial_archive_names_uncovered_files_and_stays_within_budget(tmp_path, monkeypatch):
    import raphael_core.computer.checkpoints as module
    monkeypatch.setattr(module, "MAX_ARCHIVE_BYTES", 100)
    root = tmp_path / "work"; root.mkdir()
    (root / "a").write_bytes(b"a" * 60)
    (root / "b").write_bytes(b"b" * 60)
    store = CheckpointStore(tmp_path / "archive", [root])
    store.begin(member=2, turn=7)
    view = store.list(member=2)[0]
    assert view["partial"] and str(root / "b") in view["uncovered"]
    assert sum(path.stat().st_size for path in (store.archive / "objects").iterdir()) <= 100


def test_budget_evicts_old_objects_instead_of_permanently_disabling_new_backups(tmp_path, monkeypatch):
    import raphael_core.computer.checkpoints as module
    monkeypatch.setattr(module, "MAX_ARCHIVE_BYTES", 100)
    root = tmp_path / "work"; root.mkdir()
    file = root / "a"; file.write_bytes(b"a" * 60)
    store = CheckpointStore(tmp_path / "archive", [root])
    store.begin(member=2, turn=7)
    file.write_bytes(b"b" * 60)
    latest = store.begin(member=2, turn=8, run="turn-8")
    file.write_bytes(b"c" * 60)
    store = ended(store, "turn-8")
    assert store.list(member=2)[0]["id"] == latest
    assert store.restore(latest, member=2)["restored"] == [str(file)]
    assert file.read_bytes() == b"b" * 60
    assert sum(path.stat().st_size for path in (store.archive / "objects").iterdir()) <= 100


def test_slow_walk_marks_missing_paths_uncovered_without_deleting_them_on_restore(tmp_path, monkeypatch):
    import raphael_core.computer.checkpoints as module
    root = tmp_path / "work"; root.mkdir()
    file = root / "a"; file.write_text("before")
    store = CheckpointStore(tmp_path / "archive", [root])
    store.begin(member=2, turn=7)
    monkeypatch.setattr(module, "WALK_SECONDS", -1)
    view = store.list(member=2)[0]
    assert view["partial"] and view["uncovered"]
    assert not store.restore(view["id"], member=2)["restored"]
    assert file.read_text() == "before"


def test_guest_source_compiles_as_the_exact_exec_string_without_a_bom():
    import raphael_core.computer.checkpoints as module
    from pathlib import Path
    compile(Path(module.__file__).read_text(encoding="utf-8"), "<guest-checkpoint>", "exec")


def test_refreshing_policy_cannot_replace_the_after_state_the_owner_reviewed(tmp_path):
    root = tmp_path / "work"; root.mkdir()
    file = root / "a"; file.write_text("before")
    store = CheckpointStore(tmp_path / "archive", [root])
    ticket = store.begin(member=2, turn=7)
    file.write_text("member")
    shown = store.list(member=2)[0]
    file.write_text("owner later")
    refreshed = store.list(member=2)[0]
    assert shown["review_token"] != refreshed["review_token"]
    result = store.restore(ticket, member=2, review_token=shown["review_token"])
    assert result["skipped"] == [str(file)] and file.read_text() == "owner later"


def test_reusing_a_restored_baseline_tracks_new_work_instead_of_remaining_restored(tmp_path):
    root = tmp_path / "work"; root.mkdir()
    file = root / "a"; file.write_text("before")
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=2, turn=7, run="turn-7")
    file.write_text("first")
    store = ended(store, "turn-7")
    store.list(member=2)
    assert store.restore(first, member=2)["restored"] == [str(file)]
    assert store.begin(member=2, turn=8, run="turn-8") is None
    file.write_text("second")
    store = ended(store, "turn-7", "turn-8")
    view = store.list(member=2)[0]
    assert view["state"] == "ready" and "second" in view["files"][0]["diff"]
    assert store.restore(view["id"], member=2, review_token=view["review_token"])["restored"] == [str(file)]
    assert file.read_text() == "before"


def test_diff_lines_stay_separate_when_neither_file_ends_with_a_newline(tmp_path):
    root = tmp_path / "work"; root.mkdir()
    file = root / "a"; file.write_text("before")
    store = CheckpointStore(tmp_path / "archive", [root])
    store.begin(member=2, turn=7)
    file.write_text("after")
    diff = store.list(member=2)[0]["files"][0]["diff"]
    assert "-before" in diff.splitlines() and "+after" in diff.splitlines()


def test_a_swollen_archive_object_is_rejected_without_reading_it_all(tmp_path, monkeypatch):
    import io
    import raphael_core.computer.checkpoints as module
    monkeypatch.setattr(module, "MAX_FILE_BYTES", 1024)
    read_sizes = []
    class Stream(io.BytesIO):
        def read(self, size=-1):
            content = super().read(size)
            read_sizes.append(len(content))
            return content
    class Object:
        def open(self, *_args): return Stream(b"x" * 65536)
        def read_bytes(self):
            with self.open() as stream: return stream.read()
    store = CheckpointStore(tmp_path / "archive", [tmp_path / "work"])
    monkeypatch.setattr(store, "_object", lambda _digest: Object())
    with pytest.raises(ValueError, match="broken_archive"):
        store._bytes({"digest": "0" * 64})
    assert sum(read_sizes) <= 1025


@pytest.mark.parametrize("failure", [False, True])
async def test_lazy_archive_status_never_fails_a_rebound_computer(desktop, tmp_path, failure):
    vm, _, _ = desktop
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=Bridge)
    await hub.prepare()
    vm.__dict__.pop("checkpoint_failures", None)
    if failure:
        async def broken(*args, **kwargs): raise OSError("archive unavailable")
        vm.checkpoint = broken
    command = next(item for item in hub.offered() if item.name == "vm_exec")
    with vm_scope(("turn", 0, 7), turn_id=7):
        assert (await hub.call(command.key, {"command": "echo one > a"}, approver="auto")).ok


async def test_a_checkpoint_names_the_other_work_still_going_on_in_the_same_computer(desktop, tmp_path):
    vm, _, _ = desktop
    calls, busy = [], {("turn", 0, 7), ("task", 3)}

    async def checkpoint(target, action, **kwargs):
        calls.append(kwargs)

    vm.checkpoint = checkpoint
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=Bridge)
    hub.scope_busy = lambda scope: scope in busy
    await hub.prepare()
    command = next(item for item in hub.offered() if item.name == "vm_exec")

    async def change(owner, turn):
        with vm_scope(owner, turn_id=turn):
            assert (await hub.call(command.key, {"command": "echo one > a"}, approver="auto")).ok

    await change(("turn", 0, 7), 71)
    await change(("task", 3), 0)
    busy.discard(("turn", 0, 7))
    await change(("task", 4), 0)
    await change(("turn", 0, 7), 72)
    assert [(call["run"], call.get("others")) for call in calls] == [
        ("turn-71", None), ("task-3", ["turn-71"]), ("task-4", ["task-3"]), ("turn-72", ["task-3"])]


async def test_a_task_that_grew_out_of_a_turn_gets_a_checkpoint_of_its_own(desktop, tmp_path):
    vm, _, _ = desktop
    calls = []

    async def checkpoint(target, action, **kwargs):
        calls.append(kwargs)

    vm.checkpoint = checkpoint
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=Bridge)
    await hub.prepare()
    command = next(item for item in hub.offered() if item.name == "vm_exec")
    for owner, turn in ((("turn", 0, 7), 7), (("task", 3), 7), (("task", 3), 7), (("task", 4), 7)):
        with vm_scope(owner, turn_id=turn):
            assert (await hub.call(command.key, {"command": "echo one > a"}, approver="auto")).ok
    assert [call["run"] for call in calls] == ["turn-7", "task-3", "task-4"]


async def test_a_command_left_running_still_counts_as_work_going_on_after_its_turn(desktop, tmp_path, monkeypatch):
    vm, _, runtime = desktop
    calls = []

    async def checkpoint(target, action, **kwargs):
        calls.append(kwargs)

    vm.checkpoint = checkpoint
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=Bridge)
    busy = set()
    hub.scope_busy = lambda scope: scope in busy
    await hub.prepare()
    command = next(item for item in hub.offered() if item.name == "vm_exec")

    async def change(owner, turn, **options):
        busy.add(owner)
        with vm_scope(owner, turn_id=turn):
            assert (await hub.call(command.key, {"command": "echo one > a", **options}, approver="auto")).ok
        busy.discard(owner)

    await change(("turn", 0, 7), 71, background=True, timeout_seconds=60)
    await change(("task", 3), 0)
    started = next(args for args, _ in runtime.calls if "-d" in args and "echo one > a" in str(args))
    assert started[-1] == checkpoints.JOB_MARK + "turn-71"
    assert [(call["run"], list(call.get("ago", {})), call.get("jobs")) for call in calls] == [
        ("turn-71", [], None), ("task-3", ["turn-71"], ["turn-71"])]
    [[began, over]] = calls[-1]["ago"]["turn-71"]
    assert began >= over >= 0
    processes = tmp_path / "proc"
    (processes / "12").mkdir(parents=True)
    (processes / "12" / "cmdline").write_bytes(b"\0".join(arg.encode() for arg in started[-12:]) + b"\0")
    (processes / "self").mkdir()
    monkeypatch.setattr(checkpoints, "PROCESSES", processes)
    assert checkpoints.running_jobs() == {"turn-71"}


async def hub_with(desktop, tmp_path, store):
    vm, _, _ = desktop
    calls = []

    async def checkpoint(target, action, **kwargs):
        calls.append((action, kwargs))
        return store(action, kwargs)

    vm.checkpoint = checkpoint
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=Bridge)
    busy = set()
    hub.scope_busy = lambda scope: scope in busy
    await hub.prepare()
    tools = {item.name: item.key for item in hub.offered()}

    async def use(owner, turn, name="vm_exec", **arguments):
        with vm_scope(owner, turn_id=turn):
            return await hub.call(tools[name], arguments or {"command": "echo one > a"}, approver="auto")

    return hub, calls, busy, use


async def test_a_task_that_goes_on_after_other_work_began_starts_a_boundary_of_its_own(desktop, tmp_path):
    _, calls, busy, use = await hub_with(desktop, tmp_path, lambda action, given: None)
    first, second = ("task", 3), ("task", 4)
    busy.add(first)
    await use(first, 0)
    busy.discard(first)
    busy.add(second)
    await use(second, 0)
    busy.add(first)
    await use(first, 0)
    await use(first, 0)
    assert [(given["run"], given.get("others")) for _, given in calls] == [
        ("task-3", None), ("task-4", None), ("task-3.2", ["task-4"])]


async def test_work_the_computer_already_knows_from_before_a_restart_starts_a_new_boundary(desktop, tmp_path):
    known = {"task-3", "task-3.2"}
    _, calls, _, use = await hub_with(desktop, tmp_path, lambda action, given: {"exists": given["run"]} if given["run"] in known else "0" * 32)
    await use(("task", 3), 0)
    await use(("task", 3), 0)
    assert [given["run"] for _, given in calls] == ["task-3", "task-3.2", "task-3.3"]


async def test_nothing_is_restored_when_the_files_could_not_be_kept_first(desktop, tmp_path):
    failing = [True]

    def store(action, given):
        if action == "begin" and failing:
            raise VmError("checkpoint_timeout")
        return {"restored": ["/home/cua/workspace/a"], "skipped": [], "reasons": {}} if action == "restore" else None

    _, calls, _, use = await hub_with(desktop, tmp_path, store)
    owner, wanted = ("turn", 0, 7), {"action": "restore", "checkpoint": "0" * 32}
    assert (await use(owner, 7)).ok
    refused = await use(owner, 7, "file_history", **wanted)
    assert not refused.ok and refused.kind == "checkpoint_unavailable" and "Nothing was restored" in refused.text
    assert [action for action, _ in calls] == ["begin", "begin"]
    failing.clear()
    assert (await use(owner, 7, "file_history", **wanted)).ok
    assert [(action, given.get("keep")) for action, given in calls[2:]] == [("begin", "0" * 32), ("restore", None)]
    await use(owner, 7)
    assert calls[-1][0] == "begin" and calls[-1][1]["run"] == "turn-7.2"


async def test_the_store_is_told_how_long_ago_each_work_last_used_the_computer(desktop, tmp_path, monkeypatch):
    from raphael_core.computer import vm_tools
    hub, calls, _, use = await hub_with(desktop, tmp_path, lambda action, given: [] if action == "list" else None)
    now = [1_000.0]
    monkeypatch.setattr(vm_tools.time, "time", lambda: now[0])
    await use(("turn", 0, 7), 7)
    now[0] += 90
    await use(("turn", 0, 7), 8, "file_history", action="list")
    assert calls[-1][1]["ago"] == {"turn-7": [[90.0, 90.0]]}


async def test_an_undo_of_what_others_may_have_written_needs_its_difference_seen_first(desktop, tmp_path):
    path, digest = "/home/cua/workspace/report.md", "a" * 64

    def store(action, given):
        if action == "show":
            return {"path": path, "change": "changed", "text": "before", "diff": "", "is_text": True, "now": digest, "unsure": True}
        if action == "restore":
            seen = given["shown"].get(path) == digest
            return {"restored": [path] if seen else [], "skipped": [] if seen else [path],
                    "reasons": {} if seen else {path: "others_may_have_changed"}}
        return None

    _, _, _, use = await hub_with(desktop, tmp_path, store)
    owner, wanted = ("turn", 0, 7), {"action": "restore", "checkpoint": "0" * 32, "paths": ["report.md"]}
    first = json.loads((await use(owner, 7, "file_history", **wanted)).text)
    assert first["restored"] == [] and "with show" in first["note"]
    looked = json.loads((await use(owner, 7, "file_history", action="show", checkpoint="0" * 32, path="report.md")).text)
    assert "ask the owner" in looked["note"] and not {"now", "unsure"} & looked.keys()
    assert json.loads((await use(owner, 7, "file_history", **wanted)).text)["restored"] == [path]


async def test_the_store_reaches_the_computer_over_stdin_so_no_command_line_grows_with_it(desktop):
    vm, target, runtime = desktop
    await vm.checkpoint(target, "restore", id="0" * 32, member=0, paths=["/home/cua/workspace/a"] * 500)
    args, given = next((args, kwargs) for args, kwargs in runtime.calls if b"class CheckpointStore" in (kwargs.get("input") or b""))
    assert len(" ".join(args)) < 2_000 and args[1] == "-i"


def test_the_store_runs_from_what_stdin_gives_it(tmp_path):
    from raphael_core.computer.vm import GUEST_START
    given = {"source": "import sys\nif __name__ == '__main__':\n    print(sys.argv[1:])", "arguments": ["list", "{}"]}
    done = subprocess.run([sys.executable, "-c", GUEST_START], input=json.dumps(given), capture_output=True, text=True)
    assert done.stdout.strip() == "['list', '{}']", done.stderr


async def test_an_undo_of_the_work_still_going_on_keeps_its_present_files_first(desktop, tmp_path):
    def store(action, given):
        return {"restored": ["/home/cua/workspace/a"], "skipped": [], "reasons": {}} if action == "restore" else None

    _, calls, _, use = await hub_with(desktop, tmp_path, store)
    owner, wanted = ("turn", 0, 7), {"action": "restore", "checkpoint": "0" * 32}
    await use(owner, 7)
    for _ in range(2):
        assert (await use(owner, 7, "file_history", **wanted)).ok
    assert [(action, given.get("run"), given.get("by")) for action, given in calls] == [
        ("begin", "turn-7", None), ("begin", "turn-7.2", None), ("restore", None, "turn-7.2"),
        ("begin", "turn-7.3", None), ("restore", None, "turn-7.3")]
    await use(("turn", 0, 8), 8)
    assert set(calls[-1][1]["ago"]) == {"turn-7", "turn-7.2", "turn-7.3"}


async def test_only_what_may_change_files_counts_as_the_works_time(desktop, tmp_path, monkeypatch):
    from raphael_core.computer import vm_tools
    _, calls, _, use = await hub_with(desktop, tmp_path, lambda action, given: [] if action == "list" else None)
    now = [1_000.0]
    monkeypatch.setattr(vm_tools.time, "time", lambda: now[0])
    owner = ("turn", 0, 7)
    for command in ("echo one > a", "cat a", "echo two > a"):
        await use(owner, 7, command=command)
        now[0] += 30
    await use(owner, 7, "file_history", action="list")
    assert calls[-1][1]["ago"] == {"turn-7": [[90.0, 90.0], [30.0, 30.0]]}


async def test_the_times_kept_for_one_work_stay_few_and_never_join_over_a_pause(desktop, tmp_path, monkeypatch):
    from raphael_core.computer import vm_tools
    hub, calls, _, use = await hub_with(desktop, tmp_path, lambda action, given: [] if action == "list" else None)
    monkeypatch.setattr(vm_tools, "RUN_SPANS", 3)
    now = [0.0]
    monkeypatch.setattr(vm_tools.time, "time", lambda: now[0])
    for at in (0, 100, 110, 300, 305):
        now[0] = at
        await use(("turn", 0, 7), 7)
    await use(("turn", 0, 7), 7, "file_history", action="list")
    assert calls[-1][1]["ago"] == {"turn-7": [[195.0, 195.0], [5.0, 5.0], [0.0, 0.0]]}


async def test_work_beside_one_whose_files_could_not_be_kept_is_told_to_the_store(desktop, tmp_path):
    failing = []

    def store(action, given):
        if failing:
            raise VmError("checkpoint_timeout")

    _, calls, busy, use = await hub_with(desktop, tmp_path, store)
    first = ("task", 3)
    busy.add(first)
    await use(first, 0)
    failing.append(True)
    await use(("turn", 0, 7), 7)
    failing.clear()
    await use(("turn", 0, 8), 8)
    assert calls[-1][1]["mixed"] == ["task-3"]


async def test_an_undo_that_leaves_a_file_no_copy_was_kept_of_says_why(desktop, tmp_path):
    path = "/home/cua/workspace/a"

    def store(action, given):
        return {"restored": [], "skipped": [path], "reasons": {path: "no_way_back"}} if action == "restore" else None

    _, _, _, use = await hub_with(desktop, tmp_path, store)
    result = json.loads((await use(("turn", 0, 7), 7, "file_history", action="restore", checkpoint="0" * 32)).text)
    assert "could not be kept" in result["note"]


async def test_a_works_time_ends_when_its_command_did_not_when_its_result_was_ready(desktop, tmp_path, monkeypatch):
    from raphael_core.computer import vm, vm_tools
    hub, calls, _, use = await hub_with(desktop, tmp_path, lambda action, given: [] if action == "list" else None)
    now = [1_000.0]
    monkeypatch.setattr(vm_tools.time, "time", lambda: now[0])

    async def execute(*_args, **_options):
        now[0] += 10
        vm.note_end()
        now[0] += 5
        return {"exit_code": 0, "output": "", "truncated": False}

    hub.vm.execute = execute
    await use(("turn", 0, 7), 7)
    await use(("turn", 0, 7), 7, "file_history", action="list")
    assert calls[-1][1]["ago"] == {"turn-7": [[15.0, 5.0]]} and calls[-1][1]["asked"] == 1_015.0


async def test_the_store_is_told_what_its_clock_read_when_it_was_asked(monkeypatch):
    from types import SimpleNamespace
    from raphael_core.computer import vm

    now, sent, ahead = [1_000.0], [], [60]
    monkeypatch.setattr(vm.time, "time", lambda: now[0])
    computer = vm.LocalVm.__new__(vm.LocalVm)
    computer.clocks = {}

    async def run_for(target, args, *, input, **_options):
        sent.append(json.loads(json.loads(input)["arguments"][1]))
        now[0] += 3
        clock = now[0] + ahead[0]
        now[0] += 0.25
        return SimpleNamespace(code=0, truncated=False, stdout=json.dumps({"result": "made", "clock": clock}))

    computer.run_for = run_for
    target = SimpleNamespace(name="box", container="", state_key="box", remote="")
    for _ in range(2):
        assert await computer.checkpoint(target, "begin", asked=now[0], member=1) == "made"
    assert sent == [{"member": 1}, {"member": 1, "asked": 1_003.25 + 59.75}]
    ahead[0] = 20
    for _ in range(2):
        await computer.checkpoint(target, "begin", asked=now[0], member=1)
    assert sent[-1] == {"member": 1, "asked": now[0] - 3.25 + 19.75}
