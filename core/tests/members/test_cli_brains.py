import json
import os
import sys
import asyncio
import base64
from pathlib import Path

import pytest
from cli_signin_kit import calls, command, scripted
from harness_kit import MESSAGE_SCRIPT

from raphael_core.agent.cli.discovery import CliBrains
from .test_answering import client, setup, member, typed  # noqa: F401


CODEX_CHAT = MESSAGE_SCRIPT + '''import json, os, sys, urllib.request
def chat_message(thread, text):
    url = json.loads(next(arg for arg in sys.argv if arg.startswith("mcp_servers.raphael.url=")).partition("=")[2])
    headers = {"Authorization": "Bearer " + os.environ["RAPHAEL_MCP_TOKEN"], "Content-Type": "application/json"}
    arguments = message_args(text)
    item = {"id": "delivery", "type": "mcpToolCall", "server": "raphael", "tool": "send_message", "arguments": arguments}
    params = {"threadId": thread, "turnId": "turn", "item": item}
    send({"method": "item/started", "params": params})
    packet = {"jsonrpc": "2.0", "id": 77, "method": "tools/call", "params": {"name": "send_message", "arguments": arguments}}
    request = urllib.request.Request(url, data=json.dumps(packet).encode(), headers=headers)
    assert not json.load(urllib.request.urlopen(request, timeout=15))["result"]["isError"]
    send({"method": "item/completed", "params": params})
'''


SEND_CHAT = MESSAGE_SCRIPT + '''import json, sys, urllib.request
from pathlib import Path
def chat_message(text):
    config = json.loads(Path(sys.argv[sys.argv.index("--mcp-config")+1]).read_text())["mcpServers"]["raphael"]
    packet = {"jsonrpc":"2.0","id":77,"method":"tools/call","params":{"name":"send_message","arguments":message_args(text)}}
    request = urllib.request.Request(config["url"], data=json.dumps(packet).encode(), headers={**config["headers"],"Content-Type":"application/json"})
    assert not json.load(urllib.request.urlopen(request, timeout=15))["result"]["isError"]
'''


@pytest.mark.parametrize("member_id", [0, 1])
async def test_native_service_sends_only_new_context_after_restart(setup, tmp_path, member_id):
    from raphael_core.agent.cli.loop import Sessions

    rig, team = setup
    if member_id:
        assert member(team, model="cli:claude").id == member_id
    else:
        rig.settings.set("agent_model", "cli:claude")
    record = tmp_path / "prompts.jsonl"
    fake_brain(rig, tmp_path, SEND_CHAT + '''import json, sys
from pathlib import Path
packet = json.loads(sys.stdin.readline())
with Path(RECORD).open("a", encoding="utf-8") as out:
    out.write(json.dumps(packet["message"]["content"]) + "\\n")
chat_message("Complete.")
print(json.dumps({"type":"result", "subtype":"success", "session_id":"same", "result":"Complete."}), flush=True)
'''.replace("RECORD", repr(str(record))))
    await typed(rig, "First synthetic request", member_id, language="en")
    rig.service._cli_sessions = Sessions(rig.conn)
    await typed(rig, "Second synthetic request", member_id, language="en")
    rig.service._cli_sessions.clear_member(member_id)
    await typed(rig, "Third synthetic request", member_id, language="en")
    first, resumed, fresh = [json.loads(line) for line in record.read_text(encoding="utf-8").splitlines()]
    assert "First synthetic request" in first
    assert "Second synthetic request" in resumed and "First synthetic request" not in resumed
    assert all(marker not in resumed for marker in (
        "Memory: unchanged.", "Team: unchanged.", "Memory (current snapshot", "Team (current snapshot",
        "Memory changed", "Team changed",
    ))
    assert "Third synthetic request" in fresh and "First synthetic request" in fresh


@pytest.mark.parametrize("member_id", [0, 1])
async def test_synthetic_cli_error_never_becomes_a_stored_reply(setup, tmp_path, member_id):
    rig, team = setup
    if member_id:
        assert member(team, model="cli:claude").id == member_id
    else:
        rig.settings.set("agent_model", "cli:claude")
    fake_brain(rig, tmp_path, '''import json, sys
json.loads(sys.stdin.readline())
print(json.dumps({"type":"assistant", "isApiErrorMessage":True, "message":{"model":"<synthetic>",
    "content":[{"type":"text", "text":"Prompt is too long"}], "stop_reason":"end_turn"}}), flush=True)
print(json.dumps({"type":"result", "is_error":True, "subtype":"error_during_execution",
    "result":"Prompt is too long"}), flush=True)
''')
    result = await typed(rig, "Compare the synthetic outline", member_id, language="en")
    assert "Prompt is too long" not in result["text"]
    loop = next(iter(rig.service._cli_sessions.locks))
    assert loop[0] == member_id
    [turn] = (await rig.call("agent.history.list", {"member_id": member_id}))["turns"]
    assert turn["status"] == "error"
    assert not any(message["kind"] == "reply" and "Prompt is too long" in message["text"] for message in turn["messages"])


@pytest.mark.parametrize("member_id", [0, 1])
async def test_claude_text_before_work_stays_private(setup, tmp_path, member_id):
    rig, team = setup
    if member_id:
        assert member(team, model="cli:claude").id == member_id
    else:
        rig.settings.set("agent_model", "cli:claude")
    fake_brain(rig, tmp_path, '''import json, sys
json.loads(sys.stdin.readline())
print(json.dumps({"type":"assistant", "message":{"content":[{"type":"text", "text":"\\u300a\\u544a\\u3002\\u6b63\\u5728\\u6aa2\\u67e5\\u300b"}]}}), flush=True)
print(json.dumps({"type":"assistant", "message":{"content":[{"type":"tool_use", "id":"check", "name":"mcp__raphael__web_read"}]}}), flush=True)
print(json.dumps({"type":"result", "subtype":"success", "result":"Checked."}), flush=True)
''')
    await typed(rig, "Check this", member_id, language="zh-TW")
    [saved] = (await rig.call("agent.history.list", {"member_id": member_id}))["turns"]
    lines = [message["text"] for message in saved["messages"] if message["kind"] == "reply" and "正在檢查" in message["text"]]
    assert not lines and "Checked." in saved["text"]


@pytest.mark.parametrize("name", ["claude", "codex"])
async def test_cli_turn_delivers_only_current_images_natively(setup, tmp_path, client, name):
    rig, team = setup
    teacher = member(team, model=f"cli:{name}")
    image = base64.b64encode(b"\x89PNG\r\n\x1a\ncurrent-image").decode()
    fake_brain(rig, tmp_path, '''import base64, json, sys
from pathlib import Path
def send(value): print(json.dumps(value), flush=True)
if NAME == "claude":
    content = json.loads(sys.stdin.readline())["message"]["content"]
    if "--resume" in sys.argv:
        assert isinstance(content, str)
    else:
        assert isinstance(content, list)
        assert [block["type"] for block in content] == ["text", "image"]
        assert content[1]["source"]["data"] == IMAGE
        assert "read_attachment" in content[0]["text"]
    send({"type":"result","subtype":"success","session_id":"images-session","result":"I can see the image."})
else:
    resumed = False
    for line in sys.stdin:
        msg = json.loads(line)
        if msg.get("method") in ("initialize", "account/login/start"): send({"id":msg["id"], "result":{}})
        elif msg.get("method") in ("thread/start", "thread/resume"):
            resumed = msg["method"] == "thread/resume"
            send({"id":msg["id"], "result":{"thread":{"id":"images-session"}}})
        elif msg.get("method") == "turn/start":
            content = msg["params"]["input"]
            if resumed:
                assert len(content) == 1
            else:
                assert len(content) == 2 and content[1]["type"] == "localImage"
                assert Path(content[1]["path"]).read_bytes() == base64.b64decode(IMAGE)
                assert "read_attachment" in content[0]["text"]
            send({"method":"item/completed", "params":{"item":{"type":"agentMessage", "id":"final", "phase":"final_answer", "text":"I can see the image."}}})
            send({"method":"turn/completed", "params":{"turn":{"status":"completed"}}})
            break
'''.replace("IMAGE", repr(image)).replace("NAME", repr(name)), name=name)
    result = await rig.call("agent.ask", {"session_id": "images", "text": "Explain the screenshot", "source": "app", "ui_language": "en",
        "member_id": teacher.id, "attachments": [
            {"name": "screenshot.png", "mime": "image/png", "data": image},
            {"name": "notes.txt", "mime": "text/plain", "data": base64.b64encode(b"notes").decode()},
        ]})
    assert result["text"] == "I can see the image."
    assert (await typed(rig, "Continue", teacher.id, language="en"))["text"] == "I can see the image."
    assert not client.chat_calls and not client.json_calls


@pytest.mark.parametrize("answer", ["", "The final answer."])
async def test_an_unsent_answer_gets_one_retry_and_private_narration_never_becomes_progress(setup, tmp_path, monkeypatch, answer):
    rig, team = setup
    teacher = member(team, model="cli:claude")
    monkeypatch.setattr("raphael_core.agent.cli.loop.RATE_LIMIT_WAITS_S", ())
    fake_brain(rig, tmp_path, '''import json, sys
json.loads(sys.stdin.readline())
print(json.dumps({"type":"assistant", "message":{"content":[{"type":"text", "text":"Still checking."}]}}),flush=True)
print(json.dumps({"type":"result", "subtype":"success", "result":ANSWER}),flush=True)
'''.replace("ANSWER", repr(answer)))
    result = await typed(rig, "Please inspect this file and tell me what you find", teacher.id, language="en")
    [turn] = (await rig.call("agent.history.list", {"member_id": teacher.id}))["turns"]
    replies = [message["text"] for message in turn["messages"] if message["kind"] == "reply"]
    if answer:
        assert result["text"] == answer and replies == [answer]
    else:
        assert turn["status"] == "error"
        assert result["text"] == "Claude Code stopped before finishing its answer."
        assert not [message for message in turn["messages"] if message["kind"] == "progress"]
        assert replies == [result["text"]]


async def test_cli_failure_detail_is_saved_without_a_duplicate_public_event(setup, tmp_path, monkeypatch):
    rig, team = setup
    teacher = member(team, model="cli:claude")
    monkeypatch.setattr("raphael_core.agent.cli.loop.RATE_LIMIT_WAITS_S", ())
    fake_brain(rig, tmp_path, '''import json, sys
json.loads(sys.stdin.readline())
sys.stderr.write("Authorization: Bearer synthetic-private-token\\nlast saved diagnostic\\n")
sys.stderr.flush()
print(json.dumps({"type":"result", "subtype":"error_during_execution", "is_error":True, "errors":["required MCP servers failed to initialize: raphael"]}), flush=True)
''')
    result = await typed(rig, "Synthetic question", teacher.id, language="en")
    [saved] = (await rig.call("agent.history.list", {"member_id": teacher.id}))["turns"]
    assert saved["status"] == "error" and "raphael" in result["text"]
    assert "required MCP servers failed to initialize: raphael" in saved["detail"]
    assert "last saved diagnostic" in saved["detail"]
    assert "synthetic-private-token" not in saved["detail"]
    assert not [message for message in saved["messages"] if message["kind"] == "event"]
    assert [message["text"] for message in saved["messages"] if message["kind"] == "reply"] == [result["text"]]


@pytest.mark.parametrize("language", ["zh-TW", "en", "ja"])
async def test_each_message_arrives_whole_and_the_last_note_stays_private(setup, tmp_path, language):
    rig, _ = setup
    rig.settings.set("agent_model", "cli:claude")
    parts = ["First.\n\nSecond.", "Last."]
    fake_brain(rig, tmp_path, SEND_CHAT + """
json.loads(sys.stdin.readline())
for part in PARTS:
    chat_message(part)
print(json.dumps({"type":"result","subtype":"success","result":"Private."}), flush=True)
""".replace("PARTS", repr(parts)))
    result = await typed(rig, "Explain", 0, language=language)
    [turn] = (await rig.call("agent.history.list", {}))["turns"]
    assert [message["text"] for message in turn["messages"] if message["kind"] == "reply"] == parts
    assert result["text"] == "\n\n".join(parts)
    assert result["messages"] == parts


def fake_brain(rig, tmp_path, script, *, name="claude"):
    path = tmp_path / "fake.py"
    path.write_text(script, encoding="utf-8")
    home = tmp_path / "home"
    (home / f".{name}").mkdir(parents=True)
    (home / f".{name}" / ("auth.json" if name == "codex" else ".credentials.json")).write_text("{}", encoding="utf-8")
    rig.service._cli_brains = CliBrains(home=home, environ={**os.environ, "PYTHONUTF8": "1", "CODEX_HOME": str(home / ".codex")}, commands={name: scripted(path, name)}, settings=rig.service._settings)


async def test_a_resumed_cli_turn_carries_the_team_as_it_is_now(setup, tmp_path, client):
    rig, team = setup
    teacher = member(team, model="cli:codex")
    writer = member(team, name="Writer", role="Writes")
    inputs = tmp_path / "inputs.jsonl"
    fake_brain(rig, tmp_path, CODEX_CHAT + '''import json, sys
def send(value): print(json.dumps(value), flush=True)
for line in sys.stdin:
    msg = json.loads(line)
    if msg.get("method") in ("initialize", "account/login/start"): send({"id":msg["id"], "result":{}})
    elif msg.get("method") in ("thread/start", "thread/resume"):
        send({"id":msg["id"], "result":{"thread":{"id":"roster-session"}}})
    elif msg.get("method") == "turn/start":
        send({"id":msg["id"],"result":{"turn":{"id":"turn"}}})
        chat_message("roster-session", "Noted.")
        with open(INPUTS, "a", encoding="utf-8") as out:
            out.write(json.dumps(msg["params"]["input"][0]["text"]) + "\\n")
        send({"method":"item/completed", "params":{"item":{"type":"agentMessage", "id":"final", "phase":"final_answer", "text":"Noted."}}})
        send({"method":"turn/completed", "params":{"turn":{"status":"completed"}}})
        break
'''.replace("INPUTS", repr(str(inputs))), name="codex")
    await typed(rig, "Who is on the team?", teacher.id, language="en")
    team.members.store.update_member(writer.id, name="Editor")
    await typed(rig, "And now?", teacher.id, language="en")
    first, second = [json.loads(line) for line in inputs.read_text(encoding="utf-8").splitlines()]
    assert "Editor" in second and "Editor" not in first


async def test_cli_member_uses_persona_records_zero_cost_and_resumes(setup, tmp_path, client):
    rig, team = setup
    teacher = member(team, model="cli:claude:sonnet")
    fake_brain(rig, tmp_path, SEND_CHAT + '''import json, sys
from pathlib import Path
assert "PRIVATE-INSTRUCTIONS" in Path(sys.argv[sys.argv.index("--append-system-prompt-file")+1]).read_text(encoding="utf-8")
json.loads(sys.stdin.readline())
if "--resume" in sys.argv:
    assert sys.argv[sys.argv.index("--resume")+1] == "thread-one"
chat_message("Hello\\n\\nNext lesson.")
print(json.dumps({"type":"result","subtype":"success","session_id":"thread-one","result":"Hello\\n\\nNext lesson.","usage":{"input_tokens":3,"output_tokens":5}}), flush=True)
''')
    for _ in range(2):
        result = await typed(rig, "Teach me", teacher.id)
        assert result["text"] == "Hello\n\nNext lesson."
    turns = (await rig.call("agent.history.list", {"member_id": teacher.id}))["turns"]
    assert all(turn["model"] == "cli:claude:sonnet" for turn in turns)
    assert [message["text"] for message in turns[0]["messages"] if message["kind"] == "reply"] == ["Hello\n\nNext lesson."]
    rows = rig.conn.execute("SELECT cost_usd, purpose, model FROM spend WHERE model LIKE 'cli:%'").fetchall()
    assert [tuple(row) for row in rows] == [(0, "agent", "cli:claude:sonnet")] * 2
    assert client.calls == 0 and not client.chat_calls


async def test_members_main_cli_conversations_resume_only_their_own_native_session(setup, tmp_path):
    rig, team = setup
    teacher = member(team, model="cli:claude")
    record = tmp_path / "native-sessions.jsonl"
    fake_brain(rig, tmp_path, SEND_CHAT + '''import json, sys
from pathlib import Path
json.loads(sys.stdin.readline())
workspace = Path.cwd()
native = "native-" + workspace.parent.parent.name
resume = sys.argv[sys.argv.index("--resume")+1] if "--resume" in sys.argv else None
assert resume is None or resume == native
with Path(RECORD).open("a", encoding="utf-8") as stream:
    stream.write(json.dumps({"workspace":str(workspace), "resume":resume, "native":native}) + "\\n")
chat_message("Finished.")
print(json.dumps({"type":"result", "subtype":"success", "session_id":native, "result":"Finished."}), flush=True)
'''.replace("RECORD", repr(str(record))))
    other = member(team, name="Researcher", model="cli:claude")
    first = rig.service.conversations.main(teacher.id)
    second = rig.service.conversations.main(other.id)
    for number, (who, conversation) in enumerate([(teacher.id, first), (other.id, second), (teacher.id, first)]):
        result = await rig.call("agent.ask", {"session_id": f"named-{number}", "text": "Teach me",
                                             "source": "app", "ui_language": "en", "member_id": who,
                                             "conversation_id": conversation})
        assert result["text"] == "Finished."
    assert (await typed(rig, "Hello", teacher.id))["text"] == "Finished."
    rows = [json.loads(line) for line in record.read_text(encoding="utf-8").splitlines()]
    assert [row["resume"] for row in rows] == [None, None, f"native-{teacher.id}", f"native-{teacher.id}"]
    assert rows[0]["workspace"] == rows[2]["workspace"]
    assert len({row["workspace"] for row in rows}) == 2


async def test_a_cli_fallback_is_one_whole_message(setup, tmp_path, client):
    rig, team = setup
    teacher = member(team, model="cli:claude:sonnet")
    fake_brain(rig, tmp_path, """import json, sys
json.loads(sys.stdin.readline())
print(json.dumps({"type":"result","subtype":"success","session_id":"t","result":"One.\\n\\nTwo.\\n\\nThree.","usage":{}}), flush=True)
""")
    await typed(rig, "Hi", teacher.id)
    turn = (await rig.call("agent.history.list", {"member_id": teacher.id}))["turns"][0]
    assert [m["text"] for m in turn["messages"] if m["kind"] == "reply"] == ["One.\n\nTwo.\n\nThree."]

async def test_missing_cli_is_one_clear_reply_without_api_key(setup, tmp_path):
    rig, team = setup
    teacher = member(team, model="cli:codex")
    rig.keys.set("")
    rig.service._cli_brains = CliBrains(home=tmp_path, environ={}, commands={})
    result = await typed(rig, "Teach me", teacher.id)
    assert "Codex CLI" in result["text"] and "安裝" in result["text"]
    turn = (await rig.call("agent.history.list", {"member_id": teacher.id}))["turns"][0]
    assert turn["status"] == "error"
    assert [message["kind"] for message in turn["messages"]] == ["reply"]


@pytest.mark.parametrize("decision", ["yes", "no", "always"])
async def test_cli_native_permission_reuses_inline_cards(setup, tmp_path, decision):
    rig, team = setup
    rig.settings.set("action_mode", "ask")
    teacher = member(team, model="cli:codex")
    path = tmp_path / "fake_codex.py"
    path.write_text(CODEX_CHAT + '''import json, sys
def send(packet): print(json.dumps(packet), flush=True)
turn = None
for line in sys.stdin:
    packet=json.loads(line)
    method=packet.get("method")
    if method in ("initialize", "account/login/start"): send({"id":packet["id"],"result":{}})
    elif method in ("thread/start", "thread/resume"):
        assert "PRIVATE-INSTRUCTIONS" in packet["params"]["developerInstructions"]
        assert packet["params"]["sandbox"]=="read-only"
        send({"id":packet["id"],"result":{"thread":{"id":"one"}}})
    elif method=="turn/start":
        send({"id":packet["id"],"result":{"turn":{"id":"turn"}}})
        send({"method":"item/agentMessage/delta","params":{"delta":"我先確認這個動作。"}})
        send({"id":"permit","method":"item/commandExecution/requestApproval","params":{"command":"echo hello"}})
    elif packet.get("id")=="permit":
        decision=packet["result"]["decision"]
        chat_message("one", decision)
        send({"method":"item/agentMessage/delta","params":{"delta":decision}})
        send({"method":"item/completed","params":{"item":{"id":"final","type":"agentMessage","text":decision}}})
        send({"method":"turn/completed","params":{"turn":{"status":"completed"}}})
''', encoding="utf-8")
    home = tmp_path / "home"
    (home / ".codex").mkdir(parents=True)
    (home / ".codex" / "auth.json").write_text("{}", encoding="utf-8")
    rig.service._cli_brains = CliBrains(home=home, environ={**os.environ, "PYTHONUTF8": "1", "CODEX_HOME": str(home / ".codex")}, commands={"codex": scripted(path, "codex")})
    pending = await typed(rig, "Say hello", teacher.id)
    assert pending["status"] == "confirm", pending
    result = await rig.call("agent.confirm", {"id": pending["confirm"]["id"], "approved": decision != "no", "always": decision == "always"})
    assert result["text"] == {"yes": "accept", "no": "decline", "always": "accept"}[decision]
    turn = (await rig.call("agent.history.list", {"member_id": teacher.id}))["turns"][0]
    assert turn["id"] == pending["turn_id"] and turn["status"] == "done"
    assert any(step["tool"] == "cli_permission" for step in turn["steps"])
    assert not any("我先確認這個動作。" in msg["text"] for msg in turn["messages"])
    assert not rig.service._cli_loops
    assert len(list((home / ".raphael" / "cli-workspaces").glob("*/cli/*/codex/home"))) == 1


@pytest.mark.parametrize("folder", ["own", "peer"])
async def test_a_cli_members_command_is_judged_for_that_member_beneath_the_app_data_floor(setup, tmp_path, monkeypatch, folder):
    from raphael_core.computer.local_tools import _CONTEXT
    rig, team = setup
    rig.settings.set("action_mode", "ask")
    teacher = member(team, model="cli:codex")
    members = tmp_path / "data" / "members"
    monkeypatch.setenv("RAPHAEL_DATA_DIR", str(tmp_path / "data"))
    rig.service._gate.data_floor.work_place = lambda place: Path(place).is_relative_to(members / str(_CONTEXT.get()[5]))
    target = members / str(teacher.id if folder == "own" else teacher.id + 1) / "draft.txt"
    path = tmp_path / "fake_codex.py"
    path.write_text(CODEX_CHAT + '''import json, sys
def send(packet): print(json.dumps(packet), flush=True)
for line in sys.stdin:
    packet=json.loads(line)
    method=packet.get("method")
    if method in ("initialize", "account/login/start"): send({"id":packet["id"],"result":{}})
    elif method=="thread/start": send({"id":packet["id"],"result":{"thread":{"id":"one"}}})
    elif method=="turn/start":
        send({"id":packet["id"],"result":{"turn":{"id":"turn"}}})
        send({"id":"permit","method":"item/commandExecution/requestApproval","params":{"command":sys.argv[1]}})
    elif packet.get("id")=="permit":
        decision=packet["result"]["decision"]
        chat_message("one", decision)
        send({"method":"item/completed","params":{"item":{"id":"final","type":"agentMessage","text":decision}}})
        send({"method":"turn/completed","params":{"turn":{"status":"completed"}}})
''', encoding="utf-8")
    home = tmp_path / "home"
    (home / ".codex").mkdir(parents=True)
    (home / ".codex" / "auth.json").write_text("{}", encoding="utf-8")
    rig.service._cli_brains = CliBrains(home=home, environ={**os.environ, "PYTHONUTF8": "1", "CODEX_HOME": str(home / ".codex")},
                                        commands={"codex": scripted(path, "codex", f"del {target}")})
    result = await typed(rig, "Tidy up", teacher.id)
    if folder == "own":
        assert result["status"] == "confirm", result
    else:
        assert result.get("status") != "confirm" and result["text"] == "decline", result


async def test_mcp_routine_call_keeps_member_scope_and_safety_approval(setup, tmp_path, monkeypatch):
    from raphael_core.agent.safety import Screening
    rig, team = setup
    teacher = member(team, model="cli:claude")
    fake_brain(rig, tmp_path, SEND_CHAT + '''import json, sys, urllib.request
from pathlib import Path
config=json.loads(Path(sys.argv[sys.argv.index("--mcp-config")+1]).read_text())["mcpServers"]["raphael"]
line=sys.stdin.readline()
json.loads(line)
if "management_changes" in line:  # the turn going on after the owner's yes: the routine was made, only the answer is left
    print(json.dumps({"type":"result","subtype":"success","result":"Lesson ready."}),flush=True)
    sys.exit(0)
print(json.dumps({"type":"assistant","message":{"content":[{"type":"text","text":"Preparing the lesson."}]}}),flush=True)
packet={"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"routine_create","arguments":{"title":"Lesson","prompt":"Teach Japanese","schedule":{"kind":"daily","time":"08:00"}}}}
request=urllib.request.Request(config["url"],data=json.dumps(packet).encode(),headers={**config["headers"],"Content-Type":"application/json"})
response=json.load(urllib.request.urlopen(request,timeout=15))
assert not response["result"]["isError"]
chat_message("Lesson ready.")
print(json.dumps({"type":"result","subtype":"success","result":"Lesson ready."}),flush=True)
''')
    async def screen(*args, **kwargs):
        return Screening(verdict="ask", rule="Ask before routine changes")
    monkeypatch.setattr(rig.service._gate, "screen", screen)
    pending = await typed(rig, "Make a lesson", teacher.id)
    assert pending["status"] == "confirm" and team.members.store.routines(teacher.id) == [], pending
    result = await rig.confirm(pending["confirm"]["id"])
    assert result["text"] == "Lesson ready."
    assert len(team.members.store.routines(teacher.id)) == 1 and not team.members.store.routines(0)
    turn = (await rig.call("agent.history.list", {"member_id": teacher.id}))["turns"][0]
    assert any(msg["kind"] == "event" and "Lesson" in msg["text"] for msg in turn["messages"])


async def test_rpc_detection_is_registered_without_exposing_process_details(setup, tmp_path):
    rig, _ = setup
    fake_brain(rig, tmp_path, "print('fake-cli 1.0')")
    result = await rig.call("brains.cli", {})
    assert len(result["clis"]) == 5 and result["clis"][0]["installed"]
    assert str(tmp_path) not in json.dumps(result)


async def test_raphaels_quick_cli_answer_skips_api_routing(setup, tmp_path, client):
    rig, _ = setup
    rig.settings.set("quick_model", "cli:claude")
    fake_brain(rig, tmp_path, '''import json, sys
json.loads(sys.stdin.readline())
print(json.dumps({"type":"result","subtype":"success","result":"Answer from subscription."}),flush=True)
''')
    result = await rig.ask("Explain it")
    assert result["text"] == "Answer from subscription."
    assert not client.decide_calls
    assert not client.chat_calls
    assert not client.json_calls


RATE_LIMITED_CODEX = CODEX_CHAT + '''import json, sys
from pathlib import Path
launches = Path(LAUNCHES)
launches.write_text((launches.read_text() if launches.exists() else "") + "x")
def send(value): print(json.dumps(value), flush=True)
for line in sys.stdin:
    msg = json.loads(line)
    if msg.get("method") in ("initialize", "account/login/start"): send({"id":msg["id"], "result":{}})
    elif msg.get("method") in ("thread/start", "thread/resume"): send({"id":msg["id"], "result":{"thread":{"id":"limited"}}})
    elif msg.get("method") == "turn/start":
        if len(launches.read_text()) >= ANSWER_ON:
            send({"id":msg["id"],"result":{"turn":{"id":"turn"}}})
            chat_message("limited", "Planned.")
            send({"method":"item/completed", "params":{"item":{"type":"agentMessage", "id":"final", "text":"Planned."}}})
            send({"method":"turn/completed", "params":{"turn":{"status":"completed"}}})
        else:
            send({"method":"error", "params":{"willRetry":False, "threadId":"limited", "turnId":"t", "error":{
                "message":"exceeded retry limit, last status: 429 Too Many Requests",
                "codexErrorInfo":{"responseTooManyFailedAttempts":{"httpStatusCode":429}}}}})
        break
'''


async def test_a_rate_limited_cli_turn_is_run_again_with_one_public_line(setup, tmp_path, monkeypatch):
    rig, team = setup
    teacher = member(team, model="cli:codex")
    monkeypatch.setattr("raphael_core.agent.cli.loop.RATE_LIMIT_WAITS_S", (0.0, 0.0))
    launches = tmp_path / "launches.txt"
    fake_brain(rig, tmp_path, RATE_LIMITED_CODEX.replace("LAUNCHES", repr(str(launches))).replace("ANSWER_ON", "2"), name="codex")
    assert (await typed(rig, "Plan it", teacher.id))["text"] == "Planned."
    [turn] = (await rig.call("agent.history.list", {"member_id": teacher.id}))["turns"]
    assert [m["text"] for m in turn["messages"] if m["kind"] == "progress"] == ["Codex CLI 暫時限流，0 秒後重試"]
    assert launches.read_text() == "xx"


async def test_a_quick_cli_question_fails_at_once_when_rate_limited(setup, tmp_path, monkeypatch):
    rig, _ = setup
    rig.settings.set("quick_model", "cli:codex")
    monkeypatch.setattr("raphael_core.agent.cli.loop.RATE_LIMIT_WAITS_S", (0.0, 0.0))
    launches = tmp_path / "launches.txt"
    fake_brain(rig, tmp_path, RATE_LIMITED_CODEX.replace("LAUNCHES", repr(str(launches))).replace("ANSWER_ON", "99"), name="codex")
    result = await rig.ask("Explain it")
    assert result["text"] == "Codex CLI 暫時收到太多請求，請稍後再試。"
    assert launches.read_text() == "x"


async def test_not_logged_in_never_starts_the_fake_cli(setup, tmp_path):
    rig, team = setup
    teacher = member(team, model="cli:gemini")
    rig.service._cli_brains = CliBrains(home=tmp_path, environ={}, commands={"gemini": command(tmp_path, "gemini", "nobody")})
    result = await typed(rig, "Hello", teacher.id)
    assert result["text"] == "Antigravity 還沒登入。"
    [turn] = (await rig.call("agent.history.list", {"member_id": teacher.id}))["turns"]
    assert turn["failure"] == {"kind": "auth_expired", "provider": "cli:gemini", "resets_at": None, "cause": "signed_out"}
    assert set(calls(tmp_path, "gemini")) == {"probe stored"}


EXPIRED_SESSION = '''import json, sys
from pathlib import Path
json.loads(sys.stdin.readline())
with Path(LAUNCHES).open("a") as out:
    out.write("x")
print(json.dumps({"type":"result", "subtype":"success", "is_error":True, "api_error_status":401,
    "result":"Failed to authenticate. API Error: 401 OAuth token has expired. Please obtain a new token or refresh your existing token. Please run /login"}), flush=True)
'''


@pytest.mark.parametrize("language,words", [("zh-TW", "Claude Code 的登入已過期。"), ("en", "Claude Code's sign-in has expired."),
                                            ("ja", "Claude Code のログインの有効期限が切れました。")])
async def test_an_expired_sign_in_is_said_as_expired_and_is_not_asked_again(setup, tmp_path, language, words):
    rig, team = setup
    teacher = member(team, model="cli:claude")
    launches = tmp_path / "launches.txt"
    fake_brain(rig, tmp_path, EXPIRED_SESSION.replace("LAUNCHES", repr(str(launches))))
    result = await typed(rig, "Hello", teacher.id, language=language)
    assert result["text"] == words
    assert launches.read_text() == "x", "a refused session is not retried with the same session"
    [turn] = (await rig.call("agent.history.list", {"member_id": teacher.id}))["turns"]
    assert turn["status"] == "error"
    assert turn["failure"] == {"kind": "auth_expired", "provider": "cli:claude", "resets_at": None, "cause": "expired"}
    shown = [turn["text"], *(message["text"] for message in turn["messages"])]
    assert all(words == text and "還沒登入或缺少金鑰" not in text and "OAuth" not in text for text in shown if text), shown


async def test_a_cli_that_is_not_installed_says_so_and_never_starts(setup, tmp_path):
    rig, team = setup
    teacher = member(team, model="cli:claude")
    rig.service._cli_brains = CliBrains(home=tmp_path, environ={}, commands={})
    result = await typed(rig, "Hello", teacher.id, language="zh-TW")
    assert result["text"] == "Claude Code 還沒安裝。"
    [turn] = (await rig.call("agent.history.list", {"member_id": teacher.id}))["turns"]
    assert turn["failure"] == {"kind": "unknown", "provider": "cli:claude", "resets_at": None, "cause": "not_installed"}


async def test_raphael_itself_on_an_expired_cli_says_the_same_cause(setup, tmp_path):
    rig, _ = setup
    rig.settings.set("agent_model", "cli:claude")
    fake_brain(rig, tmp_path, EXPIRED_SESSION.replace("LAUNCHES", repr(str(tmp_path / "launches.txt"))))
    result = await typed(rig, "Hello", 0, language="zh-TW")
    assert result["text"] == "Claude Code 的登入已過期。"
    [turn] = (await rig.call("agent.history.list", {"member_id": 0}))["turns"]
    assert turn["failure"]["cause"] == "expired"


async def test_crash_keeps_diagnostics_in_detail_and_does_not_publish_private_reasoning(setup, tmp_path, caplog, monkeypatch):
    rig, team = setup
    teacher = member(team, model="cli:claude")
    monkeypatch.setattr("raphael_core.agent.cli.loop.RATE_LIMIT_WAITS_S", (0.0,))
    fake_brain(rig, tmp_path, '''import json, sys
json.loads(sys.stdin.readline())
print("PRIVATE-DIAGNOSTIC-SECRET",file=sys.stderr)
print(json.dumps({"type":"assistant","message":{"content":[{"type":"thinking","thinking":"PRIVATE-REASONING"}]}}),flush=True)
sys.exit(1)
''')
    result = await typed(rig, "Hello", teacher.id)
    assert result["text"] == "Claude Code 在回答完成前停止了。"
    history = await rig.call("agent.history.list", {"member_id": teacher.id})
    [saved] = history["turns"]
    assert "PRIVATE-DIAGNOSTIC-SECRET" in saved["detail"]
    assert "PRIVATE-DIAGNOSTIC-SECRET" not in json.dumps(saved["messages"]) + result["text"] + caplog.text
    assert not any(message["text"] == result["text"] for message in saved["messages"] if message["kind"] != "reply")
    assert "PRIVATE-REASONING" not in json.dumps(history) + caplog.text


async def test_clearing_history_discards_cli_resume_ids(setup, tmp_path):
    rig, _ = setup
    sessions = rig.service._cli_sessions
    sessions.put(0, "cli:claude", "one")
    await rig.call("agent.history.clear", {})
    assert sessions.get(0, "cli:claude") is None


def fake_mcp(rig, tmp_path, calls, *, allowed=True):
    fake_brain(rig, tmp_path, SEND_CHAT + '''import json, os, sys, urllib.request
from pathlib import Path
config_path=Path(sys.argv[sys.argv.index("--mcp-config")+1])
config=json.loads(config_path.read_text())["mcpServers"]["raphael"]
json.loads(sys.stdin.readline())
for number, (name, arguments) in enumerate(CALLS,1):
    packet={"jsonrpc":"2.0","id":number,"method":"tools/call","params":{"name":name,"arguments":arguments}}
    request=urllib.request.Request(config["url"],data=json.dumps(packet).encode(),headers={**config["headers"],"Content-Type":"application/json"})
    response=json.load(urllib.request.urlopen(request,timeout=15))
    if name=="approve":
        content=json.loads(response["result"]["content"][0]["text"])
        assert content["behavior"]==("allow" if ALLOWED else "deny")
        assert "updatedPermissions" not in content  # Recheck the app-data floor on every native call.
    else:
        assert response["result"]["isError"] is (not ALLOWED)
chat_message("Finished.")
print(json.dumps({"type":"result","subtype":"success","result":"Finished."}),flush=True)
'''.replace("CALLS", repr(calls)).replace("ALLOWED", repr(allowed)))


def recovering_mcp(rig, tmp_path, calls, *, failure="overloaded"):
    record = tmp_path / "recovery.jsonl"
    fake_brain(rig, tmp_path, MESSAGE_SCRIPT + '''import json, sys, urllib.request
from pathlib import Path
def send(value): print(json.dumps(value), flush=True)
record = Path(RECORD)
user = json.loads(sys.stdin.readline())["message"]["content"]
with record.open("a", encoding="utf-8") as out:
    out.write(json.dumps({"user": user, "resumed": "--resume" in sys.argv}) + "\\n")
send({"type":"system", "session_id":"recovery-session"})
def call(number, name, arguments):
    config = json.loads(Path(sys.argv[sys.argv.index("--mcp-config")+1]).read_text())["mcpServers"]["raphael"]
    packet = {"jsonrpc":"2.0", "id":number, "method":"tools/call", "params":{"name":name, "arguments":arguments}}
    request = urllib.request.Request(config["url"], data=json.dumps(packet).encode(), headers={**config["headers"], "Content-Type":"application/json"})
    result = json.load(urllib.request.urlopen(request, timeout=15))["result"]
    assert not result["isError"], result
if len(record.read_text(encoding="utf-8").splitlines()) == 1:
    for number, (name, arguments) in enumerate(CALLS, 1):
        call(number, name, arguments)
    if FAILURE == "exit":
        raise SystemExit(1)
    send({"type":"result", "subtype":"error_during_execution", "is_error":True, "result":FAILURE})
else:
    assert "Do not repeat" in user and "do not ask them again" in user
    assert all(name in user for name, arguments in CALLS)
    call(77, "send_message", message_args("The remaining work is finished."))
    send({"type":"result", "subtype":"success", "result":"Private."})
'''.replace("RECORD", repr(str(record))).replace("CALLS", repr(calls)).replace("FAILURE", repr(failure)))
    return record


@pytest.mark.parametrize("failure", ["overloaded", "exit"])
async def test_member_cli_recovers_after_an_answered_card_and_write(setup, tmp_path, client, monkeypatch, failure):
    rig, team = setup
    rig.settings.set("action_mode", "ask")
    teacher = member(team, model="cli:claude")
    monkeypatch.setattr("raphael_core.agent.cli.loop.RATE_LIMIT_WAITS_S", (0.0,))
    record = recovering_mcp(rig, tmp_path, [
        ("approve", {"tool_name": "Write", "input": {"path": "draft.txt"}}),
        ("memory_update", {"target": "memory", "operations": [{"action": "add", "content": "Use examples."}]}),
    ], failure=failure)
    asked = await typed(rig, "Save a draft and remember my preference", teacher.id, language="en")
    assert asked["status"] == "confirm"
    memory_card = await rig.confirm(asked["confirm"]["id"])
    assert memory_card["status"] == "confirm"
    result = await rig.confirm(memory_card["confirm"]["id"])
    assert result["text"] == "The remaining work is finished."
    first, resumed = [json.loads(line) for line in record.read_text(encoding="utf-8").splitlines()]
    assert not first["resumed"] and resumed["resumed"]
    assert "allow" in resumed["user"]
    [turn] = (await rig.call("agent.history.list", {"member_id": teacher.id}))["turns"]
    assert turn["status"] == "done" and turn["model"] == "cli:claude"
    assert sum(step["tool"] == "memory_update" for step in turn["steps"]) == 1
    assert any("try again" in message["text"] for message in turn["messages"] if message["kind"] == "progress")
    assert team.memory.own(teacher.id).read().count("Use examples.") == 1
    assert not client.chat_calls and not client.json_calls


def hanging_mcp(rig, tmp_path, calls):
    launches = tmp_path / "launches.txt"
    fake_brain(rig, tmp_path, SEND_CHAT + '''import json, sys, time, urllib.request
from pathlib import Path
def send(value): print(json.dumps(value), flush=True)
launches = Path(LAUNCHES)
json.loads(sys.stdin.readline())
with launches.open("a", encoding="utf-8") as out:
    out.write("x")
send({"type":"system", "session_id":"hung-session"})
if len(launches.read_text(encoding="utf-8")) == 1:
    config = json.loads(Path(sys.argv[sys.argv.index("--mcp-config")+1]).read_text())["mcpServers"]["raphael"]
    for number, (name, arguments) in enumerate(CALLS, 1):
        packet = {"jsonrpc":"2.0", "id":number, "method":"tools/call", "params":{"name":name, "arguments":arguments}}
        request = urllib.request.Request(config["url"], data=json.dumps(packet).encode(), headers={**config["headers"], "Content-Type":"application/json"})
        assert not json.load(urllib.request.urlopen(request, timeout=15))["result"]["isError"]
    time.sleep(600)
chat_message("Asked again, and finished.")
send({"type":"result", "subtype":"success", "result":"Private."})
'''.replace("LAUNCHES", repr(str(launches))).replace("CALLS", repr(calls)))
    return launches


async def test_a_private_cli_that_goes_silent_after_a_write_is_not_run_again_and_the_owner_is_told(setup, tmp_path, client, monkeypatch):
    rig, team = setup
    teacher = member(team, model="cli:claude")
    monkeypatch.setattr("raphael_core.agent.service.CLI_SILENCE_S", 5.0)
    monkeypatch.setattr("raphael_core.agent.service.CLI_TOOL_S", 15.0)
    monkeypatch.setattr("raphael_core.agent.cli.loop.RATE_LIMIT_WAITS_S", (0.0,))
    launches = hanging_mcp(rig, tmp_path, [("memory_update", {"target": "memory", "operations": [{"action": "add", "content": "Use examples."}]})])
    result = await asyncio.wait_for(typed(rig, "Remember that I prefer examples", teacher.id, language="en"), 60)
    assert launches.read_text() == "x"
    assert "took too long" in result["text"] and "1 completed or answered" in result["text"]
    [turn] = (await rig.call("agent.history.list", {"member_id": teacher.id}))["turns"]
    assert turn["status"] == "error"
    assert team.memory.own(teacher.id).read().count("Use examples.") == 1


async def test_a_private_cli_that_goes_silent_after_reading_is_asked_again(setup, tmp_path, client, monkeypatch):
    rig, team = setup
    teacher = member(team, model="cli:claude")
    monkeypatch.setattr("raphael_core.agent.service.CLI_SILENCE_S", 5.0)
    monkeypatch.setattr("raphael_core.agent.service.CLI_TOOL_S", 15.0)
    monkeypatch.setattr("raphael_core.agent.cli.loop.RATE_LIMIT_WAITS_S", (0.0,))
    launches = hanging_mcp(rig, tmp_path, [("local_time", {})])
    result = await asyncio.wait_for(typed(rig, "What time is it?", teacher.id, language="en"), 60)
    assert launches.read_text() == "xx" and result["text"] == "Asked again, and finished."


async def test_a_cli_web_search_on_openrouter_reads_the_results_page_and_calls_no_other_model(setup, tmp_path, client):
    rig, team = setup
    teacher = member(team, model="cli:claude")
    fake_mcp(rig, tmp_path, [("web_search", {"query": "Weather news"})], allowed=False)
    assert (await typed(rig, "Search weather news", teacher.id))["text"] == "Finished."
    assert not client.text_calls and not client.chat_calls


@pytest.mark.parametrize("approved", [True, False, "always"])
async def test_claude_permission_prompt_tool_round_trip(setup, tmp_path, approved):
    rig, team = setup
    rig.settings.set("action_mode", "ask")
    teacher = member(team, model="cli:claude")
    fake_mcp(rig, tmp_path, [("approve", {"tool_name": "Write", "input": {"path": "lesson.txt"}})], allowed=approved)
    pending = await typed(rig, "Make a lesson", teacher.id)
    assert pending["status"] == "confirm"
    assert (await rig.call("agent.confirm", {"id": pending["confirm"]["id"], "approved": bool(approved), "always": approved == "always"}))["text"] == "Finished."


@pytest.mark.parametrize("model, offered", [("cli:claude", True), ("cli:codex", False), ("cli:gemini", False)])
def test_only_claude_code_is_offered_the_permission_prompt_tool(model, offered):
    from raphael_core.agent.cli.loop import CliLoop
    loop = CliLoop(brains=None, sessions=None, member_id=0, model=model, ledger=None, language="zh-TW", plain=False,
                   system="persona", user="hello", tools=[], progress=lambda _: None, thinking=lambda _: None,
                   event=lambda _: None, execute=None)
    assert ("approve" in [tool["function"]["name"] for tool in loop.tools]) is offered


@pytest.mark.parametrize("remember", [True, False])
async def test_mcp_memory_update_is_autonomous_and_member_scoped(setup, tmp_path, remember):
    rig, team = setup
    teacher = member(team, model="cli:claude")
    args = {"target": "memory", "operations": [{"action": "add", "content": "The owner prefers examples."}]}
    fake_mcp(rig, tmp_path, [("memory_update", args)])
    result = await typed(rig, "Remember that I prefer examples" if remember else "Give an example", teacher.id)
    assert result["text"] == "Finished."
    assert "The owner prefers examples." in team.memory.own(teacher.id).read()
    assert team.memory.own(0).read() == ""
    turn = (await rig.call("agent.history.list", {"member_id": teacher.id}))["turns"][0]
    assert any(step["tool"] == "memory_update" for step in turn["steps"])
    assert any(message["kind"] == "event" and message["text"] == "已記下。" for message in turn["messages"])


@pytest.mark.parametrize("brain", ["api", "cli"])
@pytest.mark.parametrize("words", [
    "Keep this private. Tell everyone about the trip.",
    "This is just for you. Let everyone know about the trip.",
    "\u9019\u4ef6\u4e8b\u4f60\u77e5\u9053\u5c31\u597d\u3002\u8b93\u5927\u5bb6\u90fd\u77e5\u9053\u6211\u4e0b\u9031\u8981\u53bb\u5927\u962a\u51fa\u5dee",
])
async def test_the_members_memory_calls_choose_each_file(setup, client, tmp_path, brain, words):
    from .test_answering import chat, live_said

    rig, team = setup
    writer = member(team, model="cli:claude" if brain == "cli" else "")
    private = "The trip budget is fixed."
    shared = "The owner travels to Osaka next week."
    calls = [("memory_update", {"target": target, "operations": [{"action": "add", "content": fact}]})
             for target, fact in (("memory", private), ("user", shared))]
    if brain == "cli":
        fake_mcp(rig, tmp_path, calls)
    else:
        client.chats = [chat("", *calls), live_said("Finished.")]
    assert (await typed(rig, words, writer.id))["status"] == "done"
    assert team.memory.own(writer.id).entries() == [private]
    assert private in str(team.memory.snapshot(writer.id))
    assert private not in str(team.memory.snapshot(0)) and private not in team.memory.shared.read()
    assert shared in team.memory.shared.read() and shared in str(team.memory.snapshot(0))


async def test_a_resumed_cli_turn_carries_the_memory_as_it_is_now(setup, tmp_path, client):
    rig, team = setup
    teacher = member(team, model="cli:codex")
    inputs = tmp_path / "inputs.jsonl"
    fake_brain(rig, tmp_path, CODEX_CHAT + '''import json, sys
def send(value): print(json.dumps(value), flush=True)
for line in sys.stdin:
    msg = json.loads(line)
    if msg.get("method") in ("initialize", "account/login/start"): send({"id":msg["id"], "result":{}})
    elif msg.get("method") in ("thread/start", "thread/resume"):
        with open(INPUTS, "a", encoding="utf-8") as out:
            out.write(json.dumps({"method": msg["method"], "system": msg["params"].get("developerInstructions", "")}) + "\\n")
        send({"id":msg["id"], "result":{"thread":{"id":"memory-session"}}})
    elif msg.get("method") == "turn/start":
        send({"id":msg["id"],"result":{"turn":{"id":"turn"}}})
        chat_message("memory-session", "Noted.")
        with open(INPUTS, "a", encoding="utf-8") as out:
            out.write(json.dumps({"user": msg["params"]["input"][0]["text"]}) + "\\n")
        send({"method":"item/completed", "params":{"item":{"type":"agentMessage", "id":"final", "phase":"final_answer", "text":"Noted."}}})
        send({"method":"turn/completed", "params":{"turn":{"status":"completed"}}})
        break
'''.replace("INPUTS", repr(str(inputs))), name="codex")
    write = lambda content: team.memory.update_memory(teacher.id, {"target": "memory", "operations": [{"action": "add", "content": content}]})
    assert write("The owner studies Japanese.").ok
    await typed(rig, "What do you know?", teacher.id, language="en")
    assert team.memory.update_memory(teacher.id, {"target": "memory", "operations": [{"action": "replace", "old_text": "Japanese", "content": "Korean"}]}).ok
    assert team.memory.update_memory(0, {"target": "user", "operations": [{"action": "add", "content": "The owner is called Sam"}]}).ok
    await typed(rig, "And now?", teacher.id, language="en")
    start, first, resume, second = [json.loads(line) for line in inputs.read_text(encoding="utf-8").splitlines()]
    assert start["method"] == "thread/start" and resume["method"] == "thread/resume"
    assert "Japanese" in first["user"] and "Korean" not in first["user"]
    assert "Korean" in second["user"] and "The owner studies Japanese" not in second["user"] and "The owner is called Sam" in second["user"]
    assert "/100,000 chars" in second["user"]
    assert "You have a lasting memory" in start["system"] and "The owner studies" not in start["system"]


@pytest.mark.parametrize("stop", ["cancel", "late_yes", "deadline"])
async def test_paused_cli_waits_until_answered_or_stopped_and_closes_mcp(setup, tmp_path, monkeypatch, stop):
    from pathlib import Path
    import httpx
    from agent.test_cli_brains import alive
    from raphael_core.agent.cli import loop as cli_loop
    if stop == "deadline":
        monkeypatch.setattr(cli_loop, "CONFIRM_TIMEOUT_S", .05)
    rig, team = setup
    rig.settings.set("action_mode", "ask")
    teacher = member(team, model="cli:claude")
    fake_mcp(rig, tmp_path, [("approve", {"tool_name": "Write", "input": {"path": "lesson.txt"}})])
    pending = await typed(rig, "Make a lesson", teacher.id)
    assert pending["status"] == "confirm"
    [active] = rig.service._cli_loops
    pid = active.driver.child.process.pid
    config = Path(active.driver.child.command[active.driver.child.command.index("--mcp-config") + 1])
    url = json.loads(config.read_text())["mcpServers"]["raphael"]["url"]
    if stop == "cancel":
        await rig.call("agent.cancel", {"session_id": "s1"})
    else:
        rig.clock.now += 601
        if stop == "deadline":
            await asyncio.sleep(.25)
        assert active.approval_wait_s == float("inf") and pending["confirm"]["timeout_ms"] == 0
        await rig.confirm(pending["confirm"]["id"])
        async with asyncio.timeout(5):
            while rig.service._cli_loops or rig.service._inflight:
                await asyncio.sleep(.01)
        turn = rig.service._history.get(pending["turn_id"])
        assert turn.status == "done" and turn.text == "Finished."
        async with asyncio.timeout(5):
            while alive(pid) or config.parent.exists():
                await asyncio.sleep(.01)
    assert not alive(pid) and not config.parent.exists()
    assert not rig.service._cli_loops
    async with httpx.AsyncClient() as http:
        with pytest.raises(httpx.ConnectError):
            await http.post(url, json={})


@pytest.mark.parametrize("stop", [False, True])
async def test_a_late_yes_cannot_answer_the_next_card_and_an_immediate_stop_still_stops(setup, tmp_path, stop):
    from agent.test_cli_brains import alive

    rig, team = setup
    rig.settings.set("action_mode", "ask")
    teacher = member(team, model="cli:claude")
    fake_brain(rig, tmp_path, SEND_CHAT + '''import json, sys, time, urllib.request
from pathlib import Path
config=json.loads(Path(sys.argv[sys.argv.index("--mcp-config")+1]).read_text())["mcpServers"]["raphael"]
json.loads(sys.stdin.readline())
for number in (1, 2):
    packet={"jsonrpc":"2.0","id":number,"method":"tools/call","params":{"name":"approve","arguments":{"tool_name":"Write","input":{"path":str(number)+".txt"}}}}
    request=urllib.request.Request(config["url"],data=json.dumps(packet).encode(),headers={**config["headers"],"Content-Type":"application/json"})
    result=json.load(urllib.request.urlopen(request,timeout=15))["result"]
    content=json.loads(result["content"][0]["text"])
    assert content["behavior"] == "allow", content
chat_message("Finished after two cards.")
print(json.dumps({"type":"result","subtype":"success","result":"Finished after two cards."}),flush=True)
''')
    pending = await typed(rig, "Make two lessons", teacher.id)
    [active] = rig.service._cli_loops
    pid = active.driver.child.process.pid
    try:
        rig.clock.now += 601
        rig.service._expire(rig.service._confirmations.sweep())
        if stop:
            await rig.call("agent.cancel", {"session_id": "s1"})
            async with asyncio.timeout(2):
                while alive(pid):
                    await asyncio.sleep(.01)
            assert not rig.service._cli_loops and not rig.service._inflight
        else:
            first = pending["confirm"]["id"]
            other = await rig.confirm(first)
            card = other["confirm"]["id"]
            await rig.confirm(first)
            assert card != first and card in rig.service._followups and alive(pid)
            result = await rig.confirm(card)
            assert result["text"] == "Finished after two cards."
            assert rig.service._history.get(pending["turn_id"]).status == "done"
    finally:
        await active.aclose()


async def test_manual_mcp_memory_update_asks_first_and_is_audited_as_the_owners_yes(setup, tmp_path):
    rig, team = setup
    teacher = member(team, model="cli:claude")
    rig.settings.set("action_mode", "ask")
    args = {"target": "memory", "operations": [{"action": "add", "content": "The owner prefers examples."}]}
    fake_mcp(rig, tmp_path, [("memory_update", args)])
    asked = await typed(rig, "Remember that I prefer examples", teacher.id)
    assert asked["status"] == "confirm"
    assert "The owner prefers examples." not in team.memory.own(teacher.id).read()
    done = await rig.confirm(asked["confirm"]["id"])
    assert done["status"] == "done" and done["text"] == "Finished."
    assert "The owner prefers examples." in team.memory.own(teacher.id).read()
    [audit] = rig.conn.execute("SELECT approver FROM tool_audit WHERE tool='memory_update'").fetchall()
    assert audit[0] == "user"


@pytest.mark.parametrize(
    "language,expected",
    [
        ("zh-TW", "Codex CLI 還沒登入。"),
        ("en", "Codex CLI is not signed in."),
        ("ja", "Codex CLI にログインしていません。"),
    ],
)
async def test_disconnected_cli_refuses_turns_for_member_and_raphael_in_window_language(setup, tmp_path, language, expected):
    rig, team = setup
    teacher = member(team, model="cli:codex")
    fake_brain(rig, tmp_path, "raise SystemExit('disconnected CLI must not start')", name="codex")
    assert await rig.call("brains.cli_disconnect", {"id": "codex"}) == {"disconnected": True}
    codex = next(c for c in (await rig.call("brains.cli", {}))["clis"] if c["id"] == "codex")
    assert codex["disconnected"] is True and codex["available"] is False and codex["models"] == []

    member_reply = await typed(rig, "Hello", teacher.id, language=language)
    assert member_reply["text"] == expected
    member_turn = (await rig.call("agent.history.list", {"member_id": teacher.id}))["turns"][0]
    assert member_turn["status"] == "error"

    rig.settings.set("agent_model", "cli:codex")
    raphael_reply = await typed(rig, "Hello", 0, language=language)
    assert expected in raphael_reply["text"]
    raphael_turn = (await rig.call("agent.history.list", {"member_id": 0}))["turns"][0]
    assert raphael_turn["status"] == "error"

    assert await rig.call("brains.cli_login", {"id": "codex"}) == {"started": False, "reconnected": True}
    codex_after = next(c for c in (await rig.call("brains.cli", {}))["clis"] if c["id"] == "codex")
    assert codex_after["disconnected"] is False and codex_after["available"] is True


async def test_disconnect_stops_an_active_member_turn_and_releases_its_reply(setup, tmp_path):
    rig, team = setup
    teacher = member(team, model="cli:claude")
    marker = tmp_path / "running.json"
    fake_brain(rig, tmp_path, '''import json, os, sys, time
from pathlib import Path
json.loads(sys.stdin.readline())
Path(MARKER + ".part").write_text(json.dumps({"pid": os.getpid(), "config": sys.argv[sys.argv.index("--mcp-config")+1]}))
os.replace(MARKER + ".part", MARKER)
time.sleep(30)
'''.replace("MARKER", repr(str(marker))))
    task = asyncio.create_task(typed(rig, "Wait for me", teacher.id, language="en"))
    try:
        async with asyncio.timeout(5):
            while not marker.exists():
                await asyncio.sleep(.01)
        assert await asyncio.wait_for(rig.call("brains.cli_disconnect", {"id": "claude"}), 5) == {"disconnected": True}
        result = await asyncio.wait_for(task, 5)
        assert result["text"] == "Claude Code is not signed in."
        from pathlib import Path
        assert not Path(json.loads(marker.read_text())["config"]).exists()
        assert (rig.service._cli_brains.home / ".claude" / ".credentials.json").read_text() == "{}"
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def test_an_unexpected_error_before_the_cli_starts_still_ends_the_turn(setup, tmp_path):
    rig, team = setup
    teacher = member(team, model="cli:claude")

    class Broken(CliBrains):
        def available(self, name, **kwargs):
            raise RuntimeError("PRIVATE-AVAILABILITY-DETAIL")

    rig.service._cli_brains = Broken(home=tmp_path, environ={}, commands={"claude": ["this-must-not-run"]})
    result = await asyncio.wait_for(typed(rig, "Hello", teacher.id), 10)
    assert "登入狀態" in result["text"]
    assert "PRIVATE-AVAILABILITY-DETAIL" not in result["text"]
