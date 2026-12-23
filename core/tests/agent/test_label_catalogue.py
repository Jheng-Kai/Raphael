import ast
from collections import Counter
from pathlib import Path

import pytest

from raphael_core.agent.actions import _OWN_TOOLS, _WORDS, sentence
from raphael_core.agent.cli.loop import _FILE_CHANGE
from raphael_core.messaging.words import question_text
from raphael_core.ui_languages import LANGUAGES
from raphael_core.ui_words import NEW_LANGUAGES

CALLS = {
    "read": ("read_file", {"path": "a/note.md"}, None),
    "write": ("write_file", {"path": "a/note.md"}, None),
    "edit": ("edit_file", {"path": "a/note.md"}, None),
    "search": ("web_search", {"query": "orchard"}, None),
    "page": ("web_read", {"url": "https://example.com/x"}, None),
    "command": ("local_exec", {"command": "npm test"}, None),
    "computer_command": ("vm_exec", {"command": "ls"}, "computer"),
    "job": ("local_job", {}, None),
    "ask": ("ask_member", {"member": "Sample"}, None),
    "routine": ("routine_update", {"title": "Daily"}, None),
    "click": ("computer__click", {}, "computer"),
    "type": ("computer__type", {}, "computer"),
    "computer": ("computer__screenshot", {}, "computer"),
    "use": ("some_tool", {}, None),
    "view": ("NOTION_GET_PAGE", {}, "composio"),
    "create": ("NOTION_CREATE_PAGE", {}, "composio"),
    "update": ("NOTION_UPDATE_PAGE", {}, "composio"),
    "delete": ("NOTION_DELETE_PAGE", {}, "composio"),
    "send": ("GMAIL_SEND_EMAIL", {}, "composio"),
    "private": ("computer_login", {}, None),
}


def test_the_calls_below_make_every_kind_of_action_label():
    reached = {kind: sentence(tool, args, "en", server=server) for kind, (tool, args, server) in CALLS.items()}
    assert set(CALLS) == set(_WORDS["en"])
    assert all(present and past for present, past in reached.values())
    assert len(set(reached.values())) == len(CALLS), "two kinds say the same thing"


@pytest.mark.parametrize("language", LANGUAGES)
@pytest.mark.parametrize("kind", CALLS)
def test_an_action_label_is_said_in_every_language_and_never_raises(kind, language):
    tool, args, server = CALLS[kind]
    present, past = sentence(tool, args, language, server=server)
    assert present.strip() and past.strip() and "{" not in present + past
    if language in NEW_LANGUAGES:
        assert (present, past) != sentence(tool, args, "en", server=server), (kind, language)


@pytest.mark.parametrize("language", LANGUAGES)
@pytest.mark.parametrize("tool", _OWN_TOOLS)
def test_a_look_up_says_what_is_looked_at_in_every_language(tool, language):
    said = sentence(f"mcp__raphael__{tool}", {"query": "Sample private words"}, language)
    assert said == sentence(tool, {}, language) and said != sentence("some_tool", {}, language)
    assert all(said) and "Sample" not in "".join(said)
    if language in NEW_LANGUAGES:
        assert not set(said) & set(sentence(tool, {}, "en")), (tool, language)


@pytest.mark.parametrize("language", LANGUAGES)
def test_the_line_when_a_cli_changed_a_file_is_in_every_language(language):
    line = _FILE_CHANGE[language]
    assert line.strip() and (language not in NEW_LANGUAGES or line != _FILE_CHANGE["en"])


@pytest.mark.parametrize("language", NEW_LANGUAGES)
def test_a_question_card_written_for_a_chat_is_not_english_in_another_language(language):
    card = {"question": "Which day?", "options": ["Mon", "Tue"], "multiple": True, "skip": True, "free_text": True}
    english = question_text("en", card)
    written = question_text(language, card)
    lines = written.splitlines()
    assert written != english and lines[0] == "Which day?" and lines[2:4] == ["A. Mon", "B. Tue"]
    for english_line, line in zip(english.splitlines()[5:], lines[5:], strict=True):
        assert line != english_line
    assert question_text(language, {**card, "multiple": False}).splitlines()[5] != question_text("en", {**card, "multiple": False}).splitlines()[5]


NOT_OWNER_COPY = {
    "agent/persona.py": 4,
    "brain/raphael_split.py": 1,
    "brain/cleanup.py": 1, "brain/cloud_stt.py": 1, "device/stt.py": 1,
    "computer/vm_tools.py": 3,
    "conversation_language.py": 1,
    "management_words.py": 1,
    "sign_in_page.py": 1,
}


def test_a_table_of_words_for_some_languages_goes_through_the_catalogue():
    root = Path(__file__).resolve().parents[2] / "src/raphael_core"
    unwrapped: Counter = Counter()
    for file in sorted(root.rglob("*.py")):
        if file.name.endswith("_data.py"):
            continue
        tree = ast.parse(file.read_text(encoding="utf-8-sig"))
        parents = {child: node for node in ast.walk(tree) for child in ast.iter_child_nodes(node)}
        named = {call.args[0].id for call in ast.walk(tree)
                 if isinstance(call, ast.Call) and getattr(call.func, "id", getattr(call.func, "attr", "")) == "with_ui_words"
                 and call.args and isinstance(call.args[0], ast.Name)}
        for node in ast.walk(tree):
            if not isinstance(node, ast.Dict):
                continue
            keys = {key.value for key in node.keys if isinstance(key, ast.Constant) and isinstance(key.value, str)}
            if len(keys & {"zh-TW", "en", "ja", "zh-CN", "ko"}) < 2 or not keys & {"zh-TW", "en", "ja"} or len(keys & set(LANGUAGES)) >= len(LANGUAGES):
                continue
            parent, caught = node, False
            while parent in parents and not caught:
                parent = parents[parent]
                caught = (isinstance(parent, ast.Call) and getattr(parent.func, "id", getattr(parent.func, "attr", "")) == "with_ui_words"
                          or isinstance(parent, ast.Assign) and any(isinstance(target, ast.Name) and target.id in named for target in parent.targets)
                          or isinstance(parent, ast.AnnAssign) and isinstance(parent.target, ast.Name) and parent.target.id in named)
            if not caught:
                unwrapped[file.relative_to(root).as_posix()] += 1
    assert dict(unwrapped) == NOT_OWNER_COPY
