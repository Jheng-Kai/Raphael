from raphael_core.agent.plugins import (
    PluginResult,
    PluginTool,
    make_offer,
)
from raphael_core.agent.policy import Tier
from raphael_core.worker.argument_shapes import clean_arguments


def notion_tools(count=65, late="notion-search"):
    tools = [
        PluginTool(
            f"mcp:n/notion-a{n:03d}-list",
            "Notion",
            f"notion-a{n:03d}-list",
            "List some pages. Takes a cursor.",
            {"type": "object", "properties": {"cursor": {"type": "string"}}},
            Tier.T0,
        )
        for n in range(count - 1)
    ]
    tools.append(
        PluginTool(
            f"mcp:n/{late}",
            "Notion",
            late,
            "Search the workspace for pages by words. Returns the best matches.",
            {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]},
            Tier.T0,
        )
    )
    return tools


class Hub:
    def __init__(self, tools):
        self.tools = tools
        self.made = []

    def offered(self):
        return list(self.tools)

    def tier_of(self, key):
        return Tier.T0 if any(t.key == key for t in self.tools) else None

    async def call(self, key, arguments, *, approver, task_id=None, pool=None):
        self.made.append((key, dict(arguments)))
        return PluginResult(True, None, "found")

    def record_unrun(self, key, *, outcome, task_id=None):
        pass


def test_the_offer_keeps_every_tool_so_that_nothing_is_lost_to_the_alphabet():
    offer = make_offer(notion_tools())
    assert len(offer.by_alias) == 65
    assert "Notion__notion-search" in offer.by_alias


SCHEMA = {
    "type": "object",
    "properties": {
        "query": {"type": "string"},
        "cursor": {"type": "string"},
        "n": {"type": "integer"},
    },
    "required": ["query"],
}


def test_an_empty_or_null_optional_argument_is_dropped_and_a_required_one_is_kept():
    assert clean_arguments(SCHEMA, {"query": "", "cursor": "", "n": None}) == {"query": ""}


def test_a_value_that_means_something_is_kept():
    args = {"query": "tea", "n": 0, "cursor": "abc"}
    assert clean_arguments(SCHEMA, args) == args


def test_an_unknown_key_is_dropped_only_when_the_schema_forbids_extras():
    args = {"query": "tea", "extra": 1}
    assert clean_arguments({**SCHEMA, "additionalProperties": False}, args) == {"query": "tea"}
    assert clean_arguments(SCHEMA, args) == args
    assert clean_arguments({**SCHEMA, "additionalProperties": True}, args) == args
    assert clean_arguments({"type": "object", "additionalProperties": False}, args) == args
