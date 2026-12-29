import asyncio
import ipaddress
import json
import logging
import mimetypes
import re
from collections.abc import Awaitable, Callable, Mapping, Sequence
from contextvars import ContextVar
from dataclasses import dataclass, replace
from pathlib import Path, PurePosixPath, PureWindowsPath
from urllib.parse import unquote, urlsplit

from ..services.attachment_store import turn_scope
from ..services.attachments import Attachment as File
from .words import words

logger = logging.getLogger(__name__)

LOCAL_ENDINGS = frozenset(
    "local localhost internal lan home corp intranet private localdomain arpa invalid test".split()
)
MAX_LINKED_FILES = 10
LINKED_FILE_BYTES = 50 * 1024 * 1024
MAX_LINKED_BYTES = 100 * 1024 * 1024

PATH, ATTACHMENT, PAGE, LOCAL = "path", "attachment", "page", "local"
Find = Callable[[str, str], Awaitable[File | None]]
DELIVERY_TURN = ContextVar("linked_file_delivery_turn", default=None)

_ADDRESS = r"[!#-&(-;=?-_a-~]"
_PATH_CHAR = r"[^\s<>\"'`|*?()\[\]{}（）、。，；：！？「」『』【】《》〈〉]"
_ROOTS = "home|root|tmp|var|opt|mnt|media|srv|usr|etc|run|workspace|Users|Volumes|private"
_STORED_ID = r"[a-f0-9]{32}\.[a-z0-9]{1,12}"

_FENCE = re.compile(r"^[ \t]*(`{3,}|~{3,}).*?(?:^[ \t]*\1[ \t]*$|\Z)", re.M | re.S)
_MARKDOWN = re.compile(r"!?\[(?P<label>[^\]\n]*)\]\(\s*(?:<(?P<angled>[^<>\n]+)>|(?P<target>[^\s<>()]+(?:\([^\s<>()]*\)[^\s<>()]*)*))"
                       r"(?:\s+\"[^\"\n]*\")?\s*\)")
_URL = re.compile(r"(?<![A-Za-z0-9_.+-])[a-zA-Z][a-zA-Z0-9+.-]{1,15}://" + _ADDRESS + "+")
_FILE_URL = re.compile(r"(?<![A-Za-z0-9_.+-])(?:file|sandbox):" + _PATH_CHAR + "+", re.I)
_ATTACHMENT = re.compile(r"(?<![A-Za-z0-9_.+-])attachment:" + _ADDRESS + "+|(?<![A-Za-z0-9_/.-])attachments/" + _STORED_ID, re.I)
_BARE_HOST = re.compile(r"(?<![A-Za-z0-9_.@/:-])(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|\[[0-9A-Fa-f:.]+\]):\d{1,5}(?:/" + _ADDRESS + "*)?", re.I)
_WINDOWS = re.compile(r"(?<![A-Za-z0-9_/\\])(?:[A-Za-z]:[\\/]|\\\\[^\s\\/]+[\\/])" + _PATH_CHAR + "*")
_POSIX = re.compile(r"(?<![A-Za-z0-9_.:/~\\-])(?:~|/(?:" + _ROOTS + "))/" + _PATH_CHAR + "*")
_EXTENSION = re.compile(r"\.[A-Za-z0-9]{1,12}(?![A-Za-z0-9_])")
_TRAILING = ".,;:!?'\"…"


@dataclass(frozen=True)
class Link:
    kind: str
    start: int
    ends: tuple[int, ...]
    fallback: int
    label: str | None = None
    target: str = ""

    def targets(self, text: str) -> list[tuple[int, str]]:
        if self.label is not None:
            return [(self.ends[0], self.target)]
        return [(end, text[self.start:end]) for end in self.ends]


def _local_host(host: str) -> bool:
    host = host.rstrip(".").lower()
    if not host:
        return True
    try:
        return not ipaddress.ip_address(host).is_global
    except ValueError:
        pass
    labels = host.split(".")
    return len(labels) < 2 or labels[-1] in LOCAL_ENDINGS or labels[-1].isdigit()


def unreachable(target: str) -> str | None:
    text = target.strip()
    if text.startswith("<") and text.endswith(">"):
        text = text[1:-1].strip()
    if not text:
        return None
    lower = text.lower()
    if lower.startswith(("file:", "sandbox:")):
        return PATH
    if lower.startswith("attachment:") or re.fullmatch("attachments/" + _STORED_ID, lower):
        return ATTACHMENT
    if _WINDOWS.fullmatch(text) or _POSIX.fullmatch(text):
        return PATH
    if "://" not in text:
        if not _BARE_HOST.fullmatch(text):
            return None
        text = "http://" + text
    try:
        parts = urlsplit(text)
        host = parts.hostname or ""
    except ValueError:
        return LOCAL if lower.startswith(("http:", "https:")) else None
    if parts.scheme.lower() not in ("http", "https", "ws", "wss", "ftp", "ftps"):
        return None
    if not _local_host(host):
        return None
    try:
        loopback = ipaddress.ip_address(host).is_loopback
    except ValueError:
        loopback = host == "localhost"
    return PAGE if loopback and parts.path.startswith("/p/") and len(parts.path) > 3 else LOCAL


def _trim(text: str) -> str:
    while text:
        before = text
        text = text.rstrip(_TRAILING)
        for opening, closing in ("()", "[]", "{}"):
            if text.endswith(closing) and text.count(opening) < text.count(closing):
                text = text[:-1]
        if text == before:
            break
    return text


def unreachable_links(text: str) -> list[Link]:
    taken: list[tuple[int, int]] = [(found.start(), found.end()) for found in _FENCE.finditer(text)]

    def free(start: int, end: int) -> bool:
        return all(end <= left or start >= right for left, right in taken)

    links: list[Link] = []
    for found in _MARKDOWN.finditer(text):
        if not free(found.start(), found.end()):
            continue
        taken.append((found.start(), found.end()))
        target = (found["angled"] or found["target"] or "").strip()
        kind = unreachable(target)
        if kind is not None:
            links.append(Link(kind, found.start(), (found.end(),), found.end(), found["label"].strip(),
                              unquote(target) if kind == PATH else target))
    for pattern in (_FILE_URL, _ATTACHMENT, _URL, _BARE_HOST, _WINDOWS, _POSIX):
        for found in pattern.finditer(text):
            raw = _trim(found.group())
            start, end = found.start(), found.start() + len(raw)
            if not raw or not free(start, end):
                continue
            taken.append((start, end))
            kind = unreachable(raw)
            if kind is None:
                continue
            if kind == PATH:
                extensions = sorted({start + mark.end() for mark in _EXTENSION.finditer(raw)}, reverse=True)
                ends = tuple(dict.fromkeys([end, *extensions]))
                links.append(Link(kind, start, ends, extensions[0] if extensions else end))
            else:
                links.append(Link(kind, start, (end,), end))
    return sorted(links, key=lambda link: link.start)


def _name(kind: str, target: str) -> str:
    path = unquote(re.sub(r"^(?:file|sandbox|attachment):(?://[^/]*)?", "", target, flags=re.I)).rstrip("/\\")
    return (PureWindowsPath(path) if "\\" in path or re.match(r"[A-Za-z]:", path) else PurePosixPath(path)).name or path


def _same(one: File, other: File) -> bool:
    if one.stored_id and one.stored_id == other.stored_id:
        return True
    return one.name == other.name and len(one.data) == len(other.data) and one.data == other.data


async def deliverable(
    messages: Sequence[str], find: Find | None, language: str, *, sent: Sequence[File] = (),
) -> tuple[list[str], list[File]]:
    found: list[File] = []
    total = 0
    rewritten: list[str] = []
    for message in messages:
        links = unreachable_links(message)
        if not links:
            rewritten.append(message)
            continue
        pieces, at = [], 0
        for link in links:
            file, end = None, link.fallback
            targets = link.targets(message)
            if find is not None and link.kind != LOCAL and len(found) < MAX_LINKED_FILES:
                for candidate_end, target in targets:
                    try:
                        file = await find(link.kind, target)
                    except Exception as exc:
                        logger.warning("A linked file could not be looked up (%s)", type(exc).__name__)
                        file = None
                    if file is not None and total + len(file.data) > MAX_LINKED_BYTES:
                        file = None
                    if file is not None:
                        end = candidate_end
                        break
            label = link.label
            if file is not None:
                if label and file.stored_id and file.name == file.stored_id:
                    named = " ".join(re.sub(r'[\\/:*?"<>|]', " ", label).split())
                    suffix = PurePosixPath(file.name).suffix
                    if named:
                        file = replace(file, name=named if named.lower().endswith(suffix) else named + suffix)
                if not any(_same(file, other) for other in (*sent, *found)):
                    found.append(file)
                    total += len(file.data)
                words_for = label if label and file.name.startswith(label) else f"{label} ({file.name})" if label else file.name
            elif link.kind in (PATH, ATTACHMENT):
                target = link.target if label is not None else message[link.start:end]
                words_for = words(language, "link_file", name=label or _name(link.kind, target))
            else:
                note = words(language, "link_local")
                if link.start and message[link.start - 1] in "(（[" and message[end:end + 1] in ")）]":
                    note = note.strip("()（）")
                words_for = (label + " " if label else "") + note
            pieces += [message[at:link.start], words_for]
            at = end
        pieces.append(message[at:])
        rewritten.append("".join(pieces))
    return rewritten, found


class LinkedFiles:
    def __init__(
        self,
        *,
        folders: Callable[[int], Mapping[str, Path | None]],
        home: str = "",
        attachments=None,
        turn=None,
        page: Callable[[str], tuple[str, str] | None] | None = None,
        limit: int = LINKED_FILE_BYTES,
    ) -> None:
        self._folders, self._home, self._attachments = folders, home, attachments
        self._turn = turn
        self._page, self._limit = page, limit

    async def __call__(self, member: int, kind: str, target: str) -> File | None:
        try:
            if kind == PATH:
                return await asyncio.to_thread(self._computer_file, dict(self._folders(member)), target)
            if kind == ATTACHMENT and self._attachments is not None:
                turn_id = DELIVERY_TURN.get()
                turn = self._turn(turn_id) if self._turn and turn_id else None
                if self._turn and (turn is None or turn.member_id != member):
                    return None
                key = unquote(target.split(":", 1)[1] if target.lower().startswith("attachment:") else target).strip()
                path = self._attachments.owned_path(key.removeprefix("attachments/"), turn_scope(turn), turn_id=turn_id)
                return await asyncio.to_thread(self._stored, path)
            if kind == PAGE and self._page is not None and (made := self._page(target)) is not None:
                name, html = made
                data = html.encode("utf-8")
                return File(name, "text/html", data) if len(data) <= self._limit else None
        except Exception as exc:
            logger.info("A linked file was not found (%s)", type(exc).__name__)
        return None

    def _guest_path(self, target: str) -> PurePosixPath | None:
        text = target.strip()
        if text.lower().startswith("file:"):
            parts = urlsplit(text)
            if parts.netloc not in ("", "localhost"):
                return None
            text = unquote(parts.path)
        elif text.lower().startswith("sandbox:"):
            text = unquote(text.split(":", 1)[1])
        if text.startswith("~/") and self._home:
            text = self._home.rstrip("/") + text[1:]
        path = PurePosixPath(text)
        return path if path.is_absolute() and ".." not in path.parts else None

    def _computer_file(self, folders: Mapping[str, Path | None], target: str) -> File | None:
        guest = self._guest_path(target)
        if guest is None:
            return None
        for root, folder in folders.items():
            if folder is None or not guest.is_relative_to(PurePosixPath(root)):
                continue
            base = Path(folder).resolve(strict=True)
            path = base.joinpath(*guest.relative_to(PurePosixPath(root)).parts).resolve(strict=True)
            if not path.is_relative_to(base) or not path.is_file() or path.stat().st_size > self._limit:
                return None
            data = path.read_bytes()
            if len(data) > self._limit:
                return None
            return File(guest.name, mimetypes.guess_type(guest.name)[0] or "application/octet-stream", data)
        return None

    def _stored(self, path: Path) -> File | None:
        if path.stat().st_size > self._limit:
            return None
        meta = json.loads(path.with_name(path.name + ".json").read_text(encoding="utf-8"))
        name = meta.get("name") if isinstance(meta.get("name"), str) and meta["name"].strip() else path.name
        mime = meta.get("mime") if isinstance(meta.get("mime"), str) else mimetypes.guess_type(name)[0] or "application/octet-stream"
        return File(name, mime, path.read_bytes(), path.name)
