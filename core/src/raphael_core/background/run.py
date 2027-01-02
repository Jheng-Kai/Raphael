import asyncio
from ..computer.local_tools import command_context, run_context
import hashlib
import json
import logging
import sqlite3
import time
from collections.abc import Awaitable, Callable, Sequence
from contextlib import AbstractContextManager, nullcontext
import dataclasses
from dataclasses import dataclass, replace
from http import HTTPStatus
from typing import Any, Protocol, TypeVar
from uuid import uuid4

from ..agent.drafts import DRAFT_FIRST_NOTE, sends_message
from ..agent.effects import Effect, EffectReceipts, builtin_writes, call_event_id, tool_deadline
from ..agent.failure import failure_kind
from ..failures import Failure
from ..agent.gate import BUILTIN_SERVER, OUTSIDE_READS, ToolGate, WEB_ACTIONS
from ..agent.ledger import Ledger
from ..agent.permissions import refusal_key
from ..agent.plugins import SAID_WHOLE, PluginResult
from ..agent.chat_messages import SEND, Delivery
from ..agent.persona import PREFIXES
from ..agent.progress_updates import OwnerHandover, ProgressUpdates
from ..worker.guards import argument_refusal, neutralize, schema_of, wrap_untrusted
from ..brain.prompt_cache import cache_options
from ..agent.steps import reason_of
from ..agent.policy import Action, Approval, NotApproved, Tier, UnknownTool
from ..agent.safety import ASK, DENY, PASS, Screening, rule_lead
from ..agent.team import ASK_MEMBER, TEAM_TOOLS
from ..agent.card_tools import CARD_TOOLS, data_card
from ..agent.tools import ToolResult, Tools
from ..agent.offer_search import read_offers, SEARCHES, failed as search_failed, search_offers
from ..agent.trip import show_trip
from ..brain.catalog import LLM, find
from ..brain.model_ref import short_name
from ..brain.openrouter import OpenRouterError, TextCompletion
from ..brain.providers.base import ModelProvider
from ..brain.providers.registry import for_purpose
from ..conversation_language import chat_language
from ..brain.pricing import builtin_catalog
from ..computer.vm_catalog import NOTICES
from ..brain.spend import SpendTracker
from ..integrations.pool import McpPool
from ..integrations.descriptor import HELD_DESCRIPTOR
from ..protocol import WORKER_STOPPED, RpcError, invalid_params
from ..retry_utils import MODEL_SILENCE_S, Outage
from ..services.attachments import Attachment
from ..services.file_reader import index_refusal, read_window, window_refusal
from ..services.web import OFFSET_REFUSAL, read_offset
from ..services.urls import SeenUrls
from ..brain.windows import remember
from ..worker.context import CONTEXT_OVERFLOW, SummaryCut, is_context_overflow, provider_window, reply_reserve, smaller_output, tool_tokens
from ..worker.loop import image_parts, with_screenshots
from ..worker.loop import MORE_ROOM, REPLY_TOKENS, WAITING, WRAP_UP, FINAL_REPORT, Stop, ToolOutcome, name_calls, remaining_output, preserve_result, result_text
from ..worker.makeup import prompt_parts, text_parts
from ..worker.stall_guards import LENGTH, PAUSE
from ..worker.tool_guardrails import NEVER_RAN, command_failure
from ..worker.tool_results import CHECK_EXISTING_EFFECT, ResultClass
from ..members.activity import current, tool_step
from .outcomes import worker_trace
from .routine_outcome import REFUSED_KINDS, check_result
from .routine_report import record as record_refusal
from .snapshot import BUILTIN, FIND, MCP, NOTHING_FITS, USE, USE_REFUSALS, USE_TOOL, Snapshot, ToolRef
from .tasks import TaskStore

logger = logging.getLogger(__name__)

T = TypeVar("T")

CHAT_MAX_TOKENS = REPLY_TOKENS
SUMMARY_TIMEOUT_S = 120.0
_PAID_TOOLS = ("web_search", "read_attachment", ASK_MEMBER)


UNKNOWN_COST_FLOOR_USD = 0.02
_CHARS_PER_TOKEN = 3.0
CEILING_PATIENCE = 3


def task_cache_session(task) -> str | None:
    if task is None:
        return None
    if task.scope == "room" and task.room_id is not None:
        return f"raphael-room-{task.room_id}-{task.thread_id}-{task.member_id}"
    return f"raphael-task-{task.root_task_id or task.id}"


def estimate_cost(model: str, request_chars: int) -> float:
    if model.startswith("@chatgpt:"):
        return 0.0
    entry = find(builtin_catalog(), LLM, model)
    price = None if entry is None else entry.price
    if price is None or price.input_per_mtok is None or price.output_per_mtok is None:
        return UNKNOWN_COST_FLOOR_USD
    tokens_in = request_chars / _CHARS_PER_TOKEN
    cost = (tokens_in * price.input_per_mtok + CHAT_MAX_TOKENS * price.output_per_mtok) / 1_000_000
    return cost


@dataclass(frozen=True)
class RunLimits:
    model_calls: int = 1000
    tool_calls: int = 2000
    seconds: float = 1800.0


def stopped(kind: str, detail: str | None = None, *, window: int | None = None, not_sent: bool = False) -> RpcError:
    data = {"stop": kind, "detail": detail, **({"window": window} if window is not None else {})}
    if not_sent:
        data["not_sent"] = True
    return RpcError(WORKER_STOPPED, "The task may not go on", data)


async def summary_reply(client: ModelProvider, model: str, *, system: str, user: str, max_tokens: int,
                        ledger: Ledger) -> TextCompletion:
    call = dict(model=model, system=system, user=user, timeout_s=SUMMARY_TIMEOUT_S,
                max_tokens=max_tokens, reasoning_effort="none")
    memory = for_purpose(client, "memory")
    async def ask(provider: ModelProvider, reference: str) -> TextCompletion:
        request = ledger.request(reference, estimate_cost(reference, len(system) + len(user)), job="summary")
        began = time.perf_counter()
        request.sent()
        try:
            reply = await provider.chat_text(**call)
        except asyncio.CancelledError:
            request.cut()
            raise
        except Exception as error:
            request.failed(error)
            raise
        request.paid(model=reply.model, cost_usd=reply.cost_usd, usage=getattr(reply, "usage", None),
                     prompt_tokens=reply.prompt_tokens, completion_tokens=reply.completion_tokens,
                     ms=_ms(began), prompt=text_parts(system, user))
        if getattr(reply, "finish_reason", "") == LENGTH:
            raise SummaryCut
        return reply

    return await ask(memory, memory.model_for(model) if memory is not client else model)


REPEAT_REFUSED_AT = 2


def _outcome_of(result: PluginResult) -> str:
    if result.ok:
        return "ok"
    if result.kind == "timeout":
        return "timeout"
    if result.kind == "cancelled":
        return "cancelled"
    if result.kind in ("blocked", "changed", "descriptor_changed", "gone", "approval_required", "secret_store", "forbidden"):
        return "blocked"
    return "error"


def _refused() -> dict[str, Any]:
    return {"ok": False, "kind": "blocked", "content": "", "truncated": False}


FORBIDDEN_BY_RULE = (
    "The owner's safety rule 「{rule}」 forbids this call, so it was not made. Do not try it another "
    "way: do the rest of the task without it, and say in the report what was not done."
)
OWNER_SAID_NO = (
    "The owner said no to this call, so it was not made. Do not make it or anything like it: do "
    "the rest of the task without it, and say in the report what was not done."
)
OWNER_SAID_NO_BEFORE = (
    "The owner already said no to a call of this task, so this one was not made either: a way round a no "
    "is not tried. Do the rest of the task without it, and say in the report what was not done."
)
NO_ANSWER = (
    "Nobody answered in time (thirty minutes), so this call was not made; it was not refused. Do the rest without it, "
    "and say in the report what was not done and that the owner can ask again."
)
NO_ANSWER_BEFORE = (
    "Nobody answered an earlier question about this tool in time, so this call was not made and is not asked again. "
    "Do the rest without it, and say in the report what was not done."
)
NOT_MADE_WHILE_WAITING = (
    "This call was not made: the task paused for the owner's answer to an earlier call of the same "
    "reply. Make it again if it is still needed."
)


@dataclass
class Waiting:
    alias: str
    ref: ToolRef
    arguments: dict
    call_id: str
    tier: Tier
    screening: Screening
    scopes: list | None = None
    directory: str = ""
    facts: dict | None = None
    owner_card: str | None = None
    effect_id: str | None = None
    owner_step: dict | None = None
    recheck: Callable | None = None

    @property
    def receipt_id(self):
        return self.effect_id or self.call_id

    @property
    def live(self):
        return None if self.screening.descriptor is None else self.screening.descriptor.tool


def continued(messages: Sequence[dict], waiting_call: str, content: str, *, images=()) -> list[dict]:
    out = [dict(message) for message in messages]
    last = next(
        (n for n in range(len(out) - 1, -1, -1) if out[n].get("role") == "assistant"), None
    )
    if last is None:
        return out
    waiting_name = None
    answered = {m.get("tool_call_id") for m in out[last + 1 :] if m.get("role") == "tool"}
    for call in out[last].get("tool_calls") or []:
        call_id = call.get("id") if isinstance(call, dict) else None
        if not isinstance(call_id, str) or call_id in answered:
            continue
        function = call.get("function") if isinstance(call.get("function"), dict) else {}
        name = str(function.get("name", ""))
        if call_id == waiting_call:
            waiting_name = name
        text = (
            content
            if call_id == waiting_call
            else wrap_untrusted(name, NOT_MADE_WHILE_WAITING, ok=False)
        )
        insert = next((i for i in range(last + 1, len(out)) if out[i].get("role") == "user"), len(out))
        out.insert(insert, {"role": "tool", "tool_call_id": call_id, "content": text})
    if images and waiting_name is not None:
        return with_screenshots(out, [(waiting_call, waiting_name, images)], batch_start=last)
    return out


class TaskRun:
    def __init__(
        self,
        *,
        task_id: int,
        language: str,
        model: str,
        limits: RunLimits,
        snapshot: Snapshot,
        client: ModelProvider,
        gate: ToolGate,
        tools: Tools,
        ledger: Ledger,
        store: TaskStore,
        spend: SpendTracker,
        monthly_limit: Callable[[], float | None],
        city: Callable[[], str],
        changed: Callable[[], None] = lambda: None,
        progress: Callable[[str], None] = lambda text: None,
        clock: Callable[[], float] = time.monotonic,
        memory: "MemoryReader | None" = None,
        request: str = "",
        attachments: Sequence[Attachment] = (),
        team: "TeamCall | None" = None,
        can_wait: bool = False,
        diagnostics: Callable[[], dict] | None = None,
        cost_cap: Callable[[], float] | None = None,
        owner_tool=None,
        attachment_store=None,
        artifact=lambda payload: None,
        reply=None,
        context_window: int | None = None,
    ) -> None:
        self._attachment_store, self._artifact = attachment_store, artifact
        self.activity = current()
        self._cost_cap = cost_cap
        self.spent_by_children = 0.0
        self._wrapped_up = False
        self.ceiling: str | None = None
        self.scope: Callable[[], AbstractContextManager] = nullcontext
        self._owner_tool = owner_tool
        self._memory = memory
        self._memory_untrusted = bool(attachments) or any(
            step.tool in OUTSIDE_READS
            or step.server not in (None, "", BUILTIN_SERVER) or step.detail == "external_content"
            for step in store.steps(task_id))
        self.outside_request = False
        self.told_by_member = False
        self.asked_here = False
        self.ended_work: Callable[[], str] = str
        self._diagnostics = diagnostics
        self._team = team
        self.handoff_receipts = []
        self.model_failure: Failure | None = None
        self.can_wait = can_wait
        self.waiting: Waiting | None = None
        self._declined: set[str] = set()
        self._unanswered: set[str] = set()
        self._denied: set[str] = set()
        self.attachments = list(attachments)
        self.seen_urls = SeenUrls([request])
        self._request = request
        self.tool_allowed = lambda _key, _arguments=None: True
        self.task_id = task_id
        self.language = language
        self.model = model
        self.limits = limits
        self.snapshot = snapshot
        self.context_window = context_window
        self.ledger = ledger
        self.ledger.affordable = self._affordable
        self._output_limit: int | None = None
        self.model_calls = 0
        self.tool_calls = 0
        self.call_ids: set[str] = set()
        self.acted = False
        self.succeeded: set[str] = set()
        self.files_changed: list[str] = []
        self.attachment_outputs: dict[str, dict] = {}
        self._failed_calls: dict[tuple[str, str], tuple[str, int]] = {}
        self._failures_told: dict[tuple[str, str], str] = {}
        self.last_refused: tuple[str, str] | None = None
        self.cancelled = False
        self.timed_out = False
        self.call_cut_off = False
        self._client = client
        self._gate = gate
        self._tools = tools
        self._store = store
        from ..worker.turn_waits import TurnWaits
        self.waits = TurnWaits(getattr(store, "_conn", None), task_id=task_id)
        self._effects = EffectReceipts(store._conn)
        initial = store.get(task_id)
        owner_text = request if (initial and initial.scope == "private" and initial.dispatch_policy != "alarm" and
            initial.routine_id is None and initial.from_member_id is None and initial.parent_task_id is None) else ""
        self.origin_routine_id = store.origin_routine_id(initial)
        self.from_routine = self.origin_routine_id is not None
        self.can_wait = self.can_wait and not self.from_routine
        self.denials = []
        self.routine_denials = []
        self.offers = []
        self.unfinished = {}
        self.owner_joined = False
        self.memory_messages = [owner_text] if owner_text and not self.from_routine else []
        self.generation = initial.generation if initial else 0
        self._spend = spend
        self._monthly_limit = monthly_limit
        self._city = city
        self._changed = changed
        self._progress, self._reply = progress, reply
        self.delivery: Delivery | None = None
        self.published = 0
        self.updates: ProgressUpdates | None = None
        self.handover = OwnerHandover()
        self.public_progress = ""
        self.public_progress_at_ms = 0
        self.action = lambda name, arguments: nullcontext()
        self._clock = clock
        self.deadline = clock() + limits.seconds
        self._live: set[asyncio.Task[Any]] = set()
        self._in_plugin_call = False
        self.pool = McpPool()
        self._turn = asyncio.Lock()
        self.room_budget = None
        self.room_speech = False
        self.owner_language: str | None = None
        self.tool_seconds: float | None = None
        self.stalled = False
        self.owner_read: Callable[[int], None] = lambda ticket: None
        self.owner_withdrawn: Callable[[int], bool] = lambda ticket: False

    def cancel(self) -> None:
        self.cancelled = True
        self.waits.cancel()
        if self._in_plugin_call:
            self.call_cut_off = True
        for task in list(self._live):
            task.cancel()

    async def _guarded(self, work: Awaitable[T]) -> T:
        task = asyncio.ensure_future(work)
        self._live.add(task)
        try:
            return await task
        except asyncio.CancelledError:
            if self.cancelled and task.cancelled():
                raise stopped("cancelled") from None
            raise
        finally:
            self._live.discard(task)
            if not task.done():
                task.cancel()

    def _affordable(self, pending: float = 0.0) -> bool:
        spent = self.ledger.total + self.spent_by_children + pending
        return not (self.cancelled or self.ceiling or self._clock() >= self.deadline
                    or (self._cost_cap is not None and spent >= self._cost_cap())
                    or (self.room_budget is not None and (spent >= self.room_budget() or self._spend.is_over(self._monthly_limit()))))

    def _check(self, *, model: bool = False, tool: bool = False, paid: bool = False, final: bool = False) -> None:
        current = self._store.get(self.task_id)
        if self.cancelled or (current and (current.generation != self.generation or current.state in ("cancelled", "interrupted"))):
            raise stopped("cancelled")
        if final:
            return
        if self.ceiling:
            raise stopped(self.ceiling)
        if self._clock() >= self.deadline:
            self.stalled = True
            raise stopped("limit_time", not_sent=True)
        spent = self.ledger.total + self.spent_by_children
        if (model or paid) and self._cost_cap is not None and spent >= self._cost_cap():
            raise stopped("limit_cost")
        if self.room_budget is not None:
            if spent >= self.room_budget():
                raise stopped("limit_cost")
            if self._spend.is_over(self._monthly_limit()):
                raise stopped("limit_month")
        if model and self.model_calls >= self.limits.model_calls:
            raise stopped("limit_model")
        if tool and self.tool_calls >= self.limits.tool_calls:
            raise stopped("limit_tool")

    def _remaining_s(self) -> float:
        return max(self.deadline - self._clock(), 0.0)

    def remaining_s(self) -> float:
        return self._remaining_s()

    def touch(self, waiting: float = 0.0) -> None:
        self.deadline = self._clock() + self.limits.seconds + waiting

    async def watch(self, start: Callable[[], Awaitable[T]], *, extra: float = 0.0, stalled: Callable[[], Any] | None = None) -> T:
        task = asyncio.ensure_future(start())
        try:
            while True:
                wait = self.deadline + extra - self._clock()
                if wait <= 0:
                    if stalled is not None:
                        stalled()
                        await asyncio.gather(task, return_exceptions=True)
                    raise TimeoutError
                done, _ = await asyncio.wait({task}, timeout=wait)
                if done:
                    return task.result()
        finally:
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)

    def reopen(self) -> None:
        self.touch()
        self.timed_out = self.stalled = False
        self.waiting = None
        self.pool = McpPool()
        if self.updates is not None:
            self.updates.restart()

    def _step(self, **fields: Any) -> int | None:
        step_id = None
        try:
            step_id = self._store.add_step(self.task_id, **fields)
            self._store.progress(
                self.task_id,
                model_calls=self.model_calls,
                tool_calls=self.tool_calls,
                cost_usd=self.ledger.total,
            )
        except sqlite3.Error as exc:
            logger.warning("Could not write down a step: %s", type(exc).__name__)
        self._changed()
        return step_id

    def _end_step(self, step_id: int | None, **fields: Any) -> None:
        if step_id is None:
            self._step(kind="tool", **fields)
            return
        try:
            self._store.update_step(
                step_id,
                outcome=fields["outcome"],
                tier=fields.get("tier"),
                ms=fields.get("ms", 0),
                reason=fields.get("reason"),
                detail=fields.get("detail"),
                cost_usd=fields.get("cost_usd"),
            )
            self._store.progress(
                self.task_id,
                model_calls=self.model_calls,
                tool_calls=self.tool_calls,
                cost_usd=self.ledger.total,
            )
        except sqlite3.Error as exc:
            logger.warning("Could not write down a step: %s", type(exc).__name__)
        self._changed()

    async def chat(self, params: dict) -> dict:
        messages = params.get("messages")
        if not isinstance(messages, list) or not all(isinstance(m, dict) for m in messages):
            raise invalid_params("messages must be a list of messages")
        if not messages:
            raise invalid_params("messages is empty")
        room = params.get("room", 1)
        if type(room) is not int or not 1 <= room <= MORE_ROOM:
            raise invalid_params("room must be a small whole number")
        max_tokens = params.get("max_tokens")
        if max_tokens is not None and (type(max_tokens) is not int or max_tokens <= 0):
            raise invalid_params("max_tokens must be a positive whole number")
        request_chars = 0
        image_chars = 0
        for message in messages:
            content = message.get("content")
            if isinstance(content, list):
                request_chars += len(json.dumps({key: value for key, value in message.items() if key != "content"}, ensure_ascii=False))
                for part in content:
                    if isinstance(part, dict) and part.get("type") == "image_url" and isinstance(part.get("image_url"), dict) and isinstance(url := part["image_url"].get("url"), str) and url.startswith("data:image/"):
                        image_chars += len(url)
                    else:
                        request_chars += len(json.dumps(part, ensure_ascii=False))
            else:
                request_chars += len(json.dumps(message, ensure_ascii=False))
        async with self._turn:
            if messages[-1].get("role") == "user" and messages[-1].get("content") in (WRAP_UP, FINAL_REPORT):
                return await self._wrap_up(messages, request_chars, max_tokens=max_tokens)
            if image_chars > 14_000_000:
                raise stopped("limit_model")
            return await self._chat(messages, request_chars, room, max_tokens=max_tokens, reminder=params.get("reminder") is True)

    async def summarize(self, params: dict) -> dict:
        system, user, max_tokens = params.get("system"), params.get("user"), params.get("max_tokens")
        if not isinstance(system, str) or not isinstance(user, str) or type(max_tokens) is not int or max_tokens <= 0:
            raise invalid_params("system and user must be strings and max_tokens a positive whole number")
        async with self._turn:
            self._check(paid=True)
            try:
                reply = await self._guarded(summary_reply(self._client, self.model, system=system, user=user,
                                                          max_tokens=max_tokens, ledger=self.ledger))
            except SummaryCut:
                self.touch()
                return {"text": "", "cut_off": True}
            self.touch()
            return {"text": reply.text}

    def offer_messages(self, task, history, cli):
        if task.mode in ("consult", "work"):
            return ""
        piece = task.mode == "delegate"
        self.delivery = Delivery(self._reply, piece=piece, prefix=PREFIXES[self.language].notice, language=self.language,
                                 quiet=bool(task.routine_id or task.room_id), woken=task.dispatch_policy == "alarm" and not task.room_id,
                                 waiting=lambda: self.cancelled or self.waiting is not None)
        if task.turn_id and not piece:
            self.delivery.restore(item["text"] for item in history.messages([task.turn_id]).get(task.turn_id, [])
                                  if item["kind"] == "reply")
            self.published = len(self.delivery.sent)
            if self.published and self.updates:
                self.updates.shown()
        self.snapshot.definitions.append(self.delivery.definition)
        self.snapshot.definitions.sort(key=lambda item: item["function"]["name"])
        return "" if cli else self.delivery.rules

    def answered(self, text, *, incomplete=False):
        if self.delivery and self.delivery.answered(text, self.language, plain=True, incomplete=incomplete):
            self.delivery.received()
            if self.updates:
                self.updates.shown()

    async def _wrap_up(self, messages: list[dict], request_chars: int, *, max_tokens: int | None = None) -> dict:
        self._check(final=True)
        if self._wrapped_up:
            raise stopped("limit_model")
        if self.room_speech and self.stalled:
            raise stopped("limit_time")
        self._wrapped_up = True
        self.touch()
        return await self._chat(messages, request_chars, wrap_up=True, max_tokens=max_tokens)

    async def _chat(self, messages: list[dict], request_chars: int, room: int = 1, *,
                    wrap_up: bool = False, max_tokens: int | None = None, reminder=False) -> dict:
        self._check(model=True, paid=True, final=wrap_up)
        previous_tools = list(self.snapshot.definitions)
        previous_tool_tokens = tool_tokens(previous_tools) if max_tokens is not None and not wrap_up else 0
        self.model_calls += 1
        self.model_failure = None
        began = time.perf_counter()
        request = retry_of = None
        try:
            from ..failures import PATIENT_WAITS, RETRY_WAITS, classify
            from ..agent.narration import OUTPUT_HINT_RETRIES
            output_hints = 0
            outage = Outage(RETRY_WAITS, PATIENT_WAITS, patient_ok=self.acted and not self.room_speech)
            while True:
                remaining = self._remaining_s()
                output = (reply_reserve(self.context_window) if self.context_window else CHAT_MAX_TOKENS) * room
                try:
                    if retry_of and self.delivery:
                        self.delivery.retry()
                    task = self._store.get(self.task_id)
                    self.snapshot.refresh_plugins(self._gate.plugins, task.member_id if task else 0)
                    tools = [] if wrap_up else self.snapshot.definitions
                    output_room = remaining_output(self.context_window, messages, tools, measured=max_tokens,
                                                   previous_tools=previous_tool_tokens, limit=self._output_limit)
                    if output_room is not None:
                        output = min(output, output_room)
                    if output <= 0:
                        raise stopped("failed", CONTEXT_OVERFLOW)
                    request = self.ledger.request(self.model, estimate_cost(self.model, request_chars), retry_of,
                                                  window=self.context_window)
                    request.sent()
                    turn = await self._guarded(asyncio.wait_for(self._client.chat_tools(
                        model=self.model,
                        fallbacks=[],
                        messages=messages,
                        tools=tools,
                        timeout_s=min(MODEL_SILENCE_S, remaining),
                        max_tokens=output,
                        output_room=output_room,
                        reasoning_effort="none",
                        **cache_options(task_cache_session(task), "5m"),
                    ), remaining))
                    break
                except RpcError:
                    raise
                except Exception as error:
                    failure = classify(error)
                    if request is not None:
                        retry_of = request.failed(error, lost=failure.kind == "timeout") or retry_of
                        request = None
                    if reminder:
                        raise
                    if (smaller := smaller_output(error, getattr(error, "attempted_output", output))) is not None:
                        if output_hints == OUTPUT_HINT_RETRIES:
                            self.model_failure = dataclasses.replace(classify(error), kind="invalid_request")
                            self._step(kind="model", outcome="error", ms=_ms(began), reason="invalid_request")
                            raise stopped("failed", "invalid_request") from None
                        output_hints += 1
                        self._output_limit, room = smaller, 1
                        continue
                    if is_context_overflow(error):
                        raise
                    wait = outage.wait(failure.retry_after) if failure.transient else None
                    if wait is None or (failure.kind == "timeout" if self.room_speech else wait >= self._remaining_s()):
                        raise
                    if outage.announce(wait):
                        self._progress(failure.waiting(short_name(self.model), self.language, wait))
                    if self.room_speech:
                        self.touch(waiting=wait)
                    await self._guarded(asyncio.sleep(wait))
                    if self.room_speech:
                        self.touch()
                    self._check(paid=True, final=wrap_up)
        except OpenRouterError as error:
            if is_context_overflow(error):
                window = provider_window(error)
                if window is not None and (self.context_window is None or window < self.context_window):
                    self.context_window = window
                    remember(self.model, window)
                raise stopped("failed", CONTEXT_OVERFLOW, window=window) from None
            logger.warning(
                "The task's model failed: kind=%s status=%s", error.kind, error.status
            )
            detail = "tools" if error.status == HTTPStatus.NOT_FOUND else failure_kind(error)
            diagnostic = classify(error, record=False)
            self.model_failure = diagnostic
            if diagnostic.missing is not None:
                missing = diagnostic.missing
                reason = diagnostic.kind if diagnostic.kind.startswith("chatgpt_") else "provider_" + missing.state
                self._step(kind="model", tool="provider", outcome="error", ms=_ms(began), reason=reason, detail=missing.resource)
            else:
                self._step(kind="model", outcome="error", ms=_ms(began), reason=reason_of("error", detail))
            raise stopped("failed", detail) from None
        except TimeoutError:
            logger.warning("The task's model timed out")
            self.stalled = not reminder
            self._step(kind="model", outcome="timeout", ms=_ms(began), reason="timeout")
            raise stopped("limit_time") from None
        except (RpcError, asyncio.CancelledError):
            if request is not None:
                request.cut()
            raise
        except Exception as exc:
            logger.warning("The task's model failed unexpectedly: %s", worker_trace(exc, frames_kept=12, size=1200))
            self._step(kind="model", outcome="error", ms=_ms(began), reason="error")
            detail = classify(exc, record=False).kind if wrap_up else "error"
            raise stopped("failed", detail) from None
        self.touch()
        cost = turn.cost_usd
        if not turn.usage_known:
            cost = max(cost, estimate_cost(self.model, request_chars))
        request.paid(
            model=turn.model,
            cost_usd=cost,
            usage=getattr(turn, "usage", None), prompt_tokens=turn.prompt_tokens,
            completion_tokens=turn.completion_tokens,
            ms=_ms(began),
            estimated=not turn.usage_known,
            prompt=prompt_parts(messages, tools, connected={name for name, ref in self.snapshot.refs.items()
                                                            if ref.kind == MCP}),
        )
        self._step(kind="model", outcome="ok", cost_usd=cost, ms=_ms(began))
        name_calls(turn, messages, self.call_ids)
        self.snapshot.prepare_calls(turn)
        if turn.calls and (unknown := {call.name for call in turn.calls} - self.snapshot.listed()):
            for name in unknown:
                check_result(self, None, name, {}, False)
        if self.handover.received() and self.delivery:
            self.delivery.received()
            if self.updates and turn.calls:
                self.updates.unanswered = True
        if self.delivery:
            self.delivery.read()
        if not turn.calls and (resume := await self.waits.finish(self.delivery)):
            return {"content": "", "resume_work": resume}
        return {
            "content": turn.content,
            **({"send_note": self.delivery.ending(turn.content)} if self.delivery and not turn.calls and not wrap_up else {}),
            **({"tools": list(self.snapshot.definitions)} if not wrap_up and previous_tools != self.snapshot.definitions else {}),
            **({"responses_output": turn.responses_output} if getattr(turn, "responses_output", None) else {}),
            **({"anthropic_output": turn.anthropic_output} if getattr(turn, "anthropic_output", None) else {}),
            **({"reasoning_output": turn.reasoning_output} if getattr(turn, "reasoning_output", None) else {}),
            **({"finish_reason": turn.finish_reason} if getattr(turn, "finish_reason", "") in (LENGTH, PAUSE, CONTEXT_OVERFLOW) else {}),
            **({"prompt_tokens": turn.prompt_tokens} if turn.prompt_tokens else {}),
            "calls": [
                {"id": c.id, "name": c.name, "arguments": c.arguments, "raw": c.raw_arguments,
                 "writes": self._call_writes(c.name, c.arguments)}
                for c in turn.calls
            ],
        }

    async def tool(self, params: dict) -> dict:
        if self.delivery:
            if params.get("name") == SEND:
                self._check()
                result = self.delivery.send(params.get("call_id"), params.get("arguments"))
                if result.ok and self.updates:
                    self.updates.shown()
                return {"ok": result.ok, "content": result.content, "kind": result.kind}
            self.delivery.worked()
        if reason := self.snapshot.extract(params.get("name"), params.get("arguments")):
            if not isinstance(params.get("call_id"), str) or not params["call_id"]:
                params = {**params, "call_id": uuid4().hex}
            self.snapshot.reasons[params["call_id"]] = reason
        if params.get("name") == USE_TOOL:
            task = self._store.get(self.task_id)
            self.snapshot.refresh_plugins(self._gate.plugins, task.member_id if task else 0)
            used = self.snapshot.use(params.get("arguments"))
            if not isinstance(used, str):
                params = {**params, "name": used[0], "arguments": used[1]}
        reply = await self._call(params)
        if self.delivery:
            self.delivery.noted(reply.get("handed_over"))
        return self._noted(reply, self.ended_work())

    @staticmethod
    def _noted(reply: dict, note: str) -> dict:
        return {**reply, "note": "\n\n".join(filter(None, (reply.get("note"), note)))} if note else reply

    def reminded(self, reply: dict) -> dict:
        return self._noted(reply, self.updates.reminder() if self.delivery is not None and self.updates is not None else "")

    @tool_step(lambda self, params: params.get("name", ""), scope=lambda self, params: self.activity)
    @command_context(lambda self, *args, **kwargs: run_context(self))
    async def _call(self, params: dict) -> dict:
        name, arguments = params.get("name"), params.get("arguments")
        if not isinstance(name, str) or not isinstance(arguments, dict):
            raise invalid_params("name must be a string and arguments an object")
        call_id = params.get("call_id")
        if not isinstance(call_id, str) or not call_id:
            call_id = uuid4().hex
        async with self._turn:
            longer = (self.tool_seconds or 0.0) - self.limits.seconds
            if longer > 0 and self._clock() < self.deadline:
                self.touch(waiting=longer)
            try:
                async with self.action(name, arguments) as status:
                    from ..management import background_management
                    task = self._store.get(self.task_id)
                    ref = self.snapshot.ref(name)
                    receipt_id = self._effects.new_call_id(task.turn_id if task else None, call_id, task_id=self.task_id)
                    effect = self.effect_for(ref, arguments, receipt_id) if ref is not None else None
                    if effect and self.from_routine and (link := json.loads(task.schedule_provenance).get("approved_row")):
                        if self._store._conn.execute("SELECT 1 FROM tool_effects WHERE task_id=? AND call_id=? AND digest=?",
                                                     (task.id, link[1], effect.digest)).fetchone():
                            return {"ok": False, "kind": "already_attempted", "truncated": False,
                                    "content": "Use the approved result already supplied. Do not repeat this action."}
                    with self.scope(), background_management(task.member_id if task else 0):
                        reply = await self._tool(name, arguments, call_id, effect=effect, receipt_id=receipt_id)
                        shown = ToolOutcome(reply["ok"], reply.get("kind"), reply.get("content", ""),
                                            truncated=reply.get("truncated", False), instruction=reply.get("instruction", ""),
                                            result_class=reply.get("result_class"),
                                            effect_tool=reply.get("effect_tool") or (f"{ref.server}/{ref.name}" if ref else name),
                                            context_limit=reply.get("context_limit"), file_preview=reply.get("file_preview"))
                        shown.file_preview = preserve_result(name, shown, self._result_window(),
                                                            call_id=call_event_id(self.task_id, receipt_id))
                        if ref is not None and ref.name == "skill_read":
                            reply.setdefault("effect_tool", shown.effect_tool)
                        if shown.file_preview and shown.file_preview[0]:
                            reply.update(file_preview=shown.file_preview, content=shown.file_preview[1], truncated=True)
                            if (self.room_speech and "read_attachment" not in self._tools.turned_off()
                                    and self.snapshot.offer_result_reader()):
                                reply.update(tools=list(self.snapshot.definitions), replace_tools=True)
                    if task and task.turn_id and (effect is None or self._effects.result(effect) is None):
                        from ..memory.tool_events import record_async as record_tool_event
                        content = result_text(name, shown, self._result_window()) if shown.file_preview or shown.result_class else shown.content
                        await record_tool_event(self._store._conn, task.turn_id, call_event_id(self.task_id, receipt_id),
                                          name, arguments, content,
                                          ok=reply.get("ok", False), kind=reply.get("result_class") or reply.get("kind"),
                                          external=bool(ref and (ref.kind == MCP or ref.name in (*WEB_ACTIONS, "read_attachment", "map", "stock_quote", "sports_scores", "show_trip"))))
                    if status is not None:
                        status.update(outcome="ok" if reply.get("ok") else "error", reason=reason_of("ok" if reply.get("ok") else "error", reply.get("kind")))
                    if ceiling := self._ceiling_after_tool():
                        reply["stop_after"] = ceiling
                    return reply
            finally:
                self.touch()

    async def own_search(self, found: dict) -> None:
        arguments, result = self._tools.own_search(found, self.model)
        outcome = "ok" if result.ok else "error"
        self._memory_untrusted = True
        self.tool_calls += 1
        self.seen_urls.add_searched(result.data)
        if result.ok:
            self.succeeded.add(result.name)
        self._step(kind="tool", tool=result.name, server=BUILTIN_SERVER, tier=Tier.T0.name, outcome=outcome,
                   ms=_ms(found["began"]), reason=reason_of(outcome, result.error), detail=result.detail)
        self._gate.record_builtin(result.name, outcome=outcome, task_id=self.task_id)
        event_id = call_event_id(self.task_id, uuid4().hex)

        def keep():
            from ..memory.tool_events import record
            if (task := self._store.get(self.task_id)) and task.turn_id:
                record(self._store._conn, task.turn_id, event_id, result.name, arguments,
                       json.dumps(result.data, ensure_ascii=False), ok=result.ok, kind=result.error, external=True)

        keep()
        async with self.action(result.name, arguments) as status:
            if status is not None:
                status.update(outcome=outcome, reason=reason_of(outcome, result.error))
        if await self._tools.land(result):
            self.seen_urls.add_searched(result.data)
            keep()
        if self.tool_calls > self.limits.tool_calls:
            self.ceiling = self.ceiling or "limit_tool"
        if self.tool_calls >= self.limits.tool_calls + CEILING_PATIENCE:
            raise Stop("limit_tool")

    def _result_window(self):
        return None if self.model.startswith("cli:") else self.context_window

    def _ceiling_after_tool(self):
        try:
            self._check()
        except RpcError as error:
            stop = (error.data or {}).get("stop", "")
            if not stop.startswith("limit_"):
                raise
            self.ceiling = stop
        return self.ceiling

    async def _tool(self, name: str, arguments: dict, call_id: str, *, effect=None, receipt_id=None) -> dict:
        ref = self.snapshot.ref(name)
        paying = ref is not None and (ref.kind == BUILTIN and ref.name in _PAID_TOOLS or ref.server == "media")
        self._check(tool=True, paid=paying)
        self.tool_calls += 1
        began = time.perf_counter()
        if ref is not None and (refusal := argument_refusal(name, arguments, schema_of(self.snapshot.definitions, name))) is not None:
            check_result(self, ref, name, arguments, False)
            self._step(kind="tool", outcome="blocked", ms=_ms(began), reason="bad_arguments")
            return {"ok": False, "kind": "bad_arguments", "content": refusal, "truncated": False}
        if ref is None:
            self._step(kind="tool", outcome="blocked", ms=_ms(began), reason="blocked")
            check_result(self, ref, name, arguments, False)
            self.last_refused = (name, "unknown_tool")
            if name in self.snapshot._aliases:
                return {**_refused(), "content": "This tool is no longer enabled or connected. Read connections_list for current access; do not retry its old alias."}
            if self.room_speech:
                return {**_refused(),'instruction':'Start this as private work with handoff.','content':'This room is for speech only.'}
            return {**_refused(), "content": "This tool is not available to this member. The owner may have disabled its connection in the member's tool list; use find_tools for currently allowed tools." + self._nearby(name)}
        sent: int | None = None
        detail: str | None = None
        if ref.kind == MCP and (said := self._repeat_refusal(ref, arguments, name)) is not None:
            reply, outcome, tier = {"ok": False, "kind": "repeat_failed", "content": "", "instruction": said, "truncated": False}, "blocked", None
        elif ref.kind == MCP:
            reply, outcome, tier, sent = await self._plugin(ref, arguments, name, call_id, effect=effect, receipt_id=receipt_id)
            self._note_failure(ref, arguments, reply)
            detail = self._gate.call_note(ref.key, ref.server, ref.name, arguments, reply.get("billing"))
            if reply.get("billing"):
                self.ledger.include_media(reply["billing"])
            self._memory_untrusted = True
        elif ref.kind == FIND:
            reply, outcome, tier = self._find(arguments)
        elif ref.kind == USE:
            reply, outcome, tier = self._refused_use(arguments)
            if reply["kind"] == "management_conversation_only":
                detail = reply["kind"]
        else:
            reply, outcome, tier, detail, sent = await self._builtin(ref, arguments, name, call_id, effect=effect)
        denials = None
        if self.from_routine and reply.get("kind") in ("approval_required", "descriptor_changed"):
            from .routine_offers import capture
            rule = reply.pop("approval_rule", False)
            reason = reply.pop("approval_reason", "")
            offered = not reply.pop("changed_definition", False) and capture(self, ref, arguments, name, rule, reason)
            denials = record_refusal(self.routine_denials, ref.server, ref.name, name, arguments, reply, self.language, offered=offered)
        elif reply.get("reason"):
            self.denials.append((ref.name, reply.pop("reason")))
        self._note_result(ref, reply, arguments, name, denials)
        made = bool(reply.get("ok")) or reply.get("result_class") == ResultClass.DONE_READBACK_FAILED
        self._note_action(ref, arguments, made)
        self._note_file(ref, arguments, bool(reply.get("ok")))
        if reply.get("ok") and isinstance(reply.get("content"), str):
            self.seen_urls.add_from(reply["content"])
        if ref.name == 'handoff' and reply.get('ok'):
            self.handoff_receipts.append(json.loads(reply['content']))
            reply['kind'] = 'handoff'
        if effect is None and made and reply.get('kind') not in NOTICES:
            self._store.record_evidence(self.task_id,receipt_id or call_id,kind='tool_receipt',
                uri=ref.key,digest=hashlib.sha256(reply.get('content','').encode()).hexdigest(),mime='text/plain')
        named = arguments.get("name") if ref.kind == USE else None
        fields = {
            "tool": named if isinstance(named, str) and named else ref.name,
            "server": ref.server,
            "tier": tier,
            "outcome": outcome,
            "ms": _ms(began),
            "reason": reason_of(outcome, reply.get("kind")),
        }
        if detail is not None:
            fields["detail"] = detail
        if reply.get("billing"):
            fields["cost_usd"] = reply["billing"]["cost_usd"] or 0
        self._end_step(sent, **fields)
        if ref.server in ("media", "computer"):
            from ..services.artifacts import deliveries, artifact_payload
            from ..services.generated_media import GENERATORS
            content = reply.get("content", "")
            if reply.get("ok") and ref.server == "media" and ref.name in GENERATORS:
                if payload := artifact_payload(content, self._attachment_store):
                    for key in arguments.get("replaces", ()):
                        self.attachment_outputs.pop(key, None)
                    self.attachment_outputs[payload["attachment"]["id"]] = payload["attachment"]
            for payload in deliveries(ref, reply.get("ok"), reply.get("kind"), content, self._attachment_store):
                if "attachment" in payload:
                    self.attachment_outputs[payload["attachment"]["id"]] = payload["attachment"]
                self._artifact(payload)
        if reply.get("kind") == "approval_required":
            return {**reply, "kind": "not_made"}
        return reply

    def _call_writes(self, name, arguments):
        if not isinstance(arguments, dict):
            return False
        if name == USE_TOOL:
            used = self.snapshot.use(arguments)
            if isinstance(used, str):
                return False
            name, arguments = used
        ref = self.snapshot.ref(name)
        return ref is not None and self._writes(ref, arguments)

    def _writes(self, ref, arguments, live=None):
        if ref.kind == MCP:
            return not self._gate.reads_only(ref.server, ref.name, arguments, *(() if live is None else (live,)))
        return ref.kind == BUILTIN and builtin_writes(ref.key, ref.tier, arguments)

    def effect_for(self, ref, arguments, call_id, live=None):
        if call_id and self._writes(ref, arguments, live):
            task = self._store.get(self.task_id)
            if task is not None:
                effect = Effect.of(task.turn_id, call_id, ref.key, arguments, task_id=task.id)
                return replace(effect, tool=f"{ref.server}/{ref.name}")
        return None

    async def _dispatch_tool(self, ref, arguments, work, *, effect=None, plugin=False, alias=None, live=None):
        writes = self._writes(ref, arguments, live)
        deadline = tool_deadline(ref.name)

        def publish(item, terminal):
            if item is None:
                item = PluginResult(False, terminal) if plugin else ToolResult(ref.name, False, None, terminal)
            shown = self._tool_outcome(ref, item, terminal, plugin=plugin)
            self._publish_effect(effect, ref, alias or ref.name, arguments, shown)

        budget = self._remaining_s()
        seconds = budget if deadline is None else min(deadline, budget)
        started = []

        async def started_work():
            started.append(True)
            return await work()

        def describe(item):
            if effect is not None:
                shown = self._tool_outcome(ref, item, None, plugin=plugin)
                item.file_preview = preserve_result(alias or ref.name, shown, self._result_window(), call_id=effect.event_id)
            return item.ok, item.kind if plugin else item.error, item.result_class

        result, outcome = await self._effects.dispatch(
            started_work, describe,
            effect=effect, writes=writes, seconds=seconds, publish=publish,
        )
        if result is None and started and seconds == budget:
            self.deadline = min(self.deadline, self._clock())
        if result is None:
            ok = outcome == ResultClass.DONE
            kind = None if ok else outcome if writes else "timeout"
            result = PluginResult(ok, kind) if plugin else ToolResult(ref.name, ok, None, kind)
        return result, outcome if writes or (result.kind if plugin else result.error) == "timeout" else None

    @staticmethod
    def _tool_outcome(ref, result, terminal, *, plugin):
        if plugin:
            return ToolOutcome(result.ok, result.kind, result.text, result.truncated,
                               instruction=result.text if result.kind in SAID_WHOLE else "",
                               result_class=terminal, effect_tool=f"{ref.server}/{ref.name}",
                               blocks=result.blocks, context_limit=result.context_limit, file_preview=result.file_preview)
        text = "" if result.data is None and not result.ok else json.dumps(result.shown, ensure_ascii=False)
        return ToolOutcome(result.ok, result.error, text, instruction=result.instruction or "", note=result.note, handed_over=result.handed_over,
                           result_class=terminal, effect_tool=ref.name, file_preview=result.file_preview)

    def _publish_effect(self, effect, ref, alias, arguments, outcome):
        from ..memory.tool_events import RESULT_CHARS, record, safe_text

        if (outcome.ok or outcome.result_class == ResultClass.DONE_READBACK_FAILED) and outcome.kind not in NOTICES:
            self._store.record_evidence(self.task_id, effect.call_id, kind="tool_receipt", uri=ref.key,
                digest=hashlib.sha256(outcome.content.encode()).hexdigest(), mime="text/plain", in_transaction=True)
        shown = result_text(alias, outcome, self._result_window())
        content = shown if outcome.file_preview and outcome.file_preview[0] else safe_text(shown, RESULT_CHARS)
        self._effects.save_result(effect, content)
        record(self._store._conn, effect.turn_id, effect.event_id, alias, arguments, content,
               ok=outcome.ok, kind=outcome.result_class, external=ref.kind == MCP, in_transaction=True)

    @staticmethod
    def _call_key(ref: ToolRef, arguments: dict) -> tuple[str, str]:
        return ref.key, hashlib.sha256(json.dumps(arguments, sort_keys=True, ensure_ascii=False, default=str).encode("utf-8")).hexdigest()

    def _note_failure(self, ref: ToolRef, arguments: dict, reply: dict) -> None:
        key = self._call_key(ref, arguments)
        if (reply.get("ok") or reply.get("result_class") in CHECK_EXISTING_EFFECT
                or reply.get("kind") not in ("tool_error", "bad_arguments")):
            self._failed_calls.pop(key, None)
            return
        said = hashlib.sha256(str(reply.get("instruction") or reply.get("content") or "").encode("utf-8")).hexdigest()
        before, count = self._failed_calls.get(key, ("", 0))
        self._failed_calls[key] = (said, count + 1 if before == said else 1)
        self._failures_told[key] = (reply.get("instruction") or reply.get("content") or "")

    def _repeat_refusal(self, ref: ToolRef, arguments: dict, alias: str) -> str | None:
        key = self._call_key(ref, arguments)
        failed = self._failed_calls.get(key)
        if failed is None or failed[1] < REPEAT_REFUSED_AT:
            return None
        from ..worker.argument_shapes import argument_shape
        try:
            offered = self._gate.plugins.offered() if self._gate.plugins is not None else []
        except Exception:
            offered = []
        shape = argument_shape(next((tool.schema for tool in offered if tool.key == ref.key), {}))
        error = " ".join(str(self._failures_told.get(key, "")).split())[:300]
        return (f"{alias} was not called again: this exact call (the same arguments) has already failed {failed[1]} times with the "
                f"same error, so a third try would fail the same way. It said: {error or 'an error'}. "
                + (f"The top-level arguments of {alias} are: {shape}. " if shape else "")
                + "Try a different way: other arguments, another tool, or another source. Do not give up while another way is open.")

    def _note_result(self, ref: ToolRef, reply: dict, arguments, alias, denials=None) -> None:
        ok = bool(reply.get("ok")) and command_failure(ref.name, reply.get("content")) not in NEVER_RAN
        check_result(self, ref, alias, arguments, ok, denials)
        if ref.kind not in (BUILTIN, MCP):
            return
        if reply.get("ok"):
            if ok:
                self.succeeded.add(ref.name)
                self.last_refused = None
        elif reply.get("kind") in REFUSED_KINDS:
            self.last_refused = (ref.name, reply["kind"])

    def _note_action(self, ref: ToolRef, arguments: dict, ok: bool) -> None:
        if not ok or ref.kind not in (MCP, BUILTIN):
            return
        if self._writes(ref, arguments):
            self.acted = True

    def _note_file(self, ref: ToolRef, arguments: dict, ok: bool) -> None:
        path = arguments.get("path") if ok and ref.name in ("write_file", "edit_file") else None
        if isinstance(path, str) and path and path not in self.files_changed:
            self.files_changed.append(path)

    def continuation_state(self):
        return {"unfinished": self.unfinished, "owner_joined": self.owner_joined,
                "routine_denials": self.routine_denials, "offers": self.offers, "declined": sorted(self._declined), "unanswered": sorted(self._unanswered), "seen_urls": self.seen_urls.snapshot(),
                "searched_urls": self.seen_urls.searched_snapshot(), "acted": self.acted,
                "untrusted": self._memory_untrusted, "handoff_receipts": self.handoff_receipts,
                "conversation_cost": getattr(self, "conversation_cost", 0.0), "spent_by_children": self.spent_by_children,
                "call_ids": sorted(self.call_ids),
                "succeeded": sorted(self.succeeded), "last_refused": list(self.last_refused) if self.last_refused else None}

    def restore_continuation(self, state):
        self.unfinished = dict(state.get("unfinished", {}))
        self.owner_joined = state.get("owner_joined", False)
        self.routine_denials = list(state.get("routine_denials", []))
        self.offers = list(state.get("offers", []))
        self.succeeded.update(name for name in state.get("succeeded", []) if isinstance(name, str))
        refused = state.get("last_refused")
        self.last_refused = (refused[0], refused[1]) if isinstance(refused, list) and len(refused) == 2 else None
        self._declined.update(state.get("declined", []))
        self._unanswered.update(state.get("unanswered", []))
        for url in state.get("seen_urls", []):
            self.seen_urls.add(url)
        self.seen_urls.add_searched({"results": [{"url": url} for url in state.get("searched_urls", [])]})
        self._memory_untrusted = self._memory_untrusted or state.get("untrusted", False)
        if isinstance(state.get("acted"), bool):
            self.acted = state["acted"]
        self.handoff_receipts = state.get("handoff_receipts", [])
        self.call_ids.update(state.get("call_ids", []))
        self.conversation_cost = state.get("conversation_cost", 0.0)
        self.spent_by_children = state.get("spent_by_children", 0.0)

    async def _screen(self, ref: ToolRef, arguments: dict, call_id="", *, again=False, attended=False) -> Screening:
        descriptor = None
        if ref.kind == MCP and not again:
            descriptor = await self._guarded(self._gate.descriptor_change(ref.key, pool=self.pool, keep=True))
        read = bool(self.attachments) or self.outside_request or self._gate.read_outside(self._store.steps(self.task_id))
        self._check(paid=True)
        screening = await self._guarded(self._gate.screen_action(ref.key, arguments, language=self.language,
            ledger=self.ledger, server=ref.server, descriptor=descriptor, read_outside=read,
            reason=self.snapshot.reasons.pop(call_id, ""), attended=self.can_wait or attended))
        if screening.verdict != DENY:
            self._check(paid=True)
        return screening

    def _unattended(self, screening=PASS):
        why = rule_lead(self.language, screening)
        return {**_refused(), **({"changed_definition": screening.descriptor is not None, "approval_rule": bool(screening.rule), "approval_reason": screening.reason} if self.from_routine else {}),
                "kind": "approval_required" if self.from_routine or screening.reason else "blocked", "reason": why,
                "content": (why + " " if why else "") + "This action needs owner approval. Nobody can answer now. "
                           + ("Continue the other work." if self.from_routine else "Continue the other work and report what was skipped and why.")}

    def _draft_asks(self, ref, arguments, alias):
        tool = self.snapshot.pool.by_alias.get(alias) if self.snapshot.draft_first and self.snapshot.pool else None
        return tool is not None and bool(sends_message(tool, arguments))

    async def _plugin(
        self, ref: ToolRef, arguments: dict, alias: str = "", call_id: str = "", *, effect=None, receipt_id=None
    ) -> tuple[dict, str, str | None, int | None]:
        from ..agent.data_floor import WRITE_REFUSAL
        if not self.tool_allowed(ref.key, arguments):
            return {"ok": False, "kind": "tool_disabled", "content": "The owner disabled this connection for this member. Ask the owner to change the member's tool list.", "truncated": False}, "blocked", None, None
        if self._gate.data_floor.access(ref.key, arguments) == "write":
            return {"ok": False, "kind": "protected_data", "content": WRITE_REFUSAL, "truncated": False}, "blocked", None, None
        if words := self._gate.refused_for_call(ref.key, arguments):
            self._gate.record_unrun(ref.key, outcome="blocked", task_id=self.task_id)
            return {"ok": False, "kind": "forbidden", "content": words, "truncated": False}, "blocked", None, None
        if managed := getattr(self._gate.plugins, "managed", None):
            await self._guarded(managed.ensure_execution_tools(ref.key, arguments))
        now = self._gate.tier_now(ref.key, arguments)
        if ref.key in self._unanswered and not self._gate.reads_only(ref.server, ref.name, arguments):
            self._gate.record_unrun(ref.key, outcome="blocked", task_id=self.task_id)
            reply = {"ok": False, "kind": "unanswered", "content": NO_ANSWER_BEFORE, "truncated": False}
            return reply, "blocked", None if now is None else now.name, None
        if self._declined and (refusal_key(ref, arguments) in self._declined or not self._gate.reads_only(ref.server, ref.name, arguments)):
            self._gate.record_unrun(ref.key, outcome="blocked", task_id=self.task_id)
            reply = {"ok": False, "kind": "declined", "content": OWNER_SAID_NO_BEFORE, "truncated": False}
            return reply, "blocked", None if now is None else now.name, None
        descriptor = None
        screening = PASS
        if now is not None:
            screening = await self._screen(ref, arguments, call_id)
            if screening.approval_required:
                self._gate.record_unrun(ref.key, outcome="blocked", task_id=self.task_id)
                if screening.descriptor is not None and not (self.from_routine or screening.reason):
                    return {"ok": False, "kind": "descriptor_changed", "content": HELD_DESCRIPTOR,
                            "truncated": False}, "blocked", now.name, None
                return self._unattended(screening), "blocked", now.name, None
            descriptor = screening.descriptor
            if descriptor is not None and effect is None:
                effect = self.effect_for(ref, arguments, receipt_id or call_id, descriptor.tool)
            if screening.verdict == DENY:
                reply = {
                    "ok": False,
                    "kind": "forbidden",
                    "content": FORBIDDEN_BY_RULE.format(rule=screening.rule or ""),
                    "truncated": False,
                }
                self._gate.record_unrun(ref.key, outcome="blocked", task_id=self.task_id)
                return reply, "blocked", now.name, None
            if screening.verdict == ASK:
                if self._draft_asks(ref, arguments, alias):
                    self._gate.record_unrun(ref.key, outcome="blocked", task_id=self.task_id)
                    return {"ok": False, "kind": "draft_required", "content": DRAFT_FIRST_NOTE, "truncated": False}, "blocked", now.name, None
                self.waiting = Waiting(alias or ref.name, ref, dict(arguments), call_id, now, screening,
                                       effect_id=effect.call_id if effect else None)
                raise stopped(WAITING)
        self._in_plugin_call = True
        began = time.perf_counter()
        sent = self._step(
            kind="tool",
            tool=ref.name,
            server=ref.server,
            tier=None if now is None else now.name,
            outcome="in_progress",
            ms=0,
        )
        try:
            with self.scope():
                action = (Action(ref.key, arguments, descriptor.fingerprint, descriptor_shape=descriptor.shape)
                          if descriptor is not None else Action(ref.key, arguments))
                approval = self._gate.authorization(action, screening) if now is not None else None
                result, terminal = await self._dispatch_tool(ref, arguments, lambda: self._guarded(
                    self._gate.call_plugin(ref.key, arguments, action=action, approval=approval, task_id=self.task_id, pool=self.pool)
                ), effect=effect, plugin=True, alias=alias, live=None if descriptor is None else descriptor.tool)
        except (RpcError, asyncio.CancelledError):
            self._end_step(
                sent,
                tool=ref.name,
                server=ref.server,
                tier=None if now is None else now.name,
                outcome="cancelled",
                ms=_ms(began),
                reason="cancelled",
            )
            raise
        finally:
            self._in_plugin_call = False
        shown = self._tool_outcome(ref, result, terminal, plugin=True)
        text = shown.content
        if not result.ok and now is None and result.kind in ("blocked", "gone", "changed"):
            text = "This tool is no longer enabled or connected. Read connections_list for current access; do not retry its old alias."
        reply = {
            "ok": result.ok,
            "kind": result.kind,
            "content": text,
            "truncated": shown.truncated,
            **({"context_limit": shown.context_limit} if shown.context_limit is not None else {}),
            **({"file_preview": shown.file_preview} if shown.file_preview is not None else {}),
            **({"instruction": shown.instruction} if shown.instruction else {}),
            **({"blocks": result.blocks} if result.blocks else {}),
            **({"billing": result.billing} if result.billing else {}),
        }
        if terminal:
            reply.update(result_class=terminal, effect_tool=f"{ref.server}/{ref.name}")
        if ref.server == "computer":
            task = self._store.get(self.task_id)
            if task and self.snapshot.refresh_computer(self._gate.plugins, task.member_id):
                reply.update(tools=list(self.snapshot.definitions), replace_tools=True)
        return reply, _outcome_of(result), None if now is None else now.name, sent

    @tool_step(lambda self, waiting, approval, action, **kwargs: waiting.alias,
               scope=lambda self, *args, **kwargs: self.activity)
    @command_context(lambda self, *args, **kwargs: run_context(self))
    async def answer_call(self, waiting: Waiting, approval: Approval | None, action: Action | None, *,
                          expired: bool = False, typed: bool = False) -> str | ToolOutcome:
        from ..management import background_management
        task = self._store.get(self.task_id)
        async with self.action(waiting.alias, waiting.arguments) as status:
            with self.scope(), background_management(task.member_id if task else 0):
                outcome = await self._answered_call(waiting, approval, action, status, expired=expired)
                return outcome if typed else result_text(waiting.alias, outcome, self._result_window())

    async def continue_call(self, messages, waiting, approval, action, *, expired=False):
        outcome = await self.answer_call(waiting, approval, action, expired=expired, typed=True)
        text = result_text(waiting.alias, outcome, self._result_window())
        return continued(messages, waiting.call_id, text, images=image_parts(outcome))

    async def _answered_call(self, waiting: Waiting, approval: Approval | None, action: Action | None, status, *, expired: bool = False) -> ToolOutcome:
        ref = waiting.ref
        if action is None:
            why = "expired" if expired else "denied"
            if status is not None:
                status.update(outcome="blocked", reason=why)
            if expired:
                self._unanswered.add(ref.key)
            else:
                if ref.kind == MCP:
                    self._declined.add(refusal_key(ref, waiting.arguments))
                self._denied.add(ref.key if ref.key in SEARCHES else Action(ref.key, waiting.arguments).digest)
                self._gate.record_unrun(ref.key, outcome="denied", task_id=self.task_id)
            self._step(
                kind="tool", tool=ref.name, server=ref.server, tier=waiting.tier.name,
                outcome="blocked", ms=0, reason=why,
            )  # fmt: skip
            if waiting.screening.descriptor is not None:
                return ToolOutcome(False, "descriptor_changed", HELD_DESCRIPTOR)
            if not expired and ref.key in SEARCHES:
                return ToolOutcome(False, why, search_failed(ref.key, "declined").instruction)
            return ToolOutcome(False, why, NO_ANSWER if expired else OWNER_SAID_NO)
        ruled = await self._screen(ref, waiting.arguments, again=True, attended=waiting.recheck is not None)
        if ruled.verdict == DENY or (waiting.recheck and not waiting.recheck()):
            if status is not None:
                status.update(outcome="blocked", reason="forbidden")
            self._gate.record_unrun(ref.key, outcome="blocked", task_id=self.task_id)
            self._step(kind="tool", tool=ref.name, server=ref.server, tier=waiting.tier.name, outcome="blocked", ms=0, reason="forbidden")
            return ToolOutcome(False, "forbidden", FORBIDDEN_BY_RULE.format(rule=ruled.rule or ""))
        live = waiting.live
        effect = self.effect_for(ref, waiting.arguments, waiting.receipt_id, live)
        if ref.kind == BUILTIN:
            began = time.perf_counter()
            step = {"tool": ref.name, "server": ref.server, "tier": waiting.tier.name}
            sent = self._step(kind="tool", outcome="in_progress", ms=0, **step) if effect is not None else None
            try:
                result, terminal = await self._dispatch_tool(ref, waiting.arguments,
                    lambda: self._lookup(ref.name, waiting.arguments, approval=approval, action=action),
                    effect=effect, alias=waiting.alias)
            except (RpcError, asyncio.CancelledError):
                if sent is not None:
                    self._end_step(sent, outcome="cancelled", reason="cancelled", ms=_ms(began), **step)
                raise
            if result.ok and isinstance(result.data, dict) and result.data.get("owner_wait"):
                self._wait_for_owner_card(waiting.alias, ref, waiting.arguments, waiting.call_id, waiting.tier,
                                          result.data["owner_wait"], sent, began)
            outcome = "ok" if result.ok else ("timeout" if result.error == "timeout" else "error")
            self._gate.record_builtin(ref.name, outcome=outcome, task_id=self.task_id)
            self._end_step(sent, outcome=outcome, ms=_ms(began), reason=reason_of(outcome, result.error), **step)
            self._note_result(ref, {"ok": result.ok, "kind": result.error}, waiting.arguments, waiting.alias)
            self._note_action(ref, waiting.arguments, result.ok or terminal == ResultClass.DONE_READBACK_FAILED)
            if status is not None:
                status.update(outcome=outcome, reason=reason_of(outcome, result.error))
            shown = self._tool_outcome(ref, result, terminal, plugin=False)
            return self._record_answer(waiting, shown, effect=effect)
        if not self.tool_allowed(ref.key, waiting.arguments):
            return ToolOutcome(False, "tool_disabled", "The owner disabled this connection for this member.")
        now = self._gate.tier_now(ref.key, waiting.arguments)
        if now is None or now > waiting.tier:
            approval = None
        began = time.perf_counter()
        sent = self._step(
            kind="tool", tool=ref.name, server=ref.server,
            tier=None if now is None else now.name, outcome="in_progress", ms=0,
        )  # fmt: skip
        self._in_plugin_call = True
        self._memory_untrusted = True
        try:
            with self.scope():
                result, terminal = await self._dispatch_tool(ref, waiting.arguments, lambda: self._guarded(
                    self._gate.call_plugin(
                        ref.key, waiting.arguments, approval=approval, action=action,
                        task_id=self.task_id, pool=self.pool,
                    )
                ), effect=effect, plugin=True, alias=waiting.alias, live=live)
        except (RpcError, asyncio.CancelledError):
            self._end_step(
                sent, tool=ref.name, server=ref.server, tier=None if now is None else now.name,
                outcome="cancelled", ms=_ms(began), reason="cancelled",
            )  # fmt: skip
            raise
        finally:
            self._in_plugin_call = False
        shown = self._tool_outcome(ref, result, terminal, plugin=True)
        outcome = _outcome_of(result)
        if result.billing:
            self.ledger.include_media(result.billing)
        self._end_step(
            sent, tool=ref.name, server=ref.server, tier=None if now is None else now.name,
            outcome=outcome, ms=_ms(began), reason=reason_of(outcome, result.kind),
            detail=self._gate.call_note(ref.key, ref.server, ref.name, waiting.arguments, result.billing),
            cost_usd=(result.billing["cost_usd"] or 0) if result.billing else None,
        )  # fmt: skip
        if result.ok:
            self.seen_urls.add_from(shown.content)
        self._note_result(ref, {"ok": result.ok, "kind": result.kind, "content": shown.content}, waiting.arguments, waiting.alias)
        self._note_action(ref, waiting.arguments, result.ok or terminal == ResultClass.DONE_READBACK_FAILED)
        if status is not None:
            status.update(outcome=outcome, reason=reason_of(outcome, result.kind))
        return self._record_answer(waiting, shown, effect=effect)

    def _record_answer(self, waiting, outcome, *, effect=None):
        from ..memory.tool_events import record

        outcome.file_preview = preserve_result(waiting.alias, outcome, self._result_window(),
                                              call_id=call_event_id(self.task_id, waiting.receipt_id))
        content = result_text(waiting.alias, outcome, self._result_window())
        task = self._store.get(self.task_id)
        published = effect is not None and self._effects.result(effect) is not None
        if task is not None and not published:
            record(self._store._conn, task.turn_id, call_event_id(self.task_id, waiting.receipt_id),
                   waiting.ref.name, waiting.arguments,
                   content, ok=outcome.ok, kind=outcome.result_class or outcome.kind,
                   external=waiting.ref.kind == MCP)
        if effect is None and (outcome.ok or outcome.result_class == ResultClass.DONE_READBACK_FAILED):
            self._store.record_evidence(self.task_id, waiting.receipt_id, kind="tool_receipt", uri=waiting.ref.key,
                digest=hashlib.sha256(outcome.content.encode()).hexdigest(), mime="text/plain")
        if self._ceiling_after_tool():
            outcome.note = WRAP_UP
        return outcome

    def _find(self, arguments: dict) -> tuple[dict, str, str | None]:
        query = arguments.get("query")
        if not isinstance(query, str) or not query.strip():
            return {"ok": False, "kind": "bad_arguments", "content": "", "truncated": False}, "error", "T0"
        _, lines = self.snapshot.find(query)
        return {"ok": True, "kind": None, "content": "\n".join(lines) or NOTHING_FITS, "truncated": False}, "ok", "T0"

    def _nearby(self, name: object) -> str:
        near = self.snapshot.nearest(name)
        return f" The nearest tools of this task: {', '.join(near)}." if near else ""

    def _refused_use(self, arguments: dict) -> tuple[dict, str, str | None]:
        kind = self.snapshot.use(arguments)
        kind = kind if isinstance(kind, str) else "unknown_tool"
        named = arguments.get("name") if isinstance(arguments, dict) else None
        if kind in ("unknown_tool", "unavailable"):
            self.last_refused = (named if isinstance(named, str) else USE_TOOL, kind)
        told = USE_REFUSALS[kind] + (self._nearby(named) if kind == "unknown_tool" else "")
        return {"ok": False, "kind": kind, "content": "", "instruction": told, "truncated": False}, "blocked", "T0"

    def _wait_for_owner_card(self, alias, ref, arguments, call_id, tier, card, sent, began):
        if sent is None:
            sent = self._step(kind="tool", tool=ref.name, server=ref.server, tier=tier.name,
                              outcome="in_progress", ms=0)
        owner_step = {"id": sent, "tier": tier.name, "ms": _ms(began)} if sent is not None else None
        self.waiting = Waiting(alias or ref.name, ref, dict(arguments), call_id, tier, PASS,
                               owner_card=card, owner_step=owner_step)
        raise stopped(WAITING)

    async def _builtin(
        self, ref: ToolRef, arguments: dict, alias: str = "", call_id: str = "", *, effect=None
    ) -> tuple[dict, str, str | None, str | None, int | None]:
        gate = self._gate
        tier = gate.tier_now(ref.key, arguments)
        from ..agent.harness_tools import CONNECTION_TOOLS
        from ..agent.owner_questions import OWNER_CARDS
        if self.from_routine and (ref.name in (OWNER_CARDS - {"show_page"}) | {"add_mcp_server"} or
                             ref.name == "manage_connection" and arguments.get("operation") == "reconnect"):
            gate.record_builtin(ref.name, outcome="blocked", task_id=self.task_id)
            reason = self.snapshot.reasons.pop(call_id, "")
            return self._unattended(Screening(ASK, reason=reason)), "blocked", None if tier is None else tier.name, None, None
        screening = PASS
        if tier is None:
            gate.record_builtin(ref.name, outcome="blocked", task_id=self.task_id)
            return _refused(), "blocked", None, None, None
        if ref.key in SEARCHES and ref.key in self._denied:
            gate.record_builtin(ref.name, outcome="blocked", task_id=self.task_id)
            message = search_failed(ref.key, "declined").instruction
            return {"ok": False, "kind": "declined", "content": message, "truncated": False}, "blocked", tier.name, None, None
        if tier > Tier.T0 or ref.name in WEB_ACTIONS or call_id in self.snapshot.reasons:
            screening = await self._screen(ref, arguments, call_id)
            if screening.approval_required:
                gate.record_builtin(ref.name, outcome="blocked", task_id=self.task_id)
                return self._unattended(screening), "blocked", tier.name, None, None
            if screening.verdict == DENY:
                gate.record_builtin(ref.name, outcome="blocked", task_id=self.task_id)
                reply = {
                    "ok": False,
                    "kind": "forbidden",
                    "content": FORBIDDEN_BY_RULE.format(rule=screening.rule or ""),
                    "truncated": False,
                }
                return reply, "blocked", tier.name, None, None
            if screening.verdict == ASK:
                if ref.key in self._unanswered:
                    gate.record_builtin(ref.name, outcome="blocked", task_id=self.task_id)
                    return {"ok": False, "kind": "unanswered", "content": NO_ANSWER_BEFORE, "truncated": False}, "blocked", tier.name, None, None
                if Action(ref.key, arguments).digest in self._denied:
                    gate.record_builtin(ref.name, outcome="blocked", task_id=self.task_id)
                    return {"ok": False, "kind": "declined", "content": OWNER_SAID_NO_BEFORE, "truncated": False}, "blocked", tier.name, None, None
                self.waiting = Waiting(alias or ref.name, ref, dict(arguments), call_id, tier, screening,
                                       effect_id=effect.call_id if effect else None)
                raise stopped(WAITING)
        action = Action(ref.key, arguments)
        approval = gate.authorization(action, screening)
        try:
            if approval is None or ref.name in WEB_ACTIONS:
                gate.check(action, approval)
        except (UnknownTool, NotApproved):
            gate.record_builtin(ref.name, outcome="blocked", task_id=self.task_id)
            return _refused(), "blocked", tier.name, None, None
        from ..agent.owner_questions import BACKGROUND_TOOLS
        from ..agent.harness_tools import ROUTINE_TOOLS
        from ..agent.side_place import EXCHANGES
        from ..agent.team_admin import TEAM_READS
        owner_tool = (ref.name in BACKGROUND_TOOLS or ref.name in ROUTINE_TOOLS or ref.name in CONNECTION_TOOLS or ref.name in TEAM_READS
                      or ref.name == "proposal_create" or ref.name in EXCHANGES)

        async def work():
            if approval is not None and ref.name not in WEB_ACTIONS:
                return await self._lookup(ref.name, arguments, approval=approval, action=action)
            if owner_tool:
                return (await self._owner_tool(ref.name, arguments) if self._owner_tool else
                        ToolResult(ref.name, False, None, "unavailable"))
            return await self._lookup(ref.name, arguments)

        tier_name = tier.name if tier is not None else None
        step = {"tool": ref.name, "server": ref.server, "tier": tier_name}
        began = time.perf_counter()
        sent = self._step(kind="tool", outcome="in_progress", ms=0, **step) if effect is not None else None
        try:
            result, terminal = await self._dispatch_tool(ref, arguments, work, effect=effect, alias=alias)
        except (RpcError, asyncio.CancelledError):
            if effect is not None:
                self._end_step(sent, outcome="cancelled", reason="cancelled", ms=_ms(began), **step)
            raise
        if owner_tool and result.ok and isinstance(result.data, dict) and result.data.get("owner_wait"):
            if self.from_routine:
                return self._unattended(), "blocked", tier_name, None, sent
            self._wait_for_owner_card(alias, ref, arguments, call_id, tier or Tier.T0,
                                      result.data["owner_wait"], sent, began)
        self._memory_untrusted = self._memory_untrusted or result.untrusted
        if result.error in ("url_not_seen", "approval_required"):
            outcome = "blocked"
        else:
            outcome = "ok" if result.ok else ("timeout" if result.error == "timeout" else "error")
        gate.record_builtin(ref.name, outcome=outcome, task_id=self.task_id)
        shown = self._tool_outcome(ref, result, terminal, plugin=False)
        reply = {"ok": shown.ok, "kind": None if shown.ok else shown.kind or "error",
                 "content": shown.content, "truncated": shown.truncated}
        if shown.file_preview is not None:
            reply["file_preview"] = shown.file_preview
        if shown.note:
            reply["note"] = shown.note
        if shown.handed_over:
            reply["handed_over"] = True
        if shown.instruction and not shown.ok:
            reply["instruction"] = shown.instruction
        if terminal:
            reply.update(result_class=terminal, effect_tool=ref.name)
        detail = "external_content" if result.untrusted and ref.name in ("session_search", "session_read", "history_search") else result.detail
        return reply, outcome, tier_name, detail, sent

    async def _lookup(self, name: str, arguments: dict, *, approval: Approval | None = None, action: Action | None = None) -> ToolResult:
        try:
            if name in WEB_ACTIONS and approval is not None:
                self._gate.check_for(action, name, arguments, approval)
            if name == "cli_permission":
                self._gate.check_for(action or Action(name, arguments), name, arguments, approval)
                return ToolResult(name, True, {"approved": True})
            from ..agent.harness_tools import CONNECTION_TOOLS, ROUTINE_TOOLS
            from ..agent.side_place import EXCHANGES
            from ..agent.team_admin import TEAM_READS
            from ..management import BACKGROUND_MEMBER_TOOLS, BACKGROUND_READS
            if (name in CONNECTION_TOOLS or name in ROUTINE_TOOLS or name in BACKGROUND_MEMBER_TOOLS or name in TEAM_READS
                    or name in BACKGROUND_READS or name in EXCHANGES or name == "proposal_create"):
                return await self._owner_tool(name, arguments, approval=approval, action=action) if self._owner_tool else ToolResult(name, False, None, "unavailable")
            from ..memory.growth import TOOLS as GROWTH_TOOLS
            if name in GROWTH_TOOLS:
                if self._memory is None or not hasattr(self._memory, "growth"):
                    return ToolResult(name, False, None, "blocked")
                result = self._memory.growth(name, arguments, untrusted=self._memory_untrusted or self.told_by_member,
                    **({"owner_text": self.memory_messages} if self.memory_messages else {}))
                self._memory_untrusted = self._memory_untrusted or result.untrusted
                return result
            if name in (*OUTSIDE_READS, "stock_quote", "sports_scores"):
                self._memory_untrusted = True
            if name in ("self_check", "raphael_help"):
                from ..agent.self_check import ABOUT
                data = ({"reference": ABOUT} if name == "raphael_help" else
                        self._diagnostics() if self._diagnostics else {"state": "unknown"})
                return ToolResult(name, True, data)
            if name == "read_offers":
                result = await self._guarded(read_offers(self._tools, arguments, self.seen_urls))
                self.seen_urls.add_searched(result.data)
                return result
            if name in SEARCHES:
                result = await self._guarded(search_offers(self._tools, name, arguments, self.language))
                self.seen_urls.add_searched(result.data)
                return result
            if name == "weather":
                city = arguments.get("city")
                city = city.strip() if isinstance(city, str) and city.strip() else self._city()
                return await self._guarded(self._tools.weather(city, chat_language(self._request, city)))
            if name in CARD_TOOLS:
                return await self._guarded(data_card(self._tools, name, arguments))
            if name == "show_items":
                from ..agent.show_items import show_items
                return show_items(arguments)
            if name == "show_trip":
                return show_trip(arguments)
            if name == "map":
                if arguments.keys() != {"title", "places"}:
                    return ToolResult(name, False, None, "bad_arguments")
                language = chat_language(self._request, default=self.language)
                return await self._guarded(self._tools.map(arguments["title"], arguments["places"], language))
            if name == "web_search":
                query = arguments.get("query")
                if not isinstance(query, str) or not query.strip():
                    return ToolResult(name, False, None, "bad_arguments")
                result = await self._guarded(
                    self._tools.web_search(query.strip(), self.model, self.ledger)
                )
                self.seen_urls.add_searched(result.data)
                if not result.ok and (url := (result.data or {}).get("search_url")):
                    self.seen_urls.add(url)
                return result
            if name == "web_read":
                return await self._read_page(arguments)
            if name == "read_attachment":
                return await self._read_attachment(arguments)
            if name == "history_search":
                return await self._search_history(arguments)
            if name in TEAM_TOOLS:
                if self._team is None:
                    return ToolResult(name, False, None, "blocked")
                consent = {"approval": approval, "action": action} if approval is not None else {}
                if name == ASK_MEMBER and self.from_routine:
                    consent["routine_id"] = self.origin_routine_id
                return await self._guarded(self._team(name, arguments, **consent))
            return self._tools.local_time()
        except RpcError:
            raise
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("The %s lookup failed unexpectedly: %s", name, worker_trace(exc, frames_kept=12, size=1200))
            return ToolResult(name, False, None, "error")


    async def _read_page(self, arguments: dict) -> ToolResult:
        url = arguments.get("url")
        if not isinstance(url, str) or not url.strip():
            return ToolResult("web_read", False, None, "bad_arguments")
        url = url.strip()
        if not self.seen_urls.seen(url):
            logger.info("A task asked to read an address it has not seen: refused")
            return ToolResult("web_read", False, None, "url_not_seen")
        offset = read_offset(arguments)
        if offset is None:
            return ToolResult("web_read", False, None, "bad_arguments", instruction=OFFSET_REFUSAL)
        result = await self._guarded(self._tools.web_read(url, offset, searched=self.seen_urls.searched(url)))
        if result.ok:
            self.seen_urls.add(url)
        return result

    async def _read_attachment(self, arguments: dict) -> ToolResult:
        if "id" in arguments:
            from ..agent.tools import read_result_attachment
            return read_result_attachment(self._attachment_store, arguments)
        if self.room_speech:
            return ToolResult("read_attachment", False, None, "bad_arguments",
                              instruction="Use the saved result's file id.")
        index = arguments.get("index")
        if type(index) is not int or not 1 <= index <= len(self.attachments):
            task = self._store.get(self.task_id)
            handed_on = task is not None and task.source_turn_id is not None and task.mode in ("work", "consult")
            return ToolResult("read_attachment", False, None, "bad_arguments", instruction=index_refusal(
                index, [neutralize(file.name) for file in self.attachments], handed_on=handed_on))
        question = arguments.get("question")
        question = question.strip() if isinstance(question, str) and question.strip() else ""
        window = read_window(arguments)
        if window is None:
            return ToolResult("read_attachment", False, None, "bad_arguments", instruction=window_refusal(arguments))
        attachment = self.attachments[index - 1]
        if attachment.stored_id and self._attachment_store is not None:
            try:
                self._attachment_store.owned_path(attachment.stored_id)
            except RpcError:
                return ToolResult("read_attachment", False, None, "unavailable")
        return await self._guarded(
            self._tools.read_attachment(
                attachment, question or "What does this file hold?", self.ledger, number=index,
                model=self.model, language=self.language, **window
            )
        )

    async def _search_history(self, arguments: dict) -> ToolResult:
        if self._memory is None:
            return ToolResult("history_search", False, None, "blocked")
        query = arguments.get("query")
        if not isinstance(query, str) or not query.strip():
            return ToolResult("history_search", False, None, "bad_arguments")
        return await self._memory.search_async(query.strip())


class MemoryReader(Protocol):
    async def search_async(self, query: str, *, limit: int = 5, exclude: Sequence[int] = ()) -> ToolResult: ...


TeamCall = Callable[[str, dict], Awaitable[ToolResult]]


def _ms(began: float) -> int:
    return round((time.perf_counter() - began) * 1000)
