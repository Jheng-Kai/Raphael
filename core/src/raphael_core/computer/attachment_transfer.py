import asyncio
import json
import mimetypes
from pathlib import Path

from ..agent.plugins import PluginResult
from ..protocol import RpcError
from ..services.attachment_store import FILE_REFERENCE, TRANSFER_NOTE
from ..services.attachments import Attachment, MAX_FILE_BYTES
from ..services.video import place
from ..worker.guards import wrap_untrusted
from .owner_transfer import place_remote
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


async def place_attachment(store, arguments, team, *, vm=None, target=None):
    if store is None:
        return PluginResult(False, "file_unavailable")
    try:
        file, = store.select([arguments.get("index", arguments.get("id"))])
        source = store.owned_path(file["id"])
        name = store.transfer_name(source)
        if target is not None and target.remote:
            name = await place_remote(vm, target, source, name, folder=f"{SHARED}/attachments", refuse_links=True)
            path = f"{SHARED}/attachments/{name}"
        else:
            folder = Path(team) / "attachments"
            name = await asyncio.to_thread(place, source, folder, name)
            path = f"{SHARED}/attachments/{name}" if target is not None else str(folder / name)
    except (RpcError, OSError, TypeError, ValueError, VmError):
        return PluginResult(False, "file_unavailable")
    return PluginResult(True, text=json.dumps({"computer_path": path, **({"host_path": path} if target is None else {}),
                                              "name": wrap_untrusted("attachment_to_computer", name, ok=True)}, ensure_ascii=False))


async def attach_local(store, path):
    if store is None or not path.is_file() or path.stat().st_size > MAX_FILE_BYTES:
        raise OSError("file unavailable")
    data = await asyncio.to_thread(path.read_bytes)
    return await store.save_async(Attachment(path.name, mimetypes.guess_type(path.name)[0] or "application/octet-stream", data))
