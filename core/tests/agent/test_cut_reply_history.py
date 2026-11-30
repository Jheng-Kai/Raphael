import pytest

from raphael_core.agent import narration
from raphael_core.brain.openrouter import OpenRouterError
from .test_live_replies import bodies, replies
from .test_service import make_rig  # noqa: F401

PLANNING = "I should respond in Chinese and tell the user that it is done. "
SAID = "这个软件已检查。" * 6
STORED = "這個軟體已檢查。" * 6 + "…"


@pytest.mark.parametrize("lead", ["", PLANNING], ids=["plain", "after-planning-notes"])
async def test_a_cut_reply_is_stored_once_with_the_words_the_owner_is_shown(make_rig, client, monkeypatch, lead):
    monkeypatch.setattr(narration, "RETRY_WAITS", (0.0, 0.0, 0.0))
    monkeypatch.setattr(narration, "PATIENT_WAITS", (0.0,))
    shown = []
    rig = make_rig(notify=lambda method, data: shown.append(bodies(rig)) if method == "agent.turn" else None)
    rig.settings.set("languages", ["zh-TW"])
    cut = OpenRouterError(0, "network", "The connection broke")
    cut.partial = lead + SAID
    client.chats = [cut] * 12
    await rig.call("agent.ask", {"session_id": "live", "text": "檢查軟體", "ui_language": "zh-TW", "source": "app", "member_id": 0})
    assert rig.history.latest_by_member()[0].status == "error"
    stored = bodies(rig)
    assert stored[0] == STORED and len(stored) == 2 and SAID not in stored[1] and "…" not in stored[1]
    assert sum(STORED in row for row in replies(rig)) == 1
    assert [seen for seen in shown if seen][0] == [STORED]
    assert all(seen[0] == STORED for seen in shown if seen)
