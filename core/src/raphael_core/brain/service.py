import asyncio
import contextlib
import hashlib
import logging
import sqlite3
import time
from collections.abc import Callable, Iterator
from dataclasses import asdict, dataclass, replace
from datetime import tzinfo
from typing import Any

from .. import keychain
from ..clock import wall_clock_ms
from ..languages import chinese_variant, language_groups
from ..protocol import INTERNAL_ERROR, RpcError, invalid_params
from ..router import Router
from .catalog import (
    IMAGE_INPUT,
    LLM,
    ROLE_OF_SETTING,
    CatalogEntry,
    Role,
    catalog_view,
    choice_problem,
    find,
)
from .cleanup import CleanedPart, CleanupResult, CleanupService, join_parts, split_for_cleanup
from .cloud_stt import CloudTranscriber
from .dictionary import DictionaryStore, Learned
from .history import HistoryItem, HistoryStore
from .learn_review import LearnReviewer, changed_window
from .openrouter import KeyInfo, OpenRouterError
from .providers.base import ModelProvider
from .pricing import PricingService, builtin_catalog
from .providers.registry import ProviderRegistry, ProviderRouter
from .secrets import KeyStore
from .settings import SettingsStore, checked
from .spend import SpendTracker
from .tidy import CHARS_PER_SECOND, MAX_TIDY_CHARS, TIDY_ADDENDUM
from .stats import StatsStore
from .usage import UsageAnalytics
from .textnorm import (
    apply_replacements,
    drop_final_full_stop,
    finish_cleaned_text,
    guard_cleanup_text,
    normalize_transcript,
    remove_stutters,
    respell_dictionary_words,
)

logger = logging.getLogger(__name__)

HISTORY_DEFAULT_LIMIT = 50
HISTORY_MAX_LIMIT = 200
IMPORT_MAX = 5000
LEARN_MAX = 3
REVISION_MAX_CHARS = 20_000
KEY_CHECK_TIMEOUT_S = 10.0
KEY_USAGE_REFRESH_INTERVAL_MS = 60_000

_DAY_MS = 86_400_000
_MODEL_PROBLEMS = {
    "not_listed": "Setting {key!r} must be a model that OpenRouter lists",
}
_MISSING_CLEANUP = {"no_model", "no_key", "error:auth", "error:auth_expired", "error:chatgpt_scope", "error:missing"}
_MODEL_UNUSABLE = "Setting {key!r} must be a model it can use, and this one cannot: {reason}"
_SQLITE_MAX_INT = 2**63 - 1
_SPEND_DAYS = 30
PRUNE_INTERVAL_MS = _DAY_MS


def _required(params: dict, name: str) -> Any:
    if name not in params:
        raise invalid_params(f"{name} is required")
    return params[name]


def _str(params: dict, name: str) -> str:
    value = _required(params, name)
    if not isinstance(value, str):
        raise invalid_params(f"{name} must be a string")
    return value


def _opt_str(params: dict, name: str) -> str | None:
    value = params.get(name)
    if value is not None and not isinstance(value, str):
        raise invalid_params(f"{name} must be a string")
    return value


def _whole(value: Any, name: str) -> int:
    if type(value) is not int or not (-_SQLITE_MAX_INT - 1 <= value <= _SQLITE_MAX_INT):
        raise invalid_params(f"{name} must be a whole number")
    return value


def _int(params: dict, name: str) -> int:
    return _whole(_required(params, name), name)


def _opt_int(params: dict, name: str) -> int | None:
    value = params.get(name)
    return None if value is None else _whole(value, name)


def _non_negative(params: dict, name: str) -> float:
    value = _required(params, name)
    if type(value) not in (int, float) or value < 0:
        raise invalid_params(f"{name} must be a number, 0 or more")
    return value


def _milliseconds(params: dict, name: str) -> int:
    value = _non_negative(params, name)
    if value > _SQLITE_MAX_INT:
        raise invalid_params(f"{name} is too large")
    return round(value)


def _opt_strings(params: dict, name: str) -> list[str]:
    value = params.get(name)
    if value is None:
        return []
    if not isinstance(value, list) or not all(isinstance(text, str) for text in value):
        raise invalid_params(f"{name} must be a list of strings")
    return value


@contextlib.contextmanager
def _store_call() -> Iterator[None]:
    try:
        yield
    except KeyError as exc:
        raise invalid_params(f"unknown key {exc.args[0]!r}" if exc.args else "unknown key") from exc
    except (ValueError, TypeError) as exc:
        raise invalid_params(str(exc)) from exc


def _log_failure(what: str, error: OpenRouterError) -> None:
    logger.warning("%s: kind=%s status=%s", what, error.kind, error.status)


def _key_store_failure(exc: Exception, action: str) -> RpcError:
    logger.warning("The key store failed to %s the OpenRouter key: %s", action, type(exc).__name__)
    return RpcError(INTERNAL_ERROR, f"Could not {action} the OpenRouter key")


@dataclass
class _OpenRouterState:
    state: str = "unknown"
    latency_ms: int | None = None
    checked_at_ms: int | None = None
    error: str | None = None
    key: KeyInfo | None = None


class Brain:
    def __init__(
        self,
        conn: sqlite3.Connection,
        client: ModelProvider,
        keys: KeyStore,
        now_ms: Callable[[], int] = wall_clock_ms,
        *,
        key_check_timeout_s: float = KEY_CHECK_TIMEOUT_S,
        tz: tzinfo | None = None,
        providers: ProviderRegistry | None = None,
        ui_language: Callable[[], str | None] = lambda: None,
    ) -> None:
        self._conn = conn
        self._client = client
        self._providers = providers
        self._last_missing_cleanup = float("-inf")
        self._notify = lambda method, params: None
        self._notify_providers = lambda: None
        self._notify_settings = lambda: None
        self.project_folders_changed = lambda: None
        from .runs import RunAnalytics
        self._keys = keys
        self._now_ms = now_ms
        self._key_check_timeout_s = key_check_timeout_s
        self._openrouter = _OpenRouterState()
        self._key_identity: bytes | None = None
        self._key_generation = 0
        self._key_check_revision = 0
        self._key_checked_at_ms: int | None = None
        self._key_refresh_task: asyncio.Task[None] | None = None
        self._provider_refresh: asyncio.Task[None] | None = None
        self._closed = False
        self._cleaning: dict[str, bool] = {}
        self._pruned_at_ms: int | None = None
        self._history = HistoryStore(conn, tz=tz)
        self._dictionary = DictionaryStore(conn, now_ms)
        self._settings = SettingsStore(conn)
        self._spend = SpendTracker(conn, now_ms, tz)
        self._runs = RunAnalytics(conn, now_ms, providers, spend=self._spend, settings=self._settings)
        self._stats = StatsStore(conn, now_ms, tz)
        self._usage = UsageAnalytics(conn, now_ms, tz, providers, self._settings)
        self._pricing = PricingService(conn, client, now_ms)
        self._cleanup = CleanupService(
            client,
            self._settings,
            self._dictionary,
            self._spend,
            has_key=lambda: self._model_available("cleanup_model"),
            on_model_result=self._on_cleanup_result,
        )
        self._reviewer = LearnReviewer(
            client,
            self._settings,
            self._dictionary,
            self._spend,
            has_key=lambda: self._model_available("cleanup_model"),
        )
        self._stt = CloudTranscriber(client, self._settings, self._spend,
                                     has_key=lambda: self._model_available("stt_cloud_model"), ui_language=ui_language)
        self._prune_history()

    def known_models(self) -> list[CatalogEntry] | None:
        known = self._pricing.known()
        if self._providers and not self._providers.config("openrouter")["enabled"]:
            known = []
        extra = self._providers.catalog_entries() if self._providers else []
        if not extra:
            return known
        return [*(known if known is not None else builtin_catalog()), *extra]

    def _model_available(self, setting: str) -> bool:
        if isinstance(self._client, ProviderRouter):
            purpose = "stt" if setting == "stt_cloud_model" else setting.removesuffix("_model")
            return self._client.for_purpose(purpose).available(self._settings.get(setting))
        return self._has_key()

    async def aclose(self) -> None:
        self._closed = True
        task = self._key_refresh_task
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        renewal = self._provider_refresh
        if renewal is not None:
            renewal.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await renewal

    def register(self, router: Router) -> None:
        self._notify = router.notify
        self._notify_settings = lambda: router.notify("settings.changed", {})
        self._notify_action_mode = lambda: router.notify("action_mode.changed", {})
        if self._providers:
            self._notify_providers = lambda: router.notify("providers.changed", {})
        methods = {
            "brain.finalize_dictation": self._finalize_dictation,
            "brain.normalize_transcript": self._normalize_transcript,
            "brain.cancel_dictation": self._cancel_dictation,
            "dictation.tidy": self._dictation_tidy,
            "stt.transcribe": self._stt.transcribe,
            "history.list": self._history_list,
            "history.latest": self._history_latest,
            "history.delete": self._history_delete,
            "history.clear": self._history_clear,
            "dictionary.list": self._dictionary_list,
            "dictionary.add": self._dictionary_add,
            "dictionary.import": self._dictionary_import,
            "dictionary.delete": self._dictionary_delete,
            "dictionary.learn": self._dictionary_learn,
            "dictionary.undo": self._dictionary_undo,
            "folders.info": self._folder_info,
            "folders.switch_branch": self._switch_branch,
            "folders.member": self._member_folder,
            "settings.get": self._settings_get,
            "settings.set": self._settings_set,
            "languages.list": self._languages_list,
            "secrets.status": self._secrets_status,
            "secrets.set_openrouter_key": self._secrets_set_openrouter_key,
            "secrets.clear_openrouter_key": self._secrets_clear_openrouter_key,
            "status.get": self._status_get,
            "status.check_openrouter": self._status_check_openrouter,
            "models.catalog": self._models_catalog,
            "stats.summary": self._stats_summary,
            "usage.analytics": self._usage.read,
            "usage.context": self._usage.context,
            "usage.by_tool": self._usage.by_tool,
            "usage.runs": self._runs.read,
            "usage.export": self._runs.export,
        }
        for method, handler in methods.items():
            router.register(method, handler)

    async def _finalize_dictation(self, params: dict) -> dict:
        raw_text = _str(params, "raw_text")
        audio_seconds = _non_negative(params, "audio_seconds")
        stt_ms = _milliseconds(params, "stt_ms")
        target_app = _opt_str(params, "target_app")
        stt = _opt_str(params, "stt")
        session_id = _opt_str(params, "session_id")
        purpose = params.get("purpose", "dictation")
        if purpose not in ("dictation", "agent"):
            raise invalid_params("Unknown dictation purpose")
        incomplete = params.get("incomplete", False)
        if not isinstance(incomplete, bool):
            raise invalid_params("incomplete must be a boolean")
        if purpose == "agent":
            member = _opt_int(params, "member_id")
            if member is not None:
                if type(member) is not int or member < 0:
                    raise invalid_params("member_id must be a nonnegative integer")
                recipient = self._conn.execute("SELECT name FROM members WHERE id = ?", (member,)).fetchone() if member else None
                if member and recipient is None:
                    raise invalid_params("member_id must name an existing member")
                target_app = recipient[0] if member else "拉斐爾"
        self._prune_history_if_due()

        rules = self._dictionary.replacements()
        chinese = chinese_variant(self._settings.get("languages"))
        if incomplete:
            from ..agent.persona import DEFAULT_LANGUAGE, normalize_language, phrase

            language = _opt_str(params, "ui_language") or DEFAULT_LANGUAGE
            marker = phrase(normalize_language(language), "speech_missing")
            normalized = marker.join(
                normalize_transcript(piece, rules, chinese=chinese)
                for piece in raw_text.split(marker)
            )
        else:
            normalized = normalize_transcript(raw_text, rules, chinese=chinese)
        if not normalized.strip():
            return {
                "id": None,
                "text": "",
                "raw_text": "",
                "cleaned": False,
                "fallback_reason": "empty",
                "llm_ms": 0,
            }

        pieces = split_for_cleanup(raw_text)
        chunks = (
            [
                (normalize_transcript(piece, rules, chinese=chinese), apply_replacements(piece, rules))
                for piece in pieces
            ]
            if len(pieces) > 1
            else None
        )
        if session_id is not None:
            self._cleaning[session_id] = False
        try:
            if incomplete:
                result, chunks = await self._clean_incomplete_dictation(
                    raw_text, marker, rules, chinese, audio_seconds, target_app,
                    lambda: self._cleaning.get(session_id, False),
                )
            else:
                result = await self._cleanup.clean(
                    normalized,
                    audio_seconds=audio_seconds,
                    heard=apply_replacements(raw_text, rules),
                    target_app=target_app,
                    chunks=chunks,
                    is_cancelled=lambda: self._cleaning.get(session_id, False),
                )
        finally:
            cancelled = self._cleaning.pop(session_id, False)
        if result.model is not None and not result.model.startswith(("@", "cli:")) and self._openrouter.state == "ok":
            self._openrouter.latency_ms = result.llm_ms
        if result.cleaned or (incomplete and result.parts):
            words = self._dictionary.hint_words()
            if result.parts:
                guarded = tuple(
                    replace(part, text=guard_cleanup_text(
                        chunks[index][0] if chunks else normalized, part.text, dictionary_words=words,
                    )) if part.cleaned else part
                    for index, part in enumerate(result.parts)
                )
                rejected = any(part.cleaned and not part.text.strip() for part in guarded)
                result = replace(result, parts=guarded)
            else:
                guarded_text = guard_cleanup_text(normalized, result.text, dictionary_words=words)
                rejected = not guarded_text.strip()
                result = replace(result, text=guarded_text)
            if rejected:
                if incomplete:
                    result = replace(result, parts=tuple(
                        replace(part, text=chunks[index][0], cleaned=False)
                        if part.cleaned and not part.text.strip() else part
                        for index, part in enumerate(guarded)
                    ))
                else:
                    result = replace(result, text=normalized, cleaned=False, fallback_reason="suspicious", parts=())
        if result.parts:
            def finish_part(index, part):
                if not part.cleaned:
                    return remove_stutters(part.text)
                return finish_cleaned_text(part.text, rules, chinese=chinese)

            text = join_parts(
                [
                    replace(part, text=finish_part(index, part))
                    for index, part in enumerate(result.parts)
                ]
            )
        elif result.cleaned:
            text = finish_cleaned_text(result.text, rules, chinese=chinese)
        else:
            text = remove_stutters(result.text)

        text = respell_dictionary_words(text, self._dictionary.hint_words(), self._dictionary.hint_forms())
        text = drop_final_full_stop(text)

        item = HistoryItem(
            id=None,
            created_at_ms=self._now_ms(),
            kind="ask" if purpose == "agent" else "dictation",
            raw_text=normalized,
            text=text,
            cleaned=result.cleaned,
            fallback_reason=result.fallback_reason,
            target_app=target_app,
            audio_seconds=float(audio_seconds),
            stt_ms=stt_ms,
            llm_ms=result.llm_ms,
            model=result.model,
            cost_usd=result.cost_usd,
            stt=stt,
        )
        reason = result.fallback_reason
        missing = reason in _MISSING_CLEANUP
        if cancelled:
            logger.info("A dictation was cancelled while its text was cleaned; not keeping it")
            entry_id = None
        else:
            entry_id = self._save(item)
        message = {}
        if missing:
            now = time.monotonic()
            if not cancelled and now - self._last_missing_cleanup >= 60:
                self._last_missing_cleanup = now
                self._notify("models.missing", {"role": "cleanup"})
            from ..agent.persona import DEFAULT_LANGUAGE, phrase
            message["cleanup_failure"] = {
                "kind": reason,
                "message": phrase(params.get("ui_language") or DEFAULT_LANGUAGE,
                                  "cleanup_no_model" if reason == "no_model" else "cleanup_auth"),
            }
        return {
            **message,
            "id": entry_id,
            "text": text,
            "raw_text": normalized,
            "cleaned": result.cleaned,
            "fallback_reason": result.fallback_reason,
            "llm_ms": result.llm_ms,
        }

    async def _clean_incomplete_dictation(self, raw, marker, rules, chinese, seconds, target_app, is_cancelled):
        regions = raw.split(marker)
        total = max(1, sum(len(region.strip()) for region in regions))
        parts, chunks, results = [], [], []
        for index, region in enumerate(regions):
            body = region.strip()
            if body:
                pieces = split_for_cleanup(body)
                aligned = [(normalize_transcript(piece, rules, chinese=chinese), apply_replacements(piece, rules)) for piece in pieces]
                normalized = normalize_transcript(body, rules, chinese=chinese)
                result = await self._cleanup.clean(
                    normalized, heard=apply_replacements(body, rules),
                    audio_seconds=seconds * len(body) / total, target_app=target_app,
                    chunks=aligned if len(aligned) > 1 else None, is_cancelled=is_cancelled,
                )
                results.append(result)
                if result.parts:
                    parts.extend(result.parts)
                    chunks.extend(aligned)
                else:
                    parts.append(CleanedPart(result.text, result.cleaned))
                    chunks.append((normalized, apply_replacements(body, rules)))
                parts[-1] = replace(parts[-1], after=region[len(region.rstrip()):])
            if index + 1 < len(regions):
                following = regions[index + 1]
                parts.append(CleanedPart(marker, False, following[:len(following) - len(following.lstrip())]))
                chunks.append((marker, marker))
        return CleanupResult(
            join_parts(parts), False, next((r.fallback_reason for r in results if r.fallback_reason in _MISSING_CLEANUP), "incomplete_stt"),
            next((result.model for result in results if result.model), None),
            sum(result.cost_usd for result in results), sum(result.llm_ms for result in results), tuple(parts),
        ), chunks

    async def _dictation_tidy(self, params: dict) -> dict:
        text = _str(params, "text")
        target_app = _opt_str(params, "target_app")
        if len(text) > MAX_TIDY_CHARS:
            raise invalid_params(f"text is longer than {MAX_TIDY_CHARS} characters")
        body = text.strip()
        if not body:
            return {"cleaned": False, "fallback_reason": "empty", "llm_ms": 0, "model": None}
        lead, trail = text[: len(text) - len(text.lstrip())], text[len(text.rstrip()) :]

        rules = self._dictionary.replacements()
        words = self._dictionary.hint_words()
        chinese = chinese_variant(self._settings.get("languages"))
        normalized = normalize_transcript(body, rules, chinese=chinese)
        pieces = split_for_cleanup(body)
        chunks = (
            [
                (normalize_transcript(piece, rules, chinese=chinese), apply_replacements(piece, rules))
                for piece in pieces
            ]
            if len(pieces) > 1
            else None
        )
        selected = self._settings.get("cleanup_model")
        result = await self._cleanup.clean(
            normalized,
            audio_seconds=len(body) / CHARS_PER_SECOND,
            heard=apply_replacements(body, rules),
            target_app=target_app,
            chunks=chunks,
            system_suffix=TIDY_ADDENDUM,
        )
        if result.model is not None and not result.model.startswith(("@", "cli:")) and self._openrouter.state == "ok":
            self._openrouter.latency_ms = result.llm_ms
        failure = {"cleaned": False, "llm_ms": result.llm_ms, "model": result.model}
        if not result.cleaned:
            if self._providers and selected and result.fallback_reason in ("no_key", "error:auth", "error:auth_expired"):
                from .model_ref import cli_name
                try:
                    failure["connection"] = cli_name(selected) or self._providers.config(self._providers.resolve(selected)[0])["name"]
                except ValueError:
                    failure["connection"] = selected
            return {**failure, "fallback_reason": result.fallback_reason or "error:unexpected"}

        def finish(source: str, reply: str) -> str:
            guarded = guard_cleanup_text(source, reply, dictionary_words=words)
            return finish_cleaned_text(guarded, rules, chinese=chinese) if guarded.strip() else ""

        if result.parts:
            parts = [
                replace(part, text=finish(chunks[index][0] if chunks else normalized, part.text))
                for index, part in enumerate(result.parts)
            ]
            tidied = "" if any(not part.text.strip() for part in parts) else join_parts(parts)
        else:
            tidied = finish(normalized, result.text)
        if not tidied.strip():
            return {**failure, "fallback_reason": "suspicious"}
        tidied = respell_dictionary_words(tidied, words, self._dictionary.hint_forms())
        return {
            "cleaned": True,
            "text": lead + tidied + trail,
            "fallback_reason": None,
            "llm_ms": result.llm_ms,
            "model": result.model,
        }

    async def _normalize_transcript(self, params: dict) -> dict:
        raw_text = _str(params, "raw_text")
        chinese = chinese_variant(self._settings.get("languages"))
        return {"text": normalize_transcript(raw_text, self._dictionary.replacements(), chinese=chinese)}

    async def _cancel_dictation(self, params: dict) -> dict:
        session_id = _str(params, "session_id")
        if session_id in self._cleaning:
            self._cleaning[session_id] = True
        return {}

    def _save(self, item: HistoryItem) -> int | None:
        try:
            return self._history.add(item)
        except Exception as exc:
            logger.warning("Could not write the dictation to the history: %s", type(exc).__name__)
            return None

    async def _history_list(self, params: dict) -> dict:
        query = _opt_str(params, "query")
        limit = _opt_int(params, "limit")
        before_ms = _opt_int(params, "before_ms")
        before_id = _opt_int(params, "before_id")
        after_ms = _opt_int(params, "after_ms")
        limit = HISTORY_DEFAULT_LIMIT if limit is None else min(max(limit, 1), HISTORY_MAX_LIMIT)
        with _store_call():
            items = self._history.list(
                query=query, limit=limit, before_ms=before_ms, after_ms=after_ms, before_id=before_id
            )
        return {"items": [asdict(item) for item in items], "total": self._history.count()}

    async def _history_latest(self, params: dict) -> dict:
        latest = self._history.latest(kind="dictation")
        return {"item": None if latest is None else asdict(latest)}

    async def _history_delete(self, params: dict) -> dict:
        item_id = _int(params, "id")
        with _store_call():
            return {"deleted": self._history.delete(item_id)}

    async def _history_clear(self, params: dict) -> dict:
        with _store_call():
            return {"deleted": self._history.clear()}

    async def _dictionary_list(self, params: dict) -> dict:
        entries = self._dictionary.list()
        rules = {(form, entry.word) for entry in entries for form in entry.misheard}
        heard: dict[str, list[str]] = {}
        for form, word in self._dictionary.hint_forms():
            if (form, word) not in rules:
                heard.setdefault(word, []).append(form)
        return {"entries": [{**asdict(entry), "heard": heard.get(entry.word, [])} for entry in entries]}

    async def _dictionary_add(self, params: dict) -> dict:
        word = _str(params, "word")
        misheard = _opt_strings(params, "misheard")
        with _store_call():
            entry = self._dictionary.add(word, misheard)
        return {"entry": asdict(entry)}

    async def _dictionary_import(self, params: dict) -> dict:
        if _required(params, "words") is None:
            raise invalid_params("words must be a list of strings")
        words = _opt_strings(params, "words")
        if len(words) > IMPORT_MAX:
            raise invalid_params(f"words takes at most {IMPORT_MAX} entries")
        with _store_call():
            added, skipped, invalid = self._dictionary.import_words(words)
        logger.info(
            "Imported %d words into the dictionary (%d skipped, %d invalid)",
            added,
            skipped,
            invalid,
        )
        return {"added": added, "skipped": skipped, "invalid": invalid}

    async def _dictionary_delete(self, params: dict) -> dict:
        entry_id = _int(params, "id")
        with _store_call():
            return {"deleted": self._dictionary.delete(entry_id)}

    def _reverted_rules(self, pasted: str, sent: str) -> list[tuple[str, str]]:
        window = changed_window(pasted, sent)
        if window is None:
            return []
        before, after = window
        found: list[tuple[str, str]] = []
        for entry in self._dictionary.list():
            if entry.word not in before or entry.word in after:
                continue
            found += [(form, entry.word) for form in entry.misheard if form in after and form not in before]
        return found

    async def _dictionary_undo(self, params: dict) -> dict:
        token = _str(params, "token")
        if params.get("discard") is True:
            self._dictionary.discard_learning_undo(token)
            return {"undone": False}
        return {"undone": self._dictionary.undo_learning(token)}

    async def _dictionary_learn(self, params: dict) -> dict:
        revision = params.get("revision")
        if revision is not None and not isinstance(revision, dict):
            raise invalid_params("revision must be an object")
        corrections = [] if revision is not None else _required(params, "corrections")
        if not isinstance(corrections, list):
            raise invalid_params("corrections must be a list")
        if "history_id" in params:
            history_id = _int(params, "history_id")
            source = self._history.get(history_id)
            if source is None or source.kind != "dictation":
                return {"learned": []}
        if params.get("kind") == "ask" or params.get("purpose") == "agent":
            return {"learned": []}
        pairs: list[tuple[str, str]] = []
        for correction in corrections:
            if not isinstance(correction, dict):
                raise invalid_params("corrections must be a list of objects")
            pairs.append((_str(correction, "word").strip(), _str(correction, "misheard").strip()))
        if revision is not None:
            pasted, sent = _str(revision, "pasted"), _str(revision, "sent")
            if len(pasted) > REVISION_MAX_CHARS or len(sent) > REVISION_MAX_CHARS:
                raise invalid_params("revision texts are too long")
            pairs = self._reverted_rules(pasted, sent)
            pairs += await self._reviewer.review(pasted, sent, LEARN_MAX)
        snapshots: list[dict] = []
        learned: list[str] = []
        rules: list[str] = []
        reverted: list[str] = []
        for word, misheard in list(dict.fromkeys(pairs))[:LEARN_MAX]:
            snapshot = self._dictionary.learning_snapshot(word)
            outcome = self._dictionary.learn_pair(word, misheard)
            if outcome is Learned.REVERTED:
                if misheard not in reverted:
                    reverted.append(misheard)
            elif outcome is not Learned.NOTHING and word not in learned:
                learned.append(word)
                snapshots.append(snapshot)
            if outcome is Learned.RULE and word not in rules:
                rules.append(word)
        logger.info(
            "Learned %d of %d corrections, withdrew %d", len(learned), len(pairs), len(reverted)
        )
        result: dict = {"learned": learned}
        if snapshots and params.get("undoable") is True:
            result["undo"] = self._dictionary.remember_learning(snapshots, hold=params.get("hold_undo") is True)
        if rules:
            result["rules"] = rules
        if reverted:
            result["reverted"] = reverted
        return result

    async def _folder_info(self, params):
        from ..folders import folder_info
        return await folder_info(params)

    async def _switch_branch(self, params):
        from ..folders import switch_branch
        answer = await switch_branch(self._settings, params)
        self._notify_settings()
        return answer

    async def _member_folder(self, params):
        from ..folders import default_folders
        member = params.get("member_id")
        if type(member) is not int or member < 0:
            raise invalid_params("Choose a member")
        folder = getattr(self, "member_folders", default_folders)(member)[0]
        return {"path": str(folder)}

    async def _settings_get(self, params: dict) -> dict:
        return {"settings": self._settings.all()}

    async def _settings_set(self, params: dict) -> dict:
        key = _str(params, "key")
        value = _required(params, "value")
        with _store_call():
            if key in ("agent_model", "quick_model") and isinstance(value, str) and value.strip():
                from .model_ref import api_ref
                value = api_ref(value.strip())
            role = ROLE_OF_SETTING.get(key)
            if role is not None:
                self._check_model(role, value)
            if key == "vision_model":
                self._check_vision_model(value)
            if key == "quick_model" and isinstance(value, str) and value.strip():
                self._check_model(replace(ROLE_OF_SETTING["agent_model"], setting="quick_model"), value)
            self._settings.set(key, value)
        if key == "action_mode":
            self._notify_action_mode()
        if key == "history_retention_days":
            self._prune_history()
        if key == "project_folders":
            self.project_folders_changed()
        self._notify_settings()
        return {"settings": self._settings.all()}

    def _check_model(self, role: Role, value: Any) -> None:
        from ..agent.cli.discovery import brain_ref
        _, model_id = checked(role.setting, value)
        if not model_id or (role.setting in ("agent_model", "quick_model", "cleanup_model") and brain_ref(model_id)):
            return
        current = self._settings.get(role.setting)
        known = self.known_models()
        listed = builtin_catalog() if known is None else known
        problem = choice_problem(role, model_id, listed, current)
        if problem is not None:
            message = _MODEL_PROBLEMS.get(problem, _MODEL_UNUSABLE)
            raise ValueError(message.format(key=role.setting, reason=problem))

    def _check_vision_model(self, value: Any) -> None:
        _, model_id = checked("vision_model", value)
        known = self.known_models()
        if not model_id or known is None or model_id == self._settings.get("vision_model"):
            return
        entry = find(known, LLM, model_id)
        if entry is None:
            raise ValueError(_MODEL_PROBLEMS["not_listed"].format(key="vision_model"))
        if IMAGE_INPUT not in entry.capabilities:
            raise ValueError(_MODEL_UNUSABLE.format(key="vision_model", reason="no_image_input"))

    async def _languages_list(self, params: dict) -> dict:
        return language_groups()

    def _has_key(self) -> bool:
        key = self._keys.peek()
        if key is keychain.UNREAD:
            return True
        self._remember_key(key)
        return self._key_identity is not None

    def _has_key_or_none(self) -> bool | None:
        try:
            return self._has_key()
        except Exception as exc:
            logger.warning(
                "The key store failed to read the OpenRouter key: %s", type(exc).__name__
            )
            return None

    def _remember_key(self, key: str | None) -> None:
        key = (key or "").strip()
        identity = hashlib.sha256(key.encode()).digest() if key else None
        if identity == self._key_identity:
            return
        self._key_identity = identity
        self._key_generation += 1
        self._key_checked_at_ms = None
        self._openrouter = _OpenRouterState()
        if self._key_refresh_task is not None:
            self._key_refresh_task.cancel()
            self._key_refresh_task = None

    async def _secrets_status(self, params: dict) -> dict:
        try:
            return {"has_key": self._has_key()}
        except Exception as exc:
            raise _key_store_failure(exc, "read") from None

    async def _secrets_set_openrouter_key(self, params: dict) -> dict:
        key = _str(params, "key").strip()
        if not key:
            return {"valid": False, "reason": "auth"}
        try:
            info, latency_ms = await self._check_key(key)
        except OpenRouterError as error:
            _log_failure("The OpenRouter key was not accepted", error)
            return {"valid": False, "reason": error.kind}
        try:
            self._keys.set(key)
        except Exception as exc:
            raise _key_store_failure(exc, "store") from None
        self._remember_key(key)
        self._key_check_revision += 1
        self._note("ok", latency_ms=latency_ms, key=info)
        self._notify_providers()
        if self._providers:
            await self._providers.fill_connected("openrouter")
        return {
            "valid": True,
            "label": info.label,
            "limit": info.limit,
            "limit_remaining": info.limit_remaining,
            "limit_reset": info.limit_reset,
        }

    async def _secrets_clear_openrouter_key(self, params: dict) -> dict:
        try:
            self._keys.clear()
        except Exception as exc:
            raise _key_store_failure(exc, "remove") from None
        self._remember_key(None)
        self._openrouter = _OpenRouterState()
        self._notify_providers()
        return {}

    async def _check_key(self, key: str | None) -> tuple[KeyInfo, int]:
        started = time.perf_counter()
        call = self._client.key_info() if key is None else self._client.key_info(key=key)
        try:
            info = await asyncio.wait_for(call, self._key_check_timeout_s)
        except OpenRouterError:
            raise
        except TimeoutError:
            raise OpenRouterError(0, "timeout", "OpenRouter did not answer in time") from None
        except Exception as exc:
            logger.warning("The OpenRouter key check failed unexpectedly: %s", type(exc).__name__)
            raise RpcError(INTERNAL_ERROR, "Could not check the OpenRouter key") from None
        return info, round((time.perf_counter() - started) * 1000)

    def _note(
        self,
        state: str,
        *,
        latency_ms: int | None = None,
        error: str | None = None,
        key: KeyInfo | None = None,
    ) -> None:
        if key is not None:
            self._key_checked_at_ms = self._now_ms()
        self._openrouter = _OpenRouterState(
            state=state,
            latency_ms=latency_ms,
            checked_at_ms=self._now_ms(),
            error=error,
            key=key if key is not None else self._openrouter.key,
        )

    def _on_cleanup_result(self, model: str, error: Exception | None) -> None:
        if model.startswith(("@", "cli:")):
            return
        if error is None:
            self._note("ok")
        elif isinstance(error, OpenRouterError):
            self._note("error", error=error.kind)
        else:
            self._note("error", error="unexpected")

    def _openrouter_view(self, has_key: bool | None) -> dict:
        if has_key is None:
            state = _OpenRouterState(state="error", error="auth")
        else:
            state = self._openrouter if has_key else _OpenRouterState(state="no_key")
        view = asdict(state)
        info = state.key
        view["usage"] = (
            None
            if info is None
            else {
                "daily": info.usage_daily,
                "weekly": info.usage_weekly,
                "monthly": info.usage_monthly,
                "total": info.usage_total,
                "limit": info.limit,
                "limit_remaining": info.limit_remaining,
            }
        )
        return view

    def _refresh_key_usage_if_due(self) -> None:
        task = self._key_refresh_task
        if self._closed or (task is not None and not task.done()):
            return
        now, last = self._now_ms(), self._key_checked_at_ms
        if last is not None and 0 <= now - last < KEY_USAGE_REFRESH_INTERVAL_MS:
            return
        self._key_checked_at_ms = now
        self._key_refresh_task = asyncio.create_task(self._refresh_key_usage())

    async def _refresh_key_usage(self) -> None:
        try:
            await self._status_check_openrouter({})
        except RpcError:
            pass
        finally:
            if self._key_refresh_task is asyncio.current_task():
                self._key_refresh_task = None

    async def _status_get(self, params: dict) -> dict:
        has_key = self._has_key_or_none()
        if has_key and self._key_identity is not None:
            self._refresh_key_usage_if_due()
        latest = self._history.latest(kind="dictation")
        return {
            "openrouter": self._openrouter_view(has_key),
            "cleanup_ready": self._cleanup_ready(has_key),
            "spend": {
                "month_usd": self._spend.month_total(),
                "today_usd": self._spend.today_total(),
                "limit_usd": self._settings.get("monthly_limit_usd"),
                "forecast_usd": self._spend.forecast_month_end(),
                "daily": self._spend.daily_totals(_SPEND_DAYS),
            },
            "last": None
            if latest is None
            else {
                "text": latest.text,
                "created_at_ms": latest.created_at_ms,
                "target_app": latest.target_app,
                "stt_ms": latest.stt_ms,
                "llm_ms": latest.llm_ms,
            },
        }

    def _cleanup_ready(self, has_key: bool | None) -> bool:
        if not isinstance(self._client, ProviderRouter):
            return bool(has_key and self._settings.get("cleanup_model"))
        try:
            return self._model_available("cleanup_model")
        except Exception:
            return False

    async def _status_check_openrouter(self, params: dict) -> dict:
        has_key = self._has_key_or_none()
        if has_key:
            generation = self._key_generation
            self._key_check_revision += 1
            revision = self._key_check_revision
            self._key_checked_at_ms = self._now_ms()
            try:
                info, latency_ms = await self._check_key(None)
            except OpenRouterError as error:
                _log_failure("The OpenRouter check failed", error)
                has_key = self._has_key_or_none()
                if (
                    has_key
                    and generation == self._key_generation
                    and revision == self._key_check_revision
                ):
                    self._note("error", error=error.kind)
            except RpcError:
                has_key = self._has_key_or_none()
                if (
                    has_key
                    and generation == self._key_generation
                    and revision == self._key_check_revision
                ):
                    self._note("error", error="unexpected")
                raise
            else:
                has_key = self._has_key_or_none()
                if (
                    has_key
                    and generation == self._key_generation
                    and revision == self._key_check_revision
                ):
                    self._note("ok", latency_ms=latency_ms, key=info)
        return self._openrouter_view(has_key)

    async def _models_catalog(self, params: dict) -> dict:
        if self._providers and not self._providers.config("openrouter")["enabled"]:
            entries, fetched_at_ms, source = [], None, "builtin"
        elif self._providers:
            entries, fetched_at_ms, source = self._pricing.cached_catalog()
        else:
            entries, fetched_at_ms, source = await self._pricing.catalog()
        if self._providers:
            self._renew_providers_later()
            entries = [*entries, *self._providers.catalog_entries()]
        view = catalog_view(entries, fetched_at_ms, source, [])
        for kind in ("llm", "stt"):
            for model in view[kind]:
                pid = model["id"][1:].partition(":")[0] if model["id"].startswith("@") else "openrouter"
                model["provider_id"] = pid
                model["provider_name"] = self._providers.config(pid)["name"] if self._providers else "OpenRouter"
        if self._providers:
            for kind in ("image", "video"):
                view[kind] = []
                for row in self._providers.media_choices(kind):
                    subscription = row.get("billing_source") == "subscription"
                    pid = row["provider"] if subscription else self._providers.resolve(row["reference"])[0]
                    provider_name = "Codex" if subscription else self._providers.config(pid)["name"]
                    view[kind].append({"id": row["reference"], "name": row["name"],
                        "provider": provider_name, "provider_id": pid,
                        "provider_name": provider_name,
                        "input_per_mtok": row.get("price_in"), "output_per_mtok": row.get("price_out"),
                        "image_output_per_mtok": row.get("image_output_per_mtok"),
                        "per_image": row.get("per_image"), "per_request": row.get("per_request"),
                        "per_minute": None, "free": False, "variable_price": False,
                        "context_length": row.get("context"), "created_at_ms": None,
                        "capabilities": {}, "roles": {}})
                    if subscription:
                        view[kind][-1]["billing_source"] = "subscription"
        return view

    def _renew_providers_later(self) -> None:
        task = self._provider_refresh
        if self._closed or (task is not None and not task.done()):
            return
        self._provider_refresh = asyncio.get_running_loop().create_task(self._renew_providers())

    async def _renew_providers(self) -> None:
        async def pricing():
            if self._providers.config("openrouter")["enabled"]:
                before = self._pricing.cached_catalog()
                media = self._providers.media_choices("image"), self._providers.media_choices("video")
                await self._pricing.catalog()
                if (self._pricing.cached_catalog() != before or
                        media != (self._providers.media_choices("image"), self._providers.media_choices("video"))):
                    self._notify_providers()
        try:
            await asyncio.gather(pricing(), self._providers.refresh_catalog(self._notify_providers))
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.info("The providers' model lists were not renewed: %s", type(exc).__name__)

    async def _stats_summary(self, params: dict) -> dict:
        days = _opt_int(params, "days")
        return self._stats.summary() if days is None else self._stats.summary(days=days)

    def _prune_history_if_due(self) -> None:
        last = self._pruned_at_ms
        now = self._now_ms()
        if last is None or now - last >= PRUNE_INTERVAL_MS or now < last:
            self._prune_history()

    def _prune_history(self) -> None:
        self._pruned_at_ms = self._now_ms()
        try:
            days = self._settings.get("history_retention_days")
            if days < 0:
                return
            self._history.prune(max(self._now_ms() - days * _DAY_MS, 0))
        except sqlite3.Error as exc:
            logger.warning("Could not prune the history: %s", type(exc).__name__)
