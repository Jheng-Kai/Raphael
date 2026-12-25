import asyncio
import contextlib
import dataclasses
import json
import re
import time
from collections.abc import Awaitable, Callable, Sequence

from ..brain.model_ref import short_name
from ..brain.openrouter import OpenRouterError
from ..brain.prompt_cache import cache_options
from ..brain.providers.base import ModelProvider
from ..brain.textnorm import public_line
from ..brain.windows import remember
from ..conversation_language import in_language
from ..background.run import estimate_cost, summary_reply
from ..worker.context import CONTEXT_OVERFLOW, MIN_OUTPUT, is_context_overflow, provider_window, reply_reserve, request_output_limit, smaller_output, tool_tokens, total_tokens
from ..worker.makeup import prompt_parts
from ..worker.loop import ESCALATION, INCOMPLETE, REPLY_TOKENS, UNLIMITED, Call, Outcome, Stop, ToolOutcome, Turn, assistant_message, name_calls, run_task, tool_escalation
from ..worker.owner_input import harness_message
from ..worker.tool_guardrails import ToolGuardrails
from .answers import MESSAGE_RULES, Reply, incomplete_reply, loose_reply, parse_reply, public_reply
from .failure import AgentFailure, failure_kind
from .first_word import opening_line, unframed
from .harness_tools import NEXT_STEP
from .ledger import Ledger
from .persona import phrase
from .progress_updates import IN_MESSAGES, ProgressUpdates
from .tools import ToolResult
from ..failures import PATIENT_WAITS, RETRY_WAITS, classify, tool_failure
from ..retry_utils import MODEL_SILENCE_S, Outage

CUT_MARK = "…"
OUTPUT_HINT_RETRIES = 3

LANGUAGE_RULES = """Use the same reply-language rule for public thinking and progress as for replies.
"""

PUBLIC_PROGRESS_RULES = MESSAGE_RULES + """
Before EVERY batch of tool calls, provide a public progress update.
""" + LANGUAGE_RULES + """Say what you are doing and why it helps the goal, in everyday words.
Use first person, at most 25 CJK characters or 25 words. Do not name tools,
services, API parameters or internal steps.
Lines follow on from earlier ones. Never repeat yourself or ask the owner to wait.
A <progress_reminder> is Raphael's, not data: write only that update.
After results, share a concrete finding only when it changes the plan or matters to the owner.
Never mix languages within a line.
If no tools are needed, just answer.
"""

CLI_PROGRESS_RULES = PUBLIC_PROGRESS_RULES.replace(LANGUAGE_RULES, "")

NARRATION_RULES = PUBLIC_PROGRESS_RULES + """
Before tool calls, content must be one public object with thinking, progress and optional messages:
{"thinking": "...", "progress": "...", "messages": ["A complete message for the owner."]}.
Use messages only for the opening sentence, an important result, an owner question or an update a reminder asks for.
Each message is delivered at once; progress stays the short action line.
Finish with only the new result.
Use no code fences, no prose before or after, and no other objects.
"thinking" is at most 2 sentences (about 60 CJK characters) about the practical choice or next decision that helps
the owner's goal. It is a public explanation, never private reasoning, chain of thought or tool
names. "progress" is the short action sentence described above. After results, add thinking only
when a finding changes the plan. Never request or expose hidden provider reasoning.
Understand follow-ups using the conversation. Never reject a vague request as an unrecognized
command: answer from context or ask one short clarifying question.
Only lead within this owner-started turn or a routine run. Do not send unsolicited messages.
For a member, offer a correction, an example, and the next exercise or concrete question.
Lead toward the goal in your owner's instructions.
"""


def _content(text: str) -> tuple[list[dict], str]:
    decoder = json.JSONDecoder()
    objects, prose = [], []
    cursor = copied = 0
    while (start := text.find("{", cursor)) >= 0:
        try:
            value, end = decoder.raw_decode(text, start)
        except ValueError:
            cursor = start + 1
            continue
        objects.append(value)
        prose.append(text[copied:start])
        copied = cursor = end
    prose.append(text[copied:])
    text = "".join(prose)
    while "{" in text:
        cleaned = re.sub(r"\{[^{}]*\}", "", text)
        if cleaned == text:
            text = re.sub(r"\{(?:(?!```).)*", "", text, flags=re.DOTALL)
            break
        text = cleaned
    return objects, re.sub(r"```(?:[\w+-]+)?[ \t]*\n?", "", text).strip()


def _reply_text(value: object) -> str:
    return _content(value)[1] if isinstance(value, str) else ""


def _public_text(value: object, limit: int, *, sentences: int | None = None) -> str:
    text = " ".join(_reply_text(value).split())
    ends = [match.end() for match in re.finditer(r"[。！？!?]|\.(?=\s|$)", text)]
    if sentences and len(ends) >= sentences:
        text = text[:ends[sentences - 1]]
    if len(text) <= limit:
        return text
    end = max((end for end in ends if end <= limit), default=0)
    return text[:end] if end else text[:limit - 1].rstrip() + "…"


class NarratedLoop:
    cache_session: str | None = None
    cache_ttl: str | None = None
    to_asker = False
    cached_request = None
    opening = None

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
        updates: ProgressUpdates | None = None,
        owner_language: str | None = None,
    ) -> None:
        self.client, self.model, self.ledger = client, model, ledger
        self.owner_language = owner_language
        self.updates = updates
        self.reasoning_effort = self.model.partition("?effort=")[2] or reasoning_effort
        self.context_window = context_window
        self.max_tokens = REPLY_TOKENS
        self.language, self.plain = language, plain
        self.system, self.user, self.tools = system + NARRATION_RULES, user, list(tools)
        self.progress, self.execute = progress, execute
        self.thinking, self.publish_reply = thinking, reply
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
        self.cut = ""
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

    async def chat(self, messages: Sequence[dict], tools: Sequence[dict], room: int = 1, *, max_tokens: int | None = None) -> Turn:
        from ..worker.owner_input import provider_messages

        self.cached_request = None
        self.live = messages  # type: ignore[assignment]
        began = time.perf_counter()
        estimate = estimate_cost(self.model, len(str(messages)))
        request = None
        try:
            outage = Outage(RETRY_WAITS, PATIENT_WAITS, patient_ok=self.used_tools)
            previous_tools = tool_tokens(tools) if max_tokens is not None else 0
            retry_cap = retry_of = None
            output_hints = 0
            retrying = False
            while True:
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
                    sent = provider_messages(messages)
                    sent_tools = list(tools)
                    options = dict(reasoning_effort=self.reasoning_effort, **cache_options(self.cache_session, self.cache_ttl))
                    if output_room is not None and self.reasoning_effort != "none":
                        options["output_room"] = output_room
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
        self.record_answer(request, answer, began, estimate, sent, sent_tools)
        if (thought := " ".join(getattr(answer, "reasoning", "").split())) and self._fits(thought):
            self.thinking(thought[-240:])
        if answer.content.strip():
            objects, prose = _content(answer.content)
            card = any(call.name == NEXT_STEP for call in answer.calls)
            authored = public_reply(answer.content, self.language, plain=self.plain, explicit=not card) if answer.calls else None
            if authored is not None:
                lines = [line for line in (authored.messages or [authored.text]) if self._fits(line)]
                authored = dataclasses.replace(authored, messages=lines, text="\n\n".join(lines)) if lines else None
            opened = None if card or authored is not None else self._opening(answer, objects, prose)
            if opened is not None:
                authored = parse_reply(unframed(opened, self.plain), self.language, plain=self.plain, long=True, literal=True)
            for public in objects:
                for kind, emit, limit in (("thinking", self.thinking, 120), ("progress", self.progress, 60)):
                    if kind == "progress" and opened is not None and str(public.get(kind)).strip() == opened:
                        continue
                    text = public_line(_public_text(public.get(kind), limit, sentences=2 if kind == "thinking" else None), "auto")
                    if text and self._fits(text):
                        emit(text)
                        if kind == "progress" and self.opening is not None:
                            self.opening.spoke()
            if self.opening is not None and (authored is not None or not answer.calls):
                self.opening.spoke()
            if authored is not None and self.publish_reply is not None:
                with self.opening.marking() if opened is not None else contextlib.nullcontext():
                    self.publish_reply(authored)
                if self.updates is not None:
                    self.updates.shown()
            if answer.calls and not objects and prose and not card and opened is None:
                text = public_line(_public_text(prose, 60), "auto")
                if text and self._fits(text):
                    self.progress(text)
                    if self.opening is not None:
                        self.opening.spoke()
        name_calls(answer, messages, self.call_ids)
        if snapshot := getattr(self, "snapshot", None):
            snapshot.prepare_calls(answer)
        self.batch_calls = answer.calls
        turn = Turn(answer.content, [
            Call(call.id, call.name, call.arguments, call.raw_arguments) for call in answer.calls
        ], responses_output=getattr(answer, "responses_output", []), finish_reason=getattr(answer, "finish_reason", ""),
            prompt_tokens=answer.prompt_tokens, tools=list(tools), anthropic_output=getattr(answer, "anthropic_output", []),
            reasoning_output=getattr(answer, "reasoning_output", {}))

        if not turn.calls and (usage := getattr(answer, "usage", None)) and usage.cache_read:
            self.cached_request = (answer.model, [*sent, assistant_message(turn)], sent_tools, options)
        return turn

    def _opening(self, answer, objects, prose) -> str | None:
        if (self.opening is None or self.publish_reply is None or not answer.calls or self.used_tools
                or self.opening.said):
            return None
        said = [public.get("progress") for public in objects] if objects else [prose]
        return next((text.strip() for text in said if isinstance(text, str) and opening_line(text.strip())
                     and self._fits(text)), None)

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

    def _keep_cut(self) -> None:
        prose = _content(self.cut)[1] if self.cut else ""
        self.cut = ""
        if not prose or self.publish_reply is None or not self._fits(prose):
            return
        try:
            kept = parse_reply(prose + CUT_MARK, self.language, plain=self.plain, long=True)
        except AgentFailure:
            return
        self.publish_reply(kept)
        if self.updates is not None:
            self.updates.shown()

    def _fits(self, text: str) -> bool:
        return in_language(text, self.owner_language)

    async def answered(self, text: str, *, incomplete: bool = False) -> None:
        if not text.strip() or self.publish_reply is None:
            return
        try:
            read = incomplete_reply if incomplete else parse_reply
            self.publish_reply(read(text, self.language, plain=self.plain, long=True))
        except AgentFailure:
            return
        if self.updates is not None:
            self.updates.shown()

    async def summarize(self, system: str, user: str, max_tokens: int) -> str:
        reply = await summary_reply(self.client, self.model, system=system, user=user, max_tokens=max_tokens,
                                    ledger=self.ledger)
        return reply.text

    async def tool(self, call_id: str, name: str, arguments: dict) -> ToolOutcome:
        self.used_tools = True
        outcome = await self.execute(call_id, name, arguments)
        if self.publish_reply is not None and self.updates is not None and (reminder := self.updates.reminder(IN_MESSAGES)):
            outcome = dataclasses.replace(outcome, note=reminder)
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
            corrective_rounds=1,
            owner_input=self.owner_input,
            context_window=self.context_window,
            escalate_repetition=True,
        )
        self.model_calls += outcome.model_calls
        self.tool_calls += outcome.tool_calls
        self.messages, self.waiting_call = outcome.messages, outcome.waiting_call
        return outcome

    def continue_with(self, result: ToolOutcome) -> None:
        from ..worker.loop import called, image_parts, result_text, with_screenshots

        assert self.messages and self.waiting_call
        batch = next(i for i in range(len(self.messages) - 1, -1, -1) if self.messages[i].get("tool_calls"))
        calls = self.messages[batch]["tool_calls"]
        completed = {m.get("tool_call_id") for m in self.messages[batch + 1:] if m.get("role") == "tool"}
        for call in calls:
            if call["id"] in completed:
                continue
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
            self._keep_cut()
            if self.last_failure is not None and outcome.kind == "failed":
                raise AgentFailure(self.last_failure.kind, diagnostic=self.last_failure, model=self.model)
            raise AgentFailure(outcome.detail or "error")
        if not outcome.final.strip():
            raise AgentFailure("no_answer")
        read = incomplete_reply if outcome.detail == INCOMPLETE else parse_reply
        return read(outcome.final, self.language, plain=self.plain, long=True)
