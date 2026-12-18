import asyncio
import logging
import re
import shutil
import sqlite3
import time
from collections.abc import Callable, Sequence
from dataclasses import asdict, dataclass
from datetime import date, datetime, tzinfo
from pathlib import Path

from ..agent.history import AgentHistory, Turn, is_unfinished
from ..agent.attribution import labelled_lines, turn_speakers, unfinished_note
from ..agent.ledger import Ledger
from ..agent.speaker import RAPHAEL_NAMES
from ..agent.tools import ToolResult
from ..brain.providers.base import ModelProvider
from ..brain.providers.registry import ProviderRouter, for_purpose
from ..brain.secrets import KeyStore
from ..brain.settings import SettingsStore, api_model
from ..brain.spend import SpendTracker
from ..clock import wall_clock_ms
from ..conversation_language import chat_language
from ..protocol import invalid_params
from ..router import Router as RpcRouter
from ..worker.makeup import text_parts
from . import legacy
from .conversation import SUMMARY_PURPOSE, Conversation
from .reflection import FULL_FROM, MAX_TURNS, REFLECT_TIMEOUT_S, Applied, Edit, Reflector, about_the_owner
from .store import ENTRY_DELIMITER, UNCONFIRMED, MemoryFile, MemorySnapshot, is_unconfirmed, owner_stated, relation, told_stamp
from .growth import Growth

logger = logging.getLogger(__name__)

PURPOSE = SUMMARY_PURPOSE
QUIET_S = 25 * 60.0
REFLECT_AFTER_TURNS = 6
CONSOLIDATE_EVERY_MS = 86_400_000
PRUNE_JOURNALS_EVERY_MS = 86_400_000
START_DELAY_S = 60.0
RETRY_S = 15 * 60.0
_REFLECTED = "reflected_through"
_CONSOLIDATED = "consolidated_at_ms"
_JOURNALS_PRUNED = "journals_pruned_at_ms"
SNIPPET_CHARS = 150
SPACES = ("shared", "own")
MAX_DOCUMENT_CHARS = 64_000


def explicitly_shared(text: str) -> bool:
    if re.search(r"不要|別|不能|不准|不可以|禁止|\b(?:don't|do not|never)\b|共有しない|伝えない", text, re.I):
        return False
    return bool(re.search(r"告訴大家|告诉大家|分享給(?:大家|所有)|分享给(?:大家|所有)|全團隊都要知道|全团队都要知道|共同記憶|共同记忆|\b(?:tell|share (?:this |it )?with) (?:everyone|all members|the team)\b|全員に(?:共有|伝え)", text, re.I))


def keeps_private(text: str) -> bool:
    return bool(re.search(
        r"(?:不要|別|不能|不准|不可以|禁止|先不要)[^。！？\n]{0,10}(?:告訴|跟|讓|分享|說給|傳給|透露)[^。！？\n]{0,10}(?:其他|大家|別人|他們|所有人|全部)|"
        r"(?:只|僅)(?:跟|告訴|讓)你|私下|保密|"
        r"\b(?:don't|do not|never)\b[^.!?\n]{0,24}\b(?:tell|share|mention)\b|\b(?:between us|keep (?:this|it) (?:private|secret|to yourself))\b|"
        r"共有しない|伝えない|内緒|秘密にして", text or "", re.I))


def _snippet(text: str, words: Sequence[str], *, preserve_label: bool = False) -> str:
    text = "\n".join(" ".join(line.split()) for line in (text or "").splitlines())
    if len(text) <= SNIPPET_CHARS:
        return text
    folded = text.casefold()
    at = min((folded.find(w) for w in words if w and folded.find(w) >= 0), default=0)
    start = max(0, at - SNIPPET_CHARS // 3)
    prefix = ""
    if preserve_label and start:
        line_start = text.rfind("\n", 0, start) + 1
        line_end = text.find("\n", line_start)
        if line_end < 0:
            line_end = len(text)
        colon = text.find(": ", line_start)
        if line_start <= colon < min(line_start + 80, line_end):
            if start <= colon + 2:
                start = line_start
            else:
                prefix = text[line_start:colon + 2]
    cut = text[start : start + SNIPPET_CHARS]
    return prefix + ("…" if start else "") + cut + ("…" if start + SNIPPET_CHARS < len(text) else "")


def _speaker_snippet(speaker: str, text: str, words: Sequence[str], *, exchange: bool = False) -> str:
    return labelled_lines(speaker, _snippet(text, words, preserve_label=exchange))


def _watermark(member_id: int) -> str:
    return _REFLECTED if member_id == 0 else f"{_REFLECTED}:{int(member_id)}"


class MemoryService(Growth):
    def __init__(
        self,
        conn: sqlite3.Connection,
        root: Path,
        client: ModelProvider,
        keys: KeyStore,
        *,
        now_ms: Callable[[], int] = wall_clock_ms,
        tz: tzinfo | None = None,
        clock: Callable[[], float] = time.monotonic,
        now: Callable[[], datetime] | None = None,
        quiet_s: float = QUIET_S,
        start_delay_s: float = START_DELAY_S,
        notify: Callable[[str, dict], None] | None = None,
        event_index=None,
    ) -> None:
        self.skill_review = None
        self._notify = notify
        self._conn = conn
        self._keys = keys
        self._now_ms = now_ms
        self._clock = clock
        self._quiet_s = quiet_s
        self._start_delay_s = start_delay_s
        self._client = for_purpose(client, "memory")
        self._base_client = client
        self._cli_brains = None
        self._now = now
        from ..bots.homes import BotHomes
        self.homes = BotHomes(root.parent)
        self.homes.migrate(root)
        legacy.migrate(self.homes, told_name=self._told_name)
        import threading
        self._owner_thread = threading.get_ident()
        self.shared = MemoryFile(self.homes, None, on_change=lambda: self._changed(0, "shared"), conn=conn, now_ms=now_ms, owner_thread=self._owner_thread)
        self._files: dict[int, MemoryFile] = {}
        self._history = AgentHistory(conn, now_ms, event_index=event_index)
        self._settings = SettingsStore(conn)
        self._spend = SpendTracker(conn, now_ms, tz)
        self.conversation = Conversation(
            conn, client, now_ms=now_ms, clock=clock, before_fold=self.before_fold,
            on_change=lambda: self._changed(0),
        )
        self._conversations: dict[int, Conversation] = {}
        self.member_exists: Callable[[int], bool] = lambda member_id: True
        self._timer: asyncio.TimerHandle | None = None
        self._journal_task: asyncio.Task[None] | None = None
        self._running: asyncio.Task[None] | None = None
        self._failed_at: float | None = None
        self._failure_count = self._state("background_failures")
        self._other_failures_at: dict[int | None, float] = {}
        self._sync_log_index()
        self._turn_clears = 0
        self._reviewing: dict[int, Turn] = {}

    def _changed(self, member_id: int, space: str = "own") -> None:
        if self._notify is not None:
            self._notify("memory.changed", {"member_id": member_id, "space": space})

    def register(self, router: RpcRouter) -> None:
        methods = {
            "memory.get": self._get,
            "memory.update": self._update,
            "memory.clear": self._clear,
            "memory.summary_clear": self._summary_clear,
        }
        for method, handler in methods.items():
            router.register(method, handler)

    def _sync_log_index(self):
        from .recall_index import write_document
        for folder in self.homes.safe(self.homes.root / 'members').glob('*'):
            if not folder.name.isascii() or not folder.name.isdigit():
                continue
            member_id = int(folder.name)
            try:
                log_dir = self.homes.safe(folder / "memory/log")
            except (OSError, ValueError):
                continue
            for path in log_dir.glob("????-??-??.md"):
                relative = "memory/log/" + path.name
                try:
                    safe = self.homes.path(member_id, relative)
                    body = safe.read_text(encoding="utf-8")
                    updated = int(safe.stat().st_mtime * 1000)
                except (OSError, ValueError) as exc:
                    logger.warning("Skipped unreadable memory log: %s", type(exc).__name__)
                    continue
                write_document(self._conn, "log", relative, member_id, body, updated)

    def _state(self, key: str) -> int:
        try:
            row = self._conn.execute("SELECT value FROM memory_state WHERE key = ?", (key,)).fetchone()
        except sqlite3.Error:
            return 0
        return 0 if row is None else int(row[0])

    def _set_state(self, key: str, value: int) -> None:
        with self._conn:
            self._conn.execute(
                "INSERT INTO memory_state (key, value) VALUES (?, ?)"
                " ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, value),
            )

    def reflected_through(self, member_id: int = 0) -> int:
        return self._state(_watermark(member_id))

    def own(self, member_id: int) -> MemoryFile:
        memory = self._files.get(member_id)
        if memory is None:
            memory = MemoryFile(self.homes, member_id, on_change=lambda: self._changed(member_id), conn=self._conn, now_ms=self._now_ms, owner_thread=self._owner_thread)
            self._files[member_id] = memory
        return memory

    def space(self, space: str, member_id: int = 0) -> MemoryFile:
        return self.shared if space == "shared" else self.own(member_id)

    def conversation_for(self, member_id: int) -> Conversation:
        if member_id == 0:
            return self.conversation
        conversation = self._conversations.get(member_id)
        if conversation is None:
            conversation = Conversation(
                self._conn,
                self._client,
                now_ms=self._now_ms,
                clock=self._clock,
                before_fold=self.before_fold,
                member_id=member_id,
                on_change=lambda: self._changed(member_id),
            )
            self._conversations[member_id] = conversation
        return conversation

    def member_conversations(self) -> list[int]:
        return list(self._conversations)

    def reader_for(self, member_id: int) -> "MemberMemory":
        return MemberMemory(self, member_id)

    def _members(self) -> list[int]:
        try:
            return [int(row[0]) for row in self._conn.execute("SELECT id FROM members ORDER BY id")]
        except sqlite3.Error:
            return []

    def _agents(self) -> list[int]:
        return [0, *self._members()]

    def _name_of(self, member_id: int) -> str:
        if member_id == 0:
            return "Raphael"
        try:
            row = self._conn.execute("SELECT name FROM members WHERE id = ?", (member_id,)).fetchone()
        except sqlite3.Error:
            row = None
        return "the assistant" if row is None else str(row[0])

    def _told_name(self, member_id: int, language: str = "zh-TW") -> str:
        return RAPHAEL_NAMES.get(language, RAPHAEL_NAMES["zh-TW"]) if member_id == 0 else self._name_of(member_id)

    def _today(self) -> date:
        return (self._now() if self._now is not None else datetime.now().astimezone()).date()

    def _mark(self, language: str = "zh-TW") -> str:
        return UNCONFIRMED.get(language, UNCONFIRMED["en"])

    @staticmethod
    def _written_in(*texts: str) -> str:
        return chat_language(*texts, default="zh-TW")

    async def forget_member(self, member_id: int) -> None:
        if member_id == 0:
            return
        conversation = self._conversations.pop(member_id, None)
        if conversation is not None:
            await conversation.aclose()
        self._files.pop(member_id, None)
        try:
            with self._conn:
                self._conn.execute(
                    "DELETE FROM conversation_summaries WHERE member_id = ?", (member_id,)
                )
                self._conn.execute(
                    "DELETE FROM memory_state WHERE key IN (?, ?)", (_watermark(member_id), self._failure_key(member_id))
                )
                self._conn.execute("DELETE FROM memory_search_documents WHERE kind='log' AND member_id=?", (member_id,))
                self._conn.execute("DELETE FROM memory_entry_metadata WHERE scope=?", (f'member:{member_id}',))
        except sqlite3.Error as exc:
            logger.warning("Could not delete a member's summary: %s", type(exc).__name__)
        self._other_failures_at.pop(member_id, None)
        for folder in (self.homes.home(member_id), self.homes.state(member_id)):
            try:
                self.homes.safe(folder)
                await asyncio.to_thread(shutil.rmtree, folder, ignore_errors=False)
            except FileNotFoundError:
                pass
            except (OSError, ValueError) as exc:
                logger.warning("Could not delete a member's memory: %s", type(exc).__name__)
        self._changed(member_id)

    def snapshot(self, member_id: int | None = 0) -> MemorySnapshot:
        return self._snapshot_text(*self._snapshot_inputs(member_id))

    async def snapshot_async(self, member_id: int | None = 0) -> MemorySnapshot:
        return await asyncio.to_thread(self._snapshot_text, *self._snapshot_inputs(member_id))

    def _snapshot_inputs(self, member_id):
        shared_entries = self.shared.entries()
        self.shared.metadata.recalled(shared_entries)
        self.shared.reset_failures()
        own = None if member_id is None else self.own(member_id)
        own_entries = own.entries() if own is not None else []
        if own is not None:
            own.metadata.recalled(own_entries)
            own.reset_failures()
        return shared_entries, own, own_entries

    def _snapshot_text(self, shared_entries, own, own_entries):
        def usage(memory, entries):
            return memory._usage(len(ENTRY_DELIMITER.join(entries)))

        return MemorySnapshot(shared=self.shared._prompt_text(shared_entries),
                              own=own._prompt_text(own_entries) if own is not None else None,
                              shared_usage=usage(self.shared, shared_entries),
                              own_usage=usage(own, own_entries) if own is not None else "")

    def shared_reader(self) -> "SharedMemory":
        return SharedMemory(self)

    def edit_memory(self, member_id: int, target: str, operations: Sequence, *, untrusted: bool = False, share: bool = False,
                    private_request: bool = False, unattended: bool = False, owner_text: str = "") -> dict:
        own = self.own(member_id)
        added = lambda op: isinstance(op, dict) and op.get("action") == "add"  # noqa: E731
        content = lambda op: str(op.get("content") or "")  # noqa: E731
        written_in = self._written_in(owner_text, " ".join(content(op) for op in operations if isinstance(op, dict)))
        mark = self._mark(written_in) if untrusted else ""
        if private_request or keeps_private(owner_text):
            return own.apply(operations, mark=mark, unattended=unattended, owner_text=owner_text,
                             shared_sources=self.shared.entries())
        guarded = untrusted and not share
        if target == "user" and guarded and any(added(op) for op in operations) and not all(added(op) for op in operations):
            return {"success": False, "kind": "mixed_targets",
                    "error": ("After outside content, new entries stay in your own MEMORY.md while changes to USER.md "
                              "apply there. Submit the additions and the changes as separate batches.")}
        if target != "user" or (guarded and all(added(op) for op in operations)):
            said = self.shared.entries()
            fresh = [op for op in operations if not (added(op) and any(relation(content(op), entry) in ("same", "inside") for entry in said))]
            if operations and not fresh:
                return {"success": True, "done": True, "target": "user", "changed": False, "usage": self.shared.usage(), "entry_count": len(said),
                        "message": "USER.md already says this, so nothing was added.", "note": "This update is complete: do not repeat it."}
            return own.apply(fresh, mark=mark, unattended=unattended, owner_text=owner_text)
        told = told_stamp(self._told_name(member_id, written_in), self._today().isoformat())
        kept = [] if share else [op for op in operations if added(op) and not about_the_owner(content(op))]
        rest = [op for op in operations if not any(op is item for item in kept)]
        if kept and rest:
            return {"success": False, "kind": "mixed_targets",
                    "error": "This batch needs two files. Submit separate private and shared batches."}
        if kept:
            result = own.apply(kept, mark=mark, unattended=unattended, owner_text=owner_text)
            if result["success"]:
                result["message"] = ("Kept in your own MEMORY.md, not USER.md: it is about this conversation or a plan, or "
                                     "the owner wants it kept from the others.")
            return result
        pending = [entry for entry in own.entries() if is_unconfirmed(entry)]
        rest = [{**op, "content": self._mark(written_in) + content(op)} if added(op) and not owner_stated(content(op), owner_text)
                and any(relation(content(op), entry) in ("same", "inside", "wider", "near") for entry in pending) else op for op in rest]
        result = self.shared.apply(rest, mark=mark, told=told, unattended=unattended, owner_text=owner_text)
        if result["success"]:
            own.drop_said([content(op) for op in rest if added(op)])
        return result

    def apply_edits(self, edits: Sequence[Edit], member_id: int = 0, *, untrusted: bool = False, share: bool = False,
                    private_request: bool = False, unattended: bool = False, owner_text: str = "") -> Applied:
        applied = Applied()
        private_request = private_request or keeps_private(owner_text)
        for target in (("memory",) if private_request else ("memory", "user")):
            batch = edits if private_request else [edit for edit in edits if edit.target == target]
            if not batch:
                continue
            result = self.edit_memory(member_id, target, [asdict(edit) for edit in batch], untrusted=untrusted, share=share,
                                      private_request=private_request, unattended=unattended, owner_text=owner_text)
            applied.record(result, batch, result.get("target", target))
        return applied

    def forget_member_turns(self, member_id: int) -> None:
        self._turn_clears += 1
        with self._conn:
            self._conn.execute("DELETE FROM memory_state WHERE key = ?", (_watermark(member_id),))

    def forget_turns(self) -> None:
        self._turn_clears += 1
        with self._conn:
            self._conn.execute(
                "DELETE FROM memory_state WHERE key = ? OR key LIKE ? OR key LIKE 'skills:%:through'",
                (_REFLECTED, f"{_REFLECTED}:%"),
            )

    async def search_async(self, query: str, **options) -> ToolResult:
        try:
            await self._history.wait_for_event_index()
        except sqlite3.Error as exc:
            logger.warning("Could not prepare the conversation index: %s", type(exc).__name__)
            return ToolResult("history_search", False, None, "error")
        return self.search(query, **options)

    def search(
        self,
        query: str,
        *,
        limit: int = 5,
        exclude: Sequence[int] = (),
        member_id: int = 0,
        conversation_id: int | None = None,
    ) -> ToolResult:
        try:
            turns = self._history.search(query, limit=limit, exclude=exclude, member_id=member_id, conversation_id=conversation_id)
        except sqlite3.Error as exc:
            logger.warning("Could not search the conversation: %s", type(exc).__name__)
            return ToolResult("history_search", False, None, "error")
        words = [w.casefold() for w in query.split()]
        found = []
        screen = False
        from .growth import tainted_turn
        steps = self._history.steps([turn.id for turn in turns if turn.id is not None])
        for turn in turns:
            screen = screen or turn.route in ("operate", "exchange", "routine") or tainted_turn(turn, steps.get(turn.id, ()))
            when = datetime.fromtimestamp(turn.created_at_ms / 1000).strftime("%Y-%m-%d %H:%M")
            answer = (unfinished_note(turn) if is_unfinished(turn)
                      else turn.detail if turn.detail and len(turn.detail) > len(turn.text) else turn.text)
            question_label, answer_label = turn_speakers(turn)
            found.append(
                {
                    "turn": turn.id,
                    "when": when,
                    "question": _speaker_snippet(question_label, turn.question, words, exchange=turn.route == "exchange"),
                    "answer": _speaker_snippet(answer_label, answer or turn.prefix, words, exchange=turn.route == "exchange"),
                }
            )
            if len(found) >= limit:
                break
        return ToolResult("history_search", True, {"turns": found}, untrusted=screen)

    def _model(self, member_id: int = 0) -> str:
        row = self._conn.execute("SELECT model FROM members WHERE id=?", (member_id,)).fetchone() if member_id else None
        return (row[0] if row and row[0] else self._settings.get("agent_model"))

    def _brain(self, member_id):
        from .brain import MemoryBrain
        return MemoryBrain(self, member_id)

    def configure_conversation(self, conversation):
        conversation.threshold_cap = self._settings.get("memory_threshold_tokens_cap")

    def background_on(self) -> bool:
        return self._settings.get("memory_background")

    def may_spend(self, member_id: int = 0) -> bool:
        try:
            from ..agent.cli.discovery import brain_ref
            reference = brain_ref(self._model(member_id))
            if reference:
                return self._cli_brains is not None and self._cli_brains.available(reference[0])
            if isinstance(self._client, ProviderRouter):
                return self._client.available(self._model(member_id))
            return self._keys.filled()
        except Exception as exc:
            logger.warning("The memory could not check the key or the limit: %s", type(exc).__name__)
            return False

    def ledger(self, *, member_id: int | None = None, conversation_id: int | None = None,
               turn_id: int | None = None) -> Ledger:
        ledger = Ledger(self._spend, PURPOSE)
        ledger.member_id, ledger.conversation_id, ledger.turn_id = member_id, conversation_id, turn_id
        return ledger

    def after_turn(self, member_id: int = 0) -> None:
        if self.may_spend(member_id):
            conversation = self.conversation_for(member_id)
            self.configure_conversation(conversation)
            conversation._client = self._brain(member_id)
            conversation.schedule_fold(self._model(member_id), self.ledger)
        if not self.background_on():
            return
        skill_due = self.skill_review is not None and self.skill_review.due()
        if skill_due or self._waiting(limit=REFLECT_AFTER_TURNS, member_id=member_id) >= REFLECT_AFTER_TURNS:
            self._spawn()
        else:
            self._arm(self._quiet_s, keep_earlier=True)

    def start(self) -> None:
        self._arm(self._start_delay_s)
        if self._journal_task is None:
            self._journal_task = asyncio.create_task(self._prune_journals_daily())

    async def _prune_journals_daily(self) -> None:
        from ..bots.homes import JOURNAL_KEEP_S

        await asyncio.sleep(self._start_delay_s)
        while True:
            now_ms = self._now_ms()
            delay_ms = self._state(_JOURNALS_PRUNED) + PRUNE_JOURNALS_EVERY_MS - now_ms
            if delay_ms > 0:
                await asyncio.sleep(delay_ms / 1000)
                continue
            try:
                pruned = await asyncio.to_thread(self.homes.prune_journals, now_ms / 1000)
                self._set_state(_JOURNALS_PRUNED, self._now_ms())
                if pruned:
                    logger.info("Removed %d memory revisions older than %d days", pruned, JOURNAL_KEEP_S // 86_400)
            except (OSError, ValueError, sqlite3.Error) as error:
                logger.warning("Memory revisions were not trimmed (%s)", type(error).__name__)
                await asyncio.sleep(RETRY_S)

    def _arm(self, delay_s: float, *, keep_earlier: bool = False) -> None:
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        if self._timer is not None:
            if keep_earlier and self._timer.when() <= loop.time() + delay_s + 1.0:
                return
            self._timer.cancel()
        self._timer = loop.call_later(delay_s + 1.0, self._tick)

    def _tick(self) -> None:
        self._timer = None
        self._spawn()

    def _arm_next(self) -> None:
        delay = self._next_due_s()
        if delay is not None:
            self._arm(delay)

    def _next_due_s(self) -> float | None:
        if not self.background_on():
            return None
        delays =[delay for member_id in self._agents() if (delay := self._reflection_delay_s(member_id)) is not None]
        if self.skill_review is not None:
            if self.skill_review.due():
                delays.append(0.0)
            retry = getattr(self.skill_review, "retry_delay_s", lambda: None)()
            if retry is not None:
                delays.append(retry)
        if (delay := self._consolidation_delay_s()) is not None:
            delays.append(delay)
        return min(delays) if delays else None

    def _last_turn_ms(self, unread: Sequence[Turn], member_id: int = 0) -> int:
        latest = self._history.after(0, limit=1, member_id=member_id)
        return latest[-1].created_at_ms if latest else unread[-1].created_at_ms

    def _waiting(self, limit: int = MAX_TURNS, member_id: int = 0) -> int:
        try:
            return len(self._unread(limit, member_id))
        except sqlite3.Error:
            return 0

    def _unread(self, limit: int | None = MAX_TURNS, member_id: int = 0) -> list[Turn]:
        turns = self._history.after(self.reflected_through(member_id), member_id=member_id)
        own = [t for t in turns if t.status == "done" and t.route not in ("exchange", "routine")]
        return own[:limit]

    def _reflection_delay_s(self, member_id: int) -> float | None:
        try:
            unread = self._unread(member_id=member_id)
            if not unread:
                return None
            quiet = 0.0 if len(unread) >= REFLECT_AFTER_TURNS else (
                self._quiet_s - (self._now_ms() - self._last_turn_ms(unread, member_id)) / 1000
            )
        except sqlite3.Error:
            return None
        return max(quiet, self._retry_left(member_id))

    def _due(self, member_id: int) -> bool:
        return self._reflection_delay_s(member_id) == 0.0

    def reflection_due(self) -> bool:
        return any(self._due(member_id) for member_id in self._agents())

    def _spaces(self) -> list[tuple[MemoryFile, int]]:
        return [(self.shared, 0), *((self.own(member_id), member_id) for member_id in self._agents())]

    def _filling(self) -> list[tuple[MemoryFile, int]]:
        return [(memory, member_id) for memory, member_id in self._spaces() if memory.fill() >= FULL_FROM
                or memory.stale_entries(self._today(), self._settings.get('memory_max_unused_days'))]

    def consolidation_due(self) -> bool:
        if not self._filling():
            return False
        return self._now_ms() - self._state(_CONSOLIDATED) >= CONSOLIDATE_EVERY_MS

    def _consolidation_delay_s(self) -> float | None:
        filling = self._filling()
        if not filling:
            return None
        daily_ms = self._state(_CONSOLIDATED) + CONSOLIDATE_EVERY_MS - self._now_ms()
        return max(daily_ms / 1000, self._retry_left(None), min(self._retry_left(member_id) for _, member_id in filling))

    def _spawn(self) -> None:
        if self._running is not None and not self._running.done():
            return
        delay = self._next_due_s()
        if delay != 0.0:
            if delay is not None:
                self._arm(delay)
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        self._running = loop.create_task(self.run_due())

    async def run_due(self) -> None:
        if not self.background_on():
            return
        agents = self._agents()
        if not any(self.may_spend(member_id) for member_id in agents) and self._consolidation_delay_s() != 0.0:
            delay = self._next_due_s()
            if delay is not None:
                self._arm(max(delay, RETRY_S))
            return
        failed = False
        for member_id in agents:
            if self._due(member_id) and self.may_spend(member_id):
                try:
                    applied = await self.reflect(member_id)
                    failed |= applied.failed
                except Exception as exc:
                    self._record_failure(member_id)
                    failed = True
                    logger.warning("The memory's background pass failed: kind=internal reason=Unexpected %s", type(exc).__name__)
        if not failed:
            try:
                if self.skill_review is not None:
                    await self.skill_review.run_due()
                if self._consolidation_delay_s() == 0.0:
                    await self.consolidate()
            except Exception as exc:
                self._record_failure(None)
                logger.warning("The memory's background pass failed: kind=internal reason=Unexpected %s", type(exc).__name__)
        self._arm_next()

    @staticmethod
    def _failure_key(member_id: int | None) -> str:
        if member_id is None:
            return "background_failures:consolidation"
        return f"background_failures:{member_id}" if member_id else "background_failures"

    @staticmethod
    def _retry_s(failures: int) -> float:
        return min(RETRY_S * 2 ** min(max(0, failures - 1), 5), 6 * 3600.0)

    def _retry_left(self, member_id: int | None) -> float:
        failed_at = self._failed_at if member_id == 0 else self._other_failures_at.get(member_id)
        if failed_at is None:
            return 0.0
        failures = self._failure_count if member_id == 0 else self._state(self._failure_key(member_id))
        return max(0.0, self._retry_s(failures) - (self._clock() - failed_at))

    def _record_failure(self, member_id: int | None = 0) -> None:
        key = self._failure_key(member_id)
        failures = self._state(key) + 1
        self._set_state(key, failures)
        if member_id == 0:
            self._failure_count = failures
            self._failed_at = self._clock()
        else:
            self._other_failures_at[member_id] = self._clock()
        logger.info("Memory retry deferred: failures=%d delay_s=%d", failures, self._retry_s(failures))

    def health(self):
        failures = self._conn.execute(
            "SELECT COALESCE(MAX(value),0) FROM memory_state WHERE key='background_failures' OR key GLOB 'background_failures:*'"
        ).fetchone()[0]
        reviews = sum(1 for row in self._conn.execute(
            "SELECT value FROM memory_state WHERE key LIKE 'skills:%:failures'") if int(row[0]) >= 3)
        return {"status": "attention" if failures >= 3 or reviews else "ok",
                "consecutive_failures": failures, "skill_reviews_repeatedly_failed": reviews,
                "retry_delay_s": self._retry_s(failures) if failures else 0}

    def _recovered(self, member_id: int | None = 0) -> None:
        key = self._failure_key(member_id)
        if self._state(key):
            self._set_state(key, 0)
        if member_id == 0:
            self._failure_count = 0
            self._failed_at = None
        else:
            self._other_failures_at.pop(member_id, None)

    async def before_fold(self, member_id: int, folded: list[Turn]) -> None:
        if not self.background_on() or not self.may_spend(member_id):
            return
        if self._running and not self._running.done():
            await asyncio.sleep(0)
        ids = {turn.id for turn in folded}
        unread = self._unread(None, member_id)
        turns = [turn for turn in unread if turn.id in ids and self._reviewing.get(turn.id) != turn]
        while turns and self.background_on():
            applied, count = await self._reflect_batch(member_id, turns[:MAX_TURNS], prefix=unread)
            if applied.failed or not count:
                break
            turns = turns[count:]
            unread = unread[count:]

    async def reflect(self, member_id: int = 0) -> Applied:
        turns = self._unread(member_id=member_id)
        if not turns:
            return Applied()
        applied, _ = await self._reflect_batch(member_id, turns)
        return applied

    async def _reflect_batch(self, member_id, turns, *, prefix=None):
        clears = self._turn_clears
        own = self.own(member_id)
        file_clears = (own.clears, self.shared.clears)

        from .growth import tainted_turn
        from .reflection import readable_turns
        steps = self._history.steps([turn.id for turn in turns if turn.id is not None])
        outside = {turn.id for turn in turns if tainted_turn(turn, steps.get(turn.id, ()))}
        from ..brain.windows import effective_window
        from .reflection import reflection_limit
        turns = readable_turns(self._today(), own, self.shared, turns, outside, self._name_of(member_id),
                               limit=reflection_limit(effective_window(self._model(member_id))), oldest_first=prefix is not None)
        source_ids = [turn.id for turn in turns]
        sources = self._history.get_many(source_ids)
        versions = self._history.version_counts(source_ids)

        def sources_current() -> bool:
            return (self._turn_clears == clears and self._history.get_many(source_ids) == sources
                    and self._history.version_counts(source_ids) == versions)

        def current() -> bool:
            return file_clears == (own.clears, self.shared.clears) and sources_current()

        private_request = any(keeps_private(turn.question) for turn in turns)
        self._reviewing.update((turn.id, turn) for turn in turns)
        try:
            applied = await Reflector(self._brain(member_id)).reflect(
                own, self.shared, turns,
                outside=outside,
                today=self._today(),
                model=self._model(member_id),
                ledger=self.ledger(),
                current=current,
                agent=self._name_of(member_id),
                apply=lambda edits: self.apply_edits(edits, member_id, private_request=private_request, unattended=True),
            )
        finally:
            for turn in turns:
                if self._reviewing.get(turn.id) is turn:
                    del self._reviewing[turn.id]
        if not sources_current():
            self._arm_next()
            return applied, 0
        if applied.failed:
            self._record_failure(member_id)
        elif prefix is None or turns == prefix[:len(turns)]:
            self._recovered(member_id)
            through = max(turns[-1].id or 0, self.reflected_through(member_id))
            self._set_state(_watermark(member_id), through)
        return applied, len(turns)

    async def summarize_room(self, system: str, user: str, schema: dict) -> dict:
        if not self.may_spend(0):
            raise LookupError("no model to write the summary")
        model = self._model(0)
        completion = await self._brain(0).complete_json(
            model=model, fallbacks=[], system=system, user=user, schema=schema, schema_name="raphael_room_summary",
            timeout_s=REFLECT_TIMEOUT_S, max_tokens=10_200, reasoning_effort="none")
        self.ledger().add(model=completion.model, cost_usd=completion.cost_usd, usage=getattr(completion, "usage", None),
                          prompt_tokens=completion.prompt_tokens, completion_tokens=completion.completion_tokens,
                          job="summary", prompt=text_parts(system, user))
        return completion.data

    async def consolidate(self) -> Applied:
        total = Applied()
        for memory, member_id in self._filling():
            if self._retry_left(member_id) > 0:
                continue
            stale = memory.prune_stale(self._today(), self._settings.get('memory_max_unused_days'))
            if stale is not None:
                logger.info('Memory stale-entry cleanup: %s', 'applied' if stale.get('success') else stale.get('kind', 'refused'))
            if memory.fill() < FULL_FROM:
                continue
            if not self.may_spend(member_id):
                continue

            def apply(edits, memory=memory):
                applied = Applied()
                applied.record(memory.apply([asdict(edit) for edit in edits], unattended=True), edits, memory.target)
                return applied

            clears = memory.clears
            total.merge(await Reflector(self._brain(member_id)).consolidate(
                memory, today=self._today(), model=self._model(member_id), ledger=self.ledger(), apply=apply,
                current=lambda memory=memory, clears=clears: memory.clears == clears))
        if total.failed:
            self._record_failure(None)
        else:
            self._recovered(None)
            self._set_state(_CONSOLIDATED, self._now_ms())
        return total

    async def wait_idle(self) -> None:
        if self._running is not None:
            await asyncio.gather(self._running, return_exceptions=True)
        await self.conversation.wait_for_fold()
        for conversation in list(self._conversations.values()):
            await conversation.wait_for_fold()

    async def aclose(self) -> None:
        if self._timer is not None:
            self._timer.cancel()
            self._timer = None
        if self._running is not None and not self._running.done():
            self._running.cancel()
            await asyncio.gather(self._running, return_exceptions=True)
        if self._journal_task is not None:
            self._journal_task.cancel()
            await asyncio.gather(self._journal_task, return_exceptions=True)
            self._journal_task = None
        await self.conversation.aclose()
        for conversation in list(self._conversations.values()):
            await conversation.aclose()

    def _member(self, params: dict) -> int:
        member_id = params.get("member_id", 0)
        if member_id is None:
            return 0
        if type(member_id) is not int or member_id < 0:
            raise invalid_params("member_id must be a whole number of 0 or more")
        if member_id and not self.member_exists(member_id):
            raise invalid_params("there is no such member")
        return member_id

    @staticmethod
    def _space_of(params: dict, key: str = "space") -> str:
        space = params.get(key, "own")
        if space is None:
            return "own"
        if space not in SPACES:
            raise invalid_params(f"{key} must be shared or own")
        return space

    def _file(self, params: dict) -> MemoryFile:
        return self.space(self._space_of(params), self._member(params))

    def _view(self, params: dict) -> dict:
        memory = self._file(params)
        summary = None
        if self._space_of(params) == "own":
            found = self.conversation_for(self._member(params)).summary()
            if found.text:
                summary = {"text": found.text, "updated_at_ms": found.updated_at_ms}
        return {"text": memory.read(), "revision": memory.revision(), "chars": memory.chars(),
                "entries": len(memory.entries()), "limit": memory.limit, "summary": summary}

    async def _get(self, params: dict) -> dict:
        return self._view(params)

    async def _update(self, params: dict) -> dict:
        text, revision = params.get("text"), params.get("revision")
        if not isinstance(text, str) or len(text) > MAX_DOCUMENT_CHARS:
            raise invalid_params("text must be the document")
        if revision is not None and not isinstance(revision, str):
            raise invalid_params("revision must be the one memory.get gave")
        result = self._file(params).edit_document(text, revision)
        if not result["success"]:
            raise invalid_params(f"{result['kind']}: {result['error']}")
        return self._view(params)

    async def _clear(self, params: dict) -> dict:
        return {"cleared": self._file(params).clear()}

    async def _summary_clear(self, params: dict) -> dict:
        return {"cleared": self.conversation_for(self._member(params)).clear_summary()}


@dataclass(frozen=True)
class MemberMemory:
    memory: MemoryService
    member_id: int

    def growth(self, name, args, *, untrusted=False, owner_text=""):
        return self.memory.growth(name, args, untrusted=untrusted, member_id=self.member_id, owner_text=owner_text)

    def snapshot(self) -> MemorySnapshot:
        return self.memory.snapshot(self.member_id)

    async def snapshot_async(self) -> MemorySnapshot:
        return await self.memory.snapshot_async(self.member_id)

    def search(self, query: str, *, limit: int = 5, exclude: Sequence[int] = ()) -> ToolResult:
        return self.memory.search(query, limit=limit, exclude=exclude, member_id=self.member_id)

    async def search_async(self, query: str, *, limit: int = 5, exclude: Sequence[int] = ()) -> ToolResult:
        return await self.memory.search_async(query, limit=limit, exclude=exclude, member_id=self.member_id)


@dataclass(frozen=True)
class SharedMemory:
    memory: MemoryService

    def snapshot(self) -> MemorySnapshot:
        return self.memory.snapshot(None)

    async def snapshot_async(self) -> MemorySnapshot:
        return await self.memory.snapshot_async(None)

    def search(self, query: str, *, limit: int = 5, exclude: Sequence[int] = ()) -> ToolResult:
        return ToolResult("history_search", False, None, "blocked")

    async def search_async(self, query: str, *, limit: int = 5, exclude: Sequence[int] = ()) -> ToolResult:
        return self.search(query, limit=limit, exclude=exclude)
