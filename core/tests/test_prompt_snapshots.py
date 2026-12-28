import difflib
import json
import re
from unittest.mock import AsyncMock
from datetime import timezone
from pathlib import Path

import pytest
from harness_kit import message_args

from agent.conftest import FakeActions, FakeOpenRouter
from agent.test_service import Rig
from background.conftest import Plugins, Rig as TaskRig, report, until
from members.conftest import QuietModel
from members.test_answering import Team, live_said
from prompt_snapshots import COMMAND, SNAPSHOTS, WRITE, writing
from raphael_core.agent.cli import loop as cli
from raphael_core.agent.cli.drivers import NEW_INSTRUCTIONS, Event
from raphael_core.agent.interruption import RESUME_NOTE
from raphael_core.agent.progress_updates import ProgressUpdates
from raphael_core.brain.secrets import MemoryKeyStore
from raphael_core.computer.syntax import introduced
from raphael_core.failures import failure_ledger
from raphael_core.members.service import MembersService
from raphael_core.memory.service import MemoryService
from raphael_core.worker.code_check import CodeCheck
from raphael_core.worker.computer_verification import ComputerVerification
from raphael_core.worker.loop import (
    FINAL_REPORT,
    STOPPED_NOT_MADE,
    WAITING_FOR_WORK,
    WRAP_UP,
    Call,
    ToolOutcome,
    _not_made,
    _refusal,
    _settled,
    with_screenshots,
    without_computer_images,
)
from raphael_core.worker.repetition_guard import REPETITION_LOOP_INTERRUPTED
from raphael_core.worker.stall_guards import CONTINUE_NOW, CONTINUE_TEXT, LOOPED
from raphael_core.worker.tool_guardrails import ToolGuardrails
from raphael_core.worker.tool_results import ResultClass

MEMBER = {"name": "Writer", "role": "Editor", "personality": "Warm and precise.", "instructions": "Keep answers short."}
QUESTION = "What can you do for me today?"
TASK = "Summarise this week's notes in three lines."
DATA = "<data>"
OWNER_CODE = "<owner-code>"
HOME = Path.home()
CORE = Path(__file__).resolve().parents[1]
SPEAKERS = ("raphael", "member")
BRAINS = {"claude": "claude-code", "codex": "codex", "gemini": "antigravity", "cursor": "cursor", "copilot": "copilot"}
CLI_TURNS = [*((brain, "member") for brain in BRAINS), ("claude", "raphael")]
SURFACES = sorted({
    *(f"owner-turn-api-{speaker}.prompt" for speaker in SPEAKERS),
    *(f"owner-turn-{BRAINS[brain]}-{speaker}.prompt" for brain, speaker in CLI_TURNS),
    *(f"task-api-{speaker}.prompt" for speaker in SPEAKERS),
    "tools-api-member.json",
    "loop-notes.prompt",
})


def forms(path: Path) -> set[str]:
    text = str(path)
    return {text, text.replace("\\", "/"), json.dumps(text)[1:-1]}


def portable(text: str, data: Path) -> str:
    text = text.replace("\r\n", "\n")
    for form in sorted(forms(data) | forms(data.resolve()), key=len, reverse=True):
        text = re.sub(re.escape(form) + r"((?:(?:\\\\|\\|/)[\w.-]+)*)",
                      lambda found: DATA + re.sub(r"\\\\|\\", "/", found[1]), text)
    return text


def conversation(messages) -> str:
    assert all(isinstance(message["content"], str) for message in messages)
    return "\n\n".join(f"===== {message['role']} =====\n{message['content']}" for message in messages) + "\n"


def labelled(notes) -> str:
    return "\n\n".join(f"===== {label} =====\n{text}" for label, text in notes) + "\n"


def check(name: str, text: str, *private: Path, folder: Path = SNAPSHOTS) -> None:
    for path in (HOME, CORE, *private):
        for form in forms(path):
            assert form not in text, f"{name} holds a path of this machine; render it as {DATA} or leave it out"
    path = folder / name
    rendered = text.encode("utf-8")
    if writing():
        folder.mkdir(parents=True, exist_ok=True)
        path.write_bytes(rendered)
        return
    kept = path.read_bytes() if path.is_file() else b""
    if kept == rendered:
        return
    if b"\r" in kept:
        pytest.fail(f"{name} was checked out with CRLF: .gitattributes keeps {folder.name} at LF", pytrace=False)
    lines = difflib.unified_diff(kept.decode("utf-8").splitlines(), text.splitlines(),
                                 f"committed {name}", f"rendered {name}", lineterm="", n=1)
    pytest.fail(f"The text Raphael sends to models in {name} changed. From core/, run `{COMMAND}` and commit "
                "the snapshots with the change.\n" + "\n".join([*lines][:80]), pytrace=False)


@pytest.fixture
def data(tmp_path, monkeypatch):
    for name in ("HOME", "USERPROFILE"):
        monkeypatch.setenv(name, str(tmp_path / "home"))
    monkeypatch.setenv("CODEX_HOME", str(tmp_path / "home" / ".codex"))
    monkeypatch.setenv("RAPHAEL_DATA_DIR", str(tmp_path / "data"))
    return tmp_path / "data"


async def ask(rig, member_id):
    return await rig.call("agent.ask", {"session_id": "snapshot", "text": QUESTION, "ui_language": "en",
                                        "source": "app", "member_id": member_id})


@pytest.mark.parametrize("speaker", SPEAKERS)
async def test_an_owner_turn_on_an_api_model_sends_the_committed_prompt_and_tools(conn, tmp_path, data, speaker):
    client = FakeOpenRouter()
    team = Team(conn, tmp_path)
    rig = Rig(conn, client, FakeActions(), team=team.members, memory=team.memory)
    try:
        member = team.members.store.create_member(**MEMBER, model="")
        client.chats = [live_said("Ready.")]
        assert (await ask(rig, member.id if speaker == "member" else 0))["status"] == "done"
        [call] = client.chat_calls
        assert [message["role"] for message in call["messages"]] == ["system", "user"]
        check(f"owner-turn-api-{speaker}.prompt", portable(conversation(call["messages"]), data), tmp_path)
        if speaker == "member":
            tools = json.dumps(call["tools"], ensure_ascii=False, indent=2) + "\n"
            check("tools-api-member.json", portable(tools, data), tmp_path)
    finally:
        await rig.aclose()
        await team.memory.aclose()


@pytest.mark.parametrize("brain,speaker", CLI_TURNS)
async def test_an_owner_turn_on_a_command_line_brain_starts_it_with_the_committed_instructions(
    conn, tmp_path, data, monkeypatch, brain, speaker,
):
    client = FakeOpenRouter()
    team = Team(conn, tmp_path)
    rig = Rig(conn, client, FakeActions(), team=team.members, memory=team.memory)
    started = []

    async def run(driver, **kwargs):
        started.append((driver.hidden, kwargs["system"], kwargs["user"]))
        yield Event("session", "snapshot")
        [loop] = rig.service._cli_loops
        await loop._tool("answer", "send_message", message_args("Ready.", end_turn=True))
        yield Event("final", "Private.")

    monkeypatch.setattr(rig.service._cli_brains, "command", lambda name: ["never-started"])
    monkeypatch.setattr(rig.service._cli_brains, "available", lambda *args, **kwargs: True)
    monkeypatch.setattr(rig.service._background, "forget_member", AsyncMock(), raising=False)
    monkeypatch.setattr(cli.Driver, "run", run)
    try:
        member = team.members.store.create_member(**MEMBER, model="")
        rig.settings.set("agent_model", f"cli:{brain}")
        assert (await ask(rig, member.id if speaker == "member" else 0))["status"] == "done"
        assert not client.chat_calls
        [(hidden, system, user)] = started
        text = conversation([{"role": "system", "content": system}, {"role": "user", "content": user}])
        for code in hidden:
            text = text.replace(code, OWNER_CODE)
        check(f"owner-turn-{BRAINS[brain]}-{speaker}.prompt", portable(text, data), tmp_path)
    finally:
        await rig.aclose()
        await team.memory.aclose()


async def no_team_tool(*args, **kwargs):
    raise AssertionError("the task calls no team tool")


@pytest.mark.parametrize("speaker", SPEAKERS)
async def test_a_background_task_on_an_api_model_sends_the_committed_prompt(conn, tmp_path, data, speaker):
    rig = TaskRig(conn, Plugins(conn, tmp_path))
    memory = MemoryService(conn, tmp_path / "memory", QuietModel(), MemoryKeyStore(), quiet_s=3600, start_delay_s=3600)
    members = MembersService(conn, tmp_path, background=rig.service, memory=memory, now_ms=rig.wall, tz=timezone.utc)
    memory.member_exists = members.member_exists
    rig.service.use_memory(memory)
    rig.service.use_team(members, no_team_tool)
    try:
        member = members.store.create_member(**MEMBER)
        rig.client.replies.append(report("Done."))
        task = rig.service.submit(session_id="snapshot", text=TASK, language="en", model="fake/model",
                                  member_id=member.id if speaker == "member" else 0)
        await until(lambda: rig.task(task).state not in ("queued", "running"))
        assert rig.task(task).state == "done"
        [call] = rig.client.chat_calls
        assert [message["role"] for message in call["messages"]] == ["system", "user"]
        check(f"task-api-{speaker}.prompt", portable(conversation(call["messages"]), data), tmp_path)
    finally:
        await members.aclose()
        await memory.aclose()
        await rig.close()


def ok(content):
    return ToolOutcome(True, None, content)


def failed(kind="failed"):
    return ToolOutcome(False, kind, "The service did not answer.")


def first_note(calls, *, after=None):
    guard = ToolGuardrails()
    for name, arguments, outcome in calls:
        note = guard.after_call(name, arguments, outcome).note
        if note and note != after:
            return note
    raise AssertionError("the guard never spoke")


def refused_again(refusal):
    guard = ToolGuardrails()
    for _ in range(20):
        if note := guard.after_refusal("Notes__send", refusal).note:
            return note
    raise AssertionError("the guard never spoke")


def left_open(close):
    messages = [{"role": "assistant", "content": "", "tool_calls": [
        {"id": "call_1", "type": "function", "function": {"name": "web_search", "arguments": "{}"}}]}]
    return close(messages)[-1]["content"]


def stopped(messages):
    _not_made(messages, STOPPED_NOT_MADE)
    return messages


def reminder():
    now = [0.0]
    updates = ProgressUpdates(lambda: now[0])
    now[0] = 180.0
    return updates.reminder()


def loop_notes():
    from raphael_core.agent.chat_messages import AFTER_WORK, MIGRATION, REMINDER
    rates = {"query": "rates"}
    found, page = ok("Rates are unchanged."), ok("The rates page.")
    hint = first_note([("web_search", rates, found)])
    offered = {"web_search", "use_tool"}
    not_listed = _refusal(Call("call_1", "Notes__send", {}, "{}"), offered, cut=False)
    shots = with_screenshots([], [("call_1", "computer__look", [
        {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}}])])
    computer = ComputerVerification()
    computer.after("computer__click", {"x": 10, "y": 20}, True)
    code = CodeCheck()
    for path in ("src/rates.py", "src/table.py", "src/format.py", "tests/test_rates.py"):
        code.after("write_file", {"path": path}, True)
    return [
        ("the first search before using a card", hint),
        ("the same call with the same result, again and again", first_note([("web_search", rates, found)] * 10, after=hint)),
        ("the same calls in a cycle", first_note([("web_search", rates, found),
                                                  ("web_read", {"url": "https://example.org/rates"}, page)] * 10, after=hint)),
        ("reading a job that still runs", first_note([("local_job", {"job_id": "a1"},
                                                      ok(json.dumps({"job_id": "a1", "state": "running"})))] * 10)),
        ("the same failing call again", first_note([("web_read", {"url": "https://example.org/rates"}, failed())] * 10)),
        ("one tool failing with other arguments", first_note(
            [("web_read", {"url": f"https://example.org/{n}"}, failed()) for n in range(10)])),
        ("one command failing after another", first_note(
            [("local_exec", {"command": f"ls notes-{n}"}, ok(json.dumps({"exit_code": 2, "output": "No such file"})))
             for n in range(10)])),
        ("failures of different tools in a row", first_note([
            ("web_read", {"url": "https://example.org"}, failed("timeout")),
            ("show_page", {"html": "<p>Rates</p>"}, failed()),
            ("vm_exec", {"command": "curl https://example.org"}, failed())])),
        ("a refused call sent again", refused_again(not_listed)),
        ("a call to a tool that is not offered", _refusal(Call("call_1", "Notes__send", {}, "{}"), {"web_search"}, cut=False)),
        ("a call to a tool that is not listed", not_listed),
        ("a call cut off by the output limit", _refusal(Call("call_1", "web_search", {}, "{}"), offered, cut=True)),
        ("a call whose arguments are not an object", _refusal(Call("call_1", "web_search", "rates", "rates"), offered, cut=False)),
        ("after a call that was not made", ResultClass.NOT_SENT.next_step("web_search")),
        ("a call while delegated work runs", WAITING_FOR_WORK),
        ("an open call when the task is stopped", left_open(stopped)),
        ("an open call when the task reaches its limit", left_open(_settled)),
        ("an old session", MIGRATION),
        ("an unsent answer", REMINDER),
        ("work after sending", AFTER_WORK),
        ("a reply cut off by the output limit", CONTINUE_TEXT),
        ("a reply that promises work and makes no call", CONTINUE_NOW),
        ("a reply that went round in circles, in its place", REPETITION_LOOP_INTERRUPTED),
        ("a reply that went round in circles", LOOPED),
        ("a final reply after failed calls", failure_ledger(
            [("web_read", "timeout"), ("web_search", "failed")], ["web_search", "web_read", "show_page"])),
        ("a final reply after a failed sign-in", failure_ledger([("gmail__send", "auth_expired")], ["gmail__send", "web_search"])),
        ("a final reply after computer work that was not checked", computer.finishing()),
        ("a final reply after code changes with no check since", code.finishing()),
        ("a write that breaks a file that parsed before", introduced("rates.json", '{"rate": 1}', '{"rate": }')),
        ("a new file written with an error", introduced("rates.py", None, "def rates(:\n    return 1\n")),
        ("a final reply with no words", FINAL_REPORT),
        ("a task at its limit", WRAP_UP),
        ("screenshots from the computer", json.dumps(shots[-1]["content"], ensure_ascii=False, indent=2)),
        ("a screenshot left out of the saved conversation", without_computer_images(shots)[-1]["content"]),
        ("a long silence in a chat turn", reminder()),
        ("a turn continued after an interruption", RESUME_NOTE),
        ("a command line turn continued after a failure", cli.RECOVER),
        ("a command line turn whose computer tools changed", cli.COMPUTER_CHANGED),
        ("a command line session given new instructions", NEW_INSTRUCTIONS),
    ]


def test_the_notes_the_loop_adds_to_a_conversation_are_the_committed_ones(tmp_path):
    notes = loop_notes()
    assert all(isinstance(text, str) and text for _, text in notes)
    check("loop-notes.prompt", labelled(notes), tmp_path)


def test_the_snapshot_folder_holds_each_surface_once_with_lf_line_endings():
    kept = sorted(path.name for path in SNAPSHOTS.iterdir()) if SNAPSHOTS.is_dir() else []
    if writing():
        for name in set(kept) - set(SURFACES):
            (SNAPSHOTS / name).unlink()
        return
    assert kept == SURFACES, f"From core/, run `{COMMAND}` and commit the snapshots it writes and removes."
    assert [name for name in kept if b"\r" in (SNAPSHOTS / name).read_bytes()] == []


def test_a_changed_prompt_fails_with_the_command_that_renders_the_snapshots_again(tmp_path, monkeypatch):
    monkeypatch.delenv(WRITE, raising=False)
    (tmp_path / "turn.prompt").write_bytes(b"===== system =====\nAnswer briefly.\n")
    check("turn.prompt", "===== system =====\nAnswer briefly.\n", folder=tmp_path)
    with pytest.raises(pytest.fail.Exception) as failure:
        check("turn.prompt", "===== system =====\nAnswer at length.\n", folder=tmp_path)
    assert COMMAND in str(failure.value) and "-Answer briefly." in str(failure.value) and "+Answer at length." in str(failure.value)
    (tmp_path / "turn.prompt").write_bytes(b"===== system =====\r\nAnswer briefly.\r\n")
    with pytest.raises(pytest.fail.Exception, match="CRLF"):
        check("turn.prompt", "===== system =====\nAnswer briefly.\n", folder=tmp_path)
    with pytest.raises(AssertionError, match="path of this machine"):
        check("turn.prompt", f"===== system =====\nWork in {tmp_path / 'data'}.\n", tmp_path, folder=tmp_path)
    data = tmp_path / "data"
    shown = json.dumps({"work_folder": str(data / "members" / "a1")})
    assert portable(shown, data) == '{"work_folder": "<data>/members/a1"}'
