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

_PINNED_DESCRIPTIONS = {
    "COMPOSIO_SEARCH_TOOLS": "Find the tools of the connected apps that fit a task. Call this first: it returns tool slugs and what each takes.",
    "COMPOSIO_GET_TOOL_SCHEMAS": "Get the full inputs of tools a search found, by their slugs.",
    META_EXECUTE: "Run tools a search found, each with its slug and its arguments, in one call.",
}

SHIPPED: dict[str, tuple[str, dict[str, Any]]] = {
    "COMPOSIO_SEARCH_TOOLS": (
        "Discover enabled connected-app tools first: searching alone does not read mail or perform an action. "
        "Use the returned slug and input schema with COMPOSIO_MULTI_EXECUTE_TOOL even if the slug is not listed "
        "separately. Report a discovery or execution failure as such.",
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
        "Get the full input schema by tool slug when COMPOSIO_SEARCH_TOOLS omits details. "
        "Pass matching arguments to COMPOSIO_MULTI_EXECUTE_TOOL.",
        {"$schema": _DRAFT, "type": "object", "additionalProperties": False, "required": ["tool_slugs"], "properties": {
            "tool_slugs": {"type": "array", "items": _TEXT},
            "include": {"type": "array", "items": {"type": "string", "enum": ["input_schema", "output_schema"]},
                        "default": ["input_schema"]},
            "session_id": _TEXT}},
    ),
    META_EXECUTE: (
        "Run enabled slugs from COMPOSIO_SEARCH_TOOLS in tools, each with tool_slug and an arguments object matching "
        "its input schema. When a toolkit has multiple active accounts, put account beside tool_slug on each item: match display names "
        "to IDs or aliases from connections_list or this tool. Ask which if unclear. For both mailboxes send one item "
        'per account; keep Gmail user_id as "me" and name the affected account on failure. Use current_step or session_id '
        "only if discovery supplied it and it is needed. Omit sync_response_to_workbench (false; workbench disabled). "
        "Read-only slugs need no extra permission card; writes retain owner approval and disabled slugs cannot run.",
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
    return {"name": name, "description": _PINNED_DESCRIPTIONS[name], "inputSchema": plain, "annotations": hints}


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
