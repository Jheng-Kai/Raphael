"""Offline OAuth, rotating credentials and public Responses through the production loop."""

import asyncio
import base64
import hashlib
import json
import time
from urllib.parse import parse_qs, urlencode, urlsplit

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

from raphael_core.agent.failure import AgentFailure, failure_kind
from raphael_core.agent.ledger import Ledger
from raphael_core.agent.narration import NarratedLoop
from raphael_core.brain.openrouter import OpenRouterClient, OpenRouterError
from raphael_core.brain.providers.chatgpt_auth import ISSUER, PLAN_SCOPE, RESOURCE, SCOPE, SETTINGS_KEY
from raphael_core.brain.providers.registry import ProviderRegistry, ProviderRouter
from raphael_core.brain.secrets import MemoryKeyStore
from raphael_core.brain.spend import SpendTracker
from raphael_core.failures import classify
from raphael_core.router import Router
from raphael_core.worker.loop import ToolOutcome


@pytest.fixture(scope="module")
def signing_key():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


class Rig:
    def __init__(self, conn, signing_key):
        self.conn, self.key = conn, signing_key
        self.vault, self.requests, self.urls, self.callbacks = {}, [], [], []
        self.client_id, self.subject = "oaiapp_test", "synthetic-subject"
        self.scope, self.callback_changes, self.claim_changes = SCOPE, {}, {}
        self.callback_host = None
        self.token_error, self.model_error = None, None
        self.responses, self.body_checks = [], []
        self.revocation_status = 200
        self.refresh_identity, self.refresh_nonce_free, self.token_delay = False, False, 0
        self.http = httpx.AsyncClient(transport=httpx.MockTransport(self.handle))
        self.legacy = OpenRouterClient(lambda: None, http=self.http)
        self.registry = ProviderRegistry(conn, self.legacy, MemoryKeyStore(), credential=self.credential, http=self.http)
        self.auth = self.registry.chatgpt.auth
        self.auth._browser = self.browser
        self.router = Router()
        self.registry.register(self.router)
        self.client = ProviderRouter(self.registry, self.legacy)

    def credential(self, account_id):
        return self.vault.setdefault(account_id, MemoryKeyStore())

    def identity(self):
        now = int(time.time())
        claims = {"iss": ISSUER, "aud": self.client_id, "sub": self.subject, "email": "synthetic@example.test",
                  "exp": now + 3600, "iat": now, "nonce": self.query["nonce"][0], **self.claim_changes}
        claims = {key: value for key, value in claims.items() if value is not None}
        return jwt.encode(claims, self.key, algorithm="RS256", headers={"kid": "test-key"})

    def browser(self, url):
        self.urls.append(url)
        self.query = parse_qs(urlsplit(url).query)

        async def callback():
            parsed = urlsplit(self.query["redirect_uri"][0])
            reader, writer = await asyncio.open_connection(parsed.hostname, parsed.port)
            fields = {"state": self.query["state"][0], "code": "synthetic-code", "client_id": self.client_id,
                      "scope": SCOPE, **self.callback_changes}
            fields = {key: value for key, value in fields.items() if value is not None}
            writer.write(("GET /auth/callback?" + urlencode(fields) + f" HTTP/1.1\r\nHost: {self.callback_host or f'127.0.0.1:{parsed.port}'}\r\nAccept-Language: zh-TW\r\n\r\n").encode())
            await writer.drain()
            result = await reader.read()
            writer.close()
            await writer.wait_closed()
            return result

        self.callbacks.append(asyncio.create_task(callback()))
        return True

    async def handle(self, request):
        if self.token_delay and request.url.path.endswith("/oauth/token"):
            await asyncio.sleep(self.token_delay)
        return self.answer(request)

    def answer(self, request):
        self.requests.append(request)
        assert request.url.host in ("auth.openai.com", "api.openai.com"), "Unexpected provider request"
        path = request.url.path
        if path == "/.well-known/openid-configuration":
            return httpx.Response(200, json={"issuer": ISSUER, "jwks_uri": ISSUER + "/jwks",
                                           "revocation_endpoint": ISSUER + "/revoke"})
        if path == "/jwks":
            key = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(self.key.public_key()))
            return httpx.Response(200, json={"keys": [{**key, "kid": "test-key", "use": "sig"}]})
        if path.endswith("/oauth/token"):
            form = parse_qs(request.content.decode())
            assert form["resource"] == [RESOURCE] and "client_secret" not in form
            if self.token_error:
                return httpx.Response(400, json={"error": self.token_error, "error_description": "secret-provider-text"})
            refresh = form["grant_type"] == ["refresh_token"]
            if refresh and self.refresh_identity:
                return httpx.Response(200, json={"access_token": "rotated-access", "refresh_token": "rotated-refresh", "token_type": "Bearer",
                    "expires_in": 3600, "scope": self.scope, "id_token": self.identity()})
            if not refresh:
                assert form["client_id"] == [self.client_id]
                assert form["redirect_uri"] == self.query["redirect_uri"]
                digest = hashlib.sha256(form["code_verifier"][0].encode()).digest()
                assert base64.urlsafe_b64encode(digest).rstrip(b"=").decode() == self.query["code_challenge"][0]
            return httpx.Response(200, json={"access_token": "rotated-access" if refresh else "synthetic-access",
                "refresh_token": "rotated-refresh" if refresh else "synthetic-refresh", "token_type": "Bearer",
                "expires_in": 3600, "scope": self.scope, **({} if refresh else {"id_token": self.identity()})})
        if path == "/revoke":
            return httpx.Response(self.revocation_status)
        if path == "/v1/models":
            if self.model_error:
                return httpx.Response(self.model_error[0], json=self.model_error[1], headers={"x-request-id": "req_synthetic"})
            return httpx.Response(200, json={"models": [
                {"slug": "chosen-model", "display_name": "Chosen Model", "visibility": "list", "context_window": 272_000,
                 "default_reasoning_level": "medium", "supported_reasoning_levels": [
                     {"effort": "low", "description": "Fast"}, {"effort": "medium", "description": "Balanced"},
                     {"effort": "high", "description": "Deep"}, {"effort": "unheard-of", "description": "Future"}]},
                {"slug": "hidden-model", "display_name": "Hidden", "visibility": "hide"}]})
        if path == "/v1/responses":
            body = json.loads(request.content)
            self.body_checks.append(body)
            assert body["store"] is False and body["stream"] is True
            # A conversation (no key, or one named by its session, as Codex sends it) keeps its reasoning;
            # a one-off call with a fixed key does not.
            if "prompt_cache_key" not in body or request.headers.get("session-id"):
                assert body["include"] == ["reasoning.encrypted_content"]
            else:
                assert "include" not in body
            assert not set(body) & {"max_output_tokens", "max_tokens", "temperature", "previous_response_id", "provider"}
            assert all(item.get("role") != "system" for item in body["input"])
            if request.headers["Authorization"] == "Bearer rotated-access":
                assert self.auth._tokens(self.auth._state()["active"])["refresh_token"] == "rotated-refresh"
            return self.responses.pop(0)
        raise AssertionError("Unexpected endpoint: " + path)

    async def sign_in(self, **params):
        return await self.auth.sign_in({"timeout_s": 2, **params})

    def expire(self):
        account_id = self.auth._state()["active"]
        tokens = self.auth._tokens(account_id)
        tokens["expires_at"] = 0
        self.auth._store(account_id, tokens)


@pytest.fixture
async def rig(conn, signing_key):
    value = Rig(conn, signing_key)
    yield value
    await asyncio.gather(*value.callbacks, return_exceptions=True)
    await value.registry.aclose()
    await value.http.aclose()


def sse(output=(), *, event="response.completed", code=None, closing_output=False, input_tokens=10):
    """The stream as the plan endpoint really sends it (seen live): the items, then an empty `output`."""
    response = {"status": "completed", "model": "chosen-model", "output": list(output) if closing_output else [],
                "usage": {"input_tokens": input_tokens, "output_tokens": 3}}
    if code:
        response["error"] = {"code": code, "message": "secret-provider-text"}
    packets = [{"type": "response.output_text.delta", "delta": "Unconfirmed text"},
               *({"type": "response.output_item.done", "item": item} for item in output),
               {"type": event, "response": response}]
    return httpx.Response(200, headers={"content-type": "text/event-stream"},
        text="".join("data: " + json.dumps(packet) + "\n\n" for packet in packets))


def message(text):
    return {"type": "message", "id": "msg", "role": "assistant", "status": "completed",
            "content": [{"type": "output_text", "text": text}]}


def loop(rig, execute, *, tools=None):
    return NarratedLoop(client=rig.client, model="@chatgpt:chosen-model", ledger=Ledger(SpendTracker(rig.conn)),
        language="en", plain=True, system="Answer safely.", user="Check my calendar.",
        tools=tools or [], progress=lambda text: None, execute=execute)


async def test_sign_in_fills_only_vacant_text_roles_without_a_socket(rig, monkeypatch):
    from unittest.mock import AsyncMock, Mock

    server = Mock()
    server.sockets = [Mock()]
    server.sockets[0].getsockname.return_value = ("127.0.0.1", 1455)
    server.wait_closed = AsyncMock()
    monkeypatch.setattr(asyncio, "start_server", AsyncMock(return_value=server))

    def browser(url):
        rig.query = parse_qs(urlsplit(url).query)
        rig.auth._pending.set_result({"code": "synthetic-code", "client_id": rig.client_id})
        return True

    rig.auth._browser = browser
    notices = []
    rig.router.set_notifier(lambda method, params: notices.append((method, params)))
    rig.registry.settings.set("agent_model", "already-chosen")
    await rig.sign_in()
    settings = rig.registry.settings
    assert settings.get("quick_model") == settings.get("cleanup_model") == "@chatgpt:chosen-model"
    assert settings.get("agent_model") == "already-chosen" and settings.get("stt_cloud_model") == ""
    assert [p for method, p in notices if method == "models.filled"] == [{"source": "ChatGPT", "roles": ["quick", "cleanup"]}]


async def test_full_sign_in_rpc_models_and_vault_only_storage(rig, caplog):
    status = await rig.router.call("chatgpt.sign_in", {"timeout_s": 2})
    assert status["signed_in"] and status["plan_scope_granted"]
    assert status["email"] == "synthetic@example.test"
    assert rig.query["client_id"] == ["dynamic_agent_client"] and rig.query["agent_name_hint"] == ["Raphael"]
    assert rig.query["redirect_uri"] == ["http://127.0.0.1:1455/auth/callback"]
    assert rig.query["ext_agent_host_id"][0].startswith("urn:uuid:")
    assert (await rig.router.call("chatgpt.models", {}))["models"][0]["slug"] == "chosen-model"
    assert len((await rig.router.call("chatgpt.status", {}))["models"]) == 1
    assert rig.registry.available("@chatgpt:chosen-model")
    assert rig.registry.catalog_entries()[0].id == "@chatgpt:chosen-model"
    rows = " ".join(row[0] for row in rig.conn.execute("SELECT value FROM settings"))
    for secret in ("synthetic-access", "synthetic-refresh", rig.identity()):
        assert secret not in rows and secret not in caplog.text and secret not in json.dumps(status)


@pytest.mark.parametrize("claims", [{"iss": "https://wrong.test"}, {"aud": "other-client"},
    {"exp": 1}, {"nonce": "wrong"}, {"sub": ""}])
async def test_identity_validation_rejects_invalid_claims(rig, claims):
    rig.claim_changes = claims
    with pytest.raises(OpenRouterError, match="identity validation"):
        await rig.sign_in()
    assert not (await rig.auth.status({}))["signed_in"]


@pytest.mark.parametrize("ahead", [3, 120])
async def test_a_computer_clock_behind_the_identity_server_still_signs_in(rig, ahead):
    """A token is issued on OpenAI's clock and read on the owner's: seen live, the owner's ran 3 s behind."""
    rig.claim_changes = {"iat": int(time.time()) + ahead}
    status = await rig.sign_in()
    assert status["signed_in"] and status["plan_scope_granted"]


async def test_a_renewal_on_a_clock_behind_keeps_the_account_signed_in(rig):
    """Seen live: at the start of the app a renewal failed this check and the account was signed out."""
    await rig.sign_in()
    rig.expire()
    rig.refresh_identity = True
    rig.claim_changes = {"iat": int(time.time()) + 3}
    assert await rig.auth.access_token() == "rotated-access"
    assert (await rig.auth.status({}))["signed_in"]


async def test_a_renewal_whose_identity_fails_a_check_uses_nothing_and_forgets_nothing(rig):
    await rig.sign_in()
    rig.expire()
    rig.refresh_identity = True
    rig.claim_changes = {"aud": "other-client"}
    with pytest.raises(OpenRouterError, match="identity validation"):
        await rig.auth.access_token()
    assert (await rig.auth.status({}))["signed_in"]
    rig.claim_changes = {}
    rig.refresh_nonce_free = True
    tokens = rig.auth._tokens(rig.auth._state()["active"])
    tokens["id_token"] = rig.identity()
    rig.auth._store(rig.auth._state()["active"], tokens)
    assert await rig.auth.access_token() == "rotated-access"


async def test_a_renewal_to_a_different_person_ends_the_session(rig):
    await rig.sign_in()
    rig.expire()
    rig.refresh_identity = True
    rig.subject = "different-subject"
    with pytest.raises(OpenRouterError, match="identity changed"):
        await rig.auth.access_token()
    assert not (await rig.auth.status({}))["signed_in"]


@pytest.mark.parametrize("error", ["invalid_client", "temporarily_unavailable"])
async def test_a_refusal_that_is_not_about_the_token_keeps_it(rig, error):
    await rig.sign_in()
    rig.expire()
    rig.token_error = error
    with pytest.raises(OpenRouterError):
        await rig.auth.access_token()
    assert (await rig.auth.status({}))["signed_in"]


async def test_a_caller_that_stops_waiting_does_not_lose_the_rotated_token(rig):
    await rig.sign_in()
    rig.expire()
    rig.token_delay = 0.05
    waiting = asyncio.create_task(rig.auth.access_token())
    await asyncio.sleep(0.01)
    waiting.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiting
    assert rig.auth._tokens(rig.auth._state()["active"])["refresh_token"] == "rotated-refresh"


async def test_the_page_says_what_became_of_the_sign_in_and_gives_nothing_away(rig):
    await rig.sign_in(language="zh-TW")
    reply = (await rig.callbacks[-1]).decode()
    head, body = reply.split("\r\n\r\n", 1)
    assert head.startswith("HTTP/1.1 200 OK") and "text/html" in head
    for header in ("Content-Security-Policy: default-src 'none'", "frame-ancestors 'none'", "Cache-Control: no-store",
                   "Referrer-Policy: no-referrer", "X-Content-Type-Options: nosniff", "X-Frame-Options: DENY"):
        assert header in head
    assert "已連上 ChatGPT" in body and "synthetic@example.test" in body and "https://chatgpt.com/settings/usage" in body
    assert "history.replaceState" in body
    for secret in ("synthetic-code", rig.query["state"][0], rig.query["nonce"][0]):
        assert secret not in reply


async def test_a_sign_in_that_fails_says_so_on_the_page_and_in_the_log(rig, caplog):
    rig.claim_changes = {"aud": "other-client"}
    with pytest.raises(OpenRouterError):
        await rig.sign_in(language="en")
    reply = (await rig.callbacks[-1]).decode()
    assert "Not connected to ChatGPT" in reply and "synthetic@example.test" not in reply
    assert "ChatGPT sign-in stopped at identity: auth_expired" in caplog.text


async def test_a_sign_in_the_owner_declines_says_so_on_the_page(rig):
    rig.callback_changes = {"error": "access_denied"}
    with pytest.raises(OpenRouterError):
        await rig.sign_in(language="en")
    assert "You did not approve" in (await rig.callbacks[-1]).decode()
    assert not rig.requests


async def test_a_page_on_the_web_cannot_reach_the_listener_through_a_name_it_controls(rig):
    rig.callback_host = "evil.example"
    with pytest.raises(OpenRouterError) as error:
        await rig.auth.sign_in({"timeout_s": 0.1})
    assert error.value.kind == "timeout" and not rig.requests
    assert "400 Bad Request" in (await rig.callbacks[-1]).decode()


async def test_the_documented_port_being_taken_does_not_stop_a_first_sign_in(rig):
    holder = await asyncio.start_server(lambda reader, writer: writer.close(), "127.0.0.1", 1455)
    try:
        status = await rig.sign_in()
        assert status["signed_in"] and rig.query["redirect_uri"] != ["http://127.0.0.1:1455/auth/callback"]
    finally:
        holder.close()
        await holder.wait_closed()


async def test_only_an_account_that_did_not_allow_the_plan_is_asked_for_consent_again(rig):
    first = await rig.sign_in(enable_plan=True)
    assert first["first_sign_in"] and "prompt" not in rig.query
    again = await rig.sign_in(enable_plan=True)
    assert not again["first_sign_in"] and "prompt" not in rig.query
    rig.scope = "openid profile email offline_access"
    await rig.sign_in()
    rig.scope = SCOPE
    await rig.sign_in()
    assert rig.query["prompt"] == ["consent"]


async def test_credentials_that_cannot_be_read_do_not_stand_in_the_way_of_signing_in_again(rig, monkeypatch):
    await rig.sign_in()
    vault = rig.auth._vault(rig.auth._state()["active"])
    real = vault.get
    monkeypatch.setattr(vault, "get", lambda: (_ for _ in ()).throw(ValueError("Incomplete provider credential")))
    rig.auth._browser = rig.browser
    original = rig.browser
    def browser(url):
        monkeypatch.setattr(vault, "get", real)
        return original(url)
    rig.auth._browser = browser
    assert (await rig.sign_in())["signed_in"]


async def test_signature_is_validated(rig, monkeypatch):
    original = rig.identity
    monkeypatch.setattr(rig, "identity", lambda: original()[:-12] + "AAAAAAAAAAAA")
    with pytest.raises(OpenRouterError, match="identity validation"):
        await rig.sign_in()


async def test_returning_registration_reuses_client_and_host_and_checks_subject(rig):
    await rig.sign_in()
    first = rig.query
    rig.callback_changes = {"client_id": None}
    await rig.sign_in()
    assert rig.query["client_id"] == [rig.client_id] and "agent_name_hint" not in rig.query
    assert rig.query["ext_agent_host_id"] == first["ext_agent_host_id"]
    assert rig.query["state"] != first["state"] and rig.query["nonce"] != first["nonce"]
    assert "id_token_hint" in rig.query
    rig.subject = "different-subject"
    with pytest.raises(OpenRouterError, match="identity changed"):
        await rig.sign_in()
    assert (await rig.auth.status({}))["signed_in"]


async def test_signing_in_after_signing_out_takes_whoever_is_signed_in_on_the_web(rig):
    first = await rig.sign_in()
    await rig.auth.sign_out({})
    rig.client_id, rig.subject = "oaiapp_second", "second-subject"
    rig.claim_changes = {"email": "second@example.test"}
    second = await rig.sign_in()
    assert "login_hint" not in rig.query and "id_token_hint" not in rig.query and "prompt" not in rig.query
    assert rig.query["client_id"] == ["oaiapp_test"]
    assert second["signed_in"] and second["email"] == "second@example.test"
    assert second["account_id"] != first["account_id"] and rig.auth._state()["active"] == second["account_id"]
    accounts = rig.auth._state()["accounts"]
    assert (accounts[first["account_id"]]["client_id"], accounts[second["account_id"]]["client_id"]) == ("oaiapp_test", "oaiapp_second")


async def test_the_same_person_signing_back_in_keeps_one_account_and_one_registration(rig):
    first = await rig.sign_in()
    await rig.auth.sign_out({})
    again = await rig.sign_in()
    assert rig.query["client_id"] == ["oaiapp_test"] and "agent_name_hint" not in rig.query
    assert "login_hint" not in rig.query and "id_token_hint" not in rig.query
    assert again["signed_in"] and again["account_id"] == first["account_id"] and len(again["accounts"]) == 1
    assert rig.auth._state()["accounts"][first["account_id"]]["client_id"] == "oaiapp_test"
    assert not again["first_sign_in"]


async def test_accounts_with_the_same_email_keep_separate_registration_and_vault(rig):
    first = await rig.sign_in()
    rig.client_id, rig.subject = "oaiapp_second", "second-subject"
    second = await rig.sign_in(account_id="")
    assert first["account_id"] != second["account_id"] and len(second["accounts"]) == 2
    assert len(rig.vault) == 2
    assert rig.query["client_id"] == ["dynamic_agent_client"]


@pytest.mark.parametrize("change,kind", [({"state": "wrong"}, "timeout"),
    ({"error": "access_denied"}, "permission_denied"), ({"client_id": None}, "auth_expired")])
async def test_callback_rejection_never_exchanges_a_code(rig, change, kind):
    rig.callback_changes = change
    with pytest.raises(OpenRouterError) as error:
        await rig.auth.sign_in({"timeout_s": 0.1})
    assert error.value.kind == kind
    assert not rig.requests


async def test_cancel_and_timeout_close_the_listener(rig):
    rig.auth._browser = lambda url: rig.urls.append(url) or True
    task = asyncio.create_task(rig.auth.sign_in({"timeout_s": 5}))
    for _ in range(100):
        if rig.urls:
            break
        await asyncio.sleep(0.01)
    assert (await rig.router.call("chatgpt.cancel", {}))["cancelled"]
    with pytest.raises(OpenRouterError) as error:
        await task
    assert error.value.kind == "cancelled" and rig.auth._pending is None
    with pytest.raises(OSError):
        await asyncio.open_connection("127.0.0.1", 1455)


async def test_refresh_rotation_is_saved_before_use_and_serialized(rig):
    await rig.sign_in()
    rig.expire()
    assert await asyncio.gather(*(rig.auth.access_token() for _ in range(4))) == ["rotated-access"] * 4
    assert len([r for r in rig.requests if b"grant_type=refresh_token" in r.content]) == 1
    rig.responses = [sse([message("Done")])]
    result = await rig.client.chat_tools(model="@chatgpt:chosen-model", messages=[], tools=[], timeout_s=2, max_tokens=50)
    assert result.model == "@chatgpt:chosen-model" and result.cost_usd == 0


async def test_failed_vault_rotation_never_uses_new_access(rig, monkeypatch):
    await rig.sign_in()
    rig.expire()
    vault = rig.auth._vault(rig.auth._state()["active"])
    monkeypatch.setattr(vault, "set", lambda value: (_ for _ in ()).throw(RuntimeError("secret-provider-text")))
    with pytest.raises(OpenRouterError) as error:
        await rig.auth.access_token()
    assert error.value.kind == "tool_broken"
    assert not [r for r in rig.requests if r.url.path == "/v1/responses"]


async def test_invalid_grant_clears_only_unusable_tokens_and_keeps_registration(rig, caplog):
    await rig.sign_in()
    before = rig.auth._state()
    rig.expire()
    rig.token_error = "invalid_grant"
    with pytest.raises(OpenRouterError) as error:
        await rig.auth.access_token()
    assert classify(error.value).kind == "auth_expired"
    assert not (await rig.auth.status({}))["signed_in"] and rig.auth._state() == before
    assert "secret-provider-text" not in caplog.text


async def test_missing_plan_scope_keeps_identity_but_blocks_requests(rig):
    rig.scope = "openid profile email offline_access"
    status = await rig.sign_in()
    assert status["signed_in"] and not status["plan_scope_granted"]
    with pytest.raises(OpenRouterError) as error:
        await rig.registry.chatgpt.models()
    assert error.value.kind == "chatgpt_scope"
    assert not [r for r in rig.requests if r.url.host == "api.openai.com"]


async def test_streamed_tool_round_trip_through_real_narrated_loop(rig):
    await rig.sign_in()
    reasoning = {"type": "reasoning", "id": "rs", "summary": [], "encrypted_content": "encrypted-reasoning"}
    call = {"type": "function_call", "call_id": "call-1", "name": "calendar_read", "namespace": "raphael", "arguments": "{}"}
    rig.responses = [sse([reasoning, call]), sse([message('{"text":"Dentist at ten.","detail":""}')])]
    executed = []
    async def execute(call_id, name, arguments):
        executed.append((call_id, name, arguments))
        return ToolOutcome(True, content="Dentist at ten")
    tools = [{"type": "function", "function": {"name": "calendar_read", "parameters": {"type": "object"}}}]
    turn = loop(rig, execute, tools=tools)
    outcome = await turn.run()
    assert outcome.status == "done" and turn.reply(outcome).text == "Dentist at ten."
    assert executed == [("call-1", "calendar_read", {})] and outcome.tool_calls == 1
    assert reasoning in rig.body_checks[1]["input"] and call in rig.body_checks[1]["input"]
    assert any(item.get("type") == "function_call_output" and item["call_id"] == "call-1"
               for item in rig.body_checks[1]["input"])
    assert rig.body_checks[0]["tools"][0]["type"] == "namespace"
    assert turn.ledger.model == "@chatgpt:chosen-model" and turn.ledger.total == 0


async def test_a_long_job_on_the_plan_shrinks_on_the_plan_with_no_other_key_and_stays_well_formed(rig):
    """The summary goes to the owner's sign-in, not to OpenRouter. Reasoning goes with the rounds it belongs to,
    and what is left is what the API takes: no call without its output, no item id bound to a reasoning item
    that is gone. The stream is scripted: nothing here has met the real API."""
    await rig.sign_in()
    size = 14

    def round_of(n, tokens):
        return sse([{"type": "reasoning", "id": f"rs_{n}", "summary": [], "encrypted_content": "E" * 4000},
                    {"type": "message", "id": f"msg_{n}", "role": "assistant", "status": "completed",
                     "content": [{"type": "output_text", "text": f"Reading part {n}."}]},
                    {"type": "function_call", "id": f"fc_{n}", "call_id": f"call-{n}", "name": "read_part",
                     "namespace": "raphael", "arguments": json.dumps({"part": n})}], input_tokens=tokens)

    summary = "## Goal\nRead it all.\n## Completed actions\n1. READ part 0 — fine"
    answers = {"rounds": 0, "summaries": 0}
    plain = rig.answer

    def answer(request):
        if request.url.path != "/v1/responses":
            return plain(request)
        body = json.loads(request.content)
        rig.body_checks.append(body)
        rig.requests.append(request)
        if "tools" not in body:  # the summary call: no tools, the same sign-in
            answers["summaries"] += 1
            return sse([message(summary)])
        answers["rounds"] += 1
        if answers["rounds"] >= size:
            return sse([message('{"text":"Done.","detail":""}')])
        return round_of(answers["rounds"], len(request.content) // 4)

    rig.answer = answer

    async def execute(call_id, name, arguments):
        return ToolOutcome(True, content="the text of a part " * 500)

    tools = [{"type": "function", "function": {"name": "read_part", "parameters": {"type": "object"}}}]
    turn = NarratedLoop(client=rig.client, model="@chatgpt:chosen-model", ledger=Ledger(SpendTracker(rig.conn)),
        language="en", plain=True, system="Answer safely.", user="Read it all.", tools=tools,
        progress=lambda text: None, execute=execute, context_window=6_000)
    outcome = await turn.run()
    assert outcome.status == "done" and turn.reply(outcome).text == "Done."
    assert answers["summaries"] >= 1
    assert all(request.url.host in ("auth.openai.com", "api.openai.com") for request in rig.requests)
    requests = [body for body in rig.body_checks if "tools" in body]
    for body in requests:
        items = body["input"]
        made = [item["call_id"] for item in items if item.get("type") == "function_call"]
        assert made == [item["call_id"] for item in items if item.get("type") == "function_call_output"]
        reasoned = {item["id"][3:] for item in items if item.get("type") == "reasoning"}
        assert all(item["id"].split("_")[1] in reasoned for item in items if item.get("id") and item.get("type") != "reasoning")
    last = requests[-1]["input"]
    assert any(item.get("type") == "reasoning" for item in last)
    assert sum(item.get("type") == "reasoning" for item in last) < size - 1
    assert "READ part 0" in json.dumps(last[0])


async def test_a_prompt_over_the_window_on_the_plan_is_shrunk_and_sent_again_never_refused(rig):
    await rig.sign_in()
    rig.responses = [sse([{"type": "function_call", "call_id": "call-1", "name": "read_part", "namespace": "raphael", "arguments": "{}"}]),
                     sse(event="response.failed", code="context_length_exceeded"),
                     sse([message('{"text":"Done.","detail":""}')])]
    async def execute(call_id, name, arguments):
        return ToolOutcome(True, content="the text of a part " * 500)
    turn = loop(rig, execute, tools=[{"type": "function", "function": {"name": "read_part", "parameters": {"type": "object"}}}])
    outcome = await turn.run()
    assert outcome.status == "done" and turn.reply(outcome).text == "Done."
    assert len(rig.body_checks) == 3


async def test_the_window_of_a_plan_model_comes_from_its_listing(rig):
    await rig.sign_in()
    await rig.registry.chatgpt.models()
    assert rig.auth.model_rows[0]["context"] == 272_000
    entry = next(entry for entry in rig.registry.catalog_entries() if entry.id == "@chatgpt:chosen-model")
    assert entry.context_length == 272_000


@pytest.mark.parametrize("closing_output", [False, True])
async def test_items_are_read_from_the_stream_or_from_the_closing_event(rig, closing_output):
    await rig.sign_in()
    rig.responses = [sse([message('{"text":"Dentist at ten.","detail":""}')], closing_output=closing_output)]
    async def execute(call_id, name, arguments):
        raise AssertionError("no tool was called")
    turn = loop(rig, execute)
    outcome = await turn.run()
    assert outcome.status == "done" and turn.reply(outcome).text == "Dentist at ten."


async def test_a_plan_model_offers_the_depths_it_lists_and_a_chosen_depth_reaches_the_request(rig):
    await rig.sign_in()
    await rig.router.call("chatgpt.models", {})
    entry = next(item for item in rig.registry.catalog_entries() if item.id == "@chatgpt:chosen-model")
    assert entry.reasoning_efforts == ("low", "medium", "high") and entry.default_effort == "medium"
    rig.responses = [sse([message("Done.")])]
    await rig.client.chat_text(model="@chatgpt:chosen-model?effort=high", system="Be brief.", user="Hi.", timeout_s=5, max_tokens=50)
    assert rig.body_checks[-1]["reasoning"] == {"effort": "high"}


async def test_settings_accept_a_plan_model_at_a_depth_it_offers_and_refuse_one_it_does_not(rig):
    from raphael_core.brain.catalog import choice_problem
    from raphael_core.brain.service import ROLE_OF_SETTING
    await rig.sign_in()
    await rig.router.call("chatgpt.models", {})
    entries, role = rig.registry.catalog_entries(), ROLE_OF_SETTING["agent_model"]
    assert choice_problem(role, "@chatgpt:chosen-model", entries, "") is None
    assert choice_problem(role, "@chatgpt:chosen-model?effort=high", entries, "") is None
    assert choice_problem(role, "@chatgpt:chosen-model?effort=xhigh", entries, "") == "unsupported_effort"


async def test_unknown_tool_stays_behind_the_shared_gate(rig):
    await rig.sign_in()
    rig.responses = [sse([{"type": "function_call", "call_id": "blocked", "name": "not_offered", "arguments": "{}"}]),
                     sse([message("Cannot do that.")])]
    async def forbidden(*args):
        pytest.fail("Unknown tool reached execution")
    outcome = await loop(rig, forbidden).run()
    assert outcome.tool_calls == 0 and outcome.status == "done"


@pytest.mark.parametrize("code,kind", [("subscription_sharing_usage_limit_exceeded", "usage_limit"),
    ("subscription_sharing_usage_unavailable", "chatgpt_unavailable"),
    ("subscription_sharing_user_not_eligible", "chatgpt_plan_unavailable"),
    ("chatpass_v2_scope_not_authorized", "chatgpt_scope")])
@pytest.mark.parametrize("streamed", [False, True])
async def test_failure_kind_reaches_turn_without_fallback_or_secret_text(rig, caplog, code, kind, streamed):
    await rig.sign_in()
    rig.registry.settings.set("agent_fallbacks", ["unapproved-model"])
    rig.responses = [sse(event="response.failed", code=code) if streamed else
                     httpx.Response(429, json={"error": {"code": code, "message": "secret-provider-text"}})]
    async def forbidden(*args):
        pytest.fail("Failure reached execution")
    turn = loop(rig, forbidden)
    outcome = await turn.run()
    with pytest.raises(AgentFailure) as error:
        turn.reply(outcome)
    assert error.value.kind == kind and error.value.model == "@chatgpt:chosen-model"
    assert failure_kind(OpenRouterError(0, kind, "Classified failure")) == kind
    sentence = error.value.diagnostic.sentence(error.value.model)
    assert "chosen-model" in sentence or kind == "usage_limit" and "ChatGPT Settings > Usage" in sentence
    assert len(rig.body_checks) == 1 and (await rig.auth.status({}))["signed_in"]
    assert "secret-provider-text" not in caplog.text


@pytest.mark.parametrize("response", [httpx.Response(200, text="data: [DONE]\n\n"),
    sse(event="response.incomplete"), httpx.Response(200, text="data: malformed\n\n")])
async def test_unfinished_or_malformed_stream_is_never_success(rig, response):
    await rig.sign_in()
    rig.responses = [response]
    with pytest.raises(OpenRouterError):
        await rig.registry.chatgpt.chat_tools(model="chosen-model", messages=[], tools=[], timeout_s=2, max_tokens=50)


def cut_sse(output=(), reason="max_output_tokens"):
    response = {"status": "incomplete", "incomplete_details": {"reason": reason}, "model": "chosen-model",
                "output": [], "usage": {"input_tokens": 10, "output_tokens": 3}}
    packets = [*({"type": "response.output_item.done", "item": item} for item in output),
               {"type": "response.incomplete", "response": response}]
    return httpx.Response(200, headers={"content-type": "text/event-stream"},
        text="".join("data: " + json.dumps(packet) + "\n\n" for packet in packets))


async def test_a_response_cut_off_by_the_output_limit_is_a_turn_that_says_so_and_any_other_cut_is_an_error(rig):
    await rig.sign_in()
    item = {"type": "function_call", "call_id": "c1", "name": "look", "namespace": "raphael", "arguments": '{"topic": "te'}
    rig.responses = [cut_sse([message("Writing it."), item]), cut_sse(reason="content_filter")]
    turn = await rig.registry.chatgpt.chat_tools(model="chosen-model", messages=[], tools=[], timeout_s=2, max_tokens=50)
    assert turn.finish_reason == "length" and turn.content == "Writing it."
    assert turn.calls[0].arguments is None and turn.calls[0].raw_arguments == '{"topic": "te'
    with pytest.raises(OpenRouterError):
        await rig.registry.chatgpt.chat_tools(model="chosen-model", messages=[], tools=[], timeout_s=2, max_tokens=50)


async def test_sign_out_revokes_and_keeps_client_host_mapping(rig):
    await rig.sign_in()
    state = rig.auth._state()
    result = await rig.router.call("chatgpt.sign_out", {})
    assert result["remote_revocation_confirmed"] and rig.auth._state() == state
    assert not (await rig.auth.status({}))["signed_in"]
    revoke = next(r for r in rig.requests if r.url.path == "/revoke")
    assert parse_qs(revoke.content.decode())["token"] == ["synthetic-refresh"]


async def test_failed_remote_revocation_reports_local_only_sign_out(rig, monkeypatch):
    await rig.sign_in()
    rig.revocation_status = 503
    async def no_sleep(seconds):
        pass
    monkeypatch.setattr("raphael_core.brain.providers.chatgpt_auth.asyncio.sleep", no_sleep)
    result = await rig.auth.sign_out({})
    assert result["signed_out"] and not result["remote_revocation_confirmed"] and result["warning"]
    assert not (await rig.auth.status({}))["signed_in"]


@pytest.mark.parametrize("cancel", [False, True])
async def test_timeout_and_cancel_cover_the_token_exchange_too(rig, monkeypatch, cancel):
    original = rig.auth.request
    exchanging = asyncio.Event()
    async def delayed(method, url, **kwargs):
        if url.endswith("/oauth/token"):
            exchanging.set()
            await asyncio.Event().wait()
        return await original(method, url, **kwargs)
    monkeypatch.setattr(rig.auth, "request", delayed)
    task = asyncio.create_task(rig.auth.sign_in({"timeout_s": 0.2}))
    await asyncio.wait_for(exchanging.wait(), 1)
    if cancel:
        await rig.auth.cancel({})
    with pytest.raises(OpenRouterError) as error:
        await task
    assert error.value.kind == ("cancelled" if cancel else "timeout")
    assert not rig.vault and rig.auth._pending is None


async def test_refresh_network_failure_preserves_credentials(rig):
    await rig.sign_in()
    rig.expire()
    rig.token_error = {"code": "subscription_sharing_usage_unavailable"}
    with pytest.raises(OpenRouterError) as error:
        await rig.auth.access_token()
    assert error.value.kind == "chatgpt_unavailable" and (await rig.auth.status({}))["signed_in"]
    rig.token_error = None
    assert await rig.auth.access_token() == "rotated-access"


async def test_a_revoked_session_cannot_publish_a_late_response(rig, monkeypatch):
    await rig.sign_in()
    original = rig.handle
    def late(request):
        if request.url.path == "/v1/responses":
            rig.auth.revision += 1
            return sse([message("Late answer")])
        return original(request)
    async with httpx.AsyncClient(transport=httpx.MockTransport(late)) as http:
        monkeypatch.setattr(rig.auth, "_http", http)
        with pytest.raises(OpenRouterError, match="signed out"):
            await rig.registry.chatgpt.chat_tools(model="chosen-model", messages=[], tools=[], timeout_s=2, max_tokens=50)


async def test_model_provider_text_json_and_planning_use_responses(rig):
    await rig.sign_in()
    rig.responses = [sse([message("Text")]), sse([message('{"answer":"JSON"}')]),
        sse([{"type": "function_call", "call_id": "planned", "name": "calendar_read", "arguments": "{}"}])]
    provider = rig.registry.chatgpt
    args = {"model": "chosen-model", "system": "System", "user": "User", "timeout_s": 2, "max_tokens": 50}
    assert (await provider.chat_text(**args)).text == "Text"
    assert (await provider.complete_json(**args, schema={"type": "object"}, schema_name="reply")).data == {"answer": "JSON"}
    assert (await provider.plan_tools(**args, tools=[])).calls[0].name == "calendar_read"


@pytest.mark.parametrize("levels,requested,expected", [
    (["low", "none", "minimal"], "none", "none"),
    (["medium", "low"], "none", "low"),
    (["low", "minimal"], "none", "minimal"),
    (["none", "low", "high"], "high", "high"),
    (None, "none", None),
])
async def test_cleanup_asks_for_the_least_listed_reasoning(rig, levels, requested, expected, caplog):
    import logging

    await rig.sign_in()
    rig.auth.model_rows = [] if levels is None else [{"id": "chosen-model", "reasoning_efforts": levels}]
    rig.responses = [sse([message('{"cleaned":"Synthetic."}')])] * 2
    with caplog.at_level(logging.DEBUG, logger="raphael_core.brain.providers.chatgpt"):
        for _ in range(2):
            result = await rig.registry.chatgpt.complete_json(model="chosen-model", system="Synthetic instructions",
                user="Synthetic.", schema={"type": "object", "required": ["cleaned"]},
                schema_name="cleaned_dictation", timeout_s=2, max_tokens=50, reasoning_effort=requested)
            assert result.data == {"cleaned": "Synthetic."}
    bodies = [json.loads(r.content) for r in rig.requests if r.url.path == "/v1/responses"]
    assert len(bodies) == 2
    for body in bodies:
        assert body.get("reasoning") == ({"effort": expected} if expected else None)
        assert body["prompt_cache_key"] == "raphael-cleanup" and "include" not in body
        assert body["model"] == "chosen-model" and "tools" not in body
    assert caplog.text.count("reasoning metadata unavailable") == (1 if levels is None else 0)


async def test_reasoning_continuity_is_kept_only_for_the_guarded_conversation(rig):
    await rig.sign_in()
    rig.auth.model_rows = [{"id": "chosen-model", "reasoning_efforts": ["low", "high"]}]
    rig.responses = [sse([message("Text")])] * 3
    provider = rig.registry.chatgpt
    args = dict(model="chosen-model", timeout_s=2, max_tokens=50, reasoning_effort="high")
    await provider.chat_tools(messages=[], tools=[], **args)
    await provider.chat_text(system="System", user="User", **args)
    await provider.plan_tools(system="System", user="User", tools=[], **args)
    bodies = [json.loads(r.content) for r in rig.requests if r.url.path == "/v1/responses"]
    assert bodies[0]["include"] == ["reasoning.encrypted_content"]
    assert "prompt_cache_key" not in bodies[0]
    assert all(body["reasoning"] == {"effort": "high"} for body in bodies)
    assert [body.get("prompt_cache_key") for body in bodies[1:]] == ["raphael-text", "raphael-planner"]
    assert all("include" not in body for body in bodies[1:])


async def test_a_named_conversation_is_its_own_cache_key_and_session_as_codex_sends_them(rig):
    # Codex (core/src/client.rs, requests/headers.rs): ChatGPT derives cache affinity from the session-id header.
    await rig.sign_in()
    rig.auth.model_rows = [{"id": "chosen-model", "reasoning_efforts": ["low"]}]
    rig.responses = [sse([message("Text")])]
    await rig.registry.chatgpt.chat_tools(messages=[], tools=[], model="chosen-model", timeout_s=2, max_tokens=50,
                                          session="raphael-5-7", cache_ttl="1h")
    [request] = [r for r in rig.requests if r.url.path == "/v1/responses"]
    assert json.loads(request.content)["prompt_cache_key"] == "raphael-5-7"
    assert request.headers["session-id"] == "raphael-5-7"


@pytest.mark.parametrize("scope,kind", [(None, "auth_expired"), ("openid", "chatgpt_scope")])
async def test_missing_sign_in_and_scope_report_the_selected_model(rig, scope, kind):
    if scope is not None:
        rig.scope = scope
        await rig.sign_in()
    assert rig.client.available("@chatgpt:chosen-model")
    assert not rig.registry.available("@chatgpt:chosen-model")
    async def forbidden(*args):
        pytest.fail("Credential failure reached execution")
    turn = loop(rig, forbidden)
    outcome = await turn.run()
    with pytest.raises(AgentFailure) as error:
        turn.reply(outcome)
    assert error.value.kind == kind and error.value.model == "@chatgpt:chosen-model"
    assert not [r for r in rig.requests if r.url.host == "api.openai.com"]


async def chat_once(rig):
    return await rig.client.chat_tools(model="@chatgpt:chosen-model", messages=[], tools=[], timeout_s=2, max_tokens=50)


async def test_a_busy_service_is_asked_again_and_is_not_a_plan_that_cannot_be_checked(rig):
    await rig.sign_in()
    rig.responses = [httpx.Response(503, json={"detail": "secret-provider-text"})]
    with pytest.raises(OpenRouterError) as error:
        await chat_once(rig)
    failed = classify(error.value)
    assert failed.kind == "server" and failed.transient
    # The plan's own word that it cannot be checked is still that.
    rig.responses = [httpx.Response(503, json={"error": {"code": "subscription_sharing_usage_unavailable"}})]
    with pytest.raises(OpenRouterError) as error:
        await chat_once(rig)
    assert classify(error.value).kind == "chatgpt_unavailable"


def stream_error(packet):
    return httpx.Response(200, headers={"content-type": "text/event-stream"},
                          text="data: " + json.dumps(packet) + "\n\n")


@pytest.mark.parametrize("packet,kind", [
    ({"type": "error", "code": "server_error", "message": "secret-provider-text"}, "server"),
    ({"type": "error", "code": "rate_limit_exceeded", "message": "secret-provider-text"}, "rate_limit"),
    ({"type": "response.failed", "response": {"status": "failed", "error": {"code": "server_error", "message": "x"}}}, "server"),
    ({"type": "response.failed", "response": {"status": "failed", "error": {"code": "something_new", "message": "x"}}}, "server"),
    ({"type": "response.failed", "response": {"status": "failed"}}, "server"),
    ({"type": "response.failed", "response": {"status": "failed", "error": {"code": "invalid_prompt", "message": "x"}}}, "content_policy"),
    ({"type": "response.incomplete", "response": {"status": "incomplete", "incomplete_details": {"reason": "content_filter"}}}, "content_policy"),
    ({"type": "response.failed", "response": {"status": "failed", "error": {"code": "invalid_value", "message": "x"}}}, "invalid_request"),
    ({"type": "response.failed", "response": {"status": "failed", "error": {"code": "context_length_exceeded", "message": "x"}}}, "context_overflow"),
])
async def test_an_error_inside_the_stream_is_the_kind_it_is_and_not_a_call_to_update_raphael(rig, packet, kind):
    await rig.sign_in()
    rig.responses = [stream_error(packet)]
    with pytest.raises(OpenRouterError) as error:
        await chat_once(rig)
    failed = classify(error.value)
    assert failed.kind == kind and "secret-provider-text" not in failed.reason
    assert failed.transient == (kind in ("server", "rate_limit"))


async def test_a_stream_that_ends_early_and_cleanly_is_a_cut_connection_not_a_broken_tool(rig):
    await rig.sign_in()
    rig.responses = [httpx.Response(200, headers={"content-type": "text/event-stream"},
                                    text="data: " + json.dumps({"type": "response.output_text.delta", "delta": "Par"}) + "\n\n")]
    with pytest.raises(OpenRouterError) as error:
        await chat_once(rig)
    failed = classify(error.value)
    assert failed.kind == "network" and failed.transient


@pytest.mark.parametrize("status,body,kind,shape", [(503, {"detail": "secret-provider-text"}, "server", "detail"),
    (403, {"error": {"code": "subscription_sharing_user_not_eligible", "message": "secret-provider-text"}},
     "chatgpt_plan_unavailable", "error_object")])
async def test_rpc_errors_preserve_safe_protocol_metadata_and_credentials(rig, caplog, status, body, kind, shape):
    from raphael_core.protocol import RpcError

    await rig.sign_in()
    rig.model_error = (status, body)
    with pytest.raises(RpcError) as error:
        await rig.router.call("chatgpt.models", {})
    assert error.value.data["kind"] == kind and error.value.data["http_status"] == status
    assert error.value.data["body_shape"] == shape and error.value.data["request_id"] == "req_synthetic"
    assert "secret-provider-text" not in str(error.value) + caplog.text + json.dumps(error.value.data)
    assert (await rig.auth.status({}))["signed_in"]


def slow_sse(*parts):
    """A plan stream whose body arrives in parts; a number is a wait, in seconds, before the next part."""
    async def body():
        for part in parts:
            if isinstance(part, (int, float)):
                await asyncio.sleep(part)
            else:
                yield part
    return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=body())


def delta(text="Part."):
    return ("data: " + json.dumps({"type": "response.output_text.delta", "delta": text}) + "\n\n").encode()


def completed(*output):
    packet = {"type": "response.completed", "response": {"status": "completed", "model": "chosen-model", "output": list(output),
                                                           "usage": {"input_tokens": 10, "output_tokens": 3}}}
    return ("data: " + json.dumps(packet) + "\n\n").encode()


async def test_a_plan_model_that_thinks_in_silence_is_waited_for(rig):
    await rig.sign_in()
    rig.responses = [slow_sse(0.3, completed(message("Done.")))]
    turn = await rig.registry.chatgpt.chat_tools(model="chosen-model", messages=[], tools=[], timeout_s=2, max_tokens=50)
    assert turn.content == "Done."


async def test_a_plan_stream_that_has_begun_to_answer_and_goes_quiet_is_a_dead_connection(rig, monkeypatch):
    from raphael_core import retry_utils
    monkeypatch.setattr(retry_utils, "STREAM_STALL_S", 0.2)
    await rig.sign_in()
    rig.responses = [slow_sse(delta(), 5, completed(message("Late.")))]
    with pytest.raises(OpenRouterError) as error:
        await rig.registry.chatgpt.chat_tools(model="chosen-model", messages=[], tools=[], timeout_s=3, max_tokens=50)
    assert error.value.kind == "timeout" and classify(error.value).transient


async def test_a_plan_usage_limit_carries_when_it_resets_and_nothing_the_provider_wrote(rig, caplog):
    await rig.sign_in()
    rig.responses = [httpx.Response(429, json={"error": {"type": "usage_limit_reached", "message": "secret-provider-text",
                                                          "plan_type": "plus", "resets_in_seconds": 30995}})]
    with pytest.raises(OpenRouterError) as error:
        await rig.registry.chatgpt.chat_tools(model="chosen-model", messages=[], tools=[], timeout_s=2, max_tokens=50)
    failure = classify(error.value)
    assert (error.value.kind, failure.kind) == ("usage_limit", "usage_limit") and 30990 <= failure.retry_after <= 30995
    assert "secret-provider-text" not in str(error.value) + failure.reason + caplog.text


async def test_a_spent_plan_says_when_it_resets_and_how_to_let_raphael_use_credits(rig, caplog):
    await rig.sign_in()
    rig.responses = [httpx.Response(429, json={"error": {"type": "usage_limit_reached", "message": "secret-provider-text",
                                                          "resets_in_seconds": 3000}})]
    with pytest.raises(OpenRouterError) as error:
        await rig.registry.chatgpt.chat_tools(model="chosen-model", messages=[], tools=[], timeout_s=2, max_tokens=50)
    failure = classify(error.value)
    assert (failure.kind, failure.cause) == ("usage_limit", "plan_spent")
    english, chinese = failure.sentence("Diablo", "en"), failure.sentence("Diablo", "zh-TW")
    assert "resets in about 50 min" in english and "allow other apps to use credits in ChatGPT Settings > Usage" in english
    assert "Raphael's app limit there to 100%" in english and "Diablo" not in english
    assert "預計約 50 分鐘後重設" in chinese and "ChatGPT「設定 › 用量」允許應用程式使用點數" in chinese
    assert all(failure.sentence("Diablo", language) != english for language in ("zh-CN", "ko", "de", "tr"))
    assert "code=usage_limit_reached" in caplog.text and "secret-provider-text" not in caplog.text


async def test_a_spent_plan_inside_the_stream_names_no_reset_it_was_not_given(rig):
    await rig.sign_in()
    rig.responses = [sse(event="response.failed", code="usage_limit_reached")]
    with pytest.raises(OpenRouterError) as error:
        await rig.registry.chatgpt.chat_tools(model="chosen-model", messages=[], tools=[], timeout_s=2, max_tokens=50)
    failure = classify(error.value)
    assert (error.value.status, failure.cause, failure.resets_at) == (200, "plan_spent", None)
    assert failure.sentence("Diablo", "en").startswith("Your ChatGPT plan's usage is used up. To let Raphael")


async def test_a_plan_stop_from_chatgpt_names_both_limits_it_may_be_and_no_reset(rig, caplog):
    await rig.sign_in()
    rig.responses = [httpx.Response(429, json={"error": {"code": "subscription_sharing_usage_limit_exceeded",
                                                          "message": "secret-provider-text"}})]
    with pytest.raises(OpenRouterError) as error:
        await rig.registry.chatgpt.chat_tools(model="chosen-model", messages=[], tools=[], timeout_s=2, max_tokens=50)
    failure = classify(error.value)
    assert (failure.kind, failure.cause, failure.resets_at) == ("usage_limit", "shared_limit", None)
    english, chinese = failure.sentence("Diablo", "en"), failure.sentence("Diablo", "zh-TW")
    assert "the plan's usage is used up, or Raphael's app limit is reached" in english
    assert "ChatGPT Settings > Usage shows when it resets" in english and "resets in" not in english
    assert "可能是方案額度已用完，也可能是拉斐爾的應用程式上限已到" in chinese and "允許應用程式使用點數" in chinese
    assert "App 上限" not in chinese and "Diablo" not in english + chinese
    assert all(failure.sentence("Diablo", language) != english for language in ("zh-CN", "ja", "ko", "fr"))
    assert "code=subscription_sharing_usage_limit_exceeded" in caplog.text


def test_a_usage_limit_from_another_provider_keeps_its_own_sentence_and_a_limit_survives_the_wire():
    other = classify(OpenRouterError(429, "usage_limit", "Codex usage limit"), record=False)
    assert other.cause is None and other.sentence("Diablo", "en").startswith("Diablo has reached its usage limit")
    spent = OpenRouterError(429, "usage_limit", "ChatGPT request failed: usage_limit")
    spent.details = {"limit": "shared"}
    wired = classify(classify(spent, record=False).wire(), record=False)
    assert wired.cause == "shared_limit" and "Raphael's app limit is reached" in wired.sentence("Diablo", "en")
    assert classify({"kind": "rate_limit", "cause": "shared_limit"}, record=False).cause is None


async def test_a_plan_throttle_carries_the_wait_it_asks_for(rig):
    await rig.sign_in()
    rig.responses = [httpx.Response(429, json={"error": {"message": "x"}}, headers={"Retry-After": "30"})]
    with pytest.raises(OpenRouterError) as error:
        await rig.registry.chatgpt.chat_tools(model="chosen-model", messages=[], tools=[], timeout_s=2, max_tokens=50)
    failure = classify(error.value)
    assert failure.kind == "rate_limit" and failure.transient and 29 <= failure.retry_after <= 30


async def test_a_plan_conversation_that_does_not_fit_is_told_apart(rig):
    await rig.sign_in()
    rig.responses = [httpx.Response(400, json={"error": {"code": "context_length_exceeded", "message": "secret-provider-text"}})]
    with pytest.raises(OpenRouterError) as error:
        await rig.registry.chatgpt.chat_tools(model="chosen-model", messages=[], tools=[], timeout_s=2, max_tokens=50)
    assert error.value.kind == "context_overflow"


async def test_reasoning_items_and_reasoning_written_into_the_answer_are_not_the_reply(rig):
    """The stream is scripted: nothing here has met the real API."""
    await rig.sign_in()
    thought = "I should check the price before answering."
    summary = {"type": "reasoning", "id": "rs", "summary": [{"type": "summary_text", "text": thought}], "encrypted_content": "enc"}
    rig.responses = [sse([summary, message(f"<think>{thought}</think>AAPL is 190.")]), sse([summary, message(f"<think>{thought}")])]
    thoughts = []

    async def execute(call_id, name, arguments):
        raise AssertionError("no tool was called")
    first = loop(rig, execute)
    first.thinking = thoughts.append
    outcome = await first.run()
    assert first.reply(outcome).text == "AAPL is 190." and thoughts == [thought]
    second = loop(rig, execute)
    outcome = await second.run()
    with pytest.raises(AgentFailure) as failure:
        second.reply(outcome)
    assert failure.value.kind == "no_answer"


async def test_chatgpts_models_are_listed_from_the_last_reading_until_they_are_read_again(rig):
    # Signed in and read once, then a new run: the list in memory is empty, the kept one answers at once.
    await rig.router.call("chatgpt.sign_in", {"timeout_s": 2})
    await rig.router.call("chatgpt.models", {})
    rig.auth.model_rows = []
    assert [entry.id for entry in rig.registry.catalog_entries()] == ["@chatgpt:chosen-model"]
    await rig.router.call("chatgpt.sign_out", {})
    assert rig.registry.catalog_entries() == []
