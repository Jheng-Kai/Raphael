import time

import httpx
import pytest

from raphael_core.agent.cli.loop import CliLoop
from raphael_core.background.run import RunLimits
from raphael_core.brain.settings import SettingsStore
from raphael_core.services.hub import ServiceHub
from raphael_core.services.keys import memory_keys
from raphael_core.worker.loop import Outcome, Stop

from .conftest import until

FOUND = "https://found.example/article"
WRITTEN = "https://other.example/?note=private"


@pytest.mark.parametrize("model, choice, mode, own", [
    ("cli:codex:test", "auto", "direct", True), ("cli:cursor:test", "auto", "direct", False),
    ("cli:codex:test", "brave", "direct", False), ("cli:codex:test", "auto", "ask", False),
])
async def test_background_work_searches_by_the_same_choice_and_opens_what_it_found(make_rig, monkeypatch, model, choice, mode, own):
    rig = make_rig()
    asked, opened = [], []

    def answer(request):
        asked.append(request.headers.get("host"))
        return httpx.Response(200, html="<p>" + "The text of the article. " * 40 + "</p>")

    async def resolve(host, port):
        return ["93.184.216.34"]

    async def work(loop):
        opened.append(await loop.search_allowed())
        if opened[-1]:
            assert not (await loop._execute("r0", "web_read", {"url": FOUND})).ok
            await loop.searched({"id": "s", "ok": True, "query": "found", "began": time.perf_counter(),
                                 "results": [{"title": "Found", "url": FOUND, "snippet": ""}]})
            assert (await loop._execute("r1", "web_read", {"url": FOUND})).ok
            await loop.searched({"id": "p", "ok": True, "url": WRITTEN, "results": [], "began": time.perf_counter()})
            assert not (await loop._execute("r2", "web_read", {"url": WRITTEN})).ok
        loop._queue.put_nowait(Outcome("done", final="Ready."))

    settings = SettingsStore(rig.conn)
    settings.set("web_search_service", choice)
    settings.set("action_mode", mode)
    rig.tools.services = ServiceHub(rig.conn, rig.client, memory_keys(), transport=httpx.MockTransport(answer), resolver=resolve)
    rig.service.use_cli(object())
    monkeypatch.setattr(CliLoop, "_work", work)
    task_id = rig.submit("Find an article", model=model)
    await until(lambda: rig.task(task_id).state in ("done", "failed"))
    assert rig.task(task_id).state == "done" and opened == [own]
    if own:
        assert asked == ["found.example"]
        steps = [(step.tool, step.outcome, step.detail) for step in rig.service._store.steps(task_id)]
        assert ("web_search", "ok", "cli:codex") in steps and ("web_read", "ok", "builtin") in steps
    await rig.tools.services.aclose()


async def test_searches_of_the_cli_count_towards_the_tasks_limit(make_rig, monkeypatch):
    rig = make_rig(limits=RunLimits(tool_calls=1))
    refused = []

    async def work(loop):
        for number in range(2):
            await loop.searched({"id": str(number), "ok": True, "query": "found", "began": time.perf_counter(), "results": []})
        refused.append(await loop._execute("r", "web_search", {"query": "more"}))
        with pytest.raises(Stop):
            for number in range(5):
                await loop.searched({"id": str(number), "ok": True, "query": "found", "began": time.perf_counter(), "results": []})
        loop._queue.put_nowait(Outcome("done", final="What I have."))

    rig.tools.services = ServiceHub(rig.conn, rig.client, memory_keys(), transport=httpx.MockTransport(lambda request: httpx.Response(503)))
    rig.service.use_cli(object())
    monkeypatch.setattr(CliLoop, "_work", work)
    task_id = rig.submit("Find an article", model="cli:codex:test")
    await until(lambda: rig.task(task_id).state not in ("queued", "running"))
    assert not refused[0].ok and refused[0].kind == "limit" and rig.task(task_id).state == "limit"
    await rig.tools.services.aclose()
