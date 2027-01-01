# Adapted from NousResearch/hermes-agent (MIT).

import codecs
import contextlib
import difflib
import errno
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import stat
import sys
import tempfile
import time

try:
    import fcntl
except ImportError:
    fcntl = None

EXCLUDED = {".raphael-checkpoints", ".browser-profiles", ".raphael-jobs", ".git", "node_modules", ".venv", "__pycache__", ".cache"}
PROGRAM_FOLDERS = {".config", ".local", ".mozilla", ".pki", ".npm", ".tmp", ".thumbnails", ".dbus",
                   "OptGuideOnDeviceModel", "optimization_guide_model_store", "component_crx_cache", "extensions_crx_cache",
                   "WidevineCdm", "ZxcvbnData", "Safe Browsing", "GrShaderCache", "ShaderCache", "GraphiteDawnCache",
                   "Crashpad", "BrowserMetrics"}
UNTRACKED = EXCLUDED | PROGRAM_FOLDERS
LOCK_FILES = {"SingletonLock", "SingletonSocket", "SingletonCookie", ".parentlock"}
STORE_FOLDERS = {"node_modules", "__pycache__", "bower_components", "jspm_packages", "site-packages", "venv", "_cacache"}
SCRATCH_FOLDERS = {"cache", "caches", "tmp", "temp"}
SCRATCH_FILES = {"package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "bun.lockb", ".DS_Store", "Thumbs.db", "desktop.ini"}
SCRATCH_SUFFIXES = (".tmp", ".temp", ".part", ".partial", ".crdownload", ".swp", ".swo", ".pyc", ".pyo", ".lock", ".pid", "~")
BARE_HASH = re.compile(r"[0-9a-fA-F]{32,}(?:\.[A-Za-z0-9]{1,10})*")
CARRIED = ".raphael-carried-member"
MAX_FILE_BYTES = 20 * 1024 * 1024
MAX_ARCHIVE_BYTES = 500 * 1024 * 1024
MAX_CHECKPOINTS = 20
MAX_FILES = 10000
WALK_SECONDS = 8.0
GUEST_SECONDS = 25.0
WRITE_SECONDS = 6.0
STARTED = time.monotonic() if __name__ == "__main__" else None
TEXT_DIFF_BYTES = 1024 * 1024
SNIFF_BYTES = 8192
DIFF_FILES = 20
DIFF_SECONDS = 3.0
ALONE_SECONDS = 5.0
JOB_MARK = "raphael-run="
REVIEWED = 2
END_DRIFT = 1_000_000_000
START_SLACK = 2_000_000_000
END_SLACK = 100_000_000
LOCKS = 64
PROCESSES = Path("/proc")
UNKNOWN = {"digest": None, "mode": None, "size": 0}
NO_LOCKS = {getattr(errno, name, None) for name in ("EOPNOTSUPP", "ENOTSUP", "ENOSYS", "EINVAL", "ENOLCK")}


def locked(descriptor, until):
    while True:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return True
        except BlockingIOError:
            if time.monotonic() >= until:
                raise
            time.sleep(0.02)
        except OSError as error:
            if error.errno in NO_LOCKS:
                return False
            raise


def common_lock(descriptor):
    path = os.path.join(tempfile.gettempdir(), f".raphael-writing-{os.fstat(descriptor).st_ino % LOCKS}.lock")
    return os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)


@contextlib.contextmanager
def alone(folder):
    if fcntl is None:
        yield
        return
    until, held = time.monotonic() + ALONE_SECONDS, [os.open(folder, os.O_RDONLY)]
    try:
        held.append(common_lock(held[0]))
        if not locked(held[1], until):
            raise BlockingIOError(errno.EAGAIN, "no lock")
        locked(held[0], until)
        yield
    finally:
        for descriptor in held:
            os.close(descriptor)


def mark(entry):
    return entry and (entry["digest"], entry["mode"])


def doubted_as(known, file):
    return {name: value for name, value in {**file, "later": known.get("later"), "unsure": known.get("unsure")}.items()
            if value or name not in ("later", "unsure")}


def digests(record):
    entries = [*record["manifest"].values(), *record.get("mids", {}).values(), *record.get("closed", {}).get("changes", {}).values()]
    return {entry["digest"] for entry in entries if entry and entry.get("digest")}


def patched(manifest, changes):
    return {path: entry for path, entry in {**manifest, **changes}.items() if entry}


def running_jobs():
    names = set()
    for arguments in PROCESSES.glob("[0-9]*/cmdline"):
        try:
            found = [part for part in arguments.read_bytes().split(b"\0") if part.startswith(JOB_MARK.encode())]
        except OSError:
            continue
        names.update(part[len(JOB_MARK):].decode("utf-8", "replace") for part in found)
    return names


def text_content(content, *, whole=True):
    marks = ((b"\xef\xbb\xbf", "utf-8"), (b"\xff\xfe", "utf-16-le"), (b"\xfe\xff", "utf-16-be"))
    bom, encoding = next((item for item in marks if content.startswith(item[0])), (b"", "utf-8"))
    if not bom and b"\0" in content[:SNIFF_BYTES]:
        return None
    try:
        return codecs.getincrementaldecoder(encoding)().decode(content[len(bom):], whole)
    except UnicodeDecodeError:
        return None


def noise_folder(name):
    return (name.startswith(".") or name in UNTRACKED or name in STORE_FOLDERS or name.lower() in SCRATCH_FOLDERS
            or name.endswith(".egg-info"))


def noise_file(name):
    return (name in LOCK_FILES or name in UNTRACKED or name in SCRATCH_FILES or name.startswith((".~lock.", "~$"))
            or name.lower().endswith(SCRATCH_SUFFIXES) or BARE_HASH.fullmatch(name) is not None)


def noise_parts(parts):
    return bool(parts) and (any(noise_folder(part) for part in parts[:-1]) or noise_file(parts[-1]))


def browser_profile(names, dirs):
    if "Local State" in names and ("Default" in dirs or "First Run" in names or "Last Version" in names
                                   or any(name.startswith("Profile ") for name in dirs)):
        return True
    return "prefs.js" in names and any(name in names for name in ("places.sqlite", "compatibility.ini", "extensions.json"))


def profile_roots(paths):
    parts = [Path(path).parts for path in paths]
    roots = set()
    for candidate in {part[:-1] for part in parts if part[-1] == "Local State"}:
        size = len(candidate)
        if any(len(part) > size and part[:size] == candidate and (part[size] in ("Default", "First Run", "Last Version") or part[size].startswith("Profile "))
               for part in parts):
            roots.add(candidate)
    return roots


def placed_at(info):
    return info.st_mtime_ns if os.name == "nt" else info.st_ctime_ns


class CheckpointStore:
    def __init__(self, archive, roots, *, ago=None, asked=None, jobs=(), mixed=(), apart=()):
        self.archive = Path(archive)
        self.roots = [Path(root).absolute() for root in roots]
        self.ago, self.apart, self.ended = ago or {}, [Path(root).absolute() for root in apart], None
        self.asked, self.jobs, self.mixed, self.moved = asked, set(jobs), set(mixed), set()

    def now(self):
        self._ensure()
        temporary = self._staged(self.archive / "now", b"")
        try:
            return temporary.stat().st_mtime_ns
        finally:
            temporary.unlink()

    def _ends(self, data):
        if self.ago and self.ended is None:
            now, slack = self.now(), START_SLACK
            if self.asked is not None and 0 < now - int(self.asked * 1e9) < GUEST_SECONDS * 1e9:
                now, slack = int(self.asked * 1e9), END_SLACK
            self.ended = {run: [[now - int(max(0, began) * 1e9) - slack, now - int(max(0, over) * 1e9)] for began, over in spans]
                          for run, spans in self.ago.items()}
        run, spans = data.get("run"), (self.ended or {}).get(data.get("run"))
        told = {**({"job": True} if run in self.jobs else {}), **({"overlapped": True} if run in self.mixed else {})}
        if (any(data.get(name) != value for name, value in told.items())
                or spans and abs(spans[-1][1] - data.get("spans", [[0, 0]])[-1][1]) > END_DRIFT):
            self.moved.add(data["id"])
        data.update(told, **({"spans": spans} if spans else {}))
        if data.get("reviewed", 0) < REVIEWED:
            data["reviewed"] = REVIEWED
            for name in ("review", "history"):
                if name in data:
                    data[name] = self._doubted(data, data[name])
            if "reviews" in data:
                data["reviews"] = {token: self._doubted(data, files) for token, files in data["reviews"].items()}
        return data

    def _doubted(self, data, files):
        return [{**file, "unsure": True} for file in files
                if file["path"] in data.get("manifest", {}) or not self._unseen(data, file["path"])]

    def _safe(self, path):
        path = Path(path)
        root = next((root for root in self.roots if path.is_relative_to(root) and path != root), None)
        if root is None or ".." in path.parts or noise_parts(path.relative_to(root).parts):
            raise ValueError("outside_workspace")
        for part in [path, *path.parents]:
            if part == root.parent:
                break
            if part.is_symlink():
                raise ValueError("symlink")
        return path

    def _ensure(self):
        if self.archive.is_symlink() or (self.archive / "objects").is_symlink():
            raise ValueError("symlink")
        (self.archive / "objects").mkdir(parents=True, mode=0o700, exist_ok=True)

    def _object(self, digest):
        if not isinstance(digest, str) or len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest):
            raise ValueError("invalid_object")
        self._ensure()
        path = self.archive / "objects" / digest
        if path.is_symlink():
            raise ValueError("symlink")
        return path

    def _holds(self, entry):
        path = self._object(entry["digest"])
        return path.is_file() and path.stat().st_size == entry["size"]

    def _read(self, path, deadline):
        path = self._safe(path)
        descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
        with os.fdopen(descriptor, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > MAX_FILE_BYTES:
                raise ValueError("uncovered_file")
            chunks, size = [], 0
            while True:
                if time.monotonic() >= deadline:
                    raise TimeoutError()
                chunk = stream.read(min(1024 * 1024, MAX_FILE_BYTES + 1 - size))
                if not chunk:
                    break
                chunks.append(chunk); size += len(chunk)
                if size > MAX_FILE_BYTES:
                    raise ValueError("uncovered_file")
            final = os.fstat(stream.fileno())
            if (info.st_size, info.st_mtime_ns) != (final.st_size, final.st_mtime_ns):
                raise ValueError("file_changed")
        content = b"".join(chunks)
        return {"digest": hashlib.sha256(content).hexdigest(), "mode": stat.S_IMODE(info.st_mode),
                "size": info.st_size, "mtime": info.st_mtime_ns, "ctime": placed_at(info)}, content

    def _records(self):
        if self.archive.is_symlink():
            raise ValueError("symlink")
        output = []
        for path in self.archive.glob("*.json"):
            try:
                value = self._get(path.stem)
                if isinstance(value.get("manifest"), dict):
                    output.append(value)
            except (ValueError, OSError):
                continue
        return sorted(output, key=lambda item: item.get("order", item["created"]))

    def _capture(self, previous, deadline, *, store, keep=()):
        files, uncovered = {}, []
        self._ensure()
        total = sum(path.stat().st_size for path in (self.archive / "objects").iterdir() if not path.is_symlink()) if store else 0
        for root in self.roots:
            if root.is_symlink():
                uncovered.append(str(root))
                continue
            def failed(error):
                uncovered.append(str(error.filename or root))
            for directory, dirs, names in os.walk(root, followlinks=False, onerror=failed):
                if time.monotonic() >= deadline or len(files) >= MAX_FILES:
                    return files, uncovered + [str(directory)], str(directory)
                if browser_profile(names, dirs):
                    dirs[:] = []
                    continue
                dirs[:] = sorted(name for name in dirs if not noise_folder(name) and not (Path(directory) / name).is_symlink())
                for name in sorted(names):
                    if time.monotonic() >= deadline or len(files) >= MAX_FILES:
                        return files, uncovered + [str(Path(directory) / name)], str(directory)
                    path = Path(directory) / name
                    if noise_file(name):
                        continue
                    key = str(path)
                    try:
                        self._safe(path)
                        info = path.stat()
                        value = {"digest": None, "size": info.st_size, "mtime": info.st_mtime_ns, "ctime": placed_at(info),
                                 "mode": stat.S_IMODE(info.st_mode)}
                        files[key] = value
                        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > MAX_FILE_BYTES:
                            raise ValueError("uncovered_file")
                        old = previous.get(key)
                        if (old and old.get("digest") and all(old.get(name) == value[name] for name in ("size", "mtime", "ctime"))
                                and self._holds(old)):
                            files[key] = {**value, "digest": old["digest"]}
                            continue
                        value, content = self._read(path, deadline)
                        if store:
                            obj = self._object(value["digest"])
                            if not self._holds(value):
                                if total + len(content) > MAX_ARCHIVE_BYTES:
                                    pinned = {item["digest"] for item in files.values() if item.get("digest")}
                                    total = self._make_room(len(content), pinned, deadline, keep)
                                    if total + len(content) > MAX_ARCHIVE_BYTES:
                                        raise ValueError("archive_full")
                                self._atomic(obj, content)
                                total += len(content)
                        files[key] = value
                    except TimeoutError:
                        return files, uncovered + [key], str(directory)
                    except (ValueError, OSError):
                        uncovered.append(key)
        return files, uncovered, None

    def _unseen(self, record, path):
        if any(path == missed or path.startswith(missed.rstrip("/") + "/") for missed in record.get("uncovered", ())):
            return True
        stopped = record.get("stopped", "" if record.get("partial") else None)
        return stopped is not None and (not stopped or self._place(Path(path).parent) >= self._place(stopped))

    def _place(self, folder):
        root = next((index for index, root in enumerate(self.roots) if Path(folder).is_relative_to(root)), len(self.roots))
        return root, Path(folder).parts

    def _make_room(self, size, pinned, deadline, keep=()):
        records = self._records()
        while time.monotonic() < deadline and (oldest := next((record["id"] for record in records if record["id"] not in keep), None)):
            records = self._forget(records, {oldest})
            used = pinned.union(*(digests(record) for record in records))
            total = 0
            for path in (self.archive / "objects").iterdir():
                if path.is_symlink():
                    continue
                if path.name not in used:
                    path.unlink()
                else:
                    total += path.stat().st_size
            if total + size <= MAX_ARCHIVE_BYTES:
                return total
        return sum(path.stat().st_size for path in (self.archive / "objects").iterdir() if not path.is_symlink())

    def _atomic(self, path, content):
        temporary = self._staged(path, content)
        try:
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)

    @staticmethod
    def _staged(path, content):
        temporary = path.with_name(secrets.token_hex(16) + ".tmp")
        descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            with os.fdopen(descriptor, "wb") as stream:
                stream.write(content)
        except OSError:
            temporary.unlink(missing_ok=True)
            raise
        return temporary

    def _unchanged(self, path, expected, deadline):
        try:
            current = self._read(path, deadline)[0]
        except FileNotFoundError:
            current = None
        if mark(current) != mark(expected):
            raise ValueError("later_change")

    def _put_back(self, path, original, expected, deadline):
        self._unchanged(path, expected, deadline)
        if original is None:
            with alone(path.parent):
                self._unchanged(path, expected, deadline)
                path.unlink()
            return
        content = self._bytes(original)
        path.parent.mkdir(parents=True, exist_ok=True)
        self._safe(path)
        temporary = self._staged(path, content)
        try:
            temporary.chmod(original["mode"])
            with alone(path.parent):
                self._unchanged(path, expected, deadline)
                os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)

    def _write(self, identifier, data):
        self._ensure()
        self._atomic(self.archive / (identifier + ".json"), json.dumps(data).encode("utf-8"))

    def _get(self, identifier):
        if not isinstance(identifier, str) or len(identifier) != 32 or any(c not in "0123456789abcdef" for c in identifier):
            raise ValueError("unknown_checkpoint")
        path = self.archive / (identifier + ".json")
        if self.archive.is_symlink() or path.is_symlink():
            raise ValueError("symlink")
        return self._ends(json.loads(path.read_text(encoding="utf-8")))

    @staticmethod
    def _same(left, right):
        return {path: (entry.get("digest"), entry["mode"], entry["size"]) for path, entry in left.items()} == {
            path: (entry.get("digest"), entry["mode"], entry["size"]) for path, entry in right.items()}

    def begin(self, *, member, turn, run=None, others=(), keep=None):
        records = self._records()
        if any(item.get("run") == run if run else item["member"] == member and item["turn"] == turn for item in records):
            return {"exists": run}
        keep = tuple(item["id"] for item in records if item["id"] == keep)
        for record in records:
            if record["id"] in self.moved:
                self._write(record["id"], record)
        self.moved.clear()
        previous = records[-1]["manifest"] if records else {}
        deadline = time.monotonic() + WALK_SECONDS
        if STARTED is not None:
            deadline = min(deadline, STARTED + GUEST_SECONDS - WRITE_SECONDS)
        if deadline <= time.monotonic():
            raise TimeoutError("no time left to walk the workspace")
        manifest, uncovered, stopped = self._capture(previous, deadline, store=True, keep=keep)
        partial = stopped is not None or bool(uncovered)
        order = max([time.time_ns(), *(item.get("order", 0) + 1 for item in records)])
        latest = records[-1] if records else None
        if (latest and latest["member"] == member and latest["id"] not in keep and latest.get("run") not in others and self._same(manifest, previous)
                and uncovered == latest.get("uncovered", []) and partial == latest.get("partial", False)):
            if (manifest != previous or "review" in latest or latest["state"] == "restored"
                    or (latest.get("run"), latest.get("others", [])) != (run, list(others))):
                latest.update(turn=turn, run=run, others=list(others), manifest=manifest, stopped=stopped, state="ready",
                              created=time.time_ns() // 1_000_000, order=order)
                for name in ("review", "reviews", "review_after", "history", "restore_remaining", "mids", "owned", "closed",
                             "overlapped", "spans", "job"):
                    latest.pop(name, None)
                self._write(latest["id"], latest)
                self._prune(keep)
            return None
        identifier = secrets.token_hex(16)
        self._write(identifier, {"id": identifier, "member": member, "turn": turn, "run": run, "others": list(others),
                                 "created": time.time_ns() // 1_000_000,
                                 "order": order, "state": "ready", "manifest": manifest,
                                 "uncovered": uncovered, "partial": partial, "stopped": stopped})
        self._prune(keep)
        return identifier

    def _forget(self, records, dropped):
        for index, record in enumerate(records):
            if dropped and record["id"] not in dropped:
                self._keep_bounds(records, index, dropped)
        for identifier in dropped:
            (self.archive / (identifier + ".json")).unlink()
        return [record for record in records if record["id"] not in dropped]

    def _prune(self, keep=()):
        records = self._records()
        counts, dropped = {}, set()
        for record in reversed(records):
            member = record["member"]
            counts[member] = counts.get(member, 0) + 1
            if counts[member] > MAX_CHECKPOINTS and record["id"] not in keep:
                dropped.add(record["id"])
        used = set().union(*(digests(record) for record in self._forget(records, dropped)))
        for path in (self.archive / "objects").iterdir():
            if path.name not in used and not path.is_symlink():
                path.unlink()

    def _bytes(self, value):
        if not value:
            return b""
        with self._object(value["digest"]).open("rb") as stream:
            content = stream.read(MAX_FILE_BYTES + 1)
        if len(content) > MAX_FILE_BYTES or hashlib.sha256(content).hexdigest() != value["digest"]:
            raise ValueError("broken_archive")
        return content

    def _relative(self, path):
        path = Path(path)
        root = next((root for root in self.roots if path.is_relative_to(root)), None)
        return path.relative_to(root).parts if root else ()

    def _noise(self, paths):
        paths = list(paths)
        roots = profile_roots(paths)
        output = set()
        for path in paths:
            parts = Path(path).parts
            if noise_parts(self._relative(path)) or any(parts[:len(root)] == root for root in roots):
                output.add(path)
        return output

    def _peek(self, value, path, deadline):
        if not value:
            return b""
        stored = self._object(value["digest"])
        if stored.exists():
            with stored.open("rb") as stream:
                return stream.read(SNIFF_BYTES)
        descriptor = os.open(self._safe(path), os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
        with os.fdopen(descriptor, "rb") as stream:
            return stream.read(SNIFF_BYTES)

    def _changes(self, before, after, deadline):
        carried = {Path(path).parts[:-1] for path, value in after.items()
                   if Path(path).name == CARRIED and value.get("size") == 16 and path not in before}
        noise = self._noise(before.keys() | after.keys())
        files, diffed = [], 0
        diff_deadline = min(deadline, time.monotonic() + DIFF_SECONDS)
        for path in sorted(before.keys() | after.keys()):
            old, new = before.get(path), after.get(path)
            if path in noise or old and not old.get("digest") or new and not new.get("digest"):
                continue
            if (old and (old["digest"], old["mode"])) == (new and (new["digest"], new["mode"])):
                continue
            if not old and any(Path(path).parts[:len(folder)] == folder for folder in carried):
                continue
            diff, added, removed = "", None, None
            if time.monotonic() < diff_deadline and diffed < DIFF_FILES and max((old or {}).get("size", 0), (new or {}).get("size", 0)) <= TEXT_DIFF_BYTES:
                try:
                    if any(text_content(self._peek(value, path, deadline), whole=False) is None for value in (old, new) if value):
                        raise UnicodeError()
                    left = self._bytes(old)
                    right = self._bytes(new) if new and self._object(new["digest"]).exists() else self._read(path, deadline)[1] if new else b""
                    left_text = text_content(left)
                    right_text = text_content(right)
                    if left_text is None or right_text is None:
                        raise UnicodeError()
                    diffed += 1
                    lines = list(difflib.unified_diff(left_text.splitlines(), right_text.splitlines(), fromfile="before", tofile="after", lineterm=""))
                    body = [line for line in lines[2:] if not line.startswith("@@")]
                    added, removed = sum(line.startswith("+") for line in body), sum(line.startswith("-") for line in body)
                    diff = "\n".join(lines)[:12000]
                except (UnicodeError, OSError, ValueError, TimeoutError):
                    pass
            files.append({"path": path, "before": old, "after": new, "diff": diff, "added": added, "removed": removed})
        return files

    @staticmethod
    def _view(file):
        change = "added" if not file.get("before") else "removed" if not file.get("after") else "changed"
        return {"path": file["path"], "diff": file["diff"], "change": change, "added": file.get("added"), "removed": file.get("removed"),
                **{name: True for name in ("later", "unsure") if file.get(name)}}

    @staticmethod
    def _span(records, index):
        run, end = records[index].get("run"), index + 1
        while run and end < len(records) and run in records[end].get("others", []):
            end += 1
        return records[index + 1:end], records[end] if end < len(records) else None

    def _diverged(self, mids, data, record):
        before, after, found = data["manifest"], record["manifest"], set()
        for path in before.keys() | after.keys():
            old, new = before.get(path), after.get(path)
            if path in mids or old and not old.get("digest") or new and not new.get("digest"):
                continue
            if not new and self._unseen(record, path) or not old and self._unseen(data, path):
                mids[path] = UNKNOWN
            elif mark(old) != mark(new):
                mids[path] = new
                found.add(path)
        return found

    def _bounds(self, records, index):
        data = records[index]
        mids, owned = dict(data.get("mids", {})), set(data.get("owned", []))
        overlapped = bool(data.get("others") or data.get("overlapped") or "others" not in data)
        if closed := data.get("closed"):
            return {**closed, "manifest": patched(data["manifest"], closed["changes"])}, mids, owned, overlapped
        meanwhile, following = self._span(records, index)
        for record in meanwhile:
            found = self._diverged(mids, data, record)
            if not overlapped:
                owned |= found
            overlapped = True
        return following, mids, owned, overlapped

    def _keep_bounds(self, records, index, dropped):
        data = records[index]
        meanwhile, following = self._span(records, index)
        ends = following is not None and following["id"] in dropped
        if data.get("closed") or not ends and not any(record["id"] in dropped for record in meanwhile):
            return
        following, data["mids"], owned, data["overlapped"] = self._bounds(records, index)
        data["owned"] = sorted(owned)
        if ends:
            before, after = data["manifest"], following["manifest"]
            data["closed"] = {**{name: following[name] for name in ("id", "uncovered", "partial", "stopped") if name in following},
                              "changes": {path: after.get(path) for path in before.keys() | after.keys() if before.get(path) != after.get(path)}}
        self._write(data["id"], data)

    def _doubts(self, data, file, sure, now):
        after, run, spans = file["after"], data.get("run"), data.get("spans", [])
        if after is None:
            return {"unsure": True}
        changed = after.get("mtime", 0)
        placed = after.get("ctime", changed)
        if run in self.ago and spans and not data.get("job") and spans[-1][1] + END_SLACK < min(changed, placed) and changed <= now:
            return {"later": True}
        during = changed <= placed and all(any(start <= at <= end + END_SLACK for start, end in spans) for at in (changed, placed))
        if not sure or not during or any(Path(file["path"]).is_relative_to(root) for root in self.apart):
            return {"unsure": True}
        return {}

    def _compared(self, records, index, live, deadline):
        data, now = records[index], time.time_ns()
        following, mids, owned, overlapped = self._bounds(records, index)
        end = following or live
        before, after = data["manifest"], dict(end["manifest"])
        for path in before.keys() - after.keys():
            if self._unseen(end, path):
                after[path] = before[path]
        after = {path: entry for path, entry in patched(after, mids).items() if path in before or not self._unseen(data, path)}
        return [{**file, **self._doubts(data, file, not overlapped or file["path"] in owned, now)}
                for file in self._changes(before, after, deadline)]

    def list(self, *, member, compact=False):
        records = self._records()
        if not records:
            return []
        deadline = time.monotonic() + WALK_SECONDS
        manifest, uncovered, stopped = self._capture(records[-1]["manifest"], deadline, store=False)
        live = {"manifest": manifest, "uncovered": uncovered, "stopped": stopped, "partial": stopped is not None or bool(uncovered)}
        output = []
        for index, data in enumerate(records):
            if data["member"] != member:
                continue
            following, _, _, others = self._bounds(records, index)
            spans = [data, following or live, *self._span(records, index)[0]]
            incomplete = any(span["partial"] for span in spans)
            omitted = sorted({path for span in spans for path in span["uncovered"]})
            window = following["id"] if following else None
            if data["state"] == "restored" or data.get("restore_remaining"):
                files = data.get("review", [])
            elif window and data.get("review_after") == window and "review" in data:
                files = data["review"]
            else:
                files = self._compared(records, index, live, deadline)
            noise = self._noise(file["path"] for file in files)
            if noise:
                files = [file for file in files if file["path"] not in noise]
            if not files and not incomplete and data["state"] != "restored":
                continue
            if data["state"] != "restored" and not data.get("restore_remaining"):
                data["history"] = files
            else:
                data.setdefault("history", files)
            token = hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()
            if data["state"] != "restored":
                reviews = data.setdefault("reviews", {})
                known = (token in reviews and data.get("review") == files and data.get("review_after") == window
                         and data.get("history") == files)
                reviews[token] = files
                while len(reviews) > 5:
                    del reviews[next(iter(reviews))]
                data["review"] = files
                data["review_after"] = window
                if not known:
                    self._write(data["id"], data)
            output.append({key: data[key] for key in ("id", "member", "turn", "created", "state")} | {
                "partial": incomplete, "uncovered": omitted, "review_token": token, "others": others,
                "files": [{key: value for key, value in self._view(file).items() if key != "diff"}
                          if compact else self._view(file) for file in data["history"]]})
        return list(reversed(output))[:MAX_CHECKPOINTS]

    def show(self, identifier, *, member, path):
        data = self._get(identifier)
        if data.get("member") != member or "manifest" not in data:
            raise ValueError("unknown_checkpoint")
        if "review" not in data or data["state"] == "ready" and not data.get("review_after") and not data.get("restore_remaining"):
            self.list(member=member)
            data = self._get(identifier)
        files = data.get("history", data.get("review", []))
        noise = self._noise(file["path"] for file in files)
        file = next((entry for entry in files if entry["path"] == path and path not in noise), None)
        if file is None:
            raise ValueError("unknown_file")
        before = file.get("before")
        content = self._bytes(before) if before else b""
        after = file.get("after")
        after_content = self._bytes(after) if after and self._object(after["digest"]).exists() else (
            self._read(file["path"], time.monotonic() + WALK_SECONDS)[1] if after else b"")
        is_text = (max((before or {}).get("size", 0), (after or {}).get("size", 0)) <= TEXT_DIFF_BYTES
                   and text_content(content) is not None and (not after or text_content(after_content) is not None))
        text = text_content(content)[:20000] if is_text else None
        result = {"path": path, "change": self._view(file)["change"], "text": text,
                  "diff": file.get("diff", "") if text is not None else "", "is_text": text is not None,
                  "now": (after or {}).get("digest"), **{name: True for name in ("later", "unsure") if file.get(name)}}
        if text is None:
            result["message"] = "This file is not text; its bytes are not shown."
        return result

    def _kept(self, saved, file):
        entry = saved["manifest"].get(file["path"])
        if mark(entry) != mark(file["after"]):
            return False
        if not entry:
            return not self._unseen(saved, file["path"])
        try:
            return self._bytes(entry) is not None
        except (ValueError, OSError):
            return False

    def restore(self, identifier, *, member, review_token=None, paths=None, shown=None, by=None):
        data = self._get(identifier)
        if data.get("member") != member or data.get("state") != "ready" or "manifest" not in data:
            raise ValueError("unknown_checkpoint")
        reviewed = {file["path"]: file for file in data.get("review", [])}
        self.list(member=member)
        data = self._get(identifier)
        latest = {file["path"]: file for file in data.get("review", [])}
        if paths is None and review_token is None:
            records = self._records()
            if self._bounds(records, next(index for index, item in enumerate(records) if item["id"] == identifier))[3]:
                return {"refused": "others_worked"}
        saved = next((record for record in self._records() if record.get("run") == by), None) if by else None
        if by and saved is None:
            raise ValueError("unknown_checkpoint")
        restored, skipped, reasons = [], [], {}
        deadline = time.monotonic() + WALK_SECONDS
        if review_token is not None and review_token not in data.get("reviews", {}):
            raise ValueError("checkpoint_changed")
        chosen = {file["path"]: file for file in data["reviews"][review_token]} if review_token is not None else {**latest, **reviewed}
        files = [*(doubted_as(latest.get(path, file), file) for path, file in chosen.items()),
                 *(file for path, file in latest.items() if path not in chosen)]
        data.setdefault("history", files)
        data["restore_remaining"] = True
        noise = self._noise(file["path"] for file in files)
        if paths is not None:
            if not isinstance(paths, list) or any(not isinstance(path, str) for path in paths):
                raise ValueError("invalid_paths")
            available = {file["path"] for file in files}
            if any(path not in available for path in paths):
                raise ValueError("unknown_file")
            selected = set(paths)
        else:
            selected = set(chosen)
        remaining = []
        for file in files:
            if file["path"] not in selected:
                remaining.append(file)
                continue
            if file["path"] in noise:
                remaining.append(file)
                continue
            try:
                path = self._safe(file["path"])
                if file.get("later"):
                    raise ValueError("later_change")
                if file.get("unsure") and (shown or {}).get(file["path"], "") != (file["after"] or {}).get("digest"):
                    raise ValueError("others_may_have_changed")
                if saved and not self._kept(saved, file):
                    self._unchanged(path, file["after"], deadline)
                    raise ValueError("no_way_back")
                self._put_back(path, file["before"], file["after"], deadline)
                restored.append(str(path))
            except ValueError as error:
                skipped.append(file["path"])
                remaining.append(file)
                reasons[file["path"]] = "changed_since_checkpoint" if str(error) == "later_change" else str(error)
            except TimeoutError:
                skipped.append(file["path"])
                remaining.append(file)
                reasons[file["path"]] = "restore_timeout"
            except OSError:
                skipped.append(file["path"])
                remaining.append(file)
                reasons[file["path"]] = "file_unavailable"
        data["review"] = remaining
        data["reviews"] = {hashlib.sha256(json.dumps(remaining, sort_keys=True).encode()).hexdigest(): remaining}
        data["state"] = "restored" if not remaining else "ready"
        self._write(identifier, data)
        return {"restored": restored, "skipped": skipped, "reasons": reasons}


def main():
    action, metadata = sys.argv[1], json.loads(sys.argv[2])
    store = CheckpointStore("/home/cua/workspace/.raphael-checkpoints", ["/home/cua/workspace", "/home/cua/team"],
                            ago=metadata.get("ago"), asked=metadata.get("asked"), jobs=metadata.get("jobs", []), mixed=metadata.get("mixed", []),
                            apart=metadata.get("apart", []))
    if action == "begin":
        others = {*metadata.get("others", []), *running_jobs()} - {metadata.get("run")}
        result = store.begin(member=metadata["member"], turn=metadata["turn"], run=metadata.get("run"),
                             others=sorted(others), keep=metadata.get("keep"))
    elif action == "list":
        result = store.list(member=metadata["member"], compact=True)
    elif action == "show":
        result = store.show(metadata["id"], member=metadata["member"], path=metadata["path"])
    elif action == "restore":
        result = store.restore(metadata["id"], member=metadata["member"], review_token=metadata.get("review_token"),
                               paths=metadata.get("paths"), shown=metadata.get("shown"), by=metadata["by"])
    else:
        raise ValueError("unknown_action")
    try:
        clock = store.now() / 1e9
    except OSError:
        clock = None
    print(json.dumps({"result": result, "clock": clock}))


if __name__ == "__main__":
    main()
