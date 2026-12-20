# Adapted from NousResearch/hermes-agent (MIT).

import json
import re
from collections.abc import Mapping
from typing import Any

from .fit import fit

MAX_RESULT_CHARS = 50_000
RESULT_WINDOW_SHARE = 0.15
CHARS_PER_TOKEN = 3
MIN_RESULT_CHARS = 8_000
MAX_SKILL_RESULT_CHARS = 2 * 128 * 1024 + 1000
HEAD_SHARE = 0.65
CUT_MARK = (
    "\n[... {skipped} characters left out of the middle. To read them, call the tool again for that part: an "
    "offset or a page if it takes one, or a line range or a search in a shell ...]\n"
)
MAX_ARGUMENT_CHARS = 16000
FILE_ARGUMENT_CHARS = 200_000
FILE_ARGUMENT_TOOLS = frozenset({"computer__write_file", "computer__edit_file"})


def declared_chars(schema: object) -> int:
    if not isinstance(schema, Mapping):
        return 0

    def count(key):
        value = schema.get(key)
        return value if type(value) is int and value > 0 else 0

    kind = schema.get("type")
    kinds = kind if isinstance(kind, list) else [kind]
    if "string" in kinds:
        return count("maxLength")
    if "array" in kinds:
        return count("maxItems") * declared_chars(schema.get("items"))
    if "object" in kinds:
        properties = schema.get("properties")
        named = sum(declared_chars(value) for value in properties.values()) if isinstance(properties, Mapping) else 0
        return named + count("maxProperties") * declared_chars(schema.get("additionalProperties"))
    return 0


def argument_limit(name: object, schema: object = None) -> int:
    return max(FILE_ARGUMENT_CHARS if name in FILE_ARGUMENT_TOOLS else MAX_ARGUMENT_CHARS,
               MAX_ARGUMENT_CHARS + declared_chars(schema))


def schema_of(definitions: Any, name: object) -> object:
    for item in definitions or ():
        function = item.get("function") if isinstance(item, Mapping) else None
        if isinstance(function, Mapping) and function.get("name") == name:
            return function.get("parameters")
    return None


def argument_refusal(name: object, arguments: Mapping[str, Any], schema: object = None) -> str | None:
    size, limit = len(canonical(arguments)), argument_limit(name, schema)
    if size <= limit:
        return None
    return (f"The arguments of {name} are {size:,} characters (limit: {limit:,}). Call it again with less: "
            "write a large file in several parts, one call for each.")

_TAGS = re.compile(r"<(/?)\s*(tool_result|task|question|conversation|previous_attempt|background_tasks|context_summary|checkpoint_so_far|rounds|progress_reminder|owner_message|app_note|project_rules)\b", re.IGNORECASE)


def neutralize(text: str) -> str:
    return _TAGS.sub(lambda found: f"＜{found.group(1)}{found.group(2)}", text)


def head_tail_split(text: str, limit: int = MAX_RESULT_CHARS) -> tuple[str, bool]:
    if len(text) <= limit:
        return text, False
    room = max(limit - len(CUT_MARK.format(skipped=len(text))), 0)
    head = int(room * HEAD_SHARE)
    tail = room - head
    mark = CUT_MARK.format(skipped=len(text) - room)
    return text[:head] + mark + (text[len(text) - tail :] if tail else ""), True


def result_limit(tool: str, window: int | None = None) -> int:
    if tool == "skill_read":
        return MAX_SKILL_RESULT_CHARS
    if window is None:
        return MAX_RESULT_CHARS
    return max(MIN_RESULT_CHARS, min(int(window * RESULT_WINDOW_SHARE * CHARS_PER_TOKEN), MAX_RESULT_CHARS))


def result_file_id(content: str) -> str | None:
    footer = content.partition("\n</tool_result>\n")[2]
    match = re.match(r"Full result in attachment ([a-f0-9]{32}\.txt)\.", footer)
    return match[1] if match else None


def wrap_untrusted(tool: str, text: str, *, ok: bool, limit: int | None = None, structured: bool = False,
                   cut_short: bool = False) -> str:
    if limit is None:
        limit = result_limit(tool)
    if structured:
        shown, cut = fit(text, limit, cut=lambda rest, most: head_tail_split(rest, most)[0])
        shown = neutralize(shown)
    else:
        shown, cut = head_tail_split(neutralize(text), limit)
    status = "ok" if ok else "error"
    note = " cut_short=true" if cut or cut_short else ""
    return (
        f'<tool_result untrusted="true" tool="{_attribute(tool)}" status="{status}"{note}>\n'
        f"{shown}\n</tool_result>"
    )


def _attribute(value: str) -> str:
    return re.sub(r'[^A-Za-z0-9_.:-]', "_", value)[:80]


def canonical(arguments: Mapping[str, Any]) -> str:
    return json.dumps(arguments, sort_keys=True, ensure_ascii=False, default=str)
