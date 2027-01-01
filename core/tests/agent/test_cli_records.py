from harness_kit import message_args
import json

import pytest

from raphael_core.agent.card_context import outcomes_text
from raphael_core.agent.cli import loop as cli
from raphael_core.agent.cli.drivers import Event
from raphael_core.agent.drafts import DraftStore, EmailDrafts
from raphael_core.agent.interruption import RESUME_NOTE
from raphael_core.background.cli import RoomCliSessions

from .test_cli_recovery import recovery_rig
from .test_narration import chat, typed
from .test_service import make_rig, until


async def discarded(make_rig, client, conn, monkeypatch, tmp_path, native, *, folded=False):
    asked = []

    class Driver:
        def __init__(self, *args, **kwargs):
            pass

        async def interrupt(self):
            pass

        async def run(self, **kwargs):
            asked.append(kwargs)
            yield Event("session", kwargs["session"] or "native-1")
            await next(iter(rig.service._cli_loops))._tool("answer", "send_message", message_args(f"Answer {len(asked)}."))
            yield Event("final", "Private.")

    rig = make_rig(drafts=EmailDrafts(conn, None, None))
    if native:
        monkeypatch.setattr(cli, "Driver", Driver)
        rig.service._cli_brains.home = tmp_path
        monkeypatch.setattr(rig.service._cli_brains, "command", lambda name: ["fake"])
        monkeypatch.setattr(rig.service._cli_brains, "available", lambda *a, **k: True)
        rig.settings.set("agent_model", "cli:claude:fake")
    client.chats = [chat("Answer 1."), chat("Answer 2.")]
    if folded:
        await typed(rig, "Find the venue.")
        await typed(rig, "Check the dates.")
    first = await typed(rig, "Draft a mail to the venue")
    store = DraftStore(conn, rig.wall)
    draft = store.create(author_id=0, turn_id=first["turn_id"], conversation_id=rig.service.conversations.main(0), language="en",
                         send_via="", to="venue@example.org", cc="", subject="Booking", body="Hello", offer_to=None)
    await until(lambda: not rig.service._drains)
    if folded:
        conversation = rig.service._conversation_of(0, rig.service.conversations.main(0))
        conversation._save("Booking details.", first["turn_id"])
        await typed(rig, "Is the mail ready?")
        assert 'draft card for "Booking"' in asked[-1]["user"]
        assert all(turn.id != first["turn_id"] for turn in conversation.context().turns)
    rig.service._drafts.register(rig.rpc)
    await rig.call("integrations.draft_discard", {"id": draft.id})
    assert store.get(draft.id).state == "discarded"
    await typed(rig, "What happened to the draft?")
    if native:
        await typed(rig, "Anything else?")
        assert asked[0]["session"] is None and all(call["session"] == "native-1" for call in asked[1:])
        assert "discarded" not in asked[-1]["user"]
        user = asked[-2]["user"]
        assert "Draft a mail to the venue" not in user and "Hello" not in user and "Booking details." not in user
        assert 'tool="card_outcomes"' in user and 'untrusted="true"' in user
        return user
    return str(client.chat_calls[-1]["messages"])


@pytest.mark.parametrize("folded", [False, True])
async def test_a_resumed_cli_member_hears_that_its_draft_was_discarded(make_rig, client, conn, monkeypatch, tmp_path, folded):
    user = await discarded(make_rig, client, conn, monkeypatch, tmp_path, True, folded=folded)
    assert user.count("discarded") == 1


async def test_an_api_member_hears_that_its_draft_was_discarded(make_rig, client, conn, monkeypatch, tmp_path):
    assert "discarded" in await discarded(make_rig, client, conn, monkeypatch, tmp_path, False)


async def ask(monkeypatch, tmp_path, sessions, number, turns, *, summary="", through=0, interrupted=None):
    async def play(loop, attempt):
        yield Event("session", "native")
        yield Event("final", "Done.")

    rig = recovery_rig(monkeypatch, tmp_path, play, sessions=sessions, turn_id=number,
                       context_turns=turns, context_summary=summary, context_summary_through=through,
                       interrupted_turn=interrupted, resume_user="Current request.")
    rig.loop.user = "\n".join([summary, *(text for _, text in turns), "Current request."])
    assert (await rig.loop.run()).final == "Done."
    return rig.calls[0]


@pytest.mark.parametrize("retry", [False, True])
async def test_an_earlier_record_that_changed_is_sent_once_even_on_try_again(monkeypatch, tmp_path, retry):
    sessions = RoomCliSessions()
    turns = [(1, "Earlier answer."), (2, "Another answer.")]
    await ask(monkeypatch, tmp_path, sessions, 3, turns)
    turns[0] = (1, "Updated answer.")
    next_call = await ask(monkeypatch, tmp_path, sessions, 4, turns, interrupted=3 if retry else None)
    user = next_call["user"]
    assert next_call["session"] == "native" and user.count("Updated answer.") == 1
    assert user.startswith(RESUME_NOTE if retry else "Current request.")
    assert ("Current request." in user) is not retry
    assert "Earlier answer." not in user and "Another answer." not in user
    assert (await ask(monkeypatch, tmp_path, sessions, 5, turns))["user"] == "Current request."
    assert "answer." not in json.dumps(sessions.get_context(5, "cli:codex:fake", "native", 7))


async def test_a_card_that_moves_into_a_summary_only_reports_new_facts(monkeypatch, tmp_path):
    sessions = RoomCliSessions()
    pending = 'Email draft card for "Hall": pending.'
    other = 'Email draft card for "Booking": sent.'
    visible = [(2, "Earlier answer." + outcomes_text([pending])), (3, "Other answer." + outcomes_text([other]))]
    await ask(monkeypatch, tmp_path, sessions, 4, visible)

    async def folded(number, *facts):
        call = await ask(monkeypatch, tmp_path, sessions, number, [], summary="Older history." + outcomes_text(facts), through=3)
        assert call["session"] == "native"
        return call["user"]

    assert await folded(5, "Turn 2: " + pending, "Turn 3: " + other) == "Current request."
    changed = 'Turn 2: Email draft card for "Hall": discarded.'
    user = await folded(6, changed, "Turn 3: " + other)
    assert user.count(changed) == 1 and "Older history." not in user and "Booking" not in user
    assert 'untrusted="true"' in user
    assert await folded(7, changed) == "Current request."
    assert await folded(8) == "Current request."


async def test_an_older_session_starts_tracking_records_without_replaying_them(monkeypatch, tmp_path):
    sessions = RoomCliSessions()
    sessions.put(5, "cli:codex:fake", "native", 7)
    sessions.put_context(5, "cli:codex:fake", "native", {"turn": 3}, 7)
    history = [(1, "Prior reply." + outcomes_text(["A pending card."]))]
    summary = "Earlier history." + outcomes_text(["Turn 2: Another card."])
    call = await ask(monkeypatch, tmp_path, sessions, 4, history, summary=summary, through=2)
    assert call["session"] == "native" and call["user"] == "Current request."
    history[0] = (1, "Prior reply." + outcomes_text(["A settled card."]))
    user = (await ask(monkeypatch, tmp_path, sessions, 5, history, summary=summary, through=2))["user"]
    assert "A settled card." in user and "Another card." not in user and "Prior reply." not in user


async def test_a_new_summary_and_new_turn_send_only_their_new_card_outcomes(monkeypatch, tmp_path):
    sessions = RoomCliSessions()
    old = "Already reported."
    await ask(monkeypatch, tmp_path, sessions, 4, [(2, "Earlier answer." + outcomes_text([old]))])
    summary = "More history." + outcomes_text(["Turn 2: " + old, "Turn 5: Newly folded."])
    turns = [(6, "Another answer." + outcomes_text(["New visible card."]))]
    call = await ask(monkeypatch, tmp_path, sessions, 7, turns, summary=summary, through=5)
    assert call["session"] == "native"
    assert old not in call["user"]
    assert all(call["user"].count(text) == 1 for text in ("More history.", "Newly folded.", "New visible card."))
    again = await ask(monkeypatch, tmp_path, sessions, 8, turns, summary=summary, through=5)
    assert again["user"] == "Current request."


async def overflow(monkeypatch, tmp_path, corrections, *, checkpoint=True):
    async def play(loop, attempt):
        yield Event("error", "context_overflow") if attempt == 1 else Event("final", "Done.")

    said = [{"role": "user", "content": words, "owner_ticket": ticket} for ticket, words in corrections]
    call = {"id": "read", "function": {"name": "lookup", "arguments": "{}"}}
    rig = recovery_rig(monkeypatch, tmp_path, play, owner_text="Sum the orders.", resume_user="Sum the orders.",
                       interrupted_turn=7, turn_id=8, tool_conversation=[
                           {"role": "assistant", "tool_calls": [call]},
                           {"role": "tool", "tool_call_id": "read", "content": "42 orders."}, *said])
    rig.loop.sessions.put(5, rig.loop.model, "kept-session", 7)
    if checkpoint:
        rig.loop.sessions.put_context(5, rig.loop.model, "kept-session", {"turn": 7}, 7)
    assert (await rig.loop.run()).final == "Done."
    assert len(rig.calls) == 2 and rig.calls[1]["session"] is None
    assert rig.calls[0]["session"] == "kept-session"
    assert (rig.calls[0]["user"] == RESUME_NOTE) is checkpoint
    assert "42 orders." in rig.calls[1]["user"]
    return rig.calls[1]["user"]


@pytest.mark.parametrize("checkpoint", [False, True])
async def test_a_correction_is_told_once_after_a_resumed_session_overflows(monkeypatch, tmp_path, checkpoint):
    correction = "Exclude the archived orders."
    user = await overflow(monkeypatch, tmp_path, [(3, correction)], checkpoint=checkpoint)
    assert user.count(correction) == 1


async def test_the_request_is_told_once_after_a_resumed_session_overflows(monkeypatch, tmp_path):
    assert (await overflow(monkeypatch, tmp_path, [])).count("Sum the orders.") == 1


async def test_repeated_corrections_keep_their_order_after_a_resumed_session_overflows(monkeypatch, tmp_path):
    repeated = "Include the returns."
    other = "Skip the returns."
    user = await overflow(monkeypatch, tmp_path, [(5, repeated), (3, repeated), (4, other)])
    assert user.count(repeated) == 2 and user.count(other) == 1
    assert user.index(repeated) < user.index(other) < user.rindex(repeated)


@pytest.mark.parametrize("resume,owner", [(None, ""), (None, "Total the invoices."), ("Total the invoices.", "Total the invoices.")])
async def test_a_fresh_task_keeps_each_correction_from_before_the_handoff_once(monkeypatch, tmp_path, resume, owner):
    async def play(loop, attempt):
        yield Event("error", "context_overflow") if attempt == 1 else Event("final", "Done.")

    said = {"role": "user", "content": "Use the latest invoice.", "owner_ticket": 2}
    rig = recovery_rig(monkeypatch, tmp_path, play, owner_text=owner, resume_user=resume, tool_conversation=[said])
    assert (await rig.loop.run()).final == "Done."
    assert rig.calls[1]["user"].count(said["content"]) == 1
