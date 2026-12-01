import asyncio
import re
import secrets
import shutil
import time
from pathlib import Path, PurePosixPath

from . import skill_git
from .skill_library import MAX_ARCHIVE_ENTRIES, MAX_PACKAGE_BYTES, MAX_SCAN_ENTRIES, junk, walk
from .skill_paths import as_local
from .skill_plugins import relative_path
from .store import MemberError

FOLDER = "skill-sources"
FILE_BYTES = 32 * 1024 * 1024
KEPT_DAYS = 14
_LINK = re.compile(r"(?:https?://\S+|www\.\S+|[\w.-]+/[\w.-]+(?:/[\w.\-~%]+)*/?)")
_DOCUMENTS = (".docx", ".pptx", ".xlsx", ".odt", ".ods", ".odp", ".epub", ".pages", ".numbers", ".key", ".jar", ".apk")

_FORMAT = {("not_found", "no_skill"), ("source", "host"), ("source", "insecure"), ("source", "file_type"),
           ("source", "not_skill_file"), ("skill", "front_matter"), ("skill", "encoding")}


def kind_of(text):
    one = text.strip() if isinstance(text, str) else ""
    if not one or "\n" in one or "\r" in one:
        return "text"
    try:
        if skill_git.address(one) is not None:
            return "git"
    except MemberError:
        return "git"
    if as_local(one).startswith("local:"):
        return "path" if not any(c.isspace() for c in one) or Path(one.strip("\"'")).exists() else "text"
    return "link" if _LINK.fullmatch(one) else "text"


def routed(params):
    text = params.get("text")
    if set(params) - {"text", "access", "name"} or not isinstance(text, str):
        return params
    kind = kind_of(text)
    if kind == "text":
        return params
    one = text.strip()
    if kind == "git":
        where = skill_git.address(one)
        source = where.url
    else:
        source = as_local(one) if kind == "path" else ("https://" + one if one.startswith("www.") else one)
    return {**{k: v for k, v in params.items() if k != "text"}, "source": source}


def needs_agent(error):
    return isinstance(error, MemberError) and (error.kind, error.detail.get("reason")) in _FORMAT


def folder_for(parent):
    root = Path(parent) / FOLDER
    root.mkdir(parents=True, exist_ok=True)
    cutoff = time.time() - KEPT_DAYS * 86400
    for child in root.iterdir():
        try:
            if child.is_dir() and not child.is_symlink() and child.stat().st_mtime < cutoff:
                shutil.rmtree(child, ignore_errors=True)
        except OSError:
            continue
    return root


def _label(text):
    cleaned = re.sub(r"[^\w.\- ]+", "-", PurePosixPath(str(text).replace("\\", "/")).name or "material", flags=re.UNICODE).strip(" .-")
    return (cleaned or "material")[:40]


def _new_folder(root, label):
    folder = root / f"{_label(label)}-{secrets.token_hex(3)}"
    folder.mkdir(parents=True)
    return folder


def _write(folder, entries):
    written = 0
    for path, data in entries:
        try:
            clean = relative_path(path)
        except MemberError:
            continue
        target = folder / clean
        if folder.resolve() not in target.resolve().parents:
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        written += 1
    return written


def unpacked(name, data):
    from . import skill_sources

    if name.lower().endswith(_DOCUMENTS):
        return None
    try:
        with skill_sources._open_archive(name, data) as opened:
            if opened is None:
                return None
            entries, _, _, (describe, fetch) = opened
            kept = [(entry.removeprefix("./"), info) for entry, info in entries if not junk(entry.removeprefix("./"))]
            names = [entry for entry, _ in kept if entry not in (".", "")]
            tops = {entry.split("/")[0] for entry in names}
            wrapper = next(iter(tops)) + "/" if len(tops) == 1 and all("/" in entry for entry in names) else ""
            result, total = [], 0
            for entry, info in kept[:MAX_ARCHIVE_ENTRIES]:
                size = describe(info)
                if not isinstance(size, int) or size > FILE_BYTES or total + size > MAX_PACKAGE_BYTES:
                    continue
                path = entry[len(wrapper):] if entry.startswith(wrapper) else entry
                if path:
                    result.append((path, fetch(info)))
                    total += size
            return result
    except (MemberError, OSError, EOFError, ValueError):
        return None


def tree_of(path):
    result, total = [], 0
    remaining = [MAX_SCAN_ENTRIES]
    for _, _, files in walk(path, remaining, hidden=True):
        for file, info in files:
            if info.st_size <= FILE_BYTES and total + info.st_size <= MAX_PACKAGE_BYTES and len(result) < MAX_ARCHIVE_ENTRIES:
                result.append((file.relative_to(path).as_posix(), file.read_bytes()))
                total += info.st_size
    return result


async def hand_over(params, parent, *, kept=None):
    from . import skill_sources

    if "text" in params:
        return {"kind": "text", "label": "pasted text"}
    root = None

    def made(label):
        nonlocal root
        root = folder_for(parent)
        return _new_folder(root, label)

    if "file" in params:
        name = params["file"]["name"]
        data = await asyncio.to_thread(skill_sources.uploaded_bytes, params["file"])
        entries = await asyncio.to_thread(unpacked, name, data)
        if not entries:
            return {"kind": "file", "label": name}
        folder = made(re.sub(r"\.(zip|skill|tar\.gz|tgz|tar\.bz2|tar\.xz|tar)$", "", name, flags=re.I))
        await asyncio.to_thread(_write, folder, entries)
        return {"kind": "folder", "label": name, "path": str(folder)}
    if "files" in params:
        entries = await asyncio.to_thread(skill_sources.tree_entries, params["files"])
        tops = {path.split("/")[0] for path, _ in entries}
        wrapped = len(tops) == 1 and all("/" in path for path, _ in entries)
        label = tops.pop() if wrapped else "dropped files"
        if wrapped:
            entries = [(path.split("/", 1)[1], data) for path, data in entries]
        folder = made(label)
        await asyncio.to_thread(_write, folder, entries)
        return {"kind": "folder", "label": label, "path": str(folder)}
    source = params["source"].strip()
    if source.startswith("local:"):
        path = await asyncio.to_thread(skill_sources.local_path, source)
        if path.is_file():
            entries = await asyncio.to_thread(lambda: unpacked(path.name, path.read_bytes()) if path.stat().st_size <= MAX_PACKAGE_BYTES else None)
            if entries:
                folder = made(path.stem)
                await asyncio.to_thread(_write, folder, entries)
                return {"kind": "folder", "label": path.name, "path": str(folder)}
        return {"kind": "path", "label": path.name or str(path), "path": str(path)}
    if kept is not None:
        where = skill_git.address(source)
        return {"kind": "folder", "label": where.name, "path": str(kept), "address": where.url}
    from .skill_github import parse

    try:
        target = parse(source)
    except MemberError:
        target = None
    if target is not None and not target.file and not target.skill:
        where = skill_git.Address(f"https://github.com/{target.repo}.git", "github.com", target.repo.split("/")[1], "https")
        try:
            folder = await skill_git.fetch(where, await asyncio.to_thread(folder_for, parent))
            return {"kind": "folder", "label": target.repo, "path": str(folder), "address": f"https://github.com/{target.repo}"}
        except MemberError:
            pass
    return {"kind": "link", "label": source, "address": source if "://" in source else "https://" + source}
