import asyncio
import json
import logging
import math
import re
import threading
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from http import HTTPStatus
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from .catalog import CatalogEntry

import httpx

from .meter import Usage
from .meter import chat as _chat_usage
from .prompt_cache import mark as mark_cache
from .reasoning import REASONING_PARTS, TEXT_PARTS, split_reasoning
from .streams import MalformedStream, chat_completion
from ..failures import classify, redact
from ..retry_utils import CONNECT_TIMEOUT_S, provider_retry_after_seconds

logger = logging.getLogger(__name__)

BASE_URL = "https://openrouter.ai/api/v1"
ALPHA_URL = "https://openrouter.ai/api/alpha"

_APP_HEADERS = {"HTTP-Referer": "http://localhost/raphael", "X-OpenRouter-Title": "Raphael"}
_TOKEN = re.compile(r"[\x21-\x7e]+")

STT_MODELS_WITH_HINTS = (
    "openai/gpt-transcribe",
    "openai/whisper-large-v3-turbo",
    "microsoft/mai-transcribe-2",
)
MAX_KEYWORDS = 50
MAX_KEYWORD_CHARS = 64
_MAX_WHISPER_PROMPT_CHARS = 200
_TRANSCRIBE_CONTEXT = "口述聽寫。中文用繁體字（台灣用語），常夾雜英文技術名詞。"
_WHISPER_PROMPT_PREFIX = "詞彙："
_KEYWORD_FORBIDDEN = re.compile(r"[<>\r\n]")


@dataclass
class Completion:
    data: dict
    model: str
    cost_usd: float
    prompt_tokens: int
    completion_tokens: int
    latency_ms: int
    usage_known: bool = True
    usage: Usage | None = field(default=None, repr=False)


@dataclass
class Decision:
    answers: dict[str, Any]
    cost_usd: float
    latency_ms: int
    model: str = ""
    usage: Usage | None = field(default=None, repr=False)


@dataclass
class TextCompletion:
    text: str
    model: str
    cost_usd: float
    prompt_tokens: int
    completion_tokens: int
    latency_ms: int
    sources: list[dict[str, str]]
    usage_known: bool = True
    usage: Usage | None = field(default=None, repr=False)
    finish_reason: str = ""


@dataclass
class ToolCall:
    name: str
    arguments: Any


@dataclass
class ToolPlan:
    calls: list[ToolCall]
    model: str
    cost_usd: float
    prompt_tokens: int
    completion_tokens: int
    latency_ms: int
    usage_known: bool = True
    usage: Usage | None = field(default=None, repr=False)


@dataclass
class ChatToolCall:
    id: str
    name: str
    arguments: Any
    raw_arguments: str


@dataclass
class ChatTurn:
    content: str
    calls: list[ChatToolCall]
    model: str
    cost_usd: float
    prompt_tokens: int
    completion_tokens: int
    latency_ms: int
    usage_known: bool = True
    responses_output: list[dict] = field(default_factory=list, repr=False)
    finish_reason: str = ""
    usage: Usage | None = field(default=None, repr=False)
    reasoning: str = ""
    anthropic_output: list[dict] = field(default_factory=list, repr=False)
    reasoning_output: dict = field(default_factory=dict, repr=False)


@dataclass
class KeyInfo:
    label: str
    limit: float | None
    limit_remaining: float | None
    limit_reset: str | None
    usage_daily: float | None
    usage_monthly: float | None
    usage_weekly: float | None = None
    usage_total: float | None = None


@dataclass
class Transcription:
    text: str
    model: str
    cost_usd: float
    seconds: float
    input_tokens: int
    output_tokens: int
    latency_ms: int
    usage_known: bool = True


class OpenRouterError(Exception):
    def __init__(self, status: int, kind: str, message: str) -> None:
        super().__init__(status, kind, message)
        self.status = status
        self.kind = kind
        self.message = message
        self.retry_after: float | None = None
        self.partial = ""
        self.began = False

    def __str__(self) -> str:
        return self.message


@dataclass
class _Reply:
    status: int
    body: Any
    latency_ms: int
    anthropic_output: list[dict] = field(default_factory=list, repr=False)


def _failure(
    status: int, kind: str, message: str, cause: Exception | None = None, retry_after: float | None = None
) -> OpenRouterError:
    if cause is None:
        logger.warning("OpenRouter call failed: status=%s kind=%s", status, kind)
    else:
        logger.warning(
            "OpenRouter call failed: status=%s kind=%s cause=%s", status, kind, type(cause).__name__
        )
    failure = classify({"kind": kind, "status": status, "message": message, "retry_after": retry_after})
    error = OpenRouterError(status, kind, failure.reason)
    error.diagnostic = failure
    error.retry_after = retry_after
    return error


def carrying_partial(error: OpenRouterError, cause: Exception) -> OpenRouterError:
    error.partial, error.began = getattr(cause, "partial", ""), getattr(cause, "began", False)
    return error


def keeping_words(error: OpenRouterError, body: object) -> OpenRouterError:
    choices = body.get("choices") if isinstance(body, dict) else None
    choice = choices[0] if isinstance(choices, list) and choices else None
    message = choice.get("message") if isinstance(choice, dict) else None
    content = message.get("content") if isinstance(message, dict) else None
    error.partial = split_reasoning(content)[0] if isinstance(content, str) else ""
    error.began = isinstance(message, dict) and any(value for name, value in message.items() if name != "role")
    return error


def request_timeout(timeout_s: float) -> httpx.Timeout:
    return httpx.Timeout(timeout_s, connect=min(timeout_s, CONNECT_TIMEOUT_S))


def retry_after_of(response: httpx.Response, decoded: Any) -> float | None:
    return provider_retry_after_seconds(SimpleNamespace(response=response, body=decoded))


async def exchange(
    client: httpx.AsyncClient, method: str, url: str, timeout_s: float, stream: bool, **request: Any
) -> tuple[httpx.Response, Any]:
    if not stream:
        response = await client.request(method, url, timeout=request_timeout(timeout_s), **request)
        return response, _decoded(response)
    async with client.stream(method, url, timeout=request_timeout(timeout_s), **request) as response:
        if response.is_success and response.headers.get("content-type", "").startswith("text/event-stream"):
            return response, await chat_completion(response, timeout_s)
        await response.aread()
        return response, _decoded(response)


def _decoded(response: httpx.Response) -> Any:
    try:
        return response.json()
    except ValueError:
        return None


def _authorization(key: str | None) -> str:
    key = (key or "").strip()
    if not key:
        raise OpenRouterError(0, "auth", "No OpenRouter key")
    if not _TOKEN.fullmatch(key):
        raise OpenRouterError(0, "auth", "The OpenRouter key has characters a key cannot have")
    return f"Bearer {key}"


def _described(exc: Exception) -> str:
    return str(exc) or type(exc).__name__


def _error_object(body: object) -> dict:
    error = body.get("error") if isinstance(body, dict) else None
    return error if isinstance(error, dict) else {}


def _message(error: dict, default: str) -> str:
    message = error.get("message")
    return message if isinstance(message, str) and message else default


_KIND_OF_STATUS = {
    HTTPStatus.UNAUTHORIZED: "auth",
    HTTPStatus.PAYMENT_REQUIRED: "credits",
    HTTPStatus.REQUEST_TIMEOUT: "timeout",
    HTTPStatus.TOO_MANY_REQUESTS: "rate_limit",
}


def _kind_for(status: int, error: dict, retry_after: float | None = None) -> str:
    if status == HTTPStatus.FORBIDDEN:
        metadata = error.get("metadata")
        limited = isinstance(metadata, dict) and metadata.get("limit_source")
        kind = "credits" if limited else "bad_request"
    elif status in _KIND_OF_STATUS:
        kind = _KIND_OF_STATUS[status]
    elif status >= HTTPStatus.INTERNAL_SERVER_ERROR:
        return "server"
    elif status >= HTTPStatus.BAD_REQUEST:
        kind = "bad_request"
    else:
        return "bad_response"
    if kind not in ("bad_request", "rate_limit"):
        return kind
    said = classify({"kind": kind, "status": status, "message": _message(error, ""), "retry_after": retry_after}, record=False).kind
    return said if said in ("context_overflow", "payload_too_large", "content_policy", "credits", "usage_limit") else kind


def _reported_error(error: dict, status: int, default_message: str) -> OpenRouterError:
    code = error.get("code")
    return _failure(
        code if type(code) is int else status, "server", _message(error, default_message)
    )


def _is_number(value: object) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool)


def _amount_or_none(value: object) -> float | None:
    return value if _is_number(value) else None


def _warn_unusable(field: str, value: object) -> None:
    if value is not None:
        logger.warning("OpenRouter usage.%s is not a usable number, counted as 0", field)


def _usage_amount(usage: dict, field: str) -> float:
    value = usage.get(field)
    if _is_number(value):
        return value
    _warn_unusable(field, value)
    return 0.0


def _usage_cost(usage: dict) -> float:
    cost = _usage_amount(usage, "cost")
    return cost if math.isfinite(cost) and cost >= 0 else 0.0


def _known_cost(usage: dict) -> bool:
    return _is_number(usage.get("cost")) and _usage_cost(usage) == usage.get("cost")


def _usage_count(usage: dict, field: str) -> int:
    value = usage.get(field)
    if isinstance(value, int) and _is_number(value):
        return value
    _warn_unusable(field, value)
    return 0


def _to_completion(reply: _Reply, requested_model: str) -> Completion:
    body = reply.body
    choices = body.get("choices") if isinstance(body, dict) else None
    choice = choices[0] if isinstance(choices, list) and choices else None
    if not isinstance(choice, dict):
        raise _failure(reply.status, "bad_response", "The reply has no choices")
    if choice.get("finish_reason") == "error":
        raise _reported_error(
            _error_object(choice), reply.status, "The model ended its reply with an error"
        )

    message = choice.get("message")
    content = message.get("content") if isinstance(message, dict) else None
    if isinstance(content, str):
        content = split_reasoning(content)[0]
    try:
        data = json.loads(content)
    except (TypeError, ValueError) as exc:
        empty = isinstance(message, dict) and (content is None or isinstance(content, str) and not content.strip())
        if empty or choice.get("finish_reason") == "length":
            logger.warning("Completion failed: model=%s kind=truncated", requested_model)
            raise OpenRouterError(reply.status, "truncated", "Incomplete JSON response") from None
        raise _failure(reply.status, "bad_response", "The reply is not valid JSON") from exc
    if not isinstance(data, dict):
        if choice.get("finish_reason") == "length":
            logger.warning("Completion failed: model=%s kind=truncated", requested_model)
            raise OpenRouterError(reply.status, "truncated", "Incomplete JSON response") from None
        raise _failure(reply.status, "bad_response", "The reply is JSON but not an object")

    raw_usage = body.get("usage")
    usage = raw_usage if isinstance(raw_usage, dict) else {}
    answered_by = body.get("model")
    return Completion(
        data=data,
        model=answered_by if isinstance(answered_by, str) and answered_by else requested_model,
        cost_usd=_usage_amount(usage, "cost"),
        prompt_tokens=_usage_count(usage, "prompt_tokens"),
        completion_tokens=_usage_count(usage, "completion_tokens"),
        latency_ms=reply.latency_ms,
        usage_known=body.get("_usage_known", _known_cost(usage)),
        usage=_chat_usage(usage),
    )


def _usage_of(body: Any) -> dict:
    raw_usage = body.get("usage") if isinstance(body, dict) else None
    return raw_usage if isinstance(raw_usage, dict) else {}


def _to_decision(reply: _Reply) -> Decision:
    answers = reply.body.get("answers") if isinstance(reply.body, dict) else None
    if not isinstance(answers, dict):
        raise _failure(reply.status, "bad_response", "The reply has no answers")
    return Decision(
        answers=answers,
        cost_usd=_usage_cost(_usage_of(reply.body)),
        latency_ms=reply.latency_ms,
        usage=_chat_usage(_usage_of(reply.body)),
    )


_MAX_SOURCES = 5


def _sources(annotations: Any) -> list[dict[str, str]]:
    sources: list[dict[str, str]] = []
    if not isinstance(annotations, list):
        return sources
    for annotation in annotations:
        if not isinstance(annotation, dict) or annotation.get("type") != "url_citation":
            continue
        citation = annotation.get("url_citation")
        url = citation.get("url") if isinstance(citation, dict) else None
        if not isinstance(url, str) or not url or any(s["url"] == url for s in sources):
            continue
        title = citation.get("title")
        sources.append({"title": title if isinstance(title, str) else "", "url": url})
        if len(sources) == _MAX_SOURCES:
            break
    return sources


def _to_text_completion(reply: _Reply, requested_model: str) -> TextCompletion:
    body = reply.body
    choices = body.get("choices") if isinstance(body, dict) else None
    choice = choices[0] if isinstance(choices, list) and choices else None
    if not isinstance(choice, dict):
        raise _failure(reply.status, "bad_response", "The reply has no choices")
    if choice.get("finish_reason") == "error":
        raise _reported_error(
            _error_object(choice), reply.status, "The model ended its reply with an error"
        )
    message = choice.get("message")
    content = message.get("content") if isinstance(message, dict) else None
    if isinstance(content, str):
        content = split_reasoning(content)[0]
    content = content.strip() if isinstance(content, str) else ""
    if not content and choice.get("finish_reason") != "length":
        raise _failure(reply.status, "bad_response", "The reply has no text")
    usage = _usage_of(body)
    answered_by = body.get("model")
    return TextCompletion(
        text=content,
        model=answered_by if isinstance(answered_by, str) and answered_by else requested_model,
        cost_usd=_usage_cost(usage),
        prompt_tokens=_usage_count(usage, "prompt_tokens"),
        completion_tokens=_usage_count(usage, "completion_tokens"),
        latency_ms=reply.latency_ms,
        sources=_sources(message.get("annotations")) if isinstance(message, dict) else [],
        usage_known=body.get("_usage_known", _known_cost(usage)),
        usage=_chat_usage(usage),
        finish_reason=choice["finish_reason"] if isinstance(choice.get("finish_reason"), str) else "",
    )


def _to_tool_plan(reply: _Reply, requested_model: str) -> ToolPlan:
    body = reply.body
    choices = body.get("choices") if isinstance(body, dict) else None
    choice = choices[0] if isinstance(choices, list) and choices else None
    if not isinstance(choice, dict):
        raise _failure(reply.status, "bad_response", "The reply has no choices")
    if choice.get("finish_reason") == "error":
        raise _reported_error(
            _error_object(choice), reply.status, "The model ended its reply with an error"
        )
    message = choice.get("message")
    raw_calls = message.get("tool_calls") if isinstance(message, dict) else None
    calls: list[ToolCall] = []
    for raw in raw_calls if isinstance(raw_calls, list) else []:
        function = raw.get("function") if isinstance(raw, dict) else None
        name = function.get("name") if isinstance(function, dict) else None
        if not isinstance(name, str) or not name:
            continue
        arguments = function.get("arguments")
        if isinstance(arguments, str):
            try:
                arguments = json.loads(arguments) if arguments.strip() else {}
            except ValueError:
                continue
        calls.append(ToolCall(name=name, arguments=arguments))
    usage = _usage_of(body)
    answered_by = body.get("model")
    return ToolPlan(
        calls=calls,
        model=answered_by if isinstance(answered_by, str) and answered_by else requested_model,
        cost_usd=_usage_cost(usage),
        prompt_tokens=_usage_count(usage, "prompt_tokens"),
        completion_tokens=_usage_count(usage, "completion_tokens"),
        latency_ms=reply.latency_ms,
        usage_known=body.get("_usage_known", _known_cost(usage)),
        usage=_chat_usage(usage),
    )


def _content_text(content: Any) -> tuple[str, str]:
    reasoning: list[str] = []
    if isinstance(content, list):
        words = []
        for part in content:
            if not isinstance(part, dict):
                continue
            kind = part.get("type")
            if kind in REASONING_PARTS:
                thought = next((part[key] for key in ("text", "thinking", "reasoning", "summary") if isinstance(part.get(key), str)), "")
                if thought.strip():
                    reasoning.append(thought.strip())
            elif kind in TEXT_PARTS and isinstance(part.get("text"), str):
                words.append(part["text"])
        content = "".join(words)
    elif not isinstance(content, str):
        return "", ""
    answer, thought = split_reasoning(content)
    if thought:
        reasoning.append(thought)
    return answer, "\n".join(reasoning)


UNKNOWN_REASONING = " "


def _held_reasoning(message: dict, route: str, name: str) -> dict:
    held = message.get(name)
    whole = isinstance(held, list) and all(isinstance(part, dict) for part in held) if name == "reasoning_details" else isinstance(held, str)
    return {"route": route, name: held} if held and whole else {}


def _replayed_reasoning(message: dict, route: str, name: str) -> dict:
    if (held := message.get("reasoning_output")) and held["route"] == route:
        return {name: held[name]}
    return {name: UNKNOWN_REASONING} if name == "reasoning_content" and message.get("role") == "assistant" else {}


def _to_chat_turn(reply: _Reply, requested_model: str, *, route: str = "", reasoning_field: str = "") -> ChatTurn:
    body = reply.body
    choices = body.get("choices") if isinstance(body, dict) else None
    choice = choices[0] if isinstance(choices, list) and choices else None
    if not isinstance(choice, dict):
        raise _failure(reply.status, "bad_response", "The reply has no choices")
    if choice.get("finish_reason") == "error":
        raise keeping_words(
            _reported_error(_error_object(choice), reply.status, "The model ended its reply with an error"), body
        )
    message = choice.get("message")
    message = message if isinstance(message, dict) else {}
    raw_calls = message.get("tool_calls")
    calls: list[ChatToolCall] = []
    for index, raw in enumerate(raw_calls if isinstance(raw_calls, list) else []):
        function = raw.get("function") if isinstance(raw, dict) else None
        name = function.get("name") if isinstance(function, dict) else None
        if not isinstance(name, str) or not name:
            continue
        written = function.get("arguments")
        arguments: Any = written
        text = written if isinstance(written, str) else json.dumps(written or {})
        if isinstance(written, str):
            try:
                arguments = json.loads(written) if written.strip() else {}
            except ValueError:
                arguments = None
        call_id = raw.get("id")
        calls.append(
            ChatToolCall(
                id=call_id if isinstance(call_id, str) and call_id else f"unnamed_call_{index}",
                name=name,
                arguments=arguments,
                raw_arguments=text,
            )
        )
    usage = _usage_of(body)
    answered_by = body.get("model")
    content, reasoning = _content_text(message.get("content"))
    return ChatTurn(
        content=content,
        reasoning=reasoning,
        anthropic_output=reply.anthropic_output,
        reasoning_output=_held_reasoning(message, route, reasoning_field) if calls or reasoning_field == "reasoning_content" else {},
        calls=calls,
        model=answered_by if isinstance(answered_by, str) and answered_by else requested_model,
        cost_usd=_usage_cost(usage),
        prompt_tokens=_usage_count(usage, "prompt_tokens"),
        completion_tokens=_usage_count(usage, "completion_tokens"),
        latency_ms=reply.latency_ms,
        usage_known=_known_cost(usage),
        finish_reason=choice["finish_reason"] if isinstance(choice.get("finish_reason"), str) else "",
        usage=_chat_usage(usage),
    )


def _to_key_info(reply: _Reply) -> KeyInfo:
    data = reply.body.get("data") if isinstance(reply.body, dict) else None
    if not isinstance(data, dict):
        raise _failure(reply.status, "bad_response", "The reply has no key data")
    label = data.get("label")
    limit_reset = data.get("limit_reset")
    return KeyInfo(
        label=label if isinstance(label, str) else "",
        limit=_amount_or_none(data.get("limit")),
        limit_remaining=_amount_or_none(data.get("limit_remaining")),
        limit_reset=limit_reset if isinstance(limit_reset, str) else None,
        usage_daily=_amount_or_none(data.get("usage_daily")),
        usage_monthly=_amount_or_none(data.get("usage_monthly")),
        usage_weekly=_amount_or_none(data.get("usage_weekly")),
        usage_total=_amount_or_none(data.get("usage")),
    )


def _keywords(hints: Sequence[str]) -> list[str]:
    kept: list[str] = []
    for hint in hints:
        word = hint.strip()
        if not word or len(word) > MAX_KEYWORD_CHARS or _KEYWORD_FORBIDDEN.search(word):
            continue
        if word not in kept:
            kept.append(word)
        if len(kept) == MAX_KEYWORDS:
            break
    return kept


def _whisper_prompt(keywords: list[str]) -> str:
    prompt = _WHISPER_PROMPT_PREFIX
    for word in keywords:
        piece = word if prompt == _WHISPER_PROMPT_PREFIX else f"、{word}"
        if len(prompt) + len(piece) > _MAX_WHISPER_PROMPT_CHARS:
            break
        prompt += piece
    return prompt


def transcription_body(
    model: str,
    audio_b64: str,
    audio_format: str,
    *,
    language: str | None,
    hints: Sequence[str],
    languages: Sequence[str] = (),
) -> dict[str, Any]:
    body: dict[str, Any] = {
        "model": model,
        "input_audio": {"data": audio_b64, "format": audio_format},
    }
    provider: dict[str, Any] = {"data_collection": "deny"}
    keywords = _keywords(hints)
    if model == "openai/gpt-transcribe":
        options: dict[str, Any] = {"prompt": _TRANSCRIBE_CONTEXT}
        if keywords:
            options["keywords"] = keywords
        if language:
            options["languages"] = [language]
        elif languages:
            options["languages"] = list(languages)
        provider["options"] = {"openai": options}
    else:
        if language:
            body["language"] = language
        if model == "openai/whisper-large-v3-turbo" and keywords:
            provider["options"] = {"groq": {"prompt": _whisper_prompt(keywords)}}
        if model == "microsoft/mai-transcribe-2" and keywords:
            provider["options"] = {"azure": {"phraseList": {"phrases": keywords}}}
    body["provider"] = provider
    return body


def _to_transcription(reply: _Reply, model: str) -> Transcription:
    body = reply.body
    text = body.get("text") if isinstance(body, dict) else None
    if not isinstance(text, str):
        raise _failure(reply.status, "bad_response", "The reply has no text")
    raw_usage = body.get("usage")
    usage = raw_usage if isinstance(raw_usage, dict) else {}
    return Transcription(
        text=text,
        model=model,
        cost_usd=_usage_amount(usage, "cost"),
        seconds=_usage_amount(usage, "seconds"),
        input_tokens=_usage_count(usage, "input_tokens"),
        output_tokens=_usage_count(usage, "output_tokens"),
        latency_ms=reply.latency_ms,
        usage_known=_known_cost(usage),
    )


class OpenRouterClient:
    reasoning_field = "reasoning_details"

    def __init__(
        self, key_provider: Callable[[], str | None], http: httpx.AsyncClient | None = None,
        *, model_catalog: Callable[[], Sequence["CatalogEntry"] | None] | None = None,
    ) -> None:
        self._key_provider = key_provider
        self._model_catalog = model_catalog
        self._http = http
        self._own_http: httpx.AsyncClient | None = None
        self._own_http_lock = threading.Lock()
        self._connection_warm: asyncio.Task | None = None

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
        body: dict[str, Any] = {
            "model": model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
            "response_format": {
                "type": "json_schema",
                "json_schema": {"name": schema_name, "strict": True, "schema": schema},
            },
            "provider": {"require_parameters": True, "sort": "latency", "data_collection": "deny"},
            "max_tokens": max_tokens,
        }
        effort = reasoning_effort
        if effort == "none" and self._model_catalog is not None:
            entry = next((e for e in self._model_catalog() or () if e.id == model), None)
            if entry is not None:
                if "reasoning" not in entry.capabilities:
                    effort = None
                elif "reasoning_off" not in entry.capabilities:
                    efforts = entry.reasoning_efforts or ("low",)
                    effort = next((e for e in ("minimal", "low") if e in efforts), efforts[0])
        if effort is not None:
            body["reasoning"] = {"effort": effort}
        models = [m for m in fallbacks if m != model]
        if models:
            body["models"] = models
        reply = await self._request(
            "POST", "/chat/completions", self._stored_key(), timeout_s, body
        )
        return _to_completion(reply, model)

    async def decide(
        self, *, model: str, state: dict, questions: dict, timeout_s: float
    ) -> Decision:
        body = {
            "model": model,
            "state": state,
            "questions": questions,
            "provider": {"data_collection": "deny"},
        }
        reply = await self._request(
            "POST", "/decisions", self._stored_key(), timeout_s, body, base_url=ALPHA_URL
        )
        return _to_decision(reply)

    async def chat_text(
        self,
        *,
        model: str,
        system: str,
        user: str | Sequence[dict],
        timeout_s: float,
        max_tokens: int,
        plugins: Sequence[dict] | None = None,
        reasoning_effort: str = "none",
    ) -> TextCompletion:
        body: dict[str, Any] = {
            "model": model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user if isinstance(user, str) else list(user)},
            ],
            "provider": {"sort": "latency", "data_collection": "deny"},
            "reasoning": {"effort": reasoning_effort},
            "max_tokens": max_tokens,
        }
        if plugins:
            body["plugins"] = list(plugins)
        reply = await self._request(
            "POST", "/chat/completions", self._stored_key(), timeout_s, body
        )
        return _to_text_completion(reply, model)

    async def plan_tools(
        self,
        *,
        model: str,
        fallbacks: list[str],
        system: str,
        user: str,
        tools: Sequence[dict],
        timeout_s: float,
        max_tokens: int,
        reasoning_effort: str = "none",
    ) -> ToolPlan:
        body: dict[str, Any] = {
            "model": model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
            "tools": list(tools),
            "tool_choice": "auto",
            "provider": {"require_parameters": True, "sort": "latency", "data_collection": "deny"},
            "reasoning": {"effort": reasoning_effort},
            "max_tokens": max_tokens,
        }
        models = [m for m in fallbacks if m != model]
        if models:
            body["models"] = models
        reply = await self._request(
            "POST", "/chat/completions", self._stored_key(), timeout_s, body
        )
        return _to_tool_plan(reply, model)

    async def chat_tools(
        self,
        *,
        model: str,
        fallbacks: list[str],
        messages: Sequence[dict],
        tools: Sequence[dict],
        timeout_s: float,
        max_tokens: int,
        reasoning_effort: str = "none",
        session: str | None = None,
        cache_ttl: str | None = None,
        _native_anthropic: bool = False,
        output_room: int | None = None,
    ) -> ChatTurn:
        provider: dict[str, Any] = {"require_parameters": True, "data_collection": "deny"}
        if session is None:
            provider["sort"] = "latency"
        excluded = {"responses_output"} if _native_anthropic else {"responses_output", "anthropic_output"}
        route, replayed = f"{self.base_url} {model}", self.reasoning_field
        messages = [{key: value for key, value in message.items() if key not in {*excluded, "reasoning_output"}}
                    | _replayed_reasoning(message, route, replayed) for message in messages]
        body: dict[str, Any] = {
            "model": model,
            "messages": mark_cache(messages, tools, cache_ttl) if cache_ttl and model.startswith("anthropic/") else list(messages),
            "provider": provider,
            "reasoning": {"effort": reasoning_effort},
            "max_tokens": max_tokens,
        }
        if tools:
            body["tools"] = list(tools)
            body["tool_choice"] = "auto"
        models = [m for m in fallbacks if m != model]
        if models:
            body["models"] = models
        reply = await self._request(
            "POST", "/chat/completions", self._stored_key(), timeout_s, body, stream=True,
            headers={"x-session-id": session} if session else None, output_room=output_room,
        )
        return _to_chat_turn(reply, model, route=route, reasoning_field=replayed)

    async def transcribe(
        self,
        *,
        model: str,
        audio_b64: str,
        language: str | None,
        hints: Sequence[str],
        timeout_s: float,
        audio_format: str = "wav",
        languages: Sequence[str] = (),
    ) -> Transcription:
        body = transcription_body(
            model, audio_b64, audio_format, language=language, hints=hints, languages=languages
        )
        reply = await self._request(
            "POST", "/audio/transcriptions", self._stored_key(), timeout_s, body
        )
        return _to_transcription(reply, model)

    async def key_info(self, key: str | None = None, timeout_s: float = 5.0) -> KeyInfo:
        key = self._stored_key() if key is None else key
        return _to_key_info(await self._request("GET", "/key", key, timeout_s))

    async def models(self, timeout_s: float = 5.0) -> list[dict]:
        reply = await self._request(
            "GET", "/models?output_modalities=all", None, timeout_s, public=True
        )
        data = reply.body.get("data") if isinstance(reply.body, dict) else None
        if not isinstance(data, list):
            raise _failure(reply.status, "bad_response", "The reply is not a list of models")
        return data

    def warm_up(self) -> None:
        self._client()

    base_url = BASE_URL

    def start_connection_warmup(self) -> None:
        if self._connection_warm is None or self._connection_warm.done():
            self._connection_warm = asyncio.create_task(self.warm_connection())

    async def warm_connection(self) -> None:
        try:
            client = await asyncio.to_thread(self._client)
            await client.head(self.base_url + "/models", timeout=2.0, follow_redirects=False)
        except Exception as exc:
            logger.debug("OpenRouter connection warmup failed: %s", type(exc).__name__)

    async def aclose(self) -> None:
        if self._connection_warm is not None and not self._connection_warm.done():
            self._connection_warm.cancel()
            await asyncio.gather(self._connection_warm, return_exceptions=True)
        self._connection_warm = None
        own_http, self._own_http = self._own_http, None
        if own_http is not None:
            await own_http.aclose()

    def _stored_key(self) -> str | None:
        try:
            return self._key_provider()
        except Exception as exc:
            raise _failure(0, "auth", "Could not read the OpenRouter key", exc) from exc

    def _client(self) -> httpx.AsyncClient:
        if self._http is not None:
            return self._http
        with self._own_http_lock:
            if self._own_http is None:
                limits = httpx.Limits(keepalive_expiry=120)
                try:
                    self._own_http = httpx.AsyncClient(http2=True, limits=limits)
                except ImportError:
                    logger.warning("HTTP/2 dependencies missing; using HTTP/1.1 until uv sync --locked")
                    self._own_http = httpx.AsyncClient(limits=limits)
            return self._own_http

    async def _request(
        self,
        method: str,
        path: str,
        key: str | None,
        timeout_s: float,
        body: dict | None = None,
        *,
        public: bool = False,
        base_url: str = BASE_URL,
        stream: bool = False,
        headers: dict[str, str] | None = None,
        output_room: int | None = None,
    ) -> _Reply:
        if output_room is not None and body is not None:
            body = {**body, "max_tokens": min(body["max_tokens"], output_room)}
        headers = {**_APP_HEADERS, **(headers or {})}
        if not public:
            headers["Authorization"] = _authorization(key)
        if stream:
            body = {**body, "stream": True}
        client = self._client()
        started = time.perf_counter()
        try:
            response, decoded = await exchange(
                client, method, base_url + path, timeout_s, stream, headers=headers, json=body
            )
        except httpx.TimeoutException as exc:
            raise carrying_partial(_failure(0, "timeout", _described(exc)), exc) from exc
        except httpx.DecodingError as exc:
            raise _failure(0, "bad_response", _described(exc)) from exc
        except httpx.TransportError as exc:
            raise carrying_partial(_failure(0, "network", _described(exc)), exc) from exc
        except MalformedStream as exc:
            raise carrying_partial(_failure(0, "bad_response", _described(exc)), exc) from exc
        latency_ms = round((time.perf_counter() - started) * 1000)

        status = response.status_code
        error = _error_object(decoded)

        if not response.is_success:
            reason = redact(_message(error, f"HTTP {status}"), secrets=[
                value.removeprefix("Bearer ") for value in headers.values()])
            wait = retry_after_of(response, decoded)
            failure = _failure(status, _kind_for(status, error, wait), reason, retry_after=wait)
            if body and "max_tokens" in body:
                failure.attempted_output = body["max_tokens"]
            raise failure
        if isinstance(decoded, dict) and decoded.get("error"):
            error = {**error, "message": redact(_message(error, "OpenRouter reported an error"),
                                                secrets=headers.values())}
            raise keeping_words(_reported_error(error, status, "OpenRouter reported an error"), decoded)
        return _Reply(status, decoded, latency_ms)
