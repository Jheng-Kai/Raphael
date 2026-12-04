import json
from types import SimpleNamespace

from raphael_core.agent.speaker import Speaker
from raphael_core.agent.team import SKILL_ENTRY_CHARS, roster_prompt, skill_report
from raphael_core.memory.terms import estimate_tokens

WRITER = Speaker(id=1, name="Writer", role="Writer")
SENTENCE = "Use this when the owner asks for a long, careful piece of work with many parts and wants every part checked. "


def skills(count):
    return [{"name": f"skill-{index}", "slash_name": f"skill-{index}", "plugin": "set" if index % 3 == 0 else "",
             "description": f"First line of skill {index}. " + SENTENCE * 2} for index in range(count)]


def team(listed, uses=None):
    return SimpleNamespace(roster=lambda: [], enabled_skill_summaries=lambda member_id: listed,
                           skill_uses=lambda member_id: uses or {})


def block(prompt):
    return prompt.split("Enabled skills", 1)[1]


def listing(prompt):
    return json.loads(block(prompt).split("\n")[1])


def described(listed):
    return [item["name"] for item in listed if "description" in item]


def test_a_skill_is_listed_by_its_name_and_its_whole_description():
    listed = listing(roster_prompt(team(skills(3)), WRITER, "en"))
    assert [item["name"] for item in listed] == ["skill-0", "skill-1", "skill-2"]
    assert [item["description"] for item in listed] == [" ".join(skill["description"].split()) for skill in skills(3)]
    assert listed[0]["plugin"] == "set" and "plugin" not in listed[1]


def test_a_long_description_is_cut_at_the_entry_cap():
    long = [{"name": "a", "slash_name": "a", "description": "words" * 600}]
    (item,) = listing(roster_prompt(team(long), WRITER, "en"))
    assert len(item["description"]) == SKILL_ENTRY_CHARS and item["description"].endswith("…")


def test_past_one_percent_of_the_window_every_name_stays_and_the_least_used_lose_their_descriptions_first():
    uses = {"skill-5": 9, "skill-60": 3}
    listed = listing(roster_prompt(team(skills(99), uses), WRITER, "en", window=200_000))
    assert [item["name"] for item in listed] == [f"skill-{index}" for index in range(99)]
    kept = described(listed)
    assert "skill-5" in kept and "skill-60" in kept and len(kept) < 99
    unused = [name for name in kept if name not in uses]
    assert unused == [f"skill-{index}" for index in range(len(unused) + 1) if index != 5][:len(unused)]
    assert sum(estimate_tokens(json.dumps(item, ensure_ascii=False)) for item in listed) <= 2_000


def test_a_larger_window_keeps_every_description_the_smaller_one_dropped():
    small = described(listing(roster_prompt(team(skills(99)), WRITER, "en", window=200_000)))
    large = described(listing(roster_prompt(team(skills(99)), WRITER, "en", window=1_000_000)))
    assert len(small) < len(large) == 99


def test_a_run_that_stages_its_skills_natively_does_not_list_them_a_second_time():
    prompt = roster_prompt(team(skills(99)), WRITER, "en", native_skills=True)
    assert "skill-0" not in prompt and "First line" not in prompt
    assert "listed by the Skill tool" in prompt
    assert "Skill tool" not in roster_prompt(team([]), WRITER, "en", native_skills=True)

def test_the_skill_report_gives_each_skills_listing_cost_and_uses_and_who_lost_the_description():
    uses = {"skill-5": 9, "skill-60": 3}
    listed = listing(roster_prompt(team(skills(99), uses), WRITER, "en", window=200_000))
    report = skill_report(skills(99), uses, 200_000)
    assert report["budget"] == 2_000 and report["tokens"] == sum(row["tokens"] for row in report["skills"]) <= 2_000
    rows = {row["name"]: row for row in report["skills"]}
    assert sorted(name for name, row in rows.items() if row["described"]) == sorted(described(listed))
    assert rows["skill-5"]["uses"] == 9 and rows["skill-1"]["uses"] == 0 and rows["skill-0"]["plugin"] == "set"
    assert [row["tokens"] for row in report["skills"]] == sorted((row["tokens"] for row in report["skills"]), reverse=True)
