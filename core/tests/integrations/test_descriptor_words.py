import pytest

from raphael_core.integrations.config import tool_record
from raphael_core.integrations.descriptor import DescriptorChange, descriptor_question, held_words
from raphael_core.ui_languages import LANGUAGES

CHANGES = ("description_changed", "inputs_changed", "traits_changed")


def said(language, what):
    tool = tool_record("look", "Look something up.", {"type": "object"})
    flags = {name: name == what for name in CHANGES}
    asked = descriptor_question(language, "Notes", DescriptorChange(tool, False, **flags), "Allow it?")
    lead, described, change, ask = asked.splitlines()
    return change


@pytest.mark.parametrize("language", LANGUAGES)
def test_every_language_says_what_changed_in_its_own_words(language):
    lines = [said(language, what) for what in CHANGES]
    assert len(set(lines)) == 3
    if language != "en":
        assert all(line != said("en", what) for line, what in zip(lines, CHANGES))


@pytest.mark.parametrize("language", LANGUAGES)
def test_every_language_tells_a_held_call_with_the_app_and_the_tool(language):
    for managed in (False, True):
        words = held_words(language, "Notes", "look", managed=managed)
        assert "Notes" in words and "look" in words
    assert held_words(language, "Notes", "look") != held_words(language, "Notes", "look", managed=True)
