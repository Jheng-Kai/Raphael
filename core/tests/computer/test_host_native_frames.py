import asyncio
import os

import pytest

from raphael_core.computer import host_page
from raphael_core.computer.host_browser import HostBrowser, chrome_executable

FRAME = (b'<label>Colour <select><option>Red</option><option>Blue</option></select></label>'
         b'<button>Preview</button>')


def site(port, visits):
    page = (b'<script>addEventListener("beforeunload", () => navigator.sendBeacon("/left"))</script>'
            b'<h1>Work</h1><iframe src="/frame"></iframe>'
            b'<iframe src="http://localhost:' + str(port).encode() + b'/frame"></iframe>')

    async def serve(reader, writer):
        try:
            try:
                request = await reader.readuntil(b"\r\n\r\n")
            except (asyncio.IncompleteReadError, ConnectionError):
                return
            path = request.split(b" ")[1].decode()
            visits.append(path)
            content = FRAME if path == "/frame" else b"" if path == "/left" else page
            writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: "
                         + str(len(content)).encode() + b"\r\nConnection: close\r\n\r\n" + content)
            await writer.drain()
        finally:
            writer.close()

    return serve


@pytest.mark.skipif(chrome_executable() is None or bool(os.environ.get("CI")), reason="Google Chrome is unavailable or this is CI")
async def test_real_chrome_reads_both_kinds_of_frame_and_closes_a_tab_through_the_page(tmp_path):
    visits = []
    holder = {}
    server = await asyncio.start_server(lambda reader, writer: holder["serve"](reader, writer), "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    holder["serve"] = site(port, visits)
    root = tmp_path.resolve()
    browser = HostBrowser(root / "browser")
    async with server:
        try:
            assert await browser.start()
            tab = await browser.new_tab(1, root / "one")
            assert await host_page.navigate(browser, tab, f"http://127.0.0.1:{port}/")
            for _ in range(50):
                state, _ = await host_page.snapshot(browser, tab, {})
                frames = {row["frame"] for row in state["refs"]} - {"main"}
                if len(frames) == 2:
                    break
                await asyncio.sleep(0.1)
            assert len(frames) == 2
            for frame in frames:
                rows = [(row["role"], row["name"]) for row in state["refs"] if row["frame"] == frame]
                assert ("button", "Preview") in rows and rows.count(("button", "Preview")) == 1
            assert ("button", "Preview") not in [(row["role"], row["name"]) for row in state["refs"] if row["frame"] == "main"]
            for frame in frames:
                choice = next(row["ref"] for row in state["refs"] if row["frame"] == frame and row["role"] == "combobox")
                result, _ = await host_page.act(browser, tab, "browser_select", {"ref": choice, "value": "Blue"}, "user")
                assert result["status"] == "delivered"
                state, _ = await host_page.snapshot(browser, tab, {})
            await browser.close_tab(tab)
            async with asyncio.timeout(3):
                while "/left" not in visits:
                    await asyncio.sleep(0.05)
            assert tab.id not in browser.tabs
        finally:
            await browser.aclose()
