# Adapted from milind-soni/OpenMausBot (Apache-2.0).

import asyncio
import base64
import contextlib
import json
import logging
import os
import sys
import weakref
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any

from .. import __version__
from ..failures import redact_literals, redact_text_fields
from .config import ServerConfig, ToolRecord, tool_record
from ..worker.fit import fit
from .vault import SecretVault, secret_name, server_secret_name

if TYPE_CHECKING:
    from .pool import McpPool

logger = logging.getLogger(__name__)

for _sdk_logger in ("mcp", "httpx2", "httpcore2"):
    logging.getLogger(_sdk_logger).setLevel(logging.CRITICAL)

USER_AGENT = f"Raphael/{__version__} ({'macOS' if sys.platform == 'darwin' else 'Windows'})"

REFRESH_TOTAL_S = 120.0
CALL_TOTAL_S = 600.0
LOGIN_TIMEOUT_S = 300.0
MAX_RESULT_CHARS = 50_000
MAX_TOOLS = 200
MAX_PAGES = 10

APP_TOOL_CALL = ContextVar("raphael_app_tool_call", default=False)
TOOL_DISPATCH: ContextVar[Callable[[], None] | None] = ContextVar("mcp_tool_dispatch", default=None)


@dataclass
class McpDispatchState:
    sent: bool | None = None

    def track(self):
        if self.sent is None:
            self.sent = False


MCP_DISPATCH_STATE: ContextVar[McpDispatchState | None] = ContextVar("mcp_dispatch_state", default=None)


KINDS = (
    "not_found",
    "bad_arguments",
    "timeout",
    "auth",
    "network",
    "protocol",
    "missing_secret",
    "denied",
    "gone",
    "tool_not_visible",
    "cancelled",
    "error",
)


class McpFailure(Exception):
    def __init__(self, kind: str, *, dispatched: bool | None = None) -> None:
        super().__init__(kind)
        self.kind = kind if kind in KINDS else "error"
        self.dispatched = dispatched


@dataclass
class Secrets:
    env: dict[str, str] = field(default_factory=dict)
    headers: dict[str, str] = field(default_factory=dict)
    oauth: Any = None

    def __repr__(self) -> str:
        return f"Secrets(env={sorted(self.env)}, headers={sorted(self.headers)})"


@dataclass
class CallOutcome:
    text: str
    is_error: bool
    truncated: bool = False
    fresh: ToolRecord | None = None
    listed: list[ToolRecord] | None = None
    page: dict | None = None
    mcp_result: dict | None = None
    kind: str | None = None
    context_limit: int | None = None


@dataclass
class LoginResult:
    tools: list[ToolRecord]
    revocation_url: str = ""


Opener = Callable[[ServerConfig, Secrets], AbstractAsyncContextManager[Any]]


def _import_sdk() -> None:
    import httpx2  # noqa: F401
    import mcp  # noqa: F401
    import mcp.client.auth.oauth2  # noqa: F401
    import mcp.client.stdio  # noqa: F401
    import mcp.client.streamable_http  # noqa: F401


async def load_sdk() -> None:
    await asyncio.to_thread(_import_sdk)


def dispatch_trace(on_dispatch):
    async def trace(event, _info):
        if event.endswith(".send_request_body.started"):
            on_dispatch()

    return trace


async def _trace_tool_request(request):
    on_dispatch = TOOL_DISPATCH.get()
    if on_dispatch is not None and request.method == "POST" and request.headers.get("content-type", "").startswith("application/json"):
        try:
            data = json.loads(request.content)
            if isinstance(data, dict) and data.get("method") == "tools/call":
                request.extensions["trace"] = dispatch_trace(on_dispatch)
        except Exception as error:
            logger.debug("Could not trace an MCP request: %s", type(error).__name__)


class _StdioWriter:
    def __init__(self, stream):
        self._stream = stream

    async def send(self, message):
        sent = TOOL_DISPATCH.get() if getattr(message.message, "method", None) == "tools/call" else None
        try:
            await self._stream.send(message)
        except asyncio.CancelledError:
            if sent is not None:
                sent()
            raise
        if sent is not None:
            sent()

    async def aclose(self):
        await self._stream.aclose()

    async def __aenter__(self):
        await self._stream.__aenter__()
        return self

    async def __aexit__(self, *exc):
        return await self._stream.__aexit__(*exc)


@asynccontextmanager
async def _tracked_stdio(transport):
    async with transport as (reader, writer):
        yield reader, _StdioWriter(writer)


async def call_on_transport(client, tool, arguments, metadata, on_dispatch):
    token = TOOL_DISPATCH.set(on_dispatch)
    try:
        if on_dispatch is not None and not getattr(client, "tracks_tool_dispatch", False):
            on_dispatch()
        return await client.call_tool(tool, arguments, **metadata)
    finally:
        TOOL_DISPATCH.reset(token)


def with_user_agent(headers: dict[str, str]) -> dict[str, str]:
    if any(name.lower() == "user-agent" for name in headers):
        return dict(headers)
    return {**headers, "User-Agent": USER_AGENT}


@asynccontextmanager
async def open_client(server: ServerConfig, secrets: Secrets) -> Any:
    from mcp import Client

    if server.transport == "stdio":
        from mcp.client.stdio import StdioServerParameters, stdio_client

        params = StdioServerParameters(
            command=server.command,
            args=list(server.args),
            env=dict(secrets.env) or None,
            cwd=Path.home(),
        )
        with open(os.devnull, "w", encoding="utf-8") as quiet:
            try:
                async with Client(_tracked_stdio(stdio_client(params, errlog=quiet))) as client:
                    client.tracks_tool_dispatch = True
                    yield client
            finally:
                if sys.platform == "win32":
                    for _ in range(200):
                        await asyncio.sleep(0)
        return

    import httpx2
    from mcp.client.streamable_http import streamable_http_client

    timeout = httpx2.Timeout(REFRESH_TOTAL_S, read=CALL_TOTAL_S)
    async with contextlib.AsyncExitStack() as stack:
        if server.auth == "device" and secrets.oauth:
            from .device import BearerAuth

            auth: Any = BearerAuth(secrets.oauth.storage)
        elif secrets.oauth:
            auth = await stack.enter_async_context(secrets.oauth.auth(server.url))
        else:
            auth = None
        http = await stack.enter_async_context(
            httpx2.AsyncClient(headers=with_user_agent(secrets.headers), timeout=timeout, auth=auth,
                               event_hooks={"request": [_trace_tool_request]})
        )
        async with Client(streamable_http_client(server.url, http_client=http)) as client:
            client.tracks_tool_dispatch = True
            yield client


def _leaves(error: BaseException) -> list[BaseException]:
    if isinstance(error, BaseExceptionGroup):
        return [leaf for inner in error.exceptions for leaf in _leaves(inner)]
    return [error]


def failure_kind(error: BaseException) -> str:
    for leaf in _leaves(error):
        if isinstance(leaf, McpFailure):
            return leaf.kind
        if isinstance(leaf, TimeoutError):
            return "timeout"
        if isinstance(leaf, FileNotFoundError | NotADirectoryError | PermissionError):
            return "not_found"
        if getattr(leaf, "winerror", None) == 193:
            return "not_found"
        module = type(leaf).__module__
        if module.startswith("httpx2") or module.startswith("httpcore"):
            status = getattr(getattr(leaf, "response", None), "status_code", None)
            if status in (401, 403):
                return "auth"
            return "timeout" if "Timeout" in type(leaf).__name__ else "network"
        if module.startswith(("mcp", "pydantic", "anyio")):
            if module.startswith("mcp"):
                code = getattr(leaf, "code", None)
                if code == -32602:
                    return "bad_arguments"
                if code == -32601:
                    return "not_found"
            return "protocol"
    return "error"


def _failure(what: str, error: BaseException) -> McpFailure:
    own = next((leaf for leaf in _leaves(error) if isinstance(leaf, McpFailure)), None)
    if own is not None:
        return own
    logger.warning(
        "A plugin %s failed: %s", what, ", ".join(sorted({type(x).__name__ for x in _leaves(error)}))
    )
    return McpFailure(failure_kind(error))


class McpConnector:
    def __init__(
        self, vault: SecretVault, opener: Opener = open_client, *, device_http: dict[str, Any] | None = None
    ) -> None:
        self._vault = vault
        self._opener = opener
        self._pools: "weakref.WeakSet[McpPool]" = weakref.WeakSet()
        self._device_http = device_http or {}
        self.managed_opener: Any = None

    def _open(self, server: ServerConfig, secrets: Secrets):
        if server.managed_by:
            if self.managed_opener is None:
                raise McpFailure("denied")
            return self.managed_opener(server, secrets)
        return self._opener(server, secrets)

    def _secrets(self, server: ServerConfig, *, signing_in: bool = False) -> Secrets:
        secrets = Secrets()
        try:
            for key in server.env:
                value = self._vault.get(secret_name(server.id, "env", key))
                if value is None:
                    raise McpFailure("missing_secret")
                secrets.env[key] = value
            for key in server.headers:
                value = self._vault.get(server_secret_name(server, "header", key))
                if value is None:
                    raise McpFailure("missing_secret")
                secrets.headers[key] = value
        except McpFailure:
            raise
        except Exception as exc:
            logger.warning("The vault failed to read a plugin's secrets: %s", type(exc).__name__)
            raise McpFailure("error") from None
        if server.auth in ("oauth", "device") and not signing_in:
            secrets.oauth = self._oauth(server)
            if not secrets.oauth.storage.has_tokens():
                raise McpFailure("auth")
        return secrets

    def invalidate(self, server_id: str) -> None:
        for pool in list(self._pools):
            pool.evict(server_id)

    def _oauth(self, server: ServerConfig, **login: Any) -> Any:
        from .oauth import OAuthAccess, VaultTokenStorage

        return OAuthAccess(VaultTokenStorage(self._vault, server.id), **login)

    async def _ready(self) -> None:
        if self._opener is open_client:
            await load_sdk()

    @staticmethod
    async def _list(client: Any) -> list[ToolRecord]:
        tools: list[ToolRecord] = []
        cursor: str | None = None
        for _ in range(MAX_PAGES):
            page = await client.list_tools(cursor=cursor)
            for item in page.tools:
                annotations = getattr(item, "annotations", None)
                record = tool_record(
                    item.name,
                    getattr(item, "description", None),
                    getattr(item, "input_schema", None),
                    getattr(annotations, "read_only_hint", None),
                    getattr(annotations, "destructive_hint", None),
                    getattr(item, "title", None) or getattr(annotations, "title", None),
                    getattr(item, "meta", None) or getattr(item, "_meta", None),
                    idempotent_hint=getattr(annotations, "idempotent_hint", None),
                    open_world_hint=getattr(annotations, "open_world_hint", None),
                )
                if record is not None and all(record.name != other.name for other in tools):
                    tools.append(record)
            cursor = page.next_cursor
            if cursor is None or len(tools) >= MAX_TOOLS:
                break
        return tools[:MAX_TOOLS]

    async def list_tools(
        self, server: ServerConfig, *, timeout_s: float = REFRESH_TOTAL_S,
        pool: "McpPool | None" = None,
        keep: bool = False,
    ) -> list[ToolRecord]:
        secrets = self._secrets(server)
        try:
            async with asyncio.timeout(timeout_s):
                await self._ready()
                if pool is not None and (keep or pool.has_connection(server.id)):
                    return await pool.run(server.id, lambda: self._open(server, secrets), self._list)
                async with self._open(server, secrets) as client:
                    return await self._list(client)
        except Exception as exc:
            raise _failure("tool list", exc) from None

    async def login(
        self,
        server: ServerConfig,
        open_browser: Any,
        *,
        timeout_s: float = LOGIN_TIMEOUT_S,
        on_code: Any = None,
    ) -> LoginResult:
        if server.auth == "device":
            return await self._device_login(server, on_code)
        access = self._oauth(server, open_browser=open_browser, login_timeout_s=timeout_s)
        try:
            access.storage.forget()
            secrets = self._secrets(server, signing_in=True)
            secrets.oauth = access
            async with asyncio.timeout(timeout_s + REFRESH_TOTAL_S):
                await self._ready()
                async with self._open(server, secrets) as client:
                    tools = await self._list(client)
        except Exception as exc:
            raise _failure("login", exc) from None
        return LoginResult(tools, access.revocation_url)

    async def _device_login(self, server: ServerConfig, on_code: Any) -> LoginResult:
        from . import catalog
        from .device import TOTAL_S, device_login

        entry = catalog.find(server.catalog_id)
        if entry is None or entry.device is None or on_code is None:
            raise McpFailure("error")
        access = self._oauth(server)
        try:
            access.storage.forget()
            async with asyncio.timeout(TOTAL_S):
                token = await device_login(entry.device, on_code, **self._device_http)
            await self._ready()
            from mcp.shared.auth import OAuthToken

            await access.storage.set_tokens(OAuthToken(access_token=token, token_type="bearer"))
            secrets = self._secrets(server, signing_in=True)
            secrets.oauth = access
            async with asyncio.timeout(REFRESH_TOTAL_S):
                async with self._open(server, secrets) as client:
                    tools = await self._list(client)
        except Exception as exc:
            raise _failure("login", exc) from None
        return LoginResult(tools)

    async def call_tool(
        self,
        server: ServerConfig,
        tool: str,
        arguments: dict[str, Any],
        *,
        expected: str | None = None,
        timeout_s: float = CALL_TOTAL_S,
        pool: "McpPool | None" = None,
        prepare: Callable[[ToolRecord, list[ToolRecord]], dict[str, Any] | CallOutcome] | None = None,
        idempotency_key: str | None = None,
    ) -> CallOutcome:
        app_call = APP_TOOL_CALL.get()
        sent_arguments = arguments
        if app_call:
            pool = None
        metadata = {"meta": {"raphael/idempotencyKey": idempotency_key}} if idempotency_key else {}
        dispatched = False
        state = MCP_DISPATCH_STATE.get()
        if state is not None:
            state.track()

        def mark_dispatched():
            nonlocal dispatched
            dispatched = True
            if state is not None:
                state.sent = True

        async def execute(client):
            nonlocal sent_arguments
            listed = await self._list(client)
            current = next((record for record in listed if record.name == tool), None)
            if current is None:
                return McpFailure("gone"), None, listed
            if app_call and "app" not in current.ui.get("visibility", ["model", "app"]):
                return McpFailure("tool_not_visible"), current, listed
            if expected is not None and current.fingerprint != expected:
                return CallOutcome("", True, fresh=current, listed=listed, kind="descriptor_changed"), current, listed
            params = arguments if prepare is None else prepare(current, listed)
            if isinstance(params, CallOutcome):
                return params, current, listed
            sent_arguments = params
            return await call_on_transport(client, tool, params, metadata, mark_dispatched), current, listed

        try:
            async with asyncio.timeout(timeout_s):
                secrets = self._secrets(server)
                await self._ready()
                if pool is not None:
                    self._pools.add(pool)
                    result, current, listed = await pool.run(server.id, lambda: self._open(server, secrets), execute)
                else:
                    async with self._open(server, secrets) as client:
                        result, current, listed = await execute(client)
                if isinstance(result, McpFailure):
                    raise result
        except Exception as exc:
            failure = _failure("tool call", exc)
            if failure.dispatched is None:
                failure.dispatched = dispatched
            raise failure from None
        if isinstance(result, CallOutcome):
            return result
        page = None
        uri = current.ui.get("resourceUri")
        if isinstance(uri, str) and uri.startswith("ui://") and len(uri) <= 2048:
            try:
                async with asyncio.timeout(timeout_s):
                    async with self._open(server, secrets) as client:
                        resource = await client.read_resource(uri)
                contents = getattr(resource, "contents", [])
                item = next((item for item in contents if str(getattr(item, "uri", "")) == uri), None)
                if item is not None and getattr(item, "mime_type", getattr(item, "mimeType", None)) == "text/html;profile=mcp-app":
                    html = getattr(item, "text", None)
                    blob = getattr(item, "blob", None)
                    if html is None and isinstance(blob, str) and len(blob) <= 350000:
                        html = base64.b64decode(blob, validate=True).decode("utf-8")
                    if isinstance(html, str):
                        meta = getattr(item, "meta", None) or getattr(item, "_meta", None) or {}
                        ui = meta.get("ui", {}) if isinstance(meta, dict) else {}
                        page = {"html": html, "title": (current.title or current.name)[:80], "server": server.id,
                                "tool": current.name, "tool_input": sent_arguments,
                                "tool_result": result_payload(result), "network": ui.get("csp", {}) if isinstance(ui, dict) else {}}
            except Exception as exc:
                logger.warning("A plugin page could not be read: %s", type(exc).__name__)
        try:
            from ..services.attachment_store import result_store
            context_limit = (server.result_size_limit
                             if not app_call and not getattr(result, "is_error", False) and result_store() else None)
            text, _ = render_result(result, None)
            payload = result_payload(result)
            credentials = (*secrets.env.values(), *secrets.headers.values())
            if credentials:
                def scrub(text):
                    return redact_literals(text, credentials)
                text = scrub(text)
                payload = redact_text_fields(payload, scrub)
                page = redact_text_fields(page, scrub)
            limit = None if context_limit is not None else server.result_size_limit
            text, truncated = (text, False) if limit is None else fit(text, limit)
        except Exception as exc:
            failure = _failure("tool result", exc)
            failure.dispatched = True
            raise failure from None
        return CallOutcome(
            text=text,
            is_error=bool(getattr(result, "is_error", False)),
            truncated=truncated,
            listed=listed,
            page=page,
            mcp_result=payload,
            context_limit=context_limit,
        )


def result_payload(result):
    content = []
    for item in getattr(result, "content", []) or []:
        if hasattr(item, "model_dump"):
            content.append(item.model_dump(by_alias=True, exclude_none=True, mode="json"))
        elif isinstance(item, dict):
            content.append(item)
        else:
            content.append(vars(item))
    payload = {"content": content, "isError": bool(getattr(result, "is_error", False))}
    structured = getattr(result, "structured_content", None)
    if structured is not None:
        payload["structuredContent"] = structured
    meta = getattr(result, "meta", None) or getattr(result, "_meta", None)
    if isinstance(meta, dict):
        payload["_meta"] = meta
    return payload


def render_result(result: Any, limit: int | None = MAX_RESULT_CHARS) -> tuple[str, bool]:
    parts: list[str] = []
    for item in getattr(result, "content", None) or []:
        kind = getattr(item, "type", "")
        if kind == "text":
            parts.append(str(getattr(item, "text", "")))
        elif kind == "resource":
            text = getattr(getattr(item, "resource", None), "text", None)
            parts.append(text if isinstance(text, str) else "[a file was left out]")
        else:
            parts.append(f"[{kind or 'content'} was left out]")
    structured = getattr(result, "structured_content", None)
    if not parts and structured:
        with contextlib.suppress(TypeError, ValueError):
            parts.append(json.dumps(structured, ensure_ascii=False))
    text = "\n".join(parts).strip()
    return (text, False) if limit is None else fit(text, limit)
