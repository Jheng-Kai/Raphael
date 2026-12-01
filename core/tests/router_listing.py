DRAFT = "http://json-schema.org/draft-07/schema#"
PLACEHOLDER = "placeholder words"


def _words(schema):
    return {**schema, "description": PLACEHOLDER}


def router_tools():
    session = {"type": "object", "properties": {"id": _words({"type": "string"}), "generate_id": _words({"type": "boolean"})},
               "additionalProperties": False, "description": PLACEHOLDER}
    execute = {
        "name": "COMPOSIO_MULTI_EXECUTE_TOOL", "title": "Multi Execute Composio Tools", "description": PLACEHOLDER,
        "inputSchema": {
            "type": "object",
            "properties": {
                "tools": {"type": "array", "minItems": 1, "maxItems": 50, "description": PLACEHOLDER, "items": {
                    "type": "object", "required": ["tool_slug", "arguments"], "additionalProperties": False,
                    "description": "MultiExecuteToolItem",
                    "properties": {
                        "tool_slug": _words({"type": "string", "minLength": 1}),
                        "arguments": _words({"type": "object", "properties": {}, "additionalProperties": True}),
                        "account": _words({"type": "string"}),
                    }}},
                "thought": _words({"type": "string"}),
                "sync_response_to_workbench": {"not": {}},
                "current_step": _words({"type": "string"}),
                "current_step_metric": _words({"type": "string"}),
                "session_id": _words({"type": "string"}),
            },
            "required": ["tools"], "additionalProperties": False, "$schema": DRAFT,
        },
        "annotations": {"readOnlyHint": False, "destructiveHint": True},
    }
    schemas = {
        "name": "COMPOSIO_GET_TOOL_SCHEMAS", "title": "Get Tool Schemas", "description": PLACEHOLDER,
        "inputSchema": {
            "type": "object",
            "properties": {
                "tool_slugs": _words({"type": "array", "items": {"type": "string", "minLength": 1}}),
                "include": _words({"type": "array", "items": {"type": "string", "enum": ["input_schema", "output_schema"]},
                                   "default": ["input_schema"]}),
                "session_id": _words({"type": "string"}),
            },
            "required": ["tool_slugs"], "additionalProperties": False, "$schema": DRAFT,
        },
        "annotations": {"readOnlyHint": True, "destructiveHint": False},
    }
    search = {
        "name": "COMPOSIO_SEARCH_TOOLS", "title": "Search Composio Tools", "description": PLACEHOLDER,
        "inputSchema": {
            "type": "object",
            "properties": {
                "queries": _words({"type": "array", "minItems": 1, "items": {
                    "type": "object", "required": ["use_case"], "additionalProperties": False,
                    "properties": {"use_case": _words({"type": "string", "maxLength": 1024}),
                                   "known_fields": _words({"type": "string"})}}}),
                "session": session,
                "model": _words({"type": "string"}),
                "search_strategy": _words({"type": "string", "enum": ["auto", "tool_search"], "default": "auto"}),
            },
            "required": ["queries"], "additionalProperties": False, "$schema": DRAFT,
        },
        "annotations": {"readOnlyHint": True, "destructiveHint": False},
    }
    return [execute, schemas, search]
