from raphael_core.ui_words import ui_word, with_ui_words
import asyncio
import contextlib
import functools
import json
import logging
import time
import weakref
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any
from urllib.parse import parse_qs, urlsplit

from ..sign_in_page import SignInPage, http_response, language_of, sign_in_page
from .client import USER_AGENT, McpFailure
from .config import checked_url
from .vault import SecretVault, delete_long, load_long, secret_name, store_long

if TYPE_CHECKING:
    import httpx2
    from mcp.shared.auth import AuthorizationCodeResult, OAuthClientInformationFull, OAuthToken

logger = logging.getLogger(__name__)

LOGIN_TIMEOUT_S = 300.0
_REQUEST_READ_S = 5.0
_MAX_REQUEST_BYTES = 8192
CLIENT_NAME = "Raphael"

OpenBrowser = Callable[[str], Awaitable[None]]


async def open_in_browser(url: str) -> None:
    import webbrowser

    if urlsplit(url).scheme != "https":
        raise McpFailure("protocol")
    if not await asyncio.to_thread(webbrowser.open, url):
        raise McpFailure("error")


_refresh_locks: weakref.WeakValueDictionary[str, asyncio.Lock] = weakref.WeakValueDictionary()


class VaultTokenStorage:
    def __init__(self, vault: SecretVault, server_id: str) -> None:
        self._vault = vault
        self._tokens_name = secret_name(server_id, "oauth", "tokens")
        self._client_name = secret_name(server_id, "oauth", "client")
        self.expires_at: float | None = None
        self.metadata: dict | None = None
        self.refresh_lock = _refresh_locks.setdefault(server_id, asyncio.Lock())

    def has_tokens(self) -> bool:
        return self._vault.has(self._tokens_name)

    def forget(self) -> None:
        delete_long(self._vault, self._tokens_name)
        delete_long(self._vault, self._client_name)
        self.expires_at = self.metadata = None

    async def get_tokens(self) -> "OAuthToken | None":
        from mcp.shared.auth import OAuthToken

        self.expires_at = self.metadata = None
        text = load_long(self._vault, self._tokens_name)
        if text is None:
            return None
        try:
            record = json.loads(text)
            self.metadata = record.get("metadata")
            expires_at = record.get("expires_at")
            self.expires_at = float(expires_at) if isinstance(expires_at, int | float) else None
            return OAuthToken.model_validate(record["token"])
        except (ValueError, KeyError, TypeError, AttributeError):
            return None

    async def set_tokens(self, tokens: "OAuthToken") -> None:
        self.expires_at = None if tokens.expires_in is None else time.time() + tokens.expires_in
        record = {"token": json.loads(tokens.model_dump_json(exclude_none=True)), "expires_at": self.expires_at}
        if self.metadata:
            record["metadata"] = self.metadata
        store_long(self._vault, self._tokens_name, json.dumps(record))

    async def get_client_info(self) -> "OAuthClientInformationFull | None":
        from mcp.shared.auth import OAuthClientInformationFull

        text = load_long(self._vault, self._client_name)
        if text is None:
            return None
        try:
            return OAuthClientInformationFull.model_validate_json(text)
        except ValueError:
            return None

    async def set_client_info(self, client_info: "OAuthClientInformationFull") -> None:
        store_long(self._vault, self._client_name, client_info.model_dump_json(exclude_none=True))

    def read_for_revocation(self) -> tuple[str | None, str | None, str | None]:
        try:
            token = json.loads(load_long(self._vault, self._tokens_name) or "null")["token"]
            client = json.loads(load_long(self._vault, self._client_name) or "null")
            return token.get("refresh_token"), token.get("access_token"), client.get("client_id")
        except (ValueError, KeyError, TypeError, AttributeError):
            return None, None, None


_PAGE = with_ui_words({
    "en": ("You are signed in", "You can close this tab and go back to Raphael."),
    "zh": ("登入完成", "你可以關閉這個分頁，回到拉斐爾。"),
    "ja": ("ログインが完了しました", "このタブを閉じて、Raphael に戻ってください。"),
})
_PAGE_FAILED = with_ui_words({
    "en": ("Not signed in", "The login was not finished. You can close this tab and try again in Raphael."),
    "zh": ("沒有登入", "登入沒有完成。你可以關閉這個分頁，回到拉斐爾再試一次。"),
    "ja": ("ログインできませんでした", "ログインが完了しませんでした。このタブを閉じて、Raphael でもう一度お試しください。"),
})


def _page(accept_language: str, *, ok: bool) -> SignInPage:
    language = language_of(accept_language)
    title, text = (_PAGE if ok else _PAGE_FAILED)[language]
    return sign_in_page(language, ok=ok, title=title, text=text)


class CallbackListener:
    def __init__(self, *, timeout_s: float = LOGIN_TIMEOUT_S) -> None:
        self._timeout_s = timeout_s
        self._server: asyncio.Server | None = None
        self._port = 0
        self._state: str | None = None
        self._writers: set[asyncio.StreamWriter] = set()
        self._done: asyncio.Future[Any] = asyncio.get_running_loop().create_future()

    @property
    def redirect_uri(self) -> str:
        return f"http://127.0.0.1:{self._port}/callback"

    async def start(self) -> None:
        self._server = await asyncio.start_server(self._serve, "127.0.0.1", 0)
        self._port = self._server.sockets[0].getsockname()[1]

    def expect(self, state: str) -> None:
        self._state = state

    async def wait(self) -> "AuthorizationCodeResult":
        from mcp.shared.auth import AuthorizationCodeResult

        async with asyncio.timeout(self._timeout_s):
            code, state, issuer = await self._done
        return AuthorizationCodeResult(code=code, state=state, iss=issuer)

    async def close(self) -> None:
        if self._server is not None:
            self._server.close()
            with contextlib.suppress(Exception):
                await self._server.wait_closed()
            self._server = None
        for writer in list(self._writers):
            writer.close()
            with contextlib.suppress(Exception):
                async with asyncio.timeout(_REQUEST_READ_S):
                    await writer.wait_closed()
        if not self._done.done():
            self._done.cancel()
        elif not self._done.cancelled():
            self._done.exception()

    async def _serve(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self._writers.add(writer)
        try:
            try:
                async with asyncio.timeout(_REQUEST_READ_S):
                    head = await reader.readuntil(b"\r\n\r\n")
            except (asyncio.IncompleteReadError, asyncio.LimitOverrunError, TimeoutError):
                return
            if len(head) > _MAX_REQUEST_BYTES:
                return
            status, page = self._answer(head)
            writer.write(http_response(status, page))
            with contextlib.suppress(ConnectionError, TimeoutError):
                async with asyncio.timeout(_REQUEST_READ_S):
                    await writer.drain()
        finally:
            with contextlib.suppress(Exception):
                writer.close()
                async with asyncio.timeout(_REQUEST_READ_S):
                    await writer.wait_closed()
            self._writers.discard(writer)

    def _answer(self, head: bytes) -> tuple[str, SignInPage | None]:
        lines = head.decode("latin-1").split("\r\n")
        parts = lines[0].split(" ")
        headers = {}
        for line in lines[1:]:
            name, _, value = line.partition(":")
            headers[name.strip().lower()] = value.strip()
        language = headers.get("accept-language", "")
        if len(parts) != 3 or parts[0] != "GET":
            return "405 Method Not Allowed", None
        target = urlsplit(parts[1])
        if target.path != "/callback" or headers.get("host") != f"127.0.0.1:{self._port}":
            return "404 Not Found", None
        query = {key: values[0] for key, values in parse_qs(target.query).items()}
        state = query.get("state")
        if self._state is None or state != self._state or self._done.done():
            return "400 Bad Request", _page(language, ok=False)
        if "error" in query:
            denied = query["error"] == "access_denied"
            self._done.set_exception(McpFailure("denied" if denied else "auth"))
            return "200 OK", _page(language, ok=False)
        code = query.get("code")
        if not code:
            return "400 Bad Request", _page(language, ok=False)
        self._done.set_result((code, state, query.get("iss")))
        return "200 OK", _page(language, ok=True)


@functools.cache
def _provider_type() -> type:
    import httpx2
    from mcp.client.auth.oauth2 import OAuthClientProvider
    from mcp.client.auth.utils import (
        build_oauth_authorization_server_metadata_discovery_urls, build_protected_resource_metadata_discovery_urls,
        create_oauth_metadata_request, credentials_match_issuer, handle_auth_metadata_response,
        handle_protected_resource_response, issuers_match,
    )
    from mcp.shared.auth import OAuthMetadata, OAuthToken
    from mcp.shared.auth_utils import check_resource_allowed, resource_url_from_server_url
    from mcp.shared.inbound import MCP_PROTOCOL_VERSION_HEADER

    class Provider(OAuthClientProvider):
        async def _load_grant(self):
            context = self.context
            context.current_tokens = await context.storage.get_tokens()
            context.token_expiry_time = context.storage.expires_at
            context.client_info = await context.storage.get_client_info()

        def _keep_metadata(self):
            metadata = self.context.oauth_metadata
            if metadata is not None:
                checked_url(str(metadata.token_endpoint))
                self.context.storage.metadata = metadata.model_dump(
                    mode="json", include={"issuer", "authorization_endpoint", "token_endpoint"})

        def _renewal_request(self, url):
            context = self.context
            data = {"grant_type": "refresh_token", "refresh_token": context.current_tokens.refresh_token,
                    "client_id": context.client_info.client_id}
            if context.should_include_resource_param(context.protocol_version):
                data["resource"] = context.get_resource_url()
            data, headers = context.prepare_token_auth(data, {"Content-Type": "application/x-www-form-urlencoded"})
            return httpx2.Request("POST", checked_url(url), data=data, headers=headers)

        async def _save_renewal(self, response):
            context = self.context
            previous = context.current_tokens
            if response.status_code >= 500 or response.status_code == 429:
                raise McpFailure("network")
            if response.status_code != 200 or await context.storage.get_tokens() != previous:
                raise McpFailure("auth")
            try:
                token = OAuthToken.model_validate_json(await response.aread())
            except ValueError as error:
                raise McpFailure("protocol") from error
            if token.refresh_token is None:
                token.refresh_token = previous.refresh_token
            if token.scope is None:
                token.scope = previous.scope
            self._keep_metadata()
            await context.storage.set_tokens(token)
            context.current_tokens = token
            context.token_expiry_time = context.storage.expires_at

        async def _stored_flow(self, request):
            context = self.context
            storage = context.storage
            async with context.lock:
                await self._load_grant()
                context.protocol_version = request.headers.get(MCP_PROTOCOL_VERSION_HEADER)
                rejected = None
                if context.is_token_valid():
                    request.headers["Authorization"] = f"Bearer {context.current_tokens.access_token}"
                    response = yield request
                    if response.status_code == 403:
                        raise McpFailure("denied")
                    if response.status_code != 401:
                        return
                    rejected = context.current_tokens.access_token

                async with storage.refresh_lock:
                    await self._load_grant()
                    if not context.is_token_valid() or context.current_tokens.access_token == rejected:
                        if not context.can_refresh_token():
                            raise McpFailure("auth")
                        origin = context.get_authorization_base_url(context.server_url)
                        if storage.metadata:
                            metadata = OAuthMetadata.model_validate(storage.metadata)
                            if not credentials_match_issuer(context.client_info, str(metadata.issuer), None):
                                raise McpFailure("auth")
                        else:
                            issuer = context.client_info.issuer
                            allow_default = credentials_match_issuer(context.client_info, origin, None)
                            if allow_default:
                                for url in build_protected_resource_metadata_discovery_urls(None, context.server_url):
                                    response = yield create_oauth_metadata_request(checked_url(url))
                                    if response.status_code >= 500 or response.status_code == 429:
                                        raise McpFailure("network")
                                    resource = await handle_protected_resource_response(response)
                                    if resource is not None:
                                        if resource.resource and not check_resource_allowed(
                                                requested_resource=resource_url_from_server_url(context.server_url),
                                                configured_resource=str(resource.resource)):
                                            raise McpFailure("auth")
                                        context.protected_resource_metadata = resource
                                        if resource.authorization_servers:
                                            issuer = str(resource.authorization_servers[0])
                                        break
                                    if response.status_code != 404:
                                        allow_default = False
                                issuer = issuer or origin
                                if not credentials_match_issuer(context.client_info, issuer, None):
                                    raise McpFailure("auth")
                            urls = build_oauth_authorization_server_metadata_discovery_urls(issuer, context.server_url)
                            for url in urls:
                                response = yield create_oauth_metadata_request(checked_url(url))
                                ok, metadata = await handle_auth_metadata_response(response)
                                if not ok or response.status_code == 429:
                                    raise McpFailure("network")
                                if metadata is not None:
                                    if not issuers_match(str(metadata.issuer), issuer):
                                        raise McpFailure("auth")
                                    break
                                if response.status_code != 404:
                                    allow_default = False
                            else:
                                if not allow_default or not issuers_match(issuer, origin):
                                    raise McpFailure("protocol")
                        context.oauth_metadata = metadata
                        endpoint = str(metadata.token_endpoint) if metadata else origin + "/token"
                        response = yield self._renewal_request(endpoint)
                        await self._save_renewal(response)

                request.headers["Authorization"] = f"Bearer {context.current_tokens.access_token}"
                response = yield request
                if response.status_code in (401, 403):
                    raise McpFailure("auth" if response.status_code == 401 else "denied")

        async def async_auth_flow(self, request):
            stored = self.context.redirect_handler is _no_browser
            flow = self._stored_flow(request) if stored else super().async_auth_flow(request)
            try:
                outgoing = await flow.__anext__()
                while True:
                    if not stored and outgoing is not request and outgoing.method == "POST":
                        self._keep_metadata()
                    outgoing.headers.setdefault("User-Agent", USER_AGENT)
                    response = yield outgoing
                    outgoing = await flow.asend(response)
            except StopAsyncIteration:
                return
            finally:
                await flow.aclose()

    return Provider


def _metadata(redirect_uri: str) -> Any:
    from mcp.shared.auth import OAuthClientMetadata

    return OAuthClientMetadata(
        client_name=CLIENT_NAME,
        redirect_uris=[redirect_uri],  # type: ignore[list-item]
        grant_types=["authorization_code", "refresh_token"],
        response_types=["code"],
        token_endpoint_auth_method="none",
    )


async def _no_browser(_url: str) -> None:
    raise McpFailure("auth")


async def _no_callback() -> Any:
    raise McpFailure("auth")


@dataclass
class OAuthAccess:
    storage: VaultTokenStorage
    open_browser: OpenBrowser | None = None
    login_timeout_s: float = LOGIN_TIMEOUT_S
    revocation_url: str = ""

    @asynccontextmanager
    async def auth(self, server_url: str) -> AsyncIterator["httpx2.Auth"]:
        if self.open_browser is None:
            yield _provider_type()(
                server_url=server_url,
                client_metadata=_metadata("http://127.0.0.1:1/callback"),
                storage=self.storage,
                redirect_handler=_no_browser,
                callback_handler=_no_callback,
            )
            return
        listener = CallbackListener(timeout_s=self.login_timeout_s)
        await listener.start()
        open_browser = self.open_browser

        async def redirect(url: str) -> None:
            state = parse_qs(urlsplit(url).query).get("state", [""])[0]
            listener.expect(state)
            await open_browser(url)

        provider = _provider_type()(
            server_url=server_url,
            client_metadata=_metadata(listener.redirect_uri),
            storage=self.storage,
            redirect_handler=redirect,
            callback_handler=listener.wait,
        )
        try:
            yield provider
        finally:
            await listener.close()
            metadata = getattr(provider.context, "oauth_metadata", None)
            endpoint = getattr(metadata, "revocation_endpoint", None)
            if endpoint is not None:
                with contextlib.suppress(ValueError):
                    self.revocation_url = checked_url(str(endpoint))


async def revoke(storage: VaultTokenStorage, revocation_url: str, *, timeout_s: float = 10.0) -> bool:
    import httpx2

    refresh, access, client_id = storage.read_for_revocation()
    if not revocation_url or client_id is None or (refresh is None and access is None):
        return False
    try:
        checked_url(revocation_url)
        done = False
        async with asyncio.timeout(timeout_s), httpx2.AsyncClient(
            timeout=timeout_s, follow_redirects=False, headers={"User-Agent": USER_AGENT}
        ) as http:
            for token, hint in ((refresh, "refresh_token"), (access, "access_token")):
                if token is None:
                    continue
                reply = await http.post(
                    revocation_url, data={"token": token, "token_type_hint": hint, "client_id": client_id}
                )
                done = done or reply.is_success
        return done
    except Exception as exc:
        logger.warning("Could not revoke a plugin's token: %s", type(exc).__name__)
        return False
