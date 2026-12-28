import base64
import json
import os
import shutil
import stat
from pathlib import Path
from types import SimpleNamespace

import pytest

from raphael_core.agent.data_floor import DataFloor
from raphael_core.brain.db import connect
from raphael_core.brain.settings import SettingsStore
from raphael_core.computer import files_guest
from raphael_core.computer.attachment_transfer import place_attachment
from raphael_core.computer.host_computer import HostComputerTools
from raphael_core.computer.vm import LocalVm
from raphael_core.computer.vm_tools import BROWSER_OPEN, VmTools
from raphael_core.protocol import RpcError
from raphael_core.services.attachment_store import AttachmentStore, attachment_access
from raphael_core.services.attachments import Attachment, MAX_FILE_BYTES
from raphael_core.services.video import place
from .test_host_browser_prompts import prompt_tab
from .test_host_computer import host_call
from .test_vm import CatalogBridge, EmptyHub, desktop


@pytest.mark.parametrize("chosen", [True, False])
@pytest.mark.parametrize("route", ["host", "vm"])
async def test_transfer_follows_the_project_rule_of_any_write(route, chosen, desktop, tmp_path, monkeypatch):
    vm, target, _ = desktop
    conn = connect(":memory:")
    settings = SettingsStore(conn)
    vm.settings = settings
    store = AttachmentStore(tmp_path, conn)
    file = store.save(Attachment("owner.png", "image/png", b"image"), ownership="conversation:1")
    host = HostComputerTools(vm, conn, BROWSER_OPEN, attachments=store)
    team = host.folders(1)[1] if route == "host" else Path(target.shared)
    project = team / "attachments"
    project.mkdir(parents=True, exist_ok=True)
    elsewhere = tmp_path / "chosen-project"
    elsewhere.mkdir()
    settings.set("project_folders", [str(elsewhere), str(project)])
    if chosen:
        settings.set("member_work_folder", {"0": str(elsewhere), "1": str(elsewhere)})
    monkeypatch.setattr(vm, "local_folders", lambda member: (tmp_path / "own-work", team))
    with attachment_access("conversation:1"):
        if route == "host":
            monkeypatch.setattr(host, "folders", lambda member: (tmp_path / "own-work", team))
            copied = await host_call(host, "attachment_to_computer", {"id": file.stored_id})
        else:
            hub = VmTools(EmptyHub(), vm, attachments=store, bridge=CatalogBridge)
            await hub.prepare()
            transfer = next(tool for tool in hub.offered() if tool.name == "attachment_to_computer")
            copied = await hub.call(transfer.key, {"id": file.stored_id}, approver="auto")
    if chosen:
        assert not copied.ok and copied.kind == "forbidden", copied
        assert list(project.iterdir()) == []
    else:
        assert copied.ok, copied
        assert (project / "owner.png").read_bytes() == b"image"


def test_copy_writes_no_bytes_after_the_destination_is_swapped_for_a_junction(tmp_path, monkeypatch):
    source = tmp_path / "source.txt"
    source.write_bytes(b"content")
    destination = tmp_path / "attachments"
    outside = tmp_path / "outside"
    outside.mkdir()
    mkdir, copy = Path.mkdir, shutil.copyfileobj
    copied = []

    def swap(path, *args, **kwargs):
        mkdir(path, *args, **kwargs)
        if path == destination:
            path.rename(tmp_path / "original")
            if os.name == "nt":
                import _winapi
                _winapi.CreateJunction(str(outside), str(path))
            else:
                path.symlink_to(outside, target_is_directory=True)

    def observe(reader, writer, *args):
        copy(reader, writer, *args)
        writer.flush()
        copied.extend(path.read_bytes() for path in outside.iterdir())

    monkeypatch.setattr(Path, "mkdir", swap)
    monkeypatch.setattr(shutil, "copyfileobj", observe)
    with pytest.raises((ValueError, OSError)):
        place(source, destination)
    assert copied == []
    assert list(outside.iterdir()) == []


@pytest.mark.parametrize("name, size", [
    ("\u6587" * 80 + ".mp4", 8),
    ("limit.mp4", 32 * 1024 * 1024),
    ("too-large.mp4", 32 * 1024 * 1024 + 1),
])
async def test_remote_attachment_obeys_byte_limits_on_names_and_content(tmp_path, monkeypatch, name, size):
    store = AttachmentStore(tmp_path, connect(":memory:"))
    file = store.save(Attachment(name, "video/mp4", b"video"), ownership="conversation:1")
    with file.source_path.open("r+b") as stream:
        stream.truncate(size)
    team = tmp_path / "team"
    team.mkdir()
    opened = files_guest.Folder.open
    writes = []

    def open_guest(folder, name, flags, mode=0o644):
        if len(name.encode("utf-8")) > 255:
            raise OSError("guest filename too long")
        return opened(folder, name, flags, mode)

    async def request(target, action):
        writes.append(action["path"])
        if size > 1024:
            assert len(base64.b64decode(action["data"])) == size
            return {"size": size}
        path = team.as_posix() + action["path"].removeprefix("/home/cua/team")
        return files_guest.handle({**action, "path": path, "roots": [team.as_posix()]})

    monkeypatch.setattr(files_guest.Folder, "open", open_guest)
    with attachment_access("conversation:1"):
        result = await place_attachment(store, {"id": file.stored_id}, None,
                                        vm=SimpleNamespace(file_request=request), target=SimpleNamespace(remote=True))
    if size > 32 * 1024 * 1024:
        assert not result.ok and result.kind == "file_too_large"
        assert "32 MiB" in result.text and "too large" in result.text
        assert writes == []
    else:
        assert result.ok, result
        assert writes == [f"/home/cua/team/attachments/{name}"]
        if size < 1024:
            assert (team / "attachments" / name).read_bytes() == file.source_path.read_bytes()


def test_attachment_owner_is_checked_even_when_the_id_is_known(tmp_path):
    store = AttachmentStore(tmp_path, connect(":memory:"))
    file = store.save(Attachment("owner.png", "image/png", b"image"), ownership="conversation:1")
    assert store.owned_path(file.stored_id, "conversation:1").read_bytes() == b"image"
    for key in (file.stored_id, "not-an-id", "../" + file.stored_id):
        with pytest.raises(RpcError):
            store.owned_path(key, "conversation:2")


def test_data_floor_lets_any_conversation_read_an_attachment_and_none_write_it(tmp_path):
    conn = connect(":memory:")
    store = AttachmentStore(tmp_path, conn)
    file = store.save(Attachment("owner.txt", "text/plain", b"notes"), ownership="conversation:1")
    floor = DataFloor(conn, environ={"RAPHAEL_DATA_DIR": str(tmp_path)})
    args = {"command": f"Get-Content -LiteralPath '{file.source_path}' -Raw"}
    for scope in (None, "conversation:1", "conversation:2"):
        with attachment_access(scope):
            assert floor.access("local__local_exec", args) is None
            assert floor.access("local__local_exec", {"command": args["command"] + " > copy.txt"}) == "write"
            assert floor.access("local__local_exec", {"command": f"Remove-Item '{file.source_path}'"}) == "write"


def test_a_member_names_a_file_of_any_conversation_by_its_id(tmp_path):
    store = AttachmentStore(tmp_path, connect(":memory:"))
    file = store.save(Attachment("plan.html", "text/html", b"<td>pstack</td>"), ownership="conversation:1")
    upload = store.save(Attachment("draft.txt", "text/plain", b"draft"), ownership="upload")
    with attachment_access("conversation:2"):
        [found] = store.select([file.stored_id])
        assert found["name"] == "plan.html"
        with pytest.raises(RpcError):
            store.select([upload.stored_id])
        with pytest.raises(RpcError):
            store.select([1])


def test_placement_uses_the_sidecar_name_and_preserves_each_copy(tmp_path):
    store = AttachmentStore(tmp_path, connect(":memory:"))
    file = store.save(Attachment("Owner image.png", "image/png", b"image"), ownership="conversation:1")
    source = store.owned_path(file.stored_id, "conversation:1")
    team = tmp_path / "team"
    assert place(source, team / "attachments", store.transfer_name(source)) == "Owner image.png"
    first = team / "attachments" / "Owner image.png"
    first.write_bytes(b"changed")
    assert place(source, first.parent, store.transfer_name(source)) == "Owner image (2).png"
    assert first.read_bytes() == b"changed"
    assert first.with_name("Owner image (2).png").read_bytes() == source.read_bytes() == b"image"


def test_a_failed_copy_never_publishes_a_partial_file(tmp_path, monkeypatch):
    source = tmp_path / "source"
    source.write_bytes(b"image")
    folder = tmp_path / "team" / "attachments"

    def fail(reader, writer, size):
        writer.write(reader.read(1))
        raise OSError("copy failed")

    monkeypatch.setattr("shutil.copyfileobj", fail)
    with pytest.raises(OSError, match="copy failed"):
        place(source, folder, "image.png")
    assert list(folder.iterdir()) == []


@pytest.mark.parametrize("linked", ["attachments", "source.png"])
def test_a_linked_placement_directory_or_name_is_refused(tmp_path, linked):
    from agent.test_owner_files import _link_folder
    source, outside, folder = tmp_path / "source.png", tmp_path / "outside", tmp_path / "team" / "attachments"
    source.write_bytes(b"image")
    outside.mkdir()
    link = folder if linked == folder.name else folder / linked
    link.parent.mkdir(parents=True)
    _link_folder(link, outside)
    with pytest.raises((ValueError, OSError)):
        place(source, folder, source.name)
    assert list(outside.iterdir()) == [] and [path.name for path in folder.iterdir()] == [linked] * (link != folder)


def test_missing_oversize_and_reserved_attachments_are_refused(tmp_path):
    store = AttachmentStore(tmp_path, connect(":memory:"))
    file = store.save(Attachment("image.png", "image/png", b"image"), ownership="conversation:1")
    path = store.owned_path(file.stored_id, "conversation:1")
    meta = path.with_name(path.name + ".json")
    meta.write_text(json.dumps({"name": "COM\u00b9.png", "mime": "image/png"}), encoding="utf-8")
    with pytest.raises(ValueError):
        store.transfer_name(path)
    with path.open("r+b") as stream:
        stream.truncate(MAX_FILE_BYTES + 1)
    with pytest.raises(RpcError):
        store.owned_path(file.stored_id, "conversation:1")
    path.unlink()
    with pytest.raises(RpcError):
        store.owned_path(file.stored_id, "conversation:1")


async def test_transfer_refuses_an_attachment_without_a_sidecar_name(tmp_path):
    store = AttachmentStore(tmp_path, connect(":memory:"))
    file = store.save(Attachment("image.png", "image/png", b"image"), ownership="conversation:1")
    path = file.source_path
    path.with_name(path.name + ".json").write_text(json.dumps({"mime": "image/png"}), encoding="utf-8")
    with attachment_access("conversation:1"):
        result = await place_attachment(store, {"id": file.stored_id}, tmp_path / "team")
    assert not result.ok
    assert not (tmp_path / "team").exists()


async def test_remote_vm_refuses_a_link_at_the_transfer_name(tmp_path, monkeypatch):
    store = AttachmentStore(tmp_path, connect(":memory:"))
    file = store.save(Attachment("owner.png", "image/png", b"image"), ownership="conversation:1")
    team = tmp_path / "team"
    team.mkdir()
    original = files_guest.Folder.stat

    def info(folder, name):
        return SimpleNamespace(st_mode=stat.S_IFLNK) if name == file.name else original(folder, name)

    async def request(target, action):
        path = str(team) + action["path"].removeprefix("/home/cua/team")
        return files_guest.handle({**action, "path": path.replace("\\", "/"), "roots": [team.as_posix()]})

    monkeypatch.setattr(files_guest.Folder, "stat", info)
    with attachment_access("conversation:1"):
        result = await place_attachment(store, {"id": file.stored_id}, None,
                                        vm=SimpleNamespace(file_request=request), target=SimpleNamespace(remote=True))
    assert not result.ok
    assert list((team / "attachments").iterdir()) == []


async def test_vm_tool_takes_the_owner_image_by_index(desktop, tmp_path):
    vm, target, _ = desktop
    store = AttachmentStore(tmp_path, connect(":memory:"))
    file = store.save(Attachment("owner.png", "image/png", b"image"), ownership="conversation:1")
    hub = VmTools(EmptyHub(), vm, attachments=store, bridge=CatalogBridge)
    await hub.prepare()
    tools = {tool.name: tool for tool in hub.offered()}
    transfer = tools["attachment_to_computer"]
    assert transfer.tier == tools["copy_from_owner"].tier
    with attachment_access("conversation:1", indexes=[file.stored_id]):
        copied = await hub.call(transfer.key, {"index": 1}, approver="auto")
    assert copied.ok, copied
    assert json.loads(copied.text)["computer_path"] == "/home/cua/team/attachments/owner.png"
    assert (Path(target.shared) / "attachments" / "owner.png").read_bytes() == b"image"
    with attachment_access("conversation:2"):
        assert not (await hub.call(transfer.key, {"id": file.stored_id}, approver="auto")).ok


async def test_host_tool_path_works_in_browser_upload_and_downloads_keep_ownership(tmp_path):
    conn = connect(":memory:")
    store = AttachmentStore(tmp_path, conn)
    tools = HostComputerTools(LocalVm(tmp_path, settings=SettingsStore(conn)), conn, BROWSER_OPEN, attachments=store)
    file = store.save(Attachment("owner.png", "image/png", b"image"), ownership="conversation:3")
    with attachment_access("conversation:3"):
        copied = await host_call(tools, "attachment_to_computer", {"id": file.stored_id})
        host_path = Path(json.loads(copied.text)["host_path"])
        assert host_path.read_bytes() == b"image"
        workspace = tools.folders(1)[0]
        workspace.mkdir(parents=True, exist_ok=True)
        browser, tab = prompt_tab(workspace, tools.browser)
        browser._event("Page.fileChooserOpened", {"frameId": "frame", "mode": "selectSingle", "backendNodeId": 7}, "session")
        uploaded = await tools.upload(1, browser, tab, {"chooser_id": tab.chooser["chooser_id"], "paths": [str(host_path)]}, "user")
        assert uploaded["files"] == ["owner.png"]
        attached = await host_call(tools, "attach_file", {"path": str(host_path)})
        download, = await tools.attach_downloads([host_path])
        assert store.original(store.path(json.loads(attached.text)["attachment"]["id"])) == {"member": 1, "path": str(host_path)}
        assert store.original(store.path(download["id"])) is None
        for entry in (json.loads(attached.text)["attachment"], download):
            assert store.owned_path(entry["id"]).read_bytes() == b"image"
            assert (await host_call(tools, "attachment_to_computer", {"id": entry["id"]})).ok
            with pytest.raises(RpcError):
                store.owned_path(entry["id"], "conversation:4")


@pytest.mark.parametrize("name, opens", [("report.html", True), ("notes.TXT", True),
                                         ("changes.diff", True), ("run.sh", True), ("Makefile", True), ("report.unknown", False)])
async def test_a_member_is_told_when_the_owner_cannot_open_the_file_it_attached(tmp_path, name, opens):
    conn = connect(":memory:")
    store = AttachmentStore(tmp_path, conn)
    tools = HostComputerTools(LocalVm(tmp_path, settings=SettingsStore(conn)), conn, BROWSER_OPEN, attachments=store)
    workspace = tools.folders(1)[0]
    workspace.mkdir(parents=True, exist_ok=True)
    (workspace / name).write_text("+ added", encoding="utf-8")
    with attachment_access("conversation:3"):
        told = json.loads((await host_call(tools, "attach_file", {"path": str(workspace / name)})).text)
        assert store.owned_path(told["attachment"]["id"]).read_text(encoding="utf-8") == "+ added"
    assert ("cannot open this type" in told.get("note", "")) is not opens
