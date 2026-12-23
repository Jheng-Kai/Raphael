import pytest

from computer.test_host_page_frames import FrameCdp
from computer.test_host_vault import form_tools
from raphael_core.worker.computer_verification import NOTE

from .test_narration import chat, typed, use
from .test_plugins import calls, plugins
from .test_service import make_rig

READ = "computer_chrome__get_browser_state"
SAVE = use("Notes__note", {"text": "Preview"})


@pytest.fixture
async def owner(tmp_path, conn, plugins, make_rig):
    server = await plugins.connect(note="T2")
    hub, _, tab, keys = form_tools(tmp_path, conn, [], member=0)
    hub.delegate = plugins.hub
    page = hub.host_computer.browser.cdp = FrameCdp()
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
