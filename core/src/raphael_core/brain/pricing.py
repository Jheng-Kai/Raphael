import asyncio
import json
import logging
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from .catalog import (
    CAPABILITIES,
    LLM,
    CatalogEntry,
    ModelPrice,
    entry_from_json,
    entry_to_json,
    parse_catalog,
)
from .openrouter import STT_MODELS_WITH_HINTS, OpenRouterError

logger = logging.getLogger(__name__)

PRICING_TTL_MS = 24 * 60 * 60 * 1000
FETCH_TIMEOUT_S = 5.0
CACHE_KEY = "cache.pricing"
CACHE_READING = 7

BUILTIN_PRICES: dict[str, ModelPrice] = {
    "openai/gpt-6-luna": ModelPrice(input_per_mtok=0.1, output_per_mtok=0.5),
    "anthropic/claude-haiku-5.5": ModelPrice(input_per_mtok=0.1, output_per_mtok=0.5),
    "google/gemini-3.1-flash-lite": ModelPrice(input_per_mtok=0.25, output_per_mtok=1.5),
    "elevenlabs/scribe-v2": ModelPrice(per_minute=0.00183333),
}
BUILTIN_LISTING: dict[str, tuple[str, str]] = {
    "openai/gpt-6-luna": ("OpenAI", "GPT-6 Luna"),
    "anthropic/claude-haiku-5.5": ("Anthropic", "Claude Haiku 5.5"),
    "google/gemini-3.1-flash-lite": ("Google", "Gemini 3.1 Flash Lite"),
    "elevenlabs/scribe-v2": ("ElevenLabs", "Scribe v2"),
}


def builtin_kinds() -> dict[str, str]:
    return {key: "stt" if price.per_minute is not None else LLM for key, price in BUILTIN_PRICES.items()}


def builtin_catalog() -> list[CatalogEntry]:
    kinds = builtin_kinds()
    entries = []
    for model_id, price in BUILTIN_PRICES.items():
        kind = kinds[model_id]
        capabilities = set(CAPABILITIES[kind])
        if model_id not in STT_MODELS_WITH_HINTS:
            capabilities.discard("dictionary_hints")
        capabilities.discard("video_input")
        provider, name = BUILTIN_LISTING[model_id]
        entries.append(
            CatalogEntry(
                id=model_id,
                kind=kind,
                name=name,
                provider=provider,
                price=price,
                variable_price=False,
                context_length=None,
                created_at_ms=None,
                capabilities=frozenset(capabilities),
            )
        )
    return entries


@dataclass(frozen=True)
class _Snapshot:
    fetched_at_ms: int
    entries: tuple[CatalogEntry, ...]


def _encode(snapshot: _Snapshot) -> str:
    return json.dumps(
        {
            "reading": CACHE_READING,
            "fetched_at_ms": snapshot.fetched_at_ms,
            "models": [entry_to_json(entry) for entry in snapshot.entries],
        }
    )


def _decode(text: str) -> _Snapshot | None:
    try:
        data = json.loads(text)
    except ValueError:
        return None
    if not isinstance(data, dict) or data.get("reading") != CACHE_READING:
        return None
    fetched_at_ms = data.get("fetched_at_ms")
    saved = data.get("models")
    if type(fetched_at_ms) is not int or not isinstance(saved, list):
        return None
    entries = tuple(entry for entry in map(entry_from_json, saved) if entry is not None)
    return _Snapshot(fetched_at_ms, entries) if entries else None


class PricingService:
    def __init__(
        self,
        conn: sqlite3.Connection,
        client: Any,
        now_ms: Callable[[], int],
        *,
        fetch_timeout_s: float = FETCH_TIMEOUT_S,
    ) -> None:
        self._conn = conn
        self._client = client
        self._now_ms = now_ms
        self._fetch_timeout_s = fetch_timeout_s
        self._snapshot: _Snapshot | None = None
        self._loaded = False
        self._lock = asyncio.Lock()

    async def catalog(self) -> tuple[list[CatalogEntry], int | None, str]:
        snapshot, source = await self._latest()
        if snapshot is None:
            return builtin_catalog(), None, "builtin"
        return list(snapshot.entries), snapshot.fetched_at_ms, source

    def cached_catalog(self) -> tuple[list[CatalogEntry], int | None, str]:
        self._load_once()
        if self._snapshot is None:
            return builtin_catalog(), None, "builtin"
        return list(self._snapshot.entries), self._snapshot.fetched_at_ms, "cached"

    def known(self) -> list[CatalogEntry] | None:
        self._load_once()
        return None if self._snapshot is None else list(self._snapshot.entries)

    def _load_once(self) -> None:
        if not self._loaded:
            self._loaded = True
            self._snapshot = self._load()

    async def _latest(self) -> tuple[_Snapshot | None, str]:
        async with self._lock:
            self._load_once()
            known = self._snapshot
            now = self._now_ms()
            if known is not None and 0 <= now - known.fetched_at_ms < PRICING_TTL_MS:
                return known, "cached"
            fresh = await self._fetch(now)
            if fresh is not None:
                self._snapshot = fresh
                self._save(fresh)
                return fresh, "live"
            if known is not None:
                return known, "cached"
            return None, "builtin"

    async def _fetch(self, now_ms: int) -> _Snapshot | None:
        try:
            models = await asyncio.wait_for(
                self._client.models(timeout_s=self._fetch_timeout_s), self._fetch_timeout_s
            )
        except OpenRouterError as error:
            logger.info(
                "No model list from OpenRouter: kind=%s status=%s", error.kind, error.status
            )
            return None
        except TimeoutError:
            logger.info("No model list from OpenRouter: no answer in time")
            return None
        except Exception as exc:
            logger.warning("No model list from OpenRouter: %s", type(exc).__name__)
            return None
        entries = parse_catalog(models)
        if not entries:
            logger.warning("The model list of OpenRouter has no model Raphael could use")
            return None
        return _Snapshot(now_ms, tuple(entries))

    def _load(self) -> _Snapshot | None:
        try:
            row = self._conn.execute(
                "SELECT value FROM settings WHERE key = ?", (CACHE_KEY,)
            ).fetchone()
        except sqlite3.Error as exc:
            logger.warning("Could not read the cached model list: %s", type(exc).__name__)
            return None
        return None if row is None else _decode(row["value"])

    def _save(self, snapshot: _Snapshot) -> None:
        try:
            with self._conn:
                self._conn.execute(
                    "INSERT INTO settings (key, value) VALUES (?, ?)"
                    " ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (CACHE_KEY, _encode(snapshot)),
                )
        except sqlite3.Error as exc:
            logger.warning("Could not save the model list: %s", type(exc).__name__)
