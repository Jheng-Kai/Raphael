MAX_MARKERS = 4
ONE_HOUR = "1h"


def cache_options(session: str | None, ttl: str | None) -> dict:
    """The `chat_tools` arguments that keep a conversation's prefix cached: only those set, so a client that
    knows nothing of caching is called as before."""
    return {**({"session": session} if session else {}), **({"cache_ttl": ttl} if ttl else {})}


def marker(ttl: str | None) -> dict:
    return {"type": "ephemeral", "ttl": ONE_HOUR} if ttl == ONE_HOUR else {"type": "ephemeral"}


def one_shot(messages, tools) -> bool:
    """A request no later call reads back: no tools, no earlier answer, at most one user turn."""
    if tools:
        return False
    roles = [message.get("role") for message in messages if isinstance(message, dict)]
    return roles.count("user") <= 1 and not any(role in ("assistant", "tool") for role in roles)


def _carries(message: dict) -> bool:
    """Whether a marker on `message` is honored: only inside a content part, so empty content cannot carry one."""
    content = message.get("content")
    if isinstance(content, str):
        return bool(content)
    return isinstance(content, list) and bool(content) and isinstance(content[-1], dict)


def _marked(message: dict, mark: dict, index: int = -1) -> dict:
    content = message["content"]
    parts = [{"type": "text", "text": content}] if isinstance(content, str) else list(content)
    parts[index] = {**parts[index], "cache_control": mark}
    return {**message, "content": parts}


def _marker_count(message: dict) -> int:
    content = message.get("content")
    if not isinstance(content, list):
        return 0
    return sum(isinstance(part, dict) and "cache_control" in part for part in content)


def mark(messages, tools, ttl: str | None) -> list[dict]:
    messages = list(messages)
    owner = next((i for i, message in enumerate(messages) if "_history_blocks" in message), None)
    history = 0
    if owner is not None:
        messages[owner] = dict(messages[owner])
        history = messages[owner].pop("_history_blocks")
    if one_shot(messages, tools):
        return messages
    existing = [_marker_count(message) for message in messages]
    left = MAX_MARKERS - sum("cache_control" in tool for tool in tools) - sum(existing)
    system = next((index for index, message in enumerate(messages) if message.get("role") == "system"), None)
    if left > 0 and system is not None and _carries(messages[system]) and not existing[system]:
        messages[system] = _marked(messages[system], marker(ttl))
        left -= 1
    if left > 0 and owner is not None and history and not existing[owner]:
        messages[owner] = _marked(messages[owner], marker(None), history - 1)
        left -= 1
    for index in range(len(messages) - 1, -1, -1):
        if left <= 0:
            break
        if owner is not None and (index < owner or owner == len(messages) - 1):
            break
        if messages[index].get("role") != "system" and _carries(messages[index]) and not existing[index]:
            messages[index] = _marked(messages[index], marker(None))
            left -= 1
    return messages
