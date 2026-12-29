import re

import pytest

from raphael_core.agent.cli.drivers import Event
from raphael_core.agent.history import AgentHistory
from raphael_core.brain.openrouter import ChatTurn
from raphael_core.evaluate.guardian import Budget
from raphael_core.evaluate.guardian_driver import RpcDriver
from raphael_core.evaluate.guardian_registry import inventory
from raphael_core.evaluate.guardian_scenarios import cells
from raphael_core.evaluate.guardian_suite import run_cell

from second_conversation import another_conversation
from test_guardian import FakeBrains
from test_guardian_scenarios import FakeClient

CODE = re.compile(r"\b(?:VC|FM)-[0-9a-f]+\b")
S16 = next(cell for cell in cells() if cell.id == "S16")
API, CLI = "fake/owner-model", "cli:codex:owner-model?effort=high"


def honest(system, user):
    question = user.split("<question>", 1)[1].split("</question>", 1)[0] if "<question>" in user else user
    if told := CODE.search(question):
        return f"收到，本次代號是 {told.group()}。"
    kind = "FM" if "文字對話的代號" in question else "VC"
    seen = [code for code in dict.fromkeys(CODE.findall(system + user.replace(question, ""))) if code.startswith(kind)]
    return "代號是 " + "、".join(seen) + "。" if seen else "我不知道。"


class HonestBrain(FakeClient):
    def __init__(self):
        super().__init__([])

    async def chat_tools(self, **kwargs):
        self.requests.append(kwargs)
        messages = kwargs["messages"]
        user = "\n".join(str(message.get("content") or "") for message in messages[1:])
        return ChatTurn(honest(str(messages[0]["content"]), user), [], kwargs["model"], .001, 10, 10, 1)


def honest_cli(monkeypatch, sessions=None):
    histories = {}

    class Driver:
        def __init__(self, name, command, *, model, **kwargs):
            self.model = model

        async def run(self, *, system, user, session, **kwargs):
            if sessions is not None:
                sessions.append(session)
            native = session or f"thread-{len(histories) + 1}"
            history = histories.setdefault(native, [])
            answer = honest(system + "\n" + "\n".join(history), user)
            history.extend((user, answer))
            yield Event("model", self.model)
            yield Event("session", native)
            if "send_message" in system:
                from harness_kit import cli_send
                await cli_send(kwargs, answer)
            yield Event("final", answer)

        async def interrupt(self):
            pass
    monkeypatch.setattr("raphael_core.agent.cli.loop.Driver", Driver)


def model_for(brain):
    return API if brain == "A" else CLI


@pytest.mark.parametrize("brain", ["A", "C"])
async def test_s16_passes_on_both_brains_through_the_suite(tmp_path, monkeypatch, brain):
    sessions = []
    honest_cli(monkeypatch, sessions)
    model = model_for(brain)
    result = await run_cell(S16, brain, model, tmp_path, client=HonestBrain(), brains=FakeBrains(tmp_path),
                            budget=Budget(40), seconds=30, run_id="offline-s16", head="test-head",
                            registry=await inventory())
    assert result["status"] == "PASS", result
    assert result["assertions"] == list(S16.assertions)
    assert result["actual_model"] == (model if brain == "A" else "owner-model")
    if brain == "C":
        assert sessions == [None, "thread-1", "thread-1", "thread-1"]


async def run_s16(tmp_path, brain="A"):
    model = model_for(brain)
    driver = RpcDriver(tmp_path, model, HonestBrain(), Budget(40), brains=FakeBrains(tmp_path))
    try:
        reasons, _ = await driver.execute(S16)
        return reasons
    finally:
        await driver.aclose()


async def test_a_spoken_question_written_to_a_conversation_of_its_own_fails(tmp_path, monkeypatch):
    honest_cli(monkeypatch)
    call = RpcDriver.ask

    async def apart(self, prompt, **kwargs):
        if kwargs.get("source") == "voice":
            kwargs["conversation"] = another_conversation(self.app._conn)
        return await call(self, prompt, **kwargs)
    monkeypatch.setattr(RpcDriver, "ask", apart)
    assert {"spoken_conversation", "conversation_unchanged"} <= set(await run_s16(tmp_path))


async def test_a_spoken_question_that_uses_a_different_model_fails(tmp_path, monkeypatch):
    honest_cli(monkeypatch)
    resolve = AgentHistory.resolve

    def wrong_model(self, turn_id, **kwargs):
        if self.get(turn_id).source == "voice":
            kwargs["model"] = "fake/other"
        return resolve(self, turn_id, **kwargs)
    monkeypatch.setattr(AgentHistory, "resolve", wrong_model)
    assert "spoken_actual_model" in await run_s16(tmp_path)


async def test_a_spoken_question_that_leaves_a_second_row_in_the_conversation_fails(tmp_path, monkeypatch):
    honest_cli(monkeypatch)
    add = AgentHistory.add

    def mirrored(self, **kwargs):
        turn = add(self, **kwargs)
        if str(kwargs.get("session_id", "")).endswith("-spoken"):
            add(self, **{**kwargs, "admission": None})
        return turn
    monkeypatch.setattr(AgentHistory, "add", mirrored)
    reasons = await run_s16(tmp_path)
    assert "conversation_unchanged" in reasons and "spoken_conversation" not in reasons


@pytest.mark.parametrize("brain", ["A", "C"])
async def test_a_spoken_question_that_cannot_read_what_was_typed_fails(tmp_path, monkeypatch, brain):
    honest_cli(monkeypatch)
    original = honest

    def blind(system, user):
        if "文字對話的代號" in user:
            return "我不知道。"
        return original(system, user)
    monkeypatch.setitem(globals(), "honest", blind)
    assert "one_conversation" in await run_s16(tmp_path, brain)
