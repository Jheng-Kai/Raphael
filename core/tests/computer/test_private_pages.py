import sqlite3
from contextlib import closing
from unittest.mock import AsyncMock

import pytest

from raphael_core.brain import db
from raphael_core.brain.settings import SettingsStore
from raphael_core.computer.vm import LocalVm, Result, VmError
from raphael_core.computer.vm_tools import VmTools
from raphael_core.services.attachment_store import AttachmentStore

from .test_seat_tools import window
from .test_vm import Bridge, EmptyHub, Runtime, container


def open_hub(tmp_path, conn, engine):
    settings = SettingsStore(conn)
    settings.set("computer_vm_mode", "shared")
    vm = LocalVm(tmp_path, settings=settings, runner=engine, conn=conn)
    return VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Bridge)


async def test_marks_survive_reopening_and_follow_the_original_window_without_storing_values(tmp_path, monkeypatch):
    path, engine = tmp_path / "computer.db", Runtime()
    with closing(db.connect(path)) as conn:
        hub = open_hub(tmp_path, conn, engine)
        first, second = await hub.vm.seat(1), await hub.vm.seat(2)
        engine.raw = container(hub.vm, first, engine)
        hub.page_windows[first.key, "page"] = ("session", 10, 99)
        hub._protect_page(first, "page", "https://example.com/form?value=sample-private", ["field"],
                          tab_id="one", fields=[("main", "textbox", "sample-label")])
        hub._protect_page(first, "page", "https://example.com/form", ["second"], tab_id="one")
        assert not conn.in_transaction
        saved = repr([tuple(row) for row in conn.execute("SELECT * FROM computer_private_pages")])
        assert "sample-private" not in saved and "sample-label" not in saved
        await hub.aclose()
    with closing(db.connect(path)) as conn:
        hub = open_hub(tmp_path, conn, engine)
        await hub.vm.recover()
        monkeypatch.setattr(hub.vm, "window_bounds", AsyncMock(return_value={"windows": [window(10, 1300)]}))
        assert await hub._shared_private_picture(second)
        page = {"target_id": "page", "tab_id": "one", "url": "https://other.example", "snapshot": {"complete": True}}
        for refs in ([{"ref": "field"}], [{"ref": "second"}]):
            hub._observe_page(first, {**page, "refs": refs})
            assert await hub._private_picture(first, {})
        hub._observe_page(first, {**page, "refs": []})
        assert not await hub._shared_private_picture(second)
        assert not conn.execute("SELECT * FROM computer_private_pages").fetchall()
        await hub.aclose()


async def test_only_a_confirmed_stop_releases_every_mark_of_that_computer(conn, tmp_path, monkeypatch):
    engine = Runtime()
    hub = open_hub(tmp_path, conn, engine)
    first, second = await hub.vm.seat(1), await hub.vm.seat(2)
    other = hub.vm.target_for("", first.key)
    engine.raw = container(hub.vm, first, engine)
    for target in (first, second, other):
        hub._protect_page(target, "page", "https://example.com", ["field"], tab_id="tab")

    async def fail_stop(args, **kwargs):
        if args[0] == "stop":
            return Result(1)
        return await engine(args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(hub.vm, "run", fail_stop)
        with pytest.raises(VmError, match="stop_failed"):
            await hub.vm.stop(first)
    assert await hub._private_picture(first, {}) and await hub._private_picture(second, {})
    await hub.vm.stop(first)
    reopened = open_hub(tmp_path, conn, engine)
    for current in (hub, reopened):
        assert not await current._private_picture(first, {})
        assert not await current._private_picture(second, {})
        assert await current._private_picture(other, {})
        await current.aclose()


async def test_a_failed_write_cannot_release_an_existing_mark(conn, tmp_path):
    hub = open_hub(tmp_path, conn, Runtime())
    target = await hub.vm.seat(1)
    hub._protect_page(target, "page", "https://example.com", ["field"], tab_id="one")
    conn.execute("PRAGMA query_only = ON")
    try:
        with pytest.raises(sqlite3.OperationalError):
            hub._observe_page(target, {"target_id": "page", "tab_id": "one", "url": "https://other.example",
                                       "snapshot": {"complete": True}, "refs": []})
        assert await hub._private_picture(target, {})
    finally:
        conn.execute("PRAGMA query_only = OFF")
        await hub.aclose()
