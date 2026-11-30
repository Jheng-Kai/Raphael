import ast
import re
from pathlib import Path

from raphael_core.agent.team import ANSWER_WORK, TEAM_TOOLS
from raphael_core.management import ACTIONS, MEMBER_ANSWERS, OWNER_ONLY

SRC = Path(__file__).resolve().parents[2] / "src" / "raphael_core"

PRESSES = re.compile(
    r"^(owner_questions\.[a-z_]+|background\.answer|agent\.confirm|computer\.reply|integrations\.(card_[a-z_]+|draft_[a-z_]+|proposal)"
    r"|messaging\.(pairing\.answer|[a-z]+\.(approve|reject))|members\.template_card_[a-z_]+|pages\.tool_call)$")
VERBS = {"answer", "confirm", "approve", "reject", "resolve", "settle", "deny", "allow", "always", "skip", "dismiss"}


def is_press(method):
    return bool(PRESSES.match(method)) or method.rsplit(".", 1)[-1] in VERBS or method.rsplit(".", 1)[-1].startswith(("card_", "draft_"))


async def test_every_rpc_that_answers_or_presses_a_question_or_a_card_is_owner_only(tmp_path):
    from raphael_core.app import App

    app = App(data_dir=tmp_path / "data", memory_dir=tmp_path / "memory", fake_llm=True)
    try:
        pressing = {method for method in app.methods() if is_press(method)}
    finally:
        await app.aclose()
    assert {"owner_questions.answer", "background.answer", "agent.confirm", "integrations.card_allow", "integrations.card_deny"} <= pressing
    assert not pressing - OWNER_ONLY.keys() - set(MEMBER_ANSWERS)


def test_no_management_tool_reaches_a_method_that_answers_or_presses_a_card():
    reaching = {item.rpc for item in ACTIONS if is_press(item.rpc)}
    assert reaching <= {"integrations.proposal"}
    assert all(is_press(name) for name in ("owner_questions.answer", "agent.confirm", "background.answer"))
    assert not is_press("agent.cancel") and not is_press("members.list")


def test_the_one_member_way_to_answer_is_named_and_is_a_team_tool():
    assert set(MEMBER_ANSWERS) == {ANSWER_WORK} and ANSWER_WORK in TEAM_TOOLS
    assert all(MEMBER_ANSWERS.values())


def test_a_member_answer_enters_the_core_in_one_place():
    named = {path.relative_to(SRC).as_posix() for path in SRC.rglob("*.py") if "answer_as_member" in path.read_text(encoding="utf-8")}
    assert named == {"background/service.py"}
    source = (SRC / "background" / "service.py").read_text(encoding="utf-8")
    assert source.count("answer_as_member(") == 2


def test_every_settling_of_a_question_names_who_settles_it():
    unnamed = []
    for path in SRC.rglob("*.py"):
        relative = path.relative_to(SRC).as_posix()
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if not (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)):
                continue
            holder, method = ast.unparse(node.func.value), node.func.attr
            about_questions = "questions" in holder or (relative == "agent/owner_questions.py" and holder == "self")
            about_permissions = relative == "background/service.py" and holder == "self" and method == "answer"
            if method in ("settle", "answer") and (about_questions or about_permissions):
                if not any(keyword.arg == "answerer" for keyword in node.keywords):
                    unnamed.append(f"{relative}:{node.lineno}")
    assert unnamed == []
