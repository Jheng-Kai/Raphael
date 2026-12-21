import base64
import binascii
import mimetypes
import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Any
from pathlib import Path

IMAGE_TYPES = ("image/png", "image/jpeg", "image/webp", "image/gif")
PDF_TYPE = "application/pdf"
ACCEPTED_TYPES = (*IMAGE_TYPES, PDF_TYPE)
MAX_ATTACHMENTS = 20
MAX_FILE_BYTES = 250 * 1024 * 1024
MAX_VIDEO_BYTES = 1024 * 1024 * 1024
MAX_TOTAL_BYTES = MAX_ATTACHMENTS * MAX_VIDEO_BYTES


def file_limit(mime: str) -> int:
    return MAX_VIDEO_BYTES if mime.startswith("video/") else MAX_FILE_BYTES
MAX_IMAGE_BYTES = 10 * 1024 * 1024
MAX_PDF_BYTES = 20 * 1024 * 1024
MAX_NAME_CHARS = 120

_MAGIC = {
    "image/png": (b"\x89PNG\r\n\x1a\n",),
    "image/jpeg": (b"\xff\xd8\xff",),
    "image/gif": (b"GIF87a", b"GIF89a"),
    PDF_TYPE: (b"%PDF-",),
}


class AttachmentError(ValueError):
    def __init__(self, kind: str) -> None:
        super().__init__(kind)
        self.kind = kind


@dataclass(frozen=True)
class Attachment:
    name: str
    mime: str
    data: bytes
    stored_id: str | None = None
    source_path: Path | None = None
    origin: dict | None = None
    withhold: Callable[[str], str] = field(default=str, repr=False, compare=False)

    def metadata(self) -> dict:
        result = {"name": self.name, "mime": self.mime}
        if self.stored_id:
            result.update(id=self.stored_id, size=len(self.data))
        return result

    @property
    def is_image(self) -> bool:
        return self.mime in IMAGE_TYPES

    @property
    def is_pdf(self) -> bool:
        return self.mime == PDF_TYPE

    def data_url(self) -> str:
        return f"data:{self.mime};base64,{base64.b64encode(self.data).decode('ascii')}"


def sniff_ok(mime: str, data: bytes) -> bool:
    if mime == "image/webp":
        return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    return any(data.startswith(magic) for magic in _MAGIC.get(mime, ()))


def checked(name: str, mime: str, data: bytes, *, max_bytes: int = MAX_FILE_BYTES) -> Attachment:
    mime = mime.strip().lower()
    if mime == "image/jpg":
        mime = "image/jpeg"
    if not re.fullmatch(r"[a-z0-9!#$&^_.+-]+/[a-z0-9!#$&^_.+-]+", mime):
        mime = "application/octet-stream"
    if mime == "application/octet-stream":
        mime = mimetypes.guess_type(name)[0] or mime
    if not data or len(data) > max_bytes:
        raise AttachmentError("size")
    if mime in ACCEPTED_TYPES and not sniff_ok(mime, data):
        raise AttachmentError("type")
    name = " ".join(name.split())[:MAX_NAME_CHARS]
    if not name:
        raise AttachmentError("name")
    return Attachment(name=name, mime=mime, data=data)


def from_wire(items: Any, resolve=None) -> list[Attachment]:
    if items is None:
        return []
    if not isinstance(items, Sequence) or isinstance(items, (str, bytes)):
        raise AttachmentError("data")
    if len(items) > MAX_ATTACHMENTS:
        raise AttachmentError("count")
    result = []
    for item in items:
        if not isinstance(item, dict):
            raise AttachmentError("data")
        if item.get("stored_id") is not None:
            if resolve is None:
                raise AttachmentError("data")
            result.append(resolve(item))
            if sum(len(a.data) for a in result) > MAX_TOTAL_BYTES:
                raise AttachmentError("size")
            continue
        name, mime, data = item.get("name"), item.get("mime"), item.get("data")
        if not isinstance(name, str) or not isinstance(mime, str) or not isinstance(data, str):
            raise AttachmentError("data")
        if len(data) > (50 * 1024 * 1024 * 4) // 3 + 8:
            raise AttachmentError("size")
        try:
            raw = base64.b64decode(data, validate=True)
        except (binascii.Error, ValueError):
            raise AttachmentError("data") from None
        result.append(checked(name, mime, raw, max_bytes=file_limit(mime)))
        if sum(len(a.data) for a in result) > MAX_TOTAL_BYTES:
            raise AttachmentError("size")
    return result
