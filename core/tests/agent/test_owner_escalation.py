"""A turn that keeps repeating one step ends once, in the words of whoever asked."""

import pytest

from raphael_core.agent.cli import loop as cli
from raphael_core.agent.cli.drivers import Event
from .test_narration import chat, typed
from .test_service import make_rig  # noqa: F401

TERMINAL_UPDATES = """
    CREATE TEMP TABLE terminal_updates (turn_id INTEGER, status TEXT, detail TEXT);
    CREATE TEMP TRIGGER capture_terminal AFTER UPDATE ON agent_turns
    WHEN OLD.status = 'running' OR NEW.status IN ('done', 'error')
    BEGIN
        INSERT INTO terminal_updates VALUES (NEW.id, NEW.status, NEW.detail);
    END;
"""


@pytest.mark.parametrize("language, question, words", [
    ("en", "Check the time", "repeated the same step"),
    ("zh-TW", "現在幾點？", "重複"),
])
async def test_a_cli_turn_that_repeats_a_step_ends_once_in_history_in_its_language(
    make_rig, conn, monkeypatch, language, question, words,
):
    rig = make_rig()
    conn.executescript(TERMINAL_UPDATES)
    rig.settings.set("agent_model", "cli:codex:fake")
    monkeypatch.setattr(rig.service._cli_brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(rig.service._cli_brains, "available", lambda *args, **kwargs: True)
    results = []

    async def run(driver, **kwargs):
        [loop] = rig.service._owner_loops.values()
        for number in range(7):
            results.append(await loop._tool(str(number), "local_time", {}))
        yield Event("final", "Everything is done.")

    monkeypatch.setattr(cli.Driver, "run", run)
    result = await typed(rig, question, language=language)
    assert words in result["text"].lower() and "local time" in result["text"]
    assert sum("identical calls in a row" in result.content for result in results) == 1
    [turn] = await rig.turns()
    assert turn["status"] == "error"
    assert [tuple(row) for row in conn.execute(
        "SELECT turn_id, status, detail FROM terminal_updates WHERE status <> 'running'"
    )] == [(turn["id"], "error", "tool_loop")]
    assert sum(message["kind"] == "reply" and words in message["text"].lower() for message in turn["messages"]) == 1
