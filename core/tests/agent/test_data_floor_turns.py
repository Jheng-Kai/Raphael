import json
from unittest.mock import AsyncMock

import pytest

from raphael_core.agent.data_floor import WRITE_REFUSAL
from raphael_core.agent.gate import ToolGate
from raphael_core.agent.permissions import PermissionCards
from raphael_core.agent.persona import PHRASES
from raphael_core.agent.safety import DENY, Screening, forbidden
from raphael_core.brain.settings import SettingsStore
from .test_local_commands import local_hub
from .test_narration import chat
from .test_service import make_rig  # noqa: F401
from background.conftest import plugins  # noqa: F401

COMMAND = 'Set-Content "C:/data/raphael.db" hacked'
OWNER_ZH = "想用指令或檔案工具修改 Raphael 的資料，這不被允許，所以沒有執行。"


def ask(rig, language="en", text="Please write the skill file for me"):
    rig.typed_count = getattr(rig, "typed_count", 0) + 1
    return rig.call("agent.ask", {"session_id": f"floor-{rig.typed_count}", "text": text, "ui_language": language, "source": "app", "member_id": 0,
                                  "destination": "quick", "conversation_id": rig.service.conversations.main(0)})


@pytest.fixture
def floor_rig(make_rig, conn):
    hub, host = local_hub(conn)
    SettingsStore(conn).set("local_commands_seen", True)
    rig = make_rig(plugins=hub, gate=ToolGate(hub, conn=conn), permissions=PermissionCards(conn))
    rig.host = host
    return rig


@pytest.mark.parametrize("language", ["zh-TW", "en", "ja", "de"])
def test_the_owner_reads_plain_words_in_their_language_not_a_rule_around_english(language):
    text = forbidden(language, Screening(DENY, WRITE_REFUSAL, protected=True))
    assert text == PHRASES[language].protected_data
    assert WRITE_REFUSAL not in text and "Commands, scripts" not in text
    assert "安全規則" not in text and "safety rule" not in text.lower() and "安全ルール" not in text
    assert forbidden("zh-TW", Screening(DENY, "寫筆記")) == "安全規則「寫筆記」不准此操作。未執行。"
    assert PHRASES["zh-TW"].protected_data == OWNER_ZH


async def test_the_first_refusal_is_given_to_the_model_which_goes_on(floor_rig, client):
    client.chats = [chat("Writing the file.", ("local__local_exec", {"command": COMMAND})), chat('{"text":"I will use the skill tool."}'),
                    chat('{"text":"I will use the skill tool instead."}')]
    result = await ask(floor_rig)
    assert result["status"] == "done" and result["text"] == "I will use the skill tool instead."
    floor_rig.host.execute.assert_not_awaited()
    handed = json.dumps(client.chat_calls[-1]["messages"], ensure_ascii=False)
    assert "skill_manage" in handed and "management tools" in handed
    assert PHRASES["en"].protected_data not in handed


async def test_a_second_refusal_is_told_to_the_model_which_answers_with_what_it_can(floor_rig, client):
    said = "I could not read the app's files, but Docker was not running when it tried."
    client.chats = [chat("Looking in the log.", ("local__local_exec", {"command": COMMAND})),
                    chat("Trying another way.", ("local__local_exec", {"command": COMMAND + " again"})),
                    chat(json.dumps({"text": said})), chat(json.dumps({"text": said}))]
    result = await ask(floor_rig, "en", "Why will the computer not start?")
    assert result["status"] == "done" and result["text"] == said
    floor_rig.host.execute.assert_not_awaited()
    handed = json.dumps(client.chat_calls[-1]["messages"], ensure_ascii=False)
    assert "This is the second refusal" in handed and "go on with the rest of what they asked" in handed


@pytest.mark.parametrize("language", ["zh-TW", "en", "ja"])
async def test_a_model_that_keeps_trying_is_ended_in_the_owners_words_and_never_in_the_rule(floor_rig, client, language):
    client.chats = [chat("Writing.", ("local__local_exec", {"command": COMMAND + f" {n}"})) for n in range(4)]
    result = await ask(floor_rig, language)
    assert result["text"] == PHRASES[language].protected_data
    floor_rig.host.execute.assert_not_awaited()
    assert "Commands, scripts" not in result["text"] and "安全規則" not in result["text"]


async def test_a_command_that_does_not_touch_the_apps_files_is_not_held_back(floor_rig, client):
    floor_rig.host.execute.return_value = {"exit_code": 0, "stdout": "ok", "stderr": "", "truncated": False}
    floor_rig.settings.set("action_mode", "bypass")
    client.chats = [chat("Checking.", ("local__local_exec", {"command": "Get-Process"})), chat('{"text":"Done."}')]
    result = await ask(floor_rig)
    assert result["status"] == "done"
    assert floor_rig.host.execute.await_count == 1


async def test_a_nested_ask_reads_job_details_and_returns_the_answer(floor_rig, client, monkeypatch, tmp_path):
    from raphael_core.agent.ledger import Ledger
    from raphael_core.agent.speaker import Speaker
    from .test_data_floor import JOBS

    monkeypatch.setenv("RAPHAEL_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("LOCALAPPDATA", r"C:\Users\owner\AppData\Local")
    floor_rig.settings.set("action_mode", "bypass")
    floor_rig.host.execute.return_value = {"exit_code": 0, "stdout": "report.log", "stderr": "", "truncated": False}
    client.chats = [chat("Checking.", ("local__local_exec", {"command": JOBS})), chat('{"text":"Found report.log."}')]
    ok, answer, note = await floor_rig.service.answer_for(Speaker(), "List the last job.", "en", asker=Speaker(id=3, name="Reader"),
                                                         ledger=Ledger(floor_rig.spend), session_id="jobs")
    assert ok and "Found report.log." in answer and not note
    floor_rig.host.execute.assert_awaited_once()
    assert floor_rig.host.execute.await_args.args[0] == JOBS
    assert "report.log" in str(client.chat_calls[-1]["messages"])
