import json

import pytest

from raphael_core.agent.cli.drivers import Event
from raphael_core.computer.file_tools import FileReads
from raphael_core.computer.owner_files import OwnerFiles
from raphael_core.worker.code_check import NOTE_HEAD
from raphael_core.worker.loop import Call, ToolOutcome, Turn, run_task

from .test_completion_check import rig

FIRST = "The total is fixed."
SECOND = "The total is fixed and its tests pass."
BROKE = "Syntax check (Python 3.12): the file now has an error at line 2"


def owner_files(tmp_path):
    files = OwnerFiles(FileReads(), "run-1")

    async def execute(identifier, name, arguments):
        tool = name.rsplit("__", 1)[-1]
        if tool == "vm_exec":
            return ToolOutcome(True, content=json.dumps({"exit_code": 0, "output": "3 passed"}))
        found = await getattr(files, tool)({**arguments, "path": str(tmp_path / arguments["path"])})
        return ToolOutcome(found.ok, found.kind, found.text)

    return execute


def runs(*plays, brain="codex"):
    def made(play):
        async def run(loop):
            yield Event("session", "native-1")
            for name, arguments in play[:-1]:
                await loop._tool(f"call-{name}-{len(arguments)}", "computer__" + name, arguments)
            if play is plays[-1]:
                await loop._tool("answer", "send_message", {"message": play[-1]})
            yield Event("message", play[-1], data={"id": play[-1], "final": brain == "codex"})
            yield Event("final", play[-1])
        return run
    return [made(play) for play in plays]


WRITE = ("write_file", {"path": "app.py", "content": "def total(items):\n    return sum(items)\n"})
BREAK = ("edit_file", {"path": "app.py", "old_string": "sum(items)", "new_string": "sum(items"})
TEST = ("vm_exec", {"command": "pytest -q"})


def call(identifier, name, arguments):
    return Call(identifier, name, arguments, json.dumps(arguments))


def cli(monkeypatch, tmp_path, *plays, brain="codex"):
    turn = rig(monkeypatch, tmp_path, brain, runs(*plays, brain=brain))
    turn.loop.execute = owner_files(tmp_path)
    return turn


@pytest.mark.parametrize("brain", ["codex", "gemini"])
async def test_a_cli_member_that_changed_code_is_reminded_once_and_its_next_answer_ends_the_turn(monkeypatch, tmp_path, brain):
    turn = cli(monkeypatch, tmp_path, [WRITE, FIRST], [TEST, SECOND], brain=brain)
    outcome = await turn.loop.run()
    assert len(turn.calls) == 2 and turn.calls[1]["user"].startswith(NOTE_HEAD + " (app.py) and no check has run")
    assert outcome.status == "done" and not outcome.final and turn.loop.reply(outcome).text == SECOND
    assert turn.shown == [SECOND]


async def test_a_cli_member_is_reminded_only_once_and_never_for_a_document(monkeypatch, tmp_path):
    once = cli(monkeypatch, tmp_path, [WRITE, FIRST], [("write_file", {**WRITE[1], "content": "x = 2\n"}), SECOND])
    assert once.loop.reply(await once.loop.run()).text == SECOND and len(once.calls) == 2
    notes = cli(monkeypatch, tmp_path, [("write_file", {"path": "notes.md", "content": "# Plan (draft\n"}), FIRST])
    assert notes.loop.reply(await notes.loop.run()).text == FIRST and len(notes.calls) == 1
    checked = cli(monkeypatch, tmp_path, [WRITE, TEST, FIRST])
    assert checked.loop.reply(await checked.loop.run()).text == FIRST and len(checked.calls) == 1


@pytest.mark.parametrize("brain", ["codex", "gemini"])
@pytest.mark.parametrize("trouble", ["error", "silence"])
async def test_a_cli_run_that_fails_after_the_note_ends_with_the_members_first_answer(monkeypatch, tmp_path, trouble, brain):
    async def broken(loop):
        if trouble == "error":
            raise RuntimeError("the brain stopped")
        yield Event("final", "")

    turn = rig(monkeypatch, tmp_path, brain, [*runs([WRITE, FIRST], brain=brain), broken, broken])
    turn.loop.execute = owner_files(tmp_path)
    outcome = await turn.loop.run()
    assert outcome.status == "done" and turn.shown == [FIRST]
    assert turn.loop.reply(outcome).text == FIRST and turn.loop.failure is None


async def test_both_brains_read_a_syntax_error_their_edit_made_in_the_edits_own_result(monkeypatch, tmp_path):
    turn = cli(monkeypatch, tmp_path, [WRITE, BREAK, TEST, FIRST])
    assert turn.loop.reply(await turn.loop.run()).text == FIRST
    [edited] = [message["content"] for message in turn.loop.tool_messages
                if message["role"] == "tool" and "has been updated" in message["content"]]
    assert BROKE in edited
    (tmp_path / "app.py").unlink()

    execute = owner_files(tmp_path)

    class Host:
        def __init__(self):
            self.turns = [Turn("", [call("c1", *WRITE)]), Turn("", [call("c2", *BREAK)]), Turn("Done."), Turn("Not checked.")]
            self.seen = []

        async def chat(self, messages, tools, room=1, **_):
            self.seen = list(messages)
            return self.turns.pop(0)

        async def tool(self, call_id, name, arguments):
            return await execute(call_id, name, arguments)

    host = Host()
    await run_task(host, system="", user="", tools=[{"type": "function", "function": {"name": name, "parameters": {}}}
                                                      for name in ("write_file", "edit_file", "vm_exec")])
    [edited] = [message["content"] for message in host.seen if message["role"] == "tool" and "has been updated" in message["content"]]
    assert BROKE in edited
