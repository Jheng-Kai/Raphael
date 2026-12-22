import asyncio
import contextlib
import os
import sys

import pytest

from raphael_core.computer import host_browser, host_keys, host_page
from raphael_core.computer.host_browser import HostBrowser
from raphael_core.computer.host_view import HostInputGate

ALT, CTRL, COMMAND, SHIFT = 1, 2, 4, 8
PAGE = b"""<form onsubmit="document.title = 'sent ' + this.word.value; return false"><input name="word" value="old words"></form><textarea>one</textarea>"""


async def press(gate, key, code, virtual, modifiers=0, text=""):
    for kind in ("keyDown", "keyUp"):
        assert await gate.dispatch({"type": kind, "key": key, "code": code, "virtual": virtual, "modifiers": modifiers, "text": text if kind == "keyDown" else ""})


@pytest.fixture
def keyboard():
    class Browser:
        sent = []

        async def command(self, tab, method, args):
            self.sent.append(args)

    Browser.sent = []
    gate = HostInputGate(Browser(), None, lambda: True)
    return gate, Browser.sent


@pytest.mark.parametrize(("modifiers", "kind", "text"), [
    (0, "keyDown", "\r"), (SHIFT, "keyDown", "\r"), (CTRL, "rawKeyDown", None), (COMMAND, "rawKeyDown", None), (ALT, "rawKeyDown", None)])
async def test_the_enter_of_the_owner_types_a_return_as_a_keyboard_does(keyboard, modifiers, kind, text):
    gate, sent = keyboard
    await press(gate, "Enter", "Enter", 13, modifiers)
    down, up = sent
    assert (down["type"], down.get("text"), down["modifiers"]) == (kind, text, modifiers)
    assert up["type"] == "keyUp" and "text" not in up


@pytest.mark.parametrize(("key", "code", "modifiers", "edit"), [
    ("a", "KeyQ", COMMAND, "selectAll"), ("z", "KeyZ", COMMAND, "undo"), ("Z", "KeyZ", COMMAND | SHIFT, "redo"),
    ("Backspace", "Backspace", COMMAND, "deleteToBeginningOfLine"), ("ArrowRight", "ArrowRight", COMMAND, "moveToRightEndOfLine"),
    ("ArrowUp", "ArrowUp", COMMAND | SHIFT, "moveToBeginningOfDocumentAndModifySelection"), ("a", "KeyA", CTRL, None), ("b", "KeyB", COMMAND, None)])
async def test_an_editing_key_of_a_mac_carries_its_edit_and_no_other_system_gets_one(keyboard, monkeypatch, key, code, modifiers, edit):
    gate, sent = keyboard
    for mac in (True, False):
        monkeypatch.setattr(host_keys, "MAC", mac)
        await press(gate, key, code, 65, modifiers)
    assert [(event["type"], event.get("commands")) for event in sent] == [
        ("rawKeyDown", [edit] if edit else None), ("keyUp", None), ("rawKeyDown", None), ("keyUp", None)]


async def test_a_key_still_held_when_the_owner_lets_go_of_the_page_comes_up_without_its_edit(keyboard, monkeypatch):
    gate, sent = keyboard
    monkeypatch.setattr(host_keys, "MAC", True)
    await gate.dispatch({"type": "keyDown", "key": "z", "code": "KeyZ", "virtual": 90, "modifiers": COMMAND, "text": ""})
    await gate.dispatch({"type": "release"})
    assert sent[1] == {"type": "keyUp", "key": "z", "code": "KeyZ", "windowsVirtualKeyCode": 90, "modifiers": 0}


@pytest.mark.parametrize("modifiers", [[], ["shift"]])
def test_the_enter_of_a_member_types_a_return_with_and_without_shift(modifiers):
    _, event = host_page.key_event({"key": "enter", "modifiers": modifiers})
    assert (event["key"], event["text"]) == ("Enter", "\r")


async def serve(reader, writer):
    with contextlib.suppress(asyncio.IncompleteReadError, ConnectionError):
        await reader.readuntil(b"\r\n\r\n")
        writer.write(b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: text/html\r\nContent-Length: %d\r\n\r\n" % len(PAGE) + PAGE)
        await writer.drain()
    writer.close()


@pytest.mark.skipif(host_browser.chrome_executable() is None or bool(os.environ.get("CI")), reason="Google Chrome is unavailable or this is CI")
async def test_native_chrome_sends_a_form_breaks_a_line_and_edits_as_the_owner_types(tmp_path):
    site = await asyncio.start_server(serve, "127.0.0.1", 0)
    browser = HostBrowser(tmp_path / "profile")

    async def read(expression):
        return (await host_page.evaluate(browser, tab, expression))[0]

    try:
        tab, _ = await browser.open_tab(1, tmp_path, 10)
        assert await host_page.navigate(browser, tab, f"http://localhost:{site.sockets[0].getsockname()[1]}/")
        gate = HostInputGate(browser, tab, lambda: True)
        await read("document.querySelector('input').focus()")
        if sys.platform == "darwin":
            await press(gate, "a", "KeyA", 65, COMMAND)
            await gate.dispatch({"type": "text", "text": "new"})
            assert await read("document.activeElement.value") == "new"
            await press(gate, "z", "KeyZ", 90, COMMAND)
            assert await read("document.activeElement.value") == "old words"
        await press(gate, "Enter", "Enter", 13)
        assert await read("document.title") == "sent old words"
        await read("document.querySelector('textarea').focus()")
        await read("document.activeElement.setSelectionRange(3, 3)")
        await press(gate, "Enter", "Enter", 13, SHIFT)
        await press(gate, "x", "KeyX", 88, 0, "x")
        assert await read("document.activeElement.value") == "one\nx"
    finally:
        await browser._stop()
        site.close()
