import json

import pytest

from raphael_core.agent.actions import action_scope, end_waiting_step, is_action, said_before, sentence
from raphael_core.agent.history import AgentHistory
from raphael_core.agent.steps import Step
from raphael_core.background.tasks import TaskStore
from raphael_core.ui_languages import LANGUAGES


@pytest.mark.parametrize("tool,args,present,past", [
    ("read_file", {"path": "C:/sample/note.md"}, "正在讀取 note.md", "讀取了 note.md"),
    ("edit_file", {"path": "/sample/page.html"}, "正在修改 page.html", "修改了 page.html"),
    ("web_search", {"query": "sample orchard"}, "正在搜尋「sample orchard」", "搜尋了「sample orchard」"),
    ("web_read", {"url": "https://example.com/private?token=sample"}, "正在閱讀 example.com", "閱讀了 example.com"),
    ("local_exec", {"command": "npm test TOKEN=sample-value ignored"}, "正在執行 npm test", "執行了 npm test"),
    ("local_job", {}, "正在查看指令的進度", "查看了指令的進度"),
    ("find_tools", {"query": "sample"}, "正在找合適的工具", "找了合適的工具"),
    ("mcp__raphael__session_search", {"query": "sample private words"}, "正在查看過去的對話", "查看了過去的對話"),
    ("team_work", {"days": 3}, "正在查看團隊的工作", "查看了團隊的工作"),
    ("computer__type", {"text": "sample private words"}, "正在電腦上輸入文字", "在電腦上輸入了文字"),
])
def test_sentences(tool, args, present, past):
    assert sentence(tool, args, "zh-TW") == (present, past)


@pytest.mark.parametrize("language", ["zh-TW", "en", "ja"])
def test_a_command_on_the_owners_pc_is_told_by_the_sentence_its_approval_card_shows(language):
    said = "找共用主題函式 buildAppTheme 定義在哪個檔案"
    assert sentence("local_exec", {"command": "cd D:/sample/app; git grep -n buildAppTheme", "description": said}, language) == (said, said)
    long = "把布丁五種狀態、補充包、自繪圖示、興趣圖示和房間背景轉成 WebP 放進新分支的素材資料夾，再確認每一張的大小，最後把舊的 PNG 從資料夾裡拿掉"
    assert sentence("local_exec", {"command": "uv run convert.py", "description": long}, language) == (long[:59] + "…",) * 2
    assert sentence("local_exec", {"command": "dir", "description": "Look in C:/Users/sample/Documents  for the\nreport"}, language)[0] == "Look in [profile path] for the report"


@pytest.mark.parametrize("description", ["Use the token sk-sample123456789 to sign in", "Read https://example.com/private?id=1", "Check PIN: 5678", "Sign in with password: sample-pass", "Sign in using session cookie SID=sample-value", "Check ftp://example.test/private?id=1", "Set API_TOKEN for the build", "", "   "])
def test_a_sentence_that_could_carry_a_secret_or_says_nothing_falls_back_to_the_command(description):
    words = sentence("local_exec", {"command": "npm test", "description": description}, "en")
    assert words == ("Running npm test", "Ran npm test")


@pytest.mark.parametrize("command,program", [
    ("cd D:\\Game\\sample; git status --short", "git status --short"),
    ('cd "D:/sample folder" && npm test', "npm test"),
    ("cd /d D:\\sample && cd app && npm run build", "npm run build"),
    ("Set-Location C:/sample; Get-ChildItem", "Get-ChildItem"),
    ("pushd /tmp/sample && sleep 30", "sleep 30"),
    ("cd D:/sample;\nnpm test\nnpm run build", "npm test"),
    ("cd D:/sample\r\ngit log -1", "git log -1"),
    ("cd ..; cd 'D:/a b'; npm run test", "npm run test"),
    ("Set-Location -LiteralPath C:/sample; npm test", "npm test"),
    ("Push-Location -Path 'C:/a b'; git status", "git status"),
])
def test_a_change_of_folder_before_a_command_is_not_what_it_runs(command, program):
    assert sentence("local_exec", {"command": command}, "en")[0] == f"Running {program}"
    assert sentence("computer__vm_exec", {"command": command}, "en", server="computer")[0].startswith(f"Running {program.split()[0]}")


def test_a_command_with_a_secret_after_a_change_of_folder_names_only_its_program():
    assert sentence("local_exec", {"command": "cd D:/sample; git push https://user:sample-hidden@example.com/repo"}, "en") == ("Running git push", "Ran git push")
    assert sentence("local_exec", {"command": "sample-cli login --pin 5678"}, "en")[0] == "Running sample-cli login"
    for tool, server in (("local_exec", None), ("computer__vm_exec", "computer")):
        words = sentence(tool, {"command": "cd app;\ncli login pin abc123"}, "en", server=server)
        assert "abc123" not in " ".join(words) and words[0].startswith("Running cli")
    assert sentence("local_exec", {"command": "cd app\ncurl --cookie SID=sample-value example.test"}, "en") == ("Running curl", "Ran curl")


@pytest.mark.parametrize("language", ["zh-TW", "en", "ja"])
def test_a_command_in_the_members_computer_is_never_said_to_run_on_the_owners(language):
    present, past = sentence("computer__vm_exec", {"command": "cd /home/cua/build && ls"}, language, server="computer")
    assert not any(words in present + past for words in ("你的電腦", "your computer", "あなたのパソコン"))
    assert sentence("local_exec", {"command": "npm test"}, language) != (present, past)


@pytest.mark.parametrize("action,present,past", [("list", "Reading a file", "Read a file"),
                                                   ("restore", "Editing a file", "Edited a file")])
def test_file_history_action_notifications_match_the_operation(action, present, past):
    assert sentence("computer__file_history", {"action": action}, "en", server="computer") == (present, past)


@pytest.mark.parametrize("key", ["password", "access_token", "secret", "api_key", "authorization"])
def test_private_fields_are_never_used(key):
    words = sentence("web_search", {key: "sample-private-value"}, "en")
    assert "sample-private-value" not in str(words)


@pytest.mark.parametrize("tool", ["request_secret", "computer_login", "login"])
def test_login_and_secret_calls_never_name_their_arguments(tool):
    assert "sample-hidden" not in str(sentence(tool, {"title": "sample-hidden", "name": "sample-hidden", "text": "sample-hidden"}, "en"))


def test_app_verbs_and_bounds():
    for verb in ("search", "list", "get", "fetch", "read", "create", "add", "update", "edit", "delete", "remove", "send", "post", "reply", "unknown"):
        present, past = sentence("NOTION_" + verb.upper() + "_PAGE", {}, "en", server="composio")
        assert "Notion" in present and "NOTION_" not in past
    assert len(sentence("web_search", {"query": "x" * 200}, "en")[0]) <= 60
    assert "private" not in str(sentence("local_exec", {"command": "npm test --token private"}, "en"))


def test_composio_envelope_names_each_app_without_reading_inner_arguments():
    words = sentence("COMPOSIO_MULTI_EXECUTE_TOOL", {"tools":[
        {"tool_slug":"NOTION_UPDATE_PAGE", "arguments":{"token":"sample-hidden"}},
        {"tool_slug":"GMAIL_SEND_EMAIL", "arguments":{"body":"sample-hidden"}},
    ]}, "en", server="Composio")
    assert "Notion" in words[0] and "Gmail" in words[0]
    assert "sample-hidden" not in str(words)


def test_composio_calendar_words_still_describe_the_connected_app():
    assert sentence("NOTION_CREATE_CALENDAR", {}, "en", server="composio") == ("Creating in Notion", "Created in Notion")


@pytest.mark.parametrize("language", ["zh-TW", "en", "ja"])
@pytest.mark.parametrize("tool,args", [
    ("write_file", {"path":"C:\\sample\\page.html", "text":"sample-hidden"}),
    ("ask_member", {"member":"Sample colleague", "request":"sample-hidden"}),
    ("routine_update", {"title":"Sample routine", "prompt":"sample-hidden"}),
    ("browser_type", {"text":"sample-hidden", "selector":"sample-hidden"}),
    ("local_exec", {"command":"npm test secret=sample-hidden"}),
    ("local_exec", {"command":"npm test sk-sample123456789 more"}),
    ("web_read", {"url":"https://user:sample-hidden@example.com/private?query=sample-hidden"}),
])
def test_each_language_keeps_only_allowed_targets(tool, args, language):
    words = sentence(tool, args, language, server="computer" if tool == "browser_type" else None)
    assert "sample-hidden" not in str(words)
    assert "private?" not in str(words)
    assert all(0 < len(word) <= 60 for word in words)


def test_action_notifications_do_not_mark_a_conversation_unread():
    from types import SimpleNamespace
    from unittest.mock import Mock
    from raphael_core.app import App
    app = SimpleNamespace(members=Mock(), rooms=Mock(), notify=Mock())
    App._agent_notice(app, "agent.turn", {"turn_id":1, "member_id":1, "activity_only":True})
    app.members.turn_arrived.assert_not_called()
    app.rooms.turn_arrived.assert_not_called()
    app.notify.assert_called_once()


def test_actions_are_conversation_only_and_clear_with_it(conn):
    history = AgentHistory(conn)
    turn = history.add(session_id="sample", question="sample request", route="answer", prefix="", text="sample reply", status="done")
    with action_scope(history, turn, "en", "read_file", {"path": "/sample/private-note.md"}):
        assert is_action(history.messages([turn])[turn][-1]["text"])
    history.add_steps(turn, [Step("tool", "read_file", "Raphael", "ok", 1)])
    assert "private-note" not in json.dumps([dict(row) for row in conn.execute("SELECT * FROM agent_steps")])
    assert "private-note" not in str(history.recent(10))
    history.clear()
    assert conn.execute("SELECT COUNT(*) FROM agent_messages").fetchone()[0] == 0


def test_a_wait_for_permission_is_not_a_failed_completed_action(conn):
    from raphael_core.background.run import stopped
    history = AgentHistory(conn)
    turn = history.add(session_id="sample", question="Sample", route="answer", prefix="", text="", status="running")
    with pytest.raises(Exception):
        with action_scope(history, turn, "en", "local_exec", {"command":"npm test"}):
            raise stopped("waiting", "sample-hidden")
    messages = history.messages([turn])[turn]
    assert json.loads(messages[-1]["text"])["state"] == "paused"
    assert "sample-hidden" not in str(messages)


def steps_of(history, turn):
    return {step["id"]: step for step in (json.loads(m["text"]) for m in history.messages([turn]).get(turn, []) if is_action(m["text"]))}


def waiting_turn(conn):
    from raphael_core.worker.loop import WAITING, Stop
    history = AgentHistory(conn)
    turn = history.add(session_id="sample", question="Sample", route="answer", prefix="", text="", status="running")
    with pytest.raises(Stop):
        with action_scope(history, turn, "en", "local_exec", {"command": "npm test"}):
            raise Stop(WAITING)
    return history, turn


def test_a_step_that_waits_for_the_owner_stays_one_step_once_they_allow_it(conn):
    history, turn = waiting_turn(conn)
    [(waiting, step)] = steps_of(history, turn).items()
    assert step["state"] == "paused"
    with action_scope(history, turn, "en", "local_exec", {"command": "npm test"}, resumed=True) as status:
        status.update(outcome="ok")
    [(ended, step)] = steps_of(history, turn).items()
    assert ended == waiting and (step["state"], step["outcome"]) == ("done", "ok")


def test_a_step_the_owner_refuses_ends_as_refused_and_is_never_an_error(conn):
    history, turn = waiting_turn(conn)
    end_waiting_step(history, turn, "blocked", "declined")
    [step] = steps_of(history, turn).values()
    assert (step["state"], step["outcome"], step["reason"]) == ("done", "blocked", "declined")
    end_waiting_step(history, turn, "blocked", "declined")
    assert len(steps_of(history, turn)) == 1


@pytest.mark.parametrize("tool", ["ask_owner", "email_draft", "slack_draft", "connect_app", "request_secret",
                                  "proposal_create", "task_plan"])
def test_a_step_that_is_a_card_is_not_told_twice(conn, tool):
    history = AgentHistory(conn)
    turn = history.add(session_id="sample", question="Sample", route="answer", prefix="", text="", status="running")
    with action_scope(history, turn, "en", tool, {}):
        pass
    assert steps_of(history, turn) == {}


def test_the_line_said_right_before_a_call_is_found_and_an_older_one_is_not(conn):
    history = AgentHistory(conn)
    turn = history.add(session_id="sample", question="Sample", route="answer", prefix="", text="", status="running")
    assert said_before(history, turn) == ""
    history.add_message(turn, "progress", "The inbox is empty.\n\nA test mail to yourself, press **Deny**")
    with action_scope(history, turn, "en", "read_file", {"path": "a"}):
        assert said_before(history, turn) == "A test mail to yourself, press **Deny**"
    assert said_before(history, turn) == ""
    history.add_message(turn, "progress", "x" * 201)
    assert said_before(history, turn) == ""


def test_stopping_a_command_has_its_own_activity_in_every_language(conn):
    history = AgentHistory(conn)
    turn = history.add(session_id="test", question="Stop it", route="answer", prefix="", text="", status="running")
    task = TaskStore(conn).create(session_id="background", language="en", text="Build")
    with conn:
        conn.execute("UPDATE worker_tasks SET dispatch_policy='alarm', idempotency_key='command:sample' WHERE id=?", (task,))
    for language in LANGUAGES:
        checking = sentence("local_job", {"job_id": "sample"}, language)
        stopping = sentence("local_job", {"job_id": "sample", "stop": True}, language)
        assert checking == sentence("local_job", {"stop": False}, language)
        assert all(text and text != old for text, old in zip(stopping, checking))
        assert sentence("stop_work", {}, language) != stopping
        with action_scope(history, turn, language, "stop_work", {"task_id": task}):
            step = list(steps_of(history, turn).values())[-1]
            assert step["state"] == "running" and step["present"] == stopping[0]
        assert steps_of(history, turn)[step["id"]]["past"] == stopping[1]
    assert sentence("local_job", {"stop": True}, "en")[0] == "Stopping a background command"
    assert sentence("local_job", {"stop": True}, "zh-TW")[0] == "正在停止背景指令"
