"""Provider definitions and credential-safe synthesis requests."""

import base64
import binascii
import json
import re
from dataclasses import dataclass
from collections.abc import Awaitable, Callable

from .backend_http import bearer, json_request, request
from .common import ServiceError

EDGE_VOICES = {
    "zh-TW": "zh-TW-HsiaoChenNeural", "en": "en-US-AriaNeural", "ja": "ja-JP-NanamiNeural",
    "zh-CN": "zh-CN-XiaoxiaoNeural", "ko": "ko-KR-SunHiNeural", "es": "es-ES-ElviraNeural",
    "fr": "fr-FR-DeniseNeural", "de": "de-DE-KatjaNeural", "pt-BR": "pt-BR-FranciscaNeural",
    "it": "it-IT-ElsaNeural", "ru": "ru-RU-SvetlanaNeural", "vi": "vi-VN-HoaiMyNeural",
    "th": "th-TH-PremwadeeNeural", "id": "id-ID-GadisNeural", "tr": "tr-TR-EmelNeural",
}

MP3 = "audio/mpeg"
WAV = "audio/wav"
ELEVENLABS_URL = "https://api.elevenlabs.io/v1"
VOICE_ID = re.compile(r"[A-Za-z0-9_-]{1,128}")
MODEL_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}")


async def edge_speech(_http, text, _model, voice, _key):
    import aiohttp
    import edge_tts

    try:
        stream = edge_tts.Communicate(text, voice).stream()
        return b"".join([chunk["data"] async for chunk in stream if chunk["type"] == "audio"])
    except (aiohttp.ClientConnectionError, TimeoutError):
        raise ServiceError("network") from None


async def mp3(http, service, url, **kwargs):
    data, mime = await request(http(), service, "POST", url, **kwargs)
    if mime.split(";")[0].strip() != MP3 or not data:
        raise ServiceError("bad_response", service=service)
    return data


async def openai_speech(http, text, model, voice, key):
    return await mp3(http, "openai", "https://api.openai.com/v1/audio/speech",
                     headers=bearer("openai", key),
                     json={"model": model, "input": text, "voice": voice, "response_format": "mp3"})


async def elevenlabs_speech(http, text, model, voice, key):
    return await mp3(http, "elevenlabs", f"{ELEVENLABS_URL}/text-to-speech/{voice}",
                     headers={"xi-api-key": key}, params={"output_format": "mp3_44100_128"},
                     json={"text": text, "model_id": model})


async def elevenlabs_voices(http, key):
    result = await json_request(http(), "elevenlabs", "GET", f"{ELEVENLABS_URL}/voices",
                                headers={"xi-api-key": key}, limit=2 * 1024 * 1024)
    rows = result.get("voices")
    if not isinstance(rows, list):
        raise ServiceError("bad_response", service="elevenlabs")
    voices = {}
    for row in rows:
        if isinstance(row, dict) and isinstance(row.get("voice_id"), str) and VOICE_ID.fullmatch(row["voice_id"]):
            name = row.get("name")
            voices[row["voice_id"]] = name[:120] if isinstance(name, str) and name.strip() else row["voice_id"]
    return [{"id": value, "name": name} for value, name in voices.items()]


def model_rows(ids):
    """The model ids a provider listed, each once and well formed, as rows the settings page shows."""
    seen = []
    for value in ids:
        if isinstance(value, str) and MODEL_ID.fullmatch(value) and value not in seen:
            seen.append(value)
    return [{"id": value, "name": value} for value in seen]


async def openai_models(http, key):
    result = await json_request(http(), "openai", "GET", "https://api.openai.com/v1/models",
                                headers=bearer("openai", key), limit=2 * 1024 * 1024)
    rows = result.get("data")
    if not isinstance(rows, list):
        raise ServiceError("bad_response", service="openai")
    return model_rows(row.get("id") for row in rows if isinstance(row, dict) and "tts" in str(row.get("id", "")))


async def elevenlabs_models(http, key):
    # The one listing answered with a bare JSON array, which json_request refuses.
    raw, _ = await request(http(), "elevenlabs", "GET", f"{ELEVENLABS_URL}/models",
                           headers={"xi-api-key": key}, limit=2 * 1024 * 1024)
    try:
        rows = json.loads(raw)
    except (ValueError, UnicodeError):
        rows = None
    if not isinstance(rows, list):
        raise ServiceError("bad_response", service="elevenlabs")
    return model_rows(row.get("model_id") for row in rows if isinstance(row, dict) and row.get("can_do_text_to_speech") is True)


async def gemini_models(http, key):
    result = await json_request(http(), "gemini", "GET", "https://generativelanguage.googleapis.com/v1beta/models",
                                headers={"x-goog-api-key": key}, params={"pageSize": 1000}, limit=4 * 1024 * 1024)
    rows = result.get("models")
    if not isinstance(rows, list):
        raise ServiceError("bad_response", service="gemini")
    return model_rows(
        str(row.get("name", "")).removeprefix("models/") for row in rows
        if isinstance(row, dict) and "tts" in str(row.get("name", ""))
        and "generateContent" in (row.get("supportedGenerationMethods") or [])
    )


async def fish_speech(http, text, model, voice, key):
    payload = {"text": text, "format": "mp3"}
    if voice:
        payload["reference_id"] = voice
    return await mp3(http, "fish_audio", "https://api.fish.audio/v1/tts",
                     headers={**bearer("fish_audio", key), "model": model}, json=payload)


async def gemini_speech(http, text, model, voice, key):
    result = await json_request(
        http(), "gemini", "POST",
        f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
        headers={"x-goog-api-key": key},
        json={"contents": [{"parts": [{"text": text}]}], "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice}}},
        }},
    )
    try:
        parts = result["candidates"][0]["content"]["parts"]
        audio = bytearray()
        for part in parts:
            inline = part.get("inlineData") or part.get("inline_data")
            if inline:
                mime = inline.get("mimeType") or inline["mime_type"]
                parameters = [parameter.strip() for parameter in mime.lower().split(";")]
                if parameters[0] != "audio/l16" or "rate=24000" not in parameters:
                    raise ValueError
                pcm = base64.b64decode(inline["data"], validate=True)
                if len(pcm) % 2:
                    raise ValueError
                audio.extend(pcm)
        if audio:
            return bytes(audio)
    except (AttributeError, IndexError, KeyError, TypeError, ValueError, binascii.Error):
        pass
    raise ServiceError("bad_response", service="gemini")


@dataclass(frozen=True)
class SpeechProvider:
    label: str
    needs_key: bool
    models: tuple[str, ...]
    voices: tuple[str, ...]
    default_voice: str
    synthesize: Callable[..., Awaitable[bytes]]
    mime: str = MP3
    accepts_voice_id: bool = False
    list_voices: Callable[..., Awaitable[list[dict[str, str]]]] | None = None
    # The provider's own list of its speech models; `models` is the documented list it starts from and falls back to.
    list_models: Callable[..., Awaitable[list[dict[str, str]]]] | None = None


PROVIDERS = {
    "edge": SpeechProvider("Edge TTS", False, ("edge-tts",), tuple(EDGE_VOICES.values()), "", edge_speech),
    "openai": SpeechProvider(
        "OpenAI", True, ("gpt-4o-mini-tts", "tts-1", "tts-1-hd"),
        ("alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer", "verse", "marin", "cedar"),
        "alloy", openai_speech, list_models=openai_models,
    ),
    "elevenlabs": SpeechProvider(
        "ElevenLabs", True, ("eleven_flash_v2_5", "eleven_v4", "eleven_v4_turbo", "eleven_v3", "eleven_v3_conversational", "eleven_multilingual_v2"), (), "21m00Tcm4TlvDq8ikWAM", elevenlabs_speech,
        accepts_voice_id=True, list_voices=elevenlabs_voices, list_models=elevenlabs_models,
    ),
    "fish_audio": SpeechProvider("Fish Audio", True, ("s2.1-pro-free", "s2.1-pro", "s2-pro", "drama-3"), (), "", fish_speech, accepts_voice_id=True),
    "gemini": SpeechProvider(
        "Google Gemini", True, ("gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts", "gemini-3.1-flash-tts-preview", "gemini-2.5-pro-preview-tts"),
        ("Achernar", "Achird", "Algenib", "Algieba", "Alnilam", "Aoede", "Autonoe", "Callirrhoe",
         "Charon", "Despina", "Enceladus", "Erinome", "Fenrir", "Gacrux", "Iapetus", "Kore", "Laomedeia",
         "Leda", "Orus", "Puck", "Pulcherrima", "Rasalgethi", "Sadachbia", "Sadaltager", "Schedar",
         "Sulafat", "Umbriel", "Vindemiatrix", "Zephyr", "Zubenelgenubi"),
        "Kore", gemini_speech, mime=WAV, list_models=gemini_models,
    ),
}


def valid_voice(provider, voice):
    return isinstance(voice, str) and (
        voice in provider.voices or voice == provider.default_voice
        or provider.accepts_voice_id and bool(VOICE_ID.fullmatch(voice))
    )


def valid_model(provider, model):
    """A documented model, or for a provider that lists its own, any well-formed id it may have listed."""
    return isinstance(model, str) and (model in provider.models or provider.list_models is not None and bool(MODEL_ID.fullmatch(model)))
