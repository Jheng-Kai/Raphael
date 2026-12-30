import json
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Protocol

from .policy import PLUGIN_PREFIX, Tier

if TYPE_CHECKING:
    from ..integrations.pool import McpPool


DESCRIPTION_CHARS = 400
PREVIEW_CHARS = 60
PREVIEW_PART_CHARS = 12

_ALIAS_UNSAFE = re.compile(r"[^A-Za-z0-9_-]+")


def tool_key(server_id: str, tool: str) -> str:
    return f"{PLUGIN_PREFIX}{server_id}/{tool}"


@dataclass(frozen=True)
class PluginTool:
    key: str
    server: str
    name: str
    description: str
    schema: dict[str, Any]
    tier: Tier
    pinned: bool = False
    deferred: bool = False
    whole: bool = False
    alias_group: str | None = None


@dataclass
class PluginResult:
    ok: bool
    kind: str | None = None
    text: str = ""
    truncated: bool = False
    blocks: list[dict] = field(default_factory=list)
    page: dict | None = None
    mcp_result: dict | None = None
    billing: dict | None = None
    result_class: str | None = None
    context_limit: int | None = None
    file_preview: tuple[str, str] | None = None


SAID_WHOLE = frozenset({"bad_arguments", "plan_excluded", "allowance_spent", "descriptor_changed", "shows_on_screen"})


class PluginHub(Protocol):
    def offered(self) -> list[PluginTool]:
        ...

    def tier_of(self, key: str) -> Tier | None:
        ...

    async def call(
        self,
        key: str,
        arguments: Mapping[str, Any],
        *,
        approver: str,
        task_id: int | None = None,
        pool: "McpPool | None" = None,
    ) -> PluginResult:
        ...

    def record_unrun(self, key: str, *, outcome: str, task_id: int | None = None) -> None:
        ...


@dataclass(frozen=True)
class PlannedCall:
    tool: PluginTool
    arguments: dict[str, Any]
    call_id: str = ""
    reason: str = ""


@dataclass
class Offer:
    tools: list[PluginTool] = field(default_factory=list)
    by_alias: dict[str, PluginTool] = field(default_factory=dict)

    def definition(self, alias: str) -> dict[str, Any]:
        tool = self.by_alias[alias]
        return {
            "type": "function",
            "function": {
                "name": alias,
                "description": f"[{tool.server}] {tool.description if tool.whole else tool.description[:DESCRIPTION_CHARS]}".strip(),
                "parameters": tool.schema if tool.schema.get("type") == "object" else _EMPTY,
            },
        }


_EMPTY: dict[str, Any] = {"type": "object", "properties": {}}


def make_offer(tools: list[PluginTool]) -> Offer:
    ordered = sorted(tools, key=lambda t: (t.tier, t.server.casefold(), t.name))
    offer = Offer(tools=ordered)
    for tool in ordered:
        base = _ALIAS_UNSAFE.sub("_", f"{tool.alias_group or tool.server}__{tool.name}").strip("_") or "tool"
        if not base[0].isalpha():
            base = f"t_{base}"
        base = base[:60]
        alias, n = base, 1
        while alias in offer.by_alias:
            n += 1
            alias = f"{base[:56]}_{n}"
        offer.by_alias[alias] = tool
    return offer


def preview(arguments: Mapping[str, Any], limit: int = PREVIEW_CHARS) -> str:
    parts = []
    for name, value in arguments.items():
        shown = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
        parts.append("".join(char for char in " ".join(f"{name}: {shown}".split()) if char.isprintable()))
    left, fitted = limit - max(len(parts) - 1, 0), {}
    for place, index in enumerate(sorted(range(len(parts)), key=lambda index: len(parts[index]))):
        later = len(parts) - place - 1
        room = max(left - later * PREVIEW_PART_CHARS, left // (later + 1))
        fitted[index] = parts[index] if len(parts[index]) <= room else parts[index][: max(room - 1, 0)] + "…"
        left -= len(fitted[index])
    line = " ".join(fitted[index] for index in range(len(parts)))
    return line if len(line) <= limit else line[: limit - 1] + "…"
