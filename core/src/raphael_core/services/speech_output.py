"""Synthesize speech and publish it through the stored attachment protocol."""

import asyncio
import hashlib
import io
import json
import logging
import time
import wave

import httpx

from ..bots.homes import atomic
from ..conversation_language import detect_language
from ..paths import local_storage_root
from ..protocol import RpcError
from ..ui_languages import normalize_language
from .attachments import Attachment, file_limit
from .backend_http import need_key
from .common import ServiceError
from .tts_providers import EDGE_VOICES, MP3, PROVIDERS, WAV, valid_model, valid_voice

VOICE_CACHE_SECONDS = 300
log = logging.getLogger(__name__)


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


def pcm_wav(pcm):
    target = io.BytesIO()
    with wave.open(target, "wb") as wav:
        wav.setparams((1, 2, 24000, 0, "NONE", "not compressed"))
        wav.writeframes(pcm)
    return target.getvalue()


def failure(error):
    if isinstance(error, ServiceError):
        return {"error": error.kind}
    if isinstance(error, (httpx.TransportError, TimeoutError)):
        return {"error": "network"}
    # Provider exception strings can contain request content or credentials.
    log.warning("Speech output failed: %s", type(error).__name__)
    return {"error": "provider_refused"}


class SpeechOutput:
    def __init__(self, attachments, settings, language, *, key, http, has_key=None, has_service_key=None, edge=None):
        self.attachments = attachments
        self.settings = settings
        self.language = language
        self.key = key
        self.has_key = has_key or (lambda provider: bool(key(provider)))
        self.has_service_key = has_service_key or self.has_key
        self.http = http
        self.backends = {name: provider.synthesize for name, provider in PROVIDERS.items()}
        if edge is not None:
            self.backends["edge"] = edge
        self.cache = attachments.root.parent / "speech-cache"
        self.locks = {}
        self.voice_cache_lock = asyncio.Lock()
        self.voice_cache = None
        self.model_cache = {}

    def enabled(self):
        return self.settings.get("speech_enabled") is not False

    def selected(self):
        provider = self.settings.get("speech_provider")
        return provider if provider in PROVIDERS else "edge"

    def default_voice(self, provider, language=None):
        if provider == "edge":
            return EDGE_VOICES[normalize_language(language or self.language())]
        return PROVIDERS[provider].default_voice

    def spoken_language(self, text, language=None):
        owner = normalize_language(language or self.language())
        written = detect_language(text, firm=True)
        return owner if written is None or written.split("-")[0] == owner.split("-")[0] else written

    def voice(self, provider, language=None):
        saved = self.settings.get(f"speech_{provider}_voice")
        return saved if saved and valid_voice(PROVIDERS[provider], saved) else self.default_voice(provider, language)

    def model(self, provider):
        option = PROVIDERS[provider]
        if len(option.models) == 1 and option.list_models is None:
            return option.models[0]
        saved = self.settings.get(f"speech_{provider}_model")
        return saved if saved and valid_model(option, saved) else option.models[0]

    def status(self):
        return {"enabled": self.enabled(), "service": self.selected(), "options": [
            {"id": name, "name": provider.label, "needs_key": provider.needs_key, "key_optional": False,
             "has_key": provider.needs_key and bool(self.has_key(name)),
             "has_service_key": provider.needs_key and bool(self.has_service_key(name)),
             "voices": [{"id": voice, "name": voice} for voice in provider.voices],
             "default_voice": self.default_voice(name), "models": provider.models,
             "lists_models": provider.list_models is not None}
            for name, provider in PROVIDERS.items()
        ]}

    def _key(self, provider):
        return need_key(provider, self.key(provider)) if PROVIDERS[provider].needs_key else None

    async def list_voices(self, params):
        provider = params.get("provider")
        if not isinstance(provider, str) or provider not in PROVIDERS or not PROVIDERS[provider].list_voices:
            return {"error": "not_configured"}
        try:
            key = self._key(provider)
            digest = hashlib.sha256(key.encode()).digest()
            async with self.voice_cache_lock:
                cached = self.voice_cache
                if cached and cached[0] == (provider, digest) and cached[1] > time.monotonic():
                    return {"voices": cached[2]}
                voices = await PROVIDERS[provider].list_voices(self.http, key)
                self.voice_cache = (provider, digest), time.monotonic() + VOICE_CACHE_SECONDS, voices
                return {"voices": voices}
        except Exception as error:
            return failure(error)

    async def list_models(self, params):
        """The provider's own list of speech models, the documented ones first; the documented list when it has none
        or cannot be reached, so the page always has models to offer."""
        provider = params.get("provider")
        if not isinstance(provider, str) or provider not in PROVIDERS:
            return {"error": "not_configured"}
        option = PROVIDERS[provider]
        documented = [{"id": model, "name": model} for model in option.models]
        if not option.list_models:
            return {"models": documented}
        try:
            key = self._key(provider)
            digest = hashlib.sha256(key.encode()).digest()
            cached = self.model_cache.get(provider)
            if cached and cached[0] == digest and cached[1] > time.monotonic():
                return {"models": cached[2]}
            listed = await option.list_models(self.http, key)
        except Exception:
            return {"models": documented}
        known = {row["id"] for row in listed}
        models = [row for row in documented if row["id"] in known]
        models += sorted((row for row in listed if row["id"] not in option.models), key=lambda row: row["id"])
        if not models:
            return {"models": documented}
        self.model_cache[provider] = digest, time.monotonic() + VOICE_CACHE_SECONDS, models
        return {"models": models}

    async def test_provider(self, params):
        provider = params.get("provider")
        if not isinstance(provider, str) or provider not in PROVIDERS:
            return {"error": "not_configured"}
        try:
            key = self._key(provider)
            model, voice = self.model(provider), self.voice(provider)
            data = await self.backends[provider](self.http, "Hello.", model, voice, key)
            return {"ok": True} if data else {"error": "bad_response"}
        except Exception as error:
            return failure(error)

    async def say(self, params):
        if not self.enabled():
            return {"error": "disabled"}
        text = params.get("text")
        if not isinstance(text, str) or not text.strip():
            return {"error": "empty"}
        provider = self.selected()
        voice = params.get("voice", self.voice(provider, self.spoken_language(text, params.get("language"))))
        if not valid_voice(PROVIDERS[provider], voice) or (not voice and provider != "fish_audio"):
            return {"error": "bad_voice"}
        try:
            return {"id": await self._audio(text, provider, self.model(provider), voice, self._key(provider))}
        except Exception as error:
            return failure(error)

    async def _audio(self, text, provider, model, voice, key):
        digest = hashlib.sha256(json.dumps([provider, model, voice, text]).encode()).hexdigest()
        lock, count = self.locks.get(digest, (asyncio.Lock(), 0))
        self.locks[digest] = lock, count + 1
        try:
            async with lock:
                return await self._cached_audio(digest, text, provider, model, voice, key)
        finally:
            _, count = self.locks[digest]
            if count == 1:
                del self.locks[digest]
            else:
                self.locks[digest] = lock, count - 1

    async def _cached_audio(self, digest, text, provider, model, voice, key):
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
        definition = PROVIDERS[provider]
        mime = definition.mime
        # Edge already chunks escaped UTF-8 for its WebSocket.
        chunks = [part for part in ((text,) if provider == "edge" else speech_chunks(text)) if part.strip()]
        for chunk in chunks:
            data = await self.backends[provider](self.http, chunk, model, voice, key)
            if mime == MP3 and len(chunks) > 1:
                data = mp3_stream_frames(data)
            if not data:
                raise ServiceError("provider_refused")
            audio.extend(data)
            if len(audio) > file_limit(mime) - (44 if mime == WAV else 0):
                raise ServiceError("too_large")
        name = "speech.wav" if mime == WAV else "speech.mp3"
        if mime == WAV:
            audio = pcm_wav(audio)
        try:
            stored = await asyncio.to_thread(self.attachments.save, Attachment(name, mime, bytes(audio)))
            await asyncio.to_thread(atomic, index, stored.stored_id.encode("ascii"))
            return stored.stored_id
        except (OSError, RpcError):
            raise ServiceError("storage") from None
