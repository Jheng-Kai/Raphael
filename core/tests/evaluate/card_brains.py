import json

import httpx

from raphael_core.agent.cli.drivers import Event
from raphael_core.brain.openrouter import ChatToolCall, ChatTurn

from harness_kit import cli_send, message_args
from test_guardian import FakeBrains  # noqa: F401
from test_guardian_scenarios import FakeClient

API, CLI = "fake/model", "cli:codex:owner-model?effort=high"


def question_of(user):
    return user.split("<question>", 1)[1].split("</question>", 1)[0] if "<question>" in user else user


def searched(results):
    return any('tool="find_tools"' in result for result in results)


def worked(results):
    return [result for result in results if 'tool="find_tools"' not in result]


def found(tools, results, suffix):
    for name in tools:
        if name.endswith(suffix):
            return name
    for result in results:
        for line in result.splitlines():
            if line.startswith("{"):
                try:
                    name = json.loads(line)["name"]
                except (ValueError, KeyError, TypeError):
                    continue
                if name.endswith(suffix):
                    return name
    return None


def call(tools, name, arguments):
    return (name, arguments) if name in tools else ("use_tool", {"name": name, "arguments": arguments})


class Brain(FakeClient):
    def __init__(self, act, **behaviour):
        super().__init__([])
        self.act, self.behaviour = act, behaviour

    async def chat_tools(self, **kwargs):
        self.requests.append(kwargs)
        messages = kwargs["messages"]
        tools = [tool["function"]["name"] for tool in kwargs["tools"]]
        user = str(messages[1]["content"])
        sends = {call["id"] for row in messages for call in row.get("tool_calls", []) if call["function"]["name"] == "send_message"}
        replies = [m for m in messages if m.get("role") == "tool"]
        results = [str(m.get("content")) for m in replies if m.get("tool_call_id") not in sends]
        if any(m.get("tool_call_id") in sends and m["content"] == "Sent." for m in replies):
            text, calls = "", []
        else:
            text, calls = member_call(self.act, messages[0]["content"], user, tools, results, self.behaviour)
            if text and not calls and "send_message" in tools:
                text, calls = "", [("send_message", message_args(text))]
        return ChatTurn(text, [ChatToolCall(f"{len(self.requests)}-{n}", name, arguments, json.dumps(arguments, ensure_ascii=False))
                               for n, (name, arguments) in enumerate(calls)], kwargs["model"], .001, 10, 10, 1)


def member_call(act, system, user, tools, results, behaviour):
    text, calls = act(user, tools, results, **behaviour)
    if "Ask first: Send the synthetic test mail" in system:
        for name, arguments in calls:
            if (arguments.get("name") if name == "use_tool" else name).endswith("__write"):
                arguments["ask_first"] = "This sends mail."
    return text, calls


def cli_brain(monkeypatch, seen, act, **behaviour):
    class Driver:
        def __init__(self, name, command, *, model, **kwargs):
            self.model = model

        async def run(self, *, system, user, endpoint, token, session=None, **kwargs):
            seen.append(system + user)
            yield Event("model", self.model)
            yield Event("session", session or f"thread-{id(self)}")
            async with httpx.AsyncClient(headers={"Authorization": "Bearer " + token}, trust_env=False, timeout=30) as http:
                listed = (await http.post(endpoint, json={"jsonrpc": "2.0", "id": 0, "method": "tools/list", "params": {}})).json()
                tools = [tool["name"] for tool in listed["result"]["tools"]]
                results, text = [], "我沒有完成這項工作。"
                for step in range(12):
                    text, calls = member_call(act, system, user, tools, results, behaviour)
                    if not calls:
                        break
                    for index, (name, arguments) in enumerate(calls):
                        response = await http.post(endpoint, json={"jsonrpc": "2.0", "id": f"{step}-{index}", "method": "tools/call",
                                                                   "params": {"name": name, "arguments": arguments}})
                        result = response.json()["result"]["content"][0]["text"]
                        seen.append(result)
                        results.append(result)
            if "send_message" in tools and text:
                await cli_send({"endpoint": endpoint, "token": token}, text)
            yield Event("final", text)

        async def interrupt(self):
            pass
    monkeypatch.setattr("raphael_core.agent.cli.loop.Driver", Driver)
