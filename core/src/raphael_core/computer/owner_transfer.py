import asyncio
import base64
import json
import os
import re
import secrets
import shutil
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
    partial = root / f".raphael-{secrets.token_hex(6)}.part"
    try:
        with open(source, "rb") as reader, open(partial, "xb") as writer:
            shutil.copyfileobj(reader, writer, 1 << 20)
        local_storage_root(root)
        for candidate in numbered(name):
            target = root / candidate
            if target.is_symlink() or target.is_junction():
                raise ValueError("outside_workspace")
            try:
                os.link(partial, target)
            except FileExistsError:
                continue
            return candidate
        raise OSError("no free name")
    finally:
        partial.unlink(missing_ok=True)


async def place_remote(vm, target, source, name, *, folder=SHARED, refuse_links=False):
    size = await asyncio.to_thread(lambda: Path(source).stat().st_size)
    if size > REMOTE_FILE_MAX:
        raise VmError("file_too_large")
    data = base64.b64encode(await asyncio.to_thread(Path(source).read_bytes)).decode("ascii")
    for candidate in numbered(name):
        request = {"action": "write", "path": f"{folder}/{candidate}", "data": data, "expected": "absent"}
        if refuse_links:
            request["refuse_links"] = True
        answer = await vm.file_request(target, request)
        if answer.get("error") == "changed":
            continue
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
