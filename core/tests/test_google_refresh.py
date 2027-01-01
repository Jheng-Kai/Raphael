import httpx
import pytest

from raphael_core.agent.plugins import tool_key
from raphael_core.connectors.google import scopes_for
from test_connectors import setup_service

EVENT = {"calendarId": "team@example.com", "summary": "Lunch",
         "start": {"date": "2026-12-23"}, "end": {"date": "2026-12-24"}}
NOT_A_WRITER = {"error": {"code": 403, "message": "You need to have writer access to this calendar.",
                          "errors": [{"domain": "calendar", "reason": "requiredAccessLevel"}]}}


class Google:
    def __init__(self):
        self.issued = 0
        self.calendar_calls = 0
        self.scope = scopes_for("write", "write")
        self.refresh_error = None
        self.good = ""
        self.calendar_answer = httpx.Response(200, json={"id": "event"})

    def __call__(self, request):
        if request.url.path == "/token":
            self.issued += 1
            if self.refresh_error:
                return self.refresh_error
            self.good = f"access-{self.issued}"
            return httpx.Response(200, json={"access_token": self.good, "expires_in": 3600,
                                             "scope": " ".join(self.scope)})
        if "/calendar/" in request.url.path:
            self.calendar_calls += 1
        if request.headers["authorization"] != f"Bearer {self.good}":
            return httpx.Response(401, json={"error": {"code": 401, "message": "Invalid Credentials"}})
        if "/calendar/" in request.url.path:
            return self.calendar_answer
        return httpx.Response(200, json={"messages": [{"id": "m1"}]})

    def hours_go_by(self):
        self.good = ""


@pytest.fixture
async def rig(tmp_path, conn, monkeypatch):
    import time

    clock = [time.time()]
    monkeypatch.setattr(time, "time", lambda: clock[0])
    google = Google()
    router, service, hub, vault = setup_service(tmp_path, conn, google)
    await router.call("connectors.google.configure", {"client_id": "desktop"})
    entry = service.store.connectors["google"]
    entry.status, entry.granted_scopes = "ACTIVE", scopes_for("write", "write")
    vault.set("connectors:google:refresh_token", "refresh-good")
    await service.sync_google()

    async def call(tool, arguments, approver="auto"):
        return await hub.call(tool_key("connectors_google", tool), arguments, approver=approver)

    assert (await call("gmail_search", {"q": "invoice"})).ok
    return google, entry, clock, call


async def test_elapsed_time_during_sleep_counts_towards_token_expiry(rig):
    google, entry, clock, call = rig
    clock[0] += 3700
    result = await call("gmail_search", {"q": "invoice"})
    assert result.ok and google.issued == 2 and entry.status == "ACTIVE"


async def test_a_rejected_access_token_is_renewed_once_and_mail_is_read(rig):
    google, entry, clock, call = rig
    google.hours_go_by()
    result = await call("gmail_search", {"q": "invoice"})
    assert entry.status == "ACTIVE", f"Google shows {entry.status} although its sign-in is good; tokens asked for: {google.issued}"
    assert result.ok and google.issued == 2


async def test_a_calendar_that_does_not_exist_fails_alone(rig):
    google, entry, clock, call = rig
    google.calendar_answer = httpx.Response(404, json={"error": {"code": 404, "message": "Not Found"}})
    assert not (await call("calendar_create_event", EVENT, "user")).ok
    assert entry.status == "ACTIVE" and (await call("gmail_search", {"q": "invoice"})).ok


async def test_a_calendar_the_owner_may_only_read_does_not_end_the_google_sign_in(rig):
    google, entry, clock, call = rig
    google.calendar_answer = httpx.Response(403, json=NOT_A_WRITER)
    assert not (await call("calendar_create_event", EVENT, "user")).ok
    mail = await call("gmail_search", {"q": "invoice"})
    assert entry.status == "ACTIVE", f"Google shows {entry.status}; reading mail now ends in {mail.kind}"
    assert mail.ok and google.issued == 1 and google.calendar_calls == 1


async def test_a_second_unauthorized_response_ends_the_call_without_a_third_attempt(rig):
    google, entry, _, call = rig
    google.calendar_answer = httpx.Response(401, json={"error": "invalid_token"})
    assert not (await call("calendar_create_event", EVENT, "user")).ok
    assert google.calendar_calls == 2 and google.issued == 2
    assert entry.status == "ACTIVE" and (await call("gmail_search", {})).ok


async def test_a_renewal_with_less_access_cannot_repeat_a_write(rig):
    google, entry, _, call = rig
    google.hours_go_by()
    google.scope = scopes_for("write", "read")
    assert not (await call("calendar_create_event", EVENT, "user")).ok
    assert google.calendar_calls == 1 and entry.granted_scopes == google.scope
    assert entry.status == "ACTIVE" and (await call("gmail_search", {})).ok


@pytest.mark.parametrize("status,error,connection", [(400, "invalid_grant", "EXPIRED"), (503, "unavailable", "ACTIVE")])
async def test_only_a_lost_grant_requires_a_new_google_sign_in(rig, status, error, connection):
    google, entry, _, call = rig
    google.hours_go_by()
    google.refresh_error = httpx.Response(status, json={"error": error})
    assert not (await call("gmail_search", {})).ok
    assert google.issued == 2 and entry.status == connection
