import re
import sys
from pathlib import Path

import pytest

from raphael_core.agent.cli import loop as cli
from raphael_core.agent.cli.drivers import Event
from .test_service import make_rig  # noqa: F401


@pytest.mark.parametrize("brain", ["codex", "claude", "gemini"])
@pytest.mark.parametrize("text,expected", [
    ('{"text":"x"}', 'x'), ('```json\n{"text":"x","detail":""}\n```', 'x'),
    ('```json\n{"text":"x"}\n```', None),
    ('A reply is framed like this:\n\n```\n<|channel|>analysis<|message|>weigh<|end|><|start|>assistant<|channel|>final<|message|>OK<|end|>\n```\n\nOnly the last part is shown.', None),
    ('```json\n{"text":"The selected file was updated.","messages":["Example sentence."]}\n```', 'Example sentence.'),
    ('{"text":"x","kind":"example"}', None),
    ('```json\n{"text":"x","kind":"example"}\n```', None),
    ('The example is:\n```json\n{"text":"x"}\n```\nKeep these instructions.', None),
])
async def test_written_reply_boundary_after_reading_cleanup(make_rig, monkeypatch, brain, text, expected):
    rig = make_rig()
    rig.settings.set("agent_model", "cli:" + brain)
    monkeypatch.setattr(rig.service._cli_brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(rig.service._cli_brains, "available", lambda *args, **kwargs: True)
    async def run(driver, **kwargs):
        assert "Never output a JSON reply envelope" in kwargs["system"]
        prompt = Path(__file__).parents[2] / "src/raphael_core/brain/prompts/cleanup_system.md"
        assert '{"text"' in prompt.read_text(encoding="utf-8")
        yield Event("tool_start", data={"id": "read", "name": "local_read"})
        yield Event("tool_end", data={"id": "read", "ok": True})
        yield Event("text_delta", text)
        yield Event("message", text, data={"id": "reply", "final": True})
        yield Event("final", text)
    monkeypatch.setattr(cli.Driver, "run", run)
    result = await rig.call("agent.ask", {"session_id": "written", "text": "Read the cleanup prompt and explain the edit",
        "ui_language": "en", "source": "app"})
    expected = text if expected is None else expected
    assert result["status"] == "done" and result["text"] == expected
    replies = [item["text"] for item in rig.history.messages([result["turn_id"]])[result["turn_id"]] if item["kind"] == "reply"]
    assert len(replies) == 1 and expected in replies[0]


CLAUDE_REPLY = '''import json, sys
def send(value): print(json.dumps(value), flush=True)
json.loads(sys.stdin.readline())
text, whole = sys.argv[1], sys.argv[2] == "whole"
for size in range(0, len(text), 9):
    send({"type": "stream_event", "event": {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": text[size:size + 9]}}})
send({"type": "assistant", "message": {"id": "m1", "role": "assistant", "content": [{"type": "text", "text": text}], **({"stop_reason": "end_turn"} if whole else {})}})
send({"type": "stream_event", "event": {"type": "message_delta", "delta": {"stop_reason": "end_turn"}}})
send({"type": "result", "subtype": "success", "result": text})
'''


@pytest.mark.parametrize("whole", ["whole", "parts"])
@pytest.mark.parametrize("parts", [["Patch ready.", "Run the tests?"], ["Patch ready."], ["One.", "Two.", "Three."]])
async def test_each_message_of_one_claude_answer_is_kept_once(make_rig, monkeypatch, tmp_path, parts, whole):
    rig = make_rig()
    rig.settings.set("agent_model", "cli:claude")
    script = tmp_path / "claude.py"
    script.write_text(CLAUDE_REPLY, encoding="utf-8")
    monkeypatch.setattr(rig.service._cli_brains, "command",
                        lambda name: [sys.executable, str(script), "\n<<<next message>>>\n".join(parts), whole])
    monkeypatch.setattr(rig.service._cli_brains, "available", lambda *args, **kwargs: True)
    result = await rig.call("agent.ask", {"session_id": "parts", "text": "Fix the sum", "ui_language": "en", "source": "app"})
    replies = [item["text"] for item in rig.history.messages([result["turn_id"]])[result["turn_id"]] if item["kind"] == "reply"]
    shown = [part for reply in replies for part in re.sub("《Answer. |》", "", reply).split("\n\n")]
    assert result["status"] == "done" and shown == parts
