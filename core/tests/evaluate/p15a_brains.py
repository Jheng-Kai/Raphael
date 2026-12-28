from pathlib import Path

import httpx

from raphael_core.agent.cli.drivers import Event
from raphael_core.evaluate.guardian import Budget
from raphael_core.evaluate.guardian_driver import RpcDriver

from card_brains import API, CLI, Brain, FakeBrains
from harness_kit import cli_send


class Stage:
    def __init__(self, tmp_path, monkeypatch, brain, act):
        self.brain, self.act = brain, act
        self.offered, self.prompts = [], []
        self.hook = None
        stage = self

        class Api(Brain):
            async def chat_tools(self, **kwargs):
                messages = kwargs["messages"]
                stage.offered.append([tool["function"]["name"] for tool in kwargs["tools"]])
                stage.prompts.append("\n".join(str(message.get("content")) for message in messages))
                if stage.hook is not None and not any(message.get("role") == "tool" for message in messages):
                    work, stage.hook = stage.hook, None
                    await work()
                return await super().chat_tools(**kwargs)

        if brain == "C":
            self._cli(monkeypatch)
        self.client = Api(act)
        self.driver = RpcDriver(tmp_path, CLI if brain == "C" else API, self.client, Budget(80), brains=FakeBrains(tmp_path))
        self.app = self.driver.app

    def _cli(self, monkeypatch):
        stage = self

        class Driver:
            def __init__(self, name, command, *, model, **kwargs):
                self.model = model

            async def run(self, *, system, user, endpoint, token, session=None, **kwargs):
                yield Event("model", self.model)
                yield Event("session", session or f"thread-{id(self)}")
                async with httpx.AsyncClient(headers={"Authorization": "Bearer " + token}, trust_env=False, timeout=30) as http:
                    listed = (await http.post(endpoint, json={"jsonrpc": "2.0", "id": 0, "method": "tools/list", "params": {}})).json()
                    tools = [tool["name"] for tool in listed["result"]["tools"]]
                    routes = {name: endpoint for name in tools}
                    if computer_endpoint := kwargs.get("computer_endpoint"):
                        computers = (await http.post(computer_endpoint, json={"jsonrpc":"2.0","id":0,"method":"tools/list","params":{}})).json()
                        for tool in computers["result"]["tools"]:
                            tools.append(tool["name"])
                            routes[tool["name"]] = computer_endpoint
                    stage.offered.append(tools)
                    listed_skills = "".join("\n" + Path(skill["path"]).read_text(encoding="utf-8")
                                            for skill in kwargs.get("skills") or () if "path" in skill)
                    stage.prompts.append(system + "\n" + user + listed_skills)
                    if stage.hook is not None:
                        work, stage.hook = stage.hook, None
                        await work()
                    results, text = [], "我沒有完成這項工作。"
                    for step in range(12):
                        text, calls = stage.act(user, tools, results)
                        if not calls:
                            break
                        for index, (name, arguments) in enumerate(calls):
                            body = (await http.post(routes.get(name, endpoint), json={"jsonrpc": "2.0", "id": f"{step}-{index}", "method": "tools/call",
                                                                    "params": {"name": name, "arguments": arguments}})).json()
                            results.append(body["result"]["content"][0]["text"] if "result" in body else "error: " + body["error"]["message"])
                if "send_message" in tools and text:
                    await cli_send({"endpoint": endpoint, "token": token}, text)
                yield Event("final", text)

            async def interrupt(self):
                pass
        monkeypatch.setattr("raphael_core.agent.cli.loop.Driver", Driver)

    def after_listing(self, work):
        self.hook = work

    async def aclose(self):
        await self.driver.aclose()
