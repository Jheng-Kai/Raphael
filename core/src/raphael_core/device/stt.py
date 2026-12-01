import logging
import re
import threading
import time
import wave
from collections.abc import Sequence
from pathlib import Path
from typing import Protocol

import numpy as np
import sherpa_onnx

from raphael_core.device.models import ModelManager

logger = logging.getLogger(__name__)

SAMPLE_RATE = 16_000

LANGUAGE_NAMES = {
    "zh": "Chinese",
    "yue": "Cantonese",
    "en": "English",
    "ja": "Japanese",
    "ko": "Korean",
    "fr": "French",
    "de": "German",
    "es": "Spanish",
    "it": "Italian",
    "pt": "Portuguese",
    "vi": "Vietnamese",
    "th": "Thai",
    "id": "Indonesian",
}

_QWEN3_MAX_TOTAL_LEN = 1024
_QWEN3_MAX_NEW_TOKENS = 384
_MAX_HINT_WORDS = 20
_MAX_HINT_CHARS = 200
_QWEN3_MARKUP = re.compile(r"(?:language\s+\w+)?<asr_text>|<\|[^|<>]*\|>")


class SttEngine(Protocol):
    name: str

    def transcribe(
        self, samples: np.ndarray, *, hints: Sequence[str] = (), language: str = "auto"
    ) -> str:
        ...


def _require_files(name: str, directory: Path, files: Sequence[str]) -> None:
    missing = [file for file in files if not (directory / file).exists()]
    if missing:
        raise FileNotFoundError(
            f"The speech model {name} is not downloaded: {directory} lacks {', '.join(missing)}"
        )


def _as_samples(samples: np.ndarray) -> np.ndarray:
    samples = np.asarray(samples, dtype=np.float32)
    if samples.ndim != 1:
        raise ValueError(f"Expected 1-D samples, not {samples.ndim}-D")
    return samples


class _SherpaEngine:
    name: str
    _files: tuple[str, ...]

    def __init__(self, model_dir: Path, num_threads: int = 4) -> None:
        model_dir = Path(model_dir)
        _require_files(self.name, model_dir, self._files)
        started = time.perf_counter()
        self._recognizer = self._build(model_dir, num_threads)
        self._lock = threading.Lock()
        logger.info(
            "Loaded %s on %d threads in %.1f s",
            self.name,
            num_threads,
            time.perf_counter() - started,
        )

    def _build(self, model_dir: Path, num_threads: int) -> sherpa_onnx.OfflineRecognizer:
        raise NotImplementedError

    def _stream_options(self, hints: Sequence[str], language: str) -> dict[str, str]:
        return {}

    def _text(self, recognized: str) -> str:
        return recognized.strip()

    def transcribe(
        self, samples: np.ndarray, *, hints: Sequence[str] = (), language: str = "auto"
    ) -> str:
        samples = _as_samples(samples)
        options = self._stream_options(hints, language)
        if not samples.any():
            return ""
        with self._lock:
            stream = self._recognizer.create_stream()
            for key, value in options.items():
                stream.set_option(key, value)
            stream.accept_waveform(SAMPLE_RATE, samples)
            self._recognizer.decode_stream(stream)
            return self._text(stream.result.text)


def _hotwords(hints: Sequence[str]) -> str:
    words = [word.strip() for hint in hints for word in hint.split(",")]
    kept: list[str] = []
    length = -1
    for word in filter(None, words):
        if len(kept) == _MAX_HINT_WORDS:
            break
        if length + 1 + len(word) > _MAX_HINT_CHARS:
            continue
        kept.append(word)
        length += 1 + len(word)
    return ",".join(kept)


class Qwen3AsrEngine(_SherpaEngine):
    name = "qwen3-asr"
    _files = (
        "conv_frontend.onnx",
        "encoder.int8.onnx",
        "decoder.int8.onnx",
        "tokenizer/vocab.json",
        "tokenizer/merges.txt",
        "tokenizer/tokenizer_config.json",
    )

    def _build(self, model_dir: Path, num_threads: int) -> sherpa_onnx.OfflineRecognizer:
        return sherpa_onnx.OfflineRecognizer.from_qwen3_asr(
            conv_frontend=str(model_dir / "conv_frontend.onnx"),
            encoder=str(model_dir / "encoder.int8.onnx"),
            decoder=str(model_dir / "decoder.int8.onnx"),
            tokenizer=str(model_dir / "tokenizer"),
            num_threads=num_threads,
            provider="cpu",
            max_total_len=_QWEN3_MAX_TOTAL_LEN,
            max_new_tokens=_QWEN3_MAX_NEW_TOKENS,
        )

    def _stream_options(self, hints: Sequence[str], language: str) -> dict[str, str]:
        options = {}
        hotwords = _hotwords(hints)
        if hotwords:
            options["hotwords"] = hotwords
        if language != "auto":
            if language not in LANGUAGE_NAMES:
                known = ", ".join(["auto", *LANGUAGE_NAMES])
                raise ValueError(f"Unknown language {language!r}: use one of {known}")
            options["language"] = LANGUAGE_NAMES[language]
        return options

    def _text(self, recognized: str) -> str:
        return _QWEN3_MARKUP.sub("", recognized).strip()


class SenseVoiceEngine(_SherpaEngine):
    name = "sensevoice"
    _files = ("model.int8.onnx", "tokens.txt")

    def _build(self, model_dir: Path, num_threads: int) -> sherpa_onnx.OfflineRecognizer:
        return sherpa_onnx.OfflineRecognizer.from_sense_voice(
            model=str(model_dir / "model.int8.onnx"),
            tokens=str(model_dir / "tokens.txt"),
            num_threads=num_threads,
            provider="cpu",
            language="",
            use_itn=True,
        )


class _Whisper(_SherpaEngine):
    _prefix: str
    _language: str

    def _build(self, model_dir: Path, num_threads: int) -> sherpa_onnx.OfflineRecognizer:
        return sherpa_onnx.OfflineRecognizer.from_whisper(
            encoder=str(model_dir / f"{self._prefix}-encoder.int8.onnx"),
            decoder=str(model_dir / f"{self._prefix}-decoder.int8.onnx"),
            tokens=str(model_dir / f"{self._prefix}-tokens.txt"),
            num_threads=num_threads,
            provider="cpu",
            language=self._language,
        )


class WhisperOnnxEngine(_Whisper):
    name = "breeze-asr-25"
    _prefix = "breeze-asr-25-half"
    _language = "zh"
    _files = (
        "breeze-asr-25-half-encoder.int8.onnx",
        "breeze-asr-25-half-decoder.int8.onnx",
        "breeze-asr-25-half-tokens.txt",
    )


class WhisperSmallEngine(_Whisper):
    name = "whisper-small"
    _prefix = "small"
    _language = ""
    _files = ("small-encoder.int8.onnx", "small-decoder.int8.onnx", "small-tokens.txt")


class WhisperTurboEngine(_Whisper):
    name = "whisper-turbo"
    _prefix = "turbo"
    _language = ""
    _files = ("turbo-encoder.int8.onnx", "turbo-decoder.int8.onnx", "turbo-tokens.txt")


class ParaformerEngine(_SherpaEngine):
    name = "paraformer-zh"
    _files = ("model.int8.onnx", "tokens.txt")

    def _build(self, model_dir: Path, num_threads: int) -> sherpa_onnx.OfflineRecognizer:
        return sherpa_onnx.OfflineRecognizer.from_paraformer(
            paraformer=str(model_dir / "model.int8.onnx"),
            tokens=str(model_dir / "tokens.txt"),
            num_threads=num_threads,
            provider="cpu",
        )


class DolphinEngine(_SherpaEngine):
    name = "dolphin-small"
    _files = ("model.int8.onnx", "tokens.txt")

    def _build(self, model_dir: Path, num_threads: int) -> sherpa_onnx.OfflineRecognizer:
        return sherpa_onnx.OfflineRecognizer.from_dolphin_ctc(
            model=str(model_dir / "model.int8.onnx"),
            tokens=str(model_dir / "tokens.txt"),
            num_threads=num_threads,
            provider="cpu",
        )


class FireRedAsrEngine(_SherpaEngine):
    name = "fire-red-asr"
    _files = ("encoder.int8.onnx", "decoder.int8.onnx", "tokens.txt")

    def _build(self, model_dir: Path, num_threads: int) -> sherpa_onnx.OfflineRecognizer:
        return sherpa_onnx.OfflineRecognizer.from_fire_red_asr(
            encoder=str(model_dir / "encoder.int8.onnx"),
            decoder=str(model_dir / "decoder.int8.onnx"),
            tokens=str(model_dir / "tokens.txt"),
            num_threads=num_threads,
            provider="cpu",
        )


_ENGINES: dict[str, type[_SherpaEngine]] = {
    engine.name: engine
    for engine in (
        Qwen3AsrEngine,
        SenseVoiceEngine,
        WhisperOnnxEngine,
        WhisperSmallEngine,
        WhisperTurboEngine,
        ParaformerEngine,
        DolphinEngine,
        FireRedAsrEngine,
    )
}


def create_engine(name: str, models: ModelManager, num_threads: int = 4) -> SttEngine:
    try:
        engine = _ENGINES[name]
    except KeyError:
        raise ValueError(f"Unknown speech-to-text engine: {name}") from None
    return engine(models.dir(name), num_threads)


def _resample(samples: np.ndarray, rate: int) -> np.ndarray:
    count = round(samples.size * SAMPLE_RATE / rate)
    if samples.size == 0 or count == 0:
        return np.zeros(count, dtype=np.float32)
    spectrum = np.fft.rfft(samples)
    resized = np.zeros(count // 2 + 1, dtype=spectrum.dtype)
    kept = min(spectrum.size, resized.size)
    resized[:kept] = spectrum[:kept]
    resampled = np.fft.irfft(resized, count) * (count / samples.size)
    return np.clip(resampled, -1.0, 1.0).astype(np.float32)


def read_wav(path: Path) -> np.ndarray:
    try:
        with wave.open(str(path), "rb") as reader:
            channels = reader.getnchannels()
            width = reader.getsampwidth()
            rate = reader.getframerate()
            frames = reader.readframes(reader.getnframes())
    except (wave.Error, EOFError) as exc:
        raise ValueError(f"{path} is not a WAV file that can be read: {exc}") from exc
    if channels != 1 or width != 2 or rate < 1:
        raise ValueError(
            f"{path} is not a 16-bit PCM mono WAV file: it has {width * 8}-bit samples, "
            f"{channels} channels and a rate of {rate} Hz"
        )
    samples = np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0
    return samples if rate == SAMPLE_RATE else _resample(samples, rate)
