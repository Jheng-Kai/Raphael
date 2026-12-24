from __future__ import annotations

import asyncio
import base64
import concurrent.futures
import functools
import gc
import json
import logging
import re
import shutil
import threading
import time
from collections.abc import Awaitable, Callable, Sequence
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import keyring

from . import __version__, keychain, paths
from .agent.device import DeviceActions, NullActions, system_actions
from .agent.gate import ToolGate
from .agent.safety import SafetyGuard, SafetyJudge, SafetyRules
from .agent.service import AgentService
from .agent.tools import Tools
from .background.service import BackgroundService
from .background.tasks import FINAL_STATES
from .members.service import MembersService
from .members.rooms import RoomsService
from .computer.bridge import ShellBridge
from .agent.drafts import EmailDrafts
from .agent.permissions import PermissionCards
from .computer.handback import HandbackCards
from .computer.run import ComputerRuns
from .brain import textnorm
from .brain.db import connect
from .memory.service import MemoryService
from .brain.openrouter import (
    ChatToolCall,
    ChatTurn,
    Completion,
    Decision,
    KeyInfo,
    OpenRouterClient,
    OpenRouterError,
    TextCompletion,
    ToolPlan,
)
from .brain.secrets import CredentialKeyStore, KeyStore, MemoryKeyStore
from .brain.providers.registry import ProviderRegistry, ProviderRouter
from .brain.service import Brain
from .brain.settings import SettingsStore
from .brain.windows import use_catalog
from .device.models import LOCAL_STT_MODELS, REGISTRY, ModelDownloadError, ModelManager, local_model
from .integrations.service import IntegrationsService
from .connectors.cards import ConnectorCards
from .connectors.secret_cards import SecretCards
from .connectors.service import ConnectorsService
from .integrations.vault import CredentialVault, MemoryVault, SecretVault
from .messaging.config import MessagingStore
from .messaging.service import MessagingService
from .messaging.words import plain_replies, words
from .protocol import (
    BUSY,
    INTERNAL_ERROR,
    NOT_CONFIGURED,
    NO_LOCAL_MODEL,
    NO_MICROPHONE,
    PROTOCOL_VERSION,
    RpcError,
    invalid_params,
)
from .router import Router
from .desktop_zone import DesktopZone
from .services.attachments import Attachment
from .services.attachment_store import AttachmentStore
from .services.hub import ServiceHub, offline_transport
from .services.keys import ServiceKeys, credential_keys, memory_keys

logger = logging.getLogger(__name__)


class _DownloadCancelled(Exception):
    pass


VAD_MODEL = "silero-vad"
ENGINE_MODEL = "qwen3-asr"
APP_MODELS = (VAD_MODEL, ENGINE_MODEL)

DICTATION_SEGMENT_SECONDS = 10.0
CLOUD_SEGMENT_SECONDS = 30.0
STT_THREADS = 4
DELETE_TRIES = 3
DELETE_RETRY_S = 0.2
LEVEL_HZ = 30.0
PROGRESS_INTERVAL_S = 0.1
CONNECTING = frozenset({"integrations.connect", "connectors.connect", "connectors.google.connect"})
SHUTDOWN_PATIENCE_S = 3.0
STARTUP_GRACE_S = 8

_FAKE_KEY = "fake-llm-key"
_TRANSCRIPT_OPEN, _TRANSCRIPT_CLOSE = "<transcript>\n", "\n</transcript>"
_QUESTION = re.compile(r"<question>\n(.*?)\n</question>", re.DOTALL)


_DELEGATE_MARK = "[delegate]"
_SCRIPT_TOPICS = ("alpha", "beta")


def _scripted_delegate(text: str) -> bool:
    return text.lstrip().startswith(_DELEGATE_MARK)


_READ_FILES = "Use read_attachment by index"


def _found(searches: list[str]) -> set[str]:
    names = set()
    for line in (line for search in searches for line in search.splitlines()):
        if line.startswith("{"):
            try:
                names.add(json.loads(line)["name"])
            except (ValueError, KeyError, TypeError):
                continue
    return names


class EchoClient:
    def __init__(self) -> None:
        self.warmed_up = False
        self.closed = False

    async def complete_json(
        self,
        *,
        model: str,
        fallbacks: list[str],
        system: str,
        user: str,
        schema: dict,
        schema_name: str,
        timeout_s: float,
        max_tokens: int,
        reasoning_effort: str = "none",
    ) -> Completion:
        from .native_journeys import record_model_request
        record_model_request(model, reasoning_effort)
        data: dict
        if schema_name == "raphael_route":
            data = {
                "route": "chat",
                "command": "none",
                "needs_weather": False,
                "needs_search": False,
                "needs_time": False,
                "app": "",
            }
        elif schema_name == "raphael_reply":
            question = _QUESTION.search(user)
            data = {"prefix": "", "text": question.group(1) if question else "", "detail": ""}
        elif schema_name == "raphael_app":
            data = {"app": ""}
        elif schema_name == "raphael_summary":
            data = {"summary": "(the fake LLM keeps no summary)"}
        elif schema_name == "raphael_skill_review":
            from .native_journeys import native_skill_review
            data = native_skill_review(user)
        elif schema_name == "dictionary_words":
            from .native_journeys import native_learn_review
            data = native_learn_review(user)
        elif schema_name == "raphael_memory":
            data = {"actions": []}
        else:
            text = user
            if text.startswith(_TRANSCRIPT_OPEN) and text.endswith(_TRANSCRIPT_CLOSE):
                text = text[len(_TRANSCRIPT_OPEN) : len(text) - len(_TRANSCRIPT_CLOSE)]
            data = {"text": text}
        return Completion(
            data=data,
            model="fake/echo",
            cost_usd=0.0,
            prompt_tokens=0,
            completion_tokens=0,
            latency_ms=0,
        )

    async def decide(self, **kwargs: Any) -> Decision:
        state = kwargs.get("state")
        spoken = state.get("utterance", "") if isinstance(state, dict) else ""
        route = "delegate" if _scripted_delegate(spoken) else "chat"
        answers = {
            "route": {"type": "choice", "choice": route, "confidence": 0.99},
            "command": {"type": "choice", "choice": "none", "confidence": 0.99},
            "needs_weather": {"type": "noul", "noul": 0.0},
            "needs_search": {"type": "noul", "noul": 0.0},
            "needs_time": {"type": "noul", "noul": 0.0},
        }
        return Decision(answers=answers, cost_usd=0.0, latency_ms=0)

    async def plan_tools(self, **kwargs: Any) -> ToolPlan:
        return ToolPlan(
            calls=[], model="fake/echo", cost_usd=0.0, prompt_tokens=0, completion_tokens=0,
            latency_ms=0,
        )  # fmt: skip

    async def chat_tools(self, *, messages: list[dict], tools: list[dict], **kwargs: Any) -> ChatTurn:
        from .native_journeys import record_model_request
        from .native_journeys import native_think, wait_for_native_cancel
        await wait_for_native_cancel(messages)
        await native_think(messages)
        record_model_request(kwargs.get("model"), kwargs.get("reasoning_effort", "none"))
        offered = {tool["function"]["name"] for tool in tools}
        seen = sum(1 for message in messages if message.get("role") == "tool")
        task = " ".join(
            str(message.get("content")) for message in messages if message.get("role") == "user"
        )

        def calling(name: str, arguments: dict) -> ChatTurn:
            raw = json.dumps(arguments)
            call = ChatToolCall(id=f"call_{seen}", name=name, arguments=arguments, raw_arguments=raw)
            return ChatTurn("", [call], "fake/echo", 0.0, 0, 0, 0)

        from .native_journeys import native_enabled
        if native_enabled(True) and "[native-typing:" in task:
            parts = [f"離線回覆 {index}：工作仍在進行，這則訊息透過一般歷史紀錄與回覆節奏送達。" for index in range(4)]
            return ChatTurn(json.dumps({"text": "\n\n".join(parts), "messages": parts}), [], "fake/echo", 0.0, 0, 0, 0)

        from .native_journeys import native_consult, native_connect, native_diagnosis, native_memory, native_skills, native_computer, native_steering
        diagnosis = native_computer(messages, offered, seen) or native_skills(messages, offered, seen) or native_memory(messages, offered, seen) or native_diagnosis(messages, offered, seen) or native_steering(messages, offered, seen)
        if diagnosis is not None:
            name, value = diagnosis
            if name == "reply":
                return ChatTurn(json.dumps({"text": value}), [], "fake/echo", 0.0, 0, 0, 0)
            return calling(name, value)
        connect = native_connect(messages, offered, seen)
        if connect is not None:
            return calling(*connect)
        consult = native_consult(messages, offered, seen)
        if consult is not None:
            return calling("ask_member", consult)

        if "routine_create" in offered and seen == 0:
            from .services.urls import urls_in
            if "read_attachment" in offered and _READ_FILES in task:
                return calling("read_attachment", {"index": 1})
            addresses = urls_in(task)
            if addresses:
                return calling("web_read", {"url": addresses[0]})

        answers = [str(message.get("content")) for message in messages if message.get("role") == "tool"]
        searches = [answer for answer in answers if 'tool="find_tools"' in answer]
        results = len(answers) - len(searches)
        reachable = sorted(offered | _found(searches))
        look = next((name for name in reachable if name.endswith("__look")), None)
        slow = next((name for name in reachable if name.endswith("__slow")), None)
        if (look is None and slow is None and not searches and "find_tools" in offered
                and _DELEGATE_MARK in task and ("look" in task or "slow" in task)):
            return calling("find_tools", {"query": "look slow"})

        def using(name: str, arguments: dict) -> ChatTurn:
            return calling(name, arguments) if name in offered else calling("use_tool", {"name": name, "arguments": arguments})

        if slow is not None and "slow" in task and results == 0:
            return using(slow, {})
        if look is not None and results < len(_SCRIPT_TOPICS):
            return using(look, {"topic": _SCRIPT_TOPICS[results]})
        if look is None and "local_time" in offered and results == 0:
            return calling("local_time", {})
        report = {"prefix": "告", "text": f"The scripted task saw {results} results.", "detail": ""}
        return ChatTurn(json.dumps(report), [], "fake/echo", 0.0, 0, 0, 0)

    async def chat_text(self, **kwargs: Any) -> TextCompletion:
        return TextCompletion(
            text="(the fake LLM does not search the web)",
            model="fake/echo",
            cost_usd=0.0,
            prompt_tokens=0,
            completion_tokens=0,
            latency_ms=0,
            sources=[],
        )

    async def transcribe(self, **kwargs: Any) -> Any:
        raise OpenRouterError(0, "bad_request", "The fake LLM does not transcribe")

    async def models(self, timeout_s: float = 5.0) -> list[dict]:
        raise OpenRouterError(0, "network", "The fake LLM has no model list")

    async def key_info(self, key: str | None = None, timeout_s: float = 5.0) -> KeyInfo:
        return KeyInfo(
            label="fake",
            limit=None,
            limit_remaining=None,
            limit_reset=None,
            usage_daily=0.0,
            usage_monthly=0.0,
        )

    def warm_up(self) -> None:
        self.warmed_up = True

    async def aclose(self) -> None:
        self.closed = True


class _SharedSegmenter:
    def __init__(self, speech: SpeechModels) -> None:
        self._speech = speech
        self.max_segment_s: float | None = None

    def for_dictation(self, max_segment_s: float) -> _SharedSegmenter:
        self.max_segment_s = max_segment_s
        return self

    def accept(self, frames: Any) -> list:
        segmenter = self._speech.segmenter()
        if self.max_segment_s is not None:
            segmenter.set_max_segment_s(self.max_segment_s)
        return segmenter.accept(frames)

    def flush(self) -> list:
        segmenter = self._speech.built_segmenter()
        return [] if segmenter is None else segmenter.flush()

    @property
    def speech_seconds(self) -> float:
        segmenter = self._speech.built_segmenter()
        return 0.0 if segmenter is None else segmenter.speech_seconds

    @property
    def silence_seconds(self) -> float:
        segmenter = self._speech.built_segmenter()
        return 0.0 if segmenter is None else segmenter.silence_seconds


class SpeechModels:
    def __init__(
        self,
        manager: ModelManager,
        *,
        make_segmenter: Callable[[Path], Any],
        make_engine: Callable[[str], Any],
        engine_name: str | None = ENGINE_MODEL,
    ) -> None:
        self._manager = manager
        self._make_segmenter = make_segmenter
        self._make_engine = make_engine
        self._engine_name = engine_name
        self._engine_built_for: str | None = None
        self._cond = threading.Condition()
        self._loading = False
        self._closed = False
        self._loaded: dict[str, Any] = {VAD_MODEL: None, ENGINE_MODEL: None}
        self._failures: dict[str, Exception] = {}
        self.dictation_segmenter = _SharedSegmenter(self)

    def load_pending(self) -> None:
        with self._cond:
            while self._loading:
                self._cond.wait()
            if self._closed:
                return
            self._loading = True
        try:
            self._load(VAD_MODEL, self._build_segmenter)
            self._load_engine()
        finally:
            with self._cond:
                self._loading = False
                self._cond.notify_all()

    @property
    def engine_name(self) -> str | None:
        return self._engine_name

    @property
    def loaded_engine_name(self) -> str | None:
        return self._engine_built_for

    def select_engine(self, name: str | None) -> None:
        with self._cond:
            self._engine_name = name

    def unload_engine(self) -> None:
        with self._cond:
            while self._loading:
                self._cond.wait()
            self._loaded[ENGINE_MODEL] = None
            self._engine_built_for = None
            self._failures.pop(ENGINE_MODEL, None)
        gc.collect()

    def _build_segmenter(self) -> Any:
        path = self._manager.dir(VAD_MODEL) / REGISTRY[VAD_MODEL].files[0]
        return self._make_segmenter(path)

    def _load_engine(self) -> None:
        name = self._engine_name
        if name is None:
            with self._cond:
                self._loaded[ENGINE_MODEL] = None
                self._engine_built_for = None
            return
        if self._engine_built_for == name or not self._manager.is_ready(name):
            return
        began = time.perf_counter()
        try:
            engine = self._make_engine(name)
        except Exception as exc:
            logger.exception("The speech model %s could not be loaded", name)
            self._failures[ENGINE_MODEL] = exc
            return
        with self._cond:
            if self._closed:
                return
            self._loaded[ENGINE_MODEL] = engine
            self._engine_built_for = name
            self._failures.pop(ENGINE_MODEL, None)
            self._cond.notify_all()
        logger.info("Speech model %s loaded in %.1f s", name, time.perf_counter() - began)

    def _load(self, name: str, build: Callable[[], Any]) -> None:
        if self._loaded[name] is not None or not self._manager.is_ready(name):
            return
        began = time.perf_counter()
        try:
            model = build()
        except Exception as exc:
            logger.exception("The speech model %s could not be loaded", name)
            self._failures[name] = exc
            return
        with self._cond:
            if self._closed:
                return
            self._loaded[name] = model
            self._failures.pop(name, None)
            self._cond.notify_all()
        logger.info("Speech model %s loaded in %.1f s", name, time.perf_counter() - began)

    def built_segmenter(self) -> Any:
        return self._loaded[VAD_MODEL]

    def segmenter(self) -> Any:
        return self._get(VAD_MODEL)

    def engine(self) -> Any:
        return self._get(ENGINE_MODEL)

    def _get(self, name: str) -> Any:
        if name == ENGINE_MODEL and self._engine_name is None:
            raise RpcError(NO_LOCAL_MODEL, "There is no local speech model")
        with self._cond:
            while self._loaded[name] is None and self._loading:
                self._cond.wait()
        if self._loaded[name] is None:
            self.load_pending()
        model = self._loaded[name]
        if model is not None:
            return model
        failure = self._failures.get(name)
        if failure is not None:
            raise failure
        if name == ENGINE_MODEL and self._engine_name is None:
            raise RpcError(NO_LOCAL_MODEL, "There is no local speech model")
        missing = self._engine_name if name == ENGINE_MODEL else name
        raise FileNotFoundError(f"The speech model {missing} is not downloaded")

    def require_models(self, engine_needed: bool = True) -> None:
        wanted = [(VAD_MODEL, VAD_MODEL)]
        if engine_needed and self._engine_name is not None:
            wanted.append((ENGINE_MODEL, self._engine_name))
        missing = [
            name
            for slot, name in wanted
            if self._loaded[slot] is None and not self._manager.is_ready(name)
        ]
        if missing:
            raise RpcError(
                NOT_CONFIGURED, f"The speech models are not downloaded: {', '.join(missing)}"
            )

    def close(self) -> None:
        with self._cond:
            self._closed = True
            self._loaded = dict.fromkeys(self._loaded)
            self._engine_built_for = None
            self._cond.notify_all()


class _Run:
    def __init__(self) -> None:
        self.recorder: Any = None
        self.active = True
        self.lock = threading.Lock()
        self.last_sent = -float("inf")


class LevelMonitor:
    def __init__(
        self,
        router: Router,
        *,
        make_recorder: Callable[[Callable[[Any], None]], Any],
        level_of: Callable[[Any], float],
        no_microphone: type[Exception],
        hz: float = LEVEL_HZ,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._router = router
        self._make_recorder = make_recorder
        self._level_of = level_of
        self._no_microphone = no_microphone
        self._interval = 1.0 / hz
        self._clock = clock
        self._lock = asyncio.Lock()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._wanted = False
        self._suspended = False
        self._run: _Run | None = None

    async def set_on(self, on: bool) -> None:
        async with self._lock:
            self._wanted = on
            if on:
                await self._open(strict=True)
            else:
                await self._close()

    async def suspend(self) -> None:
        async with self._lock:
            self._suspended = True
            await self._close()

    async def resume(self, may_resume: Callable[[], bool] | None = None) -> None:
        async with self._lock:
            if may_resume is not None and not may_resume():
                return
            self._suspended = False
            if self._wanted:
                await self._open(strict=False)

    async def restart(self) -> None:
        async with self._lock:
            await self._close()
            if self._wanted:
                await self._open(strict=False)

    async def aclose(self) -> None:
        async with self._lock:
            self._wanted = False
            await self._close()

    async def _open(self, *, strict: bool) -> None:
        if self._run is not None or self._suspended:
            return
        self._loop = asyncio.get_running_loop()
        run = _Run()
        run.recorder = self._make_recorder(lambda frames: self._on_frames(run, frames))
        try:
            await asyncio.to_thread(run.recorder.start)
        except self._no_microphone as exc:
            run.active = False
            if strict:
                self._wanted = False
                raise RpcError(NO_MICROPHONE, str(exc) or "There is no microphone") from exc
            logger.warning("The level meter could not open the microphone: %s", exc)
            return
        self._run = run

    async def _close(self) -> None:
        run, self._run = self._run, None
        if run is None:
            return
        run.active = False
        await asyncio.to_thread(run.recorder.stop)

    def _on_frames(self, run: _Run, frames: Any) -> None:
        if not run.active:
            return
        now = self._clock()
        with run.lock:
            if now - run.last_sent < self._interval:
                return
            run.last_sent = now
        level = self._level_of(frames)
        loop = self._loop
        if loop is not None:
            try:
                loop.call_soon_threadsafe(self._send, run, level)
            except RuntimeError:
                pass

    def _send(self, run: _Run, level: float) -> None:
        if run.active:
            self._router.notify("audio.level", {"session_id": None, "level": level})


def _import_kit() -> SimpleNamespace:
    from .device import audio, dictation, stt, vad

    return SimpleNamespace(
        DictationService=dictation.DictationService,
        MicRecorder=audio.MicRecorder,
        WavRecorder=audio.WavRecorder,
        NoMicrophoneError=audio.NoMicrophoneError,
        rms_level=audio.rms_level,
        list_input_devices=audio.list_input_devices,
        current_input_devices=audio.current_input_devices,
        automatic_device_name=audio.automatic_device_name,
        Segmenter=vad.Segmenter,
        create_engine=stt.create_engine,
    )


async def _messaging_answer(app: "App", reply: dict, language: str) -> str:
    if reply.get("status") == "confirm":
        question = reply["confirm"]
        await app.call("agent.confirm", {"id": question["id"], "approved": False})
        return f"{question['text']}\n{words(language, 'confirm')}"
    from .messaging.core import Answer
    redelivered = bool(reply.get("redelivered"))
    if reply.get("status") == "duplicate":
        return Answer("", redelivered=True)
    from .services.artifacts import turn_files
    from .answer_forms import forms_plain_text
    shown = [m for m in (reply.get("messages") or []) if isinstance(m, str) and m.strip()]
    parts = [forms_plain_text(m) for m in plain_replies(shown or [reply.get("text", "")])]
    if reply.get("status") == "done" and type(reply.get("turn_id")) is int:
        from .messaging.words import question_text
        questions = getattr(app.background, "owner_questions", None)
        waiting = [q for q in questions.for_turn(reply["turn_id"]) if q["state"] == "asked" and q["kind"] == "ask_owner"] if questions is not None else []
        if waiting:
            written = question_text(language, waiting[0])
            parts = [*parts[:-1], written] if parts and parts[-1].strip() == waiting[0]["question"] else [*parts, written]
    turn = reply["turn_id"] if reply.get("status") == "done" and type(reply.get("turn_id")) is int else None
    return Answer("\n\n".join(parts), list(turn_files(app.agent._history, reply.get("turn_id", 0), app.attachment_store)), parts, turn, redelivered)


class App(Router):
    def __init__(
        self,
        *,
        data_dir: Path,
        models_dir: Path | None = None,
        fake_audio: Path | None = None,
        fake_llm: bool = False,
        manager: ModelManager | None = None,
        load_kit: Callable[[], Any] | None = None,
        agent_actions: DeviceActions | None = None,
        memory_dir: Path | None = None,
        model_client: Any | None = None,
        agent_tool_observer: Callable[..., None] | None = None,
        agent_model_observer: Callable[..., None] | None = None,
    ) -> None:
        super().__init__()
        self._fake_audio = fake_audio
        self._load_kit = _import_kit if load_kit is None else load_kit
        paths.owner_only_directory(data_dir)
        if manager is None:
            from .native_journeys import OfflineModelManager, native_enabled

            manager_type = OfflineModelManager if native_enabled(fake_llm) else ModelManager
            manager = manager_type(paths.models_dir(data_dir) if models_dir is None else models_dir)
        self.manager = manager

        began = time.perf_counter()
        from .agent.history_index import EventIndexRepair
        database = paths.db_path(data_dir)
        self._conn = connect(database, reconcile_spend=True)
        self._event_index = EventIndexRepair(database)
        logger.info("Startup phase=database elapsed_ms=%.1f", (time.perf_counter() - began) * 1000)
        began = time.perf_counter()
        try:
            keychain.DOOR.seal(Path(data_dir) / "secrets.bin")
            self._locked_file: Path | None = None
            keychain.DOOR.on_key_missing = self._keychain_key_missing
            self.keys: KeyStore
            self.client: Any
            self.vault: SecretVault
            service_keys: ServiceKeys
            if fake_llm:
                self.keys = MemoryKeyStore()
                self.keys.set(_FAKE_KEY)
                self.client = model_client if model_client is not None else EchoClient()
                self.vault = MemoryVault()
                service_keys = memory_keys()
            else:
                self.keys = CredentialKeyStore()
                self.client = OpenRouterClient(self.keys.get, model_catalog=lambda: self.brain.known_models())
                self.vault = CredentialVault()
                service_keys = credential_keys()
            provider_keys: dict[str, MemoryKeyStore] = {}
            self.providers = ProviderRegistry(
                self._conn, self.client, self.keys,
                credential=(lambda pid: provider_keys.setdefault(pid, MemoryKeyStore())) if fake_llm else None,
                openrouter_catalog=lambda: self.brain.known_models(),
                transport=offline_transport() if fake_llm else None,
            )
            self.client = ProviderRouter(self.providers, self.client)
            from .agent.owner_language import configured_language
            self.brain = Brain(self._conn, self.client, self.keys, providers=self.providers,
                               ui_language=lambda: configured_language(data_dir))
        except BaseException:
            keychain.DOOR.on_key_missing = lambda path: None
            keychain.DOOR.seal(None)
            self._conn.close()
            raise
        self.brain.register(self)
        use_catalog(self.brain.known_models)
        self.providers.register(self)
        keychain.DOOR.on_refused = lambda: self.notify("keychain.refused", {})

        async def keychain_ask_again(params: dict) -> dict:
            keychain.DOOR.ask_again()
            return {"refused": keychain.DOOR.refused}
        self.register("keychain.ask_again", keychain_ask_again)
        self.attachment_store = AttachmentStore(data_dir, self._conn)
        self.attachment_store.register(self)
        from .services.speech_output import SpeechOutput

        async def offline_speech(*args):
            raise TimeoutError

        def speech_key(provider, *, check_only=False):
            stored = service_keys.has(provider) if check_only else service_keys.get(provider)
            if stored:
                return stored
            if provider == "openai":
                return self.providers.openai_api_key(check_only=check_only)
            if provider == "gemini":
                return self.providers.official_api_key("google", check_only=check_only)
            return None

        self.speech_output = SpeechOutput(
            self.attachment_store, SettingsStore(self._conn), lambda: configured_language(data_dir),
            key=speech_key, has_key=lambda provider: speech_key(provider, check_only=True),
            has_service_key=service_keys.has,
            http=lambda: self.services._client(), edge=offline_speech if fake_llm else None,
        )
        self.register("speech.say", self.speech_output.say)
        self.register("speech.voices", self.speech_output.list_voices)
        self.register("speech.models", self.speech_output.list_models)
        self.register("speech.test", self.speech_output.test_provider)
        self.services = ServiceHub(
            self._conn,
            self.client,
            service_keys,
            models=self.brain.known_models,
            transcribe=self._transcribe_from_messaging,
            transport=offline_transport() if fake_llm else None,
            openrouter_ready=lambda: self.brain._has_key_or_none() is True,
            speech_output=self.speech_output,
        )
        self.services.register(self)
        if agent_actions is None:
            agent_actions = NullActions() if fake_llm else system_actions()
        self.integrations = IntegrationsService(self._conn, data_dir, self.vault, notify=self.notify)
        self.integrations.register(self)
        from .native_journeys import GmailJourneyVault, gmail_enabled, catalog_enabled

        native_gmail = gmail_enabled(fake_llm) or catalog_enabled(fake_llm)
        self.connectors = ConnectorsService(
            data_dir, GmailJourneyVault() if native_gmail else self.vault, self.integrations,
            transport=offline_transport() if fake_llm and not native_gmail else None,
        )
        self.connectors.register(self)
        self.cards = ConnectorCards(self._conn, self, self.connectors, notify=self._agent_notice)
        self.cards.register(self)
        self.secret_cards = SecretCards(self._conn, self.integrations, notify=self._agent_notice)
        from .computer.vault_entries import VaultEntries
        self.login_vault = VaultEntries(self.vault, conn=self._conn)
        self.login_vault.register(self)
        self.secret_cards.logins = self.login_vault
        self.secret_cards.register(self)
        self.safety_rules = SafetyRules(self._conn)
        self.safety_rules.register(self)
        from .computer.vm import LocalVm, SHARED as VM_SHARED
        from .computer.vm_tools import VmTools

        import os
        from .native_journeys import native_enabled
        native_computers = not fake_llm or (native_enabled(fake_llm) and os.environ.get("RAPHAEL_TEST_NATIVE_COMPUTER") == "1")
        self.vm = LocalVm(data_dir, settings=SettingsStore(self._conn), conn=self._conn, machine_dir=paths.machine_dir(data_dir),
                          enabled=native_computers)
        from .computer.viewer import DesktopViewer
        self.desktop_viewer = DesktopViewer(self.vm, member_exists=lambda member: member == 0 or self._conn.execute("SELECT 1 FROM members WHERE id=?", (member,)).fetchone() is not None,
                                            copy_to_owner=getattr(agent_actions, "copy_to_clipboard", None),
                                            stored_path=lambda key: self.attachment_store.owned_path(key, owner_approved=True))
        self.desktop_viewer.register(self)
        self.tool_hub = VmTools(self.integrations, self.vm, attachments=self.attachment_store, conn=self._conn)
        self.tool_hub.logins = self.login_vault
        from .computer.local_tools import LocalTools
        self.vm_tools = self.tool_hub
        if native_computers:
            from .computer.host_computer import HostComputerTools
            from .computer.vm_tools import BROWSER_OPEN
            self.vm_tools.host_computer = HostComputerTools(self.vm, self._conn, BROWSER_OPEN, attachments=self.attachment_store)
        self.tool_hub = LocalTools(self.tool_hub, self._conn, enabled=not fake_llm or os.environ.get("RAPHAEL_TEST_NATIVE_LOCAL") == "1")
        local_tools = self.tool_hub
        local_tools.owner_files.member_folders = self.vm.local_folders
        if self.brain:
            self.brain.member_folders = self.vm.local_folders
            self.brain.project_folders_changed = self.vm.refresh_mounts_soon
        from .services.generation import Generation
        from .services.generation_tools import GenerationTools
        from .services.fetch import PageFetcher
        from .services.attachments import MAX_FILE_BYTES
        from .agent.cli.images import CodexImages
        from .agent.cli.discovery import CliBrains
        self.generation = Generation(self.providers, self.attachment_store,
            subscription_images=CodexImages(brains=CliBrains(commands={}) if fake_llm else None, settings=self.providers.settings),
            fetcher=PageFetcher(media=True, media_types=("image/png", "image/jpeg", "image/webp", "video/mp4"), max_bytes=MAX_FILE_BYTES, max_seconds=120,
                                transport=offline_transport() if fake_llm else None))
        self.tool_hub = GenerationTools(self.tool_hub, self.generation, self._conn,
                                        speech=self.speech_output)
        self.gate = ToolGate(
            self.tool_hub,
            conn=self._conn,
            safety=SafetyGuard(self.safety_rules, SafetyJudge(lambda: self.memory)),
        )
        def shared_work_file(key, arguments):
            host = self.vm_tools.host_computer
            return local_tools.shared_owner_file(key, arguments) or (host is not None and host.work_file(key, arguments))
        self.gate.data_floor.work_file = shared_work_file
        self.gate.data_floor.work_place = local_tools.own_place
        self.zone = DesktopZone()
        self.background = BackgroundService(
            self._conn,
            self.client,
            self.gate,
            Tools(self.client, services=self.services, rendered_read=self.vm_tools.rendered_read),
            notify=self._worker_notice,
            model_observer=agent_model_observer,
            zone=self.zone,
        )
        self.background.register(self)
        self.computer_bridge = ShellBridge(self.notify)
        self.computer_bridge.register(self)
        self.computer = ComputerRuns(self.computer_bridge)
        self.permissions = PermissionCards(self._conn, self.computer, notify=self._agent_notice)
        self.permissions.register(self)
        self.drafts = EmailDrafts(self._conn, self.integrations, self.gate, notify=self._agent_notice)
        self.drafts.register(self)
        self.handbacks = HandbackCards(self._conn, self.computer, notify=self._agent_notice, permissions=self.permissions)
        self.handbacks.register(self)
        memory_root = paths.memory_dir(data_dir) if memory_dir is None else memory_dir
        paths.owner_only_directory(memory_root)
        from .members import raphael_files
        raphael_files.adopt(self._conn, root=memory_root.parent, data_dir=Path(data_dir), vault=self.vault, vm=self.vm)
        self.memory = MemoryService(self._conn, memory_root, self.client, self.keys, notify=self.notify,
                                    event_index=self._event_index)
        self.memory.register(self)
        self.background.use_memory(self.memory)
        self.members = MembersService(
            self._conn,
            memory_root.parent,
            background=self.background,
            memory=self.memory,
            language=lambda: self.agent.language,
            notify=self.notify,
            connections=self.integrations.connections,
            vault=self.vault,
            default_answer_model=self.providers.starting_answer_model,
            homes_later=True,
        )
        self.vm.library = self.members.capabilities.library_folder()
        self.members.capabilities.guest_library = self.vm_tools.library_path
        self.members.capabilities.withholding = self.login_vault.withholding
        if self.vm_tools.host_computer is not None:
            self.vm_tools.host_computer.cards = self.handbacks
            host = self.vm_tools.host_computer
            self.desktop_viewer.active_transport = self.vm_tools.active_transport
            self.desktop_viewer.host_browser = host.browser
            self.desktop_viewer.handbacks = self.handbacks
            self.handbacks.release_browser = self.desktop_viewer.finish_browser_card
            self.vm.host_work_busy = lambda: bool(host.active or host.browser.downloads or host.browser.transfers)
        self.members.use_event_tools(self.gate)
        self.members.register(self)
        from .computer.teaching import Teaching
        self.desktop_viewer.teaching = Teaching(self.desktop_viewer, self.members, self.memory)
        self.desktop_viewer.teaching.register(self)
        self.rooms = RoomsService(self._conn, members=self.members, background=self.background,
                                  notify=self.notify, transcribe=self._transcribe_room,
                                  attachment_store=self.attachment_store)
        self.rooms.register(self)
        self.rooms.summaries.summarize = self.memory.summarize_room
        self.memory.member_exists = self.members.member_exists
        self.agent = AgentService(
            self._conn,
            self.client,
            self.keys,
            actions=agent_actions,
            plugins=self.tool_hub,
            models=self.brain.known_models,
            gate=self.gate,
            background=self.background,
            notify=self._agent_notice,
            computer=self.computer,
            memory=self.memory,
            event_index=self._event_index,
            services=self.services,
            attachment_store=self.attachment_store,
            team=self.members,
            tool_observer=agent_tool_observer,
            model_observer=agent_model_observer,
            cards=self.cards,
            secret_cards=self.secret_cards,
            handbacks=self.handbacks,
            permissions=self.permissions,
            drafts=self.drafts,
            owner_language=lambda: configured_language(data_dir),
        )
        for tools in (self.agent._tools, self.background._tools):
            tools.withholding = self.login_vault.withholding
        self.agent.register(self)
        self.desktop_viewer.problem_note = self.agent.computer_view_problem
        self.register("integrations.card_close", self.agent.close_waiting_card)
        self.rooms.turn_view = lambda turn: self.agent._turn_views([turn])[0]
        from .native_journeys import bot_homes_brain
        native_brain = bot_homes_brain(fake_llm, data_dir)
        if native_brain is not None:
            self.agent._cli_brains = native_brain
            self.memory._cli_brains = native_brain
        from .agent.cli.records import CliRecords
        brains = self.agent._cli_brains
        brains.members = self.memory.homes.root / "members"
        self.providers.cli_brains = brains
        self.members.cli_brains = brains
        self.cli_records = None if fake_llm else CliRecords(self._conn, brains.home, data_dir, members=brains.members,
                                                            claude_folder=brains._claude_folder())
        if self.cli_records is not None:
            self.cli_records.gather()
        def computer_scope_busy(scope):
            if scope[0] == "task":
                task = self.background.task(scope[1])
                return task is not None and task.state in ("running", "waiting")
            if scope[0] == "turn":
                return self.agent.computer_scope_busy(*scope[1:])
            return scope[0] == "async" and not scope[1].done()
        self.vm_tools.scope_busy = computer_scope_busy
        self.vm.timezone = lambda: self.zone.name
        self.zone.changed = self.vm.refresh_timezone
        self.members.timezone_seen = self.zone.note
        self.agent.member_folders = self.background.member_folders = self.members.member_folders = self.vm.local_folders
        self.background.use_team(self.members, self.agent.team_tool)
        self.background.use_owner_tools(self.agent.background_owner_tool)
        self.background.use_attachment_store(self.attachment_store)
        self.background.owner_questions.on_cancel = self.agent.cancel_owner_card
        self.agent.sync_owner_cards()
        self.background.use_cli(self.agent._cli_brains, self.agent.quotas.record)
        self.members.add_waiting_source(self.background.waiting_member_cards)
        self.members.add_waiting_source(self.handbacks.store.waiting)
        from .proactive.service import ProactiveService
        self.proactive = ProactiveService(
            self._conn, history=self.agent._history, background=self.background, members=self.members,
            settings=SettingsStore(self._conn), notify=self.notify,
            language=lambda: self.agent.language, call=self.call)
        self.proactive.register(self)
        self.agent.proactive = self.background.proactive = self.cards.proactive = self.proactive
        self.members.routine_text = self.proactive.routine_text
        self.members.routine_held = self.proactive.routine_held
        self.members.routine_silent = self.proactive.routine_silent
        self.members.add_waiting_source(self.proactive.waiting_cards)
        self.handbacks.needs_owner = self.members.needs_input
        self.background.use_member_names(self.members.name_of)
        self.desktop_viewer.task_artifact = self.background.artifact_path
        def panel_workspaces(member):
            own, team = self.vm.local_folders(member)
            target = self.vm.target(member)
            return [("workspace", own if target.remote else target.workspace), ("team", team)]
        self.members.panel_workspaces = panel_workspaces
        def project_mount(member):
            target = self.vm.mounted_target(self.vm.target(member))
            work = self.vm.guest_work_folder(target, member)
            return work if work != self.vm.guest_workspace(target) else None
        self.members.project_mount = project_mount
        def evidence_folders(member):
            from .folders import work_folder
            own, team = self.vm.local_folders(member)
            target = self.vm.target(member)
            project = work_folder(self.vm.settings, member, self.vm.local_folders)
            return list(dict.fromkeys([*([] if target.remote else [target.workspace]), own, team, project]))
        self.background.use_workspaces(evidence_folders)
        self.vm_tools.names = self.members.name_of
        self.members.computer_data = self.vm.data
        self.messaging = MessagingService(
            MessagingStore(data_dir),
            self.vault,
            ask=self._ask_from_messaging,
            stop=self._stop_from_messaging,
            transcribe=self._transcribe_from_messaging,
            language=lambda: self.agent.language,
            receipts=self.agent.channel_receipts,
            recall=self._stored_answer,
            redelivery=self._redelivery,
            members=lambda: {0: self.members.name_of(0) or "Raphael", **{
                member.id: member.name for member in self.members.store.members() if member.id not in self.members.deleting}},
        )
        self.agent.report_platform_reply = self._report_platform_reply
        self.agent.setup_facts = self._setup_facts
        from .messaging.cards import MessagingCards
        self.messaging.cards = MessagingCards(self._conn, self.messaging, self._agent_notice)
        self.secret_cards.messaging = self.messaging
        self.register("messaging.pairing.answer", self.messaging.cards.answer)
        self.messaging.register(self)
        self.members.remove_messaging = self.messaging.remove_member
        from .computer.vm import GUEST as VM_GUEST
        from .messaging.links import LinkedFiles

        def computer_folders(member):
            if self.vm.remote:
                return {}
            target = self.vm.target(member)
            return {VM_GUEST: target.workspace, VM_SHARED: target.shared}
        self.messaging.linked_files = LinkedFiles(
            folders=computer_folders, home=VM_GUEST.rsplit("/", 1)[0], attachments=self.attachment_store,
            turn=self.agent._history.get,
            page=self.agent.pages.file_at)

        self._speech = SpeechModels(
            self.manager, make_segmenter=self._make_segmenter, make_engine=self._make_engine
        )
        self._inner = Router()
        self._kit: concurrent.futures.Future[Any] = concurrent.futures.Future()
        self._service: concurrent.futures.Future[Any] = concurrent.futures.Future()
        self._monitor: LevelMonitor | None = None
        self._starts = 0
        self._dictation_requests = 0
        self._meter_tasks: set[asyncio.Task[None]] = set()
        self._device_name: str | None = None
        self._stt_engine = "local"
        self._local_download: str | None = None
        self._local_cancel = threading.Event()
        self._automatic_downloads: set[threading.Event] = set()
        self._models_lock = asyncio.Lock()
        self._stt_warned: set[str] = set()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._threads: list[threading.Thread] = []
        self._closing = threading.Event()
        self._closed = False
        self._startup_handle: asyncio.TimerHandle | None = None
        self._deferred_started = False
        self._shutdown_requested = asyncio.Event()

        methods = {
            "core.hello": self._hello,
            "core.shutdown": self._shutdown,
            "models.status": self._models_status,
            "models.ensure": self._models_ensure,
            "models.local": self._models_local,
            "models.local_use": self._models_local_use,
            "models.local_cancel": self._models_local_cancel,
            "models.local_delete": self._models_local_delete,
            "audio.devices": self._audio_devices,
            "audio.set_device": self._audio_set_device,
            "audio.monitor": self._audio_monitor,
            "dictation.start": functools.partial(self._dictation, "dictation.start"),
            "dictation.stop": functools.partial(self._dictation, "dictation.stop"),
            "dictation.cancel": functools.partial(self._dictation, "dictation.cancel"),
        }
        for method, handler in methods.items():
            self.register(method, handler)

        logger.info("Startup phase=services elapsed_ms=%.1f", (time.perf_counter() - began) * 1000)

    def start(self) -> None:
        if self._threads:
            return
        self._select_saved_engine()
        self._threads.append(self._event_index.start(self._closing.is_set))
        for target, name in ((self._prewarm, "prewarm"), (self._startup, "startup")):
            thread = threading.Thread(target=target, name=f"raphael-{name}", daemon=True)
            self._threads.append(thread)
            thread.start()

    def _keychain_key_missing(self, path: Path) -> None:
        if path != self._locked_file:
            self._locked_file = path
            self.notify("keychain.key_missing", {"path": str(path)})

    def _select_saved_engine(self) -> None:
        try:
            self._speech.select_engine(SettingsStore(self._conn).get("stt_local_model"))
        except Exception:
            logger.exception("Could not read the local speech model setting; using the default")

    def wait_for_libraries(self, timeout: float | None = None) -> None:
        done, _ = concurrent.futures.wait([self._kit], timeout)
        if not done:
            logger.error(
                "The speech libraries were not imported within %g s; serving without them for now "
                "(on Windows their import may now hang until stdin closes)",
                timeout,
            )

    @property
    def startup_running(self) -> bool:
        return any(thread.is_alive() for thread in self._threads)

    def _prewarm(self) -> None:
        began = time.perf_counter()
        try:
            textnorm.to_taiwan_traditional("软件")
            textnorm.to_simplified("軟體")
            textnorm.to_mainland("軟體")
        except Exception:
            logger.exception("Could not warm up OpenCC")
        try:
            self.client.warm_up()
        except Exception:
            logger.exception("Could not warm up the OpenRouter client")
        if isinstance(self.keys, CredentialKeyStore):
            try:
                keyring.get_keyring()
            except Exception:
                logger.exception("Could not find the keyring backend")
        logger.info(
            "Warmed up OpenCC, the OpenRouter client and the keyring in %.1f s",
            time.perf_counter() - began,
        )

    def _startup(self) -> None:
        began = time.perf_counter()
        try:
            self._start_speech_side(began)
        except BaseException as exc:
            for future in (self._kit, self._service):
                if not future.done():
                    future.set_exception(exc)
            if not isinstance(exc, Exception):
                raise
            logger.exception("The speech side could not be started")

    def _start_speech_side(self, began: float) -> None:
        kit = self._load_kit()
        self._kit.set_result(kit)
        logger.info("Speech libraries imported in %.1f s", time.perf_counter() - began)
        if self._closing.is_set():
            self._service.set_exception(RuntimeError("The core is closing"))
            return
        service = kit.DictationService(
            self,
            recorder_factory=self._new_recorder,
            segmenter_factory=self._dictation_segmenter,
            engine_provider=self._dictation_engine,
            on_idle=self._on_dictation_idle,
        )
        service.register(self._inner)
        self._service.set_result(service)
        logger.info("Dictation is ready %.1f s after start-up began", time.perf_counter() - began)
        if self._closing.is_set():
            return
        self._speech.load_pending()
        logger.info(
            "Speech models settled %.1f s after start-up began", time.perf_counter() - began
        )

    def _load_models_in_background(self) -> None:
        thread = threading.Thread(
            target=self._speech.load_pending, name="raphael-load-models", daemon=True
        )
        self._threads.append(thread)
        thread.start()

    async def aclose(self, patience: float = SHUTDOWN_PATIENCE_S) -> None:
        if self._closed:
            return
        self._closed = True
        keychain.DOOR.on_refused = lambda: None
        keychain.DOOR.on_key_missing = lambda path: None
        keychain.DOOR.seal(None)
        if self._startup_handle is not None:
            self._startup_handle.cancel()
            self._startup_handle = None
        self._closing.set()

        async def close_dictation() -> None:
            if self._service.done() and self._service.exception() is None:
                await self._service.result().aclose()

        async def close_meter() -> None:
            await self._meter_settled()
            if self._monitor is not None:
                await self._monitor.aclose()

        async def join_threads() -> None:
            await asyncio.to_thread(self._join_threads, patience)

        async def close_speech() -> None:
            self._speech.close()

        async def close_database() -> None:
            self._conn.close()

        async def close_records() -> None:
            if self.cli_records is not None:
                await self.cli_records.aclose()

        steps: list[tuple[str, Callable[[], Awaitable[None]]]] = [
            ("end room routing calls", self.rooms.aclose),
            ("cancel the dictation", close_dictation),
            ("close the level meter", close_meter),
            ("stop the account usage refresh", self.brain.aclose),
            ("end the messaging connections", self.messaging.aclose),
            ("stop making Raphael's built-in routines", self.proactive.aclose),
            ("stop the routines' scheduler", self.members.aclose),
            ("end the background tasks", self.background.aclose),
            ("stop the list of apps' renewal", self.connectors.aclose),
            ("end the connector cards' sign-ins", self.cards.aclose),
            ("end the secret cards' resumes", self.secret_cards.aclose),
            ("end the computer cards' runs", self.handbacks.aclose),
            ("end the assistant's requests", self.agent.aclose),
            ("end local command jobs", self.tool_hub.aclose),
            ("close the computers' driver connections", self.vm_tools.aclose),
            ("close desktop viewers", self.desktop_viewer.aclose),
            ("stop the computer idle monitor", self.vm.aclose),
            ("end the memory's background pass", self.memory.aclose),
            ("stop the sweep of the members' CLI records", close_records),
            ("close the services' HTTP client", self.services.aclose),
            ("close the HTTP client", self.client.aclose),
            ("wait for the start-up threads", join_threads),
            ("let go of the speech models", close_speech),
            ("close the database", close_database),
        ]
        interrupted: BaseException | None = None
        for what, step in steps:
            try:
                await step()
            except Exception:
                logger.exception("Closing the core: could not %s", what)
            except BaseException as exc:
                interrupted = interrupted or exc
        if interrupted is not None:
            raise interrupted

    def _join_threads(self, patience: float) -> None:
        deadline = time.monotonic() + patience
        for thread in self._threads:
            thread.join(max(0.0, deadline - time.monotonic()))
        if self.startup_running:
            logger.warning("Start-up is still loading; not waiting for it")

    def _make_segmenter(self, path: Path) -> Any:
        return self._kit.result().Segmenter(path, max_segment_s=DICTATION_SEGMENT_SECONDS)

    def _make_engine(self, name: str) -> Any:
        return self._kit.result().create_engine(name, self.manager, num_threads=STT_THREADS)

    def _dictation_segmenter(self) -> Any:
        cloud = self._stt_engine == "cloud"
        seconds = CLOUD_SEGMENT_SECONDS if cloud else DICTATION_SEGMENT_SECONDS
        return self._speech.dictation_segmenter.for_dictation(seconds)

    def _dictation_engine(self) -> Any:
        if self._stt_engine != "cloud":
            return self._speech.engine()
        from .device.cloud_stt import CloudSttEngine

        return CloudSttEngine(
            self._call_from_thread, fallback=self._fallback_engine, warned=self._stt_warned,
            race_local=(self._speech.engine_name is not None
                        and self.manager.is_ready(self._speech.engine_name)),
        )

    def _fallback_engine(self) -> Any:
        try:
            return self._speech.engine()
        except RpcError:
            raise
        except Exception as exc:
            raise RpcError(NO_LOCAL_MODEL, "There is no usable local speech model") from exc

    def _call_from_thread(self, method: str, params: dict, timeout: float) -> Any:
        loop = self._loop
        if loop is None:
            raise RuntimeError("No event loop to call the brain on")
        future = asyncio.run_coroutine_threadsafe(self.call(method, params), loop)
        try:
            return future.result(timeout)
        except BaseException:
            future.cancel()
            raise

    async def _read_stt_engine(self) -> None:
        self._loop = asyncio.get_running_loop()
        try:
            settings = (await self.call("settings.get", {}))["settings"]
            engine = settings.get("stt_engine")
            self._follow_local_model(settings.get("stt_local_model"))
        except Exception as exc:
            logger.warning(
                "Could not read the speech-to-text setting; using the local one: %s", exc
            )
            engine = "local"
        self._stt_engine = engine if engine in ("cloud", "local") else "local"

    def _follow_local_model(self, name: Any) -> None:
        if name is None:
            if self._speech.engine_name is not None:
                self._speech.select_engine(None)
                self._load_models_in_background()
            return
        if not isinstance(name, str) or name == self._speech.engine_name:
            return
        if name in REGISTRY and self.manager.is_ready(name):
            self._speech.select_engine(name)
            self._load_models_in_background()

    def _new_recorder(self, on_frames: Callable[[Any], None]) -> Any:
        kit = self._kit.result()
        if self._fake_audio is not None:
            return kit.WavRecorder(on_frames, self._fake_audio, realtime=True)
        return kit.MicRecorder(on_frames, self._device_name)

    @staticmethod
    async def _wait_for(future: concurrent.futures.Future) -> Any:
        if future.done():
            return future.result()
        return await asyncio.shield(asyncio.wrap_future(future))

    async def _ask_from_messaging(
        self,
        session_id: str,
        text: str,
        language: str,
        source: str,
        /,
        *,
        attachments: Sequence[Attachment] = (),
        message: str | None = None,
    ) -> str:
        params: dict[str, Any] = {
            "session_id": session_id,
            "text": text,
            "ui_language": language,
            "source": source,
        }
        if message is not None:
            params["channel_message"] = message
        from .messaging.core import session_target
        target = session_target(session_id)
        if session_id.startswith("member:") and target is None:
            raise invalid_params("invalid member messaging session")
        if target is not None and target[0]:
            member = target[0]
            if not self.members.member_exists(member) or member in self.members.deleting:
                raise invalid_params("there is no such member")
            params["member_id"] = member
            params["conversation_id"] = self.agent.conversations.main(member)
        if attachments:
            params["attachments"] = [
                {"name": a.name, "mime": a.mime, "data": base64.b64encode(a.data).decode("ascii")}
                for a in attachments
            ]
        reply = await self.call("agent.ask", params)
        return await _messaging_answer(self, reply, language)

    async def _report_platform_reply(self, session, language, reply, member=None):
        answer = await _messaging_answer(self, reply, language)
        await self.messaging.report(session, getattr(answer, "parts", answer), files=getattr(answer, "files", ()),
                                    member=member, turn=getattr(answer, "turn", None))

    async def _redelivery(self, key, language):
        reply = self.agent.redelivered(key)
        return None if reply is None else await _messaging_answer(self, reply, language)

    async def _stored_answer(self, turn_id, language):
        reply = self.agent.stored_reply(turn_id)
        return None if reply is None else await _messaging_answer(self, reply, language)

    async def _transcribe_room(self, audio: bytes, language: str) -> str:
        return await self._transcribe_from_messaging(audio, language, cleanup=True)

    async def _transcribe_from_messaging(self, audio: bytes, language: str, *, cleanup: bool = False) -> str:
        from .device.dictation import dictionary_hints
        from .messaging import voice

        await self._read_stt_engine()
        hints = await dictionary_hints(self.call)
        cloud = self._stt_engine == "cloud"

        def hear() -> str:
            engine = self._dictation_engine()
            path = self.manager.dir(VAD_MODEL) / REGISTRY[VAD_MODEL].files[0]
            seconds = CLOUD_SEGMENT_SECONDS if cloud else DICTATION_SEGMENT_SECONDS
            segmenter = self._kit.result().Segmenter(path, max_segment_s=seconds)
            return voice.transcribe_voice(audio, engine, segmenter, hints)

        heard = await asyncio.to_thread(hear)
        if not heard.strip():
            return ""
        if cleanup:
            import io
            import wave

            try:
                with wave.open(io.BytesIO(audio)) as clip:
                    seconds = clip.getnframes() / clip.getframerate()
            except (wave.Error, EOFError):
                seconds = 0
            try:
                result = await self.call("brain.finalize_dictation", {
                    "raw_text": heard, "audio_seconds": seconds, "stt_ms": 0,
                    "purpose": "agent", "target_app": None,
                })
                if isinstance(result.get("text"), str):
                    return result["text"]
            except Exception as exc:
                logger.warning("Could not finalize room speech: %s", type(exc).__name__)
        try:
            text = (await self.call("brain.normalize_transcript", {"raw_text": heard}))["text"]
            return text if isinstance(text, str) else heard
        except Exception as exc:
            logger.warning("Could not normalize a voice message: %s", type(exc).__name__)
            return heard

    async def _stop_from_messaging(self, session_id: str) -> bool:
        thinking = self.agent.stop_session(session_id)
        return await self.background.cancel_session(session_id) or thinking

    def _agent_notice(self, method: str, params: dict) -> None:
        if method == "agent.turn" and type(params.get("turn_id")) is int and not params.get("activity_only"):
            if hasattr(self, "agent"):
                asyncio.get_running_loop().call_soon(self.agent.sync_owner_cards)
            self.members.turn_arrived(params["turn_id"])
            self.rooms.turn_arrived(params["turn_id"])
            self._tell_proactive("look_soon", True)
        self.notify(method, params)

    async def call(self, method: str, params: dict | None = None) -> Any:
        if method == "members.reserve_update" and (params is None or isinstance(params, dict)):
            if (params or {}).get("release") is not True and (self._dictation_requests or not self._dictation_idle()):
                return {"reserved": False}
        result = await super().call(method, params)
        if method == "secrets.status" and self._locked_file:
            return {**result, "locked_file": str(self._locked_file)}
        if method in CONNECTING and result.get("connected") is True:
            self._tell_proactive("look_soon")
        return result

    def _tell_proactive(self, name: str, *arguments: object) -> None:
        proactive = getattr(self, "proactive", None)
        if proactive is None:
            return
        try:
            asyncio.get_running_loop().call_soon(getattr(proactive, name), *arguments)
        except RuntimeError:
            getattr(proactive, name)(*arguments)

    def _worker_notice(self, method: str, params: dict) -> None:
        self.notify(method, params)
        if method == "background.question" and params.get("state") == "waiting":
            if type(params.get("member_id")) is int:
                self.members.needs_input(params["member_id"])
            self._tell_chat_to_answer_here(params.get("task_id"))
            return
        if method == "worker.changed":
            self._tell_proactive("worker_changed", params.get("task_id"), params.get("state"))
        if method == "worker.changed" and params.get("state") in FINAL_STATES:
            ended = self.background.task(params["task_id"]) if type(params.get("task_id")) is int else None
            if ended is not None and ended.turn_id:
                self.members.turn_arrived(ended.turn_id)
                self.rooms.turn_arrived(ended.turn_id)
            if (ended is not None and ended.quiet and ended.member_id and ended.scope == "private"
                    and ended.routine_id is None and ended.report_room_id is None and ended.parent_task_id is None):
                method = "worker.report"
        if method != "worker.report" or type(params.get("task_id")) is not int:
            return
        task = self.background.task(params["task_id"])
        if task is None or not self.messaging.handles(task.session_id):
            return
        if task.report_text is None:
            return
        from .answer_forms import forms_plain_text
        shown = self.background.final_words(task.id) or [task.full_report]
        text = [part for part in map(forms_plain_text, plain_replies(shown)) if part.strip()]
        if not text:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        from .services.artifacts import turn_files
        from .messaging.core import session_target
        from .agent.receipts import channel_key
        files = list(turn_files(self.agent._history, task.turn_id or 0, self.attachment_store))
        options: dict[str, Any] = {"files": files} if files else {}
        chat = session_target(task.session_id)
        if chat is not None and type(task.member_id) is int and task.member_id != chat[0]:
            options["member"] = task.member_id
        turn = self.agent._history.get(task.turn_id) if task.turn_id else None
        reply = self.agent.stored_reply(turn.id) if turn is not None and turn.session_id == task.session_id else None
        if reply is not None:
            self.agent.channel_receipts.reopen(turn.id, channel_key(task.session_id, f"task:{task.id}"))
            sent = loop.create_task(self._report_platform_reply(task.session_id, self.agent.language, reply,
                                                                options.get("member")))
        else:
            if turn is not None:
                options["file_turn"] = turn.id
            sent = loop.create_task(self.messaging.report(task.session_id, text[0] if len(text) == 1 else text, **options))
        sent.add_done_callback(lambda t: t.cancelled() or t.exception())

    def _tell_chat_to_answer_here(self, task_id: object) -> None:
        if type(task_id) is not int:
            return
        task = self.background.task(task_id)
        if task is None or not self.messaging.handles(task.session_id):
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        text = words(task.language, "confirm")
        sent = loop.create_task(self.messaging.report(task.session_id, text))
        sent.add_done_callback(lambda t: t.cancelled() or t.exception())

    async def _hello(self, params: dict) -> dict:
        if not self._closed:
            self.vm.relocate_soon()
            self.messaging.start()
            self.agent.start()
            self.background.start()
            self.members.start_ingress()
            if self._startup_handle is None and not self._deferred_started:
                self._startup_handle = asyncio.get_running_loop().call_later(STARTUP_GRACE_S, self._start_deferred)
        return {"protocol": PROTOCOL_VERSION, "version": __version__}

    def _start_deferred(self) -> None:
        self._startup_handle = None
        if self._closed or self._deferred_started:
            return
        self._deferred_started = True
        starts = [self.vm.start_monitor, self.agent.prewarm, self.memory.start, self.members.start, self.rooms.start,
                  self.connectors.start_watch, self.proactive.start_routines]
        if self.cli_records is not None:
            starts.append(self.cli_records.start)
        for start in starts:
            try:
                start()
            except Exception:
                logger.exception("Could not start deferred service %s", start.__qualname__)

    async def _shutdown(self, params: dict) -> dict:
        await self.aclose()
        self._shutdown_requested.set()
        return {}

    async def wait_for_shutdown(self) -> None:
        await self._shutdown_requested.wait()

    async def _setup_facts(self) -> dict:
        from . import setup_facts
        return {"computer": await setup_facts.computer(self.vm),
                "dictation": setup_facts.dictation(self.agent._settings.get("stt_engine"), self._speech.engine_name,
                                                   self.manager.is_ready, VAD_MODEL),
                "programs": setup_facts.programs(),
                "services": self.services.setup_key_gaps()}

    async def _models_status(self, params: dict) -> dict:
        engine = self._speech.engine_name
        names = (VAD_MODEL,) if engine is None else (VAD_MODEL, engine)
        return {"models": [{"name": n, "ready": self.manager.is_ready(n)} for n in names]}

    def _progress_notifier(
        self,
        loop: asyncio.AbstractEventLoop,
        name: str,
        cancelled: threading.Event | None = None,
    ) -> Callable[[int, int], None]:
        sent_at = -float("inf")

        def progress(done: int, total: int) -> None:
            nonlocal sent_at
            if cancelled is not None and cancelled.is_set():
                raise _DownloadCancelled(name)
            now = time.monotonic()
            last = total > 0 and done >= total
            if not (last or now - sent_at >= PROGRESS_INTERVAL_S):
                return
            sent_at = now
            try:
                loop.call_soon_threadsafe(
                    self.notify, "models.progress", {"name": name, "done": done, "total": total}
                )
            except RuntimeError:
                pass

        return progress

    async def _models_ensure(self, params: dict) -> dict:
        if params.get("cancel") is True:
            for download in self._automatic_downloads:
                download.set()
            return {"ok": True}
        names = params.get("names")
        if not isinstance(names, list) or not all(isinstance(n, str) for n in names):
            raise invalid_params("names must be a list of model names")
        engine = self._speech.engine_name
        allowed = {VAD_MODEL} if engine is None else {VAD_MODEL, engine}
        unknown = [n for n in names if n not in allowed]
        if unknown:
            raise invalid_params(f"not a model the app downloads: {', '.join(unknown)}")
        loop = asyncio.get_running_loop()
        cancelled = threading.Event()

        def download() -> None:
            for name in names:
                if cancelled.is_set():
                    raise _DownloadCancelled(name)
                self.manager.ensure(name, self._progress_notifier(loop, name, cancelled))

        self._automatic_downloads.add(cancelled)
        try:
            await asyncio.to_thread(download)
        except _DownloadCancelled:
            return {"ok": False, "cancelled": True}
        finally:
            self._automatic_downloads.discard(cancelled)
        self._load_models_in_background()
        return {"ok": True}

    @staticmethod
    def _local_name(params: dict) -> str:
        name = params.get("name")
        if not isinstance(name, str):
            raise invalid_params("name must be a model name")
        try:
            return local_model(name).name
        except ValueError:
            raise invalid_params(f"not a model of the catalogue: {name}") from None

    async def _models_local(self, params: dict) -> dict:
        settings = (await self.call("settings.get", {}))["settings"]

        def read() -> list[dict]:
            return [
                {
                    "name": entry.name,
                    "title": entry.title,
                    "languages": list(entry.languages),
                    "note": entry.note,
                    "size": REGISTRY[entry.name].download_size,
                    "ready": self.manager.is_ready(entry.name),
                }
                for entry in LOCAL_STT_MODELS
            ]

        return {
            "models": await asyncio.to_thread(read),
            "active": settings["stt_local_model"],
            "fallback": None if settings["stt_engine"] == "local" else settings["stt_local_model"],
            "downloading": self._local_download,
        }

    async def _models_local_use(self, params: dict) -> dict:
        name = self._local_name(params)
        if self._local_download is not None:
            raise RpcError(BUSY, f"Another speech model is being downloaded: {self._local_download}")
        self._local_download = name
        self._local_cancel.clear()
        progress = self._progress_notifier(asyncio.get_running_loop(), name, self._local_cancel)
        try:
            await asyncio.to_thread(self.manager.ensure, name, progress)
        except _DownloadCancelled:
            logger.info("The download of %s was cancelled", name)
            return {"ok": False, "cancelled": True}
        except ModelDownloadError as exc:
            raise RpcError(INTERNAL_ERROR, str(exc)) from exc
        finally:
            self._local_download = None
        async with self._models_lock:
            if not self.manager.is_ready(name):
                raise RpcError(BUSY, f"{name} was removed meanwhile")
            await self.call("settings.set", {"key": "stt_local_model", "value": name})
            reply = await self.call("settings.set", {"key": "stt_engine", "value": "local"})
            self._speech.select_engine(name)
        self._load_models_in_background()
        return {"ok": True, "settings": reply["settings"]}

    async def _models_local_cancel(self, params: dict) -> dict:
        if self._local_download is None:
            return {"cancelled": False}
        self._local_cancel.set()
        return {"cancelled": True}

    async def _models_local_delete(self, params: dict) -> dict:
        async with self._models_lock:
            return await self._delete_local(params)

    async def _delete_local(self, params: dict) -> dict:
        name = self._local_name(params)
        if name == self._local_download:
            raise RpcError(BUSY, f"{name} is being downloaded")
        settings = (await self.call("settings.get", {}))["settings"]
        chosen = settings["stt_local_model"]
        retire = settings["stt_engine"] != "local" and name == chosen
        if not retire:
            in_use = {chosen, self._speech.engine_name, self._speech.loaded_engine_name}
            if name in in_use:
                raise RpcError(BUSY, f"{name} is in use")
        elif not self._dictation_idle():
            raise RpcError(BUSY, f"{name} is needed by the dictation")
        replacement: str | None = None
        if retire:
            replacement = next(
                (
                    entry.name
                    for entry in LOCAL_STT_MODELS
                    if entry.name != name and self.manager.is_ready(entry.name)
                ),
                None,
            )
            await self.call("settings.set", {"key": "stt_local_model", "value": replacement})
            self._speech.select_engine(replacement)
            await asyncio.to_thread(self._speech.unload_engine)

        def delete() -> bool:
            directory = self.manager.dir(name)
            if not directory.exists():
                return False
            for attempt in range(DELETE_TRIES):
                try:
                    shutil.rmtree(directory)
                    return True
                except PermissionError as exc:
                    if attempt == DELETE_TRIES - 1:
                        raise RpcError(INTERNAL_ERROR, f"Could not delete {name}: {exc}") from exc
                    time.sleep(DELETE_RETRY_S)
                except OSError as exc:
                    raise RpcError(INTERNAL_ERROR, f"Could not delete {name}: {exc}") from exc
            return True

        try:
            deleted = await asyncio.to_thread(delete)
        except BaseException:
            if retire and self.manager.is_ready(name):
                await self.call("settings.set", {"key": "stt_local_model", "value": name})
                self._speech.select_engine(name)
            raise
        finally:
            if retire:
                self._load_models_in_background()
        logger.info("Deleted the speech model %s", name)
        reply: dict[str, Any] = {"deleted": deleted}
        if retire:
            reply["fallback"] = replacement
        return reply

    async def _audio_devices(self, params: dict) -> dict:
        refresh = params.get("refresh", True)
        if type(refresh) is not bool:
            raise invalid_params("refresh must be true or false")
        kit = await self._wait_for(self._kit)
        if refresh:
            await self._meter("make way for reading the devices", lambda m: m.suspend())
            try:
                devices = await asyncio.to_thread(kit.list_input_devices)
            finally:
                await self._give_meter_back()
        else:
            devices = await asyncio.to_thread(kit.current_input_devices)
        automatic_device = await asyncio.to_thread(kit.automatic_device_name)
        return {
            "devices": [
                {"index": d.index, "name": d.name, "is_default": d.is_default} for d in devices
            ],
            "selected": self._device_name,
            "automatic_device": automatic_device,
        }

    async def _audio_set_device(self, params: dict) -> dict:
        name = params.get("name")
        if name is not None and not isinstance(name, str):
            raise invalid_params("name must be a string or null")
        name = name if name is not None and name.strip() else None
        changed = name != self._device_name
        self._device_name = name
        if changed and self._monitor is not None:
            await self._monitor.restart()
        return {}

    async def _audio_monitor(self, params: dict) -> dict:
        on = params.get("on")
        if type(on) is not bool:
            raise invalid_params("on must be true or false")
        if not on and self._monitor is None:
            return {}
        monitor = await self._get_monitor()
        await monitor.set_on(on)
        return {}

    async def _get_monitor(self) -> LevelMonitor:
        service = await self._wait_for(self._service)
        if self._monitor is None:
            kit = self._kit.result()
            self._monitor = LevelMonitor(
                self,
                make_recorder=self._new_recorder,
                level_of=kit.rms_level,
                no_microphone=kit.NoMicrophoneError,
            )
            if service.active:
                await self._monitor.suspend()
        return self._monitor

    async def _dictation(self, method: str, params: dict) -> Any:
        if method == "dictation.start" and not self.members.activity.turns_allowed.is_set():
            raise RpcError(BUSY, "An update is being installed")
        self._dictation_requests += 1
        try:
            return await self._run_dictation(method, params)
        finally:
            self._dictation_requests -= 1

    async def _run_dictation(self, method: str, params: dict) -> Any:
        service = await self._wait_for(self._service)
        if method != "dictation.start":
            try:
                return await self._inner.call(method, params)
            finally:
                await self._meter_settled()
        self._starts += 1
        try:
            await self._read_stt_engine()
            if self._stt_engine == "cloud":
                warm = getattr(self.client, "start_connection_warmup", None)
                if warm is not None:
                    warm()
            self._speech.require_models(engine_needed=self._stt_engine == "local")
            await self._meter("make way for the dictation", lambda m: m.suspend())
            return await self._inner.call(method, params)
        finally:
            self._starts -= 1
            await self._meter_settled()
            if not service.active:
                await self._give_meter_back()

    def _dictation_idle(self) -> bool:
        if self._starts:
            return False
        service = self._service
        return not (service.done() and service.exception() is None and service.result().active)

    def _on_dictation_idle(self) -> None:
        if self._monitor is None:
            return
        task = asyncio.get_running_loop().create_task(self._give_meter_back())
        self._meter_tasks.add(task)
        task.add_done_callback(self._meter_tasks.discard)

    async def _give_meter_back(self) -> None:
        await self._meter("take the microphone back", lambda m: m.resume(self._dictation_idle))

    async def _meter_settled(self) -> None:
        if self._meter_tasks:
            await asyncio.wait(list(self._meter_tasks))

    async def _meter(self, what: str, step: Callable[[LevelMonitor], Awaitable[None]]) -> None:
        if self._monitor is None:
            return
        try:
            await step(self._monitor)
        except Exception:
            logger.exception("The level meter could not %s", what)


def build_app(
    *, data_dir: Path | None = None, fake_audio: Path | None = None, fake_llm: bool = False,
) -> App:
    app = App(
        data_dir=paths.data_dir() if data_dir is None else Path(data_dir),
        models_dir=paths.models_dir() if data_dir is None else None,
        fake_audio=None if fake_audio is None else Path(fake_audio),
        fake_llm=fake_llm,
    )
    app.start()
    return app
