import re
import sqlite3
import time
from contextlib import closing

import pytest

from raphael_core.agent.answers import build_user_message
from raphael_core.agent.conversations import Conversations
from raphael_core.agent.history import AgentHistory, Turn
from raphael_core.agent.inbox import AgentInbox
from raphael_core.agent.ledger import Ledger
from raphael_core.agent.steps import Step
from raphael_core.brain import db as brain_db
from raphael_core.brain.db import connect
from raphael_core.brain.openrouter import OpenRouterError
from raphael_core.brain.secrets import MemoryKeyStore
from raphael_core.brain.spend import SpendTracker
from raphael_core.memory import conversation as conversation_module
from raphael_core.memory.conversation import (
    KEEP_OWNER_TURNS,
    KEEP_TURNS,
    SUMMARY_MAX_TOKENS,
    Conversation,
    cap_summary,
    plan_fold,
    turn_text,
    turn_time,
)
from raphael_core.memory.service import MemoryService
from raphael_core.memory.terms import estimate_tokens

from .conftest import FakeModel, add_turn


def turn(n, question=None, *, status="done", route="chat", text="好。", detail=None):
    return Turn(
        id=n, created_at_ms=n, session_id="s", question=question or f"q{n}", route=route,
        prefix="答", text=text, detail=detail, status=status,
    )  # fmt: skip


def ids(turns):
    return [t.id for t in turns]


def test_short_turns_are_not_folded_only_because_thirty_turns_passed():
    assert plan_fold([turn(n) for n in range(1, 31)], set()) is None
    assert plan_fold([turn(n) for n in range(1, 32)], set()) is None


def test_folding_keeps_twenty_recent_messages_even_above_the_tail_token_budget():
    long = "字" * 1500
    turns = [turn(n, long) for n in range(1, 16)]
    folded, through = plan_fold(turns, set(), context_window=20000)
    assert through == 5 and ids(folded) == [1, 2, 3, 4, 5]


def test_the_owner_s_last_four_turns_are_always_kept():
    huge = "字" * 13_000
    turns = [turn(n, huge) for n in range(1, 16)]
    folded, through = plan_fold(turns, set())
    assert through == 5 and len(turns) - through >= KEEP_OWNER_TURNS


def test_the_fold_stops_before_a_protected_turn():
    turns = [turn(n) for n in range(1, 40)]
    folded, through = plan_fold(turns, {5}, context_window=100)
    assert through == 4 and ids(folded) == [1, 2, 3, 4]
    assert plan_fold(turns, {1}, context_window=100) is None


def test_turns_that_say_nothing_are_covered_but_not_given_to_the_model():
    turns = [turn(n, status="confirm" if n % 2 else "done") for n in range(1, 70)]
    folded, through = plan_fold(turns, set(), context_window=100)
    assert all(t.status == "done" for t in folded) and through > ids(folded)[-1] - 2


def test_a_request_that_did_not_finish_is_folded_with_the_turns_around_it():
    turns = [turn(n, status="error" if n == 3 else "done") for n in range(1, 40)]
    folded, _ = plan_fold(turns, set(), context_window=100)
    assert 3 in ids(folded)


def test_a_failed_request_counts_toward_the_time_to_fold():
    failures = [turn(n, status="error") for n in range(1, 32)]
    assert plan_fold(failures, set(), context_window=100) is not None


@pytest.fixture
def conversation(conn, clock):
    made = Conversation(conn, FakeModel(), now_ms=clock.ms, clock=clock.mono)
    made.context_window = 200
    return made


def test_a_question_waiting_for_a_yes_is_protected(conversation, history):
    waiting = add_turn(history, "要刪除嗎", status="confirm")
    done = add_turn(history, "好")
    assert conversation.protected(history.after(0)) == {waiting}
    assert done not in conversation.protected(history.after(0))


@pytest.mark.parametrize("text", ["actually it is Tuesday, not Monday", "其實是星期二", "不對，我住高雄不是台北"])
@pytest.mark.parametrize("failure", [None, TimeoutError(), RuntimeError()])
@pytest.mark.parametrize("opening_read", [True, False])
async def test_a_fold_summarizes_even_if_review_fails_and_reviews_unread_turns_once(conn, tmp_path, history, text, failure, opening_read):
    keys = MemoryKeyStore()
    keys.set("synthetic")
    model = FakeModel()
    memory = MemoryService(conn, tmp_path / "memory", model, keys)
    conversation = memory.conversation
    opening = seed(history, 2)
    previous = add_turn(history, "Monday")
    if opening_read:
        model.replies.append({"actions": []})
        await memory.reflect()
        assert memory.reflected_through() == previous
    correction = add_turn(history, text)
    ordinary = add_turn(history, "Also book the room")
    tail = seed(history, KEEP_TURNS)

    def answer(**call):
        if call["schema_name"] == "raphael_summary":
            return {"summary": "Meeting moved"}
        return failure or {"actions": []}

    model.replies.extend([answer, answer])
    try:
        assert await conversation.fold_all("synthetic", memory.ledger)
        assert conversation.summary().through_turn_id == ordinary
        assert conversation.summary().text == "Meeting moved"
        [summary] = [call for call in model.calls if call["schema_name"] == "raphael_summary"]
        assert text in summary["user"] and "Also book the room" in summary["user"]
        reviews = [call["user"] for call in model.calls if call["schema_name"] == "raphael_memory"]
        assert len(reviews) == 1 + opening_read
        assert text in reviews[-1] and "Also book the room" in reviews[-1]
        assert [int(n) for shown in reviews for n in re.findall(r"\[turn (\d+),", shown)] == [*opening, previous, correction, ordinary]
        if failure:
            assert memory.reflected_through() == (previous if opening_read else 0)
        else:
            assert memory.reflected_through() == ordinary
            model.replies.append({"actions": []})
            await memory.reflect()
            assert len(model.calls) == len(reviews) + 2
            assert [int(n) for n in re.findall(r"\[turn (\d+),", model.calls[-1]["user"])] == tail
    finally:
        await memory.aclose()


def test_a_turn_whose_background_task_has_not_reported_is_protected(conversation, history, conn):
    handed = add_turn(history, "幫我整理信箱", route="delegate")
    reported = add_turn(history, "幫我查行程", route="delegate")
    for turn_id, state in ((handed, "running"), (reported, "done")):
        conn.execute(
            "INSERT INTO worker_tasks (created_at_ms, state, session_id, turn_id, language, text)"
            " VALUES (1, ?, 's', ?, 'zh-TW', 'x')",
            (state, turn_id),
        )
    assert conversation.protected(history.after(0)) == {handed}


def test_the_context_is_the_summary_and_the_answered_turns_after_it(conversation, history):
    for n in range(5):
        add_turn(history, f"q{n}")
    add_turn(history, "waiting", status="confirm")
    conversation._save("Ongoing:\n- 規劃週末", 2)
    context = conversation.context()
    assert context.summary == "Ongoing:\n- 規劃週末"
    assert [t.question for t in context.turns] == ["q0", "q1", "q2", "q3", "q4"]


def test_a_member_context_keeps_its_received_exchange_and_excludes_other_members(conn, clock, history):
    conversations = Conversations(conn, clock.ms)
    own_conversation = conversations.main(1)
    other_member_conversation = conversations.main(2)
    received = history.add(session_id="ask_member", question="What is the weather?", route="exchange",
        prefix="", text="It will rain.", status="done", source="member", member_id=1, peer_id=0,
        conversation_id=own_conversation, scope="exchange")
    history.add(session_id="other", question="Private question", route="exchange", prefix="", text="Private answer",
        status="done", source="member", member_id=2, peer_id=0, conversation_id=other_member_conversation, scope="exchange")
    history.add(session_id="later", question="What should I bring?", route="chat", prefix="", text="An umbrella.",
        status="done", member_id=1, conversation_id=own_conversation)
    member = Conversation(conn, FakeModel(), now_ms=clock.ms, clock=clock.mono,
        member_id=1, conversation_id=own_conversation)

    context = member.context()
    rendered = "\n".join(turn_text(item, detail=False) for item in context.turns)

    assert received in ids(context.turns)
    assert "What is the weather?" in rendered and "It will rain." in rendered
    assert "Private question" not in rendered


def test_an_askers_context_includes_the_other_members_answer(conn, clock, history):
    source = history.add(session_id="owner-chat", question="Ask the weather member", route="chat", prefix="", text="Rain expected.", status="done")
    history.add(session_id="ask_member", question="What is the weather?", route="exchange", prefix="", text="It will rain.",
        status="done", source="member", member_id=1, peer_id=0, source_turn_id=source, scope="exchange")
    context = Conversation(conn, FakeModel(), now_ms=clock.ms, clock=clock.mono).context()

    rendered = "\n".join(turn_text(item, detail=False) for item in context.turns)
    assert "Other member's answer" in rendered and "It will rain." in rendered


def test_context_keeps_all_turns_below_the_model_budget(conversation, history):
    for n in range(10):
        add_turn(history, f"q{n}")
    assert [t.question for t in conversation.context().turns] == [f"q{n}" for n in range(10)]
    assert len(conversation.context().turns) == 10


def test_the_context_keeps_start_and_recent_turns_when_the_fold_lags(conversation, history):
    for n in range(50):
        add_turn(history, f"q{n}")
    assert conversation.fold_due() is not None
    turns = conversation.context().turns
    assert len(turns) < 50 and turns[-1].question == "q49"
    assert [turn.question for turn in turns[:2]] == ["q0", "q1"]


def test_a_discussion_shows_the_start_of_its_longer_text():
    long = "長" * 500
    shown = turn_text(turn(1, route="discuss", detail=long), detail=True)
    assert "owner: q1\nRaphael: 好。\nRaphael (detail): " in shown
    assert shown.endswith("…") and shown.count("長") == 400
    assert turn_text(turn(1, detail="好。"), detail=True) == "owner: q1\nRaphael: 好。"


def test_a_delegated_member_request_is_not_labelled_as_the_owner():
    delegated = turn(1, question="記下明天的會", route="delegate")
    delegated.member_id, delegated.peer_id, delegated.source = 1, 0, "member"
    shown = turn_text(delegated, detail=False)
    assert "owner:" not in shown
    assert "Raphael: 記下明天的會" in shown
    assert "assistant (member 1): 好。" in shown


MOMENT = {"date": "2026-10-22", "time": "21:40", "weekday": "Thursday", "utc_offset": "UTC+08:00"}


def prompt_of(conversation, question="please retry"):
    context = conversation.context()
    return build_user_message(question, MOMENT, context.turns, [], summary=context.summary)


def tool_step(tool, server="Notion", outcome="ok", reason=None):
    return Step(kind="tool", tool=tool, server=server, outcome=outcome, ms=5, reason=reason)


def add_unfinished(history, question, text="The model took too long.", *, status="error", route="answer", steps=(), **fields):
    return history.add(
        session_id="s", question=question, route=route, prefix="否", text=text, status=status,
        steps=list(steps), **fields,
    )  # fmt: skip


def test_a_request_that_failed_is_in_the_conversation_where_it_was_said(conversation, history):
    add_turn(history, "Which desk lamp is brighter?", "The tall one.")
    add_unfinished(history, "Sort every page of the wiki by owner", "The model took too long to answer.")
    add_turn(history, "Never mind, that is settled.")
    shown = prompt_of(conversation)
    lamp, failed, settled = (shown.index(words) for words in ("desk lamp", "Sort every page", "that is settled"))
    assert lamp < failed < settled
    note = shown[failed:settled]
    assert "did not finish" in note and "The model took too long to answer." in note
    assert "Raphael: The model took too long" not in shown


def test_a_failed_request_says_what_it_changed_by_name_and_counts_what_it_only_read(conversation, history):
    conversation.changes = lambda step: step.tool != "fetch"
    steps = [
        *[tool_step("update-page")] * 2, tool_step("create-pages"), *[tool_step("fetch")] * 5,
        tool_step("update-page", outcome="error", reason="tool_error"),
        tool_step("archive-page", outcome="timeout"),
    ]
    add_unfinished(history, "Tidy the project wiki", steps=steps)
    shown = prompt_of(conversation)
    assert "update-page (Notion) x2" in shown and "create-pages (Notion)" in shown
    assert "create-pages (Notion) x" not in shown and "update-page (Notion) x3" not in shown
    assert "5 calls only read" in shown
    assert "archive-page" not in shown and "may have taken effect" in shown


def test_a_failed_request_that_did_nothing_says_so(conversation, history):
    add_unfinished(history, "Tidy the project wiki")
    assert "No tool calls were recorded." in prompt_of(conversation)


def test_the_note_of_a_failed_request_stays_short_however_much_it_did(conversation, history):
    conversation.changes = lambda step: step.tool != "fetch"
    steps = [tool_step(f"update-record-{n:03d}-with-a-rather-long-name") for n in range(120)] + [tool_step("fetch")] * 500
    add_unfinished(history, "Update everything", "x" * 3000, steps=steps)
    shown = prompt_of(conversation)
    note = shown.split("Update everything", 1)[1].split("Current date and time", 1)[0]
    assert len(note) < 900
    assert "more" in note and "500 calls only read" in note


@pytest.mark.parametrize(("status", "why"), [("denied", "the owner"), ("expired", "nobody answered")])
def test_a_request_the_owner_stopped_or_nobody_answered_is_part_of_the_conversation(conversation, history, status, why):
    add_unfinished(history, "Archive last year's invoices", "Okay, I will not.", status=status)
    shown = prompt_of(conversation)
    assert "Archive last year's invoices" in shown
    assert "did not finish" in shown and why in shown
    assert "Okay, I will not." not in shown


def test_a_failed_request_keeps_the_words_a_message_read_during_it_answered(conversation, history, conn, clock):
    inbox = AgentInbox(conn, history, clock.ms)
    work = add_unfinished(history, "Review the project", "The connection broke.")
    history.add_message(work, "progress", "I will replace the module.")
    [read] = queue(history, "Keep that module unchanged")
    assert inbox.transfer(read) and inbox.settle_steer(read, work)
    history.add_message(work, "progress", "Keeping it.")
    history.add_message(work, "reply", "The connection broke.")
    shown = prompt_of(conversation)
    said = ["owner: Review the project", "Raphael: I will replace the module.", "owner: Keep that module unchanged",
            "Raphael: Keeping it.", 'Raphael: [This request did not finish: it failed ("The connection broke.")']
    assert [shown.count(line) for line in said] == [1] * len(said)
    assert [shown.index(line) for line in said] == sorted(shown.index(line) for line in said)
    assert "Raphael: The connection broke." not in shown


def test_a_request_still_running_or_waiting_for_a_yes_is_not_shown_yet(conversation, history):
    add_turn(history, "Water the plants", "Done.")
    add_unfinished(history, "Book the dentist", status="running")
    add_unfinished(history, "Delete the draft", status="confirm")
    shown = prompt_of(conversation)
    assert "Water the plants" in shown
    assert "Book the dentist" not in shown and "Delete the draft" not in shown


def test_a_routine_that_failed_is_not_something_the_owner_asked(conversation, history):
    add_turn(history, "Water the plants", "Done.")
    add_unfinished(history, "Hourly inbox sweep", route="routine", source="routine")
    assert "inbox sweep" not in prompt_of(conversation)


def seed(history, count, **kwargs):
    return [add_turn(history, f"第 {n} 句", **kwargs) for n in range(count)]


async def test_a_fold_updates_the_summary_in_place_and_writes_the_spend(conversation, history, conn, clock):
    turn_ids = seed(history, 31)
    conversation._save("Ongoing:\n- 舊的摘要", 0)
    conversation._client.replies.append({"summary": "Ongoing:\n- 新的摘要"})
    ledger = Ledger(SpendTracker(conn, clock.ms), "memory")
    assert await conversation.fold("openai/gpt-6-luna", ledger) is True
    summary = conversation.summary()
    assert summary.text == "Ongoing:\n- 新的摘要"
    assert summary.through_turn_id == turn_ids[31 - KEEP_TURNS - 1]
    call = conversation._client.calls[0]
    assert "舊的摘要" in call["user"]
    assert "第 0 句" in call["user"] and "第 30 句" not in call["user"]
    assert call["schema_name"] == "raphael_summary"
    assert [tuple(r) for r in conn.execute("SELECT purpose, cost_usd FROM spend")] == [("memory", 0.0004)]
    assert len(history.after(0)) == 31 and history.search("第")


@pytest.mark.parametrize("named", [False, True])
async def test_a_crash_before_the_fragment_watermark_keeps_the_committed_source_range(tmp_path, clock, named):
    path = tmp_path / "history.sqlite"
    model = FakeModel({"summary": "Head checkpoint"})

    def opened(db):
        conversation = Conversation(db, model, now_ms=clock.ms, clock=clock.mono, conversation_id=scope)
        conversation.context_window = 8_000
        conversation.summary_window = lambda _: 8_000
        return conversation, Ledger(SpendTracker(db, clock.ms), "memory")

    with closing(connect(path)) as db:
        conversation_id = Conversations(db, clock.ms).main()
        scope = conversation_id if named else None
        history = AgentHistory(db, clock.ms)
        for n in range(2):
            add_turn(history, f"Opening {n}")
        original = "SOURCE_HEAD " + "amber " * 10_000 + " SOURCE_END"
        giant = add_turn(history, original)
        for n in range(20):
            add_turn(history, f"Recent {n}: " + "later " * 120)
        log_ids = ids(history.after(0))
        conversation, ledger = opened(db)
        table = "conversation_context_summaries" if named else "conversation_summaries"
        db.execute(f"""
            CREATE TEMP TRIGGER stop_before_watermark BEFORE INSERT ON memory_state
            WHEN NEW.key LIKE 'summary_fragment:%'
              AND EXISTS (SELECT 1 FROM {table} WHERE text = 'Head checkpoint')
            BEGIN SELECT RAISE(ABORT, 'simulated crash before watermark'); END
        """)
        with pytest.raises(sqlite3.IntegrityError, match="simulated crash before watermark"):
            await conversation.fold("synthetic", ledger)

    def summarize(**_):
        return {"summary": "Head checkpoint"}

    with closing(connect(path)) as db:
        conversation, ledger = opened(db)
        assert conversation.summary().text == "", "an uncommitted fragment survived reopening"
        assert conversation.summary().through_turn_id == 0
        model.replies.append(summarize)
        assert await conversation.fold("synthetic", ledger)
        summary = conversation.summary()
        assert summary.source_from_turn_id == giant
        assert summary.through_turn_id < giant
        assert summary.fragment_turn_id == giant and summary.fragment_offset > 0

    with closing(connect(path)) as db:
        conversation, ledger = opened(db)
        assert conversation.summary() == summary
        for _ in range(10):
            if conversation.summary().through_turn_id >= giant:
                break
            model.replies.append(summarize)
            assert await conversation.fold("synthetic", ledger)
        assert conversation.summary().source_from_turn_id == giant
        assert conversation.summary().through_turn_id >= giant
        assert conversation.summary().fragment_offset == 0
        turns = AgentHistory(db, clock.ms).after(0)
        assert ids(turns) == log_ids
        assert next(turn.question for turn in turns if turn.id == giant) == original

    inputs = [call["user"].split("<turns>\n", 1)[1].split("\n</turns>", 1)[0] for call in model.calls]
    assert "SOURCE_HEAD" in inputs[0] and "SOURCE_HEAD" in inputs[1]
    assert all("SOURCE_HEAD" not in part for part in inputs[2:])
    assert sum("SOURCE_END" in part for part in inputs) == 1


@pytest.mark.parametrize("upgrade", [False, True])
def test_deleting_a_conversation_clears_its_summary_progress(tmp_path, clock, monkeypatch, upgrade):
    path = tmp_path / "history.sqlite"
    if upgrade:
        with monkeypatch.context() as legacy:
            legacy.setattr(brain_db, "LATEST_VERSION", 110)
            with closing(connect(path)):
                pass
    model = FakeModel({"summary": "Checkpoint"})

    with closing(connect(path)) as conn:
        conversation_id = Conversations(conn, clock.ms).main()
        default = Conversation(conn, model, now_ms=clock.ms, clock=clock.mono)
        named = Conversation(conn, model, now_ms=clock.ms, clock=clock.mono, conversation_id=conversation_id)
        default._save("Default checkpoint", 2, source_from=1, progress=(3, 120))
        named._save("Named checkpoint", 2, source_from=1, progress=(3, 120))
        prefix = f"summary_fragment:0:{conversation_id}"
        keys = {prefix, f"{prefix}:turn", f"{prefix}:from:0", f"{prefix}:from:{conversation_id}"}
        unrelated = f"summary_fragment:0:{conversation_id}0:from:{conversation_id}0"
        with conn:
            conn.execute("INSERT INTO memory_state (key, value) VALUES (?, 1)", (unrelated,))
        assert keys <= {row[0] for row in conn.execute("SELECT key FROM memory_state")}

        with conn:
            conn.execute("DELETE FROM conversations WHERE id = ?", (conversation_id,))

        remaining = {row[0] for row in conn.execute("SELECT key FROM memory_state")}
        assert keys.isdisjoint(remaining), keys & remaining
        assert unrelated in remaining
        assert named.summary().text == ""


def test_summary_progress_cleanup_migration_can_run_twice(tmp_path, monkeypatch):
    with monkeypatch.context() as legacy:
        legacy.setattr(brain_db, "LATEST_VERSION", 110)
        with closing(connect(tmp_path / "history.sqlite")) as conn:
            brain_db.migrate_summary_progress(conn)
            brain_db.migrate_summary_progress(conn)
            trigger = conn.execute(
                "SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name=?",
                ("clear_conversation_summary_progress",),
            ).fetchone()

    assert trigger[0] == 1


async def test_a_fold_shows_each_turn_with_its_own_time(conversation, history, conn, clock):
    said = add_turn(history, "明天有面試")
    said_at = history.get(said).created_at_ms
    clock.advance(days=2)
    seed(history, 30)
    conversation._client.replies.append({"summary": "Ongoing:\n- 面試"})
    assert await conversation.fold("m", Ledger(SpendTracker(conn, clock.ms))) is True
    call = conversation._client.calls[0]
    assert time.strftime("Today: %Y-%m-%d (%A)", time.localtime(clock.ms() / 1000)) in call["user"]
    stamp = turn_time(said_at)
    assert stamp == time.strftime("%Y-%m-%d %a %H:%M", time.localtime(said_at / 1000))
    assert f"[{stamp}]\nowner: 明天有面試" in call["user"]
    assert "own date" in call["system"]


async def test_a_fold_is_given_the_failed_request_and_told_how_to_read_it(conversation, history, conn, clock):
    conversation.changes = lambda step: step.tool.startswith("update")
    seed(history, 2)
    add_unfinished(history, "Rename every folder by year", steps=[tool_step("update-folder")] * 3)
    seed(history, 30)
    conversation._client.replies.append({"summary": "Ongoing:\n- rename the folders"})
    assert await conversation.fold("m", Ledger(SpendTracker(conn, clock.ms))) is True
    call = conversation._client.calls[0]
    middle = call["user"].split("Verbatim conversation start", 1)[0]
    assert "Rename every folder by year" in middle and "update-folder (Notion) x3" in middle
    assert "did not finish" in call["system"].lower()


async def test_a_fold_that_fails_keeps_the_summary_and_waits_before_the_next_try(conversation, history, conn, clock):
    seed(history, 31)
    conversation._save("keep me", 0)
    conversation._client.replies.append(OpenRouterError(503, "server", "down"))
    ledger = Ledger(SpendTracker(conn, clock.ms), "memory")
    assert await conversation.fold("m", ledger) is False
    assert conversation.summary().text == "keep me" and conversation.summary().through_turn_id == 0
    conversation.schedule_fold("m", lambda: ledger)
    assert conversation._folding is None
    clock.advance(seconds=61)
    conversation._client.replies.append({"summary": "new"})
    conversation.schedule_fold("m", lambda: ledger)
    await conversation.wait_for_fold()
    assert conversation.summary().text == "new"


async def test_an_empty_summary_from_the_model_is_a_failure(conversation, history, conn, clock):
    seed(history, 31)
    conversation._client.replies.append({"summary": "  "})
    assert await conversation.fold("m", Ledger(SpendTracker(conn, clock.ms))) is False
    assert conversation.summary().text == ""


async def test_no_fold_is_made_when_it_is_not_time(conversation, history, conn, clock):
    seed(history, 5)
    assert await conversation.fold("m", Ledger(SpendTracker(conn, clock.ms))) is False
    assert conversation._client.calls == []


async def test_a_fold_asked_for_now_ignores_the_threshold_and_keeps_the_start_and_the_latest_turns(conversation, history, conn, clock):
    turn_ids = seed(history, 16)
    conversation.context_window = 200_000
    ledger = Ledger(SpendTracker(conn, clock.ms), "memory")
    assert await conversation.fold("m", ledger) is False
    conversation._client.replies.append({"summary": "Ongoing:\n- 強制摘要"})
    assert await conversation.fold_all("m", lambda: ledger) is True
    summary = conversation.summary()
    assert summary.text == "Ongoing:\n- 強制摘要" and summary.through_turn_id == turn_ids[16 - KEEP_TURNS - 1]
    [call] = conversation._client.calls
    middle = call["user"].split("Verbatim conversation start", 1)[0]
    assert "第 2 句" in middle and "第 5 句" in middle and "第 6 句" not in middle


async def test_a_fold_asked_for_now_with_only_protected_turns_folds_nothing(conversation, history, conn, clock):
    seed(history, KEEP_TURNS + 2)
    assert await conversation.fold_all("m", lambda: Ledger(SpendTracker(conn, clock.ms))) is False
    assert conversation._client.calls == []


def test_the_summary_is_held_to_fifteen_hundred_tokens():
    text = "\n".join("這一行有二十個字這一行有二十個字這一行有二十" for _ in range(200))
    capped = cap_summary(text)
    assert estimate_tokens(capped) <= SUMMARY_MAX_TOKENS and capped.endswith("二十")
    assert cap_summary("short") == "short"
    assert estimate_tokens(cap_summary("字" * 5000)) <= SUMMARY_MAX_TOKENS


def test_the_summary_can_be_cleared(conversation):
    assert conversation.clear_summary() is False
    conversation._save("x", 3)
    assert conversation.clear_summary() is True
    assert conversation.summary().text == "" and conversation.summary().through_turn_id == 0


def test_the_thresholds_are_the_approved_ones():
    assert conversation_module.THRESHOLD_CAP == 24_000
    assert SUMMARY_MAX_TOKENS == 10_000


async def test_a_long_backlog_covers_only_its_oldest_read_batch(conversation, history, conn, clock):
    for n in range(300):
        add_turn(history, f"turn{n} " + "x" * 400)
    conversation._client.replies.append({"summary": "Context:\n..."})
    assert await conversation.fold("m", Ledger(SpendTracker(conn, clock.ms))) is True
    user = conversation._client.calls[0]["user"]
    middle = user.split("Verbatim conversation start", 1)[0]
    assert "turn2 " in middle and "turn283 " not in middle
    assert "turn0 " in user
    assert estimate_tokens(user) < 20_000
    assert 2 < conversation.summary().through_turn_id < 300 - KEEP_TURNS


def queue(history, *questions):
    return [history.add(session_id=question, question=question, route="chat", prefix="", text="", status="queued", admission="{}")
            for question in questions]


def work_off(conn, history, clock, *turn_ids):
    inbox = AgentInbox(conn, history, clock.ms)
    for turn_id in turn_ids:
        assert inbox.promote(turn_id) and inbox.claim((0, 1))["turn_id"] == turn_id
        assert history.resolve(turn_id, prefix="", text="好。", status="done")
        inbox.settle(turn_id, "completed")


def folded_text(call):
    return call["user"].split("Verbatim conversation start", 1)[0]


async def test_a_fold_reads_turns_in_the_order_their_messages_were_read(conversation, history, conn, clock):
    opening = queue(history, "use the blue cover", "use the red cover")
    work_off(conn, history, clock, *reversed(opening))
    changed = queue(history, "send it on Friday", "send it on Monday")
    work_off(conn, history, clock, *reversed(changed))
    seed(history, KEEP_TURNS)
    conversation._client.replies.append({"summary": "Ongoing:\n- sending"})
    assert await conversation.fold("m", Ledger(SpendTracker(conn, clock.ms)), force=True) is True
    [call] = conversation._client.calls
    middle, start = call["user"].split("Verbatim conversation start", 1)
    assert middle.index("send it on Monday") < middle.index("send it on Friday")
    assert start.index("use the red cover") < start.index("use the blue cover")
    assert conversation.summary().through_turn_id == max(changed)


async def test_a_fold_never_parts_turns_that_were_read_in_another_order_than_they_were_sent(conversation, history, conn, clock):
    earlier = seed(history, 5)
    changed = queue(history, "send it on Friday", "send it on Monday")
    work_off(conn, history, clock, *reversed(changed))
    seed(history, KEEP_TURNS - 1)
    conversation._client.replies.append({"summary": "Ongoing:\n- sending"})
    assert await conversation.fold("m", Ledger(SpendTracker(conn, clock.ms)), force=True) is True
    assert conversation.summary().through_turn_id == earlier[-1]
    assert "send it on" not in conversation._client.calls[0]["user"]
    kept = [turn.question for turn in conversation.context().turns]
    assert kept.index("send it on Monday") == kept.index("send it on Friday") - 1


async def test_a_batch_never_parts_turns_that_were_read_in_another_order_than_they_were_sent(conversation, history, conn, clock, monkeypatch):
    earlier = seed(history, 5)
    changed = queue(history, "send it on Friday " + "x" * 400, "send it on Monday " + "x" * 400)
    work_off(conn, history, clock, *reversed(changed))
    seed(history, KEEP_TURNS)
    monkeypatch.setattr(conversation_module, "FOLD_INPUT_TOKENS", 245)
    conversation._client.replies.extend([{"summary": "Context:\nfirst"}, {"summary": "Context:\nsecond"}])
    ledger = Ledger(SpendTracker(conn, clock.ms))
    assert await conversation.fold("m", ledger, force=True) is True
    assert conversation.summary().through_turn_id == earlier[-1]
    assert await conversation.fold("m", ledger, force=True) is True
    first, second = map(folded_text, conversation._client.calls)
    assert "send it on" not in first and second.index("send it on Monday") < second.index("send it on Friday")
    assert conversation.summary().through_turn_id == max(changed)


async def test_a_fold_waits_when_only_one_of_the_turns_read_in_another_order_would_be_covered(conversation, history, conn, clock):
    opening = seed(history, 2)
    changed = queue(history, "send it on Friday", "send it on Monday")
    work_off(conn, history, clock, *reversed(changed))
    seed(history, KEEP_TURNS - 1)
    ledger = Ledger(SpendTracker(conn, clock.ms))
    assert await conversation.fold_all("m", lambda: ledger) is False
    assert conversation._client.calls == [] and conversation.summary().through_turn_id == 0
    assert ids(conversation.context().turns)[:4] == [*opening, *reversed(changed)]
    seed(history, 1)
    conversation._client.replies.append({"summary": "Ongoing:\n- sending"})
    assert await conversation.fold("m", ledger, force=True) is True
    covered = folded_text(conversation._client.calls[0])
    assert covered.index("send it on Monday") < covered.index("send it on Friday")
    assert conversation.summary().through_turn_id == max(changed)


async def test_turns_read_in_another_order_that_outgrow_one_batch_are_covered_in_the_order_they_were_read(conversation, history, conn, clock, monkeypatch):
    earlier = seed(history, 5)
    changed = queue(history, *(f"send it on {day} " + " ".join(f"{day}{n}" for n in range(60)) for day in ("Friday", "Monday", "Tuesday")))
    friday, monday, tuesday = changed
    work_off(conn, history, clock, monday, tuesday, friday)
    seed(history, KEEP_TURNS)
    monkeypatch.setattr(conversation_module, "FOLD_INPUT_TOKENS", 200)
    conversation.context_window = None
    conversation._client.replies.extend([{"summary": "Context:\nso far"}] * 12)
    ledger, positions = Ledger(SpendTracker(conn, clock.ms)), []
    while await conversation.fold("m", ledger, force=True):
        summary = conversation.summary()
        positions.append((summary.through_turn_id, summary.fragment_turn_id))
        if summary.through_turn_id < max(changed):
            assert [turn for turn in ids(conversation.context().turns) if turn in changed] == [monday, tuesday, friday]
    given = "".join(map(folded_text, conversation._client.calls))
    said = [given.index(f"send it on {day}") for day in ("Monday", "Tuesday", "Friday")]
    assert said == sorted(said)
    assert all(given.count(f"{day}{n} ") == 1 for day in ("Monday", "Tuesday", "Friday") for n in range(59))
    assert positions[0] == (earlier[-1], 0) and positions[-1] == (max(changed), 0)
    assert {through for through, _ in positions} == {earlier[-1], max(changed)}


async def test_a_message_still_waiting_is_not_covered_by_a_summary_made_before_it_was_read(conversation, history, conn, clock):
    seed(history, 4)
    [waiting] = queue(history, "then book the hall")
    seed(history, KEEP_TURNS + 1)
    conversation._client.replies.append({"summary": "Context:\nearlier"})
    assert await conversation.fold("m", Ledger(SpendTracker(conn, clock.ms)), force=True) is True
    work_off(conn, history, clock, waiting)
    assert conversation.summary().through_turn_id < waiting
    assert conversation.context().turns[-1].question == "then book the hall"


async def test_a_fold_that_was_waiting_when_the_conversation_was_cleared_writes_nothing(conversation, history, conn, clock):
    seed(history, 31)

    def clear_while_waiting(**_):
        history.clear()
        conversation.clear_summary()
        seed(history, 3)
        return {"summary": "Context:\n- what was cleared"}

    conversation._client.replies.append(clear_while_waiting)
    assert await conversation.fold("m", Ledger(SpendTracker(conn, clock.ms))) is False
    assert conversation.summary() == conversation_module.Summary("", 0, 0)
    assert [t.question for t in conversation.context().turns] == ["第 0 句", "第 1 句", "第 2 句"]
    assert conn.execute("SELECT COUNT(*) FROM spend").fetchone()[0] == 1


async def test_clearing_the_summary_while_a_fold_waits_keeps_it_cleared(conversation, history, conn, clock):
    seed(history, 31)

    def clear_while_waiting(**_):
        conversation.clear_summary()
        return {"summary": "Context:\n- forgotten"}

    conversation._client.replies.append(clear_while_waiting)
    assert await conversation.fold("m", Ledger(SpendTracker(conn, clock.ms))) is False
    assert conversation.summary().text == ""


@pytest.mark.parametrize("clear", [True, False])
async def test_failed_fold_cannot_overwrite_a_newer_summary(conversation, history, conn, clock, clear):
    seed(history, 40)
    conversation._save("Private summary", 1)
    conversation._failures = conversation_module.FOLD_FALLBACK_AFTER - 1

    def clear_and_fail(**_):
        if clear:
            conversation.clear_summary()
        else:
            conversation._save("New summary", 2)
        raise TimeoutError()

    conversation._client.replies.append(clear_and_fail)
    assert not await conversation.fold("m", Ledger(SpendTracker(conn, clock.ms)))
    assert conversation.summary().text == ("" if clear else "New summary")
    assert conversation.summary().through_turn_id == (0 if clear else 2)


@pytest.mark.parametrize("progress", [True, False])
async def test_folding_keeps_a_quoted_passage_with_the_message_that_joined_work(conversation, history, conn, clock, progress):
    from raphael_core.agent.attribution import owner_lines

    seed(history, 2)
    work = add_turn(history, "Choose a route")
    if progress:
        history.add_message(work, "progress", "Here are two routes.")
    quote = {"text": "Take the coastal train", "author": "Guide"}
    read = history.add(session_id="choice", question="Use this route", route="chat", prefix="", text="", status="queued",
                       admission="{}", quote=quote)
    inbox = AgentInbox(conn, history, clock.ms)
    assert inbox.transfer(read) and inbox.settle_steer(read, work)
    assert history.added_messages(work) == ["Use this route"]
    assert owner_lines(history.recent(1)) == ("Choose a route", "Use this route")
    seed(history, KEEP_TURNS)
    conversation._client.replies.append({"summary": "Ongoing:\n- Route chosen"})
    assert await conversation.fold("m", Ledger(SpendTracker(conn, clock.ms)), force=True)
    folded = folded_text(conversation._client.calls[0])
    assert folded.count("Take the coastal train") == 1
    assert folded.index("Choose a route") < folded.index("Take the coastal train") < folded.index("owner: Use this route")
    assert '"author": "Guide"' in folded
    if progress:
        assert folded.index("Here are two routes.") < folded.index("Take the coastal train")
