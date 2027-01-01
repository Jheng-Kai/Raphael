import base64
import bisect
from datetime import datetime, timezone
import hashlib
import itertools
from io import StringIO
import json
import posixpath
import re
from contextvars import ContextVar
from collections import OrderedDict
from dataclasses import dataclass

from ..agent.plugins import PluginResult
from ..services.attachments import Attachment, sniff_ok
from ..services.file_reader import decoded as decoded_text
from ..services.lines import read_lines
from ..worker.guards import result_limit
from ..work_area import TEAM_FILE_GUIDANCE, UNCHOSEN_WORDS
from .syntax import PARSE_CHARS, broken, introduced
from .vm import GUEST, VmError, exec_args

SEE = ContextVar("computer_file_images", default=None)
WINDOW = ContextVar("computer_file_window", default=None)
ENVELOPE_CHARS = 1000

MAX_EDIT_BYTES = 10 * 1024 * 1024
QUOTE_CHARS = 400
KEPT_RUNS = 64
READ_BYTES = 2 * 1024 * 1024
IMAGE_BYTES = 5 * 1024 * 1024
PDF_BYTES = 20 * 1024 * 1024
PDF_PAGES = 20
IMAGES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp"}
GLOB_LIMIT = 100
HEAD_LIMIT = 250
SEARCH_CHARS = 2_000_000
SEARCH_SECONDS = 55
SKIPPED = (".git", ".browser-profiles", ".raphael-checkpoints", ".raphael-jobs")

READ_FILE = {
    "description": "Read a file like Claude Code's Read. Paths are absolute or relative to /home/cua/workspace. Text: up to "
                   "limit lines (default 2000) from offset (1-based), truncated at 2000 chars per line. Line numbers and tabs "
                   "are display only. Continue at the returned offset. Images return pixels; PDF pages return text (e.g. 1-5, "
                   "max 20). Read before editing or writing.",
    "parameters": {"type": "object", "properties": {
        "path": {"type": "string", "minLength": 1, "maxLength": 4096},
        "offset": {"type": "integer", "minimum": 1},
        "limit": {"type": "integer", "minimum": 1},
        "pages": {"type": "string", "pattern": "^[0-9]{1,5}(-[0-9]{1,5})?$"}},
        "required": ["path"], "additionalProperties": False}}
WRITE_FILE = {
    "description": "Write a whole file like Claude Code's Write. Paths are absolute or relative to /home/cua/workspace; "
                   "creates parent folders. For existing files, read_file all of it this turn first; changes since the read are refused. "
                   "For partial changes use edit_file. Content can exceed the vm_exec command limit." + TEAM_FILE_GUIDANCE,
    "parameters": {"type": "object", "properties": {
        "path": {"type": "string", "minLength": 1, "maxLength": 4096},
        "content": {"type": "string"}},
        "required": ["path", "content"], "additionalProperties": False}}
EDIT_FILE = {
    "description": "Replace exact text like Claude Code's Edit. Use read_file this turn; later changes are refused. Include "
                   "indentation, omit read_file line numbers. old_string must occur once unless replace_all is set. Returns "
                   "numbered changed lines." + TEAM_FILE_GUIDANCE,
    "parameters": {"type": "object", "properties": {
        "path": {"type": "string", "minLength": 1, "maxLength": 4096},
        "old_string": {"type": "string"},
        "new_string": {"type": "string"},
        "replace_all": {"type": "boolean"}},
        "required": ["path", "old_string", "new_string"], "additionalProperties": False}}
FILE_HISTORY = {
    "description": "Use when the owner asks to undo, revert, put back or remove a turn's files. List, show prior text/diff, or restore all or selected files in workspace/team folder only.",
    "parameters": {"type": "object", "properties": {
        "action": {"type": "string", "enum": ["list", "show", "restore"]},
        "checkpoint": {"type": "string", "pattern": "^[0-9a-f]{32}$"},
        "path": {"type": "string", "minLength": 1, "maxLength": 4096},
        "paths": {"type": "array", "maxItems": 10000, "items": {"type": "string", "minLength": 1, "maxLength": 4096}}},
        "required": ["action"], "additionalProperties": False}}

GLOB = {
    "description": "Find files like Claude Code's Glob. Use gitignore-style patterns (e.g. **/*.py; without / matches at any "
                   "depth). path defaults to the workspace. Returns up to 100, newest first, including hidden files except "
                   "ignored paths, .git, .browser-profiles and .raphael-*.",
    "parameters": {"type": "object", "properties": {
        "pattern": {"type": "string", "minLength": 1, "maxLength": 1000},
        "path": {"type": "string", "minLength": 1, "maxLength": 4096}},
        "required": ["pattern"], "additionalProperties": False}}
_COUNT = {"type": "integer", "minimum": 0, "maximum": 1000}
GREP = {
    "description": "Search with ripgrep like Claude Code's Grep. Give a regex, optional path, glob or type. Set ignore_case or "
                   "multiline (dot matches newline). output_mode: files_with_matches (default, newest first), content "
                   "(line_numbers default on, after/before/context), or count. Page with offset and head_limit (250 by "
                   "default, 0 for all). Skips what glob skips. Use for searches instead of vm_exec.",
    "parameters": {"type": "object", "properties": {
        "pattern": {"type": "string", "minLength": 1, "maxLength": 4000},
        "path": {"type": "string", "minLength": 1, "maxLength": 4096},
        "glob": {"type": "string", "minLength": 1, "maxLength": 1000},
        "type": {"type": "string", "pattern": "^[A-Za-z0-9_+-]{1,40}$"},
        "output_mode": {"type": "string", "enum": ["files_with_matches", "content", "count"]},
        "ignore_case": {"type": "boolean"}, "line_numbers": {"type": "boolean"},
        "after": _COUNT, "before": _COUNT, "context": _COUNT,
        "multiline": {"type": "boolean"},
        "head_limit": {"type": "integer", "minimum": 0}, "offset": {"type": "integer", "minimum": 0}},
        "required": ["pattern"], "additionalProperties": False}}

DEFINITIONS = {"read_file": READ_FILE, "write_file": WRITE_FILE, "edit_file": EDIT_FILE,
               "file_history": FILE_HISTORY, "glob": GLOB, "grep": GREP}
FILE_READS = frozenset({"read_file", "glob", "grep"})
FILE_WRITES = frozenset({"write_file", "edit_file", "file_history"})
FILE_TOOLS = FILE_READS | FILE_WRITES

OVER_OTHER = ("This file is not text: write_file would put text in place of the {what} and lose it. Write to another path, or delete the "
              "file first if nothing of it should stay.")
NOT_READ = "File has not been read yet. Read it first before writing to it."
OTHERS_WORKED = ("Nothing was restored: someone else, or other work of yours, was also changing files on this computer then, so "
                 "some of these files may be theirs. List, then restore only the files this work changed, with paths.")
NO_WAY_BACK = "Nothing was restored: the files could not be kept first, so this undo could not be undone. Try again."
LOOK_FIRST = ("Nothing shows that this work alone wrote the files marked others_may_have_changed. Look at each with show, then restore "
              "those whose difference is only this work's, by paths.")
SHOWN_DOUBTFUL = ("Others may have changed this file too. Restore it only if this difference is all this work's; if you cannot tell, ask "
                  "the owner.")
NOT_KEPT = ("The files marked no_way_back were left as they are: their present version could not be kept, so undoing them could not be "
            "undone. Tell the owner if they must go back.")
CHANGED_LATER = "This file was changed again after this work ended, so it is not restored."
NOT_COVERED = 20
CHANGED = ("File has been modified since read, either by another member, a program or the owner. Read it again before "
           "attempting to write it.")
PARTLY_READ = ("Only a part of this file has been read: line {line:,} of {total:,} has not been shown. Read the rest first (read_file, "
               "offset {line}), or change only the part you mean with edit_file.")
NOT_SHOWN = ("read_file does not show line {line:,} of this file whole, so writing the file again would lose what it left out. Change "
             "only the part you mean with edit_file, or delete the file first if nothing of it should stay.")
MISSING = "File does not exist."
NOT_FOUND = "String to replace not found in file.\nString: {old}"
NOT_UNIQUE = ("Found {count} matches of the string to replace, but replace_all is false. To replace all occurrences, set "
              "replace_all to true. To replace only one occurrence, please provide more context to uniquely identify "
              "the instance.\nString: {old}")
SAME = "No changes to make: old_string and new_string are exactly the same."
EXISTS = "Cannot create new file - file already exists."
NOT_TEXT = ("This file is not text in UTF-8 or UTF-16, so edit_file cannot change it in place. Use vm_exec with a "
            "program that understands its format.")
TOO_LARGE = "This file is {size:,} bytes; edit_file changes files of at most 10 MiB. Use vm_exec for a larger one."
BINARY = ("This file is not text, a picture or a PDF ({size:,} bytes), so read_file cannot show it. Use vm_exec with a "
          "program that understands its format.")
NOT_A_FILE = {"directory": "This path is a folder, not a file.",
              "link": "This path is a link. Use the path it points to.",
              "other": "This path is not a regular file."}
GUEST_ERRORS = {"outside": "outside_work_area", "unchosen": "forbidden", "EACCES": "permission_denied", "EPERM": "permission_denied", "ELOOP": "link", "ENOTDIR": "not_a_folder",
                "EISDIR": "not_a_file", "ENOSPC": "disk_full", "busy": "busy", "EROFS": "read_only", "EINVAL": "bad_path",
                "ENAMETOOLONG": "bad_path"}
GUEST_WORDS = {"outside_work_area": "This path leads out of your work folder onto the owner's PC (a link in the computer does), "
                                     "so it was not written. Write at the path it leads to: the owner is asked about that.",
               "forbidden": UNCHOSEN_WORDS,
               "permission_denied": "Permission denied: the computer's user cannot open this path.",
               "link": "A folder on this path is a link, which is not followed inside the workspace or the team folder.",
               "not_a_folder": "A part of this path is a file, not a folder.",
               "not_a_file": "This path is a folder, not a file.",
               "busy": "Another change in this folder was still being written, so nothing was written. Try again.",
               "disk_full": "The disk is full.", "read_only": "This place is read-only.", "bad_path": "This path is not valid."}


def guest_path(path):
    if not isinstance(path, str) or "\x00" in path or not path.strip():
        raise VmError("bad_path")
    path = path.strip()
    if path == "~" or path.startswith("~/"):
        path = "/home/cua" + path[1:]
    joined = path if path.startswith("/") else f"{GUEST}/{path}"
    return "/" + posixpath.normpath(joined).lstrip("/")


@dataclass(frozen=True)
class Part:
    total: int
    shown: tuple = ()
    hidden: frozenset = frozenset()
    other: str = ""

    def joined(self, other):
        rows = []
        for first, last in sorted((*self.shown, *other.shown)):
            if rows and first <= rows[-1][1] + 1:
                rows[-1] = (rows[-1][0], max(rows[-1][1], last))
            elif first <= last:
                rows.append((first, last))
        return Part(self.total, tuple(rows), frozenset((*(line for line in self.hidden if not other.showed(line)),
                                                        *(line for line in other.hidden if not self.showed(line)))), self.other or other.other)

    def showed(self, line):
        return line not in self.hidden and any(first <= line <= last for first, last in self.shown)

    def unread(self):
        if self.other:
            return 0, OVER_OTHER
        line = 1
        for first, last in self.shown:
            if first > line:
                break
            line = max(line, last + 1)
        if line <= self.total:
            return line, PARTLY_READ
        return (min(self.hidden), NOT_SHOWN) if self.hidden else None

    def edited(self, text, spans, previewed):
        total = text.count("\n") + (not text.endswith("\n") and bool(text))
        if self.unread() is None:
            return Part(total, ((1, total),) if total else ())
        ends, shifts = [end for _, end, _ in spans], [0, *itertools.accumulate(grown for _, _, grown in spans)]
        shown, hidden = [], set()
        for first, last in self.shown:
            at = bisect.bisect_left(ends, first)
            if at < len(spans) and spans[at][0] < first:
                first = ends[at] + 1
            at = bisect.bisect_left(ends, last)
            if at < len(spans) and spans[at][0] <= last < ends[at]:
                last = spans[at][0] - 1
            if first <= last:
                shown.append((first + shifts[bisect.bisect_left(ends, first)], last + shifts[bisect.bisect_right(ends, last)]))
        for line in self.hidden:
            at = bisect.bisect_left(ends, line)
            if at < len(spans) and spans[at][0] <= line:
                hidden.update(range(spans[at][0] + shifts[at], ends[at] + shifts[at + 1] + 1))
            else:
                hidden.add(line + shifts[at])
        return Part(total, (previewed,) if previewed else ()).joined(Part(total, tuple(shown), frozenset(hidden)))


def edited_spans(text, old, new, every):
    spans, line, at, found = [], 1, 0, text.find(old)
    tail = old.endswith("\n") and new.endswith("\n")
    grown = new.count("\n") - old.count("\n")
    total = text.count("\n") + (not text.endswith("\n"))
    while found != -1:
        first = line + text.count("\n", at, found)
        line, at = first + old.count("\n"), found + len(old)
        last = max(first, min(line - tail, total))
        if spans and first <= spans[-1][1]:
            spans[-1] = (spans[-1][0], max(last, spans[-1][1]), spans[-1][2] + grown)
        else:
            spans.append((first, last, grown))
        found = text.find(old, at) if every else -1
    return spans


class FileReads:
    def __init__(self, runs=KEPT_RUNS):
        self.runs, self.limit = OrderedDict(), runs

    def seen(self, run, path):
        return self.runs.get(run, {}).get(path, (None, None))[0]

    def part(self, run, path):
        return self.runs.get(run, {}).get(path, (None, None))[1]

    def saw(self, run, path, digest, part=None):
        kept = self.runs.setdefault(run, {})
        if path in kept and kept[path][0] == digest and part is not None:
            part = part.joined(kept[path][1]) if kept[path][1] is not None else None
        kept[path] = (digest, part)
        self.runs.move_to_end(run)
        while len(self.runs) > self.limit:
            self.runs.popitem(last=False)


BOMS = ((b"\xef\xbb\xbf", "utf-8"), (b"\xff\xfe", "utf-16-le"), (b"\xfe\xff", "utf-16-be"))


def decoded(data):
    for bom, encoding in BOMS:
        if data.startswith(bom):
            try:
                return data[len(bom):].decode(encoding), (bom, encoding)
            except UnicodeDecodeError:
                return None
    try:
        return data.decode("utf-8"), (b"", "utf-8")
    except UnicodeDecodeError:
        return None


def encoded(text, form):
    bom, encoding = form
    return bom + text.encode(encoding)


def numbered(text, first, last):
    lines = text.split("\n")
    return "\n".join(f"{number:6}\t{lines[number - 1].rstrip(chr(13))}"
                     for number in range(max(1, first), min(len(lines), last) + 1))


_BARE_LINE_END = re.compile(r"(?<!\r)\n")


def quoted(text):
    return text if len(text) <= QUOTE_CHARS else text[:QUOTE_CHARS] + f"… ({len(text):,} characters)"


class Refused(Exception):
    def __init__(self, kind, words):
        super().__init__(kind)
        self.kind, self.words = kind, words


def _mixed_edit(text, plain, old, new):
    breaks = (match.start() - index for index, match in enumerate(re.finditer("\r\n", text)))
    next_break, added = next(breaks, len(plain)), 0

    def original(position):
        nonlocal next_break, added
        while next_break < position:
            added += 1
            next_break = next(breaks, len(plain))
        return position + added

    result = StringIO()
    at, following = 0, -1
    for match in re.finditer(re.escape(old), plain):
        start, end = original(match.start()), original(match.end())
        result.write(text[at:start])
        endings = iter(re.findall(r"\r?\n", text[start:end]))
        if following < end:
            following = text.find("\n", end)
            if following < 0:
                following = len(text)
        extra = "\r\n" if text[following - 1:following] == "\r" else "\n"
        result.write(re.sub("\n", lambda _: next(endings, extra), new))
        at = end
    result.write(text[at:])
    return result.getvalue()


def replaced(text, old, new, replace_all):
    given = old
    plain, old, new = (value.replace("\r\n", "\n") for value in (text, old, new))
    if old == new:
        raise Refused("no_change", SAME)
    count = plain.count(old)
    if not count:
        raise Refused("string_not_found", NOT_FOUND.format(old=quoted(given)))
    if count > 1 and not replace_all:
        raise Refused("string_not_unique", NOT_UNIQUE.format(count=count, old=quoted(given)))
    if "\r\n" not in text or not any(char in old + new for char in "\r\n"):
        changed = text.replace(old, new)
    elif not _BARE_LINE_END.search(text):
        changed = plain.replace(old, new).replace("\n", "\r\n")
    else:
        changed = _mixed_edit(text, plain, old, new)
    return changed, count, plain, old, new


def _refusal(error):
    return PluginResult(False, error.kind, error.words)


def _guest_failure(answer):
    kind = GUEST_ERRORS.get(answer.get("error"), "file_unavailable")
    return PluginResult(False, kind, GUEST_WORDS.get(kind, "The file could not be opened."))


class Files:
    place = staticmethod(guest_path)
    BINARY, NOT_TEXT, TOO_LARGE = BINARY, NOT_TEXT, TOO_LARGE
    PICTURE_TOO_LARGE = ("This picture is {size:,} bytes; read_file shows pictures of at most 5 MiB. Make a smaller copy "
                         "with vm_exec and read that.")
    PDF_TOO_LARGE = "This PDF is {size:,} bytes; read_file reads PDFs of at most 20 MiB. Use vm_exec (pdftotext, python3) for a larger one."

    def __init__(self, vm, target, reads, run, checkpoint, history=None, allowed=None, refused=None, guard=None, redact=None):
        self.vm, self.target, self.reads, self.run, self.checkpoint, self.history = vm, target, reads, run, checkpoint, history
        self.redact = redact
        self.guard = guard
        self.allowed = allowed
        self.refused = refused

    async def look(self, path, limit=0, line=1, *, text=False):
        return await self.vm.file_request(self.target, {"action": "read", "path": path, "limit": limit, "line": line,
                                                        **({"text": True} if text else {})}, answer_bytes=limit)

    def _missing(self, answer):
        near = answer.get("near") or []
        return PluginResult(False, "file_missing", MISSING + (f" Names near it: {', '.join(near)}." if near else ""))

    async def read_file(self, arguments):
        path = self.place(arguments["path"])
        extension = posixpath.splitext(path)[1].lower()
        whole = IMAGE_BYTES if extension in IMAGES else PDF_BYTES if extension == ".pdf" else 0
        offset = arguments.get("offset", 1)
        answer = await self.look(path, whole or READ_BYTES, 1 if whole else offset, text=not whole)
        if "error" in answer:
            return _guest_failure(answer)
        if not answer["exists"]:
            return self._missing(answer)
        if answer["kind"] == "directory":
            names = answer.get("names") or []
            return PluginResult(False, "not_a_file", "This path is a folder, not a file. Use glob to list it" +
                                (f"; its first names: {', '.join(names)}." if names else "."))
        if answer["kind"] != "file":
            return PluginResult(False, "not_a_file", NOT_A_FILE.get(answer["kind"], NOT_A_FILE["other"]))
        data = base64.b64decode(answer["data"], validate=True)
        mime = IMAGES.get(extension)
        if mime is None and answer.get("start_line", 1) == 1:
            mime = next((kind for kind in dict.fromkeys(IMAGES.values()) if sniff_ok(kind, data)), None)
            if (mime or data.startswith(b"%PDF-")) and answer.get("cut"):
                answer = await self.look(path, IMAGE_BYTES if mime else PDF_BYTES)
                if "error" in answer or answer.get("kind") != "file":
                    return PluginResult(False, "file_unavailable", "The file changed while it was read. Read it again.")
                data = base64.b64decode(answer["data"], validate=True)
        if mime and sniff_ok(mime, data):
            result, part = await self._picture(path, mime, data, answer), Part(0, other="picture")
        elif extension == ".pdf" or data.startswith(b"%PDF-"):
            result, part = await self._pdf(path, data, answer, arguments.get("pages")), Part(0, other="PDF")
        else:
            result, part = self._text(data, answer, offset, arguments.get("limit"))
        if result.ok:
            self.reads.saw(self.run, path, answer["sha256"], part)
        return result

    def _text(self, data, answer, offset, limit):
        cut = answer.get("cut", False)
        if cut and b"\n" in data:
            data = data[:data.rindex(b"\n") + 1]
        found = decoded_text(data, partial=cut)
        if found is None:
            return PluginResult(False, "not_text", self.BINARY.format(size=answer["size"])), None
        text = self.redact(found[0]) if self.redact else found[0]
        first = answer.get("start_line") or offset
        lines = read_lines(text, offset=offset, limit=limit, first=first, total=answer.get("total_lines"), partial=cut,
                           room=result_limit("read_file", WINDOW.get()) - ENVELOPE_CHARS)
        real, shown = found[0].split("\n"), text.split("\n")
        hidden = frozenset(number for number in range(offset, offset + lines["lines"])
                           if len(real) != len(shown) or real[number - first] != shown[number - first]
                           or number in lines.get("cut_lines", ()))
        body = "\n".join(part for part in (lines["text"], lines.get("note")) if part)
        if self.redact:
            rows, body = body.split("\n"), self.redact(body)
            kept = body.split("\n")
            hidden |= {offset + index for index in range(lines["lines"]) if len(kept) != len(rows) or kept[index] != rows[index]}
        part = Part(lines["total_lines"], ((offset, offset + lines["lines"] - 1),) if lines["lines"] else (), hidden)
        return PluginResult(True, text=body), part

    def _whole(self, reply):
        return (len(json.dumps(reply, ensure_ascii=False)) <= result_limit("edit_file", WINDOW.get()) - ENVELOPE_CHARS
                and (self.redact is None or self.redact(reply) == reply))

    async def _picture(self, path, mime, data, answer):
        if answer["size"] > IMAGE_BYTES:
            return PluginResult(False, "too_large", self.PICTURE_TOO_LARGE.format(size=answer["size"]))
        words = f"Picture {path} ({mime}, {answer['size']:,} bytes)."
        see = SEE.get()
        if see is not None and not see[0]():
            ok, text, kind = await see[1]([Attachment(posixpath.basename(path), mime, data)])
            if not ok:
                return PluginResult(False, kind or "vision_unavailable",
                                    words + " Your model does not read pictures, and the picture reader could not read it.")
            return PluginResult(True, text=f"{words} What the picture reader sees in it:\n{text}")
        return PluginResult(True, text=words + " It is attached as an image.",
                            blocks=[{"type": "image", "data": base64.b64encode(data).decode(), "mimeType": mime}])

    async def _pdf(self, path, data, answer, pages):
        import asyncio
        from ..services.common import ServiceError
        from ..services.pdf import page_texts
        if answer["size"] > PDF_BYTES:
            return PluginResult(False, "too_large", self.PDF_TOO_LARGE.format(size=answer["size"]))
        try:
            count, texts, unread = await asyncio.to_thread(page_texts, data)
        except ServiceError as error:
            words = {"encrypted": "This PDF is locked with a password."}.get(error.kind, "This PDF could not be read.")
            return PluginResult(False, "bad_pdf" if error.kind != "encrypted" else "encrypted", words)
        first, _, last = (pages or "1").partition("-")
        first = max(1, int(first))
        last = int(last) if last else (first if pages else max(1, min(count, PDF_PAGES)))
        if last < first or last - first + 1 > PDF_PAGES:
            return PluginResult(False, "bad_arguments", f"Give pages as a range of at most {PDF_PAGES}, such as \"1-20\".")
        chosen = [(number, text) for number, text in texts if first <= number <= last]
        parts = [f"[Page {number}]\n{text}" for number, text in chosen]
        missing = [number for number in unread if first <= number <= last]
        if missing:
            parts.append(f"[Pages with no text layer (scans) in this range: {', '.join(map(str, missing))}.]")
        if not parts:
            parts.append(f"[The PDF has {count} pages; there is no page {first}.]" if first > count else "[No text in these pages.]")
        if last < count:
            parts.append(f"[Pages {first}-{last} of {count} are shown. Read on with read_file (pages \"{last + 1}-"
                         f"{min(count, last + PDF_PAGES)}\").]")
        return PluginResult(True, text=f"PDF {path}, {count} pages.\n" + "\n\n".join(parts))

    def current(self, path, answer):
        seen = self.reads.seen(self.run, path)
        if seen is None:
            raise Refused("not_read", NOT_READ)
        if seen != answer["sha256"]:
            raise Refused("changed_since_read", CHANGED)

    async def put(self, path, data, expected, part=None):
        allowed, refused = self.allowed, self.refused
        if self.guard is not None and (verdict := self.guard()[0]) is not None:
            raise Refused(*verdict)
        await self.checkpoint()
        inside = None
        if self.guard is not None:
            verdict, allowed, refused, inside = self.guard()
            if verdict is not None:
                raise Refused(*verdict)
        answer = await self.vm.file_request(self.target, {"action": "write", "path": path, "expected": expected,
                                                          "data": base64.b64encode(data).decode(),
                                                          **({} if allowed is None else {"allowed": allowed}),
                                                          **({"refused": refused, "inside": inside or []} if refused else {})},
                                            **({} if self.guard is None else {"recheck": lambda: self.guard()[0]}))
        if answer.get("error") == "refused":
            raise Refused(*answer["verdict"])
        if answer.get("error") == "changed":
            raise Refused("changed_since_read", CHANGED)
        if answer.get("error") == "not_a_file":
            raise Refused("not_a_file", NOT_A_FILE.get(answer.get("kind"), NOT_A_FILE["other"]))
        if "error" in answer:
            return None, answer
        self.reads.saw(self.run, path, answer["sha256"], part)
        return answer, None

    async def write_file(self, arguments):
        path = self.place(arguments["path"])
        data = arguments["content"].encode("utf-8")
        try:
            answer = await self.look(path)
            if "error" in answer:
                return _guest_failure(answer)
            if answer["exists"]:
                if answer["kind"] != "file":
                    raise Refused("not_a_file", NOT_A_FILE.get(answer["kind"], NOT_A_FILE["other"]))
                self.current(path, answer)
                part = self.reads.part(self.run, path)
                if part is not None and (unread := part.unread()):
                    raise Refused("not_text" if part.other else "partly_read", unread[1].format(line=unread[0], total=part.total, what=part.other))
            note = await self._broken_by(path, answer, arguments["content"])
            written, failed = await self.put(path, data, answer.get("sha256") or "absent")
        except Refused as error:
            return _refusal(error)
        if failed:
            return _guest_failure(failed)
        lines = arguments["content"].count("\n") + (not arguments["content"].endswith("\n") and bool(arguments["content"]))
        if written["created"]:
            return PluginResult(True, text=self._noted(f"File created successfully at: {path} ({lines:,} lines, {written['size']:,} bytes)", note))
        return PluginResult(True, text=self._noted(f"The file {path} has been overwritten ({lines:,} lines, {written['size']:,} bytes).", note))

    async def _broken_by(self, path, answer, content):
        if not broken(path, content):
            return ""
        if not answer["exists"]:
            return introduced(path, None, content)
        if answer.get("size", 0) > PARSE_CHARS * 4:
            return ""
        earlier = await self.look(path, PARSE_CHARS * 4)
        if "error" in earlier or earlier.get("cut") or earlier.get("sha256") != answer.get("sha256"):
            return ""
        before = decoded(base64.b64decode(earlier["data"], validate=True))
        return "" if before is None else introduced(path, before[0], content)

    def _noted(self, reply, note):
        if note and self.redact:
            note = self.redact(note)
        return reply + "\n\n" + note if note else reply

    async def edit_file(self, arguments):
        path = self.place(arguments["path"])
        old, new, replace_all = arguments["old_string"], arguments["new_string"], arguments.get("replace_all", False)
        try:
            answer = await self.look(path, MAX_EDIT_BYTES)
            if "error" in answer:
                return _guest_failure(answer)
            if not answer["exists"]:
                if old:
                    return self._missing(answer)
                written, failed = await self.put(path, new.encode("utf-8"), "absent")
                return _guest_failure(failed) if failed else PluginResult(
                    True, text=self._noted(f"File created successfully at: {path}", introduced(path, None, new)))
            if answer["kind"] != "file":
                raise Refused("not_a_file", NOT_A_FILE.get(answer["kind"], NOT_A_FILE["other"]))
            if answer["size"] > MAX_EDIT_BYTES:
                raise Refused("too_large", self.TOO_LARGE.format(size=answer["size"]))
            self.current(path, answer)
            part = self.reads.part(self.run, path)
            if part is not None and part.other:
                raise Refused("not_text", self.NOT_TEXT)
            data = base64.b64decode(answer["data"], validate=True)
            if hashlib.sha256(data).hexdigest() != answer["sha256"]:
                raise Refused("changed_since_read", CHANGED)
            text = decoded(data)
            if text is None:
                raise Refused("not_text", self.NOT_TEXT)
            text, form = text
            if not old:
                if text:
                    raise Refused("file_exists", EXISTS)
                changed, count, plain, matched, inserted = new, 1, text, "", new
            else:
                changed, count, plain, matched, inserted = replaced(text, old, new, replace_all)
            first = plain.count("\n", 0, plain.index(matched)) + 1
            around = max(1, first - 4), min(changed.count("\n") + 1, first + inserted.count("\n") + 4)
            what = f"{count} occurrences were replaced" if count > 1 else "Here is the edited part"
            reply = self._noted(f"The file {path} has been updated. {what}; `cat -n` of the lines around the first "
                                f"edit:\n{numbered(changed, *around)}", introduced(path, text, changed))
            if part is not None:
                part = part.edited(changed, edited_spans(plain, matched, inserted, replace_all) if matched else [],
                                   around if self._whole(reply) else None)
            written, failed = await self.put(path, encoded(changed, form), answer["sha256"], part)
        except Refused as error:
            return _refusal(error)
        return _guest_failure(failed) if failed else PluginResult(True, text=reply)

    async def file_history(self, arguments):
        action = arguments["action"]
        metadata = {"member": self.run[1]}
        if action != "list":
            metadata["id"] = arguments["checkpoint"]
        if action == "show":
            metadata["path"] = guest_path(arguments["path"])
        if action == "restore":
            if "paths" in arguments:
                metadata["paths"] = [guest_path(path) for path in arguments["paths"]]
            try:
                await self.checkpoint(arguments["checkpoint"])
            except VmError as error:
                return PluginResult(False, str(error), NO_WAY_BACK if str(error) == "checkpoint_unavailable" else "")
            metadata["shown"] = {path: self.reads.seen(self.run, (arguments["checkpoint"], path)) for path in metadata.get("paths", ())
                                 if (arguments["checkpoint"], path) in self.reads.runs.get(self.run, {})}
        try:
            result = (await self.history(action, metadata) if self.history else
                      await self.vm.checkpoint(self.target, action, **metadata))
        except (VmError, OSError, TimeoutError):
            return PluginResult(False, "checkpoint_unavailable", "File history is unavailable right now.")
        if isinstance(result, dict) and result.get("refused") == "others_worked":
            return PluginResult(False, "others_worked", OTHERS_WORKED)
        if action == "show" and isinstance(result, dict) and "now" in result:
            self.reads.saw(self.run, (arguments["checkpoint"], metadata["path"]), result.pop("now"))
        if action in ("show", "restore") and isinstance(result, dict):
            doubtful = result.pop("unsure", False) or "others_may_have_changed" in result.get("reasons", {}).values()
            if result.pop("later", False):
                result["note"] = CHANGED_LATER
            elif doubtful:
                result["note"] = SHOWN_DOUBTFUL if action == "show" else LOOK_FIRST
            elif "no_way_back" in result.get("reasons", {}).values():
                result["note"] = NOT_KEPT
        if action == "list":
            result = [{"id": item["id"], "turn": item["turn"],
                       "when": datetime.fromtimestamp(item["created"] / 1000, timezone.utc).isoformat(),
                       "restored": item["state"] == "restored",
                       **({"others_worked_meanwhile": True} if item.get("others") else {}),
                       **({"not_covered": item["uncovered"][:NOT_COVERED]} if item.get("partial") and item.get("uncovered") else {}),
                       "files": [{**{key: file[key] for key in ("path", "change", "added", "removed")},
                                  **({"changed_again_later": True} if file.get("later") else {}),
                                  **({"others_may_have_changed": True} if file.get("unsure") else {})}
                                 for file in item["files"]]}
                      for item in result]
        return PluginResult(True, text=json.dumps(result, ensure_ascii=False))


SEARCH = ('if [ -d "$1" ]; then cd "$1" || exit 3; shift; set -- "$@" .; '
          'elif [ -e "$1" ]; then cd "$(dirname "$1")" || exit 3; base=$(basename "$1"); shift; set -- "$@" -- "$base"; '
          'else exit 3; fi; printf "%s\\n" "$PWD"; '
          f'exec timeout --signal=TERM --kill-after=1 {SEARCH_SECONDS} rg "$@"')
_NUMBERED = re.compile(r"(\d+)([:-])")


def _skipping(chosen=None):
    globs = ["--glob", chosen] if chosen else []
    for name in SKIPPED:
        globs += ["--glob", "!" + name]
    return globs


def grep_flags(arguments):
    mode = arguments.get("output_mode", "files_with_matches")
    flags = ["--hidden", "--null", "--no-messages", "--color=never"]
    if arguments.get("ignore_case"):
        flags.append("--ignore-case")
    if arguments.get("multiline"):
        flags += ["--multiline", "--multiline-dotall"]
    if arguments.get("type"):
        flags += ["--type", arguments["type"]]
    if mode == "files_with_matches":
        flags += ["--files-with-matches", "--sortr=modified"]
    elif mode == "count":
        flags += ["--count-matches", "--with-filename", "--sort=path"]
    else:
        flags += ["--with-filename", "--no-heading", "--sort=path", "--max-columns=2000", "--max-columns-preview",
                  "--line-number" if arguments.get("line_numbers", True) else "--no-line-number"]
        for key, flag in (("after", "--after-context"), ("before", "--before-context")):
            if arguments.get(key) is not None:
                flags += [flag, str(arguments[key])]
        context = arguments.get("context")
        if context is not None:
            flags += ["--context", str(context)]
    return mode, [*flags, *_skipping(arguments.get("glob")), "--regexp", arguments["pattern"]]


def _absolute(base, relative):
    return posixpath.normpath(posixpath.join(base, relative))


def _paged(entries, offset, limit, cut):
    page = entries[offset:offset + limit] if limit else entries[offset:]
    end = offset + len(page)
    if end < len(entries) or cut and page:
        total = f"{len(entries):,}{'+' if cut else ''}"
        return page, f"[Showing results {offset + 1}-{end} of {total}. Call again with offset {end} for the next ones.]"
    return page, ""


class Search:
    def __init__(self, mode, offset, limit):
        self.mode, self.offset, self.limit = mode, offset, limit
        self.separator = b"\0" if mode == "files_with_matches" else b"\n"
        self.base, self.pending = None, b""
        self.rows, self.total, self.occurrences = [], 0, 0
        self.room = SEARCH_CHARS

    def feed(self, chunk):
        data = self.pending + chunk
        if self.base is None:
            base, end, rest = data.partition(b"\n")
            if end:
                self.base = base.decode("utf-8", "replace")
                data = rest
        if self.base is None:
            self.pending = data
        else:
            rows = data.split(self.separator)
            self.pending = rows.pop()
            for row in rows:
                if row:
                    self.add(row)
        if len(self.pending) > SEARCH_CHARS:
            raise Refused("search_failed", "A search result was too long. Narrow the search.")

    def add(self, row):
        if self.mode == "count":
            _, separator, count = row.partition(b"\0")
            if not separator:
                return
            if count.isdigit():
                self.occurrences += int(count)
        self.total += 1
        if self.total <= self.offset or self.limit and len(self.rows) >= self.limit or self.room <= 0:
            return
        value = row.decode("utf-8", "replace")
        self.room -= len(value) + 1
        if self.room >= 0 or not self.rows:
            self.rows.append(value)

    def more(self):
        end = self.offset + len(self.rows)
        if end < self.total:
            return [f"[Showing results {self.offset + 1}-{end} of {self.total:,}. Call again with offset {end} for the next ones.]"]
        return []


async def search(vm, target, path, flags, page):
    folder = guest_path(path or GUEST)
    result = await vm.run_for(target, exec_args(target, ["sh", "-c", SEARCH, "sh", folder, *flags]),
                              timeout=SEARCH_SECONDS + 5, limit=SEARCH_CHARS, stdout=page.feed)
    if result.code == 3:
        raise Refused("path_missing", f"Path does not exist: {folder}")
    if result.code == 124:
        raise Refused("search_timeout", f"The search took longer than {SEARCH_SECONDS} seconds. Narrow path, glob or type.")
    if page.pending and page.base is not None and not result.truncated:
        page.add(page.pending)
    if result.code not in (0, 1) and not page.total:
        words = result.stderr.strip()[:QUOTE_CHARS] or f"ripgrep ended with code {result.code}."
        raise Refused("search_failed", words)
    return page


async def glob_files(vm, target, arguments):
    try:
        flags = ["--files", "--hidden", "--null", "--sortr=modified", *_skipping(arguments["pattern"])]
        found = await search(vm, target, arguments.get("path"), flags, Search("files_with_matches", 0, GLOB_LIMIT))
    except Refused as error:
        return _refusal(error)
    if not found.rows:
        return PluginResult(True, text="No files found")
    text = "\n".join(_absolute(found.base, row) for row in found.rows)
    if found.more():
        text += "\n(Results are truncated. Consider using a more specific path or pattern.)"
    return PluginResult(True, text=text)


async def grep_files(vm, target, arguments):
    mode, flags = grep_flags(arguments)
    page = Search(mode, arguments.get("offset", 0), arguments.get("head_limit", HEAD_LIMIT))
    try:
        await search(vm, target, arguments.get("path"), flags, page)
    except Refused as error:
        return _refusal(error)
    plural = "s" if page.total != 1 else ""
    if mode == "files_with_matches":
        if not page.rows:
            return PluginResult(True, text="No files found")
        files = [_absolute(page.base, row) for row in page.rows]
        return PluginResult(True, text="\n".join([f"Found {page.total:,} file{plural}", *files, *page.more()]))
    if not page.rows:
        return PluginResult(True, text="No matches found")
    rows = []
    for row in page.rows:
        name, separator, rest = row.partition("\0")
        if not separator:
            rows.append(row)
            continue
        where = _absolute(page.base, name)
        numbered = _NUMBERED.match(rest)
        rows.append(f"{where}{numbered.group(2) if numbered else ':'}{rest}")
    if mode == "count":
        rows.append(f"\nFound {page.occurrences:,} total occurrences across {page.total:,} file{plural}.")
    return PluginResult(True, text="\n".join([*rows, *page.more()]))


async def call(vm, target, name, arguments, reads, run, checkpoint, history=None, allowed=None, refused=None, guard=None, redact=None):
    if name == "glob":
        return await glob_files(vm, target, arguments)
    if name == "grep":
        return await grep_files(vm, target, arguments)
    files = Files(vm, target, reads, run, checkpoint, history, allowed, refused, guard, redact)
    if name == "file_history":
        return await files.file_history(arguments)
    if name == "read_file":
        return await files.read_file(arguments)
    if name == "write_file":
        return await files.write_file(arguments)
    if name == "edit_file":
        return await files.edit_file(arguments)
    raise VmError("tool_changed")
