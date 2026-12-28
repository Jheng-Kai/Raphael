import json

import pytest

from harness_kit import cli_send

from raphael_core.members.skill_library import SHARED
from raphael_core.memory.tool_events import record

from .test_narration import chat, typed
from .test_service import make_rig  # noqa: F401

REVIEW = "---\nname: code-review\ndescription: Review code\n---\nRead every changed line."


async def members_for(rig, tmp_path, *texts):
    from raphael_core.members.service import MembersService

    members = MembersService(rig.conn, tmp_path, background=rig.service._background)
    rig.service._team = members
    for text in texts:
        await members._packages_import({"text": text})
    return members


def answer(text):
    return chat(json.dumps({"prefix": "Answer", "text": text, "detail": ""}))


async def test_an_owner_slash_call_and_a_model_read_both_count_as_uses_of_the_skill(make_rig, client, tmp_path):
    rig = make_rig()
    members = await members_for(rig, tmp_path, REVIEW)
    client.chats = [answer("Reviewed.")]
    await typed(rig, "/code-review the synthetic change")
    [turn] = await rig.turns()
    assert members.skill_uses(0) == {"code-review": 1}
    record(rig.conn, turn["id"], "call-1", "skill_read", {"name": "code-review"}, {"text": "Read every changed line."}, ok=True)
    record(rig.conn, turn["id"], "call-2", "skill_read", {"name": "code-review", "reference": "notes.md"}, {"text": "x"}, ok=True)
    record(rig.conn, turn["id"], "call-3", "skill_read", {"name": "missing"}, None, ok=False, kind="not_found")
    assert members.skill_uses(0) == {"code-review": 2}


async def test_the_skills_list_reports_each_skills_listing_cost_and_uses_for_the_member(make_rig, client, tmp_path):
    rig = make_rig()
    members = await members_for(rig, tmp_path, REVIEW, "---\nname: release\ndescription: Ship a version\n---\nTag it.")
    client.chats = [answer("Reviewed.")]
    await typed(rig, "/code-review the synthetic change")
    report = (await members._skills_list({"member_id": 0, "report": True}))["report"]
    assert {row["name"]: (row["uses"], row["described"]) for row in report["skills"]} == {"code-review": (1, True), "release": (0, True)}
    assert 0 < report["tokens"] <= report["budget"]


RELEASE ="---\nname: release\ndescription: Ship a version\n---\nTag the build, then publish the notes."


def sent(client):
    return json.dumps(client.chat_calls[-1]["messages"], ensure_ascii=False)


async def test_a_skill_loaded_in_an_earlier_turn_stays_in_that_turn_for_the_next_ones(make_rig, client, tmp_path):
    rig = make_rig()
    await members_for(rig, tmp_path, REVIEW)
    client.chats = [answer("Reviewed."), answer("Nothing else.")]
    await typed(rig, "/code-review the synthetic change")
    await typed(rig, "Anything else?")
    later = sent(client)
    assert later.count("Read every changed line.") == 1
    assert later.index("the synthetic change") < later.index("Read every changed line.") < later.index("Anything else?")


async def test_after_a_fold_the_latest_skills_come_back_after_the_summary_and_a_deleted_one_does_not(make_rig, client, tmp_path):
    rig = make_rig()
    members = await members_for(rig, tmp_path, REVIEW, RELEASE)
    client.chats = [answer("Hello."), answer("Hi."), answer("Reviewed."), answer("Released."), answer("Done."), answer("Done.")]
    for text in ("Hello", "Hi", "/code-review the synthetic change", "/release version two"):
        await typed(rig, text)
    turns = await rig.turns()
    rig.service._conversation_of(0)._save("Earlier: a review and a release.", max(turn["id"] for turn in turns))
    await typed(rig, "What happened?")
    after = sent(client)
    summary, again = after.index("Earlier: a review and a release."), after.index("Skills used earlier")
    assert summary < again < after.index("Tag the build") < after.index("Read every changed line.") < after.index("What happened?")
    review = next(skill for skill in members.capabilities.skills(0) if skill["name"] == "code-review")
    members.capabilities.delete_skill(SHARED, review["id"])
    await typed(rig, "And now?")
    assert "Tag the build" in sent(client) and "Read every changed line." not in sent(client)


async def test_a_fold_restores_an_explicit_owner_only_skill_with_its_arguments(make_rig, client, tmp_path):
    rig = make_rig()
    members = await members_for(rig, tmp_path, "---\nname: review\ndescription: Check work\ndisable-model-invocation: true\n---\nCheck $ARGUMENTS carefully.")
    client.chats = [answer("Hi."), answer("Ready."), answer("Reviewed."), answer("Done.")]
    for text in ("Hello", "Ready?", "/review the release"):
        await typed(rig, text)
    rig.service._conversation_of(0)._save("Work reviewed.", max(turn["id"] for turn in await rig.turns()))
    await typed(rig, "What happened?")
    prompt = sent(client)
    assert prompt.index("Work reviewed.") < prompt.index("Skills used earlier") < prompt.index("Check the release carefully.")
    assert await members.skill_read_async(0, "review") is None


def test_a_skill_loaded_again_with_the_same_text_is_named_and_not_repeated():
    from raphael_core.agent.answers import history_blocks
    from raphael_core.agent.history import Turn

    turns = [Turn(id=n, created_at_ms=0, session_id="s", question=f"question {n}", route="chat", prefix="", text="Done.",
                  detail=None, status="done", skills=[("review", "REVIEW-RULES")]) for n in (1, 2)]
    shown = "\n".join(history_blocks("", turns))
    assert shown.count("REVIEW-RULES") == 1 and "Skill review was loaded again in this turn" in shown

def test_a_skill_attached_after_the_summary_keeps_each_turn_beside_its_saved_chatgpt_input():
    import sqlite3
    from types import SimpleNamespace

    from raphael_core.agent.answers import history_blocks
    from raphael_core.agent.history import Turn
    from raphael_core.agent.service import AgentService

    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE agent_turns (id INTEGER PRIMARY KEY, status TEXT, plan_input TEXT)")
    conn.execute("INSERT INTO agent_turns VALUES (1, 'done', 'SAVED-INPUT-1')")
    turns = [Turn(id=1, created_at_ms=0, session_id="s", question="question 1", route="chat", prefix="", text="Done.",
                  detail=None, status="done")]
    history = history_blocks("A summary.", turns, [("review", "REVIEW-RULES")])
    context = SimpleNamespace(turns=turns, summary="A summary.")
    loop = SimpleNamespace(context_window=200_000, system="", tools=[])
    parts = AgentService._plan_history(SimpleNamespace(_conn=conn), context, history, loop, "question 2")
    assert parts == [history[0], history[1], "SAVED-INPUT-1", history[2]]


@pytest.mark.parametrize("brain", ["claude", "gemini"])
async def test_a_cli_fold_restores_only_used_skills_newest_first_once(make_rig, tmp_path, monkeypatch, brain):
    from raphael_core.agent.cli.discovery import CliBrains
    from raphael_core.agent.cli.drivers import Event

    model = f"cli:{brain}:deep"
    brains = CliBrains(home=tmp_path, environ={}, commands={brain: ["synthetic"]})
    monkeypatch.setattr(brains, "available", lambda *args, **kwargs: True)
    brains._models[brain] = [{"id": model}]
    rig = make_rig(cli_brains=brains)
    await members_for(rig, tmp_path / "state", REVIEW, RELEASE + "\n" + "x" * 21_000 + "CUT-HERE",
                      "---\nname: unused\ndescription: Unused\n---\nUNUSED-DOCUMENT")
    rig.settings.set("agent_model", model)
    calls = []

    class Driver:
        def __init__(self, *args, **kwargs):
            pass

        async def run(self, **kwargs):
            calls.append(kwargs)
            yield Event("session", "session")
            if brain == "claude" and len(calls) == 2:
                yield Event("compacted")
            await cli_send(kwargs, "Done.")
            yield Event("final", "Private.")

        async def interrupt(self):
            pass

    monkeypatch.setattr("raphael_core.agent.cli.loop.Driver", Driver)
    await typed(rig, "/code-review check this")
    await typed(rig, "/release version two")
    if brain == "gemini":
        sessions = rig.service._cli_sessions
        state = sessions.get_context(0, model, "session")
        sessions.put_context(0, model, "session", {**state, "tokens": 180_000, "window": 200_000})
    await typed(rig, "Continue the work.")
    latest = calls[-1]["user"]
    assert "Skills used earlier" in latest
    assert latest.index("Tag the build") < latest.index("Read every changed line.")
    assert "CUT-HERE" not in latest and "UNUSED-DOCUMENT" not in latest
    assert latest.count("Read every changed line.") == 1
    await typed(rig, "Any further work?")
    assert "Skills used earlier" not in calls[-1]["user"]


async def test_a_reset_keeps_the_recent_skill_that_fits_a_small_window(monkeypatch, tmp_path):
    from raphael_core.agent.cli.drivers import Event

    from .test_cli_recovery import recovery_rig

    async def restore():
        return [("recent", "REVIEW-THE-CHANGE"), ("older", "OLD-DOCUMENT " * 1_000)]

    async def play(loop, attempt):
        yield Event("session", "new-session")
        yield Event("final", "Done.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="gemini", restore_skills=restore,
                       resume_user="Continue.", turn_id=2)
    sessions = rig.loop.sessions
    sessions.put(5, rig.loop.model, "previous-session", 7)
    sessions.put_context(5, rig.loop.model, "previous-session", {"turn": 1, "tokens": 4_000, "window": 4_000}, 7)
    assert (await rig.loop.run()).final == "Done."
    [call] = rig.calls
    assert "REVIEW-THE-CHANGE" in call["user"] and "OLD-DOCUMENT" not in call["user"]


async def test_codex_receives_used_skills_during_the_turn_it_compacts(monkeypatch, tmp_path):
    import asyncio
    from raphael_core.agent.cli.drivers import Event
    from .test_cli_recovery import recovery_rig

    delivered = asyncio.Event()
    steers = []

    async def steer(driver, text):
        steers.append(text)
        delivered.set()
        return True

    async def restore():
        return [("review", "CHECK-EVERY-LINE")]

    async def play(loop, attempt):
        yield Event("session", "native")
        yield Event("turn", "current")
        yield Event("compacted")
        await asyncio.wait_for(delivered.wait(), 1)
        yield Event("final", "Done.")

    rig = recovery_rig(monkeypatch, tmp_path, play, restore_skills=restore, resume_user="Continue.", turn_id=2)
    monkeypatch.setattr("raphael_core.agent.cli.loop.Driver.steer", steer, raising=False)
    assert (await rig.loop.run()).final == "Done."
    assert len(steers) == 1 and "CHECK-EVERY-LINE" in steers[0]
    assert not rig.loop.sessions.get_context(5, rig.loop.model, "native", 7).get("restore_skills")
