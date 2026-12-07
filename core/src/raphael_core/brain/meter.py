import math
from dataclasses import dataclass, fields, replace

_MOST = 10**12


@dataclass(frozen=True)
class Usage:
    input: int = 0
    cache_read: int = 0
    cache_write: int = 0
    cache_write_long: int = 0
    output: int = 0
    reasoning: int = 0
    reported_cost: float | None = None

    @property
    def prompt(self) -> int:
        return self.input + self.cache_read + self.cache_write + self.cache_write_long

    @property
    def hit_rate(self) -> float | None:
        return self.cache_read / self.prompt if self.prompt else None

    def __bool__(self) -> bool:
        return any(getattr(self, name) for name in TOKENS) or bool(self.reported_cost)

    def __add__(self, other: "Usage") -> "Usage":
        cost = None if self.reported_cost is None and other.reported_cost is None else \
            (self.reported_cost or 0.0) + (other.reported_cost or 0.0)
        return Usage(**{name: getattr(self, name) + getattr(other, name) for name in TOKENS}, reported_cost=cost)

    def as_dict(self) -> dict:
        return {name: getattr(self, name) for name in (*TOKENS, "reported_cost")}

    @classmethod
    def from_dict(cls, data) -> "Usage | None":
        if not isinstance(data, dict):
            return None
        return cls(**{name: _count(data, name) for name in TOKENS}, reported_cost=_cost(data.get("reported_cost")))


TOKENS = tuple(item.name for item in fields(Usage) if item.name != "reported_cost")


def _count(mapping, *keys: str) -> int:
    if not isinstance(mapping, dict):
        return 0
    for key in keys:
        value = mapping.get(key)
        if type(value) is int and 0 <= value < _MOST:
            return value
        if type(value) is float and value.is_integer() and 0 <= value < _MOST:
            return int(value)
    return 0


def _cost(value) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value) if math.isfinite(value) and value >= 0 else None


def anthropic(usage) -> Usage:
    written = _count(usage, "cache_creation_input_tokens")
    split = usage.get("cache_creation") if isinstance(usage, dict) else None
    short, long = written, 0
    if isinstance(split, dict):
        short, long = _count(split, "ephemeral_5m_input_tokens"), _count(split, "ephemeral_1h_input_tokens")
        short += max(0, written - short - long)
    return Usage(input=_count(usage, "input_tokens"), cache_read=_count(usage, "cache_read_input_tokens"),
                 cache_write=short, cache_write_long=long, output=_count(usage, "output_tokens"),
                 reported_cost=_cost(usage.get("cost")) if isinstance(usage, dict) else None)


def chat(usage) -> Usage:
    if not isinstance(usage, dict):
        return Usage()
    details, out = usage.get("prompt_tokens_details"), usage.get("completion_tokens_details")
    prompt, read, written = _count(usage, "prompt_tokens"), _count(details, "cached_tokens"), _count(details, "cache_write_tokens")
    written_long = _count(details, "cache_write_long_tokens")
    return Usage(input=max(0, prompt - read - written - written_long), cache_read=read, cache_write=written,
                 cache_write_long=written_long,
                 output=_count(usage, "completion_tokens"), reasoning=_count(out, "reasoning_tokens"),
                 reported_cost=_cost(usage.get("cost")))


def responses(usage) -> Usage:
    if not isinstance(usage, dict):
        return Usage()
    details, out = usage.get("input_tokens_details"), usage.get("output_tokens_details")
    total, read, written = _count(usage, "input_tokens"), _count(details, "cached_tokens"), _count(details, "cache_write_tokens")
    return Usage(input=max(0, total - read - written), cache_read=read, cache_write=written,
                 output=_count(usage, "output_tokens"), reasoning=_count(out, "reasoning_tokens"))


def codex(breakdown) -> Usage:
    total = _count(breakdown, "inputTokens", "input_tokens")
    read = _count(breakdown, "cachedInputTokens", "cached_input_tokens")
    written = _count(breakdown, "cacheWriteInputTokens", "cache_write_input_tokens")
    return Usage(input=max(0, total - read - written), cache_read=read, cache_write=written,
                 output=_count(breakdown, "outputTokens", "output_tokens"),
                 reasoning=_count(breakdown, "reasoningOutputTokens", "reasoning_output_tokens"))


def antigravity(usage) -> Usage:
    return Usage(input=_count(usage, "input_tokens"), cache_read=_count(usage, "cache_read_tokens"),
                 output=_count(usage, "output_tokens"), reasoning=_count(usage, "thinking_tokens"))


def cursor(usage) -> Usage:
    return Usage(input=_count(usage, "inputTokens"), cache_read=_count(usage, "cacheReadTokens"),
                 cache_write=_count(usage, "cacheWriteTokens"), output=_count(usage, "outputTokens"),
                 reasoning=_count(usage, "reasoningTokens"))


def acp(usage) -> Usage:
    return Usage(input=_count(usage, "inputTokens"), cache_read=_count(usage, "cachedReadTokens"),
                 cache_write=_count(usage, "cachedWriteTokens"), output=_count(usage, "outputTokens"),
                 reasoning=_count(usage, "thoughtTokens"))


def claude_code_model(entry) -> Usage:
    return Usage(input=_count(entry, "inputTokens"), cache_read=_count(entry, "cacheReadInputTokens"),
                 cache_write=_count(entry, "cacheCreationInputTokens"), output=_count(entry, "outputTokens"),
                 reported_cost=_cost(entry.get("costUSD")) if isinstance(entry, dict) else None)


def delta(now: Usage, before: Usage | None) -> Usage:
    if before is None or any(getattr(now, name) < getattr(before, name) for name in TOKENS):
        return now
    cost = now.reported_cost
    if cost is not None and before.reported_cost is not None:
        cost = round(max(0.0, cost - before.reported_cost), 12)
    return replace(now, **{name: getattr(now, name) - getattr(before, name) for name in TOKENS}, reported_cost=cost)


def most(one: Usage, other: Usage) -> Usage:
    merged = Usage(**{name: max(getattr(one, name), getattr(other, name)) for name in TOKENS},
                   reported_cost=one.reported_cost if other.reported_cost is None else other.reported_cost)
    written = max(one.cache_write + one.cache_write_long, other.cache_write + other.cache_write_long)
    return replace(merged, cache_write=written - merged.cache_write_long)


def less(total: Usage, part: Usage) -> Usage:
    return Usage(**{name: getattr(total, name) - getattr(part, name) for name in TOKENS}, reported_cost=total.reported_cost)


PRICE_WEIGHTS = {"input": 1.0, "cache_read": 0.1, "cache_write": 1.25, "cache_write_long": 2.0, "output": 5.0}


def price_weight(usage: Usage) -> float:
    return sum(max(0, getattr(usage, name)) * weight for name, weight in PRICE_WEIGHTS.items())


def spread(cost: float | None, weights: list[float]) -> list[float | None]:
    whole = sum(weights)
    if cost is None or whole <= 0:
        return [None] * (len(weights) - 1) + [cost]
    last = max(index for index, weight in enumerate(weights) if weight > 0)
    shares = [cost * weight / whole if 0 < weight and index < last else 0.0 for index, weight in enumerate(weights)]
    shares[last] = max(0.0, cost - sum(shares))
    return shares


def claude_code_rows(run_usage, model_usage, marks, *, main_model: str, resumed: bool) -> tuple[list[tuple[str, Usage]], dict]:
    entries = model_usage if isinstance(model_usage, dict) else {}
    marks = marks if isinstance(marks, dict) else {}
    run = anthropic(run_usage) if isinstance(run_usage, dict) else Usage()
    totals = {model: claude_code_model(entry) for model, entry in entries.items() if isinstance(entry, dict)}
    kept = {model: usage.as_dict() for model, usage in totals.items()}
    if resumed and not marks:
        return ([(main_model, run)] if run else []), kept
    rows = []
    for model, total in totals.items():
        row = delta(total, Usage.from_dict(marks.get(model)))
        if model == main_model and run.cache_write_long:
            long = min(row.cache_write, run.cache_write_long)
            row = replace(row, cache_write=row.cache_write - long, cache_write_long=long)
        if row:
            rows.append((model, row))
    if not totals and run:
        rows.append((main_model, run))
    return rows, kept


def billing_of(model: str | None) -> str | None:
    if not model:
        return None
    return "subscription" if model.startswith(("cli:", "@chatgpt:", "@codex:")) else "api"


def context_size(usage) -> int | None:
    iterations = usage.get("iterations") if isinstance(usage, dict) else None
    if not isinstance(iterations, list) or not iterations or not isinstance(iterations[-1], dict):
        return None
    return anthropic(iterations[-1]).prompt + _count(iterations[-1], "output_tokens")
