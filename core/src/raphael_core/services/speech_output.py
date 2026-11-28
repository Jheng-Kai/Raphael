"""Synthesize speech and publish it through the stored attachment protocol."""

import asyncio
import hashlib
import json

import httpx

from ..bots.homes import atomic
from ..paths import local_storage_root
from ..protocol import RpcError
from ..ui_languages import normalize_language
from .attachments import Attachment, file_limit
from .common import ServiceError

EDGE_VOICES = {
    "zh-TW": "zh-TW-HsiaoChenNeural", "en": "en-US-AriaNeural", "ja": "ja-JP-NanamiNeural",
    "zh-CN": "zh-CN-XiaoxiaoNeural", "ko": "ko-KR-SunHiNeural", "es": "es-ES-ElviraNeural",
    "fr": "fr-FR-DeniseNeural", "de": "de-DE-KatjaNeural", "pt-BR": "pt-BR-FranciscaNeural",
    "it": "it-IT-ElsaNeural", "ru": "ru-RU-SvetlanaNeural", "vi": "vi-VN-HoaiMyNeural",
    "th": "th-TH-PremwadeeNeural", "id": "id-ID-GadisNeural", "tr": "tr-TR-EmelNeural",
}
VOICES = {"edge": tuple(EDGE_VOICES.values()), "openai": ("alloy", "echo", "fable", "onyx", "nova", "shimmer")}
MIME = "audio/mpeg"


def speech_chunks(text, limit=2000):
    while len(text) > limit:
        window = text[:limit]
        end = max(window.rfind(mark) for mark in "\n.!?。！？ ") + 1
        end = end if end >= limit // 2 else limit
        yield text[:end]
        text = text[end:]
    if text:
        yield text


def mp3_stream_frames(audio):
    """Remove per-request metadata so a joined stream does not announce the first part's duration."""
    if audio.startswith(b"ID3") and len(audio) >= 10:
        size = 0
        for byte in audio[6:10]:
            size = (size << 7) | (byte & 127)
        end = 10 + size + (10 if audio[3] == 4 and audio[5] & 16 else 0)
        if end < len(audio):
            audio = audio[end:]
    if audio[-128:-125] == b"TAG":
        audio = audio[:-128]
    if len(audio) >= 40 and audio[0] == 255 and audio[1] & 230 == 226:
        mpeg1, mono = audio[1] & 24 == 24, audio[3] & 192 == 192
        offset = 4 + (0 if audio[1] & 1 else 2)
        offset += (17 if mono else 32) if mpeg1 else (9 if mono else 17)
        for start, markers in ((offset, (b"Xing", b"Info")), (36, (b"VBRI",))):
            if audio[start:start + 4] in markers:
                audio = audio[:start] + b"\x00" * 4 + audio[start + 4:]
    return audio


async def edge_speech(text, voice, _key):
    import aiohttp
    import edge_tts

    try:
        stream = edge_tts.Communicate(text, voice).stream()
        return b"".join([chunk["data"] async for chunk in stream if chunk["type"] == "audio"])
    except (aiohttp.ClientConnectionError, TimeoutError):
        raise ServiceError("network") from None


async def openai_speech(text, voice, key):
    async with httpx.AsyncClient(timeout=30) as client:
        response = await client.post(
            "https://api.openai.com/v1/audio/speech",
            headers={"Authorization": f"Bearer {key}"},
            json={"model": "tts-1", "input": text, "voice": voice, "response_format": "mp3"},
        )
        if not response.is_success or response.headers.get("content-type", "").split(";")[0] != MIME:
            raise ServiceError("provider_refused")
        return response.content


class SpeechOutput:
    def __init__(self, attachments, settings, language, openai_key, *, has_openai_key=None,
                 edge=edge_speech, openai=openai_speech):
        self.attachments = attachments
        self.settings = settings
        self.language = language
        self.openai_key = openai_key
        self.has_openai_key = has_openai_key or (lambda: bool(openai_key()))
        self.backends = {"edge": edge, "openai": openai}
        self.cache = attachments.root.parent / "speech-cache"
        self.locks = {}

    def default_voice(self, provider, language=None):
        return EDGE_VOICES[normalize_language(language or self.language())] if provider == "edge" else "alloy"

    def voice(self, provider, language=None):
        saved = self.settings.get(f"speech_{provider}_voice")
        return saved if saved in VOICES[provider] else self.default_voice(provider, language)

    def status(self):
        available = ("edge", "openai") if self.has_openai_key() else ("edge",)
        provider = self.settings.get("speech_provider")
        return {"provider": provider, "providers": {
            name: {"voices": VOICES[name], "default_voice": self.default_voice(name)}
            for name in available
        }}

    async def say(self, params):
        text = params.get("text")
        if not isinstance(text, str) or not text.strip():
            return {"error": "empty"}
        provider = self.settings.get("speech_provider")
        if provider not in VOICES:
            provider = "edge"
        voice = params.get("voice", self.voice(provider, params.get("language")))
        if voice not in VOICES[provider]:
            return {"error": "bad_voice"}
        try:
            key = self.openai_key() if provider == "openai" else None
            if provider == "openai" and not key:
                return {"error": "missing_secret"}
            return {"id": await self._audio(text, provider, voice, key)}
        except ServiceError as error:
            return {"error": error.kind}
        except (httpx.TransportError, TimeoutError):
            return {"error": "network"}
        except Exception:
            # Provider exception strings can contain request content or credentials.
            return {"error": "provider_refused"}

    async def _audio(self, text, provider, voice, key):
        digest = hashlib.sha256(json.dumps([text, provider, voice]).encode()).hexdigest()
        lock, count = self.locks.get(digest, (asyncio.Lock(), 0))
        self.locks[digest] = lock, count + 1
        try:
            async with lock:
                return await self._cached_audio(digest, text, provider, voice, key)
        finally:
            _, count = self.locks[digest]
            if count == 1:
                del self.locks[digest]
            else:
                self.locks[digest] = lock, count - 1

    async def _cached_audio(self, digest, text, provider, voice, key):
        try:
            index = local_storage_root(self.cache) / digest
            if index.is_symlink():
                raise ValueError
        except (OSError, ValueError):
            raise ServiceError("storage") from None
        try:
            stored_id = index.read_text(encoding="ascii")
            if self.attachments.path(stored_id).stat().st_size:
                return stored_id
        except (OSError, ValueError, RpcError):
            pass

        audio = bytearray()
        # Edge already chunks escaped UTF-8 for its WebSocket. OpenAI limits each input.
        chunks = [part for part in ((text,) if provider == "edge" else speech_chunks(text)) if part.strip()]
        for chunk in chunks:
            data = await self.backends[provider](chunk, voice, key)
            if len(chunks) > 1:
                data = mp3_stream_frames(data)
            if not data:
                raise ServiceError("provider_refused")
            audio.extend(data)
            if len(audio) > file_limit(MIME):
                raise ServiceError("too_large")
        try:
            stored = await asyncio.to_thread(self.attachments.save, Attachment("speech.mp3", MIME, bytes(audio)))
            await asyncio.to_thread(atomic, index, stored.stored_id.encode("ascii"))
            return stored.stored_id
        except (OSError, RpcError):
            raise ServiceError("storage") from None
