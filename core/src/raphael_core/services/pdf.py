import asyncio
import io
import logging
from dataclasses import dataclass, field

from ..agent.ledger import Ledger
from .attachments import Attachment, AttachmentError, checked
from .common import HELPER_FAILURES, TEXT_BUDGET, ServiceError, fit
from .vision import Vision

logger = logging.getLogger(__name__)

MAX_SCANNED_PAGES = 8
_SCAN_CHARS = 8
_MAX_PAGES_READ = 300
_STOP_CHARS = TEXT_BUDGET * 4
_SCAN_QUESTION = (
    "These are scanned pages of a document. Give their text, page by page, word for word."
)


@dataclass
class _Pages:
    count: int = 0
    texts: list[tuple[int, str]] = field(default_factory=list)
    scans: list[tuple[int, bytes]] = field(default_factory=list)
    unread: list[int] = field(default_factory=list)


def _page_jpeg(page: object) -> bytes | None:
    found: bytes | None = None
    try:
        resources = page["/Resources"]  # type: ignore[index]
        objects = resources.get("/XObject") or {}
        objects = objects.get_object()
        for name in objects:
            image = objects[name].get_object()
            if image.get("/Subtype") != "/Image":
                continue
            filters = image.get("/Filter")
            names = filters if isinstance(filters, list) else [filters]
            if [str(n) for n in names] != ["/DCTDecode"]:
                continue
            data = image.get_data()
            if isinstance(data, bytes) and (found is None or len(data) > len(found)):
                found = data
    except Exception:
        return None
    return found


def _read(data: bytes) -> _Pages:
    from pypdf import PdfReader
    from pypdf.errors import PdfReadError

    try:
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted and not reader.decrypt(""):
            raise ServiceError("encrypted")
        pages = _Pages(count=len(reader.pages))
        total = 0
        for number, page in enumerate(reader.pages, start=1):
            if number > _MAX_PAGES_READ or total > _STOP_CHARS:
                break
            try:
                text = page.extract_text() or ""
            except Exception:
                text = ""
            text = "\n".join(line.rstrip() for line in text.splitlines() if line.strip())
            if len(text.strip()) >= _SCAN_CHARS:
                pages.texts.append((number, text))
                total += len(text)
                continue
            jpeg = _page_jpeg(page) if len(pages.scans) < MAX_SCANNED_PAGES else None
            if jpeg is not None:
                pages.scans.append((number, jpeg))
            else:
                pages.unread.append(number)
        return pages
    except ServiceError:
        raise
    except (PdfReadError, ValueError, KeyError, TypeError, AttributeError, IndexError, OSError):
        raise ServiceError("bad_pdf") from None
    except Exception as exc:
        logger.warning("pypdf could not read a PDF: %s", type(exc).__name__)
        raise ServiceError("bad_pdf") from None


def page_texts(data: bytes) -> tuple[int, list[tuple[int, str]], list[int]]:
    found = _read(data)
    return found.count, found.texts, sorted({*found.unread, *(number for number, _ in found.scans)})


def page_count(data: bytes) -> int:
    try:
        from pypdf import PdfReader

        return len(PdfReader(io.BytesIO(data)).pages)
    except Exception:
        return 0


async def read_pdf(
    document: Attachment,
    *,
    service: str = "builtin",
    vision: Vision | None = None,
    question: str = "",
    ledger: Ledger | None = None,
    file_model: str = "",
    image_model: str = "",
    scan_images: bool = True,
) -> dict:
    if isinstance(vision, Vision):
        vision = vision.for_purpose("pdf")

    async def read_document(model: str = "") -> dict:
        if vision is None or ledger is None:
            raise ServiceError("not_configured")
        read = await vision.read_file(document, question, ledger, **({"model": model} if model else {}))
        pages = await asyncio.to_thread(page_count, document.data)
        text, cut = fit(read["text"])
        return {"pages": pages, "text": text, "truncated": cut}

    scan_model = ""
    if service == "openrouter":
        try:
            return await read_document()
        except ServiceError as error:
            if error.kind not in HELPER_FAILURES:
                raise
            if file_model:
                return await read_document(file_model)
            if not image_model:
                raise
            scan_model = image_model
    found = await asyncio.to_thread(_read, document.data)
    parts = [(number, f"[Page {number}]\n{text}") for number, text in found.texts]
    if found.scans and vision is not None and ledger is not None and scan_images:
        images = []
        for number, jpeg in found.scans:
            try:
                images.append(checked(f"page-{number}.jpg", "image/jpeg", jpeg))
            except AttachmentError:
                found.unread.append(number)
        if images:
            try:
                if scan_model:
                    seen = await vision.look(images, _SCAN_QUESTION, ledger, model=scan_model)
                else:
                    try:
                        seen = await vision.look(images, _SCAN_QUESTION, ledger)
                    except ServiceError as error:
                        if error.kind not in HELPER_FAILURES or not image_model or file_model:
                            raise
                        seen = await vision.look(images, _SCAN_QUESTION, ledger, model=image_model)
                numbers = ", ".join(str(n) for n, _ in found.scans)
                heading = f"[Pages {numbers}, read from their images]"
                parts.append((found.scans[0][0], f"{heading}\n{seen['text']}"))
            except ServiceError as error:
                logger.info("The scanned pages of a PDF were not read: %s", error.kind)
                found.unread.extend(n for n, _ in found.scans)
    else:
        found.unread.extend(n for n, _ in found.scans)
    if found.unread and file_model:
        try:
            return await read_document(file_model)
        except ServiceError as error:
            if not parts:
                raise
            logger.info("The member model could not read the rest of a PDF: %s", error.kind)
    parts.sort(key=lambda part: part[0])
    text = "\n\n".join(body for _, body in parts)
    if found.unread:
        unread = ", ".join(str(n) for n in sorted(set(found.unread)))
        text = f"{text}\n\n[Pages with no text that could be read: {unread}]".strip()
    if not parts:
        raise ServiceError("no_text")
    text, cut = fit(text)
    return {"pages": found.count, "text": text, "truncated": cut}
