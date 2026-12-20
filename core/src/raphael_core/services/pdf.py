import asyncio
import io
import logging
from dataclasses import dataclass, field

from ..agent.ledger import Ledger
from .attachments import Attachment, AttachmentError, checked
from .common import HELPER_FAILURES, TEXT_BUDGET, ServiceError, fit
from .pdf_image import LOSSLESS, lossless_png
from .vision import Vision

logger = logging.getLogger(__name__)

MAX_SCANNED_PAGES = 8
MAX_PAGE_IMAGES = 3
MAX_SCAN_TRIES = 24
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
    scans: list[tuple[int, tuple[str, bytes]]] = field(default_factory=list)
    unread: list[int] = field(default_factory=list)


def _page_images(page: object) -> list:
    try:
        objects = (page["/Resources"].get("/XObject") or {}).get_object()  # type: ignore[index]
        images = [image for name in objects if (image := objects[name].get_object()).get("/Subtype") == "/Image"]
        images.sort(key=lambda image: int(image.get("/Width", 0)) * int(image.get("/Height", 0)), reverse=True)
    except Exception:
        return []
    return images[:MAX_PAGE_IMAGES]


def _scan(images: list, room: int) -> tuple[tuple[str, bytes] | None, int]:
    tries = 0
    for image in images:
        try:
            filters = image.get("/Filter")
            names = [str(name) for name in (filters if isinstance(filters, list) else [filters] if filters else [])]
            if names == ["/DCTDecode"]:
                return ("image/jpeg", image.get_data()), tries
            if set(names) <= LOSSLESS and tries < room:
                tries += 1
                if (png := lossless_png(image)) is not None:
                    return ("image/png", png), tries
        except Exception as exc:
            logger.info("A page image of a PDF could not be read: %s", type(exc).__name__)
    return None, tries


def _read(data: bytes) -> _Pages:
    from pypdf import PdfReader
    from pypdf.errors import PdfReadError

    try:
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted and not reader.decrypt(""):
            raise ServiceError("encrypted")
        pages = _Pages(count=len(reader.pages))
        total = tries = 0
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
            images = _page_images(page) if len(pages.scans) < MAX_SCANNED_PAGES else []
            image, tried = _scan(images, MAX_SCAN_TRIES - tries)
            tries += tried
            if image is not None:
                pages.scans.append((number, image))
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
    pictures: bool = False,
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
    found = await asyncio.to_thread(_read, document.data)
    parts = [(number, f"[Page {number}]\n{text}") for number, text in found.texts]
    scans = []
    if pictures or (vision is not None and ledger is not None and scan_images):
        for number, (mime, image) in found.scans:
            try:
                scans.append((number, checked(f"page-{number}.{'png' if mime == 'image/png' else 'jpg'}", mime, image)))
            except AttachmentError:
                found.unread.append(number)
    else:
        found.unread.extend(n for n, _ in found.scans)
    numbers = ", ".join(str(n) for n, _ in scans)
    if scans and pictures:
        parts.append((scans[0][0], f"[Pages {numbers}: their images are attached]"))
    elif scans:
        try:
            seen = await vision.look([image for _, image in scans], _SCAN_QUESTION, ledger, model=image_model)
            parts.append((scans[0][0], f"[Pages {numbers}, read from their images]\n{seen['text']}"))
        except ServiceError as error:
            logger.info("The scanned pages of a PDF were not read: %s", error.kind)
            found.unread.extend(n for n, _ in scans)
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
    shown = {"pictures": [(f"Page {number}", image) for number, image in scans]} if scans and pictures else {}
    return {"pages": found.count, "text": text, "truncated": cut, **shown}
