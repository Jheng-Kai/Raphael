from types import SimpleNamespace
import pytest

from raphael_core.agent.cli import loop as cli_loop
from raphael_core.background.cli import member_loop

FIND = {"type": "function", "function": {"name": "find_tools", "description": "Find.", "parameters": {"type": "object"}}}
USE = {"type": "function", "function": {"name": "use_tool", "description": "Use.", "parameters": {"type": "object"}}}


def loop_with(answers, made=None):
    async def tool(call):
        if made is not None:
            made.append((call["name"], call["arguments"]))
        return answers[call["name"]]

    run = SimpleNamespace(tool=tool, model="cli:codex", ledger=None, attachments=(), touch=lambda: None, snapshot=None)
    task = SimpleNamespace(id=4, member_id=3, language="en", scope="exchange", text="Find the notes")
    spec = {"system": "persona", "user": "task", "tools": [FIND, USE]}
    return member_loop(None, None, task, run, spec, wait_s=1, progress=lambda text: None)


def names(loop):
    return [item["function"]["name"] for item in loop.tools]


async def test_a_search_changes_nothing_and_use_tool_goes_to_the_run():
    made = []
    loop = loop_with({"find_tools": {"ok": True, "content": '{"name": "Notes__look"}'},
                      "use_tool": {"ok": True, "content": "found"}}, made)
    assert (await loop.execute("1", "find_tools", {"query": "look"})).ok
    assert names(loop) == ["find_tools", "use_tool"] and not loop.catalog_changed
    assert (await loop.execute("2", "use_tool", {"name": "Notes__look", "arguments": {"topic": "x"}})).ok
    assert made[-1] == ("use_tool", {"name": "Notes__look", "arguments": {"topic": "x"}})
    assert names(loop) == ["find_tools", "use_tool"] and not loop.catalog_changed


async def test_the_loop_keeps_its_own_native_session_to_start_the_same_cli_again():
    loop = loop_with({})
    assert loop.sessions.get(3, "cli:codex", "room-task-4") is None
    loop.sessions.put(3, "cli:codex", "thread-1", "room-task-4")
    assert loop.sessions.get(3, "cli:codex", "room-task-4") == "thread-1"
    other = loop_with({})
    assert other.sessions.get(3, "cli:codex", "room-task-4") is None, "another task's loop never resumes it"


@pytest.mark.parametrize('session', [None, 'same-task-session'])
async def test_a_search_and_its_call_finish_in_one_cli_run(monkeypatch, tmp_path, session):
    from raphael_core.agent.cli.drivers import Event
    loop = loop_with({'find_tools': {'ok': True, 'content': '{"name": "Notes__look", "description": "Read the launch notes."}'},
                      'use_tool': {'ok': True, 'content': 'The launch is on Friday.'}})
    loop.brains = SimpleNamespace(environ={}, home=tmp_path, command=lambda _: ['fake'], available=lambda *a, **k: True)
    loop.ledger = SimpleNamespace(add=lambda **kwargs: None)
    loop.refresh_tools = lambda: loop.tools
    attempts = []

    class Driver:
        def __init__(self, *args, **kwargs):
            pass

        async def run(self, **kwargs):
            attempts.append(kwargs)
            if session:
                yield Event('session', session)
            await loop._tool('find', 'find_tools', {'query': 'launch notes'})
            yield Event('tool_end', data={'name': 'find_tools'})
            await loop._tool('use', 'use_tool', {'name': 'Notes__look', 'arguments': {}})
            yield Event('tool_end', data={'name': 'use_tool'})
            yield Event('final', 'The launch is on Friday.')

        async def interrupt(self):
            pass
    monkeypatch.setattr(cli_loop, 'Driver', Driver)
    result = await loop.run()
    assert result.status == 'done' and len(attempts) == 1
    await loop.aclose()


def test_a_fresh_start_of_handed_over_work_still_knows_when_it_is_done():
    task = SimpleNamespace(id=4, member_id=3, language="en", scope="private", text="Write the report",
                           done_when="It names three sources", deliverables=["report.md"])
    run = SimpleNamespace(tool=None, model="cli:codex", ledger=None, attachments=(), touch=lambda: None, snapshot=None)
    loop = member_loop(None, None, task, run, {"system": "persona", "user": "Everything", "tools": []}, wait_s=1, progress=lambda text: None)
    fresh = loop._fresh_user()
    assert fresh.startswith("<question>\nWrite the report\n</question>")
    assert "It names three sources" in fresh and "report.md" in fresh


def test_a_fresh_start_of_handed_over_work_keeps_what_its_colleagues_found():
    run = SimpleNamespace(tool=None, model="cli:codex", ledger=None, attachments=(), touch=lambda: None, snapshot=None)
    for done_when in ("It names three sources", ""):
        task = SimpleNamespace(id=4, member_id=3, language="en", scope="private", text="Write the report", done_when=done_when, deliverables=[])
        spec = {"system": "persona", "user": "Everything", "tools": [], "results": "The archive opens on Monday."}
        loop = member_loop(None, None, task, run, spec, wait_s=1, progress=lambda text: None)
        fresh = loop._fresh_user()
        assert "Write the report" in fresh and "The archive opens on Monday." in fresh and ("Acceptance criteria" in fresh) is bool(done_when)
