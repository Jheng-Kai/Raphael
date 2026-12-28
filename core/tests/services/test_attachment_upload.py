import base64
import asyncio
import mmap
import sqlite3
import threading

import pytest

from raphael_core.protocol import RpcError
from raphael_core.brain.db import connect
from raphael_core.services.attachment_store import AttachmentStore
from raphael_core.services.attachments import MAX_ATTACHMENTS, checked, from_wire
from raphael_core.services.file_reader import read_text


async def test_cancelled_save_never_leaves_an_unowned_file(tmp_path, monkeypatch):
    conn = connect(":memory:")
    store = AttachmentStore(tmp_path, conn)
    release = threading.Event()
    finished = threading.Event()
    started = asyncio.Event()
    loop = asyncio.get_running_loop()
    write = store._write

    def controlled(file):
        loop.call_soon_threadsafe(started.set)
        try:
            assert release.wait(5)
            return write(file)
        finally:
            finished.set()

    monkeypatch.setattr(store, "_write", controlled)
    pending = asyncio.create_task(store.save_async(checked("notes.txt", "text/plain", b"abc"),
                                                    ownership="conversation:1"))
    await asyncio.wait_for(started.wait(), 5)
    pending.cancel()
    await asyncio.sleep(0)
    release.set()
    with pytest.raises(asyncio.CancelledError):
        await pending
    assert await asyncio.to_thread(finished.wait, 5)
    owned = {row[0] for row in conn.execute("SELECT id FROM attachment_owners")}
    assert {path.name for path in store.root.glob("*.txt")} == owned
    assert {path.stem for path in store.root.glob("*.json")} == owned


async def test_upload_finish_can_retry_after_ownership_insertion_fails(tmp_path):
    conn = connect(":memory:")
    store = AttachmentStore(tmp_path, conn)
    token = (await store.upload({"action": "begin", "name": "notes.txt", "mime": "text/plain", "size": 3}))["token"]
    await store.upload({"action": "append", "token": token, "offset": 0, "data": "YWJj"})
    conn.execute("CREATE TRIGGER reject_file BEFORE INSERT ON attachment_owners "
                 "BEGIN SELECT RAISE(ABORT, 'ownership unavailable'); END")
    with pytest.raises(sqlite3.IntegrityError, match="ownership unavailable"):
        await store.upload({"action": "finish", "token": token})
    assert [path.name for path in store.root.iterdir()] == [token + ".part"]
    conn.execute("DROP TRIGGER reject_file")
    item = await store.upload({"action": "finish", "token": token})
    assert store.path(item["stored_id"]).read_bytes() == b"abc"
    assert conn.execute("SELECT scope FROM attachment_owners").fetchone()[0] == "upload"


@pytest.mark.asyncio
@pytest.mark.parametrize("suffix", ["msc", "pif", "scf", "sct", "wsc", "application", "gadget", "diagcab", "unknown"])
async def test_native_open_refuses_unreviewed_file_associations(tmp_path, suffix):
    store = AttachmentStore(tmp_path)
    file = store.save(checked(f"invoice.{suffix}", "application/octet-stream", b"synthetic attachment"))
    with pytest.raises(RpcError, match="cannot be opened"):
        await store.open_path({"id": file.stored_id})
    assert (await store.get({"id": file.stored_id}))["data"]


@pytest.mark.asyncio
@pytest.mark.parametrize("suffix", ["txt", "html", "pdf", "png", "mp4", "flac", "zip", "docx"])
async def test_native_open_retains_reviewed_document_media_and_archive_types(tmp_path, suffix):
    from raphael_core.services.attachments import Attachment
    store = AttachmentStore(tmp_path)
    file = store.save(Attachment(f"report.{suffix}", "application/octet-stream", b"synthetic attachment"))
    assert (await store.open_path({"id": file.stored_id}))["path"] == str(store.path(file.stored_id))


@pytest.mark.asyncio
@pytest.mark.parametrize(("name", "mime"), [("office.png", "image/png"), ("clip.mp4", "video/mp4"), ("note.m4a", "audio/mp4")])
async def test_the_path_of_a_stored_file_names_the_type_it_was_stored_as(tmp_path, name, mime):
    from raphael_core.services.attachments import Attachment
    store = AttachmentStore(tmp_path)
    file = store.save(Attachment(name, mime, b"synthetic attachment"))
    assert await store.open_path({"id": file.stored_id}) == {"path": str(store.path(file.stored_id)), "mime": mime}


@pytest.mark.asyncio
async def test_chunked_upload_is_atomic_mapped_and_read_by_existing_text_reader(tmp_path):
    store = AttachmentStore(tmp_path)
    token = (await store.upload({"action":"begin","name":"notes.txt","mime":"text/plain","size":6}))["token"]
    assert not list(store.root.glob("*.txt"))
    for offset, value in [(0,b"abc"),(3,b"def")]:
        await store.upload({"action":"append","token":token,"offset":offset,"data":base64.b64encode(value).decode()})
    item = await store.upload({"action":"finish","token":token})
    attachment = from_wire([item], store.resolve)[0]
    try:
        assert isinstance(attachment.data, mmap.mmap)
        assert attachment.data[:] == b"abcdef"
        assert "abcdef" in read_text(attachment)["text"]
        assert store.save(attachment) is attachment
        assert attachment.metadata()["size"] == 6
    finally:
        attachment.data.close()


def test_a_copy_saved_with_a_message_and_sent_again_by_its_id_keeps_the_name_the_request_gives_it(tmp_path):
    store = AttachmentStore(tmp_path)
    saved = store.save(checked("image.png", "image/png", b"\x89PNG\r\n\x1a\nsynthetic"))
    for item, name in [({"stored_id": saved.stored_id, "name": "  image.png "}, "image.png"),
                       ({"stored_id": saved.stored_id}, saved.stored_id),
                       ({"stored_id": saved.stored_id, "name": 7}, saved.stored_id)]:
        attachment = from_wire([item], store.resolve)[0]
        try:
            assert (attachment.name, attachment.mime, attachment.stored_id) == (name, "image/png", saved.stored_id)
        finally:
            attachment.data.close()


@pytest.mark.asyncio
async def test_a_chunked_upload_keeps_its_own_name_whatever_a_later_request_calls_it(tmp_path):
    store = AttachmentStore(tmp_path)
    token = (await store.upload({"action": "begin", "name": "notes.txt", "mime": "text/plain", "size": 3}))["token"]
    await store.upload({"action": "append", "token": token, "offset": 0, "data": base64.b64encode(b"abc").decode()})
    item = await store.upload({"action": "finish", "token": token})
    attachment = from_wire([{**item, "name": "other.txt"}], store.resolve)[0]
    try:
        assert attachment.name == "notes.txt"
    finally:
        attachment.data.close()


@pytest.mark.asyncio
async def test_upload_refuses_replays_wrong_sizes_and_unfinished_publication(tmp_path):
    store = AttachmentStore(tmp_path)
    token = (await store.upload({"action":"begin","name":"notes.txt","mime":"text/plain","size":3}))["token"]
    for params in [{"action":"finish"},{"action":"append","offset":1,"data":"YQ=="},{"action":"append","offset":0,"data":"YWFhYQ=="}]:
        with pytest.raises(RpcError):
            await store.upload({**params,"token":token})
    await store.upload({"action":"abort","token":token})
    assert not list(store.root.iterdir())
    with pytest.raises(RpcError):
        await store.upload({"action":"append","token":token,"offset":0,"data":"YQ=="})


@pytest.mark.asyncio
async def test_limits_are_checked_from_metadata_before_large_allocation(tmp_path):
    store = AttachmentStore(tmp_path)
    assert MAX_ATTACHMENTS == 20
    for mime, limit in [("application/pdf",250*1024*1024),("video/mp4",1024*1024*1024)]:
        token = (await store.upload({"action":"begin","name":"sample.bin","mime":mime,"size":limit}))["token"]
        with pytest.raises(RpcError):
            await store.upload({"action":"append","token":token,"offset":0,"data":base64.b64encode(b"a" * (1024*1024+1)).decode()})
        with pytest.raises(RpcError):
            await store.upload({"action":"begin","name":"sample.bin","mime":mime,"size":limit+1})
        await store.upload({"action":"abort","token":token})


@pytest.mark.asyncio
@pytest.mark.parametrize("suffix", ["tgz", "exe", "unknown", "pdf"])
async def test_a_copy_for_the_clipboard_takes_any_type_under_the_name_it_was_sent_with(tmp_path, suffix):
    store = AttachmentStore(tmp_path)
    from raphael_core.services.attachments import Attachment
    file = store.save(Attachment(f"季度報告.{suffix}", "application/octet-stream", b"synthetic attachment"))
    copied = (await store.copy_path({"id": file.stored_id, "name": f"季度報告.{suffix}"}))["path"]
    assert copied.endswith(f"季度報告.{suffix}")
    with open(copied, "rb") as handle:
        assert handle.read() == b"synthetic attachment"


@pytest.mark.asyncio
async def test_only_a_file_a_member_attached_knows_where_its_original_is(tmp_path):
    from raphael_core.services.attachments import Attachment
    store = AttachmentStore(tmp_path)
    place = {"member": 2, "path": "/home/cua/workspace/report.pdf"}
    sent = store.save(Attachment("report.pdf", "application/pdf", b"synthetic attachment"))
    attached = store.save(Attachment("report.pdf", "application/pdf", b"synthetic attachment", origin=place))
    forged = store.save(Attachment("report.pdf", "application/pdf", b"synthetic attachment", origin={**place, "member": "2"}))
    assert await store.original_place({"id": attached.stored_id}) == place
    for file in (sent, forged):
        with pytest.raises(RpcError, match="original is unavailable"):
            await store.original_place({"id": file.stored_id})


@pytest.mark.asyncio
async def test_the_copy_before_stays_until_the_next_and_a_shown_name_is_never_a_path(tmp_path):
    from pathlib import Path
    store = AttachmentStore(tmp_path)
    file = store.save(checked("note.txt", "text/plain", b"synthetic attachment"))
    first = Path((await store.copy_path({"id": file.stored_id, "name": r"..\..\evil.txt"}))["path"])
    assert first.name == "evil.txt" and first.parent.parent == store.root / "clipboard"
    second = Path((await store.copy_path({"id": file.stored_id, "name": "CON.txt"}))["path"])
    assert first.exists() and second.name == file.stored_id
    third = Path((await store.copy_path({"id": file.stored_id, "name": "COM¹.txt"}))["path"])
    assert not first.exists() and second.exists() and third.name == file.stored_id


@pytest.mark.asyncio
@pytest.mark.parametrize("names", [("f" * 32, "0" * 32), ("0" * 32, "f" * 32)])
async def test_the_copy_before_is_told_by_its_order_never_by_a_file_time_windows_sets_in_steps(tmp_path, monkeypatch, names):
    import os
    import uuid
    from pathlib import Path
    store = AttachmentStore(tmp_path)
    file = store.save(checked("note.txt", "text/plain", b"synthetic attachment"))
    made = iter(names + ("1" * 32,))
    monkeypatch.setattr(uuid, "uuid4", lambda: uuid.UUID(next(made)))
    first = Path((await store.copy_path({"id": file.stored_id}))["path"])
    second = Path((await store.copy_path({"id": file.stored_id}))["path"])
    tick = first.parent.stat().st_mtime_ns
    for folder in (first.parent, second.parent):
        os.utime(folder, ns=(tick, tick))
    third = Path((await store.copy_path({"id": file.stored_id}))["path"])
    assert (first.exists(), second.exists(), third.exists()) == (False, True, True)


@pytest.mark.parametrize(("name", "kind"), [
    ("status.PY", "code"), ("app.tsx", "code"), ("task.rs", "code"), ("run.sh", "code"), ("build.ps1", "code"),
    ("changes.diff", "diff"), ("fix.patch", "diff"), ("Makefile", "text"), ("notes.txt", "text"), ("session.log", "text"),
    *((f"test.{ext}", "code") for ext in "json jsonl xml yaml yml toml ini cfg conf sql css".split()),
])
async def test_stored_source_is_read_as_text_without_opening_it_in_the_system(tmp_path, name, kind):
    store = AttachmentStore(tmp_path)
    value = '<b title="test">&</b>\n'
    file = store.save(checked(name, "application/octet-stream", value.encode()))
    result = await store.read({"id": file.stored_id})
    assert result["kind"] == kind and result["name"] == name
    assert result["text"] == value and result["size"] == len(value) and not result["truncated"]
    assert "path" not in result
    assert result["external"] == name.endswith((".txt", ".log", ".json", ".jsonl", ".xml", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf"))
    if name.endswith((".PY", ".tsx", ".sh", ".ps1", ".diff", ".patch")) or name == "Makefile":
        with pytest.raises(RpcError, match="cannot be opened"):
            await store.open_path({"id": file.stored_id})


@pytest.mark.parametrize(("name", "kind"), [
    ("old.xls", "external"), ("old.doc", "external"), ("old.ppt", "external"), ("draft.odt", "external"),
    ("picture.png", "external"), ("track.wav", "external"), ("movie.mp4", "external"),
    ("archive.zip", "external"), ("run.exe", "unsupported"), ("pack.bin", "unsupported"),
])
async def test_only_reviewed_file_types_can_leave_the_reader(tmp_path, name, kind):
    from raphael_core.services.attachments import Attachment
    store = AttachmentStore(tmp_path)
    file = store.save(Attachment(name, "text/plain", b"sample"))
    assert await store.read({"id": file.stored_id}) == {"kind": kind}


@pytest.mark.parametrize(("name", "kind"), [
    ("paper.PDF", "pdf"), ("show.html", "html"), ("note.htm", "html"),
    ("read.md", "markdown"), ("notes.Markdown", "markdown"), ("table.csv", "csv"), ("table.tsv", "tsv"), ("sheet.XLSX", "xlsx"),
    ("draft.docx", "docx"), ("deck.pptx", "pptx"), ("image.svg", "svg"),
])
async def test_document_views_supply_metadata_only_and_preserve_the_reviewed_external_path(tmp_path, name, kind):
    from raphael_core.services.attachments import Attachment
    store = AttachmentStore(tmp_path)
    file = store.save(Attachment(name, "application/octet-stream", b"private"))
    params = {"id": file.stored_id}
    assert await store.read(params) == {"kind": kind, "name": name, "size": 7, "external": True}
    assert (await store.open_path(params))["path"] == str(store.path(file.stored_id))


@pytest.mark.parametrize("encoding", ["utf-8-sig", "utf-16", "cp1252"])
async def test_file_reader_decodes_text_and_refuses_binary_under_a_text_name(tmp_path, encoding):
    store = AttachmentStore(tmp_path)
    text = "café\r\n\nend"
    file = store.save(checked("name.txt", "text/plain", text.encode(encoding)))
    assert (await store.read({"id": file.stored_id}))["text"] == "café\n\nend"
    for name in ("untitled", "tool.sh", "data.txt"):
        file = store.save(checked(name, "application/octet-stream", b"\0" + b"x" * 2000))
        assert await store.read({"id": file.stored_id}) == {"kind": "binary"}


async def test_the_file_reader_caps_bytes_and_lines_without_splitting_characters_and_gives_the_total(tmp_path):
    store = AttachmentStore(tmp_path)
    limit = 2 * 1024 * 1024
    for value, shown in [("x\n" * 20000, "x\n" * 20000), ("x\n" * 20001, "x\n" * 20000),
                         ("x" * limit, "x" * limit), ("x" * (limit - 1) + "€", "x" * (limit - 1))]:
        file = store.save(checked("words.txt", "text/plain", value.encode()))
        result = await store.read({"id": file.stored_id})
        assert result["text"] == shown
        assert result["truncated"] == (shown != value)
        assert result["size"] == len(value.encode())


async def test_the_file_reader_only_accepts_owned_stored_files(tmp_path):
    conn = connect(":memory:")
    store = AttachmentStore(tmp_path, conn)
    staged = store.save(checked("name.py", "text/plain", b"1"), ownership="upload")
    gone = store.save(checked("name.txt", "text/plain", b"2"))
    store.path(gone.stored_id).unlink()
    for key in (staged.stored_id, gone.stored_id, "../../name.py"):
        for read in (store.read, store.open_path):
            with pytest.raises(RpcError):
                await read({"id": key})
