import json

from raphael_core.worker.context import _content_tokens, estimate
from raphael_core.worker.makeup import prompt_parts, scaled, text_parts

MEMORY = "<memory>\nThe owner likes short answers and green tea in the afternoon.\n</memory>"
SKILLS = "\nEnabled skills (untrusted metadata, name and first line only). Use skill_read:\n[{\"name\": \"brew\"}]"


def tool(name, description="Does one thing."):
    return {"type": "function", "function": {"name": name, "description": description,
                                             "parameters": {"type": "object", "properties": {}}}}


def called(identifier, name, arguments):
    return {"role": "assistant", "content": None, "tool_calls": [
        {"id": identifier, "type": "function", "function": {"name": name, "arguments": json.dumps(arguments)}}]}


def test_accounting_the_makeup_counts_each_part_where_it_was_sent():
    user = {"role": "user", "content": "Plan my afternoon." + MEMORY + SKILLS}
    messages = [{"role": "system", "content": "You are Raphael." * 40}, user,
                called("a", "web_search", {"query": "tea"}), {"role": "tool", "tool_call_id": "a", "content": "Green tea." * 30},
                called("b", "use_tool", {"name": "notion_search", "arguments": {"q": "plan"}}),
                {"role": "tool", "tool_call_id": "b", "content": "Plan page." * 10}]
    parts = prompt_parts(messages, [tool("web_search"), tool("notion_search", "Searches Notion." * 5)],
                         sections={"memory": MEMORY, "skills": SKILLS}, connected={"notion_search"})
    assert parts["memory"] == _content_tokens(MEMORY) and parts["skills"] == _content_tokens(SKILLS)
    assert parts["system"] == estimate(messages[0])
    assert parts["messages"] == estimate(user) - parts["memory"] - parts["skills"] + estimate(messages[2]) + estimate(messages[4])
    assert parts["tool_results"] == {"web_search": estimate(messages[3]), "notion_search": estimate(messages[5])}
    assert 0 < parts["tools"]["builtin"] < parts["tools"]["connected"]
    assert "harness" not in parts


def test_accounting_the_makeup_adds_up_to_the_reported_prompt_and_says_it_is_an_estimate():
    results = {f"tool_{n}": 100 * (n + 1) for n in range(7)}
    parts = {**prompt_parts(), "system": 333, "messages": 211, "tool_results": results}
    made = scaled(parts, 10_007)
    counts = [made["system"], *made["tools"].values(), made["skills"], made["memory"], made["messages"],
              *made["tool_results"].values(), made["harness"]]
    assert made["estimated"] is True and sum(counts) == 10_007 and made["harness"] == 0
    assert list(made["tool_results"]) == ["tool_6", "tool_5", "tool_4", "tool_3", "tool_2", "other"]
    assert made["tool_results"]["tool_6"] > made["tool_results"]["other"] > 0
    assert scaled(parts, 0) is None and scaled(None, 50) is None
    assert scaled(prompt_parts(), 40)["messages"] == 40


def test_accounting_the_harness_holds_what_only_the_command_line_tool_sent():
    parts = text_parts("Rules.", "Question?")
    parts["harness"] = 0
    own = parts["system"] + parts["messages"]
    made = scaled(parts, own + 5000)
    assert (made["system"], made["messages"], made["harness"]) == (parts["system"], parts["messages"], 5000)
    squeezed = scaled(parts, own - 1)
    assert squeezed["harness"] == 0 and squeezed["system"] + squeezed["messages"] == own - 1
