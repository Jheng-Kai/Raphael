import logging
from pathlib import Path

import numpy as np
import sherpa_onnx

logger = logging.getLogger(__name__)

SAMPLE_RATE = 16_000

_WINDOW = 512
_MIN_SPEECH_S = 0.25
_BUFFER_S = 120


class Segmenter:
    def __init__(
        self,
        model_path: Path,
        *,
        min_silence_s: float = 0.35,
        max_segment_s: float = 20.0,
        threshold: float = 0.5,
    ) -> None:
        model_path = Path(model_path)
        if not model_path.is_file():
            raise FileNotFoundError(f"The voice activity model is not downloaded: {model_path}")
        config = sherpa_onnx.VadModelConfig()
        config.silero_vad.model = str(model_path)
        config.silero_vad.threshold = threshold
        config.silero_vad.min_silence_duration = min_silence_s
        config.silero_vad.min_speech_duration = _MIN_SPEECH_S
        config.silero_vad.window_size = _WINDOW
        config.sample_rate = SAMPLE_RATE
        self._config = config
        self._min_silence_s = min_silence_s
        self._max_segment_s = 0.0
        self._wanted_max_s = max_segment_s
        self._build(max_segment_s)
        self._rest = np.zeros(0, dtype=np.float32)
        self._flushed = False
        self._fresh = True
        self._speaking = False
        self.speech_seconds = 0.0
        self.silence_seconds = 0.0

    def _build(self, max_segment_s: float) -> None:
        self._config.silero_vad.max_speech_duration = max_segment_s
        self._vad = sherpa_onnx.VoiceActivityDetector(
            self._config, buffer_size_in_seconds=_BUFFER_S
        )
        self._max_segment_s = max_segment_s
        self._max_samples = max(1, int(max_segment_s * SAMPLE_RATE))

    def set_max_segment_s(self, seconds: float) -> None:
        if not seconds > 0:
            raise ValueError(f"max_segment_s must be more than 0, not {seconds}")
        self._wanted_max_s = seconds

    @property
    def speech_active(self) -> bool:
        return self._speaking

    def accept(self, frames: np.ndarray) -> list[np.ndarray]:
        frames = np.asarray(frames, dtype=np.float32)
        if frames.ndim != 1:
            raise ValueError(f"Expected 1-D frames, not {frames.ndim}-D")
        if self._flushed:
            self._flushed = False
            self.speech_seconds = 0.0
            self.silence_seconds = 0.0
        if self._fresh:
            self._fresh = False
            if self._wanted_max_s != self._max_segment_s:
                self._build(self._wanted_max_s)
        audio = np.concatenate([self._rest, frames]) if self._rest.size else frames
        whole = audio.size - audio.size % _WINDOW
        segments: list[np.ndarray] = []
        for start in range(0, whole, _WINDOW):
            self._vad.accept_waveform(audio[start : start + _WINDOW])
            segments += self._drain()
            self._count_silence()
        self._rest = audio[whole:].copy()
        return segments

    def flush(self) -> list[np.ndarray]:
        if self._rest.size:
            window = np.zeros(_WINDOW, dtype=np.float32)
            window[: self._rest.size] = self._rest
            self._vad.accept_waveform(window)
            self._rest = np.zeros(0, dtype=np.float32)
        self._vad.flush()
        segments = self._drain()
        self._vad.reset()
        self._speaking = False
        self._flushed = True
        self._fresh = True
        return segments

    def _count_silence(self) -> None:
        speaking = bool(self._vad.is_speech_detected())
        if speaking:
            self.silence_seconds = 0.0
        elif self._speaking:
            self.silence_seconds = self._min_silence_s
        else:
            self.silence_seconds += _WINDOW / SAMPLE_RATE
        self._speaking = speaking

    def _drain(self) -> list[np.ndarray]:
        segments: list[np.ndarray] = []
        while not self._vad.empty():
            samples = np.asarray(self._vad.front.samples, dtype=np.float32)
            self._vad.pop()
            if samples.size == 0:
                continue
            self.speech_seconds += samples.size / SAMPLE_RATE
            segments += self._split(samples)
        return segments

    def _split(self, samples: np.ndarray) -> list[np.ndarray]:
        count = -(-samples.size // self._max_samples)
        if count <= 1:
            return [samples]
        return list(np.array_split(samples, count))
