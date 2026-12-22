import json

import pytest

from raphael_core.worker.code_check import NOTE_HEAD, CodeCheck, runs_a_check
from raphael_core.worker.loop import Stop, ToolOutcome, Turn, result_text, run_task

from .test_loop import FakeHost, ask, ran, report

TOOLS = [{"type": "function", "function": {"name": name, "description": name, "parameters": {"type": "object"}}}
         for name in ("edit_file", "write_file", "vm_exec", "read_file")]


def edit(path, id=None):
    return ask("edit_file", {"path": path, "old_string": "a", "new_string": "b"}, id or f"e-{path}")


def command(text, id=None):
    return ask("vm_exec", {"command": text}, id or f"c-{text}")


def answer(name, arguments):
    return ran(0, "3 passed") if name == "vm_exec" else ToolOutcome(True, None, "The file has been updated.")


def notes(host):
    return [m["content"] for m in host.conversations[-1] if m["role"] == "user" and str(m["content"]).startswith(NOTE_HEAD)]


def said(outcome):
    return json.loads(outcome.final)["text"]


async def run(host, **kwargs):
    return await run_task(host, system="SYSTEM", user="USER", tools=TOOLS, **kwargs)


async def test_a_turn_that_changed_code_and_ran_no_check_is_reminded_once_before_it_ends():
    host = FakeHost([Turn("", [edit("src/app.py"), edit("src/util.py")]), report("Done."), report("Changed; not checked."),
                     report("unused")], answer)
    outcome = await run(host)
    assert said(outcome) == "Changed; not checked." and outcome.model_calls == 3
    [note] = notes(host)
    assert note.startswith(NOTE_HEAD + " (app.py, util.py) and no check has run since the last change.")
    assert "AGENTS.md, CLAUDE.md or manifest" in note and "say in your answer that the change was not checked" in note


async def test_a_member_that_runs_the_check_after_the_note_ends_with_its_new_answer():
    host = FakeHost([Turn("", [edit("app.py")]), report("Done."), Turn("", [command("npm test")]), report("Tests pass.")], answer)
    outcome = await run(host)
    assert said(outcome) == "Tests pass." and len(notes(host)) == 1


@pytest.mark.parametrize("calls,reminded", [
    ([edit("app.py"), command("cd app && pytest -q")], False),
    ([command("make test"), edit("main.go")], True),
    ([edit("app.py"), command("pytest"), edit("app.py", "again")], True),
    ([edit("app.py"), command("git diff && ls -la")], True),
    ([edit("README.md"), ask("write_file", {"path": "notes/plan.txt", "content": "x"}, "w")], False),
    ([ask("read_file", {"path": "app.py"}, "r")], False),
])
async def test_only_code_changed_since_the_last_check_gets_the_note(calls, reminded):
    host = FakeHost([*(Turn("", [call]) for call in calls), report("Done."), report("Not checked.")], answer)
    outcome = await run(host)
    assert said(outcome) == ("Not checked." if reminded else "Done.") and len(notes(host)) == reminded


async def test_a_command_that_could_not_run_or_an_edit_that_failed_counts_for_nothing():
    host = FakeHost([Turn("", [edit("app.py")]), Turn("", [command("pytest")]), report("Done."), report("Not checked.")],
                    lambda name, arguments: ran(127, "pytest: not found") if name == "vm_exec" else answer(name, arguments))
    assert said(await run(host)) == "Not checked." and len(notes(host)) == 1
    failed = FakeHost([Turn("", [edit("app.py")]), report("Could not change it.")], lambda *_: ToolOutcome(False, "not_read"))
    assert said(await run(failed)) == "Could not change it." and not notes(failed)


async def test_the_note_never_follows_an_owners_no():
    host = FakeHost([Turn("", [edit("app.py")]), Turn("", [command("pytest")]), report("You said no to the tests.")],
                    lambda name, arguments: ToolOutcome(False, "denied") if name == "vm_exec" else answer(name, arguments))
    outcome = await run(host, corrective_rounds=1)
    assert said(outcome) == "You said no to the tests." and outcome.model_calls == 3 and not notes(host)


async def test_a_failure_after_the_note_still_ends_the_turn_with_the_members_answer():
    host = FakeHost([Turn("", [edit("app.py")]), report("Done."), Stop("failed", "network")], answer)
    outcome = await run(host)
    assert (outcome.status, said(outcome)) == ("done", "Done.")
    quiet = FakeHost([Turn("", [edit("app.py")]), report("Done."), Turn(""), Turn("")], answer)
    outcome = await run(quiet)
    assert (outcome.status, said(outcome)) == ("done", "Done.")


async def test_a_resumed_run_knows_what_it_changed_and_whether_it_was_already_reminded():
    call = {"id": "e1", "type": "function", "function": {"name": "edit_file", "arguments": json.dumps({"path": "app.py"})}}
    earlier = [{"role": "system", "content": "SYSTEM"}, {"role": "user", "content": "USER"},
               {"role": "assistant", "content": None, "tool_calls": [call]},
               {"role": "tool", "tool_call_id": "e1", "content": result_text("edit_file", ToolOutcome(True, None, "updated"))}]
    host = FakeHost([report("Done."), report("Not checked.")])
    assert said(await run(host, messages=earlier)) == "Not checked." and len(notes(host)) == 1
    check = CodeCheck()
    check.after("edit_file", {"path": "app.py"}, True)
    reminded = [*earlier, {"role": "assistant", "content": "Done."}, {"role": "user", "content": check.finishing()}]
    again = FakeHost([report("Done.")])
    assert said(await run(again, messages=reminded)) == "Done."


def test_the_note_is_once_and_names_a_few_files_by_their_names():
    check = CodeCheck()
    for number in range(5):
        check.after("mcp:owner_files/edit_file", {"path": f"C:\\work\\part{number}.ts"}, True)
    note = check.finishing()
    assert "(part0.ts, part1.ts, part2.ts and 2 more)" in note and check.finishing() is None


@pytest.mark.parametrize("text,checks", [
    ("pytest -q", True), ("npm test", True), ("cd app && make", True), ("FOO=1 cargo test", True),
    ("python3 app.py", True), ("(cd web && npx tsc --noEmit)", True), ("source .venv/bin/activate && pytest", True),
    ("ls -la", False), ("git diff && git status", False), ("cat app.py | head -n 20", False), ("pwd; ls", False),
    ("", False), (None, False),
])
def test_a_command_counts_as_a_check_unless_it_only_looks_around(text, checks):
    assert runs_a_check(text) is checks
