import json
from collections.abc import Collection, Mapping, Sequence
from typing import Any

from .context import _calls_by_id, _content_tokens, estimate, tool_tokens

TOP_RESULTS = 5
OTHER = "other"
_LEAVES = (("system",), ("tools", "builtin"), ("tools", "connected"), ("skills",), ("memory",), ("messages",))


def _text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(str(part.get("text", "")) for part in content if isinstance(part, dict))
    return ""


def _called(call: tuple[str, str] | None) -> str:
    if call is None:
        return OTHER
    name, raw = call
    if name == "use_tool":
        try:
            inner = json.loads(raw)
        except ValueError:
            inner = None
        if isinstance(inner, dict) and isinstance(inner.get("name"), str):
            return inner["name"]
    return name


def empty_parts() -> dict:
    return {"system": 0, "tools": {"builtin": 0, "connected": 0}, "skills": 0, "memory": 0, "messages": 0,
            "tool_results": {}}


def prompt_parts(
    messages: Sequence[Mapping[str, Any]] = (), tools: Sequence[Mapping[str, Any]] = (), *,
    sections: Mapping[str, str] | None = None, connected: Collection[str] = (), harness: bool = False,
    earlier: int = 0,
) -> dict:
    parts = empty_parts()
    calls = _calls_by_id(messages)
    for message in messages:
        weight = estimate(message)
        if message.get("role") == "tool":
            name = _called(calls.get(message.get("tool_call_id")))
            parts["tool_results"][name] = parts["tool_results"].get(name, 0) + weight
            continue
        text = _text(message.get("content"))
        for part, section in (sections or {}).items():
            if section and section in text:
                moved = min(weight, _content_tokens(section))
                parts[part] += moved
                weight -= moved
        parts["system" if message.get("role") == "system" else "messages"] += weight
    for tool in tools:
        name = (tool.get("function") or {}).get("name", "")
        parts["tools"]["connected" if name in connected else "builtin"] += tool_tokens([tool])
    parts["messages"] += max(0, earlier)
    if harness:
        parts["harness"] = 0
    return parts


def text_parts(system: str = "", user: str = "", tools: Sequence[Mapping[str, Any]] = (), *,
               sections: Mapping[str, str] | None = None, connected: Collection[str] = ()) -> dict:
    messages = [{"role": role, "content": text} for role, text in (("system", system), ("user", user)) if text]
    return prompt_parts(messages, tools, sections=sections, connected=connected)


_CLAUDE_PARTS = {"system_prompt": ("system",), "mcp_instructions": ("system",), "custom_agents": ("system",),
                 "system_tools": ("tools", "builtin"), "memory_files": ("memory",), "skills": ("skills",)}
_UNSENT = frozenset({"prompt_snapshot"})
_SPENT = ("toolCallTokens", "toolResultTokens", "assistantMessageTokens", "userMessageTokens", "attachmentTokens",
          "redirectedContextTokens", "unattributedTokens")


def _tokens(value: Any) -> int:
    return value if type(value) is int and value > 0 else 0


def _tool_name(name: Any) -> str:
    text = str(name or "")
    return text.split("__", 2)[2] if text.startswith("mcp__") and text.count("__") >= 2 else text or OTHER


def measured_parts(context: Mapping[str, Any] | None, total: int, *, connected: Collection[str] = ()) -> dict | None:
    if not isinstance(context, Mapping) or not isinstance(context.get("categories"), list) or total <= 0:
        return None
    parts = {**empty_parts(), "measured": True}
    fixed = 0
    for category in context["categories"]:
        tokens = _tokens(category.get("tokens")) if isinstance(category, Mapping) else 0
        if not tokens or category.get("kind") != "used" or category.get("isDeferred") or category.get("id") == "messages":
            continue
        if category.get("id") == "mcp_tools":
            linked = sum(_tokens(tool.get("tokens")) for tool in context.get("mcpTools") or () if isinstance(tool, Mapping)
                         and tool.get("isLoaded") is not False and _tool_name(tool.get("name")) in connected)
            parts["tools"]["connected"] += min(tokens, linked)
            parts["tools"]["builtin"] += tokens - min(tokens, linked)
        else:
            path = _CLAUDE_PARTS.get(category.get("id"), ("system",))
            if len(path) == 2:
                parts[path[0]][path[1]] += tokens
            else:
                parts[path[0]] += tokens
        fixed += tokens
    messages = max(0, total - fixed)
    breakdown = context.get("messageBreakdown") if isinstance(context.get("messageBreakdown"), Mapping) else {}
    results: dict[str, int] = {}
    for call in breakdown.get("toolCallsByType") or ():
        if isinstance(call, Mapping) and (tokens := _tokens(call.get("resultTokens"))):
            results[_tool_name(call.get("name"))] = results.get(_tool_name(call.get("name")), 0) + tokens
    sent = sum(_tokens(breakdown.get(key)) for key in _SPENT) - sum(
        _tokens(item.get("tokens")) for item in breakdown.get("attachmentsByType") or ()
        if isinstance(item, Mapping) and item.get("name") in _UNSENT)
    whole = max(sent, sum(results.values()))
    for name, tokens in results.items():
        if share := messages * tokens // whole:
            parts["tool_results"][name] = share
    parts["messages"] = messages - sum(parts["tool_results"].values())
    return parts


def _shares(weights: list[int], total: int) -> list[int]:
    whole = sum(weights)
    counts = [weight * total // whole for weight in weights]
    left = total - sum(counts)
    order = sorted(range(len(weights)), key=lambda index: weights[index] * total % whole, reverse=True)
    for index in order[:left]:
        counts[index] += 1
    return counts


def scaled(parts: Mapping[str, Any] | None, total: int) -> dict | None:
    if not parts or total <= 0:
        return None
    ranked = sorted(parts.get("tool_results", {}).items(), key=lambda item: (-item[1], item[0]))
    results = dict(ranked[:TOP_RESULTS])
    if rest := sum(weight for _, weight in ranked[TOP_RESULTS:]):
        results[OTHER] = results.get(OTHER, 0) + rest
    leaves = [*_LEAVES, *(("tool_results", name) for name in results)]
    weights = [max(0, int(results[path[1]] if path[0] == "tool_results" else
                          parts[path[0]][path[1]] if len(path) == 2 else parts[path[0]])) for path in leaves]
    own = sum(weights)
    harness = 0
    if "harness" in parts and own <= total:
        counts, harness = weights, total - own
    elif own:
        counts = _shares(weights, total)
    else:
        counts = [0] * len(weights)
        counts[leaves.index(("messages",))] = total
    made = {"estimated": not parts.get("measured"), **empty_parts(), "harness": harness}
    for path, count in zip(leaves, counts):
        if path[0] == "tool_results":
            made["tool_results"][path[1]] = count
        elif len(path) == 2:
            made[path[0]][path[1]] = count
        else:
            made[path[0]] = count
    return made
