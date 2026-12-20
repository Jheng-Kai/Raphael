import asyncio
import json
import logging
from datetime import datetime

import pytest

from raphael_core.brain.openrouter import OpenRouterError
from raphael_core.brain.secrets import MemoryKeyStore
from raphael_core.brain.settings import SettingsStore
from raphael_core.memory.service import CONSOLIDATE_EVERY_MS, REFLECT_AFTER_TURNS, MemoryService
from raphael_core.protocol import INVALID_PARAMS, RpcError
from raphael_core.router import Router

from .conftest import FakeModel, add_turn

SECRET_WORDS = "主人喜歡烏龍茶"
PLAN = {"actions": [{"target": "memory", "action": "add", "content": SECRET_WORDS, "old_text": "", "confidence": 1.0}]}


@pytest.fixture
def model():
    return FakeModel()


@pytest.fixture
def keys():
    store = MemoryKeyStore()
    store.set("sk-or-v1-test")
    return store


@pytest.fixture
async def memory(conn, tmp_path, model, keys, clock):
    service = MemoryService(
        conn, tmp_path / "memory", model, keys, now_ms=clock.ms, clock=clock.mono, now=clock.now,
        quiet_s=0.05, start_delay_s=0.0,
    )  # fmt: skip
    yield service
    await service.aclose()


@pytest.fixture
def rpc(memory):
    router = Router()
    memory.register(router)
    return router


async def test_the_four_methods_are_registered(rpc):
    assert set(rpc.methods()) == {"memory.get", "memory.update", "memory.clear", "memory.summary_clear"}


async def test_the_owner_can_confirm_a_claim_in_the_existing_document_editor(memory):
    claim = "The owner prefers amber notebooks."
    assert memory.update_memory(0, {"operations": [{"action": "add", "content": claim}]}, untrusted=True).ok
    view = await memory._get({})
    assert view["text"].startswith("(unconfirmed) ")
    saved = await memory._update({"text": claim, "revision": view["revision"]})
    assert saved["text"].strip() == claim


async def test_clear_empties_the_file_and_summary_clear_the_summary(rpc, memory):
    assert memory.update_memory(0, {"target": "memory", "operations": [{"action": "add", "content": "一件事"}]}).ok
    memory.conversation._save("Context:\n...", 3)
    assert (await rpc.call("memory.get", {}))["summary"]["text"] == "Context:\n..."
    assert await rpc.call("memory.clear", {}) == {"cleared": True}
    assert await rpc.call("memory.clear", {}) == {"cleared": False}
    assert await rpc.call("memory.summary_clear", {}) == {"cleared": True}
    view = await rpc.call("memory.get", {})
    assert (view["text"], view["summary"], view["entries"]) == ("", None, 0)


@pytest.mark.parametrize(
    "params",
    [
        {},
        {"text": 5},
        {"text": "x", "revision": 5},
        {"text": "長" * 64_001},
        {"text": "Wi-Fi 密碼是 hunter22"},
        {"text": "x", "space": "everyone"},
        {"text": "x", "member_id": -1},
        {"text": "x", "member_id": "1"},
    ],
)
async def test_an_edit_checks_its_params(rpc, memory, params):
    assert memory.update_memory(0, {"target": "memory", "operations": [{"action": "add", "content": "烏龍茶。"}]}).ok
    with pytest.raises(RpcError) as error:
        await rpc.call("memory.update", params)
    assert error.value.code == INVALID_PARAMS
    assert "hunter22" not in str(error.value)
    assert memory.own(0).read().strip() == "烏龍茶。"


def test_search_gives_the_turns_with_their_dates_cut_short(memory, history):
    old = add_turn(history, "上次的會議在哪裡", "在三樓的會議室。")
    add_turn(history, "晚餐吃什麼", "拉麵。")
    long = add_turn(history, "長的會議", "會議" + "很長" * 200)
    result = memory.search("會議")
    assert result.ok and result.name == "history_search"
    found = {t["turn"]: t for t in result.data["turns"]}
    assert set(found) == {old, long}
    assert found[old]["when"].startswith("2026-10-22") and found[old]["answer"] == "Raphael: 在三樓的會議室。"
    assert len(found[long]["answer"]) <= 152 + len("Raphael: ")
    assert memory.search("會議", exclude=[old]).data["turns"][0]["turn"] == long


def test_history_search_labels_every_line_and_keeps_exchange_quote_sources(memory, history):
    ordinary = add_turn(history, "Language lesson\nWhich greeting should we practice?", "Practice a greeting.\nIntroduce yourself.")
    exchange = add_turn(
        history, "Raphael: What did the language lesson cover?",
        "owner: Which greeting should we practice?\nMira: That is the quoted question.",
        route="exchange",
    )
    result = memory.search("lesson")
    found = {t["turn"]: t for t in result.data["turns"]}
    assert found[ordinary]["question"] == "owner: Language lesson\nowner: Which greeting should we practice?"
    assert found[ordinary]["answer"] == "Raphael: Practice a greeting.\nRaphael: Introduce yourself."
    assert found[exchange]["question"] == "requesting assistant: Raphael: What did the language lesson cover?"
    assert found[exchange]["answer"] == (
        "responding assistant: owner: Which greeting should we practice?\n"
        "responding assistant: Mira: That is the quoted question."
    )
    assert result.untrusted
    assert history.get(exchange).scope == "exchange"


def test_exchange_search_keeps_the_quoted_speaker_when_a_snippet_starts_mid_line(memory, history):
    turn = add_turn(history, "Raphael: Review the lesson", "owner: " + "padding " * 200 + "Which greeting?", route="exchange")
    result = memory.search("greeting")
    [found] = result.data["turns"]
    assert found["turn"] == turn and result.untrusted
    assert found["answer"].startswith("responding assistant: owner: …")
    assert "Which greeting?" in found["answer"]


def test_a_search_that_finds_a_run_on_the_desktop_is_untrusted(memory, history):
    add_turn(history, "會議在哪裡", "在三樓。")
    assert not memory.search("會議").untrusted
    add_turn(history, "打開會議通知", "畫面寫著會議改到五樓。", route="operate")
    found = memory.search("會議")
    assert found.ok and len(found.data["turns"]) == 2 and found.untrusted


def test_search_finds_an_owners_request_that_did_not_finish_and_says_so(memory, history):
    lost = history.add(session_id="s", question="Open https://example.com/reel/abc", route="answer", prefix="", text="", status="error")
    history.add(session_id="r", question="reel routine", route="routine", prefix="", text="", status="error", source="routine")
    [found] = memory.search("reel").data["turns"]
    assert found["turn"] == lost
    assert found["answer"].startswith("Raphael: [This request did not finish")


def test_search_finds_an_older_turn_behind_the_recent_ones_it_leaves_out(memory, history):
    old = add_turn(history, "上次的會議在哪裡", "在三樓。")
    recent = [add_turn(history, f"會議 {n}", "好。") for n in range(12)]
    found = memory.search("會議", exclude=recent).data["turns"]
    assert [t["turn"] for t in found] == [old]


@pytest.mark.parametrize("model_id", ["openai/gpt-6-luna", "@local:text"])
@pytest.mark.parametrize("work", ["fold", "reflect", "consolidate"])
async def test_memory_work_keeps_the_selected_brain(memory, history, model, conn, model_id, work):
    settings = SettingsStore(conn)
    settings.set("agent_model", model_id)
    if work == "fold":
        memory.conversation.context_window = 200
        for number in range(31):
            add_turn(history, f"Question {number}")
        assert memory.conversation.fold_due() is not None
        model.replies.extend([{"summary": "Context:\n- Earlier questions"}, {"actions": []}])
        memory.after_turn()
        await memory.wait_idle()
        assert memory.conversation.summary().text
        assert [call["schema_name"] for call in model.calls] == ["raphael_summary", "raphael_memory"]
        assert memory.reflected_through() == history.last_id()
    elif work == "reflect":
        add_turn(history, "A preference")
        model.replies.append({"actions": []})
        await memory.reflect()
    else:
        memory.own(0).limit = 2200
        memory.own(0).edit_document("\n\n".join(f"Fact number {n} about the owner and their projects" for n in range(45)), None)
        model.replies.append({"actions": []})
        await memory.consolidate()
    assert model.calls
    assert all(call["model"] == model_id for call in model.calls)


async def test_a_room_summary_is_written_on_raphaels_own_model_whatever_the_quick_question_uses(memory, model, conn):
    settings = SettingsStore(conn)
    settings.set("agent_model", "openai/gpt-6-luna")
    settings.set("quick_model", "openai/quick-question")
    model.replies.append({"summary": "Decisions:\n- Ship on Friday"})
    assert await memory.summarize_room("system", "user", {"type": "object"}) == {"summary": "Decisions:\n- Ship on Friday"}
    assert [call["model"] for call in model.calls] == ["openai/gpt-6-luna"]


async def test_the_pass_runs_after_ten_turns_and_moves_its_watermark(memory, history, model, conn):
    model.replies.append(PLAN)
    ids = [add_turn(history, f"q{n}") for n in range(REFLECT_AFTER_TURNS)]
    memory.after_turn()
    await memory.wait_idle()
    assert SECRET_WORDS in memory.own(0).read()
    assert memory.reflected_through() == ids[-1]
    assert [tuple(r) for r in conn.execute("SELECT purpose FROM spend")] == [("memory",)]
    assert memory.reflection_due() is False


async def test_a_long_backlog_is_read_newest_first_within_one_pass_and_the_watermark_moves(memory, history, model):
    from raphael_core.memory.reflection import REFLECTION_CHARS
    model.replies.append(PLAN)
    ids = [add_turn(history, f"q{n} " + "long words " * 300) for n in range(REFLECT_AFTER_TURNS * 3)]
    memory.after_turn()
    await memory.wait_idle()
    shown = model.calls[0]["user"]
    assert len(shown) <= REFLECTION_CHARS
    assert f"[turn {ids[-1]}," in shown and f"[turn {ids[0]}," not in shown
    assert memory.reflected_through() == ids[-1] and SECRET_WORDS in memory.own(0).read()


async def test_the_pass_runs_once_the_conversation_is_quiet(memory, history, model, clock):
    add_turn(history, "我喜歡烏龍茶")
    model.replies.append(PLAN)
    memory.after_turn()
    assert memory.reflection_due() is False
    clock.advance(seconds=1)
    assert memory.reflection_due() is True
    for _ in range(200):
        await asyncio.sleep(0.01)
        if SECRET_WORDS in memory.own(0).read():
            break
    await memory.wait_idle()
    assert SECRET_WORDS in memory.own(0).read()


async def test_with_background_memory_off_no_pass_runs_and_the_conversation_is_still_summarised(memory, history, model, conn, clock):
    class Review:
        ran = 0

        def due(self):
            return True

        def retry_delay_s(self):
            return None

        async def run_due(self):
            Review.ran += 1

    settings = SettingsStore(conn)
    assert settings.get("memory_background") is True
    settings.set("memory_background", False)
    memory.skill_review = Review()
    memory.conversation.context_window = 200
    for number in range(31):
        add_turn(history, f"Question {number}")
    model.replies.append({"summary": "Context:\n- Earlier questions"})
    memory.after_turn()
    clock.advance(seconds=1)
    await memory.run_due()
    await memory.wait_idle()
    assert memory.conversation.summary().text == "Context:\n- Earlier questions"
    assert [call["schema_name"] for call in model.calls] == ["raphael_summary"]
    assert armed_in(memory) is None and memory._next_due_s() is None
    assert memory.reflected_through() == 0 and Review.ran == 0
    settings.set("memory_background", True)
    model.replies.append(PLAN)
    memory.after_turn()
    await memory.wait_idle()
    assert SECRET_WORDS in memory.own(0).read() and Review.ran == 1
    through = history.last_id()
    assert memory.reflected_through() == through
    settings.set("memory_background", False)
    add_turn(history, "actually it is Tuesday, not Monday")
    for number in range(31):
        add_turn(history, f"Later question {number}")
    before = len(model.calls)
    model.replies.append({"summary": "Context:\n- Earlier questions"})
    memory.after_turn()
    await memory.run_due()
    await memory.wait_idle()
    assert memory.conversation.summary().text
    assert memory.conversation.summary().through_turn_id > through
    assert [call["schema_name"] for call in model.calls[before:]] == ["raphael_summary"]
    assert "Tuesday" in model.calls[-1]["user"]
    assert memory.reflected_through() == through and Review.ran == 1


@pytest.mark.parametrize("initial", [31, 2])
async def test_a_fold_does_not_wait_for_or_repeat_an_in_flight_review(memory, history, model, initial):
    memory.conversation.context_window = 200
    turns = [add_turn(history, f"Question {number}") for number in range(initial)]
    started, release = asyncio.Event(), asyncio.Event()

    async def review(**kwargs):
        started.set()
        await release.wait()
        return {"actions": []}

    model.replies.extend([review, {"summary": "Earlier questions"}])
    pending = asyncio.create_task(memory.reflect())
    try:
        await started.wait()
        turns.extend(add_turn(history, f"Question {number}") for number in range(initial, 31))
        assert await memory.conversation.fold("synthetic", memory.ledger())
        assert not pending.done()
        assert memory.conversation.summary().text == "Earlier questions"
        assert [call["schema_name"] for call in model.calls] == ["raphael_memory", "raphael_summary"]
    finally:
        release.set()
        await pending
    assert memory.reflected_through() == turns[initial - 1]
    if initial < len(turns):
        model.replies.append({"actions": []})
        await memory.run_due()
        assert len(model.calls) == 3
        assert all(model.calls[-1]["user"].count(f"[turn {turn},") == 1 for turn in turns[initial:])
        assert memory.reflected_through() == turns[-1]


async def test_a_normal_pass_does_not_repeat_an_in_flight_pre_fold_review(memory, history, model):
    turns = [add_turn(history, f"Question {number}") for number in range(31)]
    started, release = asyncio.Event(), asyncio.Event()

    async def review(**kwargs):
        started.set()
        await release.wait()
        return {"actions": []}

    model.replies.extend([{"summary": "Earlier questions"}, review, {"actions": []}])
    pending = asyncio.create_task(memory.conversation.fold_all("synthetic", memory.ledger))
    try:
        await started.wait()
        await memory.reflect()
        assert len(model.calls) == 2
        assert not pending.done()
    finally:
        release.set()
        assert await pending
    assert memory.conversation.summary().text == "Earlier questions"
    assert memory.reflected_through() == memory.conversation.summary().through_turn_id == turns[20]
    await memory.run_due()
    reviews = [call["user"] for call in model.calls if call["schema_name"] == "raphael_memory"]
    assert len(reviews) == 2
    assert all(sum(review.count(f"[turn {turn},") for review in reviews) == 1 for turn in turns)


async def test_an_automatic_fold_during_backoff_leaves_history_for_the_normal_pass(memory, history, model, clock):
    from raphael_core.memory.service import RETRY_S

    memory.conversation.context_window = 200
    opening = [add_turn(history, "Opening one"), add_turn(history, "Opening two")]
    model.replies.append(TimeoutError())
    assert (await memory.reflect()).failed
    turns = [add_turn(history, f"Question {number}") for number in range(31)]
    assert not memory.reflection_due()
    model.replies.extend([{"summary": "Earlier questions"}, {"actions": []}])
    memory.after_turn()
    await memory.wait_idle()
    assert memory.conversation.summary().text == "Earlier questions"
    assert memory.conversation.summary().through_turn_id == turns[20]
    assert len(model.calls) == 2 and memory.reflected_through() == 0
    clock.advance(seconds=RETRY_S)
    await memory.run_due()
    [review] = [call for call in model.calls[2:] if call["schema_name"] == "raphael_memory"]
    assert len(model.calls) == 3
    assert all(review["user"].count(f"[turn {turn},") == 1 for turn in opening + turns)
    assert memory.reflected_through() == turns[-1]


async def test_clearing_the_summary_during_a_pre_fold_review_prevents_a_stale_commit(memory, history, model):
    for number in range(31):
        add_turn(history, f"Question {number}")

    def clear(**kwargs):
        memory.conversation.clear_summary()
        return {"actions": []}

    model.replies.extend([{"summary": "Cleared"}, clear])
    assert not await memory.conversation.fold_all("synthetic", memory.ledger)
    assert [call["schema_name"] for call in model.calls] == ["raphael_summary", "raphael_memory"]
    assert not memory.conversation.summary().text


async def test_a_pass_that_failed_leaves_the_turns_for_later(memory, history, model, clock):
    add_turn(history, "q")
    clock.advance(seconds=1)
    model.replies.append({"bad": 1})
    model.replies.append({"bad": 2})
    await memory.run_due()
    assert memory.reflected_through() == 0
    memory._spawn()
    assert memory._running is None


def armed_in(memory):
    if memory._timer is None:
        return None
    return memory._timer.when() - asyncio.get_running_loop().time()


async def test_a_turn_waiting_at_startup_is_read_once_it_is_quiet_with_no_new_turn(memory, history, model, clock):
    add_turn(history, "我喜歡烏龍茶")
    memory.start()
    assert armed_in(memory) is not None
    memory._tick()
    assert memory._running is None
    assert armed_in(memory) == pytest.approx(0.05 + 1.0, abs=0.2)
    clock.advance(seconds=1)
    model.replies.append(PLAN)
    memory._tick()
    await memory.wait_idle()
    assert SECRET_WORDS in memory.own(0).read() and memory.reflection_due() is False


async def test_a_pass_that_failed_is_tried_again_after_its_pause(memory, history, model, clock):
    from raphael_core.memory.service import RETRY_S

    add_turn(history, "我喜歡烏龍茶")
    clock.advance(seconds=1)
    model.replies.append(OpenRouterError(503, "server", "down"))
    await memory.run_due()
    assert memory.reflected_through() == 0
    assert armed_in(memory) == pytest.approx(RETRY_S + 1.0, abs=1.0)
    memory._spawn()
    assert memory._running is None
    assert armed_in(memory) == pytest.approx(RETRY_S + 1.0, abs=1.0)
    clock.advance(seconds=RETRY_S)
    model.replies.append(PLAN)
    memory._tick()
    await memory.wait_idle()
    assert SECRET_WORDS in memory.own(0).read()


async def test_repeated_memory_failures_back_off_and_success_resets_the_pause(memory, history, model, clock, caplog):
    from raphael_core.memory.brain import MemoryBrainError
    from raphael_core.memory.service import RETRY_S

    add_turn(history, "I prefer amber notebooks.")
    clock.advance(seconds=1)
    with caplog.at_level(logging.INFO):
        for count in range(1, 4):
            model.replies.append(MemoryBrainError(0, "usage_limit", "synthetic private prompt excerpt"))
            await memory.run_due()
            assert len(model.calls) == count
            delay = RETRY_S * 2 ** (count - 1)
            assert memory._next_due_s() == delay
            await memory.run_due()
            memory.after_turn()
            assert len(model.calls) == count and memory.reflected_through() == 0
            clock.advance(seconds=delay)
        model.replies.append({"actions": []})
        await memory.run_due()
    assert memory.reflected_through() > 0
    assert memory._failed_at is None and memory._failure_count == 0
    assert "kind=usage_limit reason=Subscription usage limit reached" in caplog.text
    assert "synthetic private" not in caplog.text


async def test_failed_reflection_does_not_launch_consolidation_in_the_same_pass(memory, history, model, clock):
    add_turn(history, "A synthetic question")
    memory.own(0).limit = 2200
    memory.own(0).edit_document("\n\n".join(f"Durable environment fact {n} uses a separate amber pipeline" for n in range(40)), None)
    clock.advance(seconds=1)
    model.replies.append(OpenRouterError(503, "server", "private provider text"))
    await memory.run_due()
    assert len(model.calls) == 1 and memory.consolidation_due()


def reflection_members(conn):
    with conn:
        return [conn.execute("INSERT INTO members(name,position,created_at_ms,model) VALUES(?,?,1,?)",
                             (name, pos, f"test/{name.lower()}")).lastrowid
                for pos, name in enumerate(("Aster", "Beryl"))]


def reflection_turn(history, member, question):
    return history.add(session_id="private", question=question, text="I will remember.", prefix="",
                       route="chat", source="typed", status="done", member_id=member)


async def test_a_failing_member_does_not_delay_another_members_reflection(memory, history, model, clock, conn):
    from raphael_core.memory.service import RETRY_S

    a, b = reflection_members(conn)

    def answer(**request):
        if request["model"] == "test/aster":
            raise OpenRouterError(503, "server", "down")
        return {"actions": [{"target": "memory", "action": "add", "content": "The owner prefers amber folders.",
                             "confidence": 1.0}]}

    model.replies.extend([answer] * 4)
    reflection_turn(history, a, "Remember my preference for blue folders.")
    first = reflection_turn(history, b, "Remember my preference for amber folders.")
    clock.advance(seconds=1)
    await memory.run_due()
    assert memory.reflected_through(b) == first and "amber folders" in memory.own(b).read()
    assert memory.reflected_through(a) == 0 and not memory.own(a).read()
    assert memory._next_due_s() == RETRY_S

    second = reflection_turn(history, b, "I still use amber folders.")
    clock.advance(seconds=1)
    memory._tick()
    await memory.wait_idle()
    assert memory.reflected_through(b) == second
    assert [call["model"] for call in model.calls] == ["test/aster", "test/beryl", "test/beryl"]

    clock.advance(seconds=RETRY_S - 1)
    memory._tick()
    await memory.wait_idle()
    assert [call["model"] for call in model.calls] == ["test/aster", "test/beryl", "test/beryl", "test/aster"]
    assert memory._next_due_s() == 2 * RETRY_S
    assert memory.reflected_through(a) == 0 and memory.reflected_through(b) == second


async def test_clearing_a_members_conversation_drops_its_late_reflection(memory, history, model, clock, conn):
    a, b = reflection_members(conn)
    waiting, reply = asyncio.Event(), asyncio.Event()

    async def late_answer(**_):
        waiting.set()
        await reply.wait()
        return PLAN

    model.replies.extend([late_answer, {"actions": []}])
    reflection_turn(history, a, "Remember my preference for blue folders.")
    last_b = reflection_turn(history, b, "Remember my preference for amber folders.")
    clock.advance(seconds=1)
    pending = asyncio.create_task(memory.run_due())
    try:
        await asyncio.wait_for(waiting.wait(), 1)
        history.clear_member(a)
        memory.forget_member_turns(a)
    finally:
        reply.set()
        await pending
    assert memory.reflected_through(a) == 0 and not memory.own(a).read()
    assert memory.reflected_through(b) == last_b


async def test_without_a_key_the_background_looks_again_later_not_at_once(memory, history, model, keys, clock):
    from raphael_core.memory.service import RETRY_S

    add_turn(history, "q")
    clock.advance(seconds=1)
    keys.clear()
    await memory.run_due()
    assert model.calls == [] and armed_in(memory) >= RETRY_S


async def test_a_key_is_required_but_budget_does_not_block_memory(memory, history, model, keys, conn, clock):
    for n in range(REFLECT_AFTER_TURNS):
        add_turn(history, f"q{n}")
    keys.clear()
    await memory.run_due()
    assert model.calls == []
    keys.set("sk-or-v1-test")
    SettingsStore(conn).set("monthly_limit_usd", 0.0)
    assert memory.may_spend() is True


async def test_daily_journal_prune_runs_for_a_small_document_without_a_model(memory, model, clock, keys, monkeypatch):
    from raphael_core.memory.service import _JOURNALS_PRUNED

    keys.clear()
    memory.own(0).edit_document("A short memory.", None)
    journal = memory.homes.state(0) / "journal"
    journal.mkdir(parents=True, exist_ok=True)

    def revision(days, path, before):
        stamp = datetime.fromtimestamp(clock.ms() / 1000 - days * 86_400).strftime("%Y%m%dT%H%M%S%f")
        identifier = f"{stamp}-000000000001"
        file = journal / f"{identifier}.json"
        file.write_text(json.dumps({"id": identifier, "path": path, "before": before, "applied": True}), encoding="utf-8")
        return file

    old_memory = revision(40, "MEMORY.md", "Old memory")
    recent_memory = revision(10, "MEMORY.md", "Recent memory")
    old_skill = revision(42, "skills/review/SKILL.md", "First skill version")
    newest_skill = revision(41, "skills/review/SKILL.md", "Restorable skill version")
    complete = asyncio.Event()
    set_state = memory._set_state

    def record_prune(key, value):
        set_state(key, value)
        if key == _JOURNALS_PRUNED:
            complete.set()

    monkeypatch.setattr(memory, "_set_state", record_prune)
    assert not memory.consolidation_due()
    memory.start()
    await asyncio.wait_for(complete.wait(), timeout=5)

    assert not old_memory.exists() and not old_skill.exists()
    assert recent_memory.exists()
    assert json.loads(newest_skill.read_text(encoding="utf-8"))["before"] == "Restorable skill version"
    assert memory._state(_JOURNALS_PRUNED) == clock.ms()
    assert model.calls == []


async def test_the_consolidation_of_a_full_file_runs_daily(memory, model, clock):
    memory.own(0).limit = 2200
    memory.own(0).edit_document("\n\n".join(f"Fact number {n} about the owner and their projects" for n in range(45)), None)
    assert memory.consolidation_due() is True
    model.replies.append({"actions": []})
    await memory.run_due()
    assert memory.consolidation_due() is False
    clock.advance(milliseconds=CONSOLIDATE_EVERY_MS)
    assert memory.consolidation_due() is True


async def test_clearing_the_conversation_starts_the_pass_again_from_the_first_turn(memory, history, model):
    model.replies.append({"actions": []})
    for n in range(REFLECT_AFTER_TURNS):
        add_turn(history, f"q{n}")
    await memory.reflect()
    assert memory.reflected_through() > 0
    history.clear()
    memory.forget_turns()
    assert memory.reflected_through() == 0


async def test_a_pass_that_waited_while_the_conversation_was_cleared_moves_nothing(memory, history, model):
    for n in range(REFLECT_AFTER_TURNS):
        add_turn(history, f"q{n}")

    def clear_while_waiting(**_):
        history.clear()
        memory.forget_turns()
        add_turn(history, "新的對話")
        return PLAN

    model.replies.append(clear_while_waiting)
    await memory.reflect()
    assert memory.reflected_through() == 0 and memory.own(0).read() == ""


async def test_a_pass_that_waited_while_the_memory_was_cleared_writes_nothing(rpc, memory, history, model):
    assert memory.update_memory(0, {"target": "memory", "operations": [{"action": "add", "content": "主人住在台北"}]}).ok
    for n in range(REFLECT_AFTER_TURNS):
        add_turn(history, f"q{n}")

    async def clear_while_waiting(**_):
        await rpc.call("memory.clear", {})
        return PLAN

    model.replies.append(clear_while_waiting)
    applied = await memory.reflect()
    assert applied.changed == 0 and memory.own(0).read() == ""
    assert memory.reflected_through() > 0


async def test_the_memory_logs_no_memory_and_no_turn(memory, history, model, caplog):
    for n in range(REFLECT_AFTER_TURNS):
        add_turn(history, f"秘密的問題 {n}")
    model.replies.append(PLAN)
    with caplog.at_level(logging.DEBUG):
        await memory.reflect()
        memory.snapshot(0)
        memory.search("秘密")
    assert SECRET_WORDS in memory.own(0).read()
    assert "秘密" not in caplog.text and SECRET_WORDS not in caplog.text and "烏龍" not in caplog.text


async def test_reflection_crash_before_watermark_is_safe_to_repeat(memory, history, model, monkeypatch):
    for n in range(REFLECT_AFTER_TURNS):
        add_turn(history, f"q{n}")
    set_state = memory._set_state

    def stopped(key, value):
        raise RuntimeError("core stopped")

    monkeypatch.setattr(memory, "_set_state", stopped)
    model.replies.append(PLAN)
    with pytest.raises(RuntimeError):
        await memory.reflect()
    assert SECRET_WORDS in memory.own(0).read() and memory.reflected_through() == 0
    monkeypatch.setattr(memory, "_set_state", set_state)
    model.replies.append(PLAN)
    await memory.reflect()
    assert memory.own(0).read().count(SECRET_WORDS) == 1 and memory.reflected_through() > 0


@pytest.mark.parametrize("reuse_id", [False, True])
async def test_reflection_discards_changed_source_turns(memory, history, model, reuse_id):
    add_turn(history, "An earlier turn")
    source = add_turn(history, "Withdraw this fact")

    def retract_during_request(**_):
        original = history.get(source)
        history.delete(source)
        if reuse_id:
            replacement = history.add(
                session_id=original.session_id, question="Different words", route=original.route,
                prefix=original.prefix, text=original.text, status=original.status,
                place=(source, original.created_at_ms),
            )
            assert replacement == source
        return PLAN

    model.replies.append(retract_during_request)
    await memory.reflect()
    assert memory.own(0).read() == ""
    assert memory.reflected_through() == 0
    model.replies.append({"actions": []})
    await memory.reflect()
    assert memory.reflected_through() > 0
