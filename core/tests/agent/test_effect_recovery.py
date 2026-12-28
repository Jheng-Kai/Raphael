import asyncio
import hashlib
import json

import pytest

from harness_kit import CrashPoint, InjectedCrash, ScriptedModel
from raphael_core.agent.permissions import PermissionCards
from raphael_core.brain.clis import CLI_IDS
from raphael_core.computer.handback import ComputerReport
from raphael_core.integrations.client import CallOutcome, McpFailure
from raphael_core.memory import tool_events
from raphael_core.worker.guards import canonical

from .conftest import decision
from .test_narration import chat, use
from .test_permission_cards import finished, owner, typed
from .test_plugins import plugins
from .test_service import make_rig


@pytest.mark.parametrize("brain", [None, *CLI_IDS])
async def test_edit_during_unfinished_work_keeps_the_original_request_and_reuses_its_write(owner, plugins, client, monkeypatch, brain):
    from raphael_core.agent.cli import loop as cli
    from raphael_core.agent.cli.drivers import Event
    from .test_joined_edit import OLD, NEW, BLUE, conversation, replace
    from .test_narration import send, typed as submit
    from .test_send_message import cli_brain
    from .test_service import until

    rig = owner.rig
    rig.settings.set("action_mode", "direct")
    await plugins.connect(name="Sample", note="T0")
    writing, allow_result, read, finish = [asyncio.Event() for _ in range(4)]
    first = "Save a note and tell me its number."
    write = use("Sample__note", {"text": "Cups"})
    applied, prompts, answers = [], [], []
    receipt = "Saved note number 41."

    async def backend(server, name, arguments, **kwargs):
        applied.append(arguments["text"])
        writing.set()
        await allow_result.wait()
        return CallOutcome(receipt, False)

    async def wait_for_edit(**kwargs):
        assert OLD in str(kwargs["messages"])
        read.set()
        await finish.wait()
        return chat("Outdated")

    def retry(**kwargs):
        prompts.append(str(kwargs["messages"]))
        return chat("", write, call_id="second")

    def answer(**kwargs):
        answers.append(kwargs["messages"][-1]["content"])
        return chat("", send(receipt), send(BLUE))

    async def steer(driver, words, **kwargs):
        if queued := kwargs.get("queued"):
            queued.set_result(None)
        return True

    async def run(driver, **kwargs):
        [loop] = rig.service._cli_loops
        yield Event("session", kwargs["session"] or "sample")
        yield Event("turn", "active")
        if not applied:
            assert (await loop._tool("first", *write)).ok
            await until(lambda: loop._responding)
            read.set()
            await finish.wait()
        else:
            prompts.append(kwargs["user"])
            answers.append((await loop._tool("second", *write)).content)
            await loop._tool("result", *send(receipt))
            await loop._tool("choice", *send(BLUE))
        yield Event("final", "")

    monkeypatch.setattr(plugins.hub._connector, "call_tool", backend)
    if brain:
        cli_brain(rig, monkeypatch, brain, run)
        monkeypatch.setattr(cli.Driver, "steer", steer)
    else:
        client.chats = [chat("", write, call_id="first"), wait_for_edit, retry, answer, chat("")]
    task = asyncio.create_task(submit(rig, first))
    try:
        await asyncio.wait_for(writing.wait(), 4)
        turn = (await submit(rig, OLD))["turn_id"]
        allow_result.set()
        await asyncio.wait_for(read.wait(), 4)
        await asyncio.wait_for(replace(rig, turn), 4)
    finally:
        allow_result.set()
        finish.set()
        await asyncio.gather(task, return_exceptions=True)
    await until(lambda: not rig.service._drains)
    assert len(prompts) == 1 and OLD not in prompts[0]
    assert [prompts[0].count(word) for word in (first, NEW, receipt)] == [1, 1, 1]
    assert applied == ["Cups"]
    assert len(answers) == 1 and receipt in answers[0]
    assert conversation(rig) == [first, NEW, receipt, BLUE]


async def test_recovery_continues_after_an_approved_effect_raises(owner, plugins, client, monkeypatch, make_rig):
    await plugins.connect(note="T2")
    asked = []
    for text in ("first", "second"):
        model = ScriptedModel(chat("", use("Notes__note", {"text": text})), finished("Saved."))
        monkeypatch.setattr(client, "chat_tools", model.chat_tools)
        client.decisions.append(decision("answer"))
        cards = PermissionCards(owner.conn)
        rig = make_rig(plugins=plugins.hub, gate=owner.gate, permissions=cards)
        asked.append(await typed(rig, text=f"Save the {text} example.", session=text))
        assert asked[-1].get("confirm"), (asked[-1], len(model.chat_calls))
        crash = CrashPoint("approved")
        with monkeypatch.context() as approval_boundary:
            approval_boundary.setattr(cards, "_notify", lambda *_: crash("approved"))
            with pytest.raises(InjectedCrash, match="approved"):
                await rig.confirm(asked[-1]["confirm"]["id"])
        await rig.aclose()
    attempts = []

    async def backend(server, name, arguments, **kwargs):
        attempts.append(arguments["text"])
        return CallOutcome(f"Saved the {arguments['text']} note.", False)

    monkeypatch.setattr(plugins.hub._connector, "call_tool", backend)
    failed = iter([True])
    owner.conn.create_function("fail_effect_publish", 1,
                               lambda turn_id: turn_id == asked[0]["turn_id"] and next(failed, False))
    owner.conn.executescript(
        "CREATE TEMP TRIGGER reject_one_effect BEFORE INSERT ON turn_tool_events "
        "WHEN fail_effect_publish(NEW.turn_id) BEGIN SELECT RAISE(ABORT, 'write failed'); END;"
    )
    restarted = make_rig(plugins=plugins.hub, gate=owner.gate, permissions=PermissionCards(owner.conn))
    restarted.service.start()
    await asyncio.gather(restarted.service._effect_recovery, return_exceptions=True)
    assert attempts == ["first", "second"]
    first, second = [tool_events.read(owner.conn, ask["turn_id"])[0] for ask in asked]
    assert first["outcome"] == "outcome_unknown"
    assert "Saved the second note." in second["redacted_result"]


@pytest.mark.parametrize("replay", ["same", "changed", "additional"])
async def test_resuming_after_restart_reuses_a_completed_write(owner, plugins, client, monkeypatch, make_rig, replay):
    applied = []

    async def backend(server, name, arguments, **kwargs):
        applied.append((arguments["text"], kwargs["idempotency_key"]))
        return CallOutcome(f"Saved note number {40 + len(applied)}.", False)

    await plugins.connect(note="T2")
    monkeypatch.setattr(plugins.hub._connector, "call_tool", backend)
    proposal = chat("", use("Notes__note", {"text": "sample"}))
    crash = CrashPoint("after_write")
    model = ScriptedModel(proposal, lambda **_: crash("after_write"))
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    client.decisions.append(decision("answer"))
    asked = await typed(owner.rig)
    with pytest.raises(InjectedCrash, match="after_write"):
        await owner.confirm(asked)
    turn_id = asked["turn_id"]
    await owner.rig.aclose()

    plugins.hub.strict.pop("note")
    owner.rig.settings.set("action_mode", "direct")
    fresh = chat("", use("Notes__note", {"text": "changed" if replay == "changed" else "sample"}),
                 call_id="toolu_fresh")
    resumed = ScriptedModel(fresh, *([fresh] if replay == "additional" else []), finished("Checked."))
    monkeypatch.setattr(client, "chat_tools", resumed.chat_tools)
    client.decisions.append(decision("answer"))
    restarted = make_rig(plugins=plugins.hub, gate=owner.gate, permissions=PermissionCards(owner.conn))
    restarted.service.start()
    await restarted.service.resume_turn(turn_id, report=ComputerReport("done", "Ready.", "sign_in", "Sample", "en"))
    assert [text for text, _ in applied] == {
        "same": ["sample"], "changed": ["sample", "changed"], "additional": ["sample", "sample"],
    }[replay]
    assert len({key for _, key in applied}) == len(applied)
    number = 42 if replay == "changed" else 41
    assert f"Saved note number {number}." in resumed.chat_calls[1]["messages"][-1]["content"]
    if replay == "additional":
        assert "Saved note number 42." in resumed.chat_calls[2]["messages"][-1]["content"]


@pytest.mark.parametrize(("original", "resumed", "sent", "results", "first_unsent"), [
    pytest.param(("A", "B"), ("B", "A"), ("A", "B"), ("Saved 2.", "Saved 1."), False, id="reordered"),
    pytest.param(("A",), (None, "A"), ("A",), ("not sent", "Saved 1."), False, id="refused-first"),
    pytest.param(("A", "B", "A"), ("A", "A", "A"), ("A", "B", "A", "A"),
                 ("Saved 1.", "Saved 3.", "Saved 4."), False, id="repeated"),
    pytest.param(("A", "B", "A"), ("A",), ("B", "A"), ("Saved 2.",), True, id="fail-other-retry"),
])
async def test_resume_matches_each_occurrence_of_the_same_write(owner, plugins, client, monkeypatch, make_rig,
                                                               original, resumed, sent, results, first_unsent):
    attempted = []
    applied = []

    async def backend(server, name, arguments, **kwargs):
        call = (arguments["text"], kwargs["idempotency_key"])
        attempted.append(call)
        if first_unsent and len(attempted) == 1:
            raise McpFailure("gone", dispatched=False)
        applied.append(call)
        return CallOutcome(f"Saved {len(applied)}.", False)

    def proposals(texts, prefix):
        return [chat("", use("Notes__note", {} if text is None else {"text": text}), call_id=f"{prefix}_{i}")
                for i, text in enumerate(texts)]

    owner.rig.settings.set("action_mode", "direct")
    server_id = await plugins.connect(note="T0")
    monkeypatch.setattr(plugins.hub._connector, "call_tool", backend)
    initial = ScriptedModel(*proposals(original, "initial"), finished("Saved."))
    monkeypatch.setattr(client, "chat_tools", initial.chat_tools)
    client.decisions.append(decision("answer"))
    rig = owner.rig
    turn_id = (await typed(rig))["turn_id"]
    if first_unsent:
        assert [row["state"] for row in owner.conn.execute(
            "SELECT state FROM tool_effects WHERE turn_id=? ORDER BY rowid", (turn_id,),
        )] == ["not_sent", "done", "done"]
        await rig.aclose()
        rig = make_rig(plugins=plugins.hub, gate=owner.gate, permissions=PermissionCards(owner.conn))
        rig.service.start()

    resumed_model = ScriptedModel(*proposals(resumed, "resumed"), finished("Checked."))
    monkeypatch.setattr(client, "chat_tools", resumed_model.chat_tools)
    client.decisions.append(decision("answer"))
    done = tuple((f"mcp:{server_id}/note", hashlib.sha256(canonical({"text": text}).encode()).hexdigest())
                 for text in dict.fromkeys(original)) if not first_unsent else ()
    report = ComputerReport("done", "Ready.", "sign_in", "Sample", "en", done=done)
    await rig.service.resume_turn(turn_id, report=report)

    assert tuple(text for text, _ in applied) == sent, applied
    assert len({key for _, key in attempted}) == len(attempted)
    for index, (text, key) in enumerate(attempted):
        assert json.loads(key)[-1] == sum(prior == text for prior, _ in attempted[:index])
    for call, expected in zip(resumed_model.chat_calls[1:], results, strict=True):
        assert expected.lower() in call["messages"][-1]["content"].lower()


async def test_two_resumes_keep_the_original_write_receipt(owner, plugins, client, monkeypatch):
    applied = []

    async def backend(server, name, arguments, **kwargs):
        applied.append((arguments["text"], kwargs["idempotency_key"]))
        return CallOutcome(f"Saved note with reference {40 + len(applied)}.", False)

    def proposals(texts, prefix):
        return [chat("", use("Notes__note", {"text": text}), call_id=f"{prefix}_{text}") for text in texts]

    owner.rig.settings.set("action_mode", "direct")
    await plugins.connect(note="T0")
    monkeypatch.setattr(plugins.hub._connector, "call_tool", backend)
    initial = ScriptedModel(*proposals(("A", "B"), "initial"), finished("Saved."))
    monkeypatch.setattr(client, "chat_tools", initial.chat_tools)
    client.decisions.append(decision("answer"))
    asked = await typed(owner.rig)
    report = ComputerReport("done", "Ready.", "sign_in", "Sample", "en")
    turn_id = asked["turn_id"]
    for prefix, texts in (("first_resume", ("A",)), ("second_resume", ("A", "B"))):
        model = ScriptedModel(*proposals(texts, prefix), finished("Checked."))
        monkeypatch.setattr(client, "chat_tools", model.chat_tools)
        client.decisions.append(decision("answer"))
        assert (await owner.rig.service.resume_turn(turn_id, report=report)).ok
        [turn] = owner.rig.history.for_session(f"connect-{turn_id}")
        turn_id = turn.id
        assert "Saved note with reference 41." in model.chat_calls[1]["messages"][-1]["content"]

    assert [text for text, _ in applied] == ["A", "B"], applied
    assert "Saved note with reference 42." in model.chat_calls[2]["messages"][-1]["content"]
    events = tool_events.read(owner.conn, turn_id)
    assert len(events) == 2
    assert "Saved note with reference 41." in events[0]["redacted_result"]
    assert "Saved note with reference 42." in events[1]["redacted_result"]
