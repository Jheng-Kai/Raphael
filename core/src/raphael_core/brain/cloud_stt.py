import asyncio
import base64
import binascii
import io
import logging
import math
import unicodedata
import wave
from collections.abc import Callable
from typing import Any

from ..languages import STT_CODES, stt_languages
from ..protocol import INTERNAL_ERROR, NOT_CONFIGURED, RpcError, invalid_params
from .openrouter import OpenRouterError
from .providers.base import ModelProvider
from .providers.registry import for_purpose
from .settings import SettingsStore
from .spend import SpendTracker

logger = logging.getLogger(__name__)

MAX_AUDIO_BYTES = 25 * 1024 * 1024
LANGUAGES: dict[str, str | None] = {
    "auto": None,
    **{code: ("zh" if code == "yue" else code) for code in STT_CODES},
}


def timeout_for(audio_seconds: float) -> float:
    return min(30.0, 5.0 + audio_seconds)


def _refusal(code: int, kind: str, message: str) -> RpcError:
    from ..failures import Missing
    return RpcError(code, message, {"kind": kind, **({"missing": Missing("stt", "cloud_credentials", "missing", "models").wire()} if kind == "no_key" else {})})


def _audio_seconds(params: dict) -> tuple[str, float]:
    audio = params.get("audio")
    if not isinstance(audio, str) or not audio:
        raise invalid_params("audio must be a WAV file in base64")
    if len(audio) > MAX_AUDIO_BYTES * 4 // 3 + 4:
        raise invalid_params("audio is larger than 25 MB")
    try:
        data = base64.b64decode(audio, validate=True)
        with wave.open(io.BytesIO(data), "rb") as reader:
            frames, rate = reader.getnframes(), reader.getframerate()
    except (binascii.Error, ValueError, wave.Error, EOFError):
        raise invalid_params("audio must be a WAV file in base64") from None
    if rate < 1:
        raise invalid_params("audio must be a WAV file in base64")
    return audio, frames / rate


def _hints(params: dict) -> list[str]:
    hints = params.get("hints")
    if hints is None:
        return []
    if not isinstance(hints, list) or not all(isinstance(h, str) for h in hints):
        raise invalid_params("hints must be a list of strings")
    return hints


def _language(params: dict) -> str | None:
    language = params.get("language", "auto")
    if not isinstance(language, str) or language not in LANGUAGES:
        raise invalid_params(f"language must be one of {', '.join(LANGUAGES)}")
    return LANGUAGES[language]


_SCRIPTS = {
    "zh": {"CJK", "BOPOMOFO"},
    "yue": {"CJK", "BOPOMOFO"},
    "ja": {"CJK", "HIRAGANA", "KATAKANA"},
    "ko": {"HANGUL", "CJK"},
    "th": {"THAI"},
}
_FOREIGN_SHARE = 1 / 3


def _foreign(text: str, spoken: list[str]) -> bool:
    allowed = {"LATIN"}
    for code in spoken:
        allowed |= _SCRIPTS.get(code, set())
    letters = foreign = 0
    for char in text:
        if not char.isalpha():
            continue
        letters += 1
        try:
            script = unicodedata.name(char).replace("-", " ").split()[0]
        except ValueError:
            continue
        if script not in allowed:
            foreign += 1
    return letters > 0 and foreign / letters >= _FOREIGN_SHARE


class CloudTranscriber:
    def __init__(
        self,
        client: ModelProvider,
        settings: SettingsStore,
        spend: SpendTracker,
        has_key: Callable[[], bool],
        ui_language: Callable[[], str | None] = lambda: None,
    ) -> None:
        self._client = for_purpose(client, "stt")
        self._settings = settings
        self._spend = spend
        self._has_key = has_key
        self._ui_language = ui_language
        self._slots = asyncio.Semaphore(2)

    async def transcribe(self, params: dict) -> dict[str, Any]:
        audio, seconds = _audio_seconds(params)
        hints = _hints(params)
        language = _language(params)
        from ..agent.persona import DEFAULT_LANGUAGE, phrase
        locale = params.get("ui_language") or self._ui_language() or DEFAULT_LANGUAGE
        model = self._settings.get("stt_cloud_model")
        if not model:
            raise _refusal(NOT_CONFIGURED, "no_model", phrase(locale, "stt_no_model"))
        try:
            has_key = self._has_key()
        except Exception as exc:
            logger.warning(
                "Could not read speech model credentials: %s", type(exc).__name__
            )
            raise _refusal(
                INTERNAL_ERROR, "key_store", phrase(locale, "stt_auth")
            ) from None
        if not has_key:
            raise _refusal(NOT_CONFIGURED, "no_key", phrase(locale, "stt_auth"))

        spoken = stt_languages(self._settings.get("languages"))
        candidates: list[str] = []
        if language is None:
            codes = (LANGUAGES[code] for code in spoken)
            candidates = [code for code in dict.fromkeys(codes) if code]
        try:
            result = await self._hear(model, audio, hints, language, candidates, seconds)
        except RpcError as error:
            if error.data.get("kind") in ("auth", "auth_expired", "chatgpt_scope"):
                raise RpcError(error.code, phrase(locale, "stt_auth"), error.data) from None
            raise
        if language is None and _foreign(result.text, spoken):
            try:
                result = await self._hear(model, audio, hints, LANGUAGES[spoken[0]], [], seconds)
            except RpcError:
                logger.debug("The second hearing of a foreign-script transcript failed")
        cost = result.cost_usd if math.isfinite(result.cost_usd) and result.cost_usd >= 0 else 0.0
        return {"text": result.text, "model": result.model, "cost_usd": cost}

    async def _hear(
        self,
        model: str,
        audio: str,
        hints: list[str],
        language: str | None,
        candidates: list[str],
        seconds: float,
    ) -> Any:
        async with self._slots:
            return await self._hear_once(model, audio, hints, language, candidates, seconds)

    async def _hear_once(
        self, model: str, audio: str, hints: list[str], language: str | None,
        candidates: list[str], seconds: float,
    ) -> Any:
        timeout = timeout_for(seconds)
        try:
            result = await asyncio.wait_for(
                self._client.transcribe(
                    model=model,
                    audio_b64=audio,
                    language=language,
                    languages=candidates,
                    hints=hints,
                    timeout_s=timeout,
                ),
                timeout,
            )
        except TimeoutError:
            logger.warning("Cloud speech-to-text timed out after %.1f s", timeout)
            raise _refusal(INTERNAL_ERROR, "timeout", "Cloud speech-to-text timed out") from None
        except OpenRouterError as error:
            logger.warning(
                "Cloud speech-to-text failed: kind=%s status=%s", error.kind, error.status
            )
            refusal = _refusal(
                INTERNAL_ERROR, error.kind, f"Cloud speech-to-text failed: {error.kind}"
            )
            if type(error.retry_after) in (int, float) and math.isfinite(error.retry_after) and error.retry_after > 0:
                refusal.data["retry_after"] = error.retry_after
            raise refusal from None
        except Exception as exc:
            logger.warning("Cloud speech-to-text failed unexpectedly: %s", type(exc).__name__)
            raise _refusal(INTERNAL_ERROR, "unexpected", "Cloud speech-to-text failed") from None
        try:
            self._spend.record(
                purpose="stt",
                model=result.model,
                cost_usd=result.cost_usd,
                prompt_tokens=result.input_tokens,
                completion_tokens=result.output_tokens,
            )
        except Exception as exc:
            logger.warning("Could not record what a transcription cost: %s", type(exc).__name__)
        return result
