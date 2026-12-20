import ntpath
import os
import re
import sys
from collections.abc import Mapping
from functools import cache
from pathlib import Path
from urllib.parse import unquote, urlparse


READ_INSTEAD = (" To read a skill's own files (a page template, data) use skill_read with its name and reference; "
                "to see the app's state, its log and recent failures use self_check.")
WRITE_REFUSAL = (
    "Commands, scripts and file tools cannot write Raphael's own data, database, credentials or core files. "
    "To change a skill use skill_manage; to change members, connections or settings use the member, connection or "
    "settings management tools instead (the owner approves their card)."
    + READ_INSTEAD
)
READ_CONSENT = ("Reading Raphael's database or saved sign-ins requires the owner's consent for this call. "
                "Use management tools when possible."
                + READ_INSTEAD)
_ENV = re.compile(r"%([^%]+)%|\$\{(?:env:)?([\w]+)\}|\$(?:env:)?([\w]+)", re.I)
_ENV_SET = re.compile(r"\s*\$(?:env:(\w+)|\{env:(\w+)\})\s*=(?!=)\s*", re.I)
_DATABASE = re.compile(r"(?:^|[\\/\s'\"])raphael\.db(?:-(?:wal|shm))?(?=$|[\s'\";,)?])", re.I)
_PATH = re.compile(r"(?:[a-z]:[\\/]|\\\\|/mnt/[a-z]/)[^\s'\";,|<>]*", re.I)
_QUOTED = re.compile(r'"([^"\n]+)"|\x27([^\x27\n]+)\x27')
_POSIX_PATH = re.compile(r"(?<![\w.:/\\-])/(?:\\ |[^\s'\";,|<>])+")
_READ_COMMANDS = frozenset({
    "get-content", "get-item", "get-childitem", "test-path", "resolve-path", "select-string",
    "cat", "type", "head", "tail", "ls", "dir", "pwd", "get-location", "select-object",
    "where-object", "sort-object", "format-list", "format-table", "out-string", "convertfrom-json",
    "foreach-object", "group-object", "measure-object", "write-output",
})
_WRITES = re.compile(
    r"[>`]|::\s*(?:write|append|delete|move|copy|create|replace|open)|(?<![\w-])(?:-out(?:file)?|tee(?:-object)?|out-file|"
    r"(?:set|add|clear|remove|rename|move|copy|new)-(?:content|item|itemproperty)|invoke-(?:expression|webrequest|restmethod|command)|"
    r"iex|start-process|saps|rm|del|erase|rd|rmdir|mv|ren|cp|copy|move|ni|sc|ac|xcopy|robocopy|attrib|icacls|takeown)(?![\w-])", re.I)
SECRET = re.compile(r"(?:^|[\\/])(?:[^\\/]*\.(?:db|sqlite3?)(?:-(?:wal|shm|journal))?|raphael\.db[^\\/]*|vault[^\\/]*|\.env[^\\/]*"
                    r"|credentials[^\\/]*|secrets?(?:\.[^\\/]*)?|browser|\.browser-profiles|webview2)(?:[\\/]|$)", re.I)
_LIBRARY = re.compile(r"(?:shared|members\\\d+)\\skills(?:\\(?!\.raphael)[^\\]+)*")
_ATTACHMENT_ID = re.compile(r"[a-f0-9]{32}\.[a-z0-9]{1,12}")
_WRITE = re.compile(r"write|append|delete|remove|rename|move|copy|create|save|upload|edit|patch|set[-_]?content|add[-_]?content|new[-_]?item|truncate", re.I)
_READ_TOOL = re.compile(r"read|list|stat|search|find|inspect|view|^(?:get|cat|head|tail)(?:[_-]|[A-Z])", re.I)
_SEARCH_TOOL = re.compile(r"grep|glob", re.I)
_SEARCH_TERMS = frozenset({"pattern", "glob", "type", "output_mode"})


def expand_variables(text, env):
    def replace(match):
        if match[0] == "$_":
            return match[0]
        key = next(group for group in match.groups() if group).casefold()
        return env.get(key, match[0])

    def expand(part):
        for _ in range(4):
            expanded = _ENV.sub(replace, part)
            if expanded == part:
                break
            part = expanded
        return part

    if "=" not in text or "env:" not in text.casefold():
        return expand(text)
    pieces, start = [], 0
    for end in re.finditer(r"""'[^'\n]*'|"[^"\n]*"|[;\n]|\Z""", text):
        if end[0].startswith(("'", '"')):
            continue
        part = text[start:end.start()]
        if assignment := _ENV_SET.match(part):
            value = expand(part[assignment.end():])
            pieces.append(assignment[0] + value)
            key = (assignment[1] or assignment[2]).casefold()
            literal = value.strip()
            env[key] = literal[1:-1] if _QUOTED.fullmatch(literal) else literal
        else:
            pieces.append(expand(part))
        pieces.append(end[0])
        start = end.end()
    return "".join(pieces)


def _read_pipeline(text, block=False):
    pieces = [part.strip() for part in re.split(r"[;|\r\n]", text) if part.strip()]
    for piece in pieces:
        if re.match(r"\$\w+\s*=\s*", piece):
            piece = piece.split("=", 1)[1].strip()
            if piece == "''":
                continue
        if block and re.fullmatch(r"(?:\$\w+(?:\.\w+)*|''|-[a-z]+|[,\s\d])+", piece, re.I):
            continue
        if not piece or piece.split(maxsplit=1)[0].casefold() not in _READ_COMMANDS:
            return False
        if piece.casefold().startswith("foreach-object") and not re.fullmatch(
                r"foreach-object\s+(?:-process\s+)?\x00", piece, re.I):
            return False
    return bool(pieces)


def native_call(arguments):
    details = arguments.get("details")
    arguments = details if isinstance(details, Mapping) else arguments
    call = arguments.get("toolCall")
    call = call if isinstance(call, Mapping) else {}
    native = arguments.get("tool_input") or arguments.get("input") or call.get("rawInput") or arguments
    if not isinstance(native, Mapping):
        native = {"command": native}
    native = dict(native)
    native.pop("inner_shell", None)
    command = native.get("command")
    if isinstance(command, list):
        from ..computer.shell_writes import SHELLS, Token, name_of, program_words
        parts = list(map(str, command))
        inner, line = program_words([Token(part) for part in parts])
        if inner and line is None and name_of(inner[0].text) in SHELLS:
            parts = [item.text for item in inner]
            if script := next((i + 1 for i, arg in enumerate(parts) if arg.lower() in {"-command", "-c", "/c"}), 0):
                native["inner_shell"], parts = name_of(parts[0]), parts[script:]
        native["command"] = " ".join(f'"{part}"' if len(parts) > 1 and " " in part else part for part in parts)
    name = arguments.get("tool_name") or call.get("kind") or arguments.get("method") or "native_file_action"
    return name, native


class DataFloor:
    def __init__(self, conn=None, *, environ=None, core_root=None):
        self.conn = conn
        self.environ = os.environ if environ is None else environ
        self.work_file = None
        self.work_place = None
        if not core_root:
            package = Path(__file__).resolve().parents[1]
            core_root = package.parent.parent if package.parent.name == "src" else package
        self.core_root = core_root

    def expand(self, value):
        env = {key.casefold(): value for key, value in self.environ.items()}
        text = unquote(str(value)).strip()
        if len(text) >= 2 and text[0] == text[-1] and text[0] in "\"'":
            text = text[1:-1]
        home = env.get("userprofile") or env.get("home") or str(Path.home())
        env.setdefault("home", home)
        text = expand_variables(text, env)
        text = re.sub(r"(?<![\w])~(?=[\\/]|$)", lambda _: home, text)
        text = re.sub(r"/mnt/([a-z])/", lambda match: match[1] + ":/", text, flags=re.I)
        return text

    def resolved(self, value, cwd=None):
        text = self.expand(value)
        if text.lower().startswith("file:"):
            parsed = urlparse(text)
            text = ("//" + parsed.netloc if parsed.netloc else "") + parsed.path
            if re.match(r"^/[a-z]:", text, re.I):
                text = text[1:]
        if not ntpath.isabs(text):
            text = ntpath.join(self.expand(cwd or "~"), text)
        drive, rest = ntpath.splitdrive(text)
        if drive and not ntpath.isabs(text):
            text = drive + "\\" + rest
        if sys.platform == "win32" or os.path.isabs(text):
            try:
                text = os.path.realpath(text)
            except (OSError, ValueError, RuntimeError):
                pass
        return ntpath.normpath(text).casefold().rstrip("\\/")

    def _roots(self):
        env = {key.casefold(): value for key, value in self.environ.items()}
        roots = [self.core_root, ntpath.join(env.get("userprofile") or env.get("home") or str(Path.home()), ".raphael")]
        home = env.get('userprofile') or env.get('home') or str(Path.home())
        roots.extend(ntpath.join(home, 'AppData', 'Roaming', name) for name in ('Raphael', 'Raphael Dev'))
        if sys.platform == "darwin":
            roots.extend(os.path.join(home, 'Library', 'Application Support', name) for name in ('Raphael', 'Raphael Dev'))
        roots.extend(env[key] for key in ("raphael_data_dir", "raphael_home") if env.get(key))
        if getattr(sys, "frozen", False):
            roots.extend([Path(sys.executable).parent, getattr(sys, "_MEIPASS", Path(sys.executable).parent)])
        return roots

    def attachment(self, value, cwd=None):
        return self._attachment(value, cwd, self.resolved)

    def _attachment(self, value, cwd, resolve_root):
        path = self.resolved(value, cwd)
        parent, name = ntpath.split(path)
        if not _ATTACHMENT_ID.fullmatch(name) or ntpath.basename(parent) != "attachments":
            return False
        root = ntpath.dirname(parent)
        return any(root == resolve_root(str(candidate)) for candidate in self._roots())

    def protected(self, value, cwd=None):
        return self._protected(value, cwd, cache(self.resolved))

    def secret(self, value, cwd=None):
        return self._secret(value, cwd, cache(self.resolved))

    def _protected(self, value, cwd, resolve_root):
        path = self.resolved(value, cwd)
        folders, database = self._places(path, resolve_root)
        return database or any((path == folder or path.startswith(folder + "\\")) and not _LIBRARY.fullmatch(path[len(folder) + 1:])
                               for folder in folders)

    def _secret(self, value, cwd, resolve_root):
        path = self.resolved(value, cwd)
        folders, database = self._places(path, resolve_root)
        return database or any(path.startswith(folder + "\\") and SECRET.search(path[len(folder):]) for folder in folders)

    def _places(self, path, resolve_root):
        env = {key.casefold(): value for key, value in self.environ.items()}
        folders = [resolve_root(str(root)) for root in self._roots()]
        for key in ("appdata", "localappdata"):
            if not env.get(key):
                continue
            parent = resolve_root(env[key]) + "\\"
            if path.startswith(parent) and (name := path[len(parent):].split("\\", 1)[0]).startswith("raphael"):
                folders.append(parent + name)
        if self.conn is not None:
            for row in self.conn.execute("PRAGMA database_list"):
                if row[2]:
                    database = resolve_root(row[2])
                    if path in {database, resolve_root(row[2] + "-wal"), resolve_root(row[2] + "-shm")}:
                        return folders, True
                    if ntpath.basename(database) == "raphael.db":
                        folders.append(ntpath.dirname(database))
        return folders, bool(_DATABASE.search(path))

    def _own_place(self, candidate, cwd):
        if self.work_place is None:
            return False
        text = self.expand(candidate)
        if cwd and not os.path.isabs(text):
            text = os.path.join(self.expand(cwd), text)
        return self.work_place(text)

    def _paths(self, text):
        expanded = self.expand(text)
        yield expanded
        starts, pending = {0}, [(expanded, 0)]
        while pending:
            chunk, offset = pending.pop()
            for quoted in _QUOTED.finditer(chunk):
                group = 1 if quoted.group(1) is not None else 2
                yield quoted.group(group)
                starts.add(offset + quoted.start(group))
                pending.append((quoted.group(group), offset + quoted.start(group)))
        yield from (match[0] for match in _PATH.finditer(expanded) if match.start() not in starts)
        if sys.platform == "darwin":
            yield from (match[0].replace("\\ ", " ") for match in _POSIX_PATH.finditer(expanded))

    def _starts_at_a_folder(self, pattern):
        if not isinstance(pattern, str):
            return False
        text = self.expand(pattern)
        return ntpath.isabs(text) or text.startswith(("/", "\\"))

    @staticmethod
    def _read_command(command):
        if "$(" in command or "`" in command or "\x00" in command:
            return False
        text = _QUOTED.sub("''", command)
        text = re.sub(r"\.ToString\(\s*(?:'')?\s*\)", "", text, flags=re.I)
        if re.search(r"[>&()]|(?<!\w)-out(?:file)?\b|\btee(?:-object)?\b", text, re.I):
            return False

        def block(match):
            body = match[2]
            if match[1]:
                items = (item for item in re.split(r"[;\r\n]", body) if item.strip())
                safe = all(re.fullmatch(r"\s*\w+\s*=\s*(?:''|\$\w+|\d+|\x00)\s*", item) for item in items)
            else:
                safe = _read_pipeline(body, block=True)
            return "\x00" if safe else match[0]

        for _ in range(4):
            if "{" not in text:
                break
            text = re.sub(r"(@?)\{([^{}]*)\}", block, text)
        return not re.search(r"[{}]", text) and _read_pipeline(text)

    def access(self, tool, arguments):
        if not isinstance(arguments, Mapping):
            return None
        if self.work_file is not None and self.work_file(tool, arguments):
            return None
        if tool == "cli_permission":
            name, native = native_call(arguments)
            return self.access(name, native)
        command = next((arguments[key] for key in ("command", "script", "code", "cmd") if isinstance(arguments.get(key), str)), None)
        name = tool.rsplit("/", 1)[-1]
        file_tool = bool(command is not None or re.search(r"file|directory|folder|path|terminal|shell|exec|command|patch", name, re.I)
                         or set(arguments) & {"path", "file", "file_path", "filename", "directory", "cwd"})
        if not file_tool:
            return None
        cwd = arguments.get("cwd") or arguments.get("working_directory")
        search = command is None and bool(_SEARCH_TOOL.fullmatch(name))
        scanned = arguments
        if search:
            scanned = {key: value for key, value in arguments.items() if key not in _SEARCH_TERMS
                       or key == "pattern" and name.casefold() == "glob" and self._starts_at_a_folder(value)}
        def strings(value):
            if isinstance(value, str):
                yield value
            elif isinstance(value, Mapping):
                for key, item in value.items():
                    if isinstance(key, str) and ntpath.isabs(key):
                        yield key
                    if command is not None or key not in {"content", "text", "description"}:
                        yield from strings(item)
            elif isinstance(value, (tuple, list)):
                for item in value:
                    yield from strings(item)
        values = list(strings(scanned))
        resolve_root = cache(self.resolved)
        hits = [candidate for value in values for candidate in self._paths(value)
                if self._protected(candidate, cwd, resolve_root) and not self._own_place(candidate, cwd)]
        if not hits:
            return None
        attachments = [self._attachment(candidate, cwd, resolve_root) for candidate in hits]
        secret = any(self._secret(candidate, cwd, resolve_root) for candidate in hits)
        named = [self.expand(candidate) for candidate, attachment in zip(hits, attachments) if attachment]
        attached = all(attachment or any(path.startswith(self.expand(candidate) + " ") for path in named)
                       for candidate, attachment in zip(hits, attachments))
        if command is not None:
            if self._read_command(self.expand(command)):
                return "read" if secret else None
            return None if attached and not _WRITES.search(self.expand(command)) else "write"
        if search:
            return "write" if secret or not tool.rsplit("/", 1)[0].endswith("owner_files") else None
        operation = str(arguments.get("operation", arguments.get("mode", "")))
        if _WRITE.search(name + " " + operation) or operation.casefold() in {"w", "a", "r+", "w+", "a+"}:
            return "write"
        if _READ_TOOL.search(name) or operation.casefold() in {"read", "r", "list", "stat"}:
            return "read" if secret else None
        return "write"
