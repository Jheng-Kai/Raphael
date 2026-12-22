from __future__ import annotations

import base64
import concurrent.futures
import copy
import io
import logging
import math
import threading
import time
from dataclasses import dataclass
import wave
from collections.abc import Callable, Sequence
from typing import Any

import numpy as np

from raphael_core.textjoin import join_segments
from raphael_core.protocol import BUDGET_EXCEEDED, INTERNAL_ERROR, NO_LOCAL_MODEL, NOT_CONFIGURED, RpcError

logger = logging.getLogger(__name__)

SAMPLE_RATE = 16_000
MAX_LOCAL_SECONDS = 20.0
_MARGIN_S = 3.0

_PASSING = frozenset({"rate_limit", "server"})
_NO_WORDS = "no_words"
_RETRY_WAITS_S = (1.0, 2.0)
_LOCAL_DECODE_LOCK = threading.Lock()

Call = Callable[[str, dict, float], Any]


def _race_task(call: Callable[[], str]) -> concurrent.futures.Future[str]:
    future: concurrent.futures.Future[str] = concurrent.futures.Future()

    def run() -> None:
        if not future.set_running_or_notify_cancel():
            return
        try:
            future.set_result(call())
        except BaseException as exc:
            future.set_exception(exc)

    threading.Thread(target=run, name="raphael-stt-tail", daemon=True).start()
    return future


def wait_for(seconds: float) -> float:
    return min(30.0, 5.0 + seconds) + _MARGIN_S


def encode_wav(samples: np.ndarray) -> bytes:
    pcm = np.clip(np.asarray(samples, dtype=np.float32) * 32768.0, -32768, 32767)
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as writer:
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(SAMPLE_RATE)
        writer.writeframes(np.round(pcm).astype("<i2").tobytes())
    return buffer.getvalue()


def _kind(error: Exception) -> str:
    if isinstance(error, RpcError):
        data = error.data if isinstance(error.data, dict) else {}
        kind = data.get("kind")
        if isinstance(kind, str) and kind:
            return kind
        return {NOT_CONFIGURED: "no_key", BUDGET_EXCEEDED: "budget"}.get(error.code, "error")
    if isinstance(error, concurrent.futures.TimeoutError | TimeoutError):
        return "timeout"
    return "error"


def heard_no_words(error: Exception) -> bool:
    return _kind(error) == _NO_WORDS


@dataclass
class _RateLimit:
    until: float = 0.0
    error: Exception | None = None


class CloudSttEngine:
    name = "cloud"

    def __init__(
        self,
        call: Call,
        *,
        fallback: Callable[[], Any],
        warned: set[str],
        sleep: Callable[[float], None] = time.sleep,
        now: Callable[[], float] = time.monotonic,
        race_local: bool = False,
    ) -> None:
        self._call = call
        self._sleep = sleep
        self._now = now
        self._rate = _RateLimit()
        self._fallback = fallback
        self._warned = warned
        self._failed: str | None = None
        self._race_local = race_local
        self.last_used: str | None = None

    def transcribe_tail(
        self, samples: np.ndarray, *, hints: Sequence[str] = (), language: str = "auto"
    ) -> str:
        if not self._race_local or self._failed is not None:
            return self.transcribe(samples, hints=hints, language=language)
        if self._rate.until - self._now() >= wait_for(samples.size / SAMPLE_RATE):
            return self._local(samples, hints, language)
        cloud = copy.copy(self)
        local = copy.copy(self)
        tasks = {
            _race_task(lambda: cloud._cloud_with_retries(samples, hints, language)): cloud,
            _race_task(lambda: local._local(samples, hints, language)): local,
        }
        error: Exception = RpcError(INTERNAL_ERROR, "Neither engine returned speech")
        try:
            for task in concurrent.futures.as_completed(tasks):
                try:
                    text = task.result()
                    if not text.strip():
                        continue
                except Exception as exc:
                    error = exc
                    continue
                self.last_used = tasks[task].last_used
                return text
            raise error
        finally:
            for task in tasks:
                task.cancel()

    def transcribe_final(
        self, samples: np.ndarray, *, hints: Sequence[str] = (), language: str = "auto"
    ) -> str:
        try:
            return self._cloud_with_retries(samples, hints, language)
        except Exception as error:
            if _kind(error) == "rate_limit":
                raise
            try:
                return self._local(samples, hints, language)
            except Exception:
                if heard_no_words(error):
                    return ""
                raise

    def transcribe(
        self, samples: np.ndarray, *, hints: Sequence[str] = (), language: str = "auto"
    ) -> str:
        samples = np.asarray(samples, dtype=np.float32)
        if samples.ndim != 1:
            raise ValueError(f"Expected 1-D samples, not {samples.ndim}-D")
        if not samples.any():
            return ""
        if self._failed is not None:
            return self._local(samples, hints, language)
        try:
            return self._cloud_with_retries(samples, hints, language)
        except Exception as error:
            kind, cloud = _kind(error), error
            if kind == "rate_limit":
                raise
        try:
            text = self._local(samples, hints, language)
        except Exception as error:
            if kind == _NO_WORDS:
                raise cloud from None
            if isinstance(error, RpcError) and error.code == NO_LOCAL_MODEL:
                self._warn(
                    kind, "Cloud speech-to-text failed (%s) and there is no local engine", "alone"
                )
            raise
        if kind != _NO_WORDS:
            self._note_failure(kind)
        return text

    def _cloud_with_retries(self, samples: np.ndarray, hints: Sequence[str], language: str) -> str:
        deadline = self._now() + wait_for(samples.size / SAMPLE_RATE)
        for attempt in range(len(_RETRY_WAITS_S) + 1):
            cooldown = max(0.0, self._rate.until - self._now())
            if cooldown:
                if cooldown >= deadline - self._now():
                    raise self._rate.error
                self._sleep(cooldown)
            remaining = deadline - self._now()
            if remaining <= 0:
                if self._rate.error is not None:
                    raise self._rate.error
                raise TimeoutError("Cloud speech-to-text retry budget exhausted")
            try:
                return self._cloud(samples, hints, language, timeout=remaining)
            except Exception as error:
                if _kind(error) not in _PASSING:
                    raise
                delay = error.data.get("retry_after") if isinstance(error, RpcError) and isinstance(error.data, dict) else None
                delay = float(delay) if type(delay) in (int, float) and math.isfinite(delay) and delay > 0 else 0.0
                wait = max(_RETRY_WAITS_S[min(attempt, len(_RETRY_WAITS_S) - 1)], delay)
                if _kind(error) == "rate_limit":
                    self._rate.error = error
                    self._rate.until = self._now() + wait
                if attempt == len(_RETRY_WAITS_S) or wait >= deadline - self._now():
                    raise
                logger.debug("Cloud speech-to-text refused (%s); trying again", _kind(error))
                self._sleep(wait)
                if _kind(error) == "rate_limit":
                    self._rate.until = 0.0

    def _cloud(self, samples: np.ndarray, hints: Sequence[str], language: str, *, timeout: float | None = None) -> str:
        params = {
            "audio": base64.b64encode(encode_wav(samples)).decode("ascii"),
            "hints": list(hints),
            "language": language,
        }
        result = self._call("stt.transcribe", params, wait_for(samples.size / SAMPLE_RATE) if timeout is None else timeout)
        text = result.get("text") if isinstance(result, dict) else None
        if not isinstance(text, str):
            raise RpcError(0, "The reply has no speech text", {"kind": "bad_response"})
        if not text.strip():
            raise RpcError(0, "The reply has no words", {"kind": _NO_WORDS})
        model = result.get("model")
        self.last_used = model if isinstance(model, str) and model else self.name
        return text

    def _note_failure(self, kind: str) -> None:
        self._failed = kind
        self._warn(
            kind,
            "Cloud speech-to-text failed (%s); this dictation uses the local engine "
            "(said once per kind of failure)",
        )

    def _warn(self, kind: str, message: str, case: str = "") -> None:
        key = f"{kind}/{case}" if case else kind
        if key in self._warned:
            logger.debug(message, kind)
            return
        self._warned.add(key)
        logger.warning(message, kind)

    def _local(self, samples: np.ndarray, hints: Sequence[str], language: str) -> str:
        with _LOCAL_DECODE_LOCK:
            return self._local_locked(samples, hints, language)

    def _local_locked(self, samples: np.ndarray, hints: Sequence[str], language: str) -> str:
        engine = self._fallback()
        self.last_used = getattr(engine, "name", None) or "local"
        limit = int(MAX_LOCAL_SECONDS * SAMPLE_RATE)
        count = -(-samples.size // limit)
        pieces = [samples] if count <= 1 else np.array_split(samples, count)
        text = join_segments(
            [str(engine.transcribe(piece, hints=hints, language=language)) for piece in pieces]
        )
        if not text.strip():
            raise RpcError(INTERNAL_ERROR, "The local engine returned no words", {"kind": _NO_WORDS})
        return text
