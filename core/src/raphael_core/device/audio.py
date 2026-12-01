import logging
import math
import threading
import time
from contextlib import contextmanager
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import numpy as np
import sounddevice as sd
import soxr

from raphael_core.device.mic_choice import AutomaticMicrophone
from raphael_core.device.stt import read_wav

logger = logging.getLogger(__name__)

SAMPLE_RATE = 16_000
BLOCK_SECONDS = 0.02
BLOCK_SAMPLES = round(SAMPLE_RATE * BLOCK_SECONDS)

OnFrames = Callable[[np.ndarray], None]

_SOUND_MAPPER = "Microsoft Sound Mapper"

_SILENT_RMS = 2e-4
_automatic_device: str | None = None
_automatic = AutomaticMicrophone()

_QUIET_DB = -56.0
_LOUD_DB = -16.0


class NoMicrophoneError(Exception):
    pass


@dataclass(frozen=True)
class InputDevice:
    index: int
    name: str
    is_default: bool


class Recorder(Protocol):
    error: Exception | None

    def start(self) -> None: ...

    def stop(self) -> None: ...


def rms(frames: np.ndarray) -> float:
    if frames.size == 0:
        return 0.0
    return float(np.sqrt(np.mean(np.square(frames, dtype=np.float64))))


def rms_level(frames: np.ndarray) -> float:
    if frames.size == 0:
        return 0.0
    level = (20 * math.log10(rms(frames) + 1e-8) - _QUIET_DB) / (_LOUD_DB - _QUIET_DB)
    return min(max(level, 0.0), 1.0)


def resample_block(
    stream: soxr.ResampleStream, block: np.ndarray, last: bool = False
) -> np.ndarray:
    out = stream.resample_chunk(np.ascontiguousarray(block, dtype=np.float32), last=last)
    return np.asarray(out, dtype=np.float32).reshape(-1)


def _input_infos() -> tuple[list[dict], int]:
    try:
        api = sd.query_hostapis(sd.default.hostapi)
        infos = [sd.query_devices(index) for index in api["devices"]]
        default = api["default_input_device"]
    except sd.PortAudioError:
        logger.warning("PortAudio could not list the audio devices", exc_info=True)
        return [], -1
    return [info for info in infos if info["max_input_channels"] > 0], default


def list_input_devices() -> list[InputDevice]:
    _read_devices_again()
    return current_input_devices()


def current_input_devices() -> list[InputDevice]:
    infos, default = _input_infos()
    return [
        InputDevice(index=info["index"], name=info["name"], is_default=info["index"] == default)
        for info in infos
        if not info["name"].startswith(_SOUND_MAPPER)
    ]


def automatic_device_name() -> str | None:
    ranked = _automatic_order(*_input_infos())
    if any(info["name"] == _automatic_device for info in ranked):
        return _automatic_device
    return ranked[0]["name"] if ranked else None


def _has_device(name: str) -> bool:
    return any(info["name"] == name for info in _input_infos()[0])


def _automatic_order(infos: list[dict], default: int) -> list[dict]:
    devices = [
        InputDevice(index=info["index"], name=info["name"], is_default=info["index"] == default)
        for info in infos
        if not info["name"].startswith(_SOUND_MAPPER)
    ]
    by_index = {info["index"]: info for info in infos}
    return [by_index[device.index] for device in _automatic.rank(devices)]


def _pick_device(name: str | None) -> tuple[dict, bool]:
    infos, default = _input_infos()
    if name is not None:
        for info in infos:
            if info["name"] == name:
                return info, True
        logger.warning("The microphone %r is not there; choosing one automatically", name)
    ranked = _automatic_order(infos, default)
    if ranked:
        return ranked[0], False
    raise NoMicrophoneError("There is no microphone: none that can record is plugged in")


_active = 0
_active_lock = threading.Lock()
_devices_lock = threading.Lock()


@contextmanager
def output_stream_lifetime():
    global _active
    with _devices_lock, _active_lock:
        _active += 1
    try:
        yield
    finally:
        with _active_lock:
            _active -= 1


def _read_devices_again() -> bool:
    with _devices_lock, _active_lock:
        if _active:
            return False
        try:
            sd._terminate()
            sd._initialize()
        except Exception:
            logger.warning("PortAudio could not be restarted", exc_info=True)
            if getattr(sd, "_initialized", 1) != 0:
                return False
            try:
                sd._initialize()
            except Exception:
                logger.error("PortAudio is stopped and could not be started", exc_info=True)
                return False
    return True


class _Capture:
    def __init__(self, resampler: soxr.ResampleStream | None, info: dict, rate: int, automatic: bool) -> None:
        self.resampler = resampler
        self.stream: sd.InputStream | None = None
        self.stopping = False
        self.info = info
        self.rate = rate
        self.automatic = automatic
        self.samples = 0
        self.loudest = 0.0


class MicRecorder:
    def __init__(self, on_frames: OnFrames, device: str | None = None) -> None:
        self.error: Exception | None = None
        self._on_frames = on_frames
        self._device = device
        self._capture: _Capture | None = None
        self._lock = threading.Lock()

    def start(self) -> None:
        with self._lock:
            if self._capture is not None:
                return
            self.error = None
            read = False
            if self._device is None or not _has_device(self._device):
                _read_devices_again()
                read = True
            try:
                capture = self._open()
            except NoMicrophoneError:
                if read or not _read_devices_again():
                    raise
                capture = self._open()
            self._capture = capture

    def stop(self) -> None:
        with self._lock:
            capture, self._capture = self._capture, None
        if capture is None:
            return
        self._close_capture(capture, flush=True)
        if capture.automatic and self.error is None:
            name = capture.info["name"]
            if _automatic.recorded(name, loud=capture.loudest >= _SILENT_RMS, seconds=capture.samples / capture.rate):
                logger.info("Microphone: %s gave no sound in two recordings; automatic tries the others first", name)

    def _close_capture(self, capture: _Capture, *, flush: bool = False) -> None:
        global _active
        capture.stopping = True
        assert capture.stream is not None
        stopped = True
        try:
            capture.stream.stop()
        except Exception:
            stopped = False
            logger.warning("The microphone stream did not stop cleanly", exc_info=True)
        try:
            capture.stream.close()
        except Exception:
            logger.warning("The microphone stream did not close cleanly", exc_info=True)
        with _active_lock:
            _active -= 1
        if flush and stopped and self.error is None and capture.resampler is not None:
            try:
                tail = resample_block(capture.resampler, np.zeros(0, np.float32), last=True)
                if tail.size:
                    self._on_frames(tail)
            except Exception as exc:
                logger.exception("The receiver of the microphone frames failed")
                self.error = exc

    def _open(self) -> _Capture:
        with _devices_lock:
            return self._open_stream()

    def _open_stream(self) -> _Capture:
        global _active, _automatic_device
        stream = None
        try:
            info, chosen = _pick_device(self._device)
            index = info["index"]
            rate = SAMPLE_RATE
            try:
                sd.check_input_settings(
                    device=index, channels=1, dtype="float32", samplerate=SAMPLE_RATE
                )
            except (sd.PortAudioError, ValueError):
                rate = int(info["default_samplerate"])
            resampler = (
                None
                if rate == SAMPLE_RATE
                else soxr.ResampleStream(rate, SAMPLE_RATE, 1, dtype="float32")
            )
            capture = _Capture(resampler, info, rate, automatic=self._device is None)
            stream = sd.InputStream(
                samplerate=rate,
                channels=1,
                dtype="float32",
                device=index,
                blocksize=rate // 50,
                latency="low",
                callback=lambda indata, frames, time_info, status: self._deliver(
                    capture, indata, status
                ),
                finished_callback=lambda: self._finished(capture),
            )
            capture.stream = stream
            stream.start()
        except NoMicrophoneError:
            raise
        except Exception as exc:
            if stream is not None:
                try:
                    stream.close()
                except Exception:
                    logger.warning("The microphone stream did not close cleanly", exc_info=True)
            raise NoMicrophoneError(f"The microphone could not be opened: {exc}") from exc
        with _active_lock:
            _active += 1
        logger.info("Microphone: %s (%s)", info["name"], "chosen" if chosen else "automatic")
        if self._device is None:
            _automatic_device = info["name"]
        return capture

    def _deliver(self, capture: _Capture, indata: np.ndarray, status) -> None:
        if status:
            logger.debug("PortAudio reported: %s", status)
        if capture.stopping:
            return
        try:
            block = indata[:, 0].copy()
            if capture.automatic:
                capture.samples += block.size
                capture.loudest = max(capture.loudest, rms(block))
            if capture.resampler is not None:
                block = resample_block(capture.resampler, block)
            if block.size:
                self._on_frames(block)
        except Exception as exc:
            logger.exception("The receiver of the microphone frames failed")
            if self.error is None:
                self.error = exc
            raise sd.CallbackAbort from exc

    def _finished(self, capture: _Capture) -> None:
        if not capture.stopping and self.error is None:
            self.error = NoMicrophoneError("The microphone stopped: was it unplugged?")


class WavRecorder:
    def __init__(self, on_frames: OnFrames, path: Path, realtime: bool = True) -> None:
        self.error: Exception | None = None
        self._on_frames = on_frames
        self._path = Path(path)
        self._realtime = realtime
        self._thread: threading.Thread | None = None
        self._stop_event = threading.Event()
        self._lock = threading.RLock()

    def start(self) -> None:
        with self._lock:
            if self._thread is not None and self._thread.is_alive():
                return
            try:
                samples = read_wav(self._path)
            except (OSError, ValueError) as exc:
                raise NoMicrophoneError(
                    f"The audio file {self._path} cannot be read: {exc}"
                ) from exc
            self.error = None
            self._stop_event = threading.Event()
            if not self._realtime:
                self._play(samples, self._stop_event)
                return
            self._thread = threading.Thread(
                target=self._play,
                args=(samples, self._stop_event),
                name="raphael-wav-recorder",
                daemon=True,
            )
            self._thread.start()

    def stop(self) -> None:
        with self._lock:
            thread, self._thread = self._thread, None
        self._stop_event.set()
        if thread is not None and thread is not threading.current_thread():
            thread.join()

    def _play(self, samples: np.ndarray, stop_event: threading.Event) -> None:
        due = time.monotonic()
        try:
            for start in range(0, samples.size, BLOCK_SAMPLES):
                if stop_event.is_set():
                    return
                self._on_frames(samples[start : start + BLOCK_SAMPLES].copy())
                if self._realtime:
                    due += BLOCK_SECONDS
                    if stop_event.wait(max(0.0, due - time.monotonic())):
                        return
        except Exception as exc:
            logger.exception("The receiver of the audio file's frames failed")
            self.error = exc
