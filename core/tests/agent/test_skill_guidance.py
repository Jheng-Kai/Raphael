from types import SimpleNamespace

from raphael_core.agent import persona
from raphael_core.agent.speaker import Speaker
from raphael_core.agent.team import SKILL_MANAGE, SKILL_READ, SKILLS_LIST, _definition, team_tools_for
from raphael_core.memory.doctrine import SKILL_DOCTRINE

WRITER = Speaker(id=1, name="Writer", role="Writer")


def test_skill_tools_are_available_even_without_enabled_skills():
    assert {SKILL_MANAGE, SKILL_READ, SKILLS_LIST} <= set(team_tools_for(SimpleNamespace(), WRITER))
    assert team_tools_for(None, WRITER) == []


def test_the_tool_says_patch_is_preferred_and_lessons_not_logs():
    description = _definition(SKILL_MANAGE)["description"]
    for phrase in ("Patching an existing skill is preferred", "write lessons, not logs", "Unless the owner asked for a skill",
                   "never for routine or one-off work", "second new one within a day"):
        assert phrase in description


def test_the_persona_carries_the_skill_line_beside_the_memory_doctrine():
    flat = " ".join(SKILL_DOCTRINE.split())
    for phrase in ("offer to save it as a skill rather than writing one unasked", "never write a skill for routine work",
                   "patch that skill (do not add a second one)", "changed only through their own tools",
                   "corrects a fact that your own instructions state", "propose the fix to your own instructions"):
        assert phrase in flat
    assert SKILL_DOCTRINE in persona._MEMORY_EDITS and persona.MEMORY_DOCTRINE in persona._MEMORY_EDITS
    assert SKILL_DOCTRINE in persona.cli_system_prompt(name="Writer", role="Writer", memory=True)
    assert SKILL_DOCTRINE in persona._MEMORY_RULES
