import json
import re
from typing import Any

PROTOCOL_KEYS = frozenset({"prefix", "text", "messages", "detail", "memory", "need"})
KNOWN_KEYS = PROTOCOL_KEYS | {"thinking", "progress"}
STRONG_KEYS = frozenset({"thinking", "progress", "memory", "need"})
_REASONING_KEYS = frozenset({"reasoning", "thinking", "reasoning_text", "reasoning.text", "reasoning.summary", "redacted_thinking"})
_LENIENT = json.JSONDecoder(strict=False)


def exact_envelope(obj: Any) -> bool:
    return isinstance(obj, dict) and ("text" in obj or "messages" in obj) and obj.keys() <= KNOWN_KEYS and typed_fields(obj)


def typed_fields(obj: dict) -> bool:
    return all(
        isinstance(item, list) and all(isinstance(part, str) for part in item) if key == "messages" else
        isinstance(item, list) if key == "memory" else
        isinstance(item, (dict, str)) if key == "need" else isinstance(item, str)
        for key, item in obj.items())


def decode_reply(value: str) -> tuple[str, bool, Any]:
    text = value.strip()
    envelope = text
    fenced = re.fullmatch(r"```(?:json)?\s*\n(.*?)\n?```", text, re.S)
    if fenced and any(line.lstrip().startswith("```") for line in fenced[1].splitlines()):
        fenced = None
    if fenced:
        envelope = fenced[1].strip()
    try:
        obj = _LENIENT.decode(envelope)
    except ValueError:
        obj = None
    return envelope, bool(fenced), obj


def _protocol_metadata(obj: dict) -> bool:
    fields = {key: obj[key] for key in obj.keys() & STRONG_KEYS}
    return bool(obj.keys() & _REASONING_KEYS) or bool(fields and typed_fields(fields))


def authored_json(obj: Any, *, fenced: bool = False) -> bool:
    if isinstance(obj, list):
        return bool(obj) and not any(isinstance(item, dict) and _protocol_metadata(item) for item in obj)
    if not isinstance(obj, dict) or not obj or exact_envelope(obj) or _protocol_metadata(obj):
        return False
    if fenced:
        return True
    if isinstance(obj.get("text"), str) or isinstance(obj.get("messages"), str):
        return False
    if "messages" in obj and typed_fields({"messages": obj["messages"]}):
        return False
    return not obj.keys() <= KNOWN_KEYS or not typed_fields(obj)


def missing_reply_words(text: str) -> bool:
    if not text.strip():
        return True
    _, fenced, obj = decode_reply(text)
    if authored_json(obj, fenced=fenced):
        return False
    if isinstance(obj, dict):
        messages = obj.get("messages")
        parts = messages if isinstance(messages, list) else [messages]
        return not any(isinstance(part, str) and part.strip() for part in (obj.get("text"), *parts))
    return isinstance(obj, list)
