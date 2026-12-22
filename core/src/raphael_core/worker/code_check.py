import posixpath
import re

from .tool_guardrails import exit_code

SOURCE = frozenset((
    ".py", ".pyi", ".pyw", ".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx", ".vue", ".svelte",
    ".java", ".kt", ".kts", ".scala", ".groovy", ".go", ".rs", ".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".hh",
    ".hxx", ".m", ".mm", ".cs", ".fs", ".swift", ".rb", ".php", ".pl", ".lua", ".dart", ".ex", ".exs", ".erl",
    ".hs", ".ml", ".clj", ".zig", ".nim", ".sh", ".bash", ".zsh", ".ps1",
))
WRITES = frozenset(("write_file", "edit_file"))
COMMANDS = frozenset(("vm_exec", "local_exec"))
NEVER_RAN = frozenset((126, 127))
NOT_CHECKS = frozenset((
    "cat", "tail", "head", "less", "more", "grep", "rg", "wc", "ls", "tree", "stat", "file", "du", "df", "find",
    "test", "[", "[[", "echo", "printf", "sleep", "true", "false", "cd", "pwd", "mkdir", "rm", "rmdir", "cp", "mv",
    "touch", "chmod", "chown", "ln", "sed", "awk", "sort", "uniq", "cut", "tr", "diff", "git", "which", "type",
    "date", "whoami", "uname", "open", "xdg-open", "export", "unset", "clear", "nl", "basename", "dirname",
    "realpath", "readlink", "source", ".",
))
SHELL_WORDS = frozenset(("if", "then", "else", "elif", "fi", "until", "while", "do", "done", "!", "{", "}", "(", ")"))
SETTING = re.compile(r"^\w+=")
SHOWN_FILES = 3
NOTE_HEAD = "<harness_note>You changed code in this turn"
NOTE = (NOTE_HEAD + " ({files}) and no check has run since the last change. Before you finish, run the project's "
        "own check: the test, build or lint command that its AGENTS.md, CLAUDE.md or manifest (package.json, "
        "pyproject.toml, Cargo.toml, go.mod, Makefile) names, or else run the changed code once. If you cannot, say in "
        "your answer that the change was not checked, and do not say that it works.</harness_note>")


def _tool(name):
    return name.rsplit("/", 1)[-1].rsplit("__", 1)[-1]


def source_file(path):
    return isinstance(path, str) and posixpath.splitext(path.replace("\\", "/"))[1].lower() in SOURCE


def runs_a_check(command):
    if not isinstance(command, str):
        return False
    for part in re.split(r"&&|\|\||[;&|\n]", command):
        words = [word for word in part.split() if word not in SHELL_WORDS and not SETTING.match(word)]
        if words and posixpath.basename(words[0].strip("\"'()")) not in NOT_CHECKS:
            return True
    return False


class CodeCheck:
    def __init__(self, *, reminded=False):
        self.changed = []
        self.reminded = reminded

    @classmethod
    def of(cls, messages):
        from .loop import is_harness_user_message

        check = cls(reminded=any(is_harness_user_message(message) and str(message.get("content")).startswith(NOTE_HEAD)
                                 for message in messages))
        check.restore(messages)
        return check

    def restore(self, messages):
        from .context import _json_dict, _unwrapped
        from .loop import called

        calls = {}
        for message in messages:
            for call in message.get("tool_calls") or () if message.get("role") == "assistant" else ():
                function = call.get("function") or {}
                calls[call.get("id")] = called(str(function.get("name", "")), _json_dict(function.get("arguments")))
            if message.get("role") == "tool" and message.get("tool_call_id") in calls:
                ok, body, _ = _unwrapped(message.get("content"))
                self.after(*calls[message["tool_call_id"]], ok, body)

    def after(self, name, arguments, ok, content=""):
        tool = _tool(name)
        if not ok or not isinstance(arguments, dict):
            return
        if tool in WRITES and source_file(path := arguments.get("path")):
            if path not in self.changed:
                self.changed.append(path)
        elif tool in COMMANDS and runs_a_check(arguments.get("command")) and exit_code(str(content)) not in NEVER_RAN:
            self.changed.clear()

    def finishing(self):
        if self.reminded or not self.changed:
            return None
        self.reminded = True
        names = [re.sub(r"[<>\s]+", " ", posixpath.basename(path.replace("\\", "/")))[:60] for path in self.changed]
        more = len(names) - SHOWN_FILES
        files = ", ".join(names[:SHOWN_FILES]) + (f" and {more} more" if more > 0 else "")
        return NOTE.format(files=files)
