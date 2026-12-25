import base64

import pytest

from computer.test_host_page_frames import FrameCdp
from computer.test_host_vault import form_tools
from raphael_core.worker.computer_verification import NOTE
from raphael_core.worker.loop import is_computer_image
from services.test_generation import PNG

from .test_narration import chat, typed, use
from .test_plugins import calls, plugins
from .test_service import make_rig

PIXELS = base64.b64encode(PNG).decode()
READ = "computer_chrome__get_browser_state"
SAVE = use("Notes__note", {"text": "Preview"})


class Page(FrameCdp):
    captures = 0

    async def call(self, method, params=None, *, session=None):
        if method == "Page.captureScreenshot":
            self.captures += 1
            return {"data": PIXELS}
        return await super().call(method, params, session=session)


@pytest.fixture
async def owner(tmp_path, conn, plugins, make_rig):
    server = await plugins.connect(note="T2")
    hub, _, tab, keys = form_tools(tmp_path, conn, [], member=0)
    hub.delegate = plugins.hub
    page = hub.host_computer.browser.cdp = Page()
    rig = make_rig(plugins=hub)
    assert rig.service._gate.always_allow(keys["browser_click"], "computer_chrome", "browser_click", "en")
    rig.settings.set("action_mode", "ask")
    try:
        yield rig, tab, server, page
    finally:
        await hub.aclose()


async def finish(owner, calls, pause):
    rig, _, server, _ = owner
    if not pause:
        assert rig.service._gate.always_allow(f"mcp:{server}/note", "Notes", "note", "en")
    result = await typed(rig, "Preview the page and save a note.")
    if pause:
        assert result["status"] == "confirm" and not calls
        result = await rig.confirm(result["confirm"]["id"])
    assert calls == ["note"] and (await rig.turns())[0]["status"] == "done"
    return rig.client.chat_calls, result["text"]


async def click(owner, calls, pause, *, checked=False):
    rig, tab, _, _ = owner

    def preview(**kwargs):
        ref = next(key for key, (_, row) in tab.refs.items() if row["name"] == "Preview")
        return chat("", use("computer_chrome__browser_click", {"target_id": tab.id, "ref": ref}))

    rig.client.chats = [chat("", use(READ, {"target_id": tab.id})), preview,
                        *([chat("", use(READ, {"target_id": tab.id}))] if checked else []), chat("", SAVE),
                        chat("Preview opened and note saved."), chat("", use(READ, {"target_id": tab.id})), chat("Checked.")]
    requests, answer = await finish(owner, calls, pause)
    assert "delivered" in requests[2]["messages"][-1]["content"]
    prompted = any(m.get("content") == NOTE for r in requests[4:] for m in r["messages"])
    assert (prompted, answer) == ((False, "Preview opened and note saved.") if checked else (True, "Checked."))


async def test_click_still_needs_verification_after_approval(owner, calls):
    await click(owner, calls, True)


async def test_uninterrupted_click_needs_verification(owner, calls):
    await click(owner, calls, False)


async def test_a_read_after_the_click_still_counts_after_approval(owner, calls):
    await click(owner, calls, True, checked=True)


async def screenshot(owner, calls, pause):
    rig, tab, _, page = owner
    rig.client.chats = [chat("", use(READ, {"target_id": tab.id, "include_screenshot": True}), SAVE), chat("Saved.")]
    requests, _ = await finish(owner, calls, pause)
    assert page.captures == 1
    messages = requests[1]["messages"]
    first, second = [m for m in messages if m["role"] == "tool"]
    assert "Preview" in first["content"] and 'status="ok"' in second["content"]
    shots = [m["content"][1:] for m in messages if is_computer_image(m)]
    assert shots == [[{"type": "text", "text": f"Screenshot from use_tool, call {first['tool_call_id']}:"},
                      {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{PIXELS}"}}]]


async def test_screenshot_survives_approval(owner, calls):
    await screenshot(owner, calls, True)


async def test_uninterrupted_batch_includes_screenshot(owner, calls):
    await screenshot(owner, calls, False)


async def test_approved_screenshot_joins_its_batch_and_replaces_the_previous_batch():
    from raphael_core.agent.narration import NarratedLoop
    from raphael_core.worker.loop import Stop, ToolOutcome
    from worker.test_loop import FakeHost, Turn, ask, run

    def capture(data):
        return ToolOutcome(True, blocks=[{"type": "image", "data": data, "mimeType": "image/png"}])

    def answer(name, arguments):
        return Stop("waiting") if arguments["topic"] == "last" else capture(arguments["topic"])

    def look(topic):
        return ask("Notes__look", {"topic": topic}, topic)

    host = FakeHost([Turn("", [look("old")]), Turn("", [look("first"), look("last")])], answer)
    paused = await run(host)
    loop = NarratedLoop(client=None, model="fake", ledger=None, language="en", plain=True,
                        system="", user="", tools=[], progress=lambda text: None, execute=None)
    loop.messages, loop.waiting_call = paused.messages, paused.waiting_call
    loop.continue_with(capture("last"))
    [carrier] = [m for m in loop.messages if is_computer_image(m)]
    assert loop.messages[-1] is carrier
    assert [m["tool_call_id"] for m in loop.messages if m["role"] == "tool"] == ["old", "first", "last"]
    assert [p.get("text") or p["image_url"]["url"] for p in carrier["content"][1:]] == [
        "Screenshot from Notes__look, call first:", "data:image/png;base64,first",
        "Screenshot from Notes__look, call last:", "data:image/png;base64,last",
    ]
