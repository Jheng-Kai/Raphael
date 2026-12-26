import json

from ..protocol import RpcError
from .attachments import Attachment
from .attachment_store import turn_scope


def artifact_payload(content, store, *, scope=None, turn_id=None):
    if store is None:
        return None
    try:
        data = json.loads(content) if isinstance(content, str) else content
        if isinstance(data, dict) and isinstance(data.get("content"), str):
            data = json.loads(data["content"])
        file = data.get("attachment")
        if not isinstance(file, dict) or not isinstance(file.get("name"), str) or not isinstance(file.get("mime"), str):
            return None
        path = store.owned_path(file.get("id"), scope, turn_id=turn_id)
        return {"attachment": {"id": path.name, "name": file["name"], "mime": file["mime"], "size": path.stat().st_size,
                               **({"original": True} if store.original(path) else {})}}
    except (ValueError, AttributeError, OSError, RpcError):
        return None


def delivered_payloads(content, store, *, scope=None, turn_id=None):
    if store is None:
        return
    try:
        data = json.loads(content) if isinstance(content, str) else content
        if isinstance(data, dict) and isinstance(data.get("content"), str):
            data = json.loads(data["content"])
        files = data.get("downloads")
    except (ValueError, AttributeError):
        return
    for file in files if isinstance(files, list) else ():
        if isinstance(file, dict) and (payload := artifact_payload({"attachment": file}, store, scope=scope, turn_id=turn_id)):
            yield payload


def deliveries(ref, ok, error, content, store, *, scope=None, turn_id=None):
    if ref.server == "media" and not ok:
        from ..failures import missing_for
        if missing := missing_for(error, ref.name):
            yield {"missing": missing.wire()}
    elif ok and (ref.server == "media" and ref.name == "text_to_speech"
                 or ref.server == "computer" and ref.name in ("attach_file", "dataset")):
        if payload := artifact_payload(content, store, scope=scope, turn_id=turn_id):
            yield payload
    elif ok and ref.server == "computer":
        yield from delivered_payloads(content, store, scope=scope, turn_id=turn_id)


def turn_files(history, turn_id, store):
    scope = turn_scope(history.get(turn_id)) if turn_id else None
    seen = set()
    for message in history.messages([turn_id]).get(turn_id, []):
        if message["kind"] != "media":
            continue
        payload = artifact_payload(message["text"], store, scope=scope, turn_id=turn_id)
        if payload:
            file = payload["attachment"]
            if file["id"] not in seen:
                seen.add(file["id"])
                try:
                    path = store.owned_path(file["id"], scope, turn_id=turn_id)
                    yield Attachment(file["name"], file["mime"], path.read_bytes(), file["id"])
                except (OSError, RpcError):
                    continue
