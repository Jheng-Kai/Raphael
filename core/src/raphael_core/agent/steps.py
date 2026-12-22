from collections.abc import Callable, Sequence
from dataclasses import dataclass
from ..failures import KINDS, missing_for
from ..worker.tool_guardrails import COMMANDS

SERVICE_REASONS = frozenset(("provider_missing", "provider_broken", "provider_off", "chatgpt_scope", "chatgpt_plan_unavailable", "disabled", "unavailable", "not_configured", "vision_unsupported", "encrypted", "bad_pdf", "no_text", "bad_url", "blocked_address", "redirects", "unsupported_type", "too_large"))

REASONS = KINDS | SERVICE_REASONS | frozenset(
    {
        "bad_arguments",
        "auth",
        "missing_secret",
        "denied",
        "declined",
        "timeout",
        "network",
        "not_found",
        "unreadable",
        "blocked",
        "approval_required",
        "memory_refused",
        "secret_store",
        "url_not_seen",
        "gone",
        "tool_error",
        "protocol",
        "cancelled",
        "not_made",
        "credits",
        "budget",
        "no_key",
        "password",
        "handoff",
        "refused_app",
        "interrupted",
        "forbidden",
        "error",
    }
)

_ALIASES = {
    "offline": "network",
    "http_error": "network",
    "bad_response": "protocol",
    "changed": "blocked",
    "stale": "not_found",
    "elevated": "handoff",
    "own_window": "blocked",
    "keys_not_allowed": "blocked",
    "shows_on_screen": "blocked",
    "failed": "error",
}

_BY_OUTCOME = {"timeout": "timeout", "blocked": "blocked", "cancelled": "cancelled"}


def reason_of(outcome: str, kind: str | None) -> str | None:
    if outcome == "ok":
        return None
    if kind in KINDS or kind in SERVICE_REASONS:
        return kind
    if kind:
        kind = _ALIASES.get(kind, kind)
        if kind in REASONS:
            return kind
    return _BY_OUTCOME.get(outcome, "error")


EXTERNAL_CONTENT = "external_content"


@dataclass(frozen=True)
class Step:
    kind: str
    tool: str
    server: str | None
    outcome: str
    ms: int
    reason: str | None = None
    at_ms: int = 0
    detail: str | None = None


def step_view(step: Step) -> dict:
    return {
        "kind": step.kind,
        "tool": step.tool,
        "server": step.server,
        "outcome": step.outcome,
        "ms": step.ms,
        "reason": step.reason,
        "at_ms": step.at_ms,
        "detail": None if step.detail == EXTERNAL_CONTENT else step.detail,
        **({"missing": missing.wire()} if (missing := missing_for(step.reason, "computer" if step.server == "computer" else step.tool, step.detail)) else {}),
    }


REFUSED_REASONS = frozenset(
    {"tool_error", "auth", "bad_arguments", "blocked", "missing_secret", "not_found", "unreadable", "denied",
     "not_configured", "disabled", "unavailable", "vision_unsupported", "auth_expired", "permission_denied",
     "provider_missing", "provider_broken", "provider_off", "chatgpt_scope", "chatgpt_plan_unavailable"}
)
WORK_NAMED = 6
WORK_NAME_CHARS = 32
WORK_SERVER_CHARS = 16
WORK_CHARS = 560


def _plain(value: str, limit: int) -> str:
    return " ".join(value.split())[:limit]


def work_summary(steps: Sequence[Step], changes: Callable[[Step], bool]) -> str:
    steps = [step for step in steps if step.kind != "model"]
    if not steps:
        return "No tool calls were recorded."
    done: dict[tuple[str, str | None], int] = {}
    unsure = reads = ran = 0
    for step in steps:
        if not changes(step):
            reads += step.outcome == "ok"
        elif step.outcome == "ok" and step.tool in COMMANDS:
            ran += 1
        elif step.outcome == "ok":
            key = (step.tool, step.server)
            done[key] = done.get(key, 0) + 1
        elif step.outcome != "blocked" and step.reason not in REFUSED_REASONS:
            unsure += 1
    named = sorted(done.items(), key=lambda item: -item[1])
    shown = [
        _plain(tool, WORK_NAME_CHARS)
        + (f" ({_plain(server, WORK_SERVER_CHARS)})" if server else "")
        + (f" x{count}" if count > 1 else "")
        for (tool, server), count in named[:WORK_NAMED]
    ]
    if len(named) > WORK_NAMED:
        shown.append(f"and {len(named) - WORK_NAMED} more")
    parts = ["It had changed: " + ", ".join(shown)] if done else [] if ran else [
        "It changed nothing for certain" if unsure else "It changed nothing"
    ]
    if ran:
        parts.append(f"{ran} {'command' if ran == 1 else 'commands'} ended and may have failed or changed things")
    if unsure:
        parts.append(
            f"{unsure}{' more' if done or ran else ''} {'call that changes' if unsure == 1 else 'calls that change'} "
            "things did not end cleanly and may have taken effect"
        )
    if reads:
        parts.append(f"{reads} {'call' if reads == 1 else 'calls'} only read")
    text = "; ".join(parts) + "."
    if done or unsure or ran:
        text += " Changes already made should not be made twice."
    return text if len(text) <= WORK_CHARS else text[: WORK_CHARS - 1].rstrip() + "…"
