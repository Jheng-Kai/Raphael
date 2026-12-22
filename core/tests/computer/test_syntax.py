import pytest

from raphael_core.computer import syntax
from raphael_core.computer.syntax import Unchecked, introduced, problem

WORKING = {
    "app.py": "def total(items):\n    return sum(item.price for item in items)\n",
    "data.json": '{"name": "shop", "items": [1, 2]}\n',
    "pyproject.toml": '[project]\nname = "shop"\n',
    "app.js": ("const pattern = /[(]/g;\nconst line = `total ${sum(`${a}`)} }`;\nif (a / b > 1) { say('}') }\n"
               "// a stray ( in a comment\nreturn /\\)/.test(s);\n"),
    "app.ts": "export function f<T>(x: T[]): T | undefined {\n  return x.length ? x[0] : undefined; /* ) */\n}\n",
    "main.rs": ("fn first<'a>(x: &'a str) -> char {\n    let open = '{';\n    let raw = r#\"(\"#;\n"
                "    /* outer /* inner */ still a comment ) */\n    'outer: loop { break 'outer; }\n    open\n}\n"),
    "main.go": "package main\n\nfunc main() {\n\ts := `)`\n\tr := '('\n\t_, _ = s, r\n}\n",
    "main.c": "int main(void) {\n  char c = '}';\n  return c == '\\'';\n}\n",
    "main.cpp": "int n = 1'000'000;\nauto s = R\"x(a ) b)x\";\nint f() { return n; }\n",
    "Main.java": 'class Main {\n  String s = """\n    ) unbalanced in a text block\n    """;\n  char c = \'(\';\n}\n',
    "site.css": "a { background: url(http://example.com/a.png); }\n/* } */\n",
}
BROKEN = {
    "app.py": ("def total(items):\n    return sum(item.price for item in items\n", 2),
    "data.json": ('{"name": "shop",\n "items": [1, 2],}\n', 2),
    "pyproject.toml": ('[project]\nname = \n', 2),
    "app.js": ("function f() {\n  if (a) {\n    g();\n}\n", 1),
    "app.ts": ("const s = 'not closed;\nf();\n", 1),
    "main.rs": ("fn f() {\n    let v = vec![1, 2;\n}\n", 3),
    "main.go": ("package main\n\nfunc main() {\n\tg(1, 2\n}\n", 5),
    "main.c": ("int main(void) {\n  return (1;\n}\n", 3),
    "main.cpp": ("int f() {\n  /* never closed\n  return 1;\n}\n", 2),
    "Main.java": ("class Main {\n  void f() {\n  }\n", 1),
    "site.css": ("a { color: red;\nb { color: blue; }\n", 1),
}


@pytest.mark.parametrize("path", sorted(WORKING))
def test_working_code_in_every_checked_language_has_no_problem(path):
    assert problem(path, WORKING[path]) is None


@pytest.mark.parametrize("path", sorted(BROKEN))
def test_a_broken_file_in_every_checked_language_is_found_at_its_line(path):
    text, line = BROKEN[path]
    found = problem(path, text)
    assert found is not None and found[0] == line, found


def test_an_edit_that_breaks_a_working_file_is_told_with_its_line_and_the_check_that_found_it():
    note = introduced("src/app.py", WORKING["app.py"], BROKEN["app.py"][0])
    assert note.startswith("Syntax check (Python 3.12): the file now has an error at line 2: ")
    assert "It had none before this change" in note and note.endswith("fix it before you go on.")
    js = introduced("app.js", WORKING["app.js"], BROKEN["app.js"][0])
    assert js.startswith("Syntax check (brackets, strings and comments only): the file now has an error at line 1")


def test_a_new_file_with_an_error_is_told_without_saying_what_was_there_before():
    for before in (None, "", "  \n"):
        note = introduced("app.py", before, "x = (\n")
        assert note == "Syntax check (Python 3.12): the file has an error at line 1: '(' was never closed. Fix it before you go on."


def test_an_error_that_was_there_before_the_change_is_not_the_changes_to_tell():
    assert introduced("app.py", "x = (\n", "y = (\n") == ""
    assert introduced("app.js", "f(\n", "g(\n") == ""
    assert introduced("app.py", "x = (\n", "x = 1\n") == ""


@pytest.mark.parametrize("path", ["notes.md", "plan.txt", "report.docx", "Makefile", "page.html", "view.tsx",
                                  "tsconfig.json", "tsconfig.base.json", ".vscode/settings.json", "deno.json"])
def test_documents_notes_and_languages_without_a_check_here_are_left_unchecked(path):
    with pytest.raises(Unchecked):
        problem(path, "{ ( [ ' \"\n")
    assert introduced(path, "", "{ ( [ ' \"\n") == ""


def test_a_script_that_holds_markup_is_left_unchecked_for_its_text_may_hold_anything():
    before = "export function Hello() {\n  return <p>Hello</p>;\n}\n"
    after = "export function Hello() {\n  return <p>Don't go</p>;\n}\n"
    assert introduced("hello.js", before, after) == ""
    assert introduced("page.js", "", "const html = `<br/>`;\nf(\n") == ""


def test_an_empty_or_very_large_file_is_left_unchecked(monkeypatch):
    with pytest.raises(Unchecked):
        problem("app.py", "   \n")
    monkeypatch.setattr(syntax, "PARSE_CHARS", 10)
    assert introduced("app.py", "x = 1\n", "x = (" + " " * 20) == ""


def test_a_windows_path_is_checked_by_its_name():
    assert problem("C:\\work\\app.py", "x = (\n")[0] == 1
