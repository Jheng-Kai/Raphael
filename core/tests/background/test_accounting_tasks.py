import json
from types import SimpleNamespace

import pytest

from raphael_core.background.service import task_ledger
from raphael_core.brain.openrouter import ChatTurn
from raphael_core.brain.spend import SpendTracker
from raphael_core.brain.windows import remember

from .test_run import Rig

WORK = "job, member_id, conversation_id, turn_id, task_id, context_window, grain"


@pytest.fixture
async def rig(conn, plugins):
    rig = Rig(conn, plugins, context_window=131_072)
    yield rig
    await rig.meteo.http.aclose()


def rows(conn, columns=WORK):
    return [tuple(row) for row in conn.execute(f"SELECT {columns} FROM spend ORDER BY id")]


def total(makeup):
    return sum(sum(value.values()) if isinstance(value, dict) else value
               for key, value in makeup.items() if key != "estimated")


def test_accounting_a_task_ledger_names_its_task_the_conversation_it_came_from_and_its_job(conn):
    spend = SpendTracker(conn)
    remember("vendor/model", 64_000)
    work = task_ledger(spend, SimpleNamespace(id=42, member_id=3, scope="member", mode="work"),
                       SimpleNamespace(conversation_id=7))
    room = task_ledger(spend, SimpleNamespace(id=43, member_id=None, scope="room", mode="delegate"), None)
    work.add(model="vendor/model", cost_usd=0.0, prompt_tokens=10)
    room.add(model="other/model", cost_usd=0.0, prompt_tokens=5)
    assert rows(conn) == [("work", 3, 7, None, 42, 64_000, "request"), ("room", None, None, None, 43, None, "request")]


async def test_accounting_a_task_request_records_its_window_and_what_its_prompt_was_made_of(rig, conn):
    rig.run.ledger.task_id = rig.task_id
    rig.client.replies = [ChatTurn("Done.", [], "fake/model", 0.001, 20_000, 10, 50)]
    await rig.chat([{"role": "system", "content": "Rules. " * 40}, {"role": "user", "content": "Look up the weather."}])
    [(task, window, text)] = rows(conn, "task_id, context_window, makeup")
    makeup = json.loads(text)
    assert (task, window) == (rig.task_id, 131_072)
    assert makeup["estimated"] is True and total(makeup) == 20_000
    assert makeup["tools"]["builtin"] > makeup["system"] > makeup["messages"] > 0
