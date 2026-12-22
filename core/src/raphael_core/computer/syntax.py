import ast
import json
import posixpath
import re
import sys
import tomllib
import warnings
from dataclasses import dataclass

PARSE_CHARS = 256 * 1024
BROKE = ("Syntax check ({how}): the file now has an error at line {line}: {message}. It had none before this change; "
         "fix it before you go on.")
NEW = "Syntax check ({how}): the file has an error at line {line}: {message}. Fix it before you go on."
LOOSE_JSON = re.compile(r"(?:^|/)(?:\.vscode/[^/]+|[tj]sconfig[^/]*|\.?devcontainer|deno|\.eslintrc|\.babelrc)\.json$", re.I)


class Unchecked(Exception):
    pass


@dataclass(frozen=True)
class Style:
    line_comments: bool = True
    nested: bool = False
    template: bool = False
    regex: bool = False
    triple: bool = False
    raw: bool = False
    rust: bool = False
    raw_cpp: bool = False
    digit_quotes: bool = False
    multiline: bool = False

    def pattern(self):
        parts = [r'(?<![\w])(?:u8|[uUL])?R"[^()\\\s]{0,16}\('] if self.raw_cpp else []
        parts += [r'(?<![\w])b?r#*"'] if self.rust else []
        parts += ['"""'] if self.triple else []
        parts += [r"/\*", *(["//"] if self.line_comments else []), r"""[()\[\]{}"']"""]
        parts += ["`"] if self.template or self.raw else []
        parts += ["/"] if self.regex else []
        return re.compile("|".join(parts))


OPENS = {"(": ")", "[": "]", "{": "}"}
CLOSES = {")": "(", "]": "[", "}": "{"}
TEMPLATE = re.compile(r"\\[\s\S]|`|\$\{")
RUST_CHAR = re.compile(r"""'(?:[^'\\\n]|\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]{1,6}\}|[nrt\\0'"]))'""")
TRIPLE_END = re.compile(r'\\[\s\S]|"""')
MARKUP = re.compile(r"</[A-Za-z][\w.:-]*\s*>|<[A-Za-z][\w.:-]*(?:\s[^<>]*)?/>")
EXPRESSION_WORDS = frozenset("return typeof instanceof in of new delete void throw case do else yield await".split())
JS = Style(template=True, regex=True)
C = Style(digit_quotes=True)
STYLES = {
    **dict.fromkeys((".js", ".mjs", ".cjs", ".ts", ".mts", ".cts"), JS),
    ".java": Style(triple=True),
    **dict.fromkeys((".c", ".h"), C),
    **dict.fromkeys((".cc", ".cpp", ".cxx", ".hpp", ".hh", ".hxx"), Style(digit_quotes=True, raw_cpp=True)),
    ".go": Style(raw=True),
    ".rs": Style(nested=True, rust=True, multiline=True),
    ".css": Style(line_comments=False),
}
PATTERNS = {style: style.pattern() for style in set(STYLES.values())}


def _line(text, index):
    return text.count("\n", 0, index) + 1


def _quoted(text, start, quote, multiline):
    ends = re.compile(r"\\[\s\S]|" + re.escape(quote) + ("" if multiline else r"|\n"))
    at = start + 1
    while (found := ends.search(text, at)) is not None:
        if found.group() == quote:
            return found.end()
        if found.group() == "\n":
            break
        at = found.end()
    return None


def _regex_end(text, start):
    at, inside = start + 1, False
    while at < len(text):
        char = text[at]
        if char == "\\":
            at += 2
            continue
        if char == "\n":
            return None
        if inside:
            inside = char != "]"
        elif char == "[":
            inside = True
        elif char == "/":
            return at + 1
        at += 1
    return None


def _word_char(char):
    return char.isalnum() or char in "_$"


def _starts_regex(text, at):
    back = at - 1
    while back >= 0 and text[back].isspace():
        back -= 1
    if back < 0:
        return True
    if text[back] in ")]}\"'`":
        return False
    if _word_char(text[back]):
        start = back
        while start > 0 and _word_char(text[start - 1]):
            start -= 1
        return text[start:back + 1] in EXPRESSION_WORDS
    return True


def _digit_quote(text, at):
    word = re.search(r"[\w']*$", text[max(0, at - 64):at]).group()
    return bool(word) and word[0].isdigit() and at + 1 < len(text) and text[at + 1].isalnum()


def _comment_end(text, start, nested):
    if not nested:
        end = text.find("*/", start + 2)
        return None if end < 0 else end + 2
    depth, at = 0, start
    marks = re.compile(r"/\*|\*/")
    while (found := marks.search(text, at)) is not None:
        depth += 1 if found.group() == "/*" else -1
        at = found.end()
        if depth == 0:
            return at
    return None


def brackets(text, style):
    if style.template and MARKUP.search(text):
        raise Unchecked
    pattern, stack = PATTERNS[style], []
    at, template = 0, None

    def unclosed(start, what):
        return _line(text, start), f"the {what} that starts here is never closed"

    while True:
        if template is not None:
            found = TEMPLATE.search(text, at)
            if found is None:
                return unclosed(template, "template string")
            if found.group() == "`":
                template, at = None, found.end()
            elif found.group() == "${":
                stack.append(("{", found.start(), template))
                template, at = None, found.end()
            else:
                at = found.end()
            continue
        found = pattern.search(text, at)
        if found is None:
            break
        token, at = found.group(), found.start()
        if token == "/*":
            end = _comment_end(text, at, style.nested)
            if end is None:
                return unclosed(at, "comment")
            at = end
        elif token == "//":
            end = text.find("\n", at)
            if end < 0:
                break
            at = end + 1
        elif token == '"""':
            end = None
            for close in TRIPLE_END.finditer(text, at + 3):
                if close.group() == '"""':
                    end = close.end()
                    break
            if end is None:
                return unclosed(at, "text block")
            at = end
        elif token.endswith("(") and len(token) > 1:
            close = ")" + token[token.index('"') + 1:-1] + '"'
            end = text.find(close, found.end())
            if end < 0:
                return unclosed(at, "raw string")
            at = end + len(close)
        elif token.endswith('"') and len(token) > 1:
            close = '"' + "#" * token.count("#")
            end = text.find(close, found.end())
            if end < 0:
                return unclosed(at, "raw string")
            at = end + len(close)
        elif token in ("'", '"'):
            if token == "'" and style.rust:
                char = RUST_CHAR.match(text, at)
                at = char.end() if char else at + 1
                continue
            if token == "'" and style.digit_quotes and _digit_quote(text, at):
                at += 1
                continue
            end = _quoted(text, at, token, style.multiline and token == '"')
            if end is None:
                return _line(text, at), "the string that starts here does not end on its line"
            at = end
        elif token == "`":
            if style.template:
                template, at = at, at + 1
                continue
            end = text.find("`", at + 1)
            if end < 0:
                return unclosed(at, "raw string")
            at = end + 1
        elif token == "/":
            end = _regex_end(text, at) if _starts_regex(text, at) else None
            at = end or at + 1
        elif token in OPENS:
            stack.append((token, at, None))
            at += 1
        else:
            if not stack:
                return _line(text, at), f"'{token}' closes nothing"
            opened, start, hole = stack.pop()
            if opened != CLOSES[token]:
                return _line(text, at), f"'{token}' cannot close the '{opened}' from line {_line(text, start)}"
            template = hole
            at += 1
    if stack:
        opened, start, _ = stack[-1]
        return _line(text, start), f"the '{opened}' here is never closed"
    return None


def python(text):
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        try:
            ast.parse(text)
        except SyntaxError as error:
            return error.lineno or 1, error.msg
        except (ValueError, RecursionError, MemoryError):
            raise Unchecked from None
    return None


def json_text(text):
    try:
        json.loads(text)
    except json.JSONDecodeError as error:
        return error.lineno, error.msg
    except RecursionError:
        raise Unchecked from None
    return None


def toml_text(text):
    try:
        tomllib.loads(text)
    except tomllib.TOMLDecodeError as error:
        said = str(error)
        at = re.search(r"\(at line (\d+), column \d+\)$", said)
        return (int(at.group(1)) if at else _line(text, len(text))), re.sub(r"\s*\(at [^()]*\)$", "", said)
    return None


def checker(path):
    path = path.replace("\\", "/")
    suffix = posixpath.splitext(path)[1].lower()
    if suffix in (".py", ".pyi", ".pyw"):
        return f"Python {sys.version_info.major}.{sys.version_info.minor}", python
    if suffix == ".json" and not LOOSE_JSON.search(path):
        return "JSON", json_text
    if suffix == ".toml":
        return "TOML", toml_text
    if suffix in STYLES:
        return "brackets, strings and comments only", lambda text: brackets(text, STYLES[suffix])
    return None


def problem(path, text):
    found = checker(path) if isinstance(path, str) else None
    if found is None or not text.strip() or len(text) > PARSE_CHARS:
        raise Unchecked
    return found[1](text)


def broken(path, text):
    try:
        return problem(path, text) is not None
    except Unchecked:
        return False


def introduced(path, before, after):
    try:
        found = problem(path, after)
        fresh = before is None or not before.strip()
        if found is None or not fresh and problem(path, before) is not None:
            return ""
    except Unchecked:
        return ""
    line, message = found
    return (NEW if fresh else BROKE).format(how=checker(path)[0], line=line, message=str(message).rstrip("."))
