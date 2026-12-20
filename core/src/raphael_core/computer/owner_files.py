import asyncio
import bisect
import os
import re
import stat
import sys
import time
from pathlib import Path

from .. import work_area
from ..folders import default_folders, work_folder
from ..agent.plugins import PluginResult
from . import files_guest
from .write_floor import CREDENTIALS, CREDENTIAL_WORDS, WriteFloor
from .file_tools import (GLOB_LIMIT, HEAD_LIMIT, QUOTE_CHARS, FileReads, Files, Refused, VmError, _paged, _refusal)

SERVER = "owner_files"
READS = frozenset({"read_file", "glob", "grep"})
WRITES = frozenset({"write_file", "edit_file"})
TOOLS = READS | WRITES

WALK_SECONDS = 30
GREP_FILE_BYTES = 16 * 1024 * 1024
BINARY_PROBE = 8192
LINE_CHECK = 1000
WHOLE_FILE_BYTES = 1024 * 1024

WHERE = "this PC, where Raphael runs: path absolute, or from the owner's home (~)"
DEFINITIONS = {
    "read_file": {
        "description": f"Read a file on {WHERE}, as Claude Code's Read. Any file the owner's account can open, except "
                       "where keys and passwords are kept. Text comes as numbered lines (cat -n), 2000 from offset unless "
                       "limit says fewer; the result says where to go on. A picture comes back as an image, a PDF as the "
                       "text of its pages (pages, e.g. \"1-5\", at most 20 a call). Read a file before you edit or write it.",
        "parameters": {"type": "object", "properties": {
            "path": {"type": "string", "minLength": 1, "maxLength": 4096},
            "offset": {"type": "integer", "minimum": 1},
            "limit": {"type": "integer", "minimum": 1},
            "pages": {"type": "string", "pattern": "^[0-9]{1,5}(-[0-9]{1,5})?$"}},
            "required": ["path"], "additionalProperties": False}},
    "glob": {
        "description": f"Find files by name on {WHERE.replace('path absolute', 'path a folder, absolute')}, as Claude Code's "
                       "Glob: pattern such as **/*.pdf or Documents/**/*.{docx,xlsx} (one without / matches at any depth), "
                       "under path (your working folder when one is chosen for you, else the owner's home). Newest first, 100 at most. Skips app data, caches and "
                       "where keys are kept unless path is inside them; a narrow path is faster.",
        "parameters": {"type": "object", "properties": {
            "pattern": {"type": "string", "minLength": 1, "maxLength": 1000},
            "path": {"type": "string", "minLength": 1, "maxLength": 4096}},
            "required": ["pattern"], "additionalProperties": False}},
    "grep": {
        "description": f"Search file contents on {WHERE.replace('path absolute', 'path a file or folder, absolute')}, as "
                       "Claude Code's Grep: pattern is a regular expression, path a file or folder (your working folder when one is chosen for you, "
                       "else the owner's home); glob (e.g. *.{md,txt}) or type (e.g. py) picks files; ignore_case; multiline lets . match "
                       "newlines. output_mode: files_with_matches (default, newest first), content (matching lines; "
                       "line_numbers on by default; after, before or context lines) or count. head_limit (default 250, 0 "
                       "for all) and offset page the results. Text files only; a narrow path is faster.",
        "parameters": {"type": "object", "properties": {
            "pattern": {"type": "string", "minLength": 1, "maxLength": 4000},
            "path": {"type": "string", "minLength": 1, "maxLength": 4096},
            "glob": {"type": "string", "minLength": 1, "maxLength": 1000},
            "type": {"type": "string", "pattern": "^[A-Za-z0-9_+-]{1,40}$"},
            "output_mode": {"type": "string", "enum": ["files_with_matches", "content", "count"]},
            "ignore_case": {"type": "boolean"}, "line_numbers": {"type": "boolean"},
            "after": {"type": "integer", "minimum": 0, "maximum": 1000},
            "before": {"type": "integer", "minimum": 0, "maximum": 1000},
            "context": {"type": "integer", "minimum": 0, "maximum": 1000},
            "multiline": {"type": "boolean"},
            "head_limit": {"type": "integer", "minimum": 0}, "offset": {"type": "integer", "minimum": 0}},
            "required": ["pattern"], "additionalProperties": False}},
    "write_file": {
        "description": f"Write a whole file on {WHERE}. Use work_folder by default. Allow all also permits other projects. "
                       "Missing folders are made. A file that exists must "
                       "have been read with read_file first, and is refused if it changed since. Prefer edit_file for part "
                       "of a file." + work_area.TEAM_FILE_GUIDANCE,
        "parameters": {"type": "object", "properties": {
            "path": {"type": "string", "minLength": 1, "maxLength": 4096},
            "content": {"type": "string"}},
            "required": ["path", "content"], "additionalProperties": False}},
    "edit_file": {
        "description": f"Replace exact text in a file on {WHERE}. Use work_folder by default. Allow all also permits other "
                       "projects. old_string must match the file exactly and appear once, unless replace_all "
                       "changes every occurrence. The file must have been read with read_file first, and the edit is "
                       "refused if it changed since." + work_area.TEAM_FILE_GUIDANCE,
        "parameters": {"type": "object", "properties": {
            "path": {"type": "string", "minLength": 1, "maxLength": 4096},
            "old_string": {"type": "string"},
            "new_string": {"type": "string"},
            "replace_all": {"type": "boolean"}},
            "required": ["path", "old_string", "new_string"], "additionalProperties": False}},
}

KEPT_WORDS = ("This place holds keys or passwords (SSH or cloud keys, the keychain, a browser's profile, a password "
              "manager, a .env file or a private key), so it is kept from members' file tools. Tell the owner plainly; "
              "they can open it themselves.")
OUTSIDE_WORDS = ("This path is outside your work folder, so it is written only after the owner says yes to this exact "
                 "change. It was not written. Save it in your work folder, or ask the owner.")
PROTECTED = "This is Raphael's database or a saved sign-in, which members do not search."
MAC_PRIVATE = (" macOS keeps this place private: the owner can allow Raphael in System Settings › Privacy & Security › "
               "Files and Folders, or Full Disk Access for mail, messages and other apps' data.")

_KEPT_IN_HOME = (
    *CREDENTIALS, ".docker", ".password-store", ".codex", ".claude/.credentials.json",
    "Library/Keychains", "Library/Cookies", "Library/Safari", "Library/Application Support/Google/Chrome",
    "Library/Application Support/Microsoft Edge", "Library/Application Support/BraveSoftware",
    "Library/Application Support/Arc", "Library/Application Support/Firefox", "Library/Application Support/1Password",
    "Library/Application Support/Bitwarden", "Library/Group Containers/2BUA8C4S2C.com.1password",
    "AppData/Local/Google/Chrome/User Data", "AppData/Local/Microsoft/Edge/User Data", "AppData/Local/BraveSoftware",
    "AppData/Local/Raphael/browser", "AppData/Local/Raphael Dev/browser",
    "Library/Application Support/Raphael/browser", "Library/Application Support/Raphael Dev/browser",
    "AppData/Roaming/Mozilla/Firefox", "AppData/Local/1Password", "AppData/Roaming/Bitwarden",
    "AppData/Roaming/Microsoft/Credentials", "AppData/Local/Microsoft/Credentials", "AppData/Roaming/Microsoft/Protect",
    "AppData/Roaming/Microsoft/Crypto", "AppData/Roaming/Microsoft/Vault", "AppData/Local/Microsoft/Vault",
)
_KEPT_SYSTEM = ("/etc/shadow", "/etc/master.passwd", "/etc/sudoers", "/private/etc/master.passwd", "/private/etc/sudoers",
                "/private/var/db/sudo", "/Library/Keychains")
_KEPT_NAME = re.compile(r"\.env(?:\.(?!example$|sample$|template$|dist$)[^.]+)*|id_(?:rsa|dsa|ecdsa|ed25519)"
                        r"|.+\.(?:pem|p12|pfx|kdbx|keychain|keychain-db|ppk|jks|keystore)", re.I)
_HEAVY_IN_HOME = ("Library", "AppData", ".Trash", ".cache", ".npm", ".cargo", ".rustup", ".local/share/Trash")
_HEAVY_NAMES = {".git", "node_modules", "__pycache__", ".venv", "venv", ".tox", ".mypy_cache", ".pytest_cache"}
_HEAVY_SYSTEM = ("/System", "/private", "/dev", "/proc", "/sys", "/Volumes/.timemachine", "/cores")
_TYPES = {"py": "py pyi", "js": "js mjs cjs jsx", "ts": "ts tsx mts cts", "md": "md markdown", "txt": "txt",
          "json": "json jsonl", "yaml": "yaml yml", "html": "html htm", "css": "css scss", "rust": "rs", "go": "go",
          "java": "java", "c": "c h", "cpp": "cpp cc cxx hpp hh h", "cs": "cs", "swift": "swift", "kotlin": "kt kts",
          "ruby": "rb", "php": "php", "sh": "sh bash zsh", "sql": "sql", "csv": "csv tsv", "xml": "xml", "toml": "toml"}


def _key(path):
    return str(path).replace("\\", "/").rstrip("/").casefold()


def _under(path, root):
    path, root = _key(path), _key(root)
    return path == root or path.startswith(root + "/")


def _home():
    return Path.home()


def _resolved(path):
    try:
        return os.path.realpath(path)
    except (OSError, ValueError):
        return str(path)


def _both(places):
    return list(dict.fromkeys(str(found) for place in places for found in (place, _resolved(place))))


class Kept:
    def __init__(self, home=None):
        homes = _both([home or _home()])
        places = [Path(root) / place for root in homes for place in _KEPT_IN_HOME] + [Path(place) for place in _KEPT_SYSTEM]
        system = os.environ.get("SystemRoot")
        if system:
            places.append(Path(system) / "System32" / "config")
        self.roots = list(dict.fromkeys(_key(found) for found in _both(places)))

    def __call__(self, path):
        key = _key(path)
        if any(key == root or key.startswith(root + "/") for root in self.roots):
            return True
        return any(_KEPT_NAME.fullmatch(part) for part in Path(path).parts[-1:])


def _asked(path, home):
    try:
        return work_area.absolute(path, home, home)
    except work_area.PathRefused:
        raise VmError("bad_path") from None


def place(path, home=None):
    try:
        return os.path.realpath(_asked(path, home or _home()))
    except (OSError, ValueError):
        raise VmError("bad_path") from None


def write_refusal(path, home=None):
    if not isinstance(path, str) or not path.strip() or "\x00" in path:
        return None
    return WriteFloor(home or _home()).refusal(path.strip())


def kept_place(path, home=None):
    home = home or _home()
    asked = _asked(path, home)
    judge = Kept(home)
    return judge(asked) or judge(os.path.realpath(asked))


class HostIO:
    async def file_request(self, target, request, *, answer_bytes=0):
        path = request["path"]
        roots = []
        if os.name == "nt":
            drive = os.path.splitdrive(path)[0].replace("\\", "/")
            path = path.replace("\\", "/")
            roots = [drive + "/"]
        return await asyncio.to_thread(files_guest.handle, {**request, "path": path, "roots": roots})


class OwnerFiles(Files):
    place = staticmethod(place)
    BINARY = "This file is not text, a picture or a PDF ({size:,} bytes), so read_file cannot show it."
    NOT_TEXT = "This file is not text in UTF-8 or UTF-16, so edit_file cannot change it in place."
    TOO_LARGE = "This file is {size:,} bytes; edit_file changes files of at most 10 MiB."
    PICTURE_TOO_LARGE = "This picture is {size:,} bytes; read_file shows pictures of at most 5 MiB."
    PDF_TOO_LARGE = "This PDF is {size:,} bytes; read_file reads PDFs of at most 20 MiB."

    def __init__(self, reads, run, redact=None):
        async def nothing():
            return None
        super().__init__(HostIO(), None, reads, run, nothing, redact=redact)


def _glob_pattern(pattern):
    if "/" not in pattern.strip("/"):
        pattern = "**/" + pattern.strip("/")
    out, index = [], 0
    while index < len(pattern):
        char = pattern[index]
        if pattern.startswith("**/", index):
            out.append("(?:.*/)?")
            index += 3
            continue
        if pattern.startswith("**", index):
            out.append(".*")
            index += 2
            continue
        if char == "*":
            out.append("[^/]*")
        elif char == "?":
            out.append("[^/]")
        elif char == "{":
            end = pattern.find("}", index)
            if end > index:
                out.append("(?:" + "|".join(re.escape(part) for part in pattern[index + 1:end].split(",")) + ")")
                index = end + 1
                continue
            out.append(re.escape(char))
        elif char == "[":
            end = pattern.find("]", index + 1)
            if end > index + 1:
                body = pattern[index + 1:end]
                out.append("[" + ("^" + body[1:] if body.startswith("!") else body) + "]")
                index = end + 1
                continue
            out.append(re.escape(char))
        else:
            out.append(re.escape(char))
        index += 1
    return re.compile("".join(out), re.I)


class Walk:
    def __init__(self, base, protected, home=None):
        self.base, self.protected, self.home = base, protected, home or _home()
        self.kept = Kept(self.home)
        self.heavy = _both([Path(root) / place for root in _both([self.home]) for place in _HEAVY_IN_HOME]
                           + [Path(place) for place in _HEAVY_SYSTEM])
        self.deadline = time.monotonic() + WALK_SECONDS
        self.cut = self.denied = False

    def expired(self):
        if not self.cut and time.monotonic() > self.deadline:
            self.cut = True
        return self.cut

    def _refused(self, full, folder=False):
        linked = os.path.islink(full) or getattr(os.path, "isjunction", lambda path: False)(full)
        if not linked:
            return self.kept(full) or self.protected(full)
        real = os.path.realpath(full)
        return self.kept(full) or self.kept(real) or self.protected(real)

    def _skipped(self, folder, name):
        full = os.path.join(folder, name)
        if name in _HEAVY_NAMES and not _under(self.base, full):
            return True
        if self._refused(full, folder=True):
            return True
        return any(_under(full, place) and not _under(self.base, place) for place in self.heavy)

    def files(self):
        if os.path.isfile(self.base):
            yield self.base
            return

        def refused(error):
            if isinstance(error, PermissionError):
                self.denied = True

        for folder, folders, names in os.walk(self.base, onerror=refused):
            taken = []
            for name in folders:
                if self.expired():
                    return
                if not self._skipped(folder, name):
                    taken.append(name)
            folders[:] = taken
            for name in names:
                if self.expired():
                    return
                full = os.path.join(folder, name)
                if not self._refused(full):
                    yield full
            if self.expired():
                return

    def note(self):
        notes = []
        if self.cut:
            notes.append(f"(The search stopped after {WALK_SECONDS} seconds. Use a narrower path.)")
        if self.denied:
            notes.append("(Some folders could not be opened." + (MAC_PRIVATE if sys.platform == "darwin" else "") + ")")
        return "\n".join(notes)


def _mtime(path):
    try:
        return os.stat(path).st_mtime
    except OSError:
        return 0


def _shown(path):
    return path.replace("\\", "/") if os.name == "nt" else path


def _searched(arguments, protected):
    home = _home()
    asked = _asked(arguments.get("path") or "~", home)
    base = os.path.realpath(asked)
    if not os.path.exists(base):
        raise Refused("path_missing", f"Path does not exist: {_shown(base)}")
    walk = Walk(base, protected, home=home)
    if walk.kept(asked) or walk.kept(base):
        raise Refused("kept", KEPT_WORDS)
    if protected(base):
        raise Refused("protected_data", PROTECTED)
    return base, walk


def glob_files(arguments, protected):
    base, walk = _searched(arguments, protected)
    pattern = _glob_pattern(arguments["pattern"])
    found = [path for path in walk.files() if pattern.fullmatch(os.path.relpath(path, base).replace("\\", "/"))]
    found.sort(key=_mtime, reverse=True)
    if not found:
        return PluginResult(True, text="\n".join(["No files found", walk.note()]).strip())
    text = "\n".join(_shown(path) for path in found[:GLOB_LIMIT])
    if len(found) > GLOB_LIMIT:
        text += "\n(Results are truncated. Consider using a more specific path or pattern.)"
    return PluginResult(True, text="\n".join([text, walk.note()]).strip())


def _type_pattern(name):
    extensions = _TYPES.get(name.casefold(), name).split()
    return re.compile(r".*\.(?:" + "|".join(re.escape(extension) for extension in extensions) + ")", re.I)


def _hits(text, lines, expression, spans, walk, mode):
    first = mode == "files_with_matches"
    if spans:
        ends = [match.start() for match in re.finditer("\n", text)]
        found = {}
        for match in expression.finditer(text):
            line = bisect.bisect_left(ends, match.start())
            found[line] = found.get(line, 0) + 1
            if first:
                break
        return sorted(found.items())
    found = []
    for index, line in enumerate(lines):
        if index % LINE_CHECK == LINE_CHECK - 1 and walk.expired():
            break
        if mode == "count":
            count = sum(1 for _ in expression.finditer(line))
            if count:
                found.append((index, count))
        elif expression.search(line):
            found.append((index, 1))
            if first:
                break
    return found


def grep_files(arguments, protected, redact=None):
    base, walk = _searched(arguments, protected)
    flags = re.MULTILINE | (re.IGNORECASE if arguments.get("ignore_case") else 0) | (re.DOTALL if arguments.get("multiline") else 0)
    try:
        expression = re.compile(arguments["pattern"], flags)
    except re.error as error:
        raise Refused("bad_pattern", f"The pattern is not a valid regular expression: {str(error)[:QUOTE_CHARS]}") from None
    spans = bool(arguments.get("multiline")) or "\n" in arguments["pattern"] or "\\n" in arguments["pattern"]
    chosen = _glob_pattern(arguments["glob"]) if arguments.get("glob") else None
    typed = _type_pattern(arguments["type"]) if arguments.get("type") else None
    mode = arguments.get("output_mode", "files_with_matches")
    numbers = arguments.get("line_numbers", True)
    context = arguments.get("context")
    before = arguments["before"] if arguments.get("before") is not None else context or 0
    after = arguments["after"] if arguments.get("after") is not None else context or 0
    files, rows, counts = [], [], []
    larger, huge = 0, 0
    for path in walk.files():
        relative = os.path.relpath(path, base).replace("\\", "/") if path != base else os.path.basename(path)
        if chosen and not chosen.fullmatch(relative) or typed and not typed.fullmatch(os.path.basename(path)):
            continue
        try:
            info = os.stat(path)
            if not stat.S_ISREG(info.st_mode):
                continue
            if info.st_size > GREP_FILE_BYTES:
                huge += 1
                continue
            if spans and info.st_size > WHOLE_FILE_BYTES:
                larger += 1
                continue
            with open(path, "rb") as stream:
                data = stream.read()
        except OSError as error:
            walk.denied = walk.denied or isinstance(error, PermissionError)
            continue
        if b"\x00" in data[:BINARY_PROBE]:
            continue
        text = data.decode("utf-8", errors="replace")
        lines = text.split("\n")
        found = _hits(text, lines, expression, spans, walk, mode)
        if not found:
            continue
        if mode == "files_with_matches":
            files.append(path)
            continue
        if mode == "count":
            counts.append((path, sum(count for _, count in found)))
            continue
        hits = [line for line, _ in found]
        marked, last = set(hits), None
        for hit in hits:
            start = max(0, hit - before) if last is None else max(hit - before, last + 1)
            for number in range(start, min(len(lines), hit + after + 1)):
                if last is not None and number > last + 1 and (before or after):
                    rows.append("--")
                last = number
                mark = ":" if number in marked else "-"
                line = lines[number].rstrip("\r")
                line = (redact(line) if redact else line)[:2000]
                rows.append(f"{_shown(path)}{mark}{number + 1}{mark}{line}" if numbers else f"{_shown(path)}{mark}{line}")
    offset, limit = arguments.get("offset", 0), arguments.get("head_limit", HEAD_LIMIT)
    note = walk.note()
    if huge:
        size = f"{GREP_FILE_BYTES / 1048576:g} MiB" if GREP_FILE_BYTES >= 1048576 else f"{GREP_FILE_BYTES:,} bytes"
        note = "\n".join(filter(None, [note, f"({huge:,} file{' was' if huge == 1 else 's were'} larger than {size} and not searched.)"]))
    if larger:
        size = f"{WHOLE_FILE_BYTES / 1048576:g} MiB" if WHOLE_FILE_BYTES >= 1048576 else f"{WHOLE_FILE_BYTES:,} bytes"
        note = "\n".join(filter(None, [note, f"({larger:,} file{' was' if larger == 1 else 's were'} larger than {size} "
                                             "and not searched: a pattern that may span lines takes smaller files only.)"]))
    if mode == "files_with_matches":
        if not files:
            return PluginResult(True, text="\n".join(["No files found", note]).strip())
        files.sort(key=_mtime, reverse=True)
        page, more = _paged([_shown(path) for path in files], offset, limit, walk.cut)
        head = f"Found {len(files):,}{'+' if walk.cut else ''} file{'s' if len(files) != 1 else ''}"
        return PluginResult(True, text="\n".join([head, *page, *([more] if more else []), *([note] if note else [])]))
    if mode == "count":
        if not counts:
            return PluginResult(True, text="\n".join(["No matches found", note]).strip())
        page, more = _paged(sorted(counts), offset, limit, walk.cut)
        text = "\n".join(f"{_shown(path)}:{count}" for path, count in page)
        text += (f"\n\nFound {sum(count for _, count in counts):,} total occurrences across {len(counts):,} "
                 f"file{'s' if len(counts) != 1 else ''}.")
        return PluginResult(True, text="\n".join([text, *([more] if more else []), *([note] if note else [])]))
    if not rows:
        return PluginResult(True, text="\n".join(["No matches found", note]).strip())
    page, more = _paged(rows, offset, limit, walk.cut)
    return PluginResult(True, text="\n".join([*page, *([more] if more else []), *([note] if note else [])]))


def _denied_words(result):
    if result.kind == "permission_denied":
        return PluginResult(False, result.kind, "Permission denied: the owner's account cannot open this path."
                            + (MAC_PRIVATE if sys.platform == "darwin" else ""))
    return result


class OwnerFileTools:
    def __init__(self, settings, data_floor):
        self.settings, self.data_floor = settings, data_floor
        self.member_folders = default_folders
        self.reads = FileReads()

    def work_project(self, member_id):
        from ..folders import choice
        try:
            return choice(self.settings, member_id)
        except (KeyError, TypeError, ValueError):
            return None

    def shared_path(self, path, member_id):
        return self.shared_in(path, self.shared_folders(member_id))

    def shared_folders(self, member_id):
        try:
            return list(self.member_folders(member_id))
        except (OSError, RuntimeError, ValueError, VmError):
            return []

    @staticmethod
    def shared_in(path, folders):
        from ..paths import local_storage_root
        try:
            resolved = Path(place(path))
            for folder in folders:
                root = local_storage_root(folder)
                if resolved.is_relative_to(root):
                    parts = resolved.relative_to(root).parts
                    return not any(part.casefold().startswith((".raphael-", ".browser-profiles"))
                                   or part.casefold() in (".raphael", "raphael.db", "raphael.db-wal", "raphael.db-shm")
                                   for part in parts) and not kept_place(path)
        except (OSError, RuntimeError, ValueError, VmError):
            pass
        return False

    def guard(self, member_id=None):
        from ..agent.data_floor import DataFloor
        floor = DataFloor(None, environ=self.data_floor.environ, core_root=self.data_floor.core_root)
        databases = []
        if self.data_floor.conn is not None:
            databases = [os.path.dirname(row[2]) for row in self.data_floor.conn.execute("PRAGMA database_list") if row[2]]

        folders = [] if member_id is None else self.shared_folders(member_id)

        def protected(path):
            try:
                return ((member_id is None or not self.shared_in(path, folders))
                        and (floor.protected(path) or any(_under(os.path.realpath(path), folder) for folder in databases)))
            except (OSError, ValueError):
                return False
        return protected

    def secrets(self):
        from ..agent.data_floor import SECRET, DataFloor
        floor = DataFloor(None, environ=self.data_floor.environ, core_root=self.data_floor.core_root)
        databases = set()
        if self.data_floor.conn is not None:
            databases = {os.path.normcase(os.path.realpath(row[2] + end))
                         for row in self.data_floor.conn.execute("PRAGMA database_list") if row[2] for end in ("", "-wal", "-shm")}

        def secret(path):
            try:
                return bool(SECRET.search(str(path))) and (floor.secret(path) or os.path.normcase(os.path.realpath(path)) in databases)
            except (OSError, ValueError):
                return False
        return secret

    def reach(self, arguments, member_id=0):
        try:
            path = place(arguments.get("path"))
            if kept_place(arguments["path"]):
                return None
        except (VmError, OSError, ValueError):
            return None
        return work_area.reach(self.settings, member_id, path, self.member_folders)

    def refusal(self, arguments, member_id):
        if words := write_refusal(arguments.get("path")):
            return words
        if self.settings.get("action_mode") != "bypass" and self.reach(arguments, member_id) == work_area.PROJECT:
            return work_area.UNCHOSEN_WORDS
        return None

    def writable(self, arguments, member_id=0):
        return self.reach(arguments, member_id) == "inside"

    def work_file(self, path, member_id):
        root = work_folder(self.settings, member_id, self.member_folders)
        asked = work_area.absolute(path, root, _home())
        resolved = place(asked)
        if not work_area.inside(resolved, (str(root),)) or kept_place(asked) or self.guard(member_id)(resolved):
            raise VmError("outside_workspace")
        return resolved

    async def call(self, name, arguments, *, approver, run, member_id=0, redact=None):
        try:
            if name in WRITES:
                if words := self.refusal(arguments, member_id):
                    return PluginResult(False, "kept" if words == CREDENTIAL_WORDS else "forbidden", words)
                if self.data_floor.protected(place(arguments["path"])) and not self.shared_path(arguments["path"], member_id):
                    from ..agent.data_floor import WRITE_REFUSAL
                    return PluginResult(False, "protected_data", WRITE_REFUSAL)
                if approver == "none":
                    return PluginResult(False, "approval_required", "This change needs the owner's approval in the app. "
                                        "Wait for that approval before trying it again.")
                if self.reach(arguments, member_id) == "outside" and approver != "user":
                    return PluginResult(False, "approval_required", OUTSIDE_WORDS)
            if name in ("glob", "grep") and not arguments.get("path") and (project := self.work_project(member_id)):
                arguments = {**arguments, "path": project}
            path = arguments.get("path")
            if name != "glob" and name != "grep" or path:
                if kept_place(path or "~"):
                    return PluginResult(False, "kept", KEPT_WORDS)
            if name == "glob":
                return await asyncio.to_thread(glob_files, arguments, self.secrets())
            if name == "grep":
                return await asyncio.to_thread(grep_files, arguments, self.secrets(), redact)
            files = OwnerFiles(self.reads, run, redact)
            result = await getattr(files, name)(arguments)
            return _denied_words(result)
        except Refused as error:
            return _refusal(error)
        except VmError as error:
            return PluginResult(False, str(error), "This path is not valid.")
        except OSError as error:
            return _denied_words(PluginResult(False, "permission_denied" if isinstance(error, PermissionError)
                                              else "file_unavailable", "The file could not be opened."))
