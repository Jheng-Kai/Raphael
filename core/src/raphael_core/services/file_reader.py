import asyncio
import io
import re
import shutil
import subprocess
import tempfile
import zipfile
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import replace
from pathlib import Path
from xml.etree import ElementTree as ET

from ..ui_languages import normalize_language
from ..ui_words import with_ui_words
from .attachments import Attachment
from .common import TEXT_BUDGET, fit

MAX_EXTRACT_BYTES = 8 * 1024 * 1024
MAX_MEDIA_SECONDS = 300
TRANSCRIPTION_UNAVAILABLE = with_ui_words({
    "en": "I couldn't transcribe this attachment.",
    "zh-TW": "我無法轉錄這個附件。",
    "ja": "この添付ファイルを書き起こせませんでした。",
})
Transcribe = Callable[[bytes, str], Awaitable[str]]
TEXT_EXTENSIONS = {
    ".txt", ".md", ".markdown", ".html", ".htm", ".csv", ".tsv", ".json", ".jsonl",
    ".xml", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf", ".log", ".sql",
    ".py", ".js", ".jsx", ".ts", ".tsx", ".rs", ".c", ".cpp", ".h", ".hpp",
    ".cs", ".java", ".kt", ".go", ".rb", ".php", ".sh", ".ps1", ".css", ".scss",
    ".vue", ".svelte", ".dart", ".swift", ".tex", ".r", ".ipynb", ".svg",
}


_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")


def decoded(data: bytes, *, partial: bool = False) -> tuple[str, str] | None:
    for encoding in ("utf-8-sig", "utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8", "big5", "cp1252"):
        try:
            try:
                text = data.decode(encoding)
            except UnicodeDecodeError as error:
                if not (partial and error.end >= len(data) and error.start >= len(data) - 4):
                    raise
                text = data[:error.start].decode(encoding)
        except UnicodeError:
            continue
        if not text or len(_CONTROL.findall(text)) / len(text) < 0.02:
            return text, encoding
    return None


def masked(attachment: Attachment, withhold: Callable[[str], str] | None) -> Attachment:
    if withhold is None or not is_text(attachment) or (found := decoded(attachment.data)) is None:
        return attachment
    text, encoding = found
    shown = withhold(text)
    return attachment if shown == text else replace(attachment, data=shown.encode(encoding, "replace"))


def decode(data: bytes) -> str | None:
    found = decoded(data)
    return found[0] if found else None


def width(text: str, encoding: str, data: bytes) -> int:
    if encoding == "utf-8-sig":
        return len(text.encode("utf-8")) + (3 if data.startswith(b"\xef\xbb\xbf") else 0)
    if encoding == "utf-16":
        return len(text.encode("utf-16-be" if data.startswith(b"\xfe\xff") else "utf-16-le")) + 2
    return len(text.encode(encoding))


def is_text(attachment: Attachment) -> bool:
    if attachment.is_image or attachment.is_pdf:
        return False
    return (Path(attachment.name).suffix.lower() in TEXT_EXTENSIONS or attachment.mime.startswith("text/")
            or attachment.mime in ("application/json", "application/xml", "application/xhtml+xml",
                                   "application/yaml", "application/javascript"))


def read_text(attachment: Attachment, *, budget: int = TEXT_BUDGET, where: str | None = None) -> dict | None:
    if not is_text(attachment):
        return None
    size = len(attachment.data)
    data = attachment.data[:min(size, MAX_EXTRACT_BYTES, budget * 4 + 4)]
    facts = {"name": attachment.name, "mime": attachment.mime, "size": size}
    found = decoded(data, partial=len(data) < size)
    if found is None:
        return {**facts, "limitation": "The text encoding could not be decoded."}
    text, encoding = found
    shown = text[:budget]
    cut = size - width(shown, encoding, data)
    result = {**facts, "encoding": "utf-8" if encoding == "utf-8-sig" else encoding, "text": shown, "truncated": cut > 0}
    if cut > 0:
        result.update(shown_bytes=size - cut, cut_bytes=cut)
        result["note"] = cut_note(result, where or (str(attachment.source_path) if attachment.source_path else None))
    return result


def cut_note(found: dict, where: str | None = None) -> str:
    place = (f"The complete original file is stored on this computer at {where}." if where
             else "The complete original file is kept on this computer as it was attached.")
    return (f"[Cut short: the file has {found['size']} bytes; the first {found['shown_bytes']} are shown above exactly as "
            f"written and the last {found['cut_bytes']} bytes were cut. {place} Read the rest from there with a file tool, "
            "or ask the owner.]")


LINE_LIMIT = 2000
LINE_CHARS = 2000
READ_CHARS = 60_000
_BASE64 = re.compile(r"(?<=;base64,)[A-Za-z0-9+/=_-]{1024,}|[A-Za-z0-9+/]{1024,}={0,2}")


def _shown(line: str) -> tuple[str, int, bool]:
    if len(line) <= LINE_CHARS:
        return line, 0, False
    left = 0

    def marker(match: re.Match) -> str:
        nonlocal left
        run = match.group(0)
        if len(set(run)) < 16 and line[max(match.start() - 8, 0):match.start()] != ";base64,":
            return run
        left += len(run)
        return f"[{len(run) / 1024:.1f} KB of base64 data elided]" if len(run) < 10240 else f"[{round(len(run) / 1024)} KB of base64 data elided]"

    short = _BASE64.sub(marker, line)
    if len(short) <= LINE_CHARS:
        return short, left, False
    return f"{short[:LINE_CHARS]}… [{len(short) - LINE_CHARS} more characters]", left, True


def _window(arguments: dict) -> tuple[dict | None, str]:
    window: dict = {}
    for key in ("offset", "limit"):
        if arguments.get(key) is not None:
            if type(arguments[key]) is not int or arguments[key] < 1:
                return None, f"{key} must be a whole number of 1 or more (a line of a text file); leave it out to read from the start."
            window[key] = arguments[key]
    for key in ("start", "end"):
        if arguments.get(key) is not None:
            value = arguments[key]
            if type(value) not in (int, float) or value != value or value < 0 or value > 24 * 3600:
                return None, f"{key} must be a number of seconds from 0 to 86400 (a place in a video); leave it out to read it whole."
            window[key] = float(value)
    if "start" in window and "end" in window and window["end"] <= window["start"]:
        return None, "end must be after start (both in seconds of the video)."
    return window, ""


def read_window(arguments: dict) -> dict | None:
    return _window(arguments)[0]


def window_refusal(arguments: dict) -> str:
    return _window(arguments)[1]


def index_refusal(index: object, names: Sequence[str], *, handed_on: bool = False) -> str:
    count = len(names)
    if not count:
        return ("This turn has no attachments, so there is nothing for read_attachment to read. Do not call it again; "
                "say that no file reached you, or ask the owner to attach it again."
                + (" Files from the handing member's message reach you only when that member passes them with the hand-off's files."
                   " If a file is missing, ask that member to pass the file or put what you need into the request." if handed_on else ""))
    listing = "; ".join(f"{number}. {name}" for number, name in enumerate(names, 1))
    available = f"There {'is 1 attachment' if count == 1 else f'are {count} attachments'}, numbered 1 to {count}: {listing}."
    if type(index) is not int:
        return f"index must be a whole number, the file's number. {available} Call read_attachment again with one of these numbers."
    return f"No attachment has the number {index}. {available} Call read_attachment again with one of these numbers."


def read_lines(attachment: Attachment, *, number: int | None = None, offset: int | None = None,
               limit: int | None = None) -> dict | None:
    if not is_text(attachment):
        return None
    size = len(attachment.data)
    data = attachment.data[:min(size, MAX_EXTRACT_BYTES)]
    partial = len(data) < size
    facts = {"name": attachment.name, "mime": attachment.mime, "size": size}
    found = decoded(data, partial=partial)
    if found is None:
        return {**facts, "limitation": "The text encoding could not be decoded."}
    text, encoding = found
    lines = text.split("\n")
    if len(lines) > 1 and lines[-1] == "":
        lines.pop()
    total = 0 if not text else len(lines)
    first = offset or 1
    count, used, cut, elided = 0, 0, 0, 0
    rows = []
    for index in range(first - 1, min(total, first - 1 + (limit or LINE_LIMIT))):
        shown, left, was_cut = _shown(lines[index].removesuffix("\r"))
        row = f"{index + 1:>6}\t{shown}"
        if rows and used + len(row) + 1 > READ_CHARS:
            break
        rows.append(row)
        used += len(row) + 1
        count += 1
        cut += was_cut
        elided += left
    last = first - 1 + count
    reached = last >= total and not partial
    result = {**facts, "encoding": "utf-8" if encoding == "utf-8-sig" else encoding, "text": "\n".join(rows),
              "offset": first, "lines": count, "total_lines": total, "end_reached": reached, "truncated": not reached}
    notes = []
    if first > total and total:
        notes.append(f"The file has {total} lines; offset {first} is past its end.")
    elif not text:
        notes.append("The file is empty.")
    if cut:
        result["long_lines_cut"] = cut
        notes.append(f"{cut} line{'s' if cut > 1 else ''} longer than {LINE_CHARS} characters {'were' if cut > 1 else 'was'} "
                     "cut where it says so; the stored file has the rest.")
    if elided:
        result["elided_characters"] = elided
        notes.append("Base64 data inside a long line is shown as a marker; the stored file is unchanged.")
    if partial and last >= total:
        result["limitation"] = f"Only the first {MAX_EXTRACT_BYTES} bytes of a text file can be read."
    elif not reached:
        result["next_offset"] = last + 1
        notes.append(f"Lines {first}-{last} of {total} are shown. Read on with read_attachment "
                     f"({f'index {number}, ' if number else ''}offset {last + 1}).")
    if notes:
        result["note"] = "[" + " ".join(notes) + "]"
    return result


def reference_note(found: dict, where: str | None, number: int | None, lines: int) -> str:
    place = (f"It is stored on this computer at {where}; a file tool opens it too." if where
             else "The complete original file is kept on this computer as it was attached.")
    return (f"[Not pasted: the file has {lines} lines ({found['size']} bytes), more than a message carries. Read it with "
            f"read_attachment ({f'index {number}, ' if number else ''}offset 1): numbered lines, {LINE_LIMIT} a call, "
            f"and each result says the offset to go on from. {place}]")


def line_count(attachment: Attachment) -> int:
    found = read_lines(attachment, limit=1)
    return found.get("total_lines", 0) if found else 0


def office_text(data: bytes | Path, extension: str) -> str:
    parts = []
    used = 0
    emitted = 0
    def append(parts, value):
        nonlocal emitted
        emitted += len(value) + 1
        if emitted > MAX_EXTRACT_BYTES:
            raise ValueError("extraction_limit")
        parts.append(value)
    with zipfile.ZipFile(data if isinstance(data, Path) else io.BytesIO(data)) as archive:
        infos = sorted(archive.infolist(), key=lambda i: i.filename)
        strings: list[str] = []
        for info in infos:
            name = info.filename
            wanted = (
                extension == ".docx" and name == "word/document.xml"
                or extension == ".pptx" and name.startswith("ppt/slides/slide") and name.endswith(".xml")
                or extension == ".xlsx" and (name == "xl/sharedStrings.xml" or name.startswith("xl/worksheets/sheet") and name.endswith(".xml"))
            )
            if not wanted:
                continue
            used += info.file_size
            if used > MAX_EXTRACT_BYTES:
                parts.append("[Remaining document parts exceed the extraction limit.]")
                break
            raw = archive.read(info)
            declarations = raw.replace(b"\x00", b"").upper()
            if b"<!DOCTYPE" in declarations or b"<!ENTITY" in declarations:
                raise ValueError("xml_entities")
            root = ET.fromstring(raw)
            if name == "xl/sharedStrings.xml":
                strings = ["".join(n.itertext()) for n in root]
                continue
            if extension == ".xlsx":
                for row in root.iter():
                    if row.tag.rsplit("}", 1)[-1] != "row":
                        continue
                    cells = []
                    for cell in row:
                        value = "".join(n.text or "" for n in cell.iter() if n.tag.rsplit("}", 1)[-1] in ("v", "t"))
                        if cell.get("t") == "s" and value.isdigit():
                            value = strings[int(value)] if int(value) < len(strings) else ""
                        append(cells, value)
                    parts.append("\t".join(cells))
            else:
                for node in root.iter():
                    local = node.tag.rsplit("}", 1)[-1]
                    if local == "t" and node.text:
                        append(parts, node.text)
                    elif local in ("p", "br", "tab"):
                        append(parts, "\n")
    return "\n".join(parts)


def convert_media(attachment: Attachment, start: float | None = None, end: float | None = None) -> tuple[bytes, float | None, bool]:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise FileNotFoundError
    extension = Path(attachment.name).suffix.lower()
    if not extension or len(extension) > 10 or not extension[1:].isalnum():
        extension = ".bin"
    with tempfile.TemporaryDirectory(prefix="raphael-media-") as directory:
        source = attachment.source_path or Path(directory) / ("input" + extension)
        target = Path(directory) / "audio.wav"
        if attachment.source_path is None:
            source.write_bytes(attachment.data)
        flags = subprocess.CREATE_NO_WINDOW if hasattr(subprocess, "CREATE_NO_WINDOW") else 0
        span = MAX_MEDIA_SECONDS if end is None else min(max(end - (start or 0.0), 0.1), MAX_MEDIA_SECONDS)
        subprocess.run(
            [ffmpeg, "-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe", "-format_whitelist", "mov,matroska,webm,mp3,wav,ogg,flac,aac,avi,mpeg,mpegts",
             *(["-ss", f"{start:.3f}"] if start else []), "-i", str(source),
             "-t", f"{span:g}", "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(target)],
            check=True, timeout=60, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=flags,
        )
        import wave
        with wave.open(str(target), "rb") as wav:
            duration = wav.getnframes() / wav.getframerate()
        return target.read_bytes(), duration, duration >= span - 0.1 and (end is None or span >= MAX_MEDIA_SECONDS)


async def read_file(attachment: Attachment, transcribe: Transcribe | None = None, *,
                    start: float | None = None, end: float | None = None, language: str = "en") -> tuple[str, dict]:
    if (text := read_text(attachment)) is not None:
        return "text", text
    extension = Path(attachment.name).suffix.lower()
    facts = {"name": attachment.name, "mime": attachment.mime, "size": len(attachment.data)}
    from .video import is_video
    video = is_video(attachment)
    audio = attachment.mime.startswith("audio/") or extension in (".mp3", ".wav", ".m4a", ".ogg", ".flac", ".webm")
    if video or audio:
        kind = "video" if video else "audio"
        limitation = TRANSCRIPTION_UNAVAILABLE[normalize_language(language)]
        if transcribe is None:
            return kind, {**facts, "limitation_kind": "audio_transcriber", "limitation": limitation}
        try:
            direct = not video and len(attachment.data) <= MAX_EXTRACT_BYTES and extension in (".wav", ".mp3", ".ogg", ".flac")
            if direct:
                import soundfile
                with soundfile.SoundFile(io.BytesIO(attachment.data)) as clip:
                    duration = len(clip) / clip.samplerate
                if duration > MAX_MEDIA_SECONDS:
                    direct = False
            if direct:
                data, truncated = attachment.data, False
            else:
                data, duration, truncated = await asyncio.to_thread(convert_media, attachment, start, end)
            text = await transcribe(data, "auto")
            if not text.strip():
                return kind, {**facts, "limitation_kind": "audio_decode", "limitation": limitation}
            text, cut = fit(text)
            return kind, {**facts, "text": text, "duration": duration, "truncated": cut or truncated}
        except FileNotFoundError:
            return kind, {**facts, "limitation_kind": "audio_ffmpeg", "limitation": limitation}
        except asyncio.CancelledError:
            raise
        except Exception:
            return kind, {**facts, "limitation_kind": "audio_decode", "limitation": limitation}
    if extension in (".docx", ".xlsx", ".pptx"):
        try:
            text = await asyncio.to_thread(office_text, attachment.source_path or attachment.data, extension)
        except (ValueError, OSError, zipfile.BadZipFile, ET.ParseError, RuntimeError):
            return "document", {**facts, "limitation": "The Office document could not be read."}
        text, cut = fit(text)
        return "document", {**facts, "text": text, "truncated": cut}
    data = attachment.data[:512]
    text = decode(data)
    if text is not None:
        return "file", {**facts, "sniff": text, "truncated": len(data) < len(attachment.data), "limitation": "Unknown format; only a short text sample was read."}
    return "file", {**facts, "limitation": "Binary format: only file metadata is available."}
