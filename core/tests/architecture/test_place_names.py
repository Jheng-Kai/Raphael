import ast
import re
from pathlib import Path

from raphael_core.agent.capabilities import SHARED_CAPABILITIES
from raphael_core.agent.service import _HARNESS_NOTES
from raphael_core.agent.team_admin import DELEGATED_MANAGEMENT_GUIDANCE
from raphael_core.computer.host_computer import WORDS
from raphael_core.computer.local_tools import NO_CARD

CORE = Path(__file__).resolve().parents[2]
SRC = CORE / "src" / "raphael_core"
SNAPSHOTS = CORE / "tests" / "fixtures" / "prompt-snapshots"
NO_SUCH_PLACE = re.compile(r"(?:private|separate)[\s_-]+(?:chat|conversation)|owner-private", re.IGNORECASE)


def texts(path):
    return [node.value for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
            if isinstance(node, ast.Constant) and isinstance(node.value, str)]


def test_no_text_of_the_core_names_a_private_chat():
    found = {f"{path.relative_to(SRC)}: {match.group()}" for path in SRC.rglob("*.py") if "evaluate" not in path.parts
             for text in texts(path) for match in [NO_SUCH_PLACE.search(text)] if match}
    assert not found


def test_no_prompt_names_a_private_chat_and_each_says_where_the_owner_talks():
    prompts = {path.name: path.read_text(encoding="utf-8") for path in SNAPSHOTS.iterdir()}
    assert prompts and not [name for name, text in prompts.items() if NO_SUCH_PLACE.search(text)]
    place = SHARED_CAPABILITIES.splitlines()[1]
    assert all(words in place for words in ("one conversation with each speaker", "side chats (/btw)", "group rooms", "and no other"))
    assert all(place in text for name, text in prompts.items() if name.startswith("owner-turn-"))


def test_a_refusal_that_sends_the_owner_to_a_member_says_where_its_conversation_is():
    for refusal in (DELEGATED_MANAGEMENT_GUIDANCE, _HARNESS_NOTES["management_conversation_only"], _HARNESS_NOTES["own_conversation_only"],
                    WORDS["own_conversation_required"], NO_CARD):
        assert "your own conversation" in refusal or "your conversation" in refusal
        assert "(your name in the sidebar)" in refusal
