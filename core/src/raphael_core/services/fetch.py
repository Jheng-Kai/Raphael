import asyncio
import ipaddress
import socket
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

import httpx

from .common import ServiceError

MAX_REDIRECTS = 5
MAX_SECONDS = 60.0
MAX_BYTES = 3 * 1024 * 1024
PAGE_TYPES = ("text/html", "text/plain", "text/markdown")
PDF_TYPE = "application/pdf"
_REDIRECTS = frozenset({301, 302, 303, 307, 308})
_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Raphael/0.2 (page reader)",
    "Accept": "text/html,text/plain;q=0.9,application/pdf;q=0.8,*/*;q=0.1",
    "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8,ja;q=0.7",
}

Resolver = Callable[[str, int], Awaitable[list[str]]]


async def system_resolver(host: str, port: int) -> list[str]:
    infos = await asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM)
    return list(dict.fromkeys(str(info[4][0]) for info in infos))


def is_public(address: str) -> bool:
    try:
        ip = ipaddress.ip_address(address.split("%", 1)[0])
    except ValueError:
        return False
    if not ip.is_global or ip.is_multicast or ip.is_reserved or ip.is_unspecified:
        return False
    if isinstance(ip, ipaddress.IPv6Address):
        carried = [ip.ipv4_mapped, ip.sixtofour, ip.teredo[1] if ip.teredo else None]
        return all(inner is None or is_public(str(inner)) for inner in carried)
    return True


@dataclass(frozen=True)
class Fetched:
    url: str
    content_type: str
    charset: str | None
    body: bytes


class PageError(ServiceError):
    def __init__(self, status):
        super().__init__("http_error")
        self.status = status


def checked_url(url: str) -> httpx.URL:
    try:
        parsed = httpx.URL(url.strip())
        usable = parsed.scheme in ("http", "https") and parsed.host and not parsed.userinfo
    except (httpx.InvalidURL, TypeError, ValueError):
        usable = False
    if not usable:
        raise ServiceError("bad_url")
    return parsed


def _content_type(header: str) -> tuple[str, str | None]:
    kind, _, rest = header.partition(";")
    charset = None
    for part in rest.split(";"):
        name, _, value = part.strip().partition("=")
        if name.strip().lower() == "charset" and value.strip():
            charset = value.strip().strip("\"'")
    return kind.strip().lower(), charset


class PageFetcher:
    def __init__(
        self,
        *,
        resolver: Resolver = system_resolver,
        transport: httpx.AsyncBaseTransport | None = None,
        max_seconds: float = MAX_SECONDS,
        max_bytes: int = MAX_BYTES,
        max_redirects: int = MAX_REDIRECTS,
        media: bool = False,
        media_types: tuple[str, ...] | None = None,
    ) -> None:
        self._resolver = resolver
        self._transport = transport
        self._max_seconds = max_seconds
        self._max_bytes = max_bytes
        self._max_redirects = max_redirects
        self._media = media
        self._media_types = media_types or ("image/png", "image/jpeg", "image/gif", "image/webp", "image/avif")

    async def fetch(self, url: str) -> Fetched:
        try:
            return await asyncio.wait_for(self._fetch(checked_url(url)), self._max_seconds)
        except TimeoutError:
            raise ServiceError("timeout") from None

    async def public_url(self, url: str) -> str:
        parsed = checked_url(url)
        try:
            await asyncio.wait_for(self._address(parsed), self._max_seconds)
        except TimeoutError:
            raise ServiceError("timeout") from None
        return str(parsed)

    async def destination(self, url: str) -> str:
        parsed = checked_url(url)
        try:
            async with asyncio.timeout(self._max_seconds), httpx.AsyncClient(
                transport=self._transport, follow_redirects=False, trust_env=False, timeout=self._max_seconds,
            ) as client:
                _, location = await self._hop(client, parsed)
        except TimeoutError:
            raise ServiceError("timeout") from None
        return str(checked_url(str(parsed.join(location)))) if location else str(parsed)

    async def post_probe(self, url: str, body: bytes, headers: dict[str, str]) -> int:
        parsed = checked_url(url)
        if parsed.scheme != "https" or len(body) > 1024:
            raise ServiceError("blocked_address")
        try:
            async with asyncio.timeout(self._max_seconds):
                address = await self._address(parsed)
                async with httpx.AsyncClient(transport=self._transport, follow_redirects=False, trust_env=False,
                                             timeout=self._max_seconds) as client:
                    async with client.stream("POST", parsed.copy_with(host=address), content=body,
                                             headers={**headers, "Host": parsed.host},
                                             extensions={"sni_hostname": parsed.host}) as reply:
                        return reply.status_code
        except (TimeoutError, httpx.TimeoutException):
            raise ServiceError("timeout") from None
        except httpx.TransportError:
            raise ServiceError("network") from None

    async def _fetch(self, url: httpx.URL) -> Fetched:
        async with httpx.AsyncClient(
            transport=self._transport,
            follow_redirects=False,
            trust_env=False,
            timeout=self._max_seconds,
        ) as client:
            for _ in range(self._max_redirects + 1):
                client.cookies.clear()
                fetched, location = await self._hop(client, url)
                if fetched is not None:
                    return fetched
                assert location is not None
                url = checked_url(str(url.join(location)))
            raise ServiceError("redirects")

    async def _address(self, url: httpx.URL) -> str:
        host = url.host
        try:
            ipaddress.ip_address(host)
            addresses = [host]
        except ValueError:
            port = url.port or (443 if url.scheme == "https" else 80)
            try:
                addresses = await self._resolver(host, port)
            except OSError:
                raise ServiceError("network") from None
        if not addresses:
            raise ServiceError("network")
        if not all(is_public(address) for address in addresses):
            raise ServiceError("blocked_address")
        return addresses[0]

    async def _hop(
        self, client: httpx.AsyncClient, url: httpx.URL
    ) -> tuple[Fetched | None, str | None]:
        address = await self._address(url)
        default_port = 443 if url.scheme == "https" else 80
        host_header = url.host if url.port in (None, default_port) else f"{url.host}:{url.port}"
        headers = {**_HEADERS, "Host": host_header}
        extensions = {"sni_hostname": url.host} if url.scheme == "https" else {}
        pinned = url.copy_with(host=address)
        try:
            async with client.stream("GET", pinned, headers=headers, extensions=extensions) as reply:
                if reply.status_code in _REDIRECTS:
                    location = reply.headers.get("location")
                    if not location:
                        raise ServiceError("http_error")
                    return None, location
                if reply.status_code >= 400:
                    raise PageError(reply.status_code)
                kind, charset = _content_type(reply.headers.get("content-type", ""))
                if kind not in (*PAGE_TYPES, PDF_TYPE) and not (
                    self._media and kind in self._media_types
                ):
                    raise ServiceError("unsupported_type")
                declared = reply.headers.get("content-length", "")
                if declared.isdigit() and int(declared) > self._max_bytes:
                    raise ServiceError("too_large")
                body = bytearray()
                async for chunk in reply.aiter_bytes():
                    body += chunk
                    if len(body) > self._max_bytes:
                        raise ServiceError("too_large")
        except httpx.TimeoutException:
            raise ServiceError("timeout") from None
        except (httpx.TransportError, httpx.DecodingError):
            raise ServiceError("network") from None
        except UnicodeError:
            raise ServiceError("bad_url") from None
        return Fetched(str(url), kind, charset, bytes(body)), None


def decoded(fetched: Fetched) -> str:
    charset = fetched.charset
    if charset is None and fetched.content_type == "text/html":
        head = fetched.body[:2048].decode("ascii", "ignore").lower()
        at = head.find("charset=")
        if at >= 0:
            name = head[at + len("charset=") :].lstrip("\"' ")
            length = next((i for i, c in enumerate(name) if not (c.isalnum() or c in "-_")), len(name))
            charset = name[: min(length, 40)] or None
    for name in (charset, "utf-8"):
        if not name:
            continue
        try:
            return fetched.body.decode(name, "replace")
        except LookupError:
            continue
    return fetched.body.decode("utf-8", "replace")
