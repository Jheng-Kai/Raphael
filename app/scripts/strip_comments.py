import ast
import io
import json
import re
import sys
import tokenize

DIRECTIVE = re.compile(r"#\s*(?:noqa\b|type:|pragma:|fmt:|pyright:|mypy:|ruff:|isort:|pylint:|nosec\b)")
DIRECTIVE_PART = re.compile(
    r"#\s*(?:noqa(?::\s*[A-Z]+[0-9]+(?:\s*,\s*[A-Z]+[0-9]+)*)?|type:\s*ignore(?:\[[^\]]*\])?|fmt:\s*(?:off|on|skip)"
    r"|isort:\s*(?:skip_file|skip|off|on)|pragma:\s*no\s+cover)"
)
ENCODING = re.compile(r"^[ \t\f]*#.*?coding[:=][ \t]*[-\w.]+")
NOTICE = re.compile(r"Adapted from [\w.-]+/[\w.-]+(?: and [\w.-]+/[\w.-]+)* \([\w .+-]+\)\.")
TOOL_DECORATORS = {"tool", "prompt", "resource"}
OPENERS = (":", "(", "[", "{")
CLOSERS = (")", "]", "}")


def kept_comment(text, row, line):
    if row == 1 and text.startswith("#!"):
        return True
    if row <= 2 and ENCODING.match(line):
        return True
    return DIRECTIVE.match(text) is not None or NOTICE.fullmatch(text.lstrip("#").strip()) is not None


def notices(statement):
    return [line.strip() for line in statement.value.value.splitlines() if NOTICE.fullmatch(line.strip())]


def is_string_statement(node):
    return isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant) and isinstance(node.value.value, str)


def read_at_run_time(tree):
    kept = set()
    if tree.body and is_string_statement(tree.body[0]):
        if any(isinstance(node, ast.Name) and node.id == "__doc__" for node in ast.walk(tree)):
            kept.add(id(tree.body[0]))
    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) or not node.body or not is_string_statement(node.body[0]):
            continue
        for decorator in node.decorator_list:
            target = decorator.func if isinstance(decorator, ast.Call) else decorator
            named = isinstance(decorator, ast.Call) and any(keyword.arg == "description" for keyword in decorator.keywords)
            if isinstance(target, ast.Attribute) and target.attr in TOOL_DECORATORS and not named:
                kept.add(id(node.body[0]))
    return kept


def statement_lists(tree):
    for node in ast.walk(tree):
        for field in ("body", "orelse", "finalbody"):
            block = getattr(node, field, None)
            if isinstance(block, list) and block and isinstance(block[0], ast.stmt):
                yield node, field, block


def doc_strings(tree):
    kept = read_at_run_time(tree)
    found = []
    for node, _, block in statement_lists(tree):
        gone = [statement for statement in block if is_string_statement(statement) and id(statement) not in kept]
        emptied = len(gone) == len(block) and not isinstance(node, ast.Module)
        found.extend((statement, emptied and index == 0) for index, statement in enumerate(gone))
    return found


def expected_tree(source):
    tree = ast.parse(source)
    found = {id(statement): passed for statement, passed in doc_strings(tree)}
    for node, field, block in list(statement_lists(tree)):
        rebuilt = [ast.Pass() if found.get(id(statement)) else statement for statement in block if id(statement) not in found or found[id(statement)]]
        setattr(node, field, rebuilt)
    return tree


def char_column(line, byte_column):
    return len(line.encode("utf-8")[:byte_column].decode("utf-8"))


def lines_of(text):
    return io.StringIO(text, newline="").readlines()


def split_ending(line):
    for ending in ("\r\n", "\n", "\r"):
        if line.endswith(ending):
            return line[: -len(ending)], ending
    return line, ""


def strip(text):
    bom = "\ufeff" if text.startswith("\ufeff") else ""
    body = text[len(bom):]
    lines = lines_of(body)
    contents, endings = zip(*(split_ending(line) for line in lines)) if lines else ((), ())
    contents, endings = list(contents), list(endings)
    tree = ast.parse(body)
    edits = []
    found = []
    for token in tokenize.generate_tokens(io.StringIO(body, newline="").readline):
        if token.type != tokenize.COMMENT:
            continue
        row, column = token.start
        if kept_comment(token.string, row, contents[row - 1]):
            part = DIRECTIVE_PART.match(token.string)
            if part and part.group(0) != token.string:
                edits.append((row - 1, column, row - 1, len(contents[row - 1]), part.group(0), "trim"))
                found.append((row, token.string))
            continue
        edits.append((row - 1, column, row - 1, len(contents[row - 1]), "", "comment"))
        found.append((row, token.string))
    for statement, passed in doc_strings(tree):
        first, last = statement.lineno - 1, statement.end_lineno - 1
        start = char_column(contents[first], statement.col_offset)
        end = char_column(contents[last], statement.end_col_offset)
        edits.append((first, start, last, end, [f"# {notice}" for notice in notices(statement)] + (["pass"] if passed else []), "doc"))
        found.append((statement.lineno, contents[first].strip()))
    if not edits:
        return text, []
    state = ["blank" if not content.strip() else "code" for content in contents]
    for first, start, last, end, replacement, kind in sorted(edits, key=lambda edit: (edit[0], edit[1]), reverse=True):
        before = contents[first][:start]
        after = contents[last][end:]
        for row in range(first + 1, last + 1):
            state[row] = "gone"
        if last > first:
            endings[first] = endings[last]
        alone = not before.strip() and not after.strip()
        if kind == "trim":
            contents[first] = before + replacement
        elif kind == "comment":
            contents[first] = "" if alone else before.rstrip()
            state[first] = "gone" if alone else state[first]
        elif alone and not replacement:
            contents[first] = ""
            state[first] = "gone"
        elif alone:
            contents[first] = (endings[first] or "\n").join(before + line for line in replacement)
        elif len(replacement) > replacement.count("pass"):
            raise ValueError("a license notice in a docstring that shares its line with code")
        else:
            contents[first] = before + "pass" + after
    result = collapse(contents, endings, state)
    if text.endswith(("\n", "\r")) and result and not result.endswith(("\n", "\r")):
        result += endings[-1] or "\n"
    if not text.endswith(("\n", "\r")):
        result = result.rstrip("\r\n")
    if not result.strip():
        result = ""
    if ast.dump(ast.parse(result)) != ast.dump(expected_tree(body)):
        raise ValueError("removing the comments changed the program")
    return bom + result, found


def collapse(contents, endings, state):
    out = []
    row = 0
    total = len(contents)
    while row < total:
        if state[row] == "code":
            out.append(contents[row] + endings[row])
            row += 1
            continue
        start = row
        while row < total and state[row] != "code":
            row += 1
        run = range(start, row)
        if not any(state[index] == "gone" for index in run):
            out.extend(contents[index] + endings[index] for index in run)
            continue
        best, current, best_start = 0, 0, start
        for index in run:
            current = current + 1 if state[index] == "blank" else 0
            if current > best:
                best, best_start = current, index - current + 1
        previous = contents[start - 1].rstrip() if start > 0 else ""
        following = contents[row].lstrip() if row < total else ""
        if start == 0 or row == total or previous.endswith(OPENERS) or following.startswith(CLOSERS):
            best = 0
        out.extend(contents[index] + endings[index] for index in range(best_start, best_start + best))
    return "".join(out)


def main():
    request = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    answer = {"files": [], "texts": []}
    for path in request.get("files", []):
        with open(path, "rb") as handle:
            raw = handle.read()
        text = raw.decode("utf-8")
        entry = {"path": path, "found": [], "changed": False, "error": None}
        try:
            result, found = strip(text)
            entry["found"] = found
            if request.get("write") and result != text:
                with open(path, "wb") as handle:
                    handle.write(result.encode("utf-8"))
                entry["changed"] = True
        except (SyntaxError, ValueError) as error:
            entry["error"] = str(error)
        answer["files"].append(entry)
    for text in request.get("texts", []):
        try:
            result, found = strip(text)
            answer["texts"].append({"text": result, "found": found, "error": None})
        except (SyntaxError, ValueError) as error:
            answer["texts"].append({"text": text, "found": [], "error": str(error)})
    json.dump(answer, sys.stdout, ensure_ascii=True)


if __name__ == "__main__":
    if sys.version_info < (3, 12):
        sys.exit("strip_comments.py needs Python 3.12 or newer")
    main()
