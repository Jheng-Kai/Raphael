# Adapted from NousResearch/hermes-agent (MIT).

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
NO_LOCKS = {getattr(errno, name, None) for name in ("EOPNOTSUPP", "ENOTSUP", "ENOSYS", "EINVAL", "ENOLCK")}


@contextlib.contextmanager
def alone(folder):
    if fcntl is None:
        yield
        return
    descriptor, until = os.open(folder, os.O_RDONLY), time.monotonic() + ALONE_SECONDS
    try:
        while True:
            try:
                fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                if time.monotonic() >= until:
                    raise
                time.sleep(0.02)
                continue
            except OSError as error:
                if error.errno not in NO_LOCKS:
                    raise
            break
        yield
    finally:
        os.close(descriptor)


def mark(entry):
    return entry and (entry["digest"], entry["mode"])


def digests(record):
    entries = [*record["manifest"].values(), *record.get("mids", {}).values(), *record.get("closed", {}).get("changes", {}).values()]
    return {entry["digest"] for entry in entries if entry and entry.get("digest")}


def patched(manifest, changes):
    return {path: entry for path, entry in {**manifest, **changes}.items() if entry}


def text_content(content):
    for bom, encoding in ((b"\xef\xbb\xbf", "utf-8"), (b"\xff\xfe", "utf-16-le"), (b"\xfe\xff", "utf-16-be")):
        if content.startswith(bom):
            try:
                return content[len(bom):].decode(encoding)
            except UnicodeDecodeError:
                return None
    if b"\0" in content[:SNIFF_BYTES]:
        return None
    try:
        return content.decode("utf-8")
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


class CheckpointStore:
    def __init__(self, archive, roots):
        self.archive = Path(archive)
        self.roots = [Path(root).absolute() for root in roots]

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
                "size": info.st_size, "mtime": info.st_mtime_ns}, content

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

    def _capture(self, previous, deadline, *, store):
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
                    return files, uncovered + [str(directory)], True
                if browser_profile(names, dirs):
                    dirs[:] = []
                    continue
                dirs[:] = sorted(name for name in dirs if not noise_folder(name) and not (Path(directory) / name).is_symlink())
                for name in sorted(names):
                    if time.monotonic() >= deadline or len(files) >= MAX_FILES:
                        return files, uncovered + [str(Path(directory) / name)], True
                    path = Path(directory) / name
                    if noise_file(name):
                        continue
                    key = str(path)
                    try:
                        self._safe(path)
                        info = path.stat()
                        value = {"digest": None, "size": info.st_size, "mtime": info.st_mtime_ns, "mode": stat.S_IMODE(info.st_mode)}
                        files[key] = value
                        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > MAX_FILE_BYTES:
                            raise ValueError("uncovered_file")
                        old = previous.get(key)
                        if old and old.get("digest") and (old["size"], old["mtime"]) == (value["size"], value["mtime"]) and self._object(old["digest"]).is_file():
                            files[key] = {**value, "digest": old["digest"]}
                            continue
                        value, content = self._read(path, deadline)
                        if store:
                            obj = self._object(value["digest"])
                            if not obj.exists():
                                if total + len(content) > MAX_ARCHIVE_BYTES:
                                    pinned = {item["digest"] for item in files.values() if item.get("digest")}
                                    total = self._make_room(len(content), pinned, deadline)
                                    if total + len(content) > MAX_ARCHIVE_BYTES:
                                        raise ValueError("archive_full")
                                self._atomic(obj, content)
                                total += len(content)
                        files[key] = value
                    except TimeoutError:
                        return files, uncovered + [key], True
                    except (ValueError, OSError):
                        uncovered.append(key)
        return files, uncovered, bool(uncovered)

    def _make_room(self, size, pinned, deadline):
        records = self._records()
        while records and time.monotonic() < deadline:
            oldest = records.pop(0)
            (self.archive / (oldest["id"] + ".json")).unlink()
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
        return json.loads(path.read_text(encoding="utf-8"))

    @staticmethod
    def _same(left, right):
        return {path: (entry.get("digest"), entry["mode"], entry["size"]) for path, entry in left.items()} == {
            path: (entry.get("digest"), entry["mode"], entry["size"]) for path, entry in right.items()}

    def begin(self, *, member, turn, run=None, others=()):
        records = self._records()
        if any(item.get("run") == run if run else item["member"] == member and item["turn"] == turn for item in records):
            return None
        previous = records[-1]["manifest"] if records else {}
        deadline = time.monotonic() + WALK_SECONDS
        if STARTED is not None:
            deadline = min(deadline, STARTED + GUEST_SECONDS - WRITE_SECONDS)
        if deadline <= time.monotonic():
            raise TimeoutError("no time left to walk the workspace")
        manifest, uncovered, partial = self._capture(previous, deadline, store=True)
        latest = records[-1] if records else None
        if (latest and latest["member"] == member and latest.get("run") not in others and self._same(manifest, previous)
                and uncovered == latest.get("uncovered", []) and partial == latest.get("partial", False)):
            if (manifest != previous or "review" in latest or latest["state"] == "restored"
                    or (latest.get("run"), latest.get("others", [])) != (run, list(others))):
                latest.update(turn=turn, run=run, others=list(others), manifest=manifest, state="ready",
                              created=time.time_ns() // 1_000_000, order=time.time_ns())
                latest.pop("review", None)
                latest.pop("reviews", None)
                latest.pop("history", None)
                for name in ("restore_remaining", "mids", "closed", "overlapped"):
                    latest.pop(name, None)
                self._write(latest["id"], latest)
                self._prune()
            return None
        identifier = secrets.token_hex(16)
        self._write(identifier, {"id": identifier, "member": member, "turn": turn, "run": run, "others": list(others),
                                 "created": time.time_ns() // 1_000_000,
                                 "order": time.time_ns(), "state": "ready", "manifest": manifest,
                                 "uncovered": uncovered, "partial": partial})
        self._prune()
        return identifier

    def _prune(self):
        records = self._records()
        counts, dropped = {}, set()
        for record in reversed(records):
            member = record["member"]
            counts[member] = counts.get(member, 0) + 1
            if counts[member] > MAX_CHECKPOINTS:
                dropped.add(record["id"])
        for index, record in enumerate(records):
            if dropped and record["id"] not in dropped:
                self._keep_bounds(records, index, dropped)
        for identifier in dropped:
            (self.archive / (identifier + ".json")).unlink()
        used = set().union(*(digests(record) for record in records if record["id"] not in dropped))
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
                    if old and text_content(self._peek(old, path, deadline)) is None or new and text_content(self._peek(new, path, deadline)) is None:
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
        return {"path": file["path"], "diff": file["diff"], "change": change, "added": file.get("added"), "removed": file.get("removed")}

    @staticmethod
    def _span(records, index):
        run, end = records[index].get("run"), index + 1
        while run and end < len(records) and run in records[end].get("others", []):
            end += 1
        return records[index + 1:end], records[end] if end < len(records) else None

    @staticmethod
    def _diverged(mids, before, record):
        after = record["manifest"]
        for path in before.keys() | after.keys():
            old, new = before.get(path), after.get(path)
            if path in mids or old and not old.get("digest") or new and not new.get("digest") or not new and record["partial"]:
                continue
            if mark(old) != mark(new):
                mids[path] = new

    def _bounds(self, records, index):
        data = records[index]
        mids, overlapped = dict(data.get("mids", {})), bool(data.get("others") or data.get("overlapped"))
        if closed := data.get("closed"):
            return {**closed, "manifest": patched(data["manifest"], closed["changes"])}, mids, overlapped
        meanwhile, following = self._span(records, index)
        for record in meanwhile:
            self._diverged(mids, data["manifest"], record)
        return following, mids, overlapped or bool(meanwhile)

    def _keep_bounds(self, records, index, dropped):
        data = records[index]
        meanwhile, following = self._span(records, index)
        ends = following is not None and following["id"] in dropped
        if data.get("closed") or not ends and not any(record["id"] in dropped for record in meanwhile):
            return
        following, data["mids"], data["overlapped"] = self._bounds(records, index)
        if ends:
            before, after = data["manifest"], following["manifest"]
            data["closed"] = {"id": following["id"], "uncovered": following["uncovered"], "partial": following["partial"],
                              "changes": {path: after.get(path) for path in before.keys() | after.keys() if before.get(path) != after.get(path)}}
        self._write(data["id"], data)

    def list(self, *, member, compact=False):
        records = self._records()
        if not records:
            return []
        deadline = time.monotonic() + WALK_SECONDS
        live, uncovered, partial = self._capture(records[-1]["manifest"], deadline, store=False)
        output = []
        for index, data in enumerate(records):
            if data["member"] != member:
                continue
            following, mids, others = self._bounds(records, index)
            incomplete = data["partial"] or (following["partial"] if following else partial)
            omitted = sorted(set(data["uncovered"] + (following["uncovered"] if following else uncovered)))
            after = following["manifest"] if following else live
            if incomplete:
                after = {**{path: value for path, value in data["manifest"].items() if path not in after}, **after}
            after = patched(after, mids)
            window = following["id"] if following else None
            if data["state"] == "restored":
                files = data.get("review", [])
            elif window and data.get("review_after") == window and "review" in data:
                files = data["review"]
            else:
                files = self._changes(data["manifest"], after, deadline)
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
        if "review" not in data:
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
                  "diff": file.get("diff", "") if text is not None else "", "is_text": text is not None}
        if text is None:
            result["message"] = "This file is not text; its bytes are not shown."
        return result

    def restore(self, identifier, *, member, review_token=None, paths=None):
        data = self._get(identifier)
        if data.get("member") != member or data.get("state") != "ready" or "manifest" not in data:
            raise ValueError("unknown_checkpoint")
        if "review" not in data:
            self.list(member=member)
            data = self._get(identifier)
        if paths is None and review_token is None:
            records = self._records()
            index = next((index for index, item in enumerate(records) if item["id"] == identifier), None)
            if index is not None and self._bounds(records, index)[2]:
                return {"refused": "others_worked"}
        restored, skipped, reasons = [], [], {}
        deadline = time.monotonic() + WALK_SECONDS
        if review_token is not None and review_token not in data.get("reviews", {}):
            raise ValueError("checkpoint_changed")
        files = data.get("reviews", {}).get(review_token, data.get("review", []))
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
            selected = {file["path"] for file in files}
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
    store = CheckpointStore("/home/cua/workspace/.raphael-checkpoints", ["/home/cua/workspace", "/home/cua/team"])
    if action == "begin":
        result = store.begin(member=metadata["member"], turn=metadata["turn"], run=metadata.get("run"),
                             others=metadata.get("others", []))
    elif action == "list":
        result = store.list(member=metadata["member"], compact=True)
    elif action == "show":
        result = store.show(metadata["id"], member=metadata["member"], path=metadata["path"])
    elif action == "restore":
        result = store.restore(metadata["id"], member=metadata["member"], review_token=metadata.get("review_token"),
                               paths=metadata.get("paths"))
    else:
        raise ValueError("unknown_action")
    print(json.dumps(result))


if __name__ == "__main__":
    main()
