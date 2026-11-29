"""Provider definitions and credential-safe synthesis requests."""

import base64
import binascii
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


PROVIDERS = {
    "edge": SpeechProvider("Edge TTS", False, ("edge-tts",), tuple(EDGE_VOICES.values()), "", edge_speech),
    "openai": SpeechProvider(
        "OpenAI", True, ("gpt-4o-mini-tts", "tts-1", "tts-1-hd"),
        ("alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer", "verse"),
        "alloy", openai_speech,
    ),
    "elevenlabs": SpeechProvider(
        "ElevenLabs", True, ("eleven_multilingual_v2", "eleven_v3", "eleven_turbo_v2_5", "eleven_flash_v2_5"), (), "21m00Tcm4TlvDq8ikWAM", elevenlabs_speech,
        accepts_voice_id=True, list_voices=elevenlabs_voices,
    ),
    "fish_audio": SpeechProvider("Fish Audio", True, ("s1", "speech-1.6", "speech-1.5"), (), "", fish_speech, accepts_voice_id=True),
    "gemini": SpeechProvider(
        "Google Gemini", True, ("gemini-2.5-flash-preview-tts", "gemini-2.5-pro-preview-tts"),
        ("Achernar", "Achird", "Algenib", "Algieba", "Alnilam", "Aoede", "Autonoe", "Callirrhoe",
         "Charon", "Despina", "Enceladus", "Erinome", "Fenrir", "Gacrux", "Iapetus", "Kore", "Laomedeia",
         "Leda", "Orus", "Puck", "Pulcherrima", "Rasalgethi", "Sadachbia", "Sadaltager", "Schedar",
         "Sulafat", "Umbriel", "Vindemiatrix", "Zephyr", "Zubenelgenubi"),
        "Kore", gemini_speech, mime=WAV,
    ),
}


def valid_voice(provider, voice):
    return isinstance(voice, str) and (
        voice in provider.voices or voice == provider.default_voice
        or provider.accepts_voice_id and bool(VOICE_ID.fullmatch(voice))
    )
