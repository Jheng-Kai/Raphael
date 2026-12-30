import asyncio
import json
import mimetypes
from pathlib import Path

from .. import work_area

from ..agent.plugins import PluginResult
from ..protocol import RpcError
from ..services.attachment_store import FILE_REFERENCE, TRANSFER_NOTE, openable, readable
from ..services.attachments import Attachment, MAX_FILE_BYTES
from ..services.video import place
from ..worker.guards import wrap_untrusted
from .owner_transfer import REMOTE_FILE_MAX, place_remote
from .vm import SHARED, VmError

ATTACHMENT_TO_COMPUTER = {
    "description": TRANSFER_NOTE + " Returns the path in the team folder.",
    "parameters": {"type": "object", "properties": {"index": FILE_REFERENCE["anyOf"][0], "id": FILE_REFERENCE["anyOf"][1]},
                   "minProperties": 1, "maxProperties": 1, "additionalProperties": False},
}
ATTACH = {
    "description": "Attach a file from your work or team folder to this conversation. Returns its attachment ID.",
    "parameters": {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"], "additionalProperties": False},
}
NOT_OPENABLE = ("The file is attached, but the owner cannot open this type of file in the app. Unless they asked for this very file, "
                "attach it again as .html or .txt, or write its content in your message.")


def attached(saved):
    result = {"attachment": saved.metadata()}
    if not openable(saved.stored_id) and not readable(saved):
        result["note"] = NOT_OPENABLE
    return PluginResult(True, text=json.dumps(result, ensure_ascii=False))


async def place_attachment(store, arguments, team, *, vm=None, target=None, reach=None, guest_rules=None):
    if store is None:
        return PluginResult(False, "file_unavailable")
    try:
        file, = store.select([arguments.get("index", arguments.get("id"))])
        source = store.owned_path(file["id"])
        name = store.transfer_name(source)
        if target is not None and target.remote:
            folder = f"{SHARED}/attachments"
            if reach is not None and reach(folder) == work_area.PROJECT:
                raise VmError("forbidden")
            refused, inside = guest_rules() if guest_rules is not None else ((), ())
            name = await place_remote(vm, target, source, name, folder=folder, refuse_links=True,
                                      refused=refused, inside=inside)
            path = f"{folder}/{name}"
        else:
            folder = Path(team) / "attachments"
            if reach is not None and reach(folder) == work_area.PROJECT:
                raise VmError("forbidden")
            name = await asyncio.to_thread(place, source, folder, name)
            path = f"{SHARED}/attachments/{name}" if target is not None else str(folder / name)
    except VmError as error:
        if str(error) == "forbidden":
            return PluginResult(False, "forbidden", work_area.UNCHOSEN_WORDS)
        if str(error) == "file_too_large":
            return PluginResult(False, "file_too_large",
                                f"This file is too large for the remote computer. The limit is {REMOTE_FILE_MAX // (1024 * 1024)} MiB.")
        return PluginResult(False, "file_unavailable")
    except (RpcError, OSError, TypeError, ValueError):
        return PluginResult(False, "file_unavailable")
    return PluginResult(True, text=json.dumps({"computer_path": path, **({"host_path": path} if target is None else {}),
                                              "name": wrap_untrusted("attachment_to_computer", name, ok=True)}, ensure_ascii=False))


async def attach_local(store, path, origin=None):
    if store is None or not path.is_file() or path.stat().st_size > MAX_FILE_BYTES:
        raise OSError("file unavailable")
    data = await asyncio.to_thread(path.read_bytes)
    return await store.save_async(Attachment(path.name, mimetypes.guess_type(path.name)[0] or "application/octet-stream", data,
                                             origin=origin))
