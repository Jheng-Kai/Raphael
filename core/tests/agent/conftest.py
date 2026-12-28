import asyncio
import inspect
import json
import threading

import pytest
from harness_kit import message_args

from raphael_core.agent.commands import NONE
from raphael_core.background.tasks import Refused
from raphael_core.brain.meter import Usage
from raphael_core.brain.openrouter import ChatToolCall, ChatTurn, Completion, Decision, ToolCall, ToolPlan


@pytest.fixture(autouse=True)
def private_codex_environment(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    monkeypatch.setenv("CODEX_HOME", str(tmp_path / ".codex"))


def unseen_run(conn, turn_id):
    with conn:
        conn.execute("INSERT INTO worker_tasks(created_at_ms,state,session_id,language,text,turn_id,schedule_provenance)"
                     " VALUES(1,'running','routine:1','en','Look',?,'{\"silent\": true}')", (turn_id,))


def prediction_reply(text="The outline is ready.", *, cache_read=300, calls=()):
    usage = Usage(input=17, cache_read=cache_read, cache_write=7, output=8)
    return ChatTurn(text, list(calls), "openai/gpt-6-luna", 0.001, usage.prompt, usage.output, 1, usage=usage)


def prediction_args():
    return message_args("The outline is ready.")


def prediction_delivery(cache_read=300):
    args = prediction_args()
    sent = prediction_reply("", calls=[ChatToolCall("answer", "send_message", args, json.dumps(args))])
    return sent, prediction_reply("Private.", cache_read=cache_read)


class FakeBackground:
    def handoff_views(self, **scope):
        return []

    def handoff_views_for_turns(self, turn_ids):
        return {turn: self.handoff_views(source_turn_id=turn) for turn in turn_ids}

    def __init__(self):
        self.submitted = []
        self.attached = []
        self.cleared = 0
        self.refuse = None
        self.fail = None
        self.briefs = []
        self.files = []
        self.members = []
        self.asked_by = []

    def submit(self, *, session_id, text, language, model, attachments=(), member_id=0, asked_by=None):
        self.members.append(member_id)
        self.asked_by.append(asked_by)
        if self.refuse:
            raise Refused(self.refuse)
        if self.fail:
            raise self.fail
        self.submitted.append((session_id, text, language, model))
        self.files.append(list(attachments))
        return len(self.submitted)

    def brief_for_assistant(self, limit=3, *, member_id=0):
        return list(self.briefs)

    def attach_turn(self, task_id, turn_id):
        self.attached.append((task_id, turn_id))

    def clear(self):
        self.cleared += 1

    async def cancel_session(self, session_id, *, turn_id=None):
        return any(request[0] == session_id for request in self.submitted)

    def tasks_for_turns(self, turn_ids):
        brief = {"id": 0, "state": "running", "started_at_ms": 5}
        step = {"kind": "tool", "tool": "look", "server": "Notes", "outcome": "ok", "ms": 12,
                "reason": None, "at_ms": 6}  # fmt: skip
        return {
            turn_id: ({**brief, "id": task_id}, [step])
            for task_id, turn_id in self.attached
            if turn_id in turn_ids
        }


class FakeActions:
    def __init__(self, apps=()):
        self.apps = list(apps)
        self.calls = []
        self.threads = []
        self.listed = 0
        self.fail = {}

    def _do(self, name, *args):
        self.calls.append((name, *args))
        self.threads.append(threading.get_ident())
        if name in self.fail:
            raise self.fail[name]

    def open_url(self, url):
        self._do("open_url", url)

    def open_settings(self, uri):
        self._do("open_settings", uri)

    def press_key(self, name, times=1):
        self._do("press_key", name, times)

    def lock_screen(self):
        self._do("lock_screen")

    def list_start_apps(self):
        self.listed += 1
        self._do("list_start_apps")
        return list(self.apps)

    def launch_app(self, app_id):
        self._do("launch_app", app_id)

    def copy_to_clipboard(self, text):
        self._do("copy_to_clipboard", text)


@pytest.fixture
def actions():
    return FakeActions()


class FakeOpenRouter:
    def __init__(self):
        from harness_kit import DeliveryReminders
        self.reminders = DeliveryReminders()
        self.decisions = []
        self.replies = []
        self.texts = []
        self.plans = []
        self.chats = []
        self.decide_calls = []
        self.chat_calls = []
        self.json_calls = []
        self.text_calls = []
        self.plan_calls = []
        self.delay = 0.0

    async def _answer(self, queue, calls, kwargs, kind):
        calls.append(kwargs)
        if self.delay:
            await asyncio.sleep(self.delay)
        assert queue, f"an unexpected {kind} call"
        answer = queue.pop(0)
        if callable(answer):
            answer = answer(**kwargs)
            if inspect.isawaitable(answer):
                answer = await answer
        if isinstance(answer, BaseException):
            raise answer
        return answer

    async def decide(self, **kwargs):
        return await self._answer(self.decisions, self.decide_calls, kwargs, "decide")

    async def complete_json(self, **kwargs):
        return await self._answer(self.replies, self.json_calls, kwargs, "complete_json")

    async def chat_text(self, **kwargs):
        return await self._answer(self.texts, self.text_calls, kwargs, "chat_text")

    async def plan_tools(self, **kwargs):
        return await self._answer(self.plans, self.plan_calls, kwargs, "plan_tools")

    async def chat_tools(self, **kwargs):
        if self.reminders.handles(kwargs["messages"]):
            return await self.reminders.answer(kwargs)
        return await self._answer(self.chats, self.chat_calls, kwargs, "chat_tools")

    @property
    def calls(self):
        return (
            len(self.decide_calls)
            + len(self.json_calls)
            + len(self.text_calls)
            + len(self.plan_calls)
        )


@pytest.fixture
def client():
    return FakeOpenRouter()


def choice(name, confidence=0.93):
    return {
        "type": "choice",
        "choice": name,
        "confidence": confidence,
        "probabilities": {name: confidence},
    }


def noul(value):
    return {"type": "noul", "noul": value}


def answers(
    route="chat", command=NONE, weather=0.01, search=0.02, time=0.03, route_confidence=0.93,
    command_confidence=0.9,
):  # fmt: skip
    return {
        "route": choice(route, route_confidence),
        "command": choice(command, command_confidence),
        "needs_weather": noul(weather),
        "needs_search": noul(search),
        "needs_time": noul(time),
    }


def decision(route="chat", command=NONE, *, cost=0.00004, **kwargs):
    return Decision(answers=answers(route, command, **kwargs), cost_usd=cost, latency_ms=600)


def completion(data, cost=0.0003, model="openai/gpt-6-luna"):
    return Completion(
        data=data, model=model, cost_usd=cost, prompt_tokens=300, completion_tokens=20,
        latency_ms=900,
    )  # fmt: skip


def classification(**overrides):
    data = {
        "route": "chat",
        "command": "none",
        "needs_weather": False,
        "needs_search": False,
        "needs_time": False,
        "target": "",
    }
    return {**data, **overrides}


def tool_plan(*calls, cost=0.0004):
    return ToolPlan(
        calls=[ToolCall(name, arguments) for name, arguments in calls],
        model="openai/gpt-6-luna",
        cost_usd=cost,
        prompt_tokens=400,
        completion_tokens=20,
        latency_ms=700,
    )
