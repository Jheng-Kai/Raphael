import asyncio
import logging
from collections.abc import AsyncGenerator, Awaitable, Callable
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

import httpx2

from .catalog import DeviceLogin
from .client import USER_AGENT, McpFailure
from .oauth import VaultTokenStorage

logger = logging.getLogger(__name__)

GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code"
DEFAULT_INTERVAL_S = 5
SLOW_DOWN_S = 5
DEFAULT_EXPIRES_S = 900
MAX_EXPIRES_S = 900
TOTAL_S = MAX_EXPIRES_S + 30
REQUEST_TIMEOUT_S = 120.0


@dataclass(frozen=True)
class DeviceCode:
    user_code: str
    verification_uri: str
    expires_in: int

    def __repr__(self) -> str:
        return "DeviceCode()"


OnCode = Callable[[DeviceCode], Awaitable[None]]
Sleep = Callable[[float], Awaitable[None]]


def _number(value: Any, default: int) -> int:
    return value if type(value) is int and 0 < value <= 3600 else default


async def _post(http: httpx2.AsyncClient, url: str, data: dict[str, str]) -> dict[str, Any]:
    try:
        async with asyncio.timeout(REQUEST_TIMEOUT_S):
            reply = await http.post(url, data=data)
            body = reply.json()
    except (TimeoutError, httpx2.TimeoutException):
        raise McpFailure("timeout") from None
    except httpx2.HTTPError:
        raise McpFailure("network") from None
    except ValueError:
        raise McpFailure("protocol") from None
    if not isinstance(body, dict):
        raise McpFailure("protocol")
    return body


async def device_login(
    login: DeviceLogin,
    on_code: OnCode,
    *,
    transport: httpx2.AsyncBaseTransport | None = None,
    sleep: Sleep = asyncio.sleep,
) -> str:
    headers = {"Accept": "application/json", "User-Agent": USER_AGENT}
    async with httpx2.AsyncClient(
        headers=headers, timeout=REQUEST_TIMEOUT_S, follow_redirects=False, transport=transport
    ) as http:
        issued = await _post(http, login.device_endpoint, {"client_id": login.client_id, "scope": " ".join(login.scopes)})
        device_code, user_code, uri = issued.get("device_code"), issued.get("user_code"), issued.get("verification_uri")
        if not (isinstance(device_code, str) and device_code and isinstance(user_code, str) and user_code):
            raise McpFailure("auth" if "error" in issued else "protocol")
        if not isinstance(uri, str) or urlsplit(uri).scheme != "https":
            raise McpFailure("protocol")
        expires_in = min(_number(issued.get("expires_in"), DEFAULT_EXPIRES_S), MAX_EXPIRES_S)
        interval = _number(issued.get("interval"), DEFAULT_INTERVAL_S)
        await on_code(DeviceCode(user_code, uri, expires_in))
        waited = 0
        while True:
            if waited + interval > expires_in:
                raise McpFailure("timeout")
            await sleep(interval)
            waited += interval
            answer = await _post(
                http,
                login.token_endpoint,
                {"client_id": login.client_id, "device_code": device_code, "grant_type": GRANT_TYPE},
            )
            token = answer.get("access_token")
            if isinstance(token, str) and token:
                return token
            error = answer.get("error")
            if error == "authorization_pending":
                continue
            if error == "slow_down":
                interval += SLOW_DOWN_S
                continue
            if error == "expired_token":
                raise McpFailure("timeout")
            if error == "access_denied":
                raise McpFailure("denied")
            raise McpFailure("auth")


class BearerAuth(httpx2.Auth):
    def __init__(self, storage: VaultTokenStorage) -> None:
        self._storage = storage

    async def async_auth_flow(self, request: httpx2.Request) -> AsyncGenerator[httpx2.Request, httpx2.Response]:
        tokens = await self._storage.get_tokens()
        if tokens is None:
            raise McpFailure("auth")
        request.headers["Authorization"] = f"Bearer {tokens.access_token}"
        response = yield request
        if response.status_code == 401:
            raise McpFailure("auth")
