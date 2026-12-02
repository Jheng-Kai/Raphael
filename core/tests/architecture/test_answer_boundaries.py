import ast
import re
from pathlib import Path

from raphael_core.agent.team import ANSWER_WORK, TEAM_TOOLS
from raphael_core.management import ACTIONS, MEMBER_ANSWER_TOOLS, OWNER_ONLY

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
    assert not pressing - OWNER_ONLY.keys()


def test_no_management_tool_reaches_a_method_that_answers_or_presses_a_card():
    reaching = {item.rpc for item in ACTIONS if is_press(item.rpc)}
    assert reaching <= {"integrations.proposal"}
    assert all(is_press(name) for name in ("owner_questions.answer", "agent.confirm", "background.answer"))
    assert not is_press("agent.cancel") and not is_press("members.list")


def test_the_one_member_way_to_answer_is_named_and_is_a_team_tool():
    assert set(MEMBER_ANSWER_TOOLS) == {ANSWER_WORK} and ANSWER_WORK in TEAM_TOOLS
    assert all(MEMBER_ANSWER_TOOLS.values()) and not set(MEMBER_ANSWER_TOOLS) & OWNER_ONLY.keys()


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


class Uses(ast.NodeVisitor):
    def __init__(self, relative, names):
        self.relative, self.names, self.stack, self.found, self.built = relative, names, [], set(), set()

    def visit_FunctionDef(self, node):
        self.stack.append(node.name)
        self.generic_visit(node)
        self.stack.pop()

    visit_AsyncFunctionDef = visit_FunctionDef

    def visit_Name(self, node):
        if node.id in self.names and isinstance(node.ctx, ast.Load):
            self.found.add((self.relative, ".".join(self.stack) or "<module>", node.id))

    def visit_Call(self, node):
        if isinstance(node.func, ast.Name) and node.func.id == "Answerer":
            self.built.add((self.relative, ".".join(self.stack) or "<module>"))
        self.generic_visit(node)


def answerer_uses():
    found, built = set(), set()
    for path in SRC.rglob("*.py"):
        relative = path.relative_to(SRC).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"))
        imported = {alias.asname or alias.name for node in ast.walk(tree) if isinstance(node, ast.ImportFrom)
                    and (node.module or "").endswith("owner_questions") for alias in node.names}
        names = imported | ({"OWNER", "SYSTEM", "Answerer"} if relative == "agent/owner_questions.py" else set())
        visitor = Uses(relative, names & {"OWNER", "SYSTEM", "Answerer"})
        visitor.visit(tree)
        found |= visitor.found
        built |= visitor.built
    return found, built


def test_the_owner_and_the_system_are_named_only_where_the_owner_acts_or_the_core_closes_a_question_itself():
    found, built = answerer_uses()
    assert {item for item in found if item[2] == "OWNER"} == {
        ("agent/owner_questions.py", "close_for_message", "OWNER"), ("background/service.py", "_answer_owner", "OWNER"),
        ("background/service.py", "_answer", "OWNER"), ("background/service.py", "answer", "OWNER"),
        ("background/service.py", "steer", "OWNER")}
    assert {item for item in found if item[2] == "SYSTEM"} == {
        ("agent/owner_questions.py", "close_for_card", "SYSTEM"), ("agent/service.py", "sync_owner_cards", "SYSTEM"),
        ("background/service.py", "_cancel", "SYSTEM")}
    assert built == {("agent/owner_questions.py", "<module>"), ("agent/owner_questions.py", "member")}
    assert {item[:2] for item in found if item[2] == "Answerer" and item[0] != "agent/owner_questions.py"} == {
        ("background/service.py", "answer_as_member"), ("background/service.py", "answer_work")}
