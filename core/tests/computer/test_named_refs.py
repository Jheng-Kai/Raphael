import asyncio
import contextlib
import os

import pytest

from raphael_core.computer import host_browser, host_page
from raphael_core.computer.host_browser import BrowserError, HostBrowser

from .test_host_page_frames import node, rig

PAGE = """<title>Shop</title>
<a href="#home">  <img src="data:," alt="Acme home" width="40" height="20"></a>
<button type="button" onclick="log('remove')"><span aria-hidden="true">delete</span>Remove</button>
<button type="button" onclick="log('search')"><svg viewBox="0 0 9 9" width="20" height="20"><title>Search</title></svg></button>
<button type="button" onclick="log('close')" title="Close"><span aria-hidden="true">x</span></button>
<button type="button" onclick="log('plain')">Plain   words
 on two lines</button>
<form><label for="mail">Email <span aria-hidden="true">*</span></label><input id="mail" type="email" required>
<label>Size <select id="size"><option>Small</option><option>Large</option></select></label></form>
<button type="button" id="later" onclick="log('later')">Save draft</button>
<script>const log = word => { document.title += ' ' + word; };</script>""".encode()


@pytest.mark.parametrize("since", [None, node("button", "Delete all", 5), node("link", "Preview", 5), {"ignored": True, "role": {"value": "none"}, "backendDOMNodeId": 5}],
                         ids=["the same", "another name", "another role", "hidden from readers"])
async def test_a_step_goes_only_to_what_chrome_still_gives_the_role_and_name_that_were_read(tmp_path, since):
    browser, tab, cdp = rig(tmp_path)
    state, _ = await host_page.snapshot(browser, tab, {})
    ref = next(row["ref"] for row in state["refs"] if row["name"] == "Preview")
    if since is not None:
        cdp.nodes["form-frame"][-1] = since
    result, _ = await host_page.act(browser, tab, "browser_click", {"ref": ref}, "auto")
    pressed = [params for method, params, _ in cdp.calls if method == "Runtime.callFunctionOn" and params["functionDeclaration"] == host_page.ELEMENT_ACTION]
    assert (result["status"], len(pressed)) == (("delivered", 1) if since is None else ("browser_ref_changed", 0))


async def test_an_element_that_is_gone_is_a_changed_ref_and_other_failures_are_told_as_they_are(tmp_path, monkeypatch):
    browser, tab, cdp = rig(tmp_path)
    call = cdp.call
    for failure, told in (("chrome_command_failed", "browser_ref_changed"), ("chrome_disconnected", "chrome_disconnected")):
        async def failing(method, params=None, *, session=None, failure=failure):
            if method == "Accessibility.getPartialAXTree":
                raise BrowserError(failure)
            return await call(method, params, session=session)

        monkeypatch.setattr(cdp, "call", failing)
        with pytest.raises(BrowserError, match=told):
            await host_page.on_ref(browser, tab, host_page.FrameNode(5, host_page.PageFrame("form-frame", cdp.child["url"], "tab-session")),
                                   host_page.ELEMENT_ACTION, ("click", "", False, False), row={"role": "button", "name": "Preview"})


async def serve(reader, writer):
    with contextlib.suppress(asyncio.IncompleteReadError, ConnectionError):
        await reader.readuntil(b"\r\n\r\n")
        writer.write(b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: text/html\r\nContent-Length: %d\r\n\r\n" % len(PAGE) + PAGE)
        await writer.drain()
    writer.close()


@pytest.fixture
async def shop(tmp_path):
    site = await asyncio.start_server(serve, "127.0.0.1", 0)
    browser = HostBrowser(tmp_path / "profile")
    try:
        tab, _ = await browser.open_tab(1, tmp_path, 10)
        assert await host_page.navigate(browser, tab, f"http://localhost:{site.sockets[0].getsockname()[1]}/")

        async def act(name, role, words, *, before="true", **arguments):
            state, _ = await host_page.snapshot(browser, tab, {})
            [ref] = [row["ref"] for row in state["refs"] if (row["role"], row["name"]) == (role, words)]
            await host_page.evaluate(browser, tab, before)
            result, _ = await host_page.act(browser, tab, name, {"ref": ref, **arguments}, "auto")
            return result["status"]

        async def read(expression):
            return (await host_page.evaluate(browser, tab, expression))[0]

        yield act, read
    finally:
        await browser._stop()
        site.close()


NATIVE = pytest.mark.skipif(host_browser.chrome_executable() is None or bool(os.environ.get("CI")), reason="Google Chrome is unavailable or this is CI")


@NATIVE
@pytest.mark.parametrize(("role", "words", "pressed"), [
    ("link", "Acme home", "#home"), ("button", "Remove", "Shop remove"), ("button", "Search", "Shop search"),
    ("button", "Close", "Shop close"), ("button", "Plain words on two lines", "Shop plain")])
async def test_native_chrome_presses_what_it_names(shop, role, words, pressed):
    act, read = shop
    assert await act("browser_click", role, words) == "delivered"
    assert await read("location.hash || document.title") == pressed


@NATIVE
async def test_native_chrome_fills_a_field_and_a_list_by_the_names_it_gives(shop):
    act, read = shop
    assert await act("browser_type", "textbox", "Email", text="a@example.test") == "delivered"
    assert await act("browser_select", "combobox", "Size", value="Large") == "delivered"
    assert await read("[mail.value, size.value].join()") == "a@example.test,Large"


@NATIVE
async def test_native_chrome_presses_nothing_that_was_renamed_since_the_page_was_read(shop):
    act, read = shop
    assert await act("browser_click", "button", "Save draft", before="document.querySelector('#later').textContent = 'Delete all'") == "browser_ref_changed"
    assert await read("document.title") == "Shop"
