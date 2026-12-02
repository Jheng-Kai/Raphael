import json
from types import SimpleNamespace

from raphael_core.agent.speaker import Speaker
from raphael_core.agent.team import SKILL_LINE_CHARS, roster_prompt

WRITER = Speaker(id=1, name="Writer", role="Writer")
SENTENCE = "Use this when the owner asks for a long, careful piece of work with many parts and wants every part checked. "


def skills(count):
    return [{"name": f"skill-{index}", "slash_name": f"skill-{index}", "plugin": "set" if index % 3 == 0 else "",
             "description": f"First line of skill {index}.\n" + SENTENCE * 2} for index in range(count)]


def team(listed):
    return SimpleNamespace(roster=lambda: [], enabled_skill_summaries=lambda member_id: listed)


def block(prompt):
    return prompt.split("Enabled skills", 1)[1]


def test_a_skill_is_listed_by_its_name_and_the_first_line_of_its_description():
    prompt = roster_prompt(team(skills(3)), WRITER, "en")
    listed = json.loads(block(prompt).split("\n")[1])
    assert [item["name"] for item in listed] == ["skill-0", "skill-1", "skill-2"]
    assert [item["description"] for item in listed] == [f"First line of skill {index}." for index in range(3)]
    assert listed[0]["plugin"] == "set" and "plugin" not in listed[1]


def test_a_long_first_line_is_cut_to_the_line_length():
    long = [{"name": "a", "slash_name": "a", "description": "word " * 200}]
    (item,) = json.loads(block(roster_prompt(team(long), WRITER, "en")).split("\n")[1])
    assert len(item["description"]) == SKILL_LINE_CHARS and item["description"].endswith("…")


def test_ninety_nine_skills_stay_far_below_their_full_descriptions():
    everything = skills(99)
    full = len(json.dumps([{"name": s["name"], "description": s["description"]} for s in everything]))
    shown = len(block(roster_prompt(team(everything), WRITER, "en")))
    assert shown < full // 2 and shown < 9_000


def test_a_run_that_stages_its_skills_natively_does_not_list_them_a_second_time():
    prompt = roster_prompt(team(skills(99)), WRITER, "en", native_skills=True)
    assert "skill-0" not in prompt and "First line" not in prompt
    assert "listed by the Skill tool" in prompt
    assert "Skill tool" not in roster_prompt(team([]), WRITER, "en", native_skills=True)
