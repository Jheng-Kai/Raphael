import asyncio
import json
import os
import sys
import threading
from types import SimpleNamespace

import pytest

from raphael_core.app import App, EchoClient
from raphael_core.brain.openrouter import ChatToolCall, ChatTurn
from raphael_core.stdio_server import _serve_stdio

from test_app import APP_MODELS, make_kit, make_models

ASK = {"session_id": "a1", "text": "Send the offer to the customer", "ui_language": "en", "source": "app"}
PATIENCE_S = 10
DESK = '''
import sys
from mcp.server.mcpserver import MCPServer

server = MCPServer("desk")


@server.tool()
def send_offer(customer: str) -> str:
    """Send the offer to a customer."""
    with open(sys.argv[1], "a", encoding="utf-8") as sent:
        sent.write(customer + "\\n")
    return "sent"


server.run()
'''


def calling(name, arguments):
    return ChatTurn("", [ChatToolCall(id=f"call_{name}", name=name, arguments=arguments, raw_arguments=json.dumps(arguments))],
                    "fake/echo", 0.0, 0, 0, 0)


class HeldModel(EchoClient):
    def __init__(self):
        super().__init__()
        self.asked, self.answer = asyncio.Event(), asyncio.Event()
        self.answer.set()
        self.steps = [calling("find_tools", {"query": "send offer"}),
                      calling("use_tool", {"name": "Desk__send_offer", "arguments": {"customer": "Lin"}}),
                      ChatTurn(json.dumps({"text": "The offer is sent."}), [], "fake/echo", 0.0, 0, 0, 0)]

    async def chat_tools(self, *, messages, tools, **kwargs):
        self.asked.set()
        await self.answer.wait()
        return self.steps.pop(0)


class Shell:
    def __init__(self, app, monkeypatch):
        read_end, write_end = os.pipe()
        self.pipe = os.fdopen(write_end, "wb", buffering=0)
        self.files = os.fdopen(read_end, "rb", buffering=0), open(os.devnull, "wb")
        monkeypatch.setattr(sys, "stdin", SimpleNamespace(buffer=self.files[0]))
        self.core = asyncio.create_task(_serve_stdio(app, app.aclose, output=self.files[1], stop=app.wait_for_shutdown))

    def send(self, number, method, params):
        self.pipe.write((json.dumps({"jsonrpc": "2.0", "id": number, "method": method, "params": params}) + "\n").encode())

    def gone(self):
        self.pipe.close()

    def asks_to_shut_down(self):
        self.send(99, "core.shutdown", {})

    async def core_ended(self):
        await asyncio.wait({self.core}, timeout=PATIENCE_S)
        return self.core.done()

    def close(self):
        self.pipe.close()
        for reader in [thread for thread in threading.enumerate() if thread.name == "stdin-reader"]:
            reader.join(PATIENCE_S)
        for file in self.files:
            file.close()


@pytest.fixture
def shell_of(monkeypatch):
    shells = []

    def make(app):
        shells.append(Shell(app, monkeypatch))
        return shells[-1]

    yield make
    for shell in shells:
        shell.close()


@pytest.fixture
async def start(tmp_path):
    opened = []

    async def make():
        data = tmp_path / "data"
        make_models(data / "models", APP_MODELS)
        model = HeldModel()
        app = App(data_dir=data, fake_llm=True, load_kit=make_kit, model_client=model)
        for key in ("agent_model", "quick_model", "cleanup_model"):
            app.brain._settings.set(key, "fake/echo")
        app.brain._settings.set("action_mode", "bypass")
        app.start()
        opened.append((app, model))
        if len(opened) == 1:
            program = tmp_path / "desk.py"
            program.write_text(DESK, encoding="utf-8")
            desk = (await app.call("integrations.add", {"name": "Desk", "transport": "stdio", "command": sys.executable,
                                                        "args": [str(program), str(tmp_path / "sent.txt")]}))["server"]
            await app.call("integrations.set_enabled", {"id": desk["id"], "enabled": True})
            assert (await app.call("integrations.refresh", {"id": desk["id"]}))["server"]["status"] == "ready"
            await app.call("integrations.set_tool_enabled", {"id": desk["id"], "tool": "send_offer", "enabled": True})
        return app, model

    yield make
    for app, model in opened:
        model.answer.set()
        await app.aclose()


async def answering(app, model, shell_of):
    model.answer.clear()
    shell = shell_of(app)
    shell.send(1, "core.hello", {})
    shell.send(2, "agent.ask", ASK)
    await asyncio.wait_for(model.asked.wait(), 20)
    return shell


async def test_the_core_ends_with_its_app_when_nothing_is_answered(start, shell_of):
    app, _ = await start()
    shell = shell_of(app)
    shell.send(1, "core.hello", {})
    shell.gone()
    assert await shell.core_ended() and app._closed


async def test_the_core_ends_with_its_app_while_a_message_is_answered(start, shell_of):
    app, model = await start()
    shell = await answering(app, model, shell_of)
    shell.gone()
    assert await shell.core_ended() and app._closed, f"the core still runs {PATIENCE_S} s after its app is gone"


@pytest.mark.parametrize("end", ["asks_to_shut_down", "gone"])
async def test_a_request_cut_off_by_a_quit_is_carried_out_once_after_try_again(start, shell_of, tmp_path, end):
    app, model = await start()
    shell = await answering(app, model, shell_of)
    getattr(shell, end)()
    await shell.core_ended()

    again, _ = await start()
    await again.call("core.hello", {})
    [turn] = (await again.call("agent.history.list", {"conversation_id": again.agent.conversations.main(0)}))["turns"]
    assert turn["status"] == "expired"
    reply = await again.call("agent.ask", {"session_id": "a2", "text": "", "ui_language": "en", "source": "app",
                                           "resume_turn_id": turn["id"]})
    assert reply["text"] == "The offer is sent."
    model.answer.set()
    assert await shell.core_ended()

    assert (tmp_path / "sent.txt").read_text().splitlines() == ["Lin"]
