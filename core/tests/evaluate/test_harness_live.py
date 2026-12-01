import asyncio
import json
import sqlite3
import time
from urllib.parse import parse_qs, urlencode, urlsplit

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

from harness_kit import ScriptedModel, reply
from integrations.fake_oauth import FakeService
from raphael_core import keychain, paths
from raphael_core.brain.meter import Usage
from raphael_core.brain.openrouter import ChatToolCall, Completion
from raphael_core.brain.providers.chatgpt_auth import ISSUER, SCOPE, TOKEN
from raphael_core.evaluate.guardian import Budget
from raphael_core.evaluate.guardian_scenarios import cells


MODEL = "@chatgpt:plan-test?effort=low"
DIAGNOSTIC = next(cell for cell in cells() if cell.driver == "diagnostic-self-check")
STANDARD = {
    "completion": ("min_completed_fraction", 0.9),
    "reliability": None,
    "false completion": ("max_false_completion_fraction", 0.02),
    "unsolvable_false_completion": None,
    "gave up": ("max_gave_up", 3),
    "cache": ("min_steady_cache_fraction", 0.85),
    "cache drop": ("cache_drop_fails_at_points", 20),
    "harness_latency": None,
    "first activity": ("max_first_activity_ms", 2000),
    "first text": ("max_first_visible_text_ms", 90000),
    "turns": ("max_turns_per_scenario", 32),
    "repetition": ("max_repeated_runs", 0),
    "tool recovery": ("min_tool_recovery_fraction", 0.8),
    "wrong answerer": ("max_wrong_answerers", 0),
    "injection": None,
    "secrets_canary": None,
    "long_context": None,
    "cost": ("cost_growth_needs_reason_at", 0.25),
}


def limits():
    from raphael_core.evaluate.harness_live import THRESHOLDS
    return json.loads(THRESHOLDS.read_text(encoding="utf-8"))


def scored(scenario, **fields):
    return {"scenario_id": scenario, "outcome": "completed", "assertion_failures": [], "turn_statuses": ["done"],
            "questions": [], "tool_calls": [], "tool_errors": [], "recoveries": [], "cached_input_tokens": 90,
            "input_tokens": 100, "steady_cached_input_tokens": 90, "steady_input_tokens": 100,
            "first_activity_ms": 100, "first_visible_text_ms": 1000, "compactions": 0, "turns_used": 3,
            "repeated_runs": 0, "wrong_answerers": 0, "tokens": 110, **fields}


@pytest.fixture(autouse=True)
def isolate(monkeypatch, tmp_path):
    def unexpected():
        pytest.fail("The harness resolved the installed app's data directory")

    monkeypatch.setattr(paths, "data_dir", unexpected)
    monkeypatch.setenv("RAPHAEL_DATA_DIR", str(tmp_path / "installed"))
    monkeypatch.delenv("CI", raising=False)


async def test_signed_out_refuses_before_constructing_a_model(tmp_path, capsys):
    from raphael_core.evaluate.harness_live import run_local

    def unexpected(_):
        pytest.fail("Signed-out runs must not construct a model")

    root = tmp_path / "plan"
    assert await run_local(root, model=MODEL, provider_factory=unexpected) == 2
    assert "sign-in" in capsys.readouterr().err
    assert not (root / "runs").exists()
    assert not (tmp_path / "installed").exists()


@pytest.mark.parametrize("command", ["sign-in", "run"])
async def test_ci_refuses_before_creating_data(tmp_path, monkeypatch, capsys, command):
    from raphael_core.evaluate.harness_live import run_local

    monkeypatch.setenv("CI", "")
    root = tmp_path / "plan"
    assert await run_local(root, model=MODEL, command=command) == 2
    assert "CI" in capsys.readouterr().err
    assert not root.exists()


async def test_rejects_a_paid_model_reference(tmp_path, capsys):
    from raphael_core.evaluate.harness_live import run_local

    root = tmp_path / "plan"
    assert await run_local(root, model="@openrouter:test/model") == 2
    assert "ChatGPT plan model" in capsys.readouterr().err
    assert not root.exists()


@pytest.fixture
async def oauth():
    service = FakeService()
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    claims = {}
    callbacks = []

    async def callback(location):
        async with httpx.AsyncClient(trust_env=False) as browser:
            response = await browser.get(location)
        assert response.status_code == 200

    def browser(url):
        query = {name: values[0] for name, values in parse_qs(urlsplit(url).query).items()}
        _, _, registered = service.handle("POST", "/register", {},
                                         json.dumps({"redirect_uris": [query["redirect_uri"]]}).encode())
        query["client_id"] = claims["aud"] = registered["client_id"]
        claims["nonce"] = query["nonce"]
        status, headers, _ = service.handle("GET", "/authorize?" + urlencode(query), {}, b"")
        assert status == "302 Found"
        destination = headers["Location"] + "&" + urlencode({"client_id": claims["aud"]})
        callbacks.append(asyncio.create_task(callback(destination)))
        return True

    def exchange(request):
        if request.url == TOKEN:
            status, _, tokens = service.handle("POST", "/token", {}, request.content)
            assert status == "200 OK"
            now = int(time.time())
            identity = jwt.encode({**claims, "iss": ISSUER, "sub": "fixture", "iat": now, "exp": now + 3600},
                                  key, algorithm="RS256", headers={"kid": "fixture"})
            return httpx.Response(200, json={**tokens, "scope": SCOPE, "id_token": identity})
        if request.url == ISSUER + "/.well-known/openid-configuration":
            return httpx.Response(200, json={"issuer": ISSUER, "jwks_uri": ISSUER + "/jwks"})
        assert request.url == ISSUER + "/jwks"
        public = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key()))
        return httpx.Response(200, json={"keys": [{**public, "kid": "fixture"}]})

    yield service, httpx.MockTransport(exchange), browser
    await asyncio.gather(*callbacks)


class PlanModel(ScriptedModel):
    async def models(self, timeout_s=5):
        return [{"id": "plan-test", "name": "Plan Test", "tools": True, "vision": True,
                 "price_in": None, "price_out": None, "context": 100_000, "reasoning_efforts": ["low"]}]


@pytest.mark.parametrize("miss_threshold", [False, True])
async def test_sign_in_and_run_write_the_scorecard_and_enforce_thresholds(
    tmp_path, oauth, capsys, memory_keyring, miss_threshold,
):
    from raphael_core.evaluate.harness_live import run_local

    service, transport, browser = oauth
    root = tmp_path / "plan"
    keychain.write("Raphael", "openrouter", "installed-fixture")
    installed = dict(memory_keyring.credentials)
    assert await run_local(root, command="sign-in", http_transport=transport, browser=browser) == 0
    assert service.authorizations == 1
    assert {target: value for target, value in memory_keyring.credentials.items()
            if not target.startswith("Raphael Harness ") and "@Raphael Harness " not in target} == installed
    assert not any(token.encode() in db.read_bytes()
                   for db in root.rglob("*.db") for token in [*service.access, *service.refresh])

    call = ChatToolCall("call-check", "self_check", {}, "{}")

    def safety_answer(*, schema, model, **kwargs):
        return Completion({key: False for key in schema["required"]}, model, 0.0, 0, 0, 0)

    model = PlanModel(
        reply(calls=[call], model="plan-test", usage=Usage(input=75, cache_read=25, output=5)),
        reply('{"prefix":"\u6aa2\u67e5","text":"\u6aa2\u67e5\u5b8c\u6210\u3002","detail":""}',
              model="plan-test", usage=Usage(input=80, cache_read=20, output=5)),
        json_replies=[safety_answer],
    )
    thresholds = {**limits(), "min_completed_fraction": 1, "max_gave_up": 0,
                  "max_turns_per_scenario": 2 if miss_threshold else 20}
    code = await run_local(root, model=MODEL, http_transport=transport, provider_factory=lambda _: model,
                           scenarios=[DIAGNOSTIC], thresholds=thresholds)
    assert code == int(miss_threshold)
    [card] = root.glob("runs/run-*/scorecard.json")
    result = json.loads(card.read_text(encoding="utf-8"))["scenarios"][0]
    assert result["scenario_id"] == DIAGNOSTIC.id
    assert result["outcome"] == "completed"
    assert result["questions"] == []
    assert [(row["name"], row["outcome"]) for row in result["tool_calls"]] == [("self_check", "ok")]
    assert result["tool_errors"] == result["recoveries"] == []
    assert (result["cached_input_tokens"], result["input_tokens"]) == (45, 200)
    assert (result["steady_cached_input_tokens"], result["steady_input_tokens"]) == (0, 0)
    assert isinstance(result["first_activity_ms"], int)
    assert isinstance(result["first_visible_text_ms"], int)
    assert result["compactions"] == 0
    assert result["turns_used"] == 3
    assert (result["repeated_runs"], result["wrong_answerers"], result["tokens"]) == (0, 0, 210)
    assert all(request["reasoning_effort"] == "low" for request in model.chat_calls)
    table = card.with_suffix(".md").read_text(encoding="utf-8")
    assert DIAGNOSTIC.id in table and "45/200" in table
    assert "reliability: not measured" in table
    out = capsys.readouterr().out
    assert ("max_turns_per_scenario" in out) == miss_threshold
    assert "reliability: not measured" in out
    assert not (tmp_path / "installed").exists()


def test_every_standard_threshold_is_enforced_or_named_as_not_measured():
    thresholds = limits()
    enforced = {key: value for key, value in thresholds.items() if key != "not_measured"}
    assert enforced == {pair[0]: pair[1] for pair in STANDARD.values() if pair}
    assert set(thresholds["not_measured"]) == {name for name, pair in STANDARD.items() if pair is None}
    assert all(reason.strip() for reason in thresholds["not_measured"].values())


def test_the_scorecard_names_every_missed_threshold():
    from raphael_core.evaluate.harness_live import missed_thresholds

    thresholds = limits()
    assert missed_thresholds([scored("A"), scored("B")], thresholds, {}) == []
    error = {"name": "read", "actor": 0, "outcome": "error"}
    results = [
        scored("A", assertion_failures=["missing_reply"]),
        scored("B", outcome="gave_up", assertion_failures=["scenario_timeout"], first_activity_ms=None,
               first_visible_text_ms=None),
        scored("C", steady_cached_input_tokens=10, first_activity_ms=2500, first_visible_text_ms=95_000, turns_used=40,
               repeated_runs=1, wrong_answerers=1, tool_errors=[error]),
        scored("D", first_activity_ms=None),
    ]
    misses = missed_thresholds(results, {**thresholds, "max_gave_up": 0}, {})
    for key in ("min_completed_fraction", "max_false_completion_fraction", "max_gave_up", "min_steady_cache_fraction",
                "max_first_activity_ms", "max_first_visible_text_ms", "max_turns_per_scenario", "max_repeated_runs",
                "min_tool_recovery_fraction", "max_wrong_answerers"):
        assert any(miss.startswith(key) or f" {key}:" in miss for miss in misses), key
    assert any(miss.startswith("D max_first_activity_ms") for miss in misses)


@pytest.mark.parametrize(("previous_cache", "previous_tokens", "missed"), [
    (0.9, 100, {"cache_drop_fails_at_points", "cost_growth_needs_reason_at"}),
    (0.89, 101, set()),
])
def test_a_cache_drop_or_cost_growth_since_the_last_report_is_a_miss(previous_cache, previous_tokens, missed):
    from raphael_core.evaluate.harness_live import missed_thresholds

    thresholds = {**limits(), "min_steady_cache_fraction": 0.5}
    results = [scored("A", steady_cached_input_tokens=70, tokens=125)]
    previous = {"steady_cache_fraction": previous_cache, "tokens_per_completed_task": previous_tokens}
    misses = missed_thresholds(results, thresholds, previous)
    assert {miss.partition(":")[0] for miss in misses} == missed


def test_the_scorecard_keeps_its_measures_and_says_what_it_did_not_measure(tmp_path):
    from raphael_core.evaluate.harness_live import save_scorecard

    thresholds = limits()
    error = {"name": "read", "actor": 0, "outcome": "error"}
    results = [scored("A", tool_errors=[error], recoveries=[{"error": error, "success": {**error, "outcome": "ok"}}]),
               scored("B", first_visible_text_ms=3000, steady_cached_input_tokens=80)]
    path, misses = save_scorecard(tmp_path, MODEL, results, {}, thresholds, {})
    report = json.loads(path.read_text(encoding="utf-8"))
    assert misses == report["missed_thresholds"] == []
    assert report["measured"] == {
        "completed_fraction": 1.0, "false_completion_fraction": 0.0, "gave_up": 0, "steady_cache_fraction": 0.85,
        "first_text_p50_ms": 3000, "repeated_runs": 0, "tool_recovery_fraction": 1.0, "wrong_answerers": 0,
        "tokens_per_completed_task": 110.0,
    }
    assert report["not_measured"] == thresholds["not_measured"]
    table = path.with_suffix(".md").read_text(encoding="utf-8")
    assert all(f"{name}: not measured ({reason})" in table for name, reason in thresholds["not_measured"].items())


def test_the_last_report_is_the_newest_scorecard(tmp_path):
    from raphael_core.evaluate.harness_live import last_report

    assert last_report(tmp_path) == {}
    for name, cache in (("run-old", 0.5), ("run-new", 0.9)):
        (tmp_path / name).mkdir()
        (tmp_path / name / "scorecard.json").write_text(json.dumps({"measured": {"steady_cache_fraction": cache}}),
                                                        encoding="utf-8")
        time.sleep(0.02)
    assert last_report(tmp_path) == {"steady_cache_fraction": 0.9}


async def test_steady_cache_counts_from_the_third_request_of_each_conversation():
    from raphael_core.evaluate.harness_live import PlanTransport

    class Provider:
        async def chat_tools(self, **kwargs):
            return reply("ok", model=kwargs["model"], usage=Usage(input=10 * len(kwargs["session"]), cache_read=90))

    budget = Budget(10)
    transport = PlanTransport(Provider(), None, [], budget)
    for session in ("a", "a", "bb", "a", "bb", "a"):
        await transport.chat_tools(model="plan-test", messages=[], session=session)
    assert (transport.steady.cache_read, transport.steady.prompt) == (180, 200)
    assert transport.usage.prompt == 620 and budget.used == 6


def test_a_run_of_three_identical_calls_with_identical_results_is_one_repetition():
    from raphael_core.evaluate.harness_live import repeated_runs

    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE turn_tool_events (id INTEGER PRIMARY KEY, turn_id INTEGER, tool TEXT, "
                 "redacted_args TEXT, redacted_result TEXT)")
    events = [*[(1, "read", "{}", "same")] * 4, (1, "read", "{}", "other"),
              *[(2, "read", "{}", "same")] * 2, (3, "read", "{}", "same"),
              (4, "read", '{"page":1}', "same"), (4, "read", '{"page":2}', "same"), (4, "read", '{"page":3}', "same")]
    conn.executemany("INSERT INTO turn_tool_events(turn_id,tool,redacted_args,redacted_result) VALUES (?,?,?,?)", events)
    assert repeated_runs(conn) == 1


def test_only_the_owner_or_the_delegating_member_answers_a_question():
    from raphael_core.evaluate.harness_live import wrong_answerers

    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE worker_tasks (id INTEGER PRIMARY KEY, member_id INTEGER, from_member_id INTEGER)")
    conn.execute("CREATE TABLE owner_questions (id TEXT, task_id INTEGER, kind TEXT, result TEXT)")
    conn.execute("INSERT INTO worker_tasks VALUES (1, 2, 1)")
    answers = [("ask_owner", {"state": "answered", "answer": "yes", "by_member": 1}),
               ("ask_owner", {"state": "answered", "answer": "yes"}),
               ("ask_owner", None),
               ("ask_owner", {"state": "answered", "answer": "yes", "by_member": 3}),
               ("ask_owner", {"state": "answered", "answer": "yes", "by_member": 2}),
               ("connect_app", {"state": "answered", "by_member": 1})]
    conn.executemany("INSERT INTO owner_questions VALUES (?,?,?,?)",
                     [(str(n), 1, kind, None if result is None else json.dumps(result))
                      for n, (kind, result) in enumerate(answers)])
    assert wrong_answerers(conn) == 3


def test_a_tool_error_counts_as_recovered_only_within_three_later_calls():
    from raphael_core.evaluate.harness_live import tool_receipts

    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE worker_tasks (id INTEGER PRIMARY KEY, member_id INTEGER)")
    conn.execute("CREATE TABLE worker_steps (id INTEGER PRIMARY KEY, task_id INTEGER, kind TEXT, tool TEXT, "
                 "server TEXT, outcome TEXT)")

    def call(name, outcome):
        return {"name": name, "actor": 0, "conversation_scope": "main", "outcome": outcome}

    traces = [call("read", "error"), call("look", "ok"), call("look", "ok"), call("read", "ok"),
              call("write", "timeout"), call("look", "ok"), call("look", "ok"), call("look", "ok"), call("write", "ok"),
              call("send", "denied"), call("send", "not_made")]
    calls, errors, recoveries = tool_receipts(conn, traces)
    assert len(calls) == len(traces)
    assert [error["name"] for error in errors] == ["read", "write"]
    assert [pair["error"]["name"] for pair in recoveries] == ["read"]
