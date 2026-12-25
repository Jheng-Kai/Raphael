import asyncio
import json
import re
import time
from urllib.parse import parse_qs, urlsplit

import pytest

from raphael_core.integrations.pool import McpPool
from raphael_core.integrations.vault import load_long, secret_name, store_long

from .fake_oauth import FakeService
from .test_toolsets import store  # noqa: F401

HOUR_S = 3600


class Service(FakeService):
    token_path = "/token"
    reuse_ends_the_grant = False

    def __init__(self):
        super().__init__(access_ttl=HOUR_S)
        self.token_requests = []
        self.discoveries = 0
        self.disconnect = None
        self.issuer = None
        self.forbidden = False
        self.refused = 0
        self.spent = set()
        self.together = None

    def handle(self, method, target, headers, body):
        path = urlsplit(target).path
        if path == "/mcp" and self.forbidden and method == "POST":
            return "403 Forbidden", {"WWW-Authenticate": 'Bearer error="insufficient_scope"'}, b""
        form = {}
        if method == "POST" and path.endswith("/token"):
            self.token_requests.append(path)
            if path != self.token_path:
                return "404 Not Found", {}, b""
            target = "/token"
            form = {key: values[0] for key, values in parse_qs(body.decode()).items()}
        status, extra, payload = super().handle(method, target, headers, body)
        if form.get("grant_type") == "refresh_token":
            if status.startswith("400"):
                self.refused += 1
                if self.reuse_ends_the_grant and form["refresh_token"] in self.spent:
                    self.access.clear()
                    self.refresh.clear()
            else:
                self.spent.add(form["refresh_token"])
        if path.startswith("/.well-known/oauth-authorization-server"):
            self.discoveries += 1
            payload = {**payload, "issuer": self.issuer or self.base, "token_endpoint": self.base + self.token_path}
        return status, extra, payload

    async def _serve(self, reader, writer):
        try:
            head = await reader.readuntil(b"\r\n\r\n")
            length = re.search(rb"content-length: (\d+)", head, re.IGNORECASE)
            body = await reader.readexactly(int(length[1]) if length else 0)
        except (asyncio.IncompleteReadError, ConnectionError):
            writer.close()
            return
        if self.disconnect and head.startswith(f"GET {self.disconnect} ".encode()):
            writer.close()
            return
        if self.together is not None and head.startswith(b"POST /token "):
            await self.together()
        whole = asyncio.StreamReader()
        whole.feed_data(head + body)
        whole.feed_eof()
        await super()._serve(whole, writer)

    def answer_refreshes_once_two_are_waiting(self):
        waiting, second = [0], asyncio.Event()

        async def together():
            waiting[0] += 1
            if waiting[0] == 2:
                second.set()
            try:
                await asyncio.wait_for(second.wait(), 2)
            except TimeoutError:
                pass

        self.together = together


@pytest.fixture
async def fake():
    fake = Service()
    await fake.start()
    yield fake
    await fake.close()


@pytest.fixture
def without_metadata(fake, monkeypatch):
    replies = {}
    handle = fake.handle

    def respond(method, target, headers, body):
        path = urlsplit(target).path
        if "/.well-known/" in path:
            status, data = replies.get(path, ("404 Not Found", b""))
            return status, {"Content-Type": "application/json"}, data
        return handle(method, target, headers, body)

    monkeypatch.setattr(fake, "handle", respond)
    return replies


@pytest.fixture
def hour_passes(fake, monkeypatch):
    clock = [time.time()]
    monkeypatch.setattr(time, "time", lambda: clock[0])

    def passes():
        clock[0] += HOUR_S + 60
        fake.expire_access_tokens()

    return passes


@pytest.fixture
async def pools():
    made = [McpPool(), McpPool()]
    yield made
    for pool in made:
        await pool.aclose()


async def signed_in(store):
    done = await store.router.call("integrations.connect", {"catalog_id": "notion"})
    assert done["connected"] is True
    return done["server"]["id"]


async def error_of(store, server_id):
    groups = (await store.router.call("toolsets.list"))["groups"]
    return next(group["error"] for group in groups if group["id"] == server_id)


async def search(store, server_id, **options):
    return await store.call(f"mcp:{server_id}/search", {"q": "x"}, approver="auto", **options)


async def an_hour_after_the_sign_in(store, fake, hour_passes):
    server_id = await signed_in(store)
    assert (await search(store, server_id)).ok
    fake.token_requests.clear()
    hour_passes()
    result = await search(store, server_id)
    return result, await error_of(store, server_id)


async def test_a_service_whose_token_address_is_the_default_stays_signed_in(store, fake, hour_passes):
    result, error = await an_hour_after_the_sign_in(store, fake, hour_passes)
    assert fake.token_requests == ["/token"]
    assert result.ok and error is None and fake.authorizations == 1


async def test_a_service_without_metadata_renews_at_its_own_origin(store, fake, without_metadata, hour_passes):
    result, error = await an_hour_after_the_sign_in(store, fake, hour_passes)
    assert result.ok and error is None
    assert fake.token_requests == ["/token"] and fake.refreshes == 1 and fake.authorizations == 1


@pytest.mark.parametrize("source", ["client", "resource", "resource_with_origin_client"])
async def test_another_issuer_rules_out_the_default_token_address(store, fake, without_metadata, hour_passes, source):
    server_id = await signed_in(store)
    fake.token_requests.clear()
    hour_passes()
    other = fake.base + "/tenant"
    name = secret_name(server_id, "oauth", "client")
    client = load_long(store.vault, name)
    if source != "resource":
        issuer = other if source == "client" else fake.base
        store_long(store.vault, name, json.dumps({**json.loads(client), "issuer": issuer}))
    if source != "client":
        without_metadata["/.well-known/oauth-protected-resource"] = (
            "200 OK", {"resource": fake.url, "authorization_servers": [other]})
    assert not (await search(store, server_id)).ok
    assert fake.token_requests == []
    if source == "client":
        store_long(store.vault, name, client)
    without_metadata.clear()
    assert (await search(store, server_id)).ok
    assert fake.token_requests == ["/token"] and fake.authorizations == 1


@pytest.mark.parametrize("document", ["oauth-protected-resource/mcp", "oauth-authorization-server"])
@pytest.mark.parametrize("status", ["503 Service Unavailable", "429 Too Many Requests", "200 OK", None])
async def test_failed_discovery_cannot_trigger_the_default_token_address(
        store, fake, without_metadata, hour_passes, document, status):
    server_id = await signed_in(store)
    fake.token_requests.clear()
    hour_passes()
    if status is None:
        fake.disconnect = "/.well-known/" + document
    else:
        without_metadata["/.well-known/" + document] = (status, b"invalid")
    failed = await search(store, server_id)
    assert not failed.ok and fake.token_requests == []
    assert failed.kind == ("protocol" if status == "200 OK" else "network")
    fake.disconnect = None
    without_metadata.clear()
    assert (await search(store, server_id)).ok
    assert fake.token_requests == ["/token"] and fake.authorizations == 1


async def test_a_service_that_names_its_own_token_address_stays_signed_in(store, fake, hour_passes):
    fake.token_path = "/oauth/token"
    result, error = await an_hour_after_the_sign_in(store, fake, hour_passes)
    assert result.ok, f"the call ended in {result.kind}, the app shows {error}, the refresh went to {fake.token_requests}"
    assert error is None and fake.token_requests == ["/oauth/token"] and fake.authorizations == 1
    assert fake.discoveries == 1


async def test_two_tasks_one_after_the_other_share_one_refresh(store, fake, hour_passes, pools):
    server_id = await signed_in(store)
    hour_passes()
    results = [await search(store, server_id, pool=pool) for pool in pools]
    assert all(result.ok for result in results)
    assert fake.refreshes == 1 and fake.refused == 0 and await error_of(store, server_id) is None


async def test_two_tasks_that_start_together_after_the_token_ran_out_both_work(store, fake, hour_passes, pools):
    server_id = await signed_in(store)
    hour_passes()
    fake.answer_refreshes_once_two_are_waiting()
    results = await asyncio.gather(*(search(store, server_id, pool=pool) for pool in pools))
    told = [result.kind or "ok" for result in results]
    assert all(result.ok for result in results), f"the tasks were told {told}; {fake.refused} refresh refused"
    assert fake.refreshes == 1 and fake.refused == 0


async def test_a_long_task_does_not_end_the_sign_in_another_task_renewed(store, fake, hour_passes, pools):
    fake.reuse_ends_the_grant = True
    server_id = await signed_in(store)
    long_task, other_task = pools
    assert (await search(store, server_id, pool=long_task)).ok
    hour_passes()
    assert (await search(store, server_id, pool=other_task)).ok
    during = await search(store, server_id, pool=long_task)
    after = await search(store, server_id)
    error = await error_of(store, server_id)
    assert during.ok and after.ok and fake.refreshes == 1 and fake.refused == 0 and error is None, (
        f"the long task was told {during.kind}, the next call {after.kind}, the app shows {error}; {fake.refused} refresh refused")


def old_sign_in(store, server_id):
    name = secret_name(server_id, "oauth", "tokens")
    saved = json.loads(load_long(store.vault, name))
    store_long(store.vault, name, json.dumps({field: saved[field] for field in ("token", "expires_at")}))


@pytest.mark.parametrize("bound", [True, False])
async def test_an_older_sign_in_discovers_the_token_endpoint_once(store, fake, hour_passes, bound):
    fake.token_path = "/oauth/token"
    server_id = await signed_in(store)
    old_sign_in(store, server_id)
    if not bound:
        name = secret_name(server_id, "oauth", "client")
        client = json.loads(load_long(store.vault, name))
        client.pop("issuer", None)
        store_long(store.vault, name, json.dumps(client))
    fake.token_requests.clear()
    fake.discoveries = 0
    for _ in range(2):
        hour_passes()
        assert (await search(store, server_id)).ok
    assert fake.discoveries == 1 and fake.token_requests == ["/oauth/token"] * 2
    assert fake.authorizations == 1


async def test_a_different_issuer_cannot_receive_an_older_sign_ins_refresh_token(store, fake, hour_passes):
    server_id = await signed_in(store)
    old_sign_in(store, server_id)
    fake.issuer = fake.base + "/other"
    fake.token_requests.clear()
    hour_passes()
    assert not (await search(store, server_id)).ok
    assert fake.token_requests == []


async def test_a_token_rejected_before_its_deadline_can_be_renewed(store, fake):
    server_id = await signed_in(store)
    fake.expire_access_tokens()
    assert (await search(store, server_id)).ok
    assert fake.refreshes == 1 and fake.authorizations == 1


async def test_a_forbidden_operation_does_not_start_another_sign_in(store, fake):
    server_id = await signed_in(store)
    fake.forbidden = True
    result = await search(store, server_id)
    assert not result.ok and result.kind == "denied"
    fake.forbidden = False
    assert (await search(store, server_id)).ok
    assert fake.authorizations == 1 and fake.refreshes == 0
