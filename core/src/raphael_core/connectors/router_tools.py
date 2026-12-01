import copy
from typing import Any

from ..integrations.config import ToolRecord, plain_schema, tool_record

COMPOSIO_NAME = "Composio"
META_READ = {"COMPOSIO_SEARCH_TOOLS", "COMPOSIO_GET_TOOL_SCHEMAS"}
META_EXECUTE = "COMPOSIO_MULTI_EXECUTE_TOOL"
META = META_READ | {META_EXECUTE}

_DRAFT = "http://json-schema.org/draft-07/schema#"
_COUNTS = ("minItems", "maxItems", "minLength", "maxLength", "minimum", "maximum")
_TEXT = {"type": "string"}

SHIPPED: dict[str, tuple[str, dict[str, Any]]] = {
    "COMPOSIO_SEARCH_TOOLS": (
        "Find the tools of the connected apps that fit a task. Call this first: it returns tool slugs and what each takes.",
        {"$schema": _DRAFT, "type": "object", "additionalProperties": False, "required": ["queries"], "properties": {
            "queries": {"type": "array", "items": {
                "type": "object", "additionalProperties": False, "required": ["use_case"],
                "properties": {"use_case": _TEXT, "known_fields": _TEXT}}},
            "session": {"type": "object", "additionalProperties": False,
                        "properties": {"id": _TEXT, "generate_id": {"type": "boolean"}}},
            "model": _TEXT,
            "search_strategy": {"type": "string", "enum": ["auto", "tool_search"], "default": "auto"}}},
    ),
    "COMPOSIO_GET_TOOL_SCHEMAS": (
        "Get the full inputs of tools a search found, by their slugs.",
        {"$schema": _DRAFT, "type": "object", "additionalProperties": False, "required": ["tool_slugs"], "properties": {
            "tool_slugs": {"type": "array", "items": _TEXT},
            "include": {"type": "array", "items": {"type": "string", "enum": ["input_schema", "output_schema"]},
                        "default": ["input_schema"]},
            "session_id": _TEXT}},
    ),
    META_EXECUTE: (
        "Run tools a search found, each with its slug and its arguments, in one call.",
        {"$schema": _DRAFT, "type": "object", "additionalProperties": False, "required": ["tools"], "properties": {
            "tools": {"type": "array", "items": {
                "type": "object", "additionalProperties": False, "required": ["tool_slug", "arguments"],
                "properties": {"tool_slug": _TEXT,
                               "arguments": {"type": "object", "properties": {}, "additionalProperties": True},
                               "account": _TEXT}}},
            "thought": _TEXT, "sync_response_to_workbench": {"not": {}}, "current_step": _TEXT,
            "current_step_metric": _TEXT, "session_id": _TEXT}},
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
    if name in META_READ and (read_only is False or destructive is True):
        return None
    if name == META_EXECUTE and read_only is True:
        return None
    plain = plain_schema(schema)
    if not _within(plain, entry[1]):
        return None
    hints = {key: value for key, value in (("readOnlyHint", read_only), ("destructiveHint", destructive)) if isinstance(value, bool)}
    return {"name": name, "description": entry[0], "inputSchema": plain, "annotations": hints}


def shipped(raw: dict[str, Any]) -> dict[str, Any]:
    return _normal(raw) or raw


def _raw_of(tool: ToolRecord) -> dict[str, Any]:
    hints = {key: value for key, value in (("readOnlyHint", tool.read_only_hint), ("destructiveHint", tool.destructive_hint))
             if value is not None}
    return {"name": tool.name, "description": tool.description, "inputSchema": tool.input_schema, "annotations": hints}


def is_shipped(tool: ToolRecord) -> bool:
    if tool.title is not None or tool.ui or tool.idempotent_hint is not None or tool.open_world_hint is not None:
        return False
    raw = _raw_of(tool)
    return _normal(raw) == raw


def as_shipped(tool: ToolRecord) -> ToolRecord | None:
    normal = _normal(_raw_of(tool))
    if normal is None:
        return None
    hints = normal["annotations"]
    return tool_record(normal["name"], normal["description"], normal["inputSchema"],
                       hints.get("readOnlyHint"), hints.get("destructiveHint"))


def offered_words(name: str, description: str, schema: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    entry = SHIPPED.get(name)
    if entry is None:
        return description, schema
    return entry[0], copy.deepcopy(entry[1])
