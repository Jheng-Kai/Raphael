import re

from .config import ToolRecord

_READ_WORDS = frozenset(
    {
        "get", "list", "search", "find", "read", "fetch", "query", "lookup", "describe", "show",
        "view", "check", "count", "retrieve", "browse", "inspect", "export", "download", "preview",
        "summarize", "who", "whoami", "status", "info", "history", "resolve", "explain", "analyze",
    }
)
_WORD = re.compile(r"[A-Z]?[a-z0-9]+|[A-Z]+(?![a-z])")


def tool_kind(tool: ToolRecord) -> str:
    if tool.destructive_hint is True or tool.read_only_hint is False:
        return "write"
    if tool.read_only_hint is True:
        return "read"
    words = [word.lower() for word in _WORD.findall(tool.name)]
    return "read" if words and words[0] in _READ_WORDS else "write"
