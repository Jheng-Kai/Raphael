import asyncio
from types import SimpleNamespace

import pytest

from raphael_core.protocol import RpcError
from raphael_core.remote import Remote
from .test_host_viewer import Cdp, fake_tab, host_viewer


@pytest.fixture
async def cast(tmp_path):
    viewer, browser = host_viewer(tmp_path)
    browser.cdp = Cdp(browser)
    tab = fake_tab(browser, 1, 10)
    tab.viewport = (1280, 700)
    app = SimpleNamespace(desktop_viewer=viewer, agent=SimpleNamespace(
        conversations=SimpleNamespace(get=lambda conversation, member: None)), register=lambda *args: None)
    gate = Remote(app)

    async def call(method, *, connection=7, **params):
        return await gate.call(dict(peer="phone", method=method, connection=connection, params=params))

    try:
        view = await call("viewer.open", member_id=1, conversation_id=10)
        assert set(view) == {"target", "version", "kind", "lease_ms", "can_control", "held"}
        assert view["kind"] == "browser" and not view["held"]
        ref = {key: view[key] for key in ("target", "version")}
        yield viewer, browser, tab, call, ref
    finally:
        await gate.aclose()
        await viewer.aclose()


async def test_only_new_pictures_of_the_selected_tab_leave_the_viewer(cast):
    viewer, browser, tab, call, ref = cast
    frame = await asyncio.wait_for(call("viewer.frame", **ref), 3)
    assert frame["seq"] == 1 and frame["mime"] == "image/jpeg"
    assert set(frame) == {"target", "version", "seq", "kind", "data", "mime", "width", "height", "pointer"}
    assert (frame["width"], frame["height"]) == (1280, 700)
    with pytest.raises(RpcError):
        await call("viewer.renew", **ref, connection=8)
    pending = asyncio.create_task(call("viewer.frame", **ref))
    browser.cdp.frame(tab.session)
    await asyncio.sleep(0.05)
    assert not pending.done()
    fake_tab(browser, 1, 10, turn_id=123)
    with pytest.raises(RpcError):
        await asyncio.wait_for(pending, 3)
    assert not viewer.sessions


async def test_expiry_and_disconnect_close_the_exact_view(cast):
    viewer, browser, tab, call, ref = cast
    await call("link.closed", connection=6)
    assert (await call("viewer.renew", **ref))["target"] == ref["target"]
    next(iter(viewer.sessions.values())).expires = 0
    with pytest.raises(RpcError):
        await call("viewer.frame", **ref)
    assert not viewer.sessions
    await call("viewer.open", member_id=1, conversation_id=10)
    await call("link.closed")
    assert not viewer.sessions and not viewer.host_peers


async def test_input_is_bound_to_the_held_picture_and_handback_releases_every_press(cast, caplog):
    viewer, browser, tab, call, ref = cast
    await call("viewer.frame", **ref)
    with pytest.raises(RpcError):
        await call("viewer.control", **dict(ref, version=999), held=True)
    assert (await call("viewer.control", **ref, held=True))["held"]
    assert viewer.owners["host:1"] in viewer.sessions and browser.held[1] is tab
    with pytest.raises(RpcError):
        await call("viewer.input", **dict(ref, target="0"*32), kind="text", text="wrong target")
    with pytest.raises(RpcError):
        await call("viewer.input", **dict(ref, version=2), kind="text", text="wrong version")
    for kind in ("text", "paste"):
        await call("viewer.input", **ref, kind=kind, text="private input")
    await call("viewer.input", **ref, kind="move", x=27, y=44)
    await call("viewer.input", **ref, kind="scroll", x=28, y=43, dx=0, dy=1)
    await call("viewer.input", **ref, kind="click", x=20, y=40, button="right")
    await call("viewer.input", **ref, kind="down", x=26, y=42, button="left")
    await call("viewer.input", **ref, kind="key", key="Shift", pressed=True)
    session = next(iter(viewer.sessions.values()))
    assert session.host_gate.keys and session.host_gate.buttons
    assert "private input" not in repr(session) and "private input" not in caplog.text
    assert (await call("viewer.control", **ref, held=False))["held"] is False
    assert not viewer.owners and not session.host_gate.keys and not session.host_gate.buttons
    calls = browser.cdp.calls
    assert [args["text"] for method, args, _ in calls if method == "Input.insertText"] == ["private input"] * 2
    assert [args["type"] for method, args, _ in calls if method.startswith("Input.") and "type" in args][-2:] == [
        "keyUp", "mouseReleased"]
    with pytest.raises(RpcError):
        await call("viewer.input", **ref, kind="text", text="no longer held")


@pytest.mark.parametrize("ending", ["viewer.close", "link.closed", "expired", "changed", "rebound"])
async def test_leaving_the_picture_releases_control(cast, ending):
    viewer, browser, tab, call, ref = cast
    await call("viewer.frame", **ref)
    await call("viewer.control", **ref, held=True)
    await call("viewer.input", **ref, kind="key", key="Control", pressed=True)
    await call("viewer.input", **ref, kind="down", button="right", x=1, y=2)
    session = next(iter(viewer.sessions.values()))
    if ending in ("expired", "changed", "rebound"):
        if ending == "expired":
            session.expires = 0
        elif ending == "rebound":
            tab.session = "replacement"
        else:
            fake_tab(browser, 1, 10, turn_id=8)
        with pytest.raises(RpcError):
            await call("viewer.input", **ref, kind="text", text="late")
    else:
        await call(ending, **ref)
    assert not viewer.sessions and not viewer.owners and not browser.held
    assert not session.host_gate.keys and not session.host_gate.buttons
    assert not any(method == "Input.insertText" for method, _, _ in browser.cdp.calls)


async def test_preview_does_not_accept_control_or_input(cast):
    viewer, browser, tab, call, ref = cast
    await call("viewer.frame", **ref)
    next(iter(viewer.sessions.values())).preview = True
    assert not (await call("viewer.renew", **ref))["can_control"]
    with pytest.raises(RpcError):
        await call("viewer.control", **ref, held=True)
    assert not viewer.owners


def test_screen_events_are_bounded_and_release_through_the_window_gate():
    from raphael_core.computer.phone_input import Input
    from raphael_core.computer.rfb_input import RfbInputGate, frame

    inputs = Input()
    gate = RfbInputGate(lambda: True)
    gate.phase = "ready"
    for event in (dict(kind="move", x=10, y=15), dict(kind="down", x=12, y=15, button="left"),
                  dict(kind="scroll", x=12, y=15, dx=1, dy=0), dict(kind="key", key="Alt", pressed=True)):
        for packet, _ in inputs.events(event, (1280, 900), browser=False):
            assert gate.feed(frame(packet))
    assert gate.keys and gate.pointer
    assert gate.release() and not gate.keys and not gate.pointer
    for event in (dict(kind="move", x=1280, y=30), dict(kind="text", text="a"*8193),
                  dict(kind="key", key="unknown", pressed=True)):
        with pytest.raises(RpcError):
            list(inputs.events(event, (1280, 900), browser=False))


async def test_the_window_and_phone_have_one_keyboard_owner(cast):
    viewer, browser, tab, call, ref = cast
    await call("viewer.frame", **ref)
    await call("viewer.control", **ref, held=True)
    await call("viewer.input", **ref, kind="key", key="Shift", pressed=True)
    phone = next(iter(viewer.sessions.values()))
    window = await viewer.open({"member_id": 1, "conversation_id": 10})
    token = window["session"]
    assert await viewer._register_peer(token, 0, "window")
    try:
        await viewer.control({"session": token, "held": True})
        assert viewer.owners == {"host:1": token}
        assert not phone.host_gate.keys
        with pytest.raises(RpcError):
            await call("viewer.input", **ref, kind="text", text="no")
        assert viewer.owners == {"host:1": token}
    finally:
        viewer._unregister_peer(token, "window")
        await viewer.close(window)


async def test_another_conversation_cannot_see_the_selected_tab(cast):
    viewer, browser, tab, call, ref = cast
    with pytest.raises(RpcError):
        await call("viewer.open", member_id=1, conversation_id=99)
    assert not viewer.sessions and not viewer.owners


async def test_input_errors_do_not_echo_typed_text(cast, monkeypatch, caplog):
    viewer, browser, tab, call, ref = cast
    await call("viewer.frame", **ref)
    await call("viewer.control", **ref, held=True)
    original = browser.command

    async def fail(tab, method, params):
        if method == "Input.insertText":
            raise ValueError(params["text"])
        return await original(tab, method, params)

    monkeypatch.setattr(browser, "command", fail)
    with pytest.raises(RpcError) as error:
        await call("viewer.input", **ref, kind="paste", text="discard this input")
    assert "discard this input" not in str(error.value) + caplog.text


async def test_an_early_frame_of_a_different_size_cannot_replace_the_current_picture(tmp_path):
    import json

    viewer, browser = host_viewer(tmp_path)
    browser.cdp = Cdp(browser)
    tab = fake_tab(browser, 1, 10)
    tab.viewport = (1280, 900)
    try:
        queue = await tab.cast.watch()
        try:
            first = json.loads(await asyncio.wait_for(queue.get(), 1))
            assert (first["width"], first["height"]) == tab.viewport
            tab.cast.frame({"data": "old", "metadata": {"deviceWidth": 1024, "deviceHeight": 720}})
            assert queue.empty()
            tab.cast.frame({"data": "current", "metadata": {"deviceWidth": 1280, "deviceHeight": 900}})
            assert json.loads(queue.get_nowait())["image"] == "current"
        finally:
            await tab.cast.unwatch(queue)
    finally:
        await viewer.aclose()
        await browser.aclose()


async def test_conversation_availability_opens_no_viewer_or_picture(tmp_path):
    viewer, browser = host_viewer(tmp_path)
    browser.cdp = Cdp(browser)
    tab = fake_tab(browser, 1, 10)

    async def listed(method, params):
        assert method == "conversations.list"
        return {"conversations": [{"id": key, "member_id": 1, "path": "hidden"} for key in [10, 11]]}

    app = SimpleNamespace(desktop_viewer=viewer, register=lambda *args: None, call=listed)
    gate = Remote(app)
    try:
        rows = await gate.call(dict(peer="phone", method="conversations.list", params={"member_id": 1}))
        assert rows["conversations"] == [{"id": 10, "member_id": 1, "viewer_available": True},
                                         {"id": 11, "member_id": 1, "viewer_available": False}]
        assert not viewer.sessions and not viewer.server and not viewer.owners
        assert not browser.cdp.calls and not tab.cast.watchers
    finally:
        await viewer.aclose()
        await browser.aclose()
