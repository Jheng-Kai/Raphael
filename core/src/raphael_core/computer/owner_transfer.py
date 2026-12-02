import asyncio
import base64
import json
import os
import re
import secrets
import shutil
import stat
from pathlib import Path

from ..paths import local_storage_root
from .vm import SHARED, VmError

CLIPBOARD_MAX = 1_000_000
REMOTE_FILE_MAX = 32 * 1024 * 1024
NAME_MAX = 200
RESERVED = frozenset({"con", "prn", "aux", "nul", *(f"com{n}" for n in range(1, 10)), *(f"lpt{n}" for n in range(1, 10))})


def clipboard_text(result):
    if not isinstance(result, dict):
        return None
    found = [result.get("structuredContent")]
    for item in result.get("content") or []:
        if isinstance(item, dict) and item.get("type") == "text" and isinstance(item.get("text"), str):
            try:
                found.append(json.loads(item["text"]))
            except ValueError:
                pass
    for value in found:
        if isinstance(value, dict) and isinstance(value.get("text"), str):
            return value["text"]
    return None


def safe_name(name):
    if type(name) is not str:
        raise ValueError("name")
    base = re.split(r"[\\/]", name)[-1]
    base = re.sub(r'[\x00-\x1f\x7f<>:"|?*]', "_", base).strip().rstrip(". ")
    stem, dot, suffix = base.rpartition(".")
    if len(base) > NAME_MAX:
        base = (stem[:NAME_MAX - len(suffix) - 1] + "." + suffix) if dot and stem and len(suffix) < 20 else base[:NAME_MAX]
    if not base or base in (".", "..") or base.split(".")[0].lower() in RESERVED:
        base = "_" + base if base not in ("", ".", "..") else "file"
    return base


def numbered(name):
    stem, dot, suffix = name.rpartition(".")
    if not dot or not stem:
        stem, suffix = name, ""
    yield name
    for number in range(2, 1000):
        yield f"{stem} ({number}){'.' + suffix if suffix else ''}"


def place_copy(source, root, name):
    root = local_storage_root(root)
    root.mkdir(parents=True, exist_ok=True)
    partial = f".raphael-{secrets.token_hex(6)}.part"
    from .files_guest import Folder, SAFE
    if not SAFE:
        return _place_checked_copy(source, root, name, partial)
    folder = Folder(root.anchor, root.parts[1:], nofollow=True)
    try:
        fd = folder.open(partial, os.O_WRONLY | os.O_CREAT | os.O_EXCL)
        try:
            with os.fdopen(fd, "wb") as writer, open(source, "rb") as reader:
                shutil.copyfileobj(reader, writer, 1 << 20)
            for candidate in numbered(name):
                try:
                    if stat.S_ISLNK(folder.stat(candidate).st_mode):
                        raise ValueError("outside_workspace")
                except FileNotFoundError:
                    pass
                try:
                    folder.link(partial, candidate)
                except FileExistsError:
                    continue
                return candidate
            raise OSError("no free name")
        finally:
            folder.remove(partial)
    finally:
        folder.close()


def _place_checked_copy(source, root, name, partial):
    from .host_browser import created, opened_in

    path = root / partial
    writer, discard = created(path)
    with writer:
        try:
            if not opened_in(writer, root):
                raise ValueError("outside_workspace")
            with open(source, "rb") as reader:
                shutil.copyfileobj(reader, writer, 1 << 20)
            writer.flush()
            local_storage_root(root)
            if not opened_in(writer, root):
                raise ValueError("outside_workspace")
            for candidate in numbered(name):
                target = root / candidate
                if target.is_symlink() or target.is_junction():
                    raise ValueError("outside_workspace")
                try:
                    os.link(path, target)
                except FileExistsError:
                    continue
                return candidate
            raise OSError("no free name")
        finally:
            discard()


async def place_remote(vm, target, source, name, *, folder=SHARED, refuse_links=False, refused=(), inside=()):
    size = await asyncio.to_thread(lambda: Path(source).stat().st_size)
    if size > REMOTE_FILE_MAX:
        raise VmError("file_too_large")
    data = base64.b64encode(await asyncio.to_thread(Path(source).read_bytes)).decode("ascii")
    for candidate in numbered(name):
        request = {"action": "write", "path": f"{folder}/{candidate}", "data": data, "expected": "absent"}
        if refuse_links:
            request["refuse_links"] = True
        if refused:
            request.update(refused=refused, inside=inside)
        answer = await vm.file_request(target, request)
        if answer.get("error") == "changed":
            continue
        if answer.get("error") == "unchosen":
            raise VmError("forbidden")
        if "error" in answer:
            raise VmError("file_unavailable")
        return candidate
    raise VmError("file_unavailable")


async def hand_over(vm, target, source, name):
    if not target.remote and target.shared is not None:
        try:
            root = local_storage_root(target.shared)
        except ValueError:
            raise VmError("file_unavailable") from None
        return await asyncio.to_thread(place_copy, source, root, name)
    return await place_remote(vm, target, source, name)
