import asyncio
import inspect
import json

import pytest
from harness_kit import message_args

from raphael_core.background.tasks import Refused
from raphael_core.brain.meter import Usage
from raphael_core.brain.catalog import CatalogEntry, ModelPrice
from raphael_core.brain.openrouter import ChatToolCall, ChatTurn, Completion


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


def use(name, arguments):
    return ("use_tool", {"name": name, "arguments": arguments})


def chat(text, *calls, call_id=None):
    return ChatTurn(text, [ChatToolCall(call_id or f"unnamed_call_{n}", name, args, json.dumps(args))
                           for n, (name, args) in enumerate(calls)], "fake/model", 0.3, 10, 10, 1)


class FakeOpenRouter:
    def __init__(self):
        from harness_kit import DeliveryReminders
        self.reminders = DeliveryReminders()
        self.replies = []
        self.texts = []
        self.chats = []
        self.chat_calls = []
        self.json_calls = []
        self.text_calls = []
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

    async def complete_json(self, **kwargs):
        return await self._answer(self.replies, self.json_calls, kwargs, "complete_json")

    async def chat_text(self, **kwargs):
        return await self._answer(self.texts, self.text_calls, kwargs, "chat_text")

    async def chat_tools(self, **kwargs):
        if self.reminders.handles(kwargs["messages"]):
            return await self.reminders.answer(kwargs)
        return await self._answer(self.chats, self.chat_calls, kwargs, "chat_tools")

    @property
    def calls(self):
        return len(self.json_calls) + len(self.text_calls)


@pytest.fixture
def client():
    return FakeOpenRouter()


def completion(data, cost=0.0003, model="openai/gpt-6-luna"):
    return Completion(
        data=data, model=model, cost_usd=cost, prompt_tokens=300, completion_tokens=20,
        latency_ms=900,
    )  # fmt: skip


JSON_ROLES = {"structured_output", "reasoning", "reasoning_off", "max_tokens"}


def llm(model_id: str, *, tools: bool = True, kind: str = "llm") -> CatalogEntry:
    capabilities = JSON_ROLES | ({"tool_calling"} if tools else set())
    return CatalogEntry(
        id=model_id,
        kind=kind,
        name=model_id.split("/")[-1],
        provider="Maker",
        price=ModelPrice(input_per_mtok=0.1, output_per_mtok=0.5),
        variable_price=False,
        context_length=None,
        created_at_ms=None,
        capabilities=frozenset(capabilities),
    )


async def resume_connected(rig, turn_id, done=()):
    from types import SimpleNamespace

    saved = SimpleNamespace(name="Sample", state="connected", done=done, language="en")
    rig.service._cards = SimpleNamespace(cards_of=lambda turn: [saved] if turn == turn_id else [], views=lambda ids: {})
    return await rig.service.resume_turn(turn_id)
