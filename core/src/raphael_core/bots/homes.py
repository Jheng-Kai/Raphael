# Adapted from NousResearch/hermes-agent (MIT).

import hashlib
import json
import logging
import os
import re
import secrets
import stat
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from datetime import datetime, date
from pathlib import Path, PurePosixPath

from ..memory import scan

try:
    import fcntl
except ImportError:
    fcntl = None
    import msvcrt

logger = logging.getLogger(__name__)
_LOCK = threading.RLock()
_PART = r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}"
_PATH = re.compile(rf"MEMORY\.md|memory/log/\d{{4}}-\d{{2}}-\d{{2}}\.md|skills/{_PART}/(?:SKILL\.md|references/(?:{_PART}/)*{_PART}\.(?:md|txt|json))")
MAX_BYTES = 128 * 1024
MEMORY_BYTES = 1024 * 1024
_LOCK_WAIT_S = 30.0
JOURNAL_KEEP_S = 30 * 86_400
_STAMP = "%Y%m%dT%H%M%S%f"


def redact_secrets(text: str) -> str:
    return scan.redact(text)


class HomeError(ValueError):
    pass


def _unprefixed(path: Path) -> Path:
    text = str(path)
    if os.name == "nt" and text.startswith("\\\\?\\"):
        return Path("\\\\" + text[8:] if text.startswith("\\\\?\\UNC\\") else text[4:])
    return path


def digest(data: bytes | None) -> str | None:
    return None if data is None else hashlib.sha256(data).hexdigest()


class Executable(bytes):
    pass


def atomic(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + "." + secrets.token_hex(8) + ".part")
    try:
        with temporary.open("xb") as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        if isinstance(data, Executable):
            os.chmod(temporary, stat.S_IMODE(temporary.stat().st_mode) | 0o111)
        for attempt in range(40):
            try:
                os.replace(temporary, path)
                break
            except PermissionError:
                if attempt == 39:
                    raise
                time.sleep(0.025)
    finally:
        temporary.unlink(missing_ok=True)


def merge(source: Path, target: Path) -> None:
    if not os.path.lexists(target):
        target.parent.mkdir(parents=True, exist_ok=True)
        source.rename(target)
        return
    if source.is_dir() and not source.is_symlink() and target.is_dir() and not target.is_symlink():
        for child in sorted(source.iterdir()):
            merge(child, target / child.name)
        if not any(source.iterdir()):
            source.rmdir()


@contextmanager
def _file_lock(path: Path) -> Iterator[None]:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor = os.open(path, os.O_RDWR | os.O_CREAT, 0o600)
    try:
        if fcntl is not None:
            fcntl.flock(descriptor, fcntl.LOCK_EX)
        else:
            deadline = time.monotonic() + _LOCK_WAIT_S
            while True:
                try:
                    msvcrt.locking(descriptor, msvcrt.LK_NBLCK, 1)
                    break
                except OSError:
                    if time.monotonic() >= deadline:
                        raise
                    time.sleep(0.02)
        try:
            yield
        finally:
            with suppress(OSError):
                if fcntl is not None:
                    fcntl.flock(descriptor, fcntl.LOCK_UN)
                else:
                    os.lseek(descriptor, 0, os.SEEK_SET)
                    msvcrt.locking(descriptor, msvcrt.LK_UNLCK, 1)
    finally:
        os.close(descriptor)


class BotHomes:
    def __init__(self, root: Path):
        self.root = _unprefixed(root.resolve())

    def home(self, member_id: int) -> Path:
        if type(member_id) is not int or member_id < 0:
            raise HomeError("invalid member id")
        return self.root / "members" / str(member_id)

    def state(self, member_id: int) -> Path:
        return self.home(member_id) / "state"

    def gather(self) -> None:
        with _LOCK:
            for base, inside in ((self.root / "bots", ""), (self.root / "bot-state", "state")):
                if base.is_symlink() or not base.is_dir():
                    continue
                for source in sorted(base.iterdir()):
                    if source.name.isdigit() and source.is_dir() and not source.is_symlink():
                        try:
                            merge(self.safe(source), self.safe(self.home(int(source.name)) / inside))
                        except (OSError, HomeError) as error:
                            logger.warning("A member's memory stays in %s until a later start (%s)", base.name, type(error).__name__)
                with suppress(OSError):
                    base.rmdir()

    def safe(self, path: Path) -> Path:
        normalized = _unprefixed(path)
        if not normalized.is_relative_to(self.root):
            raise HomeError("path escapes data directory")
        parts = normalized.relative_to(self.root).parts
        if ".." in parts or (os.name == "nt" and any(part.endswith((".", " ")) or ":" in part for part in parts)):
            raise HomeError("invalid data directory path")
        parent = Path(path.anchor)
        for part in path.parts[1:]:
            parent /= part
            try:
                info = parent.lstat()
            except (FileNotFoundError, NotADirectoryError):
                break
            junction = os.name == "nt" and info.st_reparse_tag == stat.IO_REPARSE_TAG_MOUNT_POINT
            if stat.S_ISLNK(info.st_mode) or junction:
                raise HomeError("linked paths are not writable")
        return path

    def path(self, member_id: int, relative: str) -> Path:
        if not isinstance(relative, str) or not _PATH.fullmatch(relative):
            raise HomeError("document path is not allowed")
        if relative.startswith("memory/log/"):
            try:
                date.fromisoformat(PurePosixPath(relative).stem)
            except ValueError:
                raise HomeError("invalid log date") from None
        return self.safe(self.home(member_id) / relative)

    @contextmanager
    def locked(self, member_id: int | None) -> Iterator[None]:
        lock = self.root / "bot-state/shared/USER.md.lock" if member_id is None else self.state(member_id) / "MEMORY.md.lock"
        with _LOCK, _file_lock(self.safe(lock)):
            yield

    def _change(self, member_id: int, relative: str, data: bytes | None, expected_hash: str | None) -> str | None:
        path = self.path(member_id, relative)
        old = path.read_bytes() if path.exists() else None
        if digest(old) != expected_hash:
            raise HomeError("document changed; read it again before writing")
        if data == old:
            return digest(data)
        identifier = datetime.now().strftime("%Y%m%dT%H%M%S%f") + "-" + secrets.token_hex(6)
        journal = self.safe(self.state(member_id) / "journal" / f"{identifier}.json")
        entry = {"id": identifier, "path": relative, "before": None if old is None else old.decode("utf-8"),
                 "after_hash": digest(data), "before_hash": digest(old), "applied": False}
        atomic(journal, json.dumps(entry, ensure_ascii=False).encode("utf-8"))
        if data is None:
            path.unlink(missing_ok=True)
        else:
            atomic(path, data)
        entry["applied"] = True
        atomic(journal, json.dumps(entry, ensure_ascii=False).encode("utf-8"))
        return digest(data)

    def write(self, member_id: int, relative: str, text: str, *, expected_hash: str | None = None) -> str:
        if not isinstance(text, str) or "\x00" in text or len(text.encode("utf-8")) > (MEMORY_BYTES if relative == "MEMORY.md" else MAX_BYTES):
            raise HomeError("document must be bounded UTF-8 text")
        data = redact_secrets(text).encode("utf-8")
        with _LOCK:
            return self._change(member_id, relative, data, expected_hash)

    def keep(self, member_id: int, relative: str, text: str) -> str:
        with _LOCK:
            path = self.path(member_id, relative)
            old = path.read_bytes() if path.exists() else None
            return self.write(member_id, relative, text, expected_hash=digest(old))

    def delete(self, member_id: int, relative: str, *, expected_hash: str | None) -> None:
        with _LOCK:
            self._change(member_id, relative, None, expected_hash)

    def prune_journals(self, now: float, keep_s: float = JOURNAL_KEEP_S) -> int:
        cutoff = datetime.fromtimestamp(now - keep_s).strftime(_STAMP)
        removed = 0
        with _LOCK:
            members = self.safe(self.root / "members")
            folders = [self.root / "bot-state/shared/journal"] + ([home / "state/journal" for home in sorted(members.iterdir())
                                                                   if home.name.isdigit()] if members.is_dir() else [])
            for folder in folders:
                if not self.safe(folder).is_dir():
                    continue
                newest = {}
                for path in sorted(folder.glob("*.json")):
                    if path.name[:len(cutoff)] >= cutoff:
                        break
                    try:
                        entry = json.loads(self.safe(path).read_text(encoding="utf-8"))
                    except (OSError, ValueError):
                        continue
                    document = entry.get("path") if isinstance(entry, dict) and entry.get("applied") else None
                    if isinstance(document, str) and document.startswith("skills/") and document.endswith("/SKILL.md"):
                        path, newest[document] = newest.get(document), path
                        if path is None:
                            continue
                    path.unlink(missing_ok=True)
                    removed += 1
        return removed

    def journal(self, member_id: int) -> list[dict]:
        folder = self.safe(self.state(member_id) / "journal")
        return [json.loads(self.safe(path).read_text(encoding="utf-8")) for path in sorted(folder.glob("*.json"))]

    def revert(self, member_id: int, revision: str, *, expected_hash: str | None) -> str | None:
        with _LOCK:
            entry = next((item for item in self.journal(member_id) if item["id"] == revision), None)
            if entry is None:
                raise HomeError("revision does not exist")
            if "state" in entry:
                raise HomeError("state revisions must be restored through the core skill store")
            if expected_hash != entry["after_hash"]:
                raise HomeError("revision is no longer current")
            before = entry["before"]
            return self._change(member_id, entry["path"], None if before is None else before.encode("utf-8"), expected_hash)

    def soul(self, member_id: int, text: str) -> None:
        with _LOCK:
            path = self.safe(self.home(member_id) / "SOUL.md")
            data = text.encode("utf-8")
            if not path.exists() or path.read_bytes() != data:
                atomic(path, data)

    def mirror(self, member_id: int, name: str, text: str) -> None:
        if name != "skills.json":
            raise HomeError("invalid state mirror")
        with _LOCK:
            path = self.safe(self.state(member_id) / name)
            data = text.encode("utf-8")
            if not path.exists() or path.read_bytes() != data:
                old = path.read_bytes() if path.exists() else None
                identifier = datetime.now().strftime("%Y%m%dT%H%M%S%f") + "-" + secrets.token_hex(6)
                journal = self.safe(self.state(member_id) / "journal" / f"{identifier}.json")
                entry = {"id": identifier, "state": name, "before": None if old is None else old.decode("utf-8"),
                         "before_hash": digest(old), "after_hash": digest(data), "applied": False}
                atomic(journal, json.dumps(entry, ensure_ascii=False).encode("utf-8"))
                atomic(path, data)
                entry["applied"] = True
                atomic(journal, json.dumps(entry, ensure_ascii=False).encode("utf-8"))

    def shared_keep(self, relative: str, text: str | None) -> None:
        if relative != "USER.md":
            raise HomeError("shared path is not allowed")
        with _LOCK:
            path = self.safe(self.root / "shared" / relative)
            old = path.read_bytes() if path.exists() else None
            data = None if text is None else redact_secrets(text).encode("utf-8")
            if data == old:
                return
            identifier = datetime.now().strftime("%Y%m%dT%H%M%S%f") + "-" + secrets.token_hex(6)
            journal = self.safe(self.root / "bot-state/shared/journal" / f"{identifier}.json")
            atomic(journal, json.dumps({"id": identifier, "path": relative,
                   "before": None if old is None else old.decode("utf-8"), "before_hash": digest(old),
                   "after_hash": digest(data), "applied": False}, ensure_ascii=False).encode("utf-8"))
            if data is None:
                path.unlink(missing_ok=True)
            else:
                atomic(path, data)
            entry = json.loads(journal.read_text(encoding="utf-8"))
            entry["applied"] = True
            atomic(journal, json.dumps(entry, ensure_ascii=False).encode("utf-8"))

    def shared_revert(self, revision: str, *, expected_hash: str | None) -> None:
        with _LOCK:
            folder = self.safe(self.root / "bot-state/shared/journal")
            entries = [json.loads(self.safe(path).read_text(encoding="utf-8")) for path in folder.glob("*.json")]
            entry = next((item for item in entries if item["id"] == revision and item.get("applied")), None)
            if entry is None:
                raise HomeError("shared revision does not exist")
            path = self.safe(self.root / "shared" / entry["path"])
            current = digest(path.read_bytes()) if path.exists() else None
            if current != expected_hash or expected_hash != entry["after_hash"]:
                raise HomeError("shared document changed; read it again before reverting")
            self.shared_keep(entry["path"], entry["before"])

    def migrate(self, legacy_memory: Path | None = None) -> None:
        with _LOCK:
            self.gather()
            marker = self.safe(self.root / "bot-state/migration.json")
            if marker.exists():
                return
            memory = legacy_memory or self.root / "memory"
            moves = []
            for base, kind in ((memory, "memory"), (self.root / "member-skills", "skills")):
                if not base.exists():
                    continue
                self.safe(base)
                for source in sorted(base.rglob("*")):
                    self.safe(source)
                    if not source.is_file():
                        continue
                    parts = source.relative_to(base).parts
                    if kind == "skills":
                        if not parts[0].isdigit():
                            raise HomeError("invalid legacy skill owner")
                        target = self.home(int(parts[0])) / "skills" / Path(*parts[1:])
                        if len(parts) == 2 and source.suffix == ".md":
                            target = self.home(int(parts[0])) / "skills" / source.stem / "SKILL.md"
                    elif parts[0] == "shared":
                        target = self.root / "shared/memory" / Path(*parts[1:])
                    elif parts[0] == "members" and len(parts) >= 3 and parts[1].isdigit():
                        target = self.home(int(parts[1])) / "memory" / Path(*parts[2:])
                    else:
                        target = self.home(0) / ("MEMORY.md" if parts == ("MEMORY.md",) else "memory/" + "/".join(parts))
                    target = self.safe(target)
                    data = source.read_bytes()
                    if target.exists() and target.read_bytes() != data:
                        raise HomeError("migration destination contains a different document")
                    moves.append((source, target, data))
            for source, target, data in moves:
                if not target.exists():
                    atomic(target, data)
            for source, target, data in moves:
                if target.read_bytes() != data or source.read_bytes() != data:
                    raise HomeError("migration source changed")
                source.unlink()
            path = self.safe(self.root / "shared/USER.md")
            if not path.exists():
                atomic(path, b"")
            atomic(marker, json.dumps({"version": 1, "files": [{"from": str(s.relative_to(self.root)),
                   "to": str(t.relative_to(self.root)), "sha256": digest(data)} for s, t, data in moves]}, indent=2).encode())
