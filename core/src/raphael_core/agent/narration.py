import asyncio
import dataclasses
import json
import time
from collections.abc import Awaitable, Callable, Sequence

from ..brain.model_ref import short_name
from ..brain.openrouter import OpenRouterError
from ..brain.prompt_cache import cache_options
from ..brain.reasoning import split_notes, split_reasoning
from ..conversation_language import in_language
from ..brain.providers.base import ModelProvider
from ..brain.windows import remember
from ..background.run import estimate_cost, summary_reply
from ..worker.context import CONTEXT_OVERFLOW, MIN_OUTPUT, is_context_overflow, provider_window, reply_reserve, request_output_limit, smaller_output, tool_tokens, total_tokens
from ..worker.makeup import prompt_parts
from ..worker.loop import ESCALATION, INCOMPLETE, REPLY_TOKENS, UNLIMITED, Call, Outcome, Stop, ToolOutcome, Turn, assistant_message, name_calls, run_task, tool_escalation
from ..worker.owner_input import harness_message
from ..worker.tool_guardrails import ToolGuardrails
from .answers import Reply, incomplete_reply, parse_reply
from .branch import ApiPrefix
from .chat_messages import SEND, Delivery
from .failure import AgentFailure, failure_kind
from .ledger import Ledger
from .persona import PREFIXES, phrase
from .progress_updates import OwnerHandover, ProgressUpdates
from .tools import ToolResult
from ..failures import PATIENT_WAITS, RETRY_WAITS, classify, tool_failure
from ..retry_utils import MODEL_SILENCE_S, Outage

OUTPUT_HINT_RETRIES = 3


class NarratedLoop:
    cache_session: str | None = None
    cache_ttl: str | None = None
    to_asker = False
    cached_request = None
    corrective_rounds = 1
    remember_request = None
    branch = None

    def __init__(
        self, *, client: ModelProvider, model: str, ledger: Ledger,
        language: str, plain: bool, system: str, user: str, tools: Sequence[dict],
        progress: Callable[[str], None],
        execute: Callable[[str, str, dict], Awaitable[ToolOutcome]],
        thinking: Callable[[str], None] = lambda text: None,
        fallbacks: Sequence[str] | None = None,
        reasoning_effort: str = "none",
        context_window: int | None = None,
        reply: Callable[[Reply], None] | None = None,
        offers: bool = False,
        updates: ProgressUpdates | None = None,
        owner_language: str | None = None,
    ) -> None:
        self.client, self.model, self.ledger = client, model, ledger
        self.owner_language = owner_language
        self.updates = updates
        self.handover = OwnerHandover()
        self.reasoning_effort = self.model.partition("?effort=")[2] or reasoning_effort
        self.context_window = context_window
        self.max_tokens = REPLY_TOKENS
        self.language, self.plain = language, plain
        self.delivery = Delivery(reply, offers=offers, prefix=PREFIXES[language].answer) if reply else None
        self.system = system + (self.delivery.rules if self.delivery else "")
        self.user, self.tools = user, list(tools)
        if self.delivery:
            self.tools.append(self.delivery.definition)
        self.progress, self.execute, self.thinking = progress, execute, thinking
        self.cut = ""
        self.fallbacks = list(fallbacks or ())
        self.model_calls = self.tool_calls = 0
        self.messages: list[dict] | None = None
        self.waiting_call: str | None = None
        self.response: dict | None = None
        self.seen: list[ToolResult] = []
        self.batch_calls = []
        self.call_ids: set[str] = set()
        self.guardrails = ToolGuardrails(escalates=True)
        self._escalation: Outcome | None = None
        self.last_failure = None
        self.failure = None
        self.used_tools = False
        self.live: list[dict] = []
        self.sections: dict[str, str] = {}
        self.connected: Callable[[], Collection[str]] = frozenset
        from ..worker.owner_input import OwnerInput
        self.owner_input = OwnerInput(record_tickets=True)

    def go_on(self, note: str) -> None:
        self.messages = [*self.live, harness_message(note)]
        self.response = None

    async def chat(self, messages: Sequence[dict], tools: Sequence[dict], room: int = 1, *, max_tokens: int | None = None, reminder=False) -> Turn:
        from ..worker.owner_input import provider_messages

        self.cached_request = None
        self.live = messages  # type: ignore[assignment]
        began = time.perf_counter()
        estimate = estimate_cost(self.model, len(str(messages)) + (len(str(self.branch["messages"])) if self.branch else 0))
        request = None
        try:
            outage = Outage(RETRY_WAITS, PATIENT_WAITS, patient_ok=self.used_tools)
            previous_tools = tool_tokens(tools) if max_tokens is not None else 0
            retry_cap = retry_of = None
            output_hints = 0
            retrying = False
            while True:
                if retrying and self.delivery:
                    self.delivery.retry()
                if retrying and tools and (said := self.owner_input.drain()):
                    messages.extend(said)  # type: ignore[attr-defined]
                    if max_tokens is not None:
                        max_tokens -= total_tokens(said)
                    if retry_cap is not None:
                        retry_cap = max(MIN_OUTPUT, retry_cap - total_tokens(said))
                retrying = True
                cap = reply_reserve(self.context_window) if self.context_window else self.max_tokens
                output = min(self.max_tokens, cap) * room
                try:
                    refresh = getattr(self, "refresh_tools", None)
                    if refresh is not None and tools:
                        tools = refresh()
                    if max_tokens is not None:
                        output_room = max_tokens + previous_tools - tool_tokens(tools)
                    elif self.context_window:
                        output_room = request_output_limit(self.context_window, self.context_window, messages, tools)
                    else:
                        output_room = None
                    if retry_cap is not None:
                        output_room = retry_cap if output_room is None else min(output_room, retry_cap)
                    if output_room is not None:
                        output = min(output, output_room)
                    if output <= 0:
                        raise Stop("failed", CONTEXT_OVERFLOW)
                    request = self.ledger.request(self.model, estimate, retry_of=retry_of, window=self.context_window)
                    sent = provider_messages(self.handover.prepare(messages) if self.updates is not None else messages)
                    sent_tools = list(tools)
                    options = dict(reasoning_effort=self.reasoning_effort, **cache_options(self.cache_session, self.cache_ttl))
                    if output_room is not None and self.reasoning_effort != "none":
                        options["output_room"] = output_room
                    if self.branch:
                        sent = [*self.branch["messages"], *sent]
                        output = min(output, self.branch["max_tokens"])
                        options = self.branch["options"]
                    if self.remember_request:
                        settings = {"options": options, "max_tokens": output, "fallbacks": self.fallbacks}
                        self.remember_request(ApiPrefix(self.model, self.owner_turn_id, sent, sent_tools,
                                                       settings, messages, len(messages)))
                    request.sent()
                    answer = await self.client.chat_tools(
                        model=self.model, fallbacks=self.fallbacks,
                        messages=sent, tools=sent_tools, timeout_s=MODEL_SILENCE_S,
                        max_tokens=output, **options,
                    )
                    self.last_failure = None
                    self.cut = ""
                    break
                except Stop:
                    if request is not None:
                        request.refused()
                    raise
                except Exception as error:
                    if request is not None:
                        retry_of = request.failed(error) or retry_of
                    request = None
                    if reminder:
                        self.last_failure = classify(error)
                        raise
                    self.cut = getattr(error, "partial", "") or self.cut
                    attempted_output = getattr(error, "attempted_output", output)
                    if (smaller := smaller_output(error, attempted_output)) is not None:
                        if output_hints == OUTPUT_HINT_RETRIES:
                            self.last_failure = dataclasses.replace(classify(error), kind="invalid_request")
                            raise Stop("failed", "invalid_request") from None
                        output_hints += 1
                        self.max_tokens, room = min(self.max_tokens, smaller), 1
                        retry_cap = smaller
                        continue
                    if is_context_overflow(error):
                        window = provider_window(error)
                        if window is not None and (self.context_window is None or window < self.context_window):
                            self.context_window = window
                            remember(self.model, window)
                        self.last_failure = classify(error, record=False)
                        raise Stop("failed", CONTEXT_OVERFLOW, window=window) from None
                    self.last_failure = classify(error)
                    wait = outage.wait(self.last_failure.retry_after) if self.last_failure.transient else None
                    if wait is None:
                        raise
                    if outage.announce(wait):
                        self.progress(self.last_failure.waiting(short_name(self.model), self.language, wait))
                    await asyncio.sleep(wait)
        except Stop:
            raise
        except OpenRouterError as error:
            ms = int((time.perf_counter()-began)*1000)
            self.ledger.add(model=self.model, cost_usd=0, ms=ms, outcome="error",
                            stop_reason=self.last_failure.kind, duration_ms=ms)
            raise Stop("failed", failure_kind(error)) from None
        except asyncio.CancelledError:
            if request is not None:
                request.cut(ms=int((time.perf_counter()-began)*1000), outcome="cancelled", stop_reason="cancelled")
            raise
        except Exception as error:
            self.last_failure = classify(error)
            raise Stop("failed", self.last_failure.kind) from None
        if thought := getattr(answer, "reasoning", ""):
            self.thinking(thought)
        responding = self.handover.received()
        if responding and answer.calls:
            self.updates.unanswered = True
        self.record_answer(request, answer, began, estimate, sent, sent_tools)
        if not answer.calls and getattr(self, "waits", None) and (resume := await self.waits.finish(self.delivery)):
            return Turn("", resume_work=resume)
        if responding and self.delivery:
            self.delivery.received()
        if self.delivery:
            self.delivery.read()
        name_calls(answer, messages, self.call_ids)
        if snapshot := getattr(self, "snapshot", None):
            snapshot.prepare_calls(answer)
        self.batch_calls = answer.calls
        turn = Turn(answer.content, [
            Call(call.id, call.name, call.arguments, call.raw_arguments) for call in answer.calls
        ], responses_output=getattr(answer, "responses_output", []), finish_reason=getattr(answer, "finish_reason", ""),
            prompt_tokens=answer.prompt_tokens, tools=list(tools), anthropic_output=getattr(answer, "anthropic_output", []),
            reasoning_output=getattr(answer, "reasoning_output", {}))

        if self.delivery and not turn.calls and tools:
            turn.send_note = self.delivery.ending(turn.content)
        if not turn.calls and (usage := getattr(answer, "usage", None)) and usage.cache_read:
            self.cached_request = (answer.model, [*sent, assistant_message(turn)], sent_tools, options)
        return turn

    def record_answer(self, request, answer, began, estimate, sent, tools):
        request.paid(
            model=answer.model, cost_usd=answer.cost_usd if answer.usage_known else max(
                answer.cost_usd, estimate
            ),
            usage=getattr(answer, "usage", None), prompt_tokens=answer.prompt_tokens, completion_tokens=answer.completion_tokens,
            ms=int((time.perf_counter() - began) * 1000),
            estimated=not answer.usage_known, stop_reason=getattr(answer, "finish_reason", "") or "stop",
            prompt=prompt_parts(sent, tools, sections=self.sections, connected=self.connected()),
        )

    async def answered(self, text: str, *, incomplete: bool = False) -> None:
        if self.delivery and self.delivery.answered(text, self.language, plain=self.plain, incomplete=incomplete):
            self.delivery.received()
            if self.updates is not None:
                self.updates.shown()

    async def summarize(self, system: str, user: str, max_tokens: int) -> str:
        reply = await summary_reply(self.client, self.model, system=system, user=user, max_tokens=max_tokens,
                                    ledger=self.ledger)
        return reply.text

    async def tool(self, call_id: str, name: str, arguments: dict) -> ToolOutcome:
        if self.delivery:
            if name == SEND:
                result = self.delivery.send(call_id, arguments)
                if result.ok and self.updates:
                    self.updates.shown()
                return result
            self.delivery.worked()
        self.used_tools = True
        outcome = await self.execute(call_id, name, arguments)
        if self.delivery:
            self.delivery.noted(outcome.handed_over)
        if self.delivery and self.updates is not None and (reminder := self.updates.reminder()):
            outcome = dataclasses.replace(outcome, note="\n\n".join(filter(None, (outcome.note, reminder))))
        return outcome

    async def run(self) -> Outcome:
        if self._escalation is not None:
            self.owner_input.closed = True
            return self._escalation
        outcome = await run_task(
            self, system=self.system, user=self.user, tools=self.tools,
            limits=UNLIMITED,
            messages=self.messages,
            guardrails=self.guardrails,
            corrective_rounds=self.corrective_rounds,
            owner_input=self.owner_input,
            context_window=self.context_window,
            escalate_repetition=True,
        )
        self.model_calls += outcome.model_calls
        self.tool_calls += outcome.tool_calls
        self.messages, self.waiting_call = outcome.messages, outcome.waiting_call
        return outcome

    def continue_with(self, result: ToolOutcome) -> None:
        from ..worker.loop import called, image_parts, pending_calls, result_text, with_screenshots

        assert self.messages and self.waiting_call
        batch = next(i for i in range(len(self.messages) - 1, -1, -1) if self.messages[i].get("tool_calls"))
        calls = self.messages[batch]["tool_calls"]
        for call in pending_calls(self.messages):
            name = call["function"]["name"]
            outcome = result if call["id"] == self.waiting_call else ToolOutcome(
                False, "not_made", "The batch paused for approval. Call again if still needed."
            )
            content = result_text(name, outcome, self.context_window, call_id=call["id"])
            if call["id"] == self.waiting_call:
                if not outcome.ok:
                    tool_failure(outcome.kind, outcome.content)
                try:
                    arguments = json.loads(call["function"]["arguments"])
                except ValueError:
                    arguments = None
                if isinstance(arguments, dict):
                    tool, arguments = called(name, arguments)
                    verdict = self.guardrails.after_call(tool, arguments, outcome)
                    if verdict.note:
                        content += "\n\n" + verdict.note
                    if verdict.repeated:
                        self._escalation = tool_escalation(tool)
                if outcome.note:
                    content += "\n\n" + outcome.note
            insert = next((i for i in range(batch + 1, len(self.messages)) if self.messages[i].get("role") == "user"), len(self.messages))
            self.messages.insert(insert, {"role": "tool", "tool_call_id": call["id"], "content": content})
        if images := image_parts(result):
            waited = next(call["function"]["name"] for call in calls if call["id"] == self.waiting_call)
            self.messages[:] = with_screenshots(self.messages, [(self.waiting_call, waited, images)])
        self.response = None

    def reply(self, outcome: Outcome) -> Reply:
        if outcome.kind == ESCALATION:
            words = phrase(self.language, "tool_loop_asker" if self.to_asker else "tool_loop", step=outcome.final)
            return parse_reply(words, self.language, plain=True, long=True)
        if outcome.status != "done":
            if self.cut and outcome.kind == "failed" and self.delivery and not self.delivery.sent:
                words, self.cut = split_reasoning(self.cut)[0], ""
                words = split_notes(words, self.language)[0].strip()
                if words and in_language(words, self.owner_language):
                    self.delivery.answered(words + "…", self.language, plain=self.plain, incomplete=False)
            if self.last_failure is not None and outcome.kind == "failed":
                raise AgentFailure(self.last_failure.kind, diagnostic=self.last_failure, model=self.model)
            raise AgentFailure(outcome.detail or "error")
        final = outcome.final
        if self.delivery:
            final = self.delivery.answer(final, language=self.language, plain=self.plain, cut=outcome.detail == INCOMPLETE,
                                         reminder_failed=outcome.reminder_failed)
        if isinstance(final, Reply):
            return final
        if not final.strip():
            raise AgentFailure("no_answer")
        read = incomplete_reply if outcome.detail == INCOMPLETE else parse_reply
        return read(final, self.language, plain=self.plain, long=True)
