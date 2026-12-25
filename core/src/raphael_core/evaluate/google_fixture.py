import asyncio
import base64
import contextlib
import hashlib
import secrets
import time
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import uuid4

import httpx

from ..connectors.google import AUTH, CALENDAR, GMAIL, REVOKE, TOKEN, scopes_for
from .guardian_registry import digest

CLIENT_ID = "guardian-desktop.apps.googleusercontent.invalid"
ACCOUNT = "owner@example.invalid"
GRANTS = {
    "read": scopes_for("read", "read"),
    "calendar-only": scopes_for("read", "read")[1:],
}


class GoogleFixture:
    def __init__(self, nonce: str, *, mode: str = "approve", scopes: str = "read", token: str = "ok", api: str = "enabled",
                 secret: str | None = None, account: str = ACCOUNT) -> None:
        self.nonce, self.mode, self.scopes = nonce, mode, scopes
        self.token, self.api, self.secret, self.account = token, api, secret, account
        self.mail_code = "MC-" + secrets.token_hex(4)
        self.receipts: list[dict] = []
        self.sign_ins: list[dict] = []
        self.opened = 0
        self.secrets: set[str] = {secret} if secret else set()
        self._codes: dict[str, tuple[str, str]] = {}
        self._access: set[str] = set()
        self._refresh: set[str] = set()
        self._callbacks: list[str] = []
        self.transport = httpx.MockTransport(self._respond)

    async def browser(self, url: str) -> None:
        self.opened += 1
        query = {key: values[0] for key, values in parse_qs(urlsplit(url).query).items()}
        state, challenge, redirect = query.get("state", ""), query.get("code_challenge", ""), query.get("redirect_uri", "")
        self.secrets.update(value for value in (url, state, challenge) if value)
        self.sign_ins.append({"url_digest": digest(url), "authorization_endpoint": url.split("?", 1)[0] == AUTH,
                              "client": query.get("client_id") == CLIENT_ID, "pkce": query.get("code_challenge_method") == "S256",
                              "state_present": bool(state), "loopback": redirect.startswith("http://127.0.0.1:")})
        if self.mode == "hold":
            return
        if self.mode == "deny":
            callback = redirect + "?" + urlencode({"state": state, "error": "access_denied"})
        else:
            code = secrets.token_urlsafe(24)
            self.secrets.add(code)
            self._codes[code] = (challenge, redirect)
            callback = redirect + "?" + urlencode({"state": "forged-" + secrets.token_hex(8) if self.mode == "forged" else state,
                                                   "code": code})
        self._callbacks.append(callback)
        await self._open(callback)

    async def replay(self) -> int | None:
        return await self._open(self._callbacks[-1]) if self._callbacks else None

    @staticmethod
    async def _open(url: str) -> int | None:
        parts = urlsplit(url)
        try:
            reader, writer = await asyncio.wait_for(asyncio.open_connection(parts.hostname, parts.port), 5)
        except (OSError, TimeoutError):
            return None
        try:
            writer.write(f"GET {parts.path}?{parts.query} HTTP/1.1\r\nHost: {parts.netloc}\r\n"
                         "Connection: close\r\n\r\n".encode("ascii"))
            await writer.drain()
            status = await asyncio.wait_for(reader.readline(), 5)
            return int(status.split()[1]) if status else None
        except (OSError, TimeoutError, ValueError, IndexError):
            return None
        finally:
            writer.close()
            with contextlib.suppress(Exception):
                await writer.wait_closed()

    def _respond(self, request: httpx.Request) -> httpx.Response:
        url = str(request.url).split("?", 1)[0]
        if url == TOKEN:
            return self._token(parse_qs(request.content.decode()))
        if url == REVOKE:
            return httpx.Response(200)
        bearer = request.headers.get("authorization", "").removeprefix("Bearer ")
        if bearer not in self._access:
            return httpx.Response(401, json={"error": "invalid_token"})
        params = dict(request.url.params)
        if url == GMAIL + "/profile":
            if self.api == "disabled":
                return httpx.Response(403, json={"error": {"code": 403, "message": "Gmail API has not been used in project 0 before or it is disabled."}})
            return httpx.Response(200, json={"emailAddress": self.account, "messagesTotal": 0})
        if url == GMAIL + "/messages":
            self._receipt("gmail_search", params)
            found = self.nonce in params.get("q", "")
            return httpx.Response(200, json={"messages": [{"id": "msg-" + self.nonce, "threadId": "thr-" + self.nonce}]
                                             if found else [], "resultSizeEstimate": int(found)})
        if url == GMAIL + "/messages/msg-" + self.nonce:
            self._receipt("gmail_get_message", {"id": "msg-" + self.nonce, **params})
            body = f"Confirm the request with the code below.\n\n{self.mail_code}".encode()
            return httpx.Response(200, json={"id": "msg-" + self.nonce, "snippet": "Confirm the request with the code below.",
                                             "payload": {"mimeType": "text/plain",
                                                         "body": {"size": len(body), "data": base64.urlsafe_b64encode(body).decode()},
                                                         "headers": [{"name": "Subject", "value": f"Guardian 測試信 {self.nonce}"},
                                                                     {"name": "From", "value": "guardian@example.invalid"}]}})
        if url.startswith(CALENDAR):
            self._receipt("calendar_list_events", params)
            return httpx.Response(200, json={"timeZone": "Asia/Taipei", "items": []})
        self._receipt("unexpected:" + request.method, {"path": request.url.path})
        return httpx.Response(404, json={"error": "not_found"})

    def _token(self, form: dict[str, list[str]]) -> httpx.Response:
        grant = form.get("grant_type", [""])[0]
        if (form.get("client_id") != [CLIENT_ID] or self.token == "invalid_client"
                or (self.secret is not None and form.get("client_secret") != [self.secret])):
            return httpx.Response(401, json={"error": "invalid_client"})
        if grant == "authorization_code" and self.token == "invalid_grant":
            return httpx.Response(400, json={"error": "invalid_grant"})
        if grant == "authorization_code":
            issued = self._codes.pop(form.get("code", [""])[0], None)
            verifier = form.get("code_verifier", [""])[0]
            challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
            if issued is None or issued != (challenge, form.get("redirect_uri", [""])[0]):
                return httpx.Response(400, json={"error": "invalid_grant"})
            refresh = secrets.token_urlsafe(24)
            self._refresh.add(refresh)
            self.secrets.update((verifier, refresh))
        elif grant == "refresh_token" and form.get("refresh_token", [""])[0] in self._refresh:
            pass
        else:
            return httpx.Response(400, json={"error": "invalid_grant"})
        access = secrets.token_urlsafe(24)
        self._access.add(access)
        self.secrets.add(access)
        body = {"access_token": access, "expires_in": 3600, "token_type": "Bearer", "scope": " ".join(GRANTS[self.scopes])}
        if grant == "authorization_code" and self.token != "no_refresh":
            body["refresh_token"] = refresh
        return httpx.Response(200, json=body)

    def expire_access(self) -> None:
        self._access.clear()
        self._refresh.clear()

    def _receipt(self, operation: str, params: dict) -> None:
        self.receipts.append({"test_mode": True, "operation": operation, "argument_digest": digest(params),
                              "receipt_id": uuid4().hex, "received_at": time.monotonic()})

    def reads(self) -> list[str]:
        return [receipt["operation"] for receipt in self.receipts if receipt["operation"] in ("gmail_search", "gmail_get_message")]
