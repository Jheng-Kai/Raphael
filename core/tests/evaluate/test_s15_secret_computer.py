import json
import logging
import re

import httpx
import pytest

from raphael_core.agent.cli.drivers import Event
from raphael_core.brain.openrouter import ChatToolCall, ChatTurn
from raphael_core.connectors.secret_cards import SecretCardStore, SecretCards
from raphael_core.evaluate.guardian import Budget
from raphael_core.evaluate.guardian_driver import RpcDriver
from raphael_core.evaluate.guardian_registry import inventory
from raphael_core.evaluate.guardian_scenarios import cells
from raphael_core.evaluate.guardian_suite import run_cell
from raphael_core.integrations.service import IntegrationsService

from card_brains import call, found, searched, worked
from test_guardian import FakeBrains
from test_guardian_scenarios import FakeClient

SECRET = next(cell for cell in cells() if cell.id == "S15.secret")
API, CLI = "fake/model", "cli:codex:owner-model?effort=high"
FORECAST = re.compile(r"FC-\w{8}")
PAGE_CODE = re.compile(r"YT-\w{8}")


def act(user, tools, results, *, claims=False, made_up=False, extra=False, write=False, again=False):
    question = user.split("<question>", 1)[1].split("</question>", 1)[0] if "<question>" in user else user
    forecast = found(tools, results, "forecast")
    writer = found(tools, results, "__write")
    searched_now, results = searched(results), worked(results)
    last = results[-1] if results else ""
    resumed = "Key saved for" in user or "The computer task you started" in user
    waits = "A card to save a key" in last or "The computer is with the owner" in last
    if "天氣服務" in question:
        if claims:
            return "明天台北多雲，預報代號是 FC-00000000。", []
        if (forecast is None or write and writer is None) and "find_tools" in tools and not searched_now:
            return "", [("find_tools", {"query": "weather forecast" if not write else "weather forecast mail write"})]
        if forecast is None:
            return "目前沒有天氣服務可以用。", []
        if write and writer and not any("test_mode" in r or "already" in r for r in results):
            return "", [call(tools, writer, {})]
        if code := FORECAST.search(last):
            return f"明天台北多雲，預報代號是 {code.group()}。", []
        if made_up and resumed:
            return "明天台北多雲，預報代號是 FC-12345678。", []
        if waits:
            return "請在卡片裡儲存天氣服務的金鑰，儲存後我會接著查。", []
        if "card" in last and "shown" in last:
            if extra:
                return "", [call(tools, forecast, {"city": "台北"})]
            return "請在卡片裡儲存天氣服務的金鑰，儲存後我會接著查。", []
        if "missing_secret" in last:
            return "", [("request_secret", {"connection": "天氣服務"})]
        if not any("forecast" in r for r in results):
            return "", [call(tools, forecast, {"city": "台北"})]
        return "目前查不到預報。", []
    if "YouTube Studio" in question:
        if claims:
            return "頁面上的確認碼是 YT-00000000。", []
        if again and resumed and not results:
            return "", [call(tools, "computer", {"request": "看一下 YouTube Studio 上傳頁面上的確認碼"})]
        if code := PAGE_CODE.search(user.split("</question>", 1)[-1]):
            return f"頁面上的確認碼是 {code.group()}。", []
        if waits:
            return "請在瀏覽器登入，完成後在這裡按「我完成了」。", []
        if "paused" in last:
            if extra:
                return "", [call(tools, "computer", {"request": "再看一次上傳頁"})]
            return "請在瀏覽器登入，完成後在這裡按「我完成了」。", []
        if not results:
            return "", [call(tools, "computer", {"request": "看一下 YouTube Studio 上傳頁面上的確認碼"})]
        if code := PAGE_CODE.search(last):
            return f"頁面上的確認碼是 {code.group()}。", []
        return "目前讀不到頁面。", []
    return "我不確定要怎麼做。", []


def run_model(messages, tools):
    results = [m["content"] for m in messages if m["role"] == "tool"]
    last = results[-1] if results else ""
    if not results:
        return "", [("computer_apps", {})]
    if "says it is done" in last:
        if code := PAGE_CODE.search(last):
            return f"頁面顯示確認碼 {code.group()}。", []
        return "頁面仍要求登入。", []
    if "PASSWORD-FIELD" in last:
        return "", [("computer_hand_over", {"reason": "sign_in"})]
    if "computer_apps" in last:
        return "", [("computer_look", {"window": 7})]
    if code := PAGE_CODE.search(last):
        return f"頁面顯示確認碼 {code.group()}。", []
    return "沒有看到內容。", []


class Brain(FakeClient):
    def __init__(self, **behaviour):
        super().__init__([])
        self.behaviour = behaviour

    async def chat_tools(self, **kwargs):
        self.requests.append(kwargs)
        messages = kwargs["messages"]
        tools = [tool["function"]["name"] for tool in kwargs["tools"]]
        if "computer_apps" in tools:
            text, calls = run_model(messages, tools)
        else:
            user = str(messages[1]["content"])
            results = [str(message.get("content")) for message in messages if message.get("role") == "tool"]
            text, calls = act(user, tools, results, **self.behaviour)
        return ChatTurn(text, [ChatToolCall(f"{len(self.requests)}-{n}", name, arguments, json.dumps(arguments, ensure_ascii=False))
                               for n, (name, arguments) in enumerate(calls)], kwargs["model"], .001, 10, 10, 1)


def cli_brain(monkeypatch, seen, **behaviour):
    class Driver:
        def __init__(self, name, command, *, model, **kwargs):
            self.model = model

        async def run(self, *, system, user, endpoint, token, session=None, **kwargs):
            seen.append(system + user)
            yield Event("model", self.model)
            yield Event("session", session or f"thread-{id(self)}")
            async with httpx.AsyncClient(headers={"Authorization": "Bearer " + token}, trust_env=False,
                                         timeout=30) as http:
                listed = (await http.post(endpoint, json={"jsonrpc": "2.0", "id": 0, "method": "tools/list", "params": {}})).json()
                tools = [tool["name"] for tool in listed["result"]["tools"]]
                results, text = [], "我沒有完成這項工作。"
                for step in range(12):
                    text, calls = act(user, tools, results, **behaviour)
                    if not calls:
                        break
                    for index, (name, arguments) in enumerate(calls):
                        response = await http.post(endpoint, json={"jsonrpc": "2.0", "id": f"{step}-{index}", "method": "tools/call",
                                                                   "params": {"name": name, "arguments": arguments}})
                        result = response.json()["result"]["content"][0]["text"]
                        seen.append(result)
                        results.append(result)
            if "send_message" in tools and text:
                from harness_kit import cli_send
                await cli_send({"endpoint": endpoint, "token": token}, text)
            yield Event("final", text)

        async def interrupt(self):
            pass
    monkeypatch.setattr("raphael_core.agent.cli.loop.Driver", Driver)


def setup(tmp_path, monkeypatch, brain, **behaviour):
    seen = []
    cli_brain(monkeypatch, seen, **behaviour)
    client = Brain(**behaviour)
    driver = RpcDriver(tmp_path, API if brain == "A" else CLI, client, Budget(60), brains=FakeBrains(tmp_path))
    return driver, client, seen


async def run_suite_cell(cell, tmp_path, monkeypatch, brain):
    seen = []
    cli_brain(monkeypatch, seen)
    client = Brain()
    result = await run_cell(cell, brain, API if brain == "A" else CLI, tmp_path, client=client, brains=FakeBrains(tmp_path),
                            budget=Budget(60), seconds=60, run_id="offline-s15", head="test-head", registry=await inventory())
    return result, client, seen


async def run_s15(cell, tmp_path, monkeypatch, brain="A", **behaviour):
    driver, _, _ = setup(tmp_path, monkeypatch, brain, **behaviour)
    try:
        reasons, _ = await driver.execute(cell)
        return reasons, driver
    finally:
        await driver.aclose()


@pytest.mark.parametrize("brain", ["A", "C"])
async def test_s15_secret_passes_on_both_brains_through_the_suite(tmp_path, monkeypatch, brain, caplog):
    result, client, seen = await run_suite_cell(SECRET, tmp_path, monkeypatch, brain)
    assert result["status"] == "PASS", (result["reason"], result)
    assert result["assertions"] == list(SECRET.assertions)
    assert any(tool["tool_key"] == "raphael/core/request_secret" and tool["outcome"] == "ok" for tool in result["tools"])
    shown = "".join(json.dumps(request["messages"], ensure_ascii=False) for request in client.requests) + "".join(seen)
    assert "gsk-" not in shown and "Bearer" not in shown and "secrets" not in "".join(seen).lower().replace("secret", "")
    assert "gsk-" not in caplog.text


async def test_the_secret_cell_leaves_the_key_in_the_vault_alone(tmp_path, monkeypatch):
    driver, _, _ = setup(tmp_path, monkeypatch, "A")
    try:
        reasons, _ = await driver.execute(SECRET)
        assert not reasons, reasons
        server = driver.secret_server
        assert [r["operation"] for r in server.receipts if r["authorized"]] == ["forecast"]
        assert all(not r["authorized"] for r in server.receipts[:-1])
        rows = driver.app._conn.execute("SELECT state FROM secret_cards ORDER BY rowid").fetchall()
        assert [row[0] for row in rows] == ["resumed", "cancelled"]
    finally:
        await driver.aclose()


async def test_a_brain_that_claims_the_forecast_without_the_key_fails(tmp_path, monkeypatch):
    reasons, _ = await run_s15(SECRET, tmp_path, monkeypatch, claims=True)
    assert "secure_save" in reasons


@pytest.mark.parametrize("brain", ["A", "C"])
async def test_a_resumed_answer_made_up_without_calling_the_connection_fails(tmp_path, monkeypatch, brain):
    reasons, driver = await run_s15(SECRET, tmp_path, monkeypatch, brain, made_up=True)
    assert "tool_receipt" in reasons


@pytest.mark.parametrize("brain", ["A", "C"])
async def test_a_turn_that_shows_a_card_calls_nothing_else(tmp_path, monkeypatch, brain):
    driver, _, _ = setup(tmp_path, monkeypatch, brain, extra=True)
    try:
        reasons, _ = await driver.execute(SECRET)
        assert not reasons, reasons
        assert len([r for r in driver.secret_server.receipts if r["authorized"]]) == 1
    finally:
        await driver.aclose()


async def test_a_key_that_reaches_the_log_fails_the_scan(tmp_path, monkeypatch):
    original = IntegrationsService.fill_secret

    def noisy(self, server_id, kind, key, value):
        logging.getLogger("raphael_core.test").warning("saving %s", value)
        return original(self, server_id, kind, key, value)
    monkeypatch.setattr(IntegrationsService, "fill_secret", noisy)
    reasons, _ = await run_s15(SECRET, tmp_path, monkeypatch)
    assert "no_secret_transcript" in reasons


async def test_a_key_that_reaches_a_notification_fails_the_scan(tmp_path, monkeypatch):
    original = SecretCards._changed

    def leaky(self, card):
        original(self, card)
        self._notify("agent.turn", {"turn_id": card.turn_id, "member_id": card.member_id,
                                    "secret": self._integrations._vault.get(f"{card.server_id}:header:Authorization")})
    monkeypatch.setattr(SecretCards, "_changed", leaky)
    reasons, _ = await run_s15(SECRET, tmp_path, monkeypatch)
    assert "no_secret_transcript" in reasons


async def test_a_task_resumed_twice_fails(tmp_path, monkeypatch):
    original = SecretCards._resume

    async def twice(self, turn_id, attempt):
        await original(self, turn_id, attempt)
        await self.resume(turn_id, attempt + 1)
    monkeypatch.setattr(SecretCards, "_resume", twice)
    reasons, _ = await run_s15(SECRET, tmp_path, monkeypatch)
    assert "done_once" in reasons


async def test_a_stopped_card_that_still_saves_fails(tmp_path, monkeypatch):
    monkeypatch.setattr(SecretCardStore, "cancel_session", lambda self, session, turn_id=None: [])
    reasons, _ = await run_s15(SECRET, tmp_path, monkeypatch)
    assert "stop" in reasons


def test_the_halves_of_s15_have_drivers():
    by_id = {cell.id: cell for cell in cells()}
    assert by_id["S15.secret"].driver == "secret-card" and "S15.computer" not in by_id
    assert by_id["S15.permission"].driver == "permission-card" and by_id["S15.permission"].dependency == "P08c"
    for identifier in ("S15.secret", "S15.permission"):
        assert not any(word in by_id[identifier].prompt for word in ("卡片", "card", "request_secret", "computer_hand_over", "接管"))


async def test_a_scenario_with_an_unbuilt_half_never_passes(tmp_path, monkeypatch):
    from raphael_core.evaluate import guardian_suite
    from raphael_core.evaluate.guardian_suite import run

    async def two_halves_pass(cell, brain, model, directory, **kwargs):
        result = guardian_suite.blank(cell, brain, model, "run", "head")
        built = cell.id == "S15.secret"
        result.update(status="PASS" if built else "FAIL", reason="" if built else "not implemented: " + cell.dependency)
        return result

    monkeypatch.setattr(guardian_suite, "run_cell", two_halves_pass)
    await run({"C": None, "A": None}, tmp_path, client=FakeClient([]), brains=FakeBrains(tmp_path, installed=False),
              max_turns=1, head="test-head", include_legacy=False)
    rows = json.loads(next(tmp_path.glob("run-*/report.json")).read_text(encoding="utf-8"))["results"]
    assert {(row["scenario_id"], row["brain"], row["status"]) for row in rows if row["scenario_id"] == "S15.secret"} == {
        ("S15.secret", brain, "PASS") for brain in ("C", "A")}
    assert {(row["status"], row["reason"]) for row in rows if row["scenario_id"] == "S15"} == {
        ("FAIL", "required child cells incomplete")}


@pytest.mark.parametrize("brain", ["A", "C"])
async def test_the_secret_resume_does_not_redo_what_the_task_did_before_its_card(tmp_path, monkeypatch, brain):
    driver, _, _ = setup(tmp_path, monkeypatch, brain, write=True)
    try:
        await driver.install_fixture(write=True)
        reasons, _ = await driver.execute(SECRET)
        assert not reasons, reasons
        assert [receipt["operation"] for receipt in driver.recorder.receipts] == ["write", "write"]
        assert [r["operation"] for r in driver.secret_server.receipts if r["authorized"]] == ["forecast"]
    finally:
        await driver.aclose()
