import asyncio
import base64
import json
import mmap
import mimetypes
import re
import os
import shutil
import sqlite3
import time
import uuid
from contextlib import contextmanager, nullcontext
from contextvars import ContextVar
from dataclasses import replace
from pathlib import Path

from ..protocol import RpcError, invalid_params
from ..paths import local_storage_root
from ..worker.fit import clean_result
from ..worker.guards import neutralize
from ..worker.loop import keep_results_with
from .attachments import Attachment, AttachmentError, IMAGE_TYPES, MAX_NAME_CHARS, MAX_VIDEO_BYTES, checked, file_limit
from .file_reader import TEXT_EXTENSIONS, decoded

ID = re.compile(r"[a-f0-9]{32}\.[a-z0-9]{1,12}")
FILE_REFERENCE = {"anyOf": [{"type": "integer", "minimum": 1}, {"type": "string", "pattern": "^" + ID.pattern + "$"}]}
FILES_PROPERTY = {"type": "array", "maxItems": 20, "items": {"type": ["integer", "string"]},
                  "description": "File indexes or IDs."}
TRANSFER_NOTE = "Use attachment_to_computer with a file's index or ID to put a copy on your computer."
_ACCESS = ContextVar("attachment_access", default=(None, None, (), None))
_RESERVED_TRANSFER = re.compile(r"(?:con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])", re.I)


def room_scope(room_id, thread_id):
    return f"room:{room_id}:{thread_id or 0}"


def task_scope(task_id):
    return f"task:{task_id}"


def restore_turn_files(conn, turn, version):
    conn.execute(
        "UPDATE attachment_owners SET scope=?, source_turn=? WHERE scope LIKE 'version:%' AND id IN ("
        "SELECT value ->> '$.id' FROM json_each(?) WHERE type='object' UNION ALL "
        "SELECT json_extract(CASE WHEN json_valid(value ->> '$.text') THEN value ->> '$.text' END, '$.attachment.id') "
        "FROM json_each(?) WHERE type='object' AND value ->> '$.kind'='media')",
        (turn_scope(turn), turn.id, version["attachments"], version["messages"]),
    )


def grant_scopes(scope, turn_id):
    return scope, f"turn:{turn_id}" if turn_id else None, turn_id


GRANT_SCOPES = "SELECT ? UNION ALL SELECT ? UNION ALL SELECT 'task:' || id FROM worker_tasks WHERE turn_id=?"


def turn_scope(turn):
    if turn is None:
        return None
    if side := getattr(turn, "side", None):
        return side.scope
    if chat := getattr(turn, "chat_id", None):
        return f"side:{chat}"
    scope = getattr(turn, "scope", None)
    if scope == "room" and turn.room_id is not None:
        return room_scope(turn.room_id, turn.thread_id)
    if scope == "private" and turn.conversation_id is not None:
        return f"conversation:{turn.conversation_id}"
    turn_id = getattr(turn, "id", None) or getattr(turn, "turn_id", None)
    return f"turn:{turn_id}" if turn_id else None


@contextmanager
def attachment_access(scope, turn_id=None, indexes=(), *, store=None):
    token = _ACCESS.set((scope, turn_id, indexes, store))
    try:
        yield
    finally:
        _ACCESS.reset(token)


def active_turn():
    return _ACCESS.get()[1]


def active_scope():
    return _ACCESS.get()[0]


def result_store():
    scope, _, _, store = _ACCESS.get()
    return store if (scope and scope.startswith(("conversation:", "room:", "task:", "turn:", "side:"))
                     and store is not None and store.conn is not None) else None


def keep_tool_result(call_id, text):
    store = result_store()
    if store is None:
        return None
    from ..bots.homes import redact_secrets
    from ..failures import scrub
    from ..memory.tool_events import private_field
    text = neutralize(clean_result(text, private_field, lambda part: redact_secrets(scrub(part))))
    try:
        identifier = store.save_tool_result(call_id, text)
    except (OSError, RpcError, sqlite3.Error, UnicodeError):
        identifier = ""
    return identifier, text


keep_results_with(keep_tool_result)


def check_ownership(conn, key, scope=None, *, turn_id=None, owner_approved=False):
    if not isinstance(key, str) or not ID.fullmatch(key):
        raise invalid_params("invalid attachment ID")
    current, turn, _, _ = _ACCESS.get()
    scope, turn_id = (current, turn) if scope is None else (scope, turn_id)
    if conn is None:
        return
    if not (scope or owner_approved) or not conn.execute(
        "SELECT 1 FROM attachment_owners WHERE id=? AND scope<>'upload' "
        "AND ((scope=? AND scope NOT LIKE 'version:%') OR ?) "
        f"UNION ALL SELECT 1 FROM attachment_shares WHERE id=? AND scope IN ({GRANT_SCOPES})",
        (key, scope, owner_approved, key, *grant_scopes(scope, turn_id)),
    ).fetchone():
        raise invalid_params("attachment is unavailable")


def files_to_pass(store, arguments, source):
    if "files" not in arguments:
        return []
    if store is None or source is None:
        raise invalid_params("attachments are unavailable")
    return store.select(arguments["files"], source=source)


OPENABLE = frozenset("""
    txt md markdown csv tsv json jsonl xml yaml yml toml ini cfg conf log
    html htm pdf rtf doc docx xls xlsx ppt pptx odt ods odp
    png jpg jpeg gif webp avif bmp svg tif tiff ico
    mp3 wav m4a aac ogg oga opus flac wma
    mp4 webm mov m4v mkv avi wmv ogv
    zip 7z rar tar gz bz2 xz
""".split())


def openable(name):
    return Path(name).suffix.lstrip(".").lower() in OPENABLE


VIEW_BYTES = 2 * 1024 * 1024
VIEW_LINES = 20_000
SOURCE = TEXT_EXTENSIONS | frozenset("""
    .bash .zsh .fish .ksh .bat .cmd .psm1 .cjs .mjs .mts .cts .pyi .pyw .hh .cc .cxx .hxx .m .mm .kts
    .scala .clj .fs .fsx .vb .lua .jl .pl .pm .zig .asm .s .hs .ex .exs .erl .hrl .groovy .gradle
    .d .nim .sol .v .sv .sass .less .graphql .gql .proto .cmake .properties .env
""".split())


DOCUMENTS = {
    ".svg": "svg", ".docx": "docx", ".pptx": "pptx", ".xlsx": "xlsx",
    ".csv": "csv", ".tsv": "tsv", ".pdf": "pdf", ".html": "html", ".htm": "html", ".md": "markdown", ".markdown": "markdown",
}
BYTE_VIEWS = frozenset(DOCUMENTS.values()) | {"image"}


def picture_type(name):
    mime, encoding = mimetypes.guess_type(name)
    if not encoding and mime in (*IMAGE_TYPES, "image/avif", "image/bmp", "image/tiff", "image/vnd.microsoft.icon", "image/x-icon"):
        return mime
    return None


def view_kind(name, *, pictures=False):
    suffix = Path(name).suffix.lower()
    if suffix in DOCUMENTS:
        return DOCUMENTS[suffix]
    if pictures and picture_type(name):
        return "image"
    if suffix in (".diff", ".patch"):
        return "diff"
    if suffix in ("", ".txt", ".log"):
        return "text"
    return "code" if suffix in SOURCE else None


def view_text(data, size):
    found = decoded(data, partial=size > len(data))
    if not found or "\0" in found[0]:
        return None
    return found[0].replace("\r\n", "\n").replace("\r", "\n")


def readable(attachment):
    kind = view_kind(attachment.name)
    return bool(kind) and (kind in BYTE_VIEWS or view_text(attachment.data[:VIEW_BYTES], len(attachment.data)) is not None)


def document_kind(name):
    kind = view_kind(name, pictures=True)
    return kind if kind in BYTE_VIEWS else None


def read_view(path, name, *, pictures=False):
    kind = view_kind(name, pictures=pictures)
    if not kind:
        return {"kind": "external" if openable(path) else "unsupported"}
    info = path.lstat()
    size = info.st_size
    if kind in BYTE_VIEWS:
        result = {"kind": kind, "name": name, "size": size, "external": openable(path)}
        if kind == "image":
            result["mime"] = picture_type(name)
        return result
    with path.open("rb") as file:
        if not os.path.samestat(info, os.fstat(file.fileno())):
            raise OSError("file unavailable")
        text = view_text(file.read(VIEW_BYTES), size)
    if text is None:
        return {"kind": "binary"}
    encoded = text.encode("utf-8")
    truncated = max(size, len(encoded)) > VIEW_BYTES
    if len(encoded) > VIEW_BYTES:
        text = encoded[:VIEW_BYTES].decode("utf-8", errors="ignore")
    lines = text.split("\n", VIEW_LINES)
    if len(lines) > VIEW_LINES and lines[-1]:
        text = "\n".join(lines[:VIEW_LINES]) + "\n"
        truncated = True
    return {"kind": kind, "name": name, "language": Path(name).suffix[1:].lower(), "text": text,
            "size": size, "truncated": truncated, "external": openable(path)}


RESERVED = re.compile(r"(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?", re.IGNORECASE)


def clipboard_name(*names):
    for name in names:
        if not isinstance(name, str):
            continue
        clean = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name.replace("\\", "/").rsplit("/", 1)[-1]).strip(" .")
        if clean and not RESERVED.fullmatch(clean):
            return clean[:MAX_NAME_CHARS]
    return None


class AttachmentStore:
    def __init__(self, root: Path, conn=None):
        self.root = root.resolve() / "attachments"
        self.conn = conn
        self.uploads = {}

    def checked_root(self):
        try:
            return local_storage_root(self.root)
        except (OSError, ValueError):
            raise invalid_params("attachment is unavailable") from None

    def save(self, attachment: Attachment, *, ownership=None, result_call=None, draft=None) -> Attachment:
        scope = ownership or active_scope() or "owner"
        if attachment.stored_id:
            self._keep_reference(attachment, scope)
            return attachment
        saved = self._write(attachment)
        self._record_saved(saved, scope, result_call=result_call, draft=draft)
        return saved

    def save_tool_result(self, call_id, text):
        scope, turn_id, _, _ = _ACCESS.get()
        if self is not result_store():
            raise invalid_params("attachment is unavailable")
        row = self.conn.execute(
            "SELECT id FROM attachment_owners WHERE scope=? AND COALESCE(source_turn, 0)=? AND result_call=?",
            (scope, turn_id or 0, call_id),
        ).fetchone()
        if row is not None:
            self.owned_path(row[0])
            return row[0]
        return self.save(Attachment("Tool result.txt", "text/plain", text.encode("utf-8")), result_call=call_id).stored_id

    def read_tool_result(self, key, offset, limit):
        path = self.owned_path(key)
        if self.conn is None or not self.conn.execute(
            "SELECT 1 FROM attachment_owners WHERE id=? AND result_call IS NOT NULL", (key,),
        ).fetchone():
            raise invalid_params("attachment is unavailable")
        with path.open(encoding="utf-8", newline="") as source:
            left = offset - 1
            while left:
                skipped = source.read(min(left, 65536))
                if not skipped:
                    break
                left -= len(skipped)
            text = source.read(limit)
            more = bool(source.read(1))
        return {"id": key, "offset": offset, "text": text, "next_offset": offset + len(text) if more else None}

    def has_tool_results(self):
        return self.conn is not None and self.conn.execute(
            "SELECT 1 FROM attachment_owners WHERE scope=? AND result_call IS NOT NULL LIMIT 1", (active_scope(),),
        ).fetchone() is not None

    async def save_async(self, attachment: Attachment, *, ownership=None) -> Attachment:
        if self.conn is None:
            return await asyncio.to_thread(self.save, attachment)
        scope = ownership or active_scope() or "owner"
        if attachment.stored_id:
            self._keep_reference(attachment, scope)
            return attachment
        async def persist():
            saved = await asyncio.to_thread(self._write, attachment)
            self._record_saved(saved, scope)
            return saved

        pending = asyncio.create_task(persist())
        try:
            return await asyncio.shield(pending)
        except asyncio.CancelledError:
            pending.add_done_callback(self._consume_save)
            await asyncio.gather(asyncio.shield(pending), return_exceptions=True)
            raise

    @staticmethod
    def _consume_save(pending):
        if not pending.cancelled():
            pending.exception()

    def _keep_reference(self, attachment, scope):
        current, turn_id, _, _ = _ACCESS.get()
        self.owned_path(attachment.stored_id, scope, turn_id=turn_id if scope == current else None)

    async def stage_input(self, attachment, scope):
        key = attachment.stored_id
        if not key:
            return await self.save_async(attachment, ownership="upload")
        try:
            self.owned_path(key, scope)
        except RpcError:
            self.path(key)
            if not self.conn.execute("SELECT 1 FROM attachment_owners WHERE id=? AND scope='upload'", (key,)).fetchone():
                return await self.save_async(replace(attachment, stored_id=None), ownership="upload")
        return attachment

    def claim_inputs(self, attachments, scope, turn_id=None, *, replaced=None):
        if self.conn is None:
            return
        for attachment in attachments:
            key = attachment.stored_id
            self.conn.execute("UPDATE attachment_owners SET scope=?, source_turn=? WHERE id=? AND scope IN ('upload', ?)",
                              (scope, turn_id, key, f"version:{replaced}" if replaced else None))
            check_ownership(self.conn, key, scope, turn_id=turn_id)

    def _write(self, attachment):
        self.checked_root()
        if len(attachment.data) > file_limit(attachment.mime):
            raise invalid_params("attachment is unavailable")
        self.root.mkdir(parents=True, exist_ok=True)
        suffix = Path(attachment.name).suffix.lower().lstrip(".")
        suffix = suffix if re.fullmatch(r"[a-z0-9]{1,12}", suffix) else "bin"
        key = f"{uuid.uuid4().hex}.{suffix}"
        target = self.root / key
        sidecar = target.with_name(key + ".json")
        with target.open("xb") as destination:
            try:
                destination.write(attachment.data)
                with sidecar.open("x", encoding="utf-8") as metadata:
                    json.dump({"name": attachment.name, "mime": attachment.mime, "inline": True,
                               **({"origin": attachment.origin} if attachment.origin else {})}, metadata)
            except BaseException:
                destination.close()
                target.unlink(missing_ok=True)
                sidecar.unlink(missing_ok=True)
                raise
        return replace(attachment, stored_id=key, source_path=target)

    def _record_saved(self, attachment, scope, *, result_call=None, draft=None):
        try:
            with self.conn if self.conn is not None else nullcontext():
                self._register_owner(attachment.stored_id, scope, result_call=result_call)
                if draft and self.conn is not None:
                    draft.store(self.conn, attachment.metadata())
        except BaseException:
            path = attachment.source_path
            path.unlink(missing_ok=True)
            path.with_name(path.name + ".json").unlink(missing_ok=True)
            raise

    def _register_owner(self, key, scope, *, result_call=None):
        if self.conn is not None:
            current, turn_id, _, _ = _ACCESS.get()
            self.conn.execute("INSERT INTO attachment_owners(id, scope, source_turn, result_call) VALUES (?, ?, ?, ?)",
                              (key, scope, turn_id if current == scope else None, result_call))

    def _metadata(self, path):
        sidecar = path.with_name(path.name + ".json")
        if sidecar.is_symlink() or sidecar.is_junction():
            raise ValueError("attachment metadata is unavailable")
        metadata = json.loads(sidecar.read_text(encoding="utf-8"))
        if not isinstance(metadata, dict) or not isinstance(metadata.get("mime"), str):
            raise ValueError("attachment metadata is unavailable")
        return metadata

    def owned_path(self, key, scope=None, *, turn_id=None, owner_approved=False):
        check_ownership(self.conn, key, scope, turn_id=turn_id, owner_approved=owner_approved)
        path = self.path(key)
        try:
            if path.stat().st_size <= file_limit(self._metadata(path)["mime"]):
                return path
        except (ValueError, OSError):
            pass
        raise invalid_params("attachment is unavailable")

    def transfer_name(self, path):
        metadata = self._metadata(path)
        if "name" not in metadata and self.conn is not None:
            legacy = self.conn.execute("SELECT legacy_name FROM attachment_owners WHERE id=?", (path.name,)).fetchone()
            if legacy and isinstance(legacy[0], str):
                from ..bots.homes import atomic
                metadata["name"] = legacy[0]
                atomic(path.with_name(path.name + ".json"), json.dumps(metadata).encode("utf-8"))
        name = metadata.get("name")
        if not isinstance(name, str):
            raise ValueError("invalid attachment name")
        base = re.split(r"[/\\]", name)[-1].strip(" .")
        if not base or _RESERVED_TRANSFER.fullmatch(base.split(".", 1)[0].rstrip()):
            raise ValueError("invalid attachment name")
        safe = clipboard_name(base)
        if safe is None:
            raise ValueError("invalid attachment name")
        return safe

    def select(self, references, *, source=None):
        if not isinstance(references, list) or len(references) > 20:
            raise invalid_params("invalid attachment list")
        scope, turn_id, indexes, _ = _ACCESS.get()
        if source is not None and (scope != turn_scope(source) or turn_id != source.id):
            scope, turn_id = turn_scope(source), source.id
            indexes = [item.get("id") for item in source.attachments or ()]
            indexes.extend(item["id"] for item in self.shared_entries(scope, turn_id) if item["id"] not in indexes)
        found = {}
        for key in references:
            if type(key) is int and 1 <= key <= len(indexes):
                key = indexes[key - 1]
            path = self.owned_path(key, scope, turn_id=turn_id, owner_approved=type(key) is str)
            metadata = self._metadata(path)
            found[key] = {"id": key, "name": metadata.get("name") or path.name, "mime": metadata["mime"],
                          "size": path.stat().st_size}
        return list(found.values())

    def share(self, files, scope):
        if files:
            self.conn.executemany("INSERT OR IGNORE INTO attachment_shares(id, scope, metadata) VALUES (?, ?, ?)",
                                  [(file["id"], scope, json.dumps(file, ensure_ascii=False)) for file in files])

    def shared_entries(self, scope, turn_id=None):
        if self.conn is None:
            return []
        return [json.loads(row[0]) for row in self.conn.execute(
            f"SELECT metadata FROM attachment_shares WHERE scope IN ({GRANT_SCOPES}) ORDER BY rowid DESC LIMIT 20",
            grant_scopes(scope, turn_id))]

    def earlier_entries(self, scope, turn_id, exclude):
        if self.conn is None or not scope:
            return []
        shares = self.shared_entries(scope, turn_id)
        ids = [file["id"] for file in shares]
        ids.extend(row[0] for row in self.conn.execute(
            "SELECT a.id FROM attachment_owners a JOIN agent_turns t ON t.id=a.source_turn "
            "WHERE a.scope=? AND t.status<>'withdrawn' ORDER BY a.rowid DESC LIMIT ?", (scope, 8 + len(exclude))))
        if scope.startswith("room:"):
            _, room, thread = scope.split(":")
            ids.extend(row[0] for row in self.conn.execute(
                "SELECT a.value ->> '$.id' FROM room_messages m, "
                "json_each(CASE WHEN json_valid(m.attachments) THEN m.attachments END) a "
                "WHERE m.room_id=? AND m.thread_id=? AND a.type='object' ORDER BY m.id DESC, a.key LIMIT ?",
                (room, thread, 8 + len(exclude))))
        elif scope.startswith("task:"):
            ids.extend(row[0] for row in self.conn.execute(
                "SELECT id FROM attachment_owners WHERE scope=? AND source_turn IS NULL ORDER BY rowid DESC LIMIT ?",
                (scope, 8 + len(exclude))))
        files = []
        with attachment_access(scope, turn_id):
            for key in dict.fromkeys(ids):
                if key in exclude:
                    continue
                try:
                    files.extend(self.select([key]))
                except (RpcError, OSError, ValueError):
                    continue
        return files

    def path(self, key) -> Path:
        if not isinstance(key, str) or not ID.fullmatch(key):
            raise invalid_params("invalid attachment ID")
        root = self.checked_root()
        entry = root / key
        if entry.is_symlink() or entry.is_junction():
            raise invalid_params("attachment is unavailable")
        target = entry.resolve()
        if target.parent != root or not target.is_file() or target.stat().st_size > MAX_VIDEO_BYTES:
            raise invalid_params("attachment is unavailable")
        return target

    def register(self, router):
        router.register("attachments.get", self.get)
        router.register("attachments.path", self.open_path)
        router.register("attachments.read", self.read)
        router.register("attachments.copy", self.copy_path)
        router.register("attachments.original", self.original_place)
        router.register("attachments.upload", self.upload)
        router.register("attachments.info", self.info)

    def resolve(self, item):
        return self._resolve(self.path(item.get("stored_id")), item)

    def resolve_owned(self, item, scope=None, *, turn_id=None, owner_approved=False):
        return self._resolve(self.owned_path(item.get("stored_id"), scope, turn_id=turn_id, owner_approved=owner_approved), item)

    def _resolve(self, path, item):
        try:
            meta = self._metadata(path)
            if path.stat().st_size > file_limit(meta["mime"]):
                raise AttachmentError("size")
            asked = item.get("name")
            requested = (" ".join(asked.split())[:MAX_NAME_CHARS] if isinstance(asked, str) else "")
            name = (requested if meta.get("inline") else meta.get("name") or requested) or path.name
            with path.open("rb") as source:
                data = mmap.mmap(source.fileno(), 0, access=mmap.ACCESS_READ) if path.stat().st_size else b""
            return Attachment(name, meta["mime"], data, path.name, path)
        except (OSError, ValueError, KeyError):
            raise AttachmentError("data") from None

    async def info(self, params):
        path = self.owned_path(params.get("id"), owner_approved=True)
        meta = json.loads(path.with_name(path.name + ".json").read_text(encoding="utf-8"))
        return {**meta, "size": path.stat().st_size, "stored_id": path.name}

    async def upload(self, params):
        self.checked_root()
        action, token = params.get("action"), params.get("token")
        now = time.monotonic()
        for old, entry in list(self.uploads.items()):
            if now - entry["time"] > 3600:
                entry["path"].unlink(missing_ok=True)
                del self.uploads[old]
        if action == "begin":
            name, mime, size = params.get("name"), params.get("mime"), params.get("size")
            if not isinstance(name, str) or not isinstance(mime, str) or type(size) is not int:
                raise invalid_params("invalid upload metadata")
            mime = mime.strip().lower().split(";")[0]
            if mime == "image/jpg":
                mime = "image/jpeg"
            if not re.fullmatch(r"[a-z0-9!#$&^_.+-]+/[a-z0-9!#$&^_.+-]+", mime) or mime == "application/octet-stream":
                mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
            if not name.strip() or not 0 < size <= file_limit(mime) or len(self.uploads) >= 20:
                raise invalid_params("upload limit")
            self.root.mkdir(parents=True, exist_ok=True)
            token = uuid.uuid4().hex
            path = self.root / (token + ".part")
            path.touch(exist_ok=False)
            self.uploads[token] = {"name": name, "mime": mime, "size": size, "path": path, "time": now, "written": 0}
            return {"token": token}
        entry = self.uploads.get(token) if isinstance(token, str) else None
        if entry is None:
            raise invalid_params("unknown upload")
        if action == "abort":
            entry["path"].unlink(missing_ok=True)
            del self.uploads[token]
            return {}
        if action == "append":
            encoded = params.get("data")
            if not isinstance(encoded, str) or len(encoded) > 1_398_104 or type(params.get("offset")) is not int or params["offset"] != entry["written"]:
                raise invalid_params("invalid upload chunk")
            try:
                chunk = base64.b64decode(encoded, validate=True)
            except ValueError:
                raise invalid_params("invalid upload chunk") from None
            if not chunk or len(chunk) > 1024 * 1024 or entry["written"] + len(chunk) > entry["size"]:
                raise invalid_params("upload size mismatch")
            with entry["path"].open("ab") as target:
                target.write(chunk)
            entry["written"] += len(chunk)
            entry["time"] = now
            return {"offset": entry["written"]}
        if action != "finish" or entry["written"] != entry["size"]:
            raise invalid_params("incomplete upload")
        with entry["path"].open("rb") as source:
            prefix = source.read(512)
        validated = checked(entry["name"], entry["mime"], prefix, max_bytes=file_limit(entry["mime"]))
        suffix = Path(validated.name).suffix.lower().lstrip(".")
        key = f"{uuid.uuid4().hex}.{suffix if re.fullmatch(r'[a-z0-9]{1,12}', suffix) else 'bin'}"
        target = self.root / key
        sidecar = target.with_name(key + ".json")
        moved = False
        try:
            with self.conn if self.conn is not None else nullcontext():
                self._register_owner(key, "upload")
                sidecar.write_text(json.dumps({"name": validated.name, "mime": validated.mime}), encoding="utf-8")
                os.replace(entry["path"], target)
                moved = True
        except BaseException:
            if moved:
                os.replace(target, entry["path"])
            sidecar.unlink(missing_ok=True)
            raise
        del self.uploads[token]
        return {"stored_id": key, "size": entry["size"], "name": validated.name, "mime": validated.mime, "data": ""}

    async def get(self, params):
        path = self.owned_path(params.get("id"), owner_approved=True)
        if path.stat().st_size > 8 * 1024 * 1024:
            raise invalid_params("large attachments require streaming")
        def read():
            meta = json.loads(path.with_name(path.name + ".json").read_text(encoding="utf-8"))
            return {"mime": meta["mime"], "data": base64.b64encode(path.read_bytes()).decode("ascii")}
        return await asyncio.to_thread(read)

    async def copy_path(self, params):
        path = self.owned_path(params.get("id"), owner_approved=True)
        try:
            metadata = self._metadata(path)
            stored = None if metadata.get("inline") else metadata.get("name")
        except (OSError, ValueError, AttributeError):
            stored = None
        name = clipboard_name(stored, params.get("name")) or path.name

        def make():
            folder = self.checked_root() / "clipboard"
            folder.mkdir(exist_ok=True)
            while True:
                number = 1 + max((int(entry.name) for entry in folder.iterdir() if entry.name.isdecimal()), default=0)
                target = folder / str(number) / name
                try:
                    target.parent.mkdir()
                    break
                except FileExistsError:
                    continue
            try:
                shutil.copyfile(path, target)
            except OSError:
                shutil.rmtree(target.parent, ignore_errors=True)
                raise
            for entry in folder.iterdir():
                if not entry.name.isdecimal() or int(entry.name) < number - 1:
                    shutil.rmtree(entry, ignore_errors=True)
            return str(target)

        return {"path": await asyncio.to_thread(make)}

    def original(self, path):
        try:
            origin = self._metadata(path).get("origin")
        except (OSError, ValueError):
            return None
        if isinstance(origin, dict) and type(origin.get("member")) is int and isinstance(origin.get("path"), str):
            return {"member": origin["member"], "path": origin["path"]}
        return None

    async def original_place(self, params):
        origin = self.original(self.owned_path(params.get("id"), owner_approved=True))
        if origin is None:
            raise invalid_params("the original is unavailable")
        return origin

    async def read(self, params):
        path = self.owned_path(params.get("id"), owner_approved=True)
        try:
            name = self._metadata(path).get("name") or path.name
            return await asyncio.to_thread(read_view, path, name)
        except (OSError, TypeError, ValueError):
            raise invalid_params("attachment is unavailable") from None

    async def open_path(self, params):
        path = self.owned_path(params.get("id"), owner_approved=True)
        if not openable(path):
            raise invalid_params("unreviewed attachment types cannot be opened")
        try:
            mime = json.loads(path.with_name(path.name + ".json").read_text(encoding="utf-8")).get("mime")
        except (OSError, ValueError, AttributeError):
            mime = None
        return {"path": str(path), **({"mime": mime} if isinstance(mime, str) else {})}
