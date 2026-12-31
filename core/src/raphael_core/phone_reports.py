import asyncio
import base64
import hashlib
import mimetypes
import re
from pathlib import Path

from . import phone_lines
from .background.tasks import MAX_ARTIFACT_BYTES
from .paths import local_storage_root
from .protocol import invalid_params


UNAVAILABLE = "unavailable report file"
RANGE = 8 * 1024 * 1024


def deliveries(row):
    task = row.get("report")
    if (not task or row.get("kind") != "report" or row["status"] != "done" or task["state"] != "done"
            or row["member_id"] != task["member_id"] or task["task_id"] != row.get("report_task_id")):
        return
    evidence = [item for item in task.get("evidence", ())
                if item.get("verdict") == "verified" and item.get("kind") == "artifact" and item.get("uri")]
    shown = set()
    for item in evidence[-4:]:
        if (not item.get("workspace") or item.get("task_id") != task["task_id"] or not item.get("id")
                or not re.fullmatch(r"[0-9a-f]{64}", item.get("digest") or "")):
            continue
        path = Path(item["uri"])
        name = phone_lines.name(path.name)
        if path.is_absolute() or ".." in path.parts or not name or ":" in name or name in (".", ".."):
            continue
        if (name, item["digest"]) in shown:
            continue
        shown.add((name, item["digest"]))
        identity = (row["room_id"], row["thread_id"], row["id"], task["task_id"], item["id"], item["digest"])
        key = hashlib.sha256(":".join(map(str, identity)).encode()).hexdigest()
        mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
        yield dict(id=key, name=name, mime=mime), (item["workspace"], item["uri"], item["digest"])


def visible(app, params):
    row = app._conn.execute(
        "SELECT m.* FROM room_messages m JOIN rooms r ON r.id=m.room_id AND r.hidden=0 "
        "JOIN room_threads h ON h.id=m.thread_id AND h.room_id=m.room_id "
        "WHERE m.room_id=? AND m.thread_id=? AND m.id=? AND m.kind='report'",
        (params["room_id"], params["thread_id"], params["message_id"])).fetchone()
    if row:
        for file, source in deliveries(app.rooms._message(row)):
            if file["id"] == params["id"]:
                return file, source
    raise invalid_params(UNAVAILABLE)


def checked_range(source, offset, length):
    workspace, uri, expected = source
    try:
        root = local_storage_root(workspace)
        path = (root / uri).resolve(strict=True)
        if not path.is_relative_to(root) or not path.is_file() or path.stat().st_size > MAX_ARTIFACT_BYTES:
            raise invalid_params(UNAVAILABLE)
        digest, size, data = hashlib.sha256(), 0, bytearray()
        with path.open("rb") as stream:
            while part := stream.read(1024 * 1024):
                end = size + len(part)
                if end > MAX_ARTIFACT_BYTES:
                    raise invalid_params(UNAVAILABLE)
                if end > offset and size < offset + length:
                    data.extend(part[max(0, offset - size):offset + length - size])
                digest.update(part)
                size = end
    except (OSError, ValueError, RuntimeError):
        raise invalid_params(UNAVAILABLE) from None
    if offset > size or digest.hexdigest() != expected:
        raise invalid_params(UNAVAILABLE)
    return {"size": size, "offset": offset, "data": base64.b64encode(data).decode("ascii")}


async def read(app, params):
    numbers = ("room_id", "thread_id", "message_id", "offset", "length")
    if (set(params) != {*numbers, "id"} or not isinstance(params["id"], str)
            or not re.fullmatch("[0-9a-f]{64}", params["id"])
            or any(type(params[key]) is not int or not (0 if key == "offset" else 1) <= params[key] < 2**63
                   for key in numbers) or params["length"] > RANGE):
        raise invalid_params(UNAVAILABLE)
    file, source = visible(app, params)
    result = await asyncio.to_thread(checked_range, source, params["offset"], params["length"])
    if visible(app, params) != (file, source):
        raise invalid_params(UNAVAILABLE)
    return {**result, "mime": file["mime"]}
