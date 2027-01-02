import logging
from collections import deque
from pathlib import Path

import numpy as np
import sherpa_onnx

logger = logging.getLogger(__name__)

SAMPLE_RATE = 16_000

_WINDOW = 512
_MIN_SPEECH_S = 0.25
_BUFFER_S = 120
_LEAD = SAMPLE_RATE
_ONSET = 2 * _WINDOW + round(_MIN_SPEECH_S * SAMPLE_RATE)
_RECENT = -(-(_LEAD + _ONSET) // _WINDOW) + 1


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
        self._forget()
        self.speech_seconds = 0.0
        self.silence_seconds = 0.0

    def _forget(self) -> None:
        self._recent: deque[np.ndarray] = deque(maxlen=_RECENT)
        self._before = np.zeros(0, dtype=np.float32)
        self._onset_at = 0
        self._fed = 0
        self._taken = 0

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
            self._hear(audio[start : start + _WINDOW])
            segments += self._drain()
            self._count_silence()
        self._rest = audio[whole:].copy()
        return segments

    def flush(self) -> list[np.ndarray]:
        if self._rest.size:
            window = np.zeros(_WINDOW, dtype=np.float32)
            window[: self._rest.size] = self._rest
            self._hear(window)
            self._rest = np.zeros(0, dtype=np.float32)
        self._vad.flush()
        segments = self._drain()
        self._vad.reset()
        self._forget()
        self._speaking = False
        self._flushed = True
        self._fresh = True
        return segments

    def _hear(self, window: np.ndarray) -> None:
        self._vad.accept_waveform(window)
        self._recent.append(window)
        self._fed += _WINDOW
        if not self._speaking and self._vad.is_speech_detected():
            self._before = np.concatenate(self._recent)
            self._onset_at = self._fed

    def _lead(self, begin: int, room: int) -> np.ndarray:
        kept = self._onset_at - self._before.size
        since = max(begin - min(_LEAD, room), self._taken, kept)
        return self._before[since - kept : max(since, begin) - kept]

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
            begin = self._vad.front.start
            samples = np.asarray(self._vad.front.samples, dtype=np.float32)
            self._vad.pop()
            if samples.size == 0:
                continue
            self.speech_seconds += samples.size / SAMPLE_RATE
            first, *rest = self._split(samples)
            lead = self._lead(begin, self._max_samples - first.size)
            segments += [np.concatenate([lead, first]), *rest]
            self._taken = begin + samples.size
        return segments

    def _split(self, samples: np.ndarray) -> list[np.ndarray]:
        count = -(-samples.size // self._max_samples)
        if count <= 1:
            return [samples]
        return list(np.array_split(samples, count))
