import ast
from pathlib import Path

import pytest

SRC = Path(__file__).resolve().parents[2] / "src/raphael_core"
PARSERS = {
    "agent/answers.py", "agent/card_context.py", "agent/cli/models.py", "agent/data_floor.py",
    "agent/owner_questions.py", "background/final.py", "background/handback.py",
    "brain/openrouter.py", "brain/reasoning.py", "computer/syntax.py", "evaluate/cleanup_compare.py", "evaluate/guardian.py",
    "evaluate/guardian_driver.py", "failures.py", "members/routine_tools.py", "memory/scan.py", "native_journeys.py",
    "worker/argument_shapes.py", "worker/stall_guards.py",
}
PROSE = {"owner_text", "owner_message", "user_text", "user_message", "question", "utterance", "prompt", "routine_prompt",
         "report", "report_text", "full_report", "answer", "reply", "said", "done_when", "note"}
MATCHERS = {"search", "match", "fullmatch", "findall", "finditer", "sub", "subn", "split"}
TRANSFORMS = {"lower", "casefold", "upper", "strip", "lstrip", "rstrip", "split", "splitlines", "join",
              "normalize", "normalized", "str"}


def word_table_checks(tree):
    tables = {target.id for node in tree.body if isinstance(node, ast.Assign)
              for target in node.targets if isinstance(target, ast.Name)
              and isinstance(node.value, (ast.List, ast.Tuple, ast.Set, ast.Dict))
              and any(isinstance(v, ast.Constant) and isinstance(v.value, str) for v in ast.walk(node.value))}
    for function in ast.walk(tree):
        if not isinstance(function, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        inputs = {a.arg for a in function.args.args if a.arg in {"text", "words", "message", "utterance", "owner_text", "user_text"}}
        if not inputs:
            continue
        labels = tables.copy()
        def uses(value, sources):
            return any(isinstance(node, ast.Name) and node.id in sources for node in ast.walk(value))
        for node in sorted(ast.walk(function), key=lambda n: getattr(n, "lineno", 0)):
            if isinstance(node, ast.Assign) and not isinstance(node.value, ast.Await):
                for sources in (inputs, labels):
                    if uses(node.value, sources):
                        sources.update(t.id for t in node.targets if isinstance(t, ast.Name))
            if isinstance(node, ast.Compare) and isinstance(node.ops[0], (ast.In, ast.NotIn, ast.Eq, ast.NotEq)):
                right = node.comparators[0]
                if uses(node.left, inputs) and uses(right, labels) or uses(right, inputs) and uses(node.left, labels):
                    yield function.name, node.lineno


def test_a_translated_word_table_cannot_decide_consent():
    tree = ast.parse("""FORMS = {"en": "one|two"}
def affirmative(text, language):
    word = normalize(text.strip())
    answers = (*FORMS[language].split("|"),)
    return word.lower() in answers""")
    assert list(word_table_checks(tree)) == [("affirmative", 5)]


def violations(tree):
    regex = {"re"} | {item.asname for node in ast.walk(tree) if isinstance(node, ast.Import)
                      for item in node.names if item.name == "re" and item.asname}
    imports = {item.asname or item.name: item.name for node in ast.walk(tree) if isinstance(node, ast.ImportFrom)
               and node.module == "re" for item in node.names}
    tables = {target.id for node in tree.body if isinstance(node, ast.Assign)
              and isinstance(node.value, (ast.List, ast.Tuple, ast.Dict, ast.Set)) for target in node.targets if isinstance(target, ast.Name)}
    for function in ast.walk(tree):
        if not isinstance(function, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        names = PROSE.copy()
        local_tables = tables.copy()
        mappings = {node.value.id for node in ast.walk(function) if isinstance(node, ast.Subscript)
                    and isinstance(node.value, ast.Name) and isinstance(getattr(node.slice, "value", None), str)}
        mappings.update(node.func.value.id for node in ast.walk(function) if isinstance(node, ast.Call)
                    and isinstance(node.func, ast.Attribute) and node.func.attr == "get" and isinstance(node.func.value, ast.Name))
        if (any(arg.arg == "text" for arg in function.args.args) and set(function.name.split("_")) &
                {"ask", "asks", "intent", "request", "owner", "route", "reply", "report", "team", "deliverable",
                 "command", "stalled", "decide", "meaning", "classify", "detect", "expected", "wants"}):
            names.add("text")

        def prose(value):
            if isinstance(value, ast.Name):
                return value.id in names
            if isinstance(value, ast.Attribute):
                return value.attr in PROSE or value.attr == "text" and getattr(value.value, "id", "") in {"ask", "turn", "task", "reply"}
            if isinstance(value, ast.Subscript):
                return getattr(value.slice, "value", None) in PROSE or prose(value.value)
            if isinstance(value, ast.Call):
                method = getattr(value.func, "attr", getattr(value.func, "id", ""))
                if method == "get" and value.args:
                    return getattr(value.args[0], "value", None) in PROSE
                if method in TRANSFORMS:
                    return prose(getattr(value.func, "value", None)) or any(map(prose, value.args))
            return isinstance(value, (ast.BoolOp, ast.BinOp, ast.IfExp)) and any(map(prose, ast.iter_child_nodes(value)))

        for node in ast.walk(function):
            if isinstance(node, ast.Assign):
                assigned = {target.id for target in node.targets if isinstance(target, ast.Name)}
                if prose(node.value):
                    names.update(assigned)
                if isinstance(node.value, (ast.List, ast.Tuple, ast.Dict, ast.Set)):
                    local_tables.update(assigned)
            if isinstance(node, (ast.For, ast.comprehension)) and isinstance(node.target, ast.Name) and prose(node.iter):
                names.add(node.target.id)
            if isinstance(node, ast.Call) and node.args:
                method = getattr(node.func, "attr", imports.get(getattr(node.func, "id", "")))
                receiver = getattr(node.func, "value", None)
                if method in {"startswith", "endswith"} and prose(receiver):
                    prefix = node.args[0]
                    if isinstance(prefix, ast.Constant) and prefix.value in ("/", "cli:"):
                        continue
                    if isinstance(prefix, (ast.Tuple, ast.List, ast.Name, ast.Constant)):
                        yield function.name, node.lineno
                if method in MATCHERS and not (isinstance(receiver, ast.Attribute) and receiver.attr == "services"):
                    if getattr(receiver, "id", "") == "_WIDE" and function.name == "written_length":
                        continue
                    direct = receiver is None or getattr(receiver, "id", "") in regex
                    index = (2 if method in {"sub", "subn"} else 1) if direct else 0
                    if method == "split" and not direct and not getattr(receiver, "id", "").isupper():
                        continue
                    if len(node.args) > index and prose(node.args[index]):
                        yield function.name, node.lineno
            if isinstance(node, ast.Compare) and isinstance(node.ops[0], (ast.In, ast.NotIn)):
                left, right = node.left, node.comparators[0]
                table = getattr(right, "id", "")
                if prose(left) and (isinstance(right, (ast.Tuple, ast.Set, ast.List, ast.Dict)) or table in local_tables or table.isupper()):
                    yield function.name, node.lineno
                if isinstance(left, ast.Constant) and (getattr(right, "id", "") in mappings or left.value == 'tool="find_tools"'):
                    continue
                if prose(right) and isinstance(left, (ast.Name, ast.Constant)):
                    yield function.name, node.lineno


@pytest.mark.parametrize("expression", [
    "re.search('word', ask.text)", "RULE.match(routine.prompt)", "any(word in report.casefold() for word in WORDS)",
    "question.lower().startswith(('one', 'two'))", "answer.strip() in WORDS", "re.compile('word').search(turn.text)",
    "any(term in task.done_when for term in terms)", "re.sub('word', '', owner_text)",
    "re.search('word', text.casefold())", "re.match('word', reply.text)",
    "rx.fullmatch('word', owner_message)", "words in routine.prompt.lower()",
    "findall('word', args['prompt'])",
])
def test_prose_checks_are_rejected(expression):
    tree = ast.parse(f"import re as rx\nfrom re import findall\ndef decide(text):\n    return {expression}")
    assert list(violations(tree)) == [("decide", 4)]


def test_intent_comes_from_structured_fields():
    found = []
    for path in sorted(SRC.rglob("*.py")):
        name = path.relative_to(SRC).as_posix()
        if name.startswith("agent/"):
            found.extend(f"{name}:{line} {function}" for function, line in word_table_checks(ast.parse(path.read_bytes())))
        if name not in PARSERS:
            found.extend(f"{name}:{line} {function}" for function, line in violations(ast.parse(path.read_bytes())))
    assert not found, "\n".join(found)
