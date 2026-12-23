from contextlib import closing

import pytest

from raphael_core.agent.history import AgentHistory, Turn
from raphael_core.agent.inbox import AgentInbox
from raphael_core.agent.steps import Step
from raphael_core.brain.db import connect
from raphael_core.memory.conversation import Conversation

from .conftest import unseen_run


class Clock:
    def __init__(self, now_ms=1_000):
        self.now_ms = now_ms

    def __call__(self):
        return self.now_ms


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def history(conn, clock):
    return AgentHistory(conn, clock)


def add(history, clock, question="q", *, advance=1, **overrides):
    clock.now_ms += advance
    fields = {
        "session_id": "s1",
        "question": question,
        "route": "chat",
        "prefix": "答",
        "text": "好。",
        "status": "done",
    }
    return history.add(**{**fields, **overrides})


def test_a_turn_is_stored_as_given_and_stamped_with_the_time(history, clock):
    turn_id = add(
        history, clock, "台北天氣如何", route="answer", detail="長一點的答案", cost_usd=0.0004
    )
    assert history.get(turn_id) == Turn(
        id=turn_id,
        created_at_ms=1_001,
        session_id="s1",
        question="台北天氣如何",
        route="answer",
        prefix="答",
        text="好。",
        detail="長一點的答案",
        status="done",
        cost_usd=0.0004,
        conversation_id=1,
    )


def test_a_turn_needs_no_detail_and_costs_nothing_by_default(history, clock):
    turn = history.get(add(history, clock))
    assert turn.detail is None and turn.cost_usd == 0.0


def test_an_unknown_turn_is_none(history):
    assert history.get(99) is None


@pytest.mark.parametrize("conversation", [False, True])
def test_members_recall_only_their_own_exchanges(history, clock, conversation):
    own = add(history, clock, "Synthetic review", member_id=1, peer_id=2,
              scope="exchange", route="exchange", source="member")
    add(history, clock, "Synthetic review private", member_id=2)
    add(history, clock, "Synthetic review delegated", member_id=2, peer_id=1,
        scope="exchange", route="exchange", source="member")
    params = {"conversation_id": history.get(own).conversation_id} if conversation else {}
    assert [t.id for t in history.search("Synthetic", member_id=1, **params)] == [own]
    assert [t.id for t in history.recent(10, member_id=1, **params)] == [own]


def test_member_history_lists_its_received_exchange_and_never_another_members(history, clock):
    own = add(history, clock, "Received ask", member_id=1, peer_id=0,
        scope="exchange", route="exchange", source="member")
    add(history, clock, "Another member's ask", member_id=2, peer_id=0,
        scope="exchange", route="exchange", source="member")
    assert [turn.id for turn in history.list(member_id=1, exchanges=True)] == [own]
    assert [turn.id for turn in history.after(0, member_id=1, exchanges=True)] == [own]


def test_messages_are_immediately_readable_in_order_and_cleared_with_their_thread(history, clock):
    first = add(history, clock, status="running", member_id=1)
    other = add(history, clock, member_id=2)
    history.add_message(first, "progress", "I will check the examples.")
    clock.now_ms += 10
    history.add_message(first, "event", "Example saved")
    history.add_message(first, "reply", "Try the next sentence.")
    history.add_message(other, "reply", "Another conversation")
    messages = history.messages([first, other])
    assert [(m["seq"], m["kind"], m["text"]) for m in messages[first]] == [
        (1, "progress", "I will check the examples."),
        (2, "event", "Example saved"),
        (3, "reply", "Try the next sentence."),
    ]
    assert messages[first][1]["at_ms"] == clock.now_ms
    history.resolve(first, prefix="", text="Try the next sentence.", status="done")
    assert history.recent(1, member_id=1)[0].messages == [
        "I will check the examples.", "Example saved", "Try the next sentence."
    ]
    assert history.search("examples", member_id=1)[0].id == first
    history.clear_member(1)
    assert history.messages([first, other]) == {other: messages[other]}
    history.clear()
    assert history.messages([other]) == {}


def test_list_is_newest_first(history, clock):
    ids = [add(history, clock, f"q{i}") for i in range(3)]
    assert [t.id for t in history.list()] == ids[::-1]
    assert [t.question for t in history.list()] == ["q2", "q1", "q0"]


def test_turns_made_in_the_same_millisecond_keep_their_order(history, clock):
    ids = [add(history, clock, f"q{i}", advance=0) for i in range(3)]
    assert [t.id for t in history.list()] == ids[::-1]


def test_arrival_ids_survive_clock_rollback_and_deletion_of_the_latest_turn(history, clock):
    app = add(history, clock, "From the app", status="running", source="app")
    assert history.add_message(app, "reply", "First update")
    telegram = add(history, clock, "From Telegram", advance=-500, source="telegram")
    assert history.add_message(app, "reply", "Later update")
    assert [t.id for t in history.list()] == [telegram, app]
    assert history.get(telegram).created_at_ms < history.get(app).created_at_ms
    assert [line["after_turn_id"] for line in history.messages([app])[app]] == [app, telegram]
    assert history.delete(telegram)
    latest = add(history, clock, "New Telegram turn", advance=-500, source="telegram")
    assert latest > telegram
    assert [t.id for t in history.after(telegram)] == [latest]


def test_read_positions_survive_restart_and_clock_rollback_without_moving_old_turns(tmp_path, clock):
    path = tmp_path / "history.sqlite3"
    with closing(connect(path)) as conn:
        history = AgentHistory(conn, clock)
        inbox = AgentInbox(conn, history, clock)
        work = add(history, clock, "Work", admission="{}")
        inbox.settle(work, "completed")
        waiting = add(history, clock, "Next", status="queued", admission="{}", session_id="next")
        assert history.add_message(work, "reply", "Before")
        clock.now_ms -= 500
        assert inbox.claim((0, 1))["turn_id"] == waiting
        assert history.resolve(waiting, prefix="", text="Started", status="done")
        inbox.settle(waiting, "completed")
        extra = add(history, clock, "Extra", status="queued", admission="{}", session_id="extra")
        assert inbox.transfer(extra)
        assert history.add_message(work, "media", "File")
        clock.now_ms -= 400
        assert inbox.settle_steer(extra, waiting)
        assert history.add_message(work, "reply", "After")
        read = history.get(waiting).read_id
        joined = history.get(extra).read_id
        assert not inbox.settle_steer(extra, work)
    with closing(connect(path)) as conn:
        history = AgentHistory(conn, clock)
        AgentInbox(conn, history, clock).recover()
        assert [turn.read_id for turn in history.list()] == [joined, read, None]
        before, file, after = history.messages([work])[work]
        assert before["after_turn_id"] < read < extra <= file["after_turn_id"] < joined <= after["after_turn_id"]
        assert add(history, clock) > joined


@pytest.mark.parametrize("restart", [False, True])
def test_a_requeued_message_loses_its_read_position_until_claimed_again(conn, history, clock, restart):
    inbox = AgentInbox(conn, history, clock)
    work = add(history, clock, status="running")
    extra = add(history, clock, status="queued", admission="{}")
    assert inbox.transfer(extra)
    assert inbox.settle_steer(extra, work)
    first = history.get(extra).read_id
    if restart:
        inbox = AgentInbox(conn, history, clock)
        inbox.recover()
    else:
        inbox.refused_steer(extra)
    waiting = history.get(extra)
    assert waiting.status == "queued" and waiting.read_id is None
    assert history.add_message(work, "reply", "While waiting")
    assert inbox.claim((0, 1))["turn_id"] == extra
    assert first <= history.messages([work])[work][0]["after_turn_id"] < history.get(extra).read_id


def test_the_model_reads_promoted_messages_in_claim_order(conn, history, clock, client):
    inbox = AgentInbox(conn, history, clock)
    first = add(history, clock, "First", status="queued", admission="{}")
    second = add(history, clock, "Second", status="queued", admission="{}", session_id="next")
    assert inbox.promote(second)
    assert history.get(second).queue_seq < history.get(first).queue_seq
    for turn_id in (second, first):
        assert inbox.claim((0, 1))["turn_id"] == turn_id
        assert history.resolve(turn_id, prefix="", text="Answered", status="done")
        inbox.settle(turn_id, "completed")
    assert [turn.id for turn in Conversation(conn, client).context().turns] == [second, first]


def test_list_pages_by_the_id_of_the_last_turn_seen(history, clock):
    ids = [add(history, clock, f"q{i}") for i in range(5)]
    first = history.list(limit=2)
    assert [t.id for t in first] == [ids[4], ids[3]]
    second = history.list(limit=2, before_id=first[-1].id)
    assert [t.id for t in second] == [ids[2], ids[1]]
    last = history.list(limit=2, before_id=second[-1].id)
    assert [t.id for t in last] == [ids[0]]
    assert history.list(limit=2, before_id=ids[0]) == []


def test_resolve_sets_the_outcome_of_a_turn_and_adds_its_cost(history, clock):
    turn_id = add(history, clock, route="command", prefix="問", text="複製嗎？", status="confirm",
                  cost_usd=0.001)  # fmt: skip
    assert history.resolve(turn_id, prefix="了", text="已複製。", status="done", cost_usd=0.002)
    turn = history.get(turn_id)
    assert (turn.prefix, turn.text, turn.status, turn.detail) == ("了", "已複製。", "done", None)
    assert turn.cost_usd == pytest.approx(0.003)
    assert turn.question == "q" and turn.created_at_ms == 1_001


def test_resolving_a_turn_that_is_gone_says_so(history):
    assert history.resolve(7, prefix="了", text="x", status="done") is False


def test_recent_is_the_last_answered_turns_oldest_first(history, clock):
    for i in range(6):
        add(history, clock, f"q{i}")
    add(history, clock, "pending", status="confirm")
    add(history, clock, "refused", status="denied")
    add(history, clock, "failed", status="error")
    assert [t.question for t in history.recent(4)] == ["q2", "q3", "q4", "q5"]
    assert [t.question for t in history.recent(100)] == [f"q{i}" for i in range(6)]
    assert history.recent(0) == []


def test_recent_can_include_the_requests_that_did_not_finish(history, clock):
    add(history, clock, "q0")
    add(history, clock, "failed", status="error")
    add(history, clock, "stopped", status="denied")
    add(history, clock, "unanswered", status="expired")
    add(history, clock, "pending", status="confirm")
    add(history, clock, "now", status="running")
    add(history, clock, "sweep", status="error", route="routine", source="routine")
    add(history, clock, "q1")
    wanted = ["q0", "failed", "stopped", "unanswered", "q1"]
    assert [t.question for t in history.recent(10, unfinished=True)] == wanted
    assert [t.question for t in history.recent(3, unfinished=True)] == wanted[-3:]
    assert [t.question for t in history.recent(10)] == ["q0", "q1"]


def waiting(history, clock, *questions):
    return [add(history, clock, question, session_id=question, route="answer", text="", status="queued", admission="{}")
            for question in questions]


def work_off(inbox, history, turn_id, **outcome):
    assert inbox.promote(turn_id) and inbox.claim((0, 1))["turn_id"] == turn_id
    history.resolve(turn_id, **{"prefix": "", "text": "好。", "status": "done", **outcome})
    inbox.settle(turn_id, "failed" if outcome else "completed")


BROKE = {"text": "The connection broke.", "status": "error", "failure": {"kind": "network", "provider": "openrouter"}}


def test_recent_turns_follow_the_order_they_were_read(conn, history, clock):
    inbox = AgentInbox(conn, history, clock)
    friday, monday, tuesday = waiting(history, clock, "Friday", "Monday", "Tuesday")
    for turn_id in (monday, tuesday, friday):
        work_off(inbox, history, turn_id)
    assert [t.question for t in history.recent(3)] == ["Monday", "Tuesday", "Friday"]
    assert [t.question for t in history.recent(2)] == ["Tuesday", "Friday"]


def test_recent_tells_a_message_the_work_read_once_inside_that_work(conn, history, clock):
    inbox = AgentInbox(conn, history, clock)
    work = add(history, clock, "Tidy the drafts", text="I kept it.")
    read, unread = waiting(history, clock, "Keep it", "Then rename it")
    assert inbox.transfer(read) and inbox.transfer(unread)
    history.add_message(work, "progress", "I will delete the draft.")
    assert inbox.settle_steer(read, work)
    history.add_message(work, "reply", "I kept it.")
    [turn] = history.recent(1, unfinished=True)
    assert (turn.id, turn.additions) == (work, [(1, "Keep it", None)])
    assert [t.id for t in history.recent(5)] == [work]
    assert [t.question for t in history.recent(5, without=work)] == ["Keep it"]


def test_the_last_request_is_the_one_read_last_or_still_waiting(conn, history, clock):
    inbox = AgentInbox(conn, history, clock)
    friday, monday = waiting(history, clock, "Friday", "Monday")
    work_off(inbox, history, monday)
    assert history.latest_request(0, 1).id == friday
    work_off(inbox, history, friday, **BROKE)
    assert history.latest_request(0, 1).id == friday
    assert [t.id for t in history.unfinished()] == [friday]
    [added] = waiting(history, clock, "Only the first one")
    assert history.latest_request(0, 1).id == added and history.unfinished() == []
    assert inbox.transfer(added) and history.latest_request(0, 1).id == added
    assert inbox.settle_steer(added, friday)
    assert history.latest_request(0, 1).id == friday
    assert [t.id for t in history.unfinished()] == [friday]


def test_a_failure_read_before_the_last_answered_request_is_no_longer_unfinished(conn, history, clock):
    inbox = AgentInbox(conn, history, clock)
    friday, monday = waiting(history, clock, "Friday", "Monday")
    work_off(inbox, history, monday, **BROKE)
    work_off(inbox, history, friday)
    assert history.latest_request(0, 1).id == friday
    assert history.unfinished() == []


def test_a_withdrawn_turn_is_never_the_latest_even_without_its_task(history, clock):
    said = add(history, clock, "Hello")
    add(history, clock, "Patrol", route="routine", source="routine", prefix="", text="", status="withdrawn")
    assert [turn.id for turn in history.list(member_id=0)] == [said] and history.latest_by_member()[0].id == said


@pytest.mark.parametrize("status", ["running", "withdrawn"])
def test_a_run_the_owner_is_shown_nothing_of_is_in_no_list_and_never_the_latest(conn, history, clock, status):
    [broken] = waiting(history, clock, "Friday")
    with conn:
        conn.execute("UPDATE agent_turns SET status = 'interrupted' WHERE id = ?", (broken,))
    before = [turn.id for turn in history.unfinished()]
    quiet = add(history, clock, "Patrol", route="routine", source="routine", prefix="", text="", status=status)
    unseen_run(conn, quiet)
    assert history.silent(quiet) and not history.silent(broken)
    assert [turn.id for turn in history.list(member_id=0)] == [broken] and history.latest_by_member()[0].id == broken
    assert [turn.id for turn in history.unfinished()] == before == [broken]
    with conn:
        conn.execute("UPDATE agent_turns SET status = 'done', text = 'Two lists changed.' WHERE id = ?", (quiet,))
    assert not history.silent(quiet) and history.unfinished() == []
    assert [turn.id for turn in history.list(member_id=0)] == [quiet, broken] and history.latest_by_member()[0].id == quiet


def test_a_request_that_did_not_finish_is_told_what_it_already_did(history, clock):
    steps = [Step("tool", "update", "Notes", "ok", 3), Step("tool", "look", "Notes", "ok", 3)] * 2
    add(history, clock, "failed", status="error", steps=steps)
    add(history, clock, "answered", steps=steps)
    failed, answered = history.recent(5, unfinished=True, changes=lambda step: step.tool == "update")
    assert "update (Notes) x2" in failed.work and "2 calls only read" in failed.work
    assert answered.work == ""


def test_clear_deletes_every_turn_and_counts_them(history, clock):
    for i in range(3):
        add(history, clock, f"q{i}")
    assert history.clear() == 3
    assert history.list() == []
    assert history.clear() == 0


def test_the_turns_are_never_pruned_by_age(history):
    assert not hasattr(history, "prune")


def test_after_gives_the_turns_after_one_oldest_first_whatever_their_status(history, clock):
    ids = [add(history, clock, f"q{i}", status="confirm" if i == 2 else "done") for i in range(5)]
    assert [t.question for t in history.after(ids[1])] == ["q2", "q3", "q4"]
    assert [t.question for t in history.after(0, limit=2)] == ["q3", "q4"]
    assert history.after(ids[-1]) == [] and history.after(0, limit=0) == []
    assert history.last_id() == ids[-1]


def test_a_confirmation_that_died_with_the_process_is_expired(history, clock):
    waiting = add(history, clock, "a", status="confirm", prefix="問")
    done = add(history, clock, "b")
    assert history.expire_pending() == 1
    assert history.get(waiting).status == "expired"
    assert history.get(done).status == "done"
    assert history.expire_pending() == 0


def test_every_write_is_committed(tmp_path):
    from raphael_core.brain import db

    path = tmp_path / "raphael.db"
    writer, reader = db.connect(path), db.connect(path)
    clock = Clock()
    mine, theirs = AgentHistory(writer, clock), AgentHistory(reader, clock)
    turn_id = add(mine, clock, "q")
    assert [t.id for t in theirs.list()] == [turn_id]
    mine.resolve(turn_id, prefix="否", text="x", status="error")
    assert theirs.get(turn_id).status == "error"
    mine.clear()
    assert theirs.list() == []
    writer.close()
    reader.close()


def test_a_turn_is_spoken_unless_said_otherwise_and_keeps_its_model(history, clock):
    spoken = history.get(add(history, clock))
    assert (spoken.source, spoken.model) == ("voice", None)
    typed = history.get(add(history, clock, source="telegram", model="google/gemini-3-flash"))
    assert (typed.source, typed.model) == ("telegram", "google/gemini-3-flash")


def test_a_turn_is_stored_with_its_steps_in_order(history, clock):
    weather = Step("tool", "weather", "Raphael", "ok", 420, at_ms=900)
    failed = Step("tool", "create-event", "Google Calendar", "error", 1_200, "auth", at_ms=950)
    turn_id = add(history, clock, steps=[weather, failed])
    other = add(history, clock)
    assert history.steps([turn_id, other]) == {turn_id: [weather, failed]}
    assert history.steps([]) == {}


def test_steps_added_later_come_after_the_ones_a_turn_has(history, clock):
    turn_id = add(history, clock, steps=[Step("tool", "weather", "Raphael", "ok", 1, at_ms=5)])
    clock.now_ms = 7_000
    history.add_steps(turn_id, [Step("command", "copy_text", None, "ok", 3)])
    steps = history.steps([turn_id])[turn_id]
    assert [s.tool for s in steps] == ["weather", "copy_text"]
    assert steps[1].at_ms == 7_000


def test_a_negative_duration_is_kept_as_none_at_all(history, clock):
    turn_id = add(history, clock, steps=[Step("tool", "weather", "Raphael", "ok", -4, at_ms=1)])
    assert history.steps([turn_id])[turn_id][0].ms == 0


def test_resolve_keeps_the_model_unless_a_new_one_answered(history, clock):
    turn_id = add(history, clock, status="confirm", model="a/first")
    history.resolve(turn_id, prefix="了", text="", status="done")
    assert history.get(turn_id).model == "a/first"
    history.resolve(turn_id, prefix="答", text="好", status="done", model="b/second")
    assert history.get(turn_id).model == "b/second"


def test_clear_takes_the_steps_and_the_search_with_the_turns(history, clock, conn):
    old = add(history, clock, advance=10, steps=[Step("tool", "weather", "Raphael", "ok", 1)])
    new = add(history, clock, advance=10, steps=[Step("tool", "web_search", "Raphael", "ok", 1)])
    assert set(history.steps([old, new])) == {old, new}
    history.clear()
    assert conn.execute("SELECT count(*) FROM agent_steps").fetchone()[0] == 0
    assert conn.execute("SELECT count(*) FROM agent_turns_fts").fetchone()[0] == 0
