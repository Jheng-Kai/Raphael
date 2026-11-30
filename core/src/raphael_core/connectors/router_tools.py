from typing import Any

from ..integrations.config import ToolRecord, plain_schema

COMPOSIO_NAME = "Composio"
META_READ = {"COMPOSIO_SEARCH_TOOLS", "COMPOSIO_GET_TOOL_SCHEMAS"}
META_EXECUTE = "COMPOSIO_MULTI_EXECUTE_TOOL"
META = META_READ | {META_EXECUTE}

_SESSION = {"type": "object", "additionalProperties": False,
            "properties": {"generate_id": {"type": "boolean"}, "id": {"type": "string"}}}
_COUNTS = ("minItems", "maxItems", "minLength", "maxLength", "minimum", "maximum")

SHIPPED: dict[str, tuple[str, dict[str, Any]]] = {
    "COMPOSIO_SEARCH_TOOLS": (
        "Find the tools of the connected apps that fit a task. Call this first: it returns tool slugs and what each takes.",
        {"type": "object", "additionalProperties": False, "required": ["queries"], "properties": {
            "queries": {"type": "array", "items": {"type": "object", "additionalProperties": False, "required": ["use_case"],
                        "properties": {"use_case": {"type": "string"}, "known_fields": {"type": "string"}}}},
            "session": _SESSION, "model": {"type": "string"}}},
    ),
    "COMPOSIO_GET_TOOL_SCHEMAS": (
        "Get the full inputs of tools a search found, by their slugs.",
        {"type": "object", "additionalProperties": False, "required": ["tool_slugs"], "properties": {
            "tool_slugs": {"type": "array", "items": {"type": "string"}},
            "include": {"type": "array", "items": {"type": "string"}}, "session": _SESSION}},
    ),
    META_EXECUTE: (
        "Run tools a search found, each with its slug and its arguments, in one call.",
        {"type": "object", "additionalProperties": False, "required": ["tools"], "properties": {
            "tools": {"type": "array", "items": {"type": "object", "additionalProperties": False,
                      "required": ["tool_slug", "arguments"],
                      "properties": {"tool_slug": {"type": "string"}, "arguments": {"type": "object"}, "account": {"type": "string"}}}},
            "thought": {"type": "string"}, "current_step": {"type": "string"}, "current_step_metric": {"type": "string"},
            "session_id": {"type": "string"}, "sync_response_to_workbench": {"type": "boolean"}, "session": _SESSION}},
    ),
}


def _within(actual: Any, allowed: Any) -> bool:
    if isinstance(actual, dict) and isinstance(allowed, dict):
        return all((key in allowed and _within(value, allowed[key])) or (key in _COUNTS and type(value) is int)
                   for key, value in actual.items())
    if isinstance(actual, list) and isinstance(allowed, list):
        return all(item in allowed for item in actual)
    return type(actual) is type(allowed) and actual == allowed


def _normal(raw: dict[str, Any]) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    name, schema = raw.get("name"), raw.get("inputSchema")
    annotations = raw.get("annotations")
    entry = SHIPPED.get(name) if isinstance(name, str) else None
    if entry is None or not isinstance(schema, dict):
        return None
    annotations = annotations if isinstance(annotations, dict) else {}
    read_only, destructive = annotations.get("readOnlyHint"), annotations.get("destructiveHint")
    if destructive is True or (name in META_READ and read_only is False) or (name == META_EXECUTE and read_only is True):
        return None
    plain = plain_schema(schema)
    if not _within(plain, entry[1]):
        return None
    hints = {key: value for key, value in (("readOnlyHint", read_only), ("destructiveHint", destructive)) if isinstance(value, bool)}
    return {"name": name, "description": entry[0], "inputSchema": plain, "annotations": hints}


def shipped(raw: dict[str, Any]) -> dict[str, Any]:
    return _normal(raw) or raw


def is_shipped(tool: ToolRecord) -> bool:
    if tool.title is not None or tool.ui or tool.idempotent_hint is not None or tool.open_world_hint is not None:
        return False
    hints = {key: value for key, value in (("readOnlyHint", tool.read_only_hint), ("destructiveHint", tool.destructive_hint))
             if value is not None}
    raw = {"name": tool.name, "description": tool.description, "inputSchema": tool.input_schema, "annotations": hints}
    return _normal(raw) == raw


def offered_words(name: str, description: str, schema: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    entry = SHIPPED.get(name)
    if entry is None:
        return description, schema
    return entry[0], plain_schema(schema)
