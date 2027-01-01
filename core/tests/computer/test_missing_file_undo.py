import json
import time
from pathlib import Path

import pytest

from raphael_core.computer import checkpoints
from raphael_core.computer.checkpoints import CheckpointStore

from .test_checkpoints import ended
from .test_file_tools import computer, use, workspace


def undo_after_owner(tmp_path, monkeypatch, delete):
    monkeypatch.setattr(checkpoints, "END_SLACK", 0)
    root = tmp_path / "workspace"
    root.mkdir()
    (root / "report.md").write_text("before")
    (root / "draft.txt").write_text("the owner's draft")
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=10, run="turn-10")
    (root / "report.md").write_text("by the member")
    time.sleep(0.05)
    over = time.time()
    time.sleep(0.05)
    if delete:
        (root / "draft.txt").unlink()
    later = ended(store, "turn-10", ago=time.time() - over)
    later.begin(member=1, turn=11, run="turn-11")
    result = CheckpointStore(tmp_path / "archive", [root]).restore(first, member=1)
    assert result["restored"] == [str(root / "report.md")]
    assert result["reasons"] == ({str(root / "draft.txt"): "others_may_have_changed"} if delete else {})
    return (root / "report.md").read_text(), (root / "draft.txt").exists()


def test_undo_does_not_bring_back_a_file_the_owner_deleted_later(tmp_path, monkeypatch):
    assert undo_after_owner(tmp_path, monkeypatch, True) == ("before", False)


def test_undo_restores_the_members_file(tmp_path, monkeypatch):
    assert undo_after_owner(tmp_path, monkeypatch, False) == ("before", True)


def test_a_missing_file_needs_its_difference_shown_and_its_path_named(tmp_path):
    root = tmp_path / "workspace"
    root.mkdir()
    file = root / "draft.txt"
    path = str(file)
    file.write_text("earlier")
    store = CheckpointStore(tmp_path / "archive", [root])
    first = store.begin(member=1, turn=1, run="turn-1")
    file.unlink()
    store = ended(store, "turn-1")
    [item] = store.list(member=1)
    assert item["files"][0]["unsure"]
    unseen = store.restore(first, member=1, review_token=item["review_token"], paths=[path])
    assert unseen["skipped"] == [path] and not file.exists()
    shown = store.show(first, member=1, path=path)
    assert shown["unsure"] and shown["change"] == "removed" and shown["now"] is None
    unnamed = store.restore(first, member=1)
    assert unnamed["skipped"] == [path] and not file.exists()
    result = store.restore(first, member=1, paths=[path], shown={path: shown["now"]})
    assert result["restored"] == [path] and file.read_text() == "earlier"


@pytest.mark.parametrize("recreated", [False, True])
async def test_file_history_restores_a_shown_deletion_only_by_name_while_still_missing(computer, tmp_path, recreated):
    hub, runtime = computer
    file = workspace(runtime, "draft.txt")
    file.write_text("draft")
    store = CheckpointStore(tmp_path / "archive", [file.parent])
    first = store.begin(member=0, turn=1, run="turn-1")
    file.unlink()
    store = ended(store, "turn-1")

    def host_path(path):
        return str(Path(runtime.host(path)))

    async def checkpoint(target, action, **metadata):
        member = metadata["member"]
        if action == "begin":
            return store.begin(member=member, turn=metadata["turn"], run=metadata["run"], keep=metadata["keep"])
        if action == "show":
            return store.show(metadata["id"], member=member, path=host_path(metadata["path"]))
        paths = [host_path(path) for path in metadata["paths"]] if "paths" in metadata else None
        shown = {host_path(path): digest for path, digest in metadata["shown"].items()}
        return store.restore(metadata["id"], member=member, by=metadata["by"], paths=paths, shown=shown)

    hub.vm.checkpoint = checkpoint

    async def history(action, **arguments):
        reply = await use(hub, "file_history", action=action, checkpoint=first, **arguments)
        assert reply.ok
        return json.loads(reply.text)

    unseen = await history("restore", paths=["draft.txt"])
    assert unseen["skipped"] == [str(file)] and "with show" in unseen["note"] and not file.exists()
    shown = await history("show", path="draft.txt")
    assert shown["text"] == "draft" and "ask the owner" in shown["note"]
    unnamed = await history("restore")
    assert unnamed["reasons"] == {str(file): "others_may_have_changed"} and not file.exists()
    if recreated:
        file.write_text("newer")
    result = await history("restore", paths=["draft.txt"])
    if recreated:
        assert result["reasons"] == {str(file): "changed_since_checkpoint"} and file.read_text() == "newer"
    else:
        assert result["restored"] == [str(file)] and file.read_text() == "draft"
