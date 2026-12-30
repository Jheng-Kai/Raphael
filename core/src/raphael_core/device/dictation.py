from __future__ import annotations

import asyncio
import logging
import queue
import threading
import time
from collections.abc import Callable
from typing import TYPE_CHECKING, Any, Protocol

import numpy as np

from raphael_core.agent.persona import DEFAULT_LANGUAGE, normalize_language, phrase
from raphael_core.protocol import (
    BUSY,
    INTERNAL_ERROR,
    INVALID_PARAMS,
    NO_LOCAL_MODEL,
    NO_MICROPHONE,
    NOT_CONFIGURED,
    NOT_FOUND,
    RpcError,
)
from raphael_core.router import Router
from raphael_core.textjoin import join_segments

if TYPE_CHECKING:
    from raphael_core.device.audio import Recorder
    from raphael_core.device.stt import SttEngine

logger = logging.getLogger(__name__)

SAMPLE_RATE = 16_000
MIN_SPEECH_SECONDS = 0.3
SILENT_PEAK = 0.003
MUTED_PEAK = 2e-4
MUTED_SECONDS = 1.0
MIC_STALL_SECONDS = 2.0
LOST_SESSION_SECONDS = 60.0

PURPOSE_DICTATION, PURPOSE_AGENT = "dictation", "agent"
_PURPOSES = (PURPOSE_DICTATION, PURPOSE_AGENT, "voice_chat")

_LEVEL_METHOD = "audio.level"
_PROGRESS_METHOD = "dictation.progress"
_SILENCE_METHOD = "dictation.silence"
_SOUND_METHOD = "dictation.sound"

_FLUSH = object()
_CANCEL = object()
_THREADS = 2


class SegmenterLike(Protocol):
    speech_seconds: float
    silence_seconds: float

    def accept(self, frames: np.ndarray) -> list[np.ndarray]: ...

    def flush(self) -> list[np.ndarray]: ...


async def dictionary_hints(call: Callable[[str, dict], Any]) -> list[str]:
    try:
        result = await call("dictionary.list", {})
        chosen: list[str] = []
        learned: list[str] = []
        for entry in result["entries"]:
            word = entry.get("word")
            if isinstance(word, str) and word.strip():
                (learned if entry.get("source") == "learned" else chosen).append(word)
    except Exception as exc:
        logger.warning("Could not read the dictionary; dictating without hints: %s", exc)
        return []
    return chosen + learned


class _Session:
    def __init__(
        self,
        session_id: str,
        loop: asyncio.AbstractEventLoop,
        now: float,
        purpose: str = PURPOSE_DICTATION,
        ui_language: str = DEFAULT_LANGUAGE,
    ) -> None:
        self.id = session_id
        self.purpose = purpose
        self.recipient: dict[str, Any] = {}
        self.language = "auto"
        self.voice_started = False
        self.voice_paused = False
        self.ui_language = ui_language
        self.loop = loop
        self.state = "starting"
        self.cancelled = False
        self.ready = asyncio.Event()
        self.done: asyncio.Future[None] = loop.create_future()
        self.listened: asyncio.Future[None] = loop.create_future()

        self.recorder: Recorder | None = None
        self.recorder_open = False
        self.segmenter: SegmenterLike | None = None
        self.listener: threading.Thread | None = None
        self.transcriber: threading.Thread | None = None
        self.listener_told = False
        self.watch: asyncio.Task[None] | None = None
        self.watch_busy = False
        self.started_at = now
        self.stalled = False
        self.silence_told_at: float | None = None
        self.told_muted: bool | None = None
        self.close_lock = asyncio.Lock()
        self.hints: list[str] = []

        self.queue: queue.SimpleQueue[Any] = queue.SimpleQueue()
        self.segments: queue.SimpleQueue[Any] = queue.SimpleQueue()
        self.lock = threading.Lock()
        self.closed = False
        self.levels_on = True
        self.received = 0
        self.peak = 0.0
        self.last_frame_at = now
        self.last_level_at = -float("inf")
        self.found = 0
        self.finished = 0
        self.flushed = False
        self.reporting = False
        self.last_progress: tuple[str, int, int] | None = None

        self.threads_left = _THREADS

        self.engine: SttEngine | None = None
        self.texts: list[str] = []
        self.missing = 0
        self.stt_used: list[str] = []
        self.fed_any = False
        self.failure: Exception | None = None
        self.fatal = False

    def fail(self, error: Exception, *, fatal: bool) -> None:
        with self.lock:
            if self.failure is None or _is_no_local_model(error):
                self.failure = error
            self.fatal = self.fatal or fatal


def _is_no_local_model(error: Exception) -> bool:
    return isinstance(error, RpcError) and error.code == NO_LOCAL_MODEL


def _session_id(params: dict) -> str:
    value = params.get("session_id")
    if not isinstance(value, str) or not value:
        raise RpcError(INVALID_PARAMS, "session_id must be a non-empty string")
    return value


def _purpose(params: dict) -> str:
    value = params.get("purpose")
    if value is None:
        return PURPOSE_DICTATION
    if not isinstance(value, str) or value not in _PURPOSES:
        raise RpcError(INVALID_PARAMS, f"purpose must be one of {', '.join(_PURPOSES)}")
    return value


def _target_app(params: dict) -> str | None:
    value = params.get("target_app")
    if value is not None and not isinstance(value, str):
        raise RpcError(INVALID_PARAMS, "target_app must be a string or null")
    return value


def _recipient(params: dict) -> dict[str, Any]:
    result = {}
    member = params.get("member_id")
    if member is not None:
        if type(member) is not int or not 0 <= member <= 2**63 - 1:
            raise RpcError(INVALID_PARAMS, "member_id must be a nonnegative integer")
        result["member_id"] = member
    name = params.get("target_name")
    if name is not None:
        if not isinstance(name, str):
            raise RpcError(INVALID_PARAMS, "target_name must be a string or null")
        result["target_name"] = name
    return result


def _failure_as_error(error: Exception) -> RpcError:
    if isinstance(error, RpcError):
        return error
    if isinstance(error, FileNotFoundError):
        from ..failures import Missing
        return RpcError(NOT_CONFIGURED, "A local speech model is not downloaded", {"missing": Missing("stt", "local_model", "missing", "dictation").wire()})
    return RpcError(INTERNAL_ERROR, f"Speech-to-text failed: {error or type(error).__name__}")


class DictationService:
    def __init__(
        self,
        router: Router,
        *,
        recorder_factory: Callable[[Callable[[np.ndarray], None]], Recorder] | None,
        segmenter_factory: Callable[[], SegmenterLike],
        engine_provider: Callable[[], SttEngine],
        level_hz: float = 30.0,
        stall_seconds: float = MIC_STALL_SECONDS,
        clock: Callable[[], float] = time.monotonic,
        on_idle: Callable[[], None] | None = None,
        on_voice_activity: Callable[[str, str], None] | None = None,
    ) -> None:
        if not level_hz > 0:
            raise ValueError(f"level_hz must be more than 0, not {level_hz}")
        if not stall_seconds > 0:
            raise ValueError(f"stall_seconds must be more than 0, not {stall_seconds}")
        from raphael_core.device import audio

        self._rms = audio.rms
        self._rms_level = audio.rms_level
        self._no_microphone = audio.NoMicrophoneError
        self._router = router
        self._recorder_factory = recorder_factory
        self._segmenter_factory = segmenter_factory
        self._engine_provider = engine_provider
        self._level_interval = 1.0 / level_hz
        self._stall_seconds = stall_seconds
        self._watch_interval = min(0.25, stall_seconds / 4)
        self._clock = clock
        self._on_idle = on_idle
        self._on_voice_activity = on_voice_activity
        self._session: _Session | None = None
        self._retiring: list[_Session] = []
        self._cleaning: dict[str, _Session] = {}

    @property
    def active(self) -> bool:
        return self._session is not None

    @property
    def stall_seconds(self) -> float:
        return self._stall_seconds

    def register(self, router: Router) -> None:
        router.register("dictation.start", self._start)
        router.register("dictation.stop", self._stop)
        router.register("dictation.cancel", self._cancel)

    async def aclose(self) -> None:
        session = self._session
        if session is not None:
            await self._cancel_session(session)

    async def _start(self, params: dict) -> dict:
        session_id = _session_id(params)
        purpose = _purpose(params)
        ui_language = params.get("ui_language", DEFAULT_LANGUAGE)
        if not isinstance(ui_language, str):
            raise RpcError(INVALID_PARAMS, "ui_language must be a string")
        if self._session is not None:
            raise RpcError(BUSY, "A dictation is already in progress")
        session = _Session(
            session_id, asyncio.get_running_loop(), self._clock(), purpose,
            normalize_language(ui_language),
        )
        session.recipient = _recipient(params)
        if purpose == "voice_chat":
            language = params.get("language", "auto")
            if language not in ("auto", "zh", "en", "ja"):
                raise RpcError(INVALID_PARAMS, "language is unsupported")
            session.language = language
        self._session = session
        try:
            await self._set_up(session)
        except asyncio.CancelledError:
            self._abandon(session)
            raise
        except BaseException:
            await self._tear_down(session)
            raise
        finally:
            session.ready.set()
        return {}

    async def _set_up(self, session: _Session) -> None:
        session.hints = await self._hints()
        self._check_not_cancelled(session)
        segmenter = await asyncio.to_thread(self._segmenter_factory)
        session.segmenter = segmenter
        await self._wait_for_retired(segmenter)
        self._check_not_cancelled(session)
        if self._recorder_factory is not None:
            recorder = self._recorder_factory(lambda frames: self._on_frames(session, frames))
            session.recorder = recorder
            opening = asyncio.ensure_future(asyncio.to_thread(recorder.start))
            try:
                await asyncio.shield(opening)
            except self._no_microphone as exc:
                raise RpcError(NO_MICROPHONE, str(exc) or "There is no microphone") from exc
            except asyncio.CancelledError:
                opening.add_done_callback(lambda done: self._close_late(recorder, done))
                raise
            session.recorder_open = True
        else:
            session.levels_on = False
            session.told_muted = False
        session.started_at = session.last_frame_at = self._clock()
        self._check_not_cancelled(session)
        session.listener = threading.Thread(
            target=self._run,
            args=(session, self._listen),
            name=f"raphael-dictation-{session.id}-listen",
            daemon=True,
        )
        session.transcriber = threading.Thread(
            target=self._run,
            args=(session, self._transcribe_all),
            name=f"raphael-dictation-{session.id}-transcribe",
            daemon=True,
        )
        session.listener.start()
        session.transcriber.start()
        if session.recorder is not None:
            session.watch = asyncio.create_task(self._watchdog(session))
        session.state = "recording"

    def _close_late(self, recorder: Recorder, opening: asyncio.Future[None]) -> None:
        if opening.cancelled() or opening.exception() is not None:
            return
        asyncio.get_running_loop().run_in_executor(None, self._stop_recorder, recorder)

    @staticmethod
    def _check_not_cancelled(session: _Session) -> None:
        if session.cancelled:
            raise RpcError(NOT_FOUND, "The dictation was cancelled before it started")

    async def _hints(self) -> list[str]:
        return await dictionary_hints(self._router.call)

    async def _wait_for_retired(self, segmenter: SegmenterLike) -> None:
        self._retiring = [s for s in self._retiring if not s.done.done()]
        waiting = [s.listened for s in self._retiring if s.segmenter is segmenter]
        if waiting:
            await asyncio.wait(waiting)

    def feed_pcm(self, session_id: str, data: bytes) -> None:
        session = self._session
        if self._recorder_factory is not None or not session or session.id != session_id or session.state != "recording":
            raise RpcError(INVALID_PARAMS, "No open audio stream")
        self._on_frames(session, np.frombuffer(data, dtype="<i2").astype(np.float32) / 32768)

    def _on_frames(self, session: _Session, frames: np.ndarray) -> None:
        frames = np.asarray(frames, dtype=np.float32)
        now = self._clock()
        with session.lock:
            session.last_frame_at = now
            if session.closed or session.fatal or frames.size == 0:
                return
            session.received += frames.size
            loudness = self._rms(frames)
            session.peak = max(session.peak, loudness)
            heard: bool | None = None
            if session.told_muted is None and session.received >= SAMPLE_RATE * MUTED_SECONDS:
                session.told_muted = session.peak < MUTED_PEAK
                heard = False if session.told_muted else None
            elif session.told_muted and loudness >= MUTED_PEAK:
                session.told_muted = False
                heard = True
            send_level = session.levels_on and now - session.last_level_at >= self._level_interval
            if send_level:
                session.last_level_at = now
        session.queue.put(frames)
        if heard is not None:
            self._call_on_loop(session, self._tell_sound, session, heard)
        if send_level:
            self._call_on_loop(
                session,
                self._router.notify,
                _LEVEL_METHOD,
                {"session_id": session.id, "level": self._rms_level(frames)},
            )

    @staticmethod
    def _call_on_loop(session: _Session, fn: Callable[..., Any], *args: Any) -> None:
        try:
            session.loop.call_soon_threadsafe(fn, *args)
        except RuntimeError:
            pass

    def _run(self, session: _Session, work: Callable[[_Session], None]) -> None:
        try:
            work(session)
        except BaseException as exc:
            logger.exception("A dictation thread failed")
            error = exc if isinstance(exc, Exception) else RuntimeError(str(exc))
            self._fail_for_good(session, error)
        finally:
            with session.lock:
                session.threads_left -= 1
                last = session.threads_left == 0
            if last:
                self._call_on_loop(session, self._settle, session.done)

    @staticmethod
    def _settle(future: asyncio.Future[None]) -> None:
        if not future.done():
            future.set_result(None)

    def _fail_for_good(self, session: _Session, error: Exception) -> None:
        session.fail(error, fatal=True)
        self._call_on_loop(session, self._tell_silence, session)

    def _listen(self, session: _Session) -> None:
        end: object = _CANCEL
        try:
            while True:
                item = session.queue.get()
                if item is _FLUSH or item is _CANCEL:
                    end = item
                    break
                if session.cancelled or session.fatal:
                    continue
                self._feed(session, item)
            self._finish(session, transcribe=end is _FLUSH)
        finally:
            session.segments.put(end)
            self._call_on_loop(session, self._settle, session.listened)

    def _feed(self, session: _Session, frames: np.ndarray) -> None:
        assert session.segmenter is not None
        session.fed_any = True
        try:
            segments = session.segmenter.accept(frames)
        except Exception as exc:
            logger.exception("The voice activity detector failed")
            self._fail_for_good(session, exc)
            return
        if session.purpose == "voice_chat" and self._on_voice_activity:
            speech = session.segmenter.speech_seconds
            silence = session.segmenter.silence_seconds
            active = getattr(session.segmenter, "speech_active", speech > 0 and silence == 0)
            if active and not session.voice_started:
                session.voice_started = True
                self._call_on_loop(session, self._on_voice_activity, session.id, "speech")
            if session.voice_started and silence >= 0.8 and not session.voice_paused:
                session.voice_paused = True
                self._call_on_loop(session, self._on_voice_activity, session.id, "pause")
        with session.lock:
            session.found += len(segments)
        for segment in segments:
            session.segments.put(segment)

    def _tell_silence(self, session: _Session) -> None:
        if (
            session.silence_told_at is not None
            or session.state != "recording"
            or session.cancelled
            or self._session is not session
        ):
            return
        session.silence_told_at = self._clock()
        logger.warning("The dictation can hear nothing more: it ends")
        if session.purpose == "voice_chat" and self._on_voice_activity:
            self._on_voice_activity(session.id, "failed")
        else:
            self._router.notify(_SILENCE_METHOD, {"session_id": session.id})

    def _tell_sound(self, session: _Session, heard: bool) -> None:
        if (session.state not in ("starting", "recording") or session.cancelled or self._session is not session
                or session.purpose == "voice_chat"):
            return
        if not heard:
            logger.info("The microphone gives no sound")
        self._router.notify(_SOUND_METHOD, {"session_id": session.id, "heard": heard})

    def _finish(self, session: _Session, *, transcribe: bool) -> None:
        assert session.segmenter is not None
        try:
            rest = session.segmenter.flush()
        except Exception as exc:
            logger.exception("The voice activity detector failed")
            session.fail(exc, fatal=True)
            return
        if transcribe:
            with session.lock:
                session.found += len(rest)
                session.flushed = True
            self._report_progress(session)
            for segment in rest:
                session.segments.put((segment, True))

    def _transcribe_all(self, session: _Session) -> None:
        pending: dict[int, tuple[np.ndarray, float, int]] = {}
        while not session.cancelled:
            deadline = min((due for _, due, _ in pending.values()), default=None)
            timeout = None if deadline is None else max(0.0, deadline - time.monotonic())
            if timeout == 0 and session.state != "stopping":
                index = min(pending, key=lambda i: pending[i][1])
                audio, _, attempts = pending[index]
                if self._transcribe(session, audio, index):
                    del pending[index]
                    self._segment_done(session)
                else:
                    pending[index] = (audio, time.monotonic() + min(30, 2 ** min(attempts, 5)), attempts + 1)
                continue
            try:
                segment = session.segments.get(timeout=timeout if session.state != "stopping" else None)
            except queue.Empty:
                continue
            if segment is _CANCEL:
                return
            if segment is _FLUSH:
                for index, (audio, _, _) in sorted(pending.items()):
                    if session.cancelled:
                        return
                    self._transcribe(session, audio, index, final=True)
                    self._segment_done(session)
                return
            index = len(session.texts)
            session.texts.append("")
            segment, tail = segment if isinstance(segment, tuple) else (segment, False)
            if self._transcribe(session, segment, index, tail=tail):
                self._segment_done(session)
            elif not session.fatal:
                pending[index] = (segment, time.monotonic() + 1.0, 1)

    def _segment_done(self, session: _Session) -> None:
        with session.lock:
            session.finished += 1
        self._report_progress(session)

    def _report_progress(self, session: _Session) -> None:
        with session.lock:
            if not session.reporting:
                return
            counts = self._counts(session)
            self._call_on_loop(session, self._send_progress, session, "transcribing", *counts)

    @staticmethod
    def _counts(session: _Session) -> tuple[int, int, float]:
        total = session.found + (0 if session.flushed else 1)
        return session.finished, total, session.received / SAMPLE_RATE

    def _send_progress(
        self, session: _Session, stage: str, done: int, total: int, audio_seconds: float
    ) -> None:
        if session.recorder is None or session.cancelled or session.last_progress == (stage, done, total):
            return
        session.last_progress = (stage, done, total)
        self._router.notify(
            _PROGRESS_METHOD,
            {
                "session_id": session.id,
                "stage": stage,
                "done": done,
                "total": total,
                "audio_seconds": audio_seconds,
            },
        )

    def _transcribe(
        self, session: _Session, segment: np.ndarray, index: int, *, final: bool = False,
        tail: bool = False,
    ) -> bool:
        if session.cancelled or session.fatal:
            return False
        if session.engine is None:
            try:
                session.engine = self._engine_provider()
            except Exception as exc:
                logger.exception("The speech-to-text engine is not available")
                self._fail_for_good(session, exc)
                return False
        try:
            method = "transcribe_final" if final else "transcribe_tail"
            transcribe = getattr(session.engine, method, None) if final or tail else None
            options = {"hints": session.hints}
            if session.purpose == "voice_chat":
                options["language"] = session.language
            text = (transcribe or session.engine.transcribe)(segment, **options)
        except Exception as exc:
            logger.warning("Dictation segment failed; %s (%s)",
                           "final attempt" if final else "audio retained for retry", type(exc).__name__)
            if final:
                session.fail(exc, fatal=False)
                session.missing += 1
                session.texts[index] = phrase(session.ui_language, "speech_missing")
            return False
        text = str(text).strip()
        if text and not session.cancelled:
            session.texts[index] = text
            used = getattr(session.engine, "last_used", None) or getattr(session.engine, "name", "")
            if used and used not in session.stt_used:
                session.stt_used.append(used)
        return True

    async def _watchdog(self, session: _Session) -> None:
        while session.state == "recording" and not session.cancelled:
            await asyncio.sleep(self._watch_interval)
            if session.state != "recording" or session.cancelled:
                return
            now = self._clock()
            told = session.silence_told_at
            if told is not None and now - told >= LOST_SESSION_SECONDS:
                logger.warning(
                    "The dictation session %r is lost: the app was told to stop it and %g s later "
                    "it has had no stop or cancel; cancelling it and closing the microphone",
                    session.id,
                    now - told,
                )
                session.watch_busy = True
                try:
                    await self._cancel_session(session)
                finally:
                    session.watch_busy = False
                return
            with session.lock:
                last_frame_at = session.last_frame_at
            if not session.stalled and now - last_frame_at >= self._stall_seconds:
                logger.warning(
                    "No audio from the microphone for %g s: taking it as gone and closing it",
                    self._stall_seconds,
                )
                session.stalled = True
                self._tell_sound(session, False)
                session.watch_busy = True
                try:
                    await self._close_recorder(session)
                finally:
                    session.watch_busy = False

    async def _stop_watchdog(self, session: _Session) -> None:
        watch = session.watch
        if watch is None or watch.done() or watch is asyncio.current_task():
            return
        if not session.watch_busy:
            watch.cancel()
        await asyncio.wait([watch])

    async def _stop(self, params: dict) -> dict:
        session_id = _session_id(params)
        target_app = _target_app(params)
        recipient = _recipient(params)
        session = self._session
        if session is None or session.id != session_id or session.state == "stopping":
            raise RpcError(NOT_FOUND, f"There is no dictation session {session_id!r} to stop")
        if session.state == "starting":
            await session.ready.wait()
            if self._session is not session or session.state != "recording":
                raise RpcError(NOT_FOUND, f"The dictation session {session_id!r} did not start")
        requested = time.perf_counter()
        session.state = "stopping"
        try:
            await self._stop_watchdog(session)
            with session.lock:
                session.levels_on = False
                session.reporting = True
                counts = self._counts(session)
            self._send_progress(session, "transcribing", *counts)
            await self._close_recorder(session)
            with session.lock:
                session.closed = True
            self._tell_listener(session, _FLUSH)
            await asyncio.wait([session.done])
        except BaseException:
            self._abandon(session)
            raise
        stt_ms = round((time.perf_counter() - requested) * 1000)
        self._end(session)
        if session.cancelled:
            raise RpcError(NOT_FOUND, f"The dictation session {session_id!r} was cancelled")

        assert session.segmenter is not None
        mic_failed = session.recorder is not None and (session.recorder.error is not None or session.stalled)
        text = join_segments(session.texts)
        cut_short = session.failure is not None
        if session.failure is not None and (
            not text or session.missing == session.found
            or (cut_short and session.purpose in (PURPOSE_AGENT, "voice_chat"))
        ):
            raise _failure_as_error(session.failure)
        speech = float(session.segmenter.speech_seconds) if session.fed_any else 0.0
        if speech < MIN_SPEECH_SECONDS or not text:
            if mic_failed:
                reason = session.recorder.error or "no sound for %g s" % self._stall_seconds
                raise RpcError(NO_MICROPHONE, f"The microphone stopped working: {reason}")
            with session.lock:
                received, peak = session.received, session.peak
            silent = received > 0 and peak < SILENT_PEAK
            if silent:
                logger.info(
                    "The microphone picked up no sound: the loudest block was %.1e (RMS)", peak
                )
            if session.purpose == PURPOSE_AGENT:
                return self._agent_result("", session, speech, silent=silent)
            return {
                "id": None,
                "text": "",
                "raw_text": "",
                "cleaned": False,
                "fallback_reason": "empty",
                "llm_ms": 0,
                "audio_seconds": speech,
                "stt_ms": stt_ms,
                "silent": silent,
            }
        if session.purpose == "voice_chat":
            if mic_failed:
                raise RpcError(NO_MICROPHONE, "The microphone stopped working")
            return self._agent_result(text, session, speech, silent=False)
        if mic_failed:
            logger.warning("The microphone stopped during the recording; using what was captured")
        with session.lock:
            done, total = session.finished, session.found
        self._send_progress(session, "cleaning", done, total, speech)
        self._cleaning[session.id] = session
        try:
            result = await self._router.call(
                "brain.finalize_dictation",
                {
                    "raw_text": text,
                    "audio_seconds": speech,
                    "stt_ms": stt_ms,
                    "target_app": {**session.recipient, **recipient}.get("target_name") if session.purpose == PURPOSE_AGENT else target_app,
                    **({"purpose": PURPOSE_AGENT} if session.purpose == PURPOSE_AGENT else {}),
                    **({key: value for key, value in {**session.recipient, **recipient}.items() if key == "member_id"}
                       if session.purpose == PURPOSE_AGENT else {}),
                    "stt": "+".join(session.stt_used) or None,
                    "session_id": session.id,
                    "incomplete": cut_short,
                    "ui_language": session.ui_language,
                },
            )
        except Exception:
            if session.purpose != PURPOSE_AGENT:
                raise
            result = await self._agent_transcript(session, text, speech)
        finally:
            self._cleaning.pop(session.id, None)
        if session.cancelled:
            raise RpcError(NOT_FOUND, f"The dictation session {session_id!r} was cancelled")
        if session.purpose == PURPOSE_AGENT:
            return self._agent_result(result["text"], session, speech, silent=False)
        return {
            **result,
            "audio_seconds": speech,
            "stt_ms": stt_ms,
            "silent": False,
            "incomplete": cut_short,
            **({"ui_language": session.ui_language} if cut_short else {}),
        }

    async def _agent_transcript(self, session: _Session, text: str, speech: float) -> dict:
        try:
            result = await self._router.call("brain.normalize_transcript", {"raw_text": text})
            normalized = result["text"]
            if not isinstance(normalized, str):
                raise TypeError("the normalized transcript is not text")
        except Exception as exc:
            logger.warning(
                "Could not normalize the assistant's transcript; using it as heard: %s",
                type(exc).__name__,
            )
            normalized = text
        if session.cancelled:
            raise RpcError(NOT_FOUND, f"The dictation session {session.id!r} was cancelled")
        return self._agent_result(normalized, session, speech, silent=False)

    @staticmethod
    def _agent_result(text: str, session: _Session, speech: float, *, silent: bool) -> dict:
        return {
            "purpose": PURPOSE_AGENT,
            "text": text,
            "stt": "+".join(session.stt_used),
            "audio_seconds": speech,
            "silent": silent,
        }

    async def _cancel(self, params: dict) -> dict:
        session_id = None if params.get("session_id") is None else _session_id(params)
        session = self._session
        if session is not None and (session_id is None or session.id == session_id):
            await self._cancel_session(session)
        elif session_id is not None and session_id in self._cleaning:
            await self._cancel_cleaning(self._cleaning[session_id])
        return {}

    async def _cancel_cleaning(self, session: _Session) -> None:
        session.cancelled = True
        try:
            await self._router.call("brain.cancel_dictation", {"session_id": session.id})
        except RpcError as exc:
            logger.warning("Could not tell the brain that a dictation was cancelled: %s", exc)

    async def _cancel_session(self, session: _Session) -> None:
        session.cancelled = True
        if session.state == "starting":
            await session.ready.wait()
            return
        if session.state == "recording":
            session.state = "stopping"
        try:
            await self._stop_watchdog(session)
            with session.lock:
                session.levels_on = False
            await self._close_recorder(session)
        except BaseException:
            self._abandon(session)
            raise
        with session.lock:
            session.closed = True
        self._tell_listener(session, _CANCEL)
        if session.listener is not None and session not in self._retiring:
            self._retiring.append(session)
        self._end(session)

    async def _close_recorder(self, session: _Session) -> None:
        async with session.close_lock:
            if session.recorder is None or not session.recorder_open:
                return
            await asyncio.to_thread(self._stop_recorder, session.recorder)
            session.recorder_open = False

    @staticmethod
    def _stop_recorder(recorder: Recorder) -> None:
        try:
            recorder.stop()
        except Exception:
            logger.exception("The microphone did not stop cleanly")

    def _tell_listener(self, session: _Session, signal: object) -> None:
        if session.listener is not None and not session.listener_told:
            session.listener_told = True
            session.queue.put(signal)

    def _end(self, session: _Session) -> None:
        session.state = "ended"
        if self._session is not session:
            return
        self._session = None
        if self._on_idle is not None:
            try:
                self._on_idle()
            except Exception:
                logger.exception("on_idle failed")

    async def _tear_down(self, session: _Session) -> None:
        session.cancelled = True
        await self._close_recorder(session)
        with session.lock:
            session.closed = True
        self._tell_listener(session, _CANCEL)
        self._end(session)

    def _abandon(self, session: _Session) -> None:
        session.cancelled = True
        with session.lock:
            session.closed = True
            session.levels_on = False
        if session.watch is not None and not session.watch_busy:
            session.watch.cancel()
        if session.recorder is not None and session.recorder_open:
            session.recorder_open = False
            session.loop.run_in_executor(None, self._stop_recorder, session.recorder)
        self._tell_listener(session, _CANCEL)
        if session.listener is not None and session not in self._retiring:
            self._retiring.append(session)
        self._end(session)
