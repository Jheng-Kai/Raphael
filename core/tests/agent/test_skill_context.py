import json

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
