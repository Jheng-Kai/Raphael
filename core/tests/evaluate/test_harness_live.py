import asyncio
import json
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
from raphael_core.evaluate.guardian_scenarios import cells


MODEL = "@chatgpt:plan-test?effort=low"
DIAGNOSTIC = next(cell for cell in cells() if cell.driver == "diagnostic-self-check")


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
    thresholds = {"min_completed_fraction": 1, "max_gave_up": 0, "max_first_visible_text_ms": 90_000,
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
    assert isinstance(result["first_visible_text_ms"], int)
    assert result["compactions"] == 0
    assert result["turns_used"] == 3
    assert all(request["reasoning_effort"] == "low" for request in model.chat_calls)
    table = card.with_suffix(".md").read_text(encoding="utf-8")
    assert DIAGNOSTIC.id in table and "45/200" in table
    assert ("max_turns_per_scenario" in capsys.readouterr().out) == miss_threshold
    assert not (tmp_path / "installed").exists()
