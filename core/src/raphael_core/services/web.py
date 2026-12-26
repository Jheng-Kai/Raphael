import asyncio
import math
import re
import time
from collections.abc import Awaitable, Callable
from email.utils import parsedate_to_datetime
from typing import Any
from weakref import WeakKeyDictionary

import httpx

from .attachments import PDF_TYPE, checked
from .backend_http import response_failure
from .common import ServiceError, fit
from .fetch import PageFetcher, checked_url, decoded
from .media import Metadata
from ..worker.html import html_to_text

SNIPPET_CHARS = 400
TITLE_CHARS = 200
SEARCH_RESULTS = 10
PAGE_BUDGET = 200_000
PAGE_CHARS = 12_000
SERVICE_TIMEOUT_S = 60.0
SEARCH_TIMEOUT_S = 120.0
SEARCH_INTERVAL_S = 1.1
SEARCH_ATTEMPTS = 2
SEARCH_RETRY_WAIT_S = 8.0
READ_TIMEOUT_S = 60.0

BRAVE_URL = "https://api.search.brave.com/res/v1/web/search"
TAVILY_SEARCH_URL = "https://api.tavily.com/search"
TAVILY_EXTRACT_URL = "https://api.tavily.com/extract"
EXA_URL = "https://api.exa.ai/search"
JINA_URL = "https://r.jina.ai/"
FIRECRAWL_URL = "https://api.firecrawl.dev/v2/scrape"

_TAGS = re.compile(r"<[^>]{0,200}>")

PdfReader = Callable[[Any], Awaitable[dict]]


class _SearchGate:
    def __init__(self):
        self.lock = asyncio.Lock()
        self.next_at = 0.0


_SEARCH_GATES: WeakKeyDictionary = WeakKeyDictionary()


def _retry_after(value: str | None) -> float:
    try:
        delay = float(value)
    except (TypeError, ValueError):
        try:
            delay = parsedate_to_datetime(value).timestamp() - time.time()
        except (TypeError, ValueError, OverflowError):
            return SEARCH_INTERVAL_S
    return max(0.0, delay) if math.isfinite(delay) else SEARCH_INTERVAL_S


class _RateLimited(ServiceError):
    def __init__(self, retry_after: str | None):
        super().__init__("rate_limit")
        self.delay = _retry_after(retry_after)


async def _search_call(service: str, http: httpx.AsyncClient, method: str, url: str, *, deadline: float, **kwargs: Any) -> Any:
    loop = asyncio.get_running_loop()
    gates = _SEARCH_GATES.setdefault(loop, {})
    gate = gates.setdefault(service, _SearchGate())
    async with gate.lock:
        for attempt in range(SEARCH_ATTEMPTS):
            now = loop.time()
            wait_s = max(0.0, gate.next_at - now)
            budget = min(SEARCH_RETRY_WAIT_S, max(0.0, deadline - now - .01))
            wait_until = now + min(wait_s, budget)
            while (remaining := wait_until - loop.time()) > 0:
                await asyncio.sleep(remaining)
            if wait_s - budget > 1e-6:
                raise _RateLimited(str(wait_s - budget))
            gate.next_at = loop.time() + SEARCH_INTERVAL_S
            try:
                return await _call(http, method, url, **kwargs)
            except _RateLimited as error:
                gate.next_at = max(gate.next_at, loop.time() + error.delay)
                if attempt == SEARCH_ATTEMPTS - 1:
                    raise


def _plain(value: Any, limit: int) -> str:
    if not isinstance(value, str):
        return ""
    words = " ".join(_TAGS.sub("", value).split())
    if len(words) <= limit:
        return words
    head = words[:limit].rstrip()
    return f"{head}… [{len(words) - len(head):,} characters omitted]"


def _listed(body: Any) -> list:
    items = body.get("results") if isinstance(body, dict) else None
    if not isinstance(items, list):
        raise ServiceError("bad_response")
    return items


def _results(items: Any, title: str, url: str, snippet: Callable[[dict], Any]) -> list[dict]:
    found: list[dict] = []
    seen = set()
    for item in items if isinstance(items, list) else []:
        if len(found) == SEARCH_RESULTS:
            break
        if not isinstance(item, dict):
            continue
        address = item.get(url)
        if not isinstance(address, str) or not address.lower().startswith(("http://", "https://")):
            continue
        if address in seen:
            continue
        seen.add(address)
        found.append(
            {
                "title": _plain(item.get(title), TITLE_CHARS),
                "url": address,
                "snippet": _plain(snippet(item), SNIPPET_CHARS),
            }
        )
    return found


def _status_error(status: int, raw: bytearray) -> ServiceError:
    kind = response_failure(status, raw)
    return ServiceError(kind if kind in ("auth", "credits", "rate_limit") else "http_error")


async def _call(
    http: httpx.AsyncClient,
    method: str,
    url: str,
    *,
    timeout_s: float = SERVICE_TIMEOUT_S,
    response_mode: str = "json",
    **kwargs: Any,
) -> Any:
    try:
        async with asyncio.timeout(timeout_s), http.stream(method, url, timeout=timeout_s, follow_redirects=False, **kwargs) as response:
            if response.status_code == 429:
                raise _RateLimited(response.headers.get("Retry-After"))
            if not response.is_success:
                refusal = bytearray()
                async for chunk in response.aiter_bytes():
                    refusal.extend(chunk)
                    if len(refusal) > 64 * 1024:
                        break
                raise _status_error(response.status_code, refusal)
            raw = bytearray()
            async for chunk in response.aiter_bytes():
                raw.extend(chunk)
                if len(raw) > 2 * 1024 * 1024:
                    raise ServiceError("too_large")
    except (TimeoutError, httpx.TimeoutException):
        raise ServiceError("timeout") from None
    except (httpx.TransportError, httpx.DecodingError):
        raise ServiceError("network") from None
    try:
        if response_mode == "text":
            return raw.decode("utf-8", errors="replace")
        import json
        return json.loads(raw)
    except (ValueError, UnicodeError):
        raise ServiceError("bad_response") from None


def _need(key: str | None) -> str:
    if not key:
        raise ServiceError("missing_secret")
    return key


async def search(
    service: str,
    query: str,
    *,
    http: httpx.AsyncClient,
    key: str | None = None,
    searxng_url: str = "",
    firecrawl_url: str = "",
) -> dict:
    deadline = asyncio.get_running_loop().time() + SEARCH_TIMEOUT_S
    try:
        async with asyncio.timeout_at(deadline):
            return await _search(service, query, http=http, key=key, searxng_url=searxng_url, deadline=deadline, firecrawl_url=firecrawl_url)
    except TimeoutError:
        raise ServiceError("timeout", service=service) from None
    except ServiceError as error:
        error.service = service
        raise
    except (ValueError, TypeError, KeyError, AttributeError, IndexError):
        raise ServiceError("bad_response", service=service) from None


async def _search(service: str, query: str, *, http: httpx.AsyncClient, key: str | None, searxng_url: str, deadline: float, firecrawl_url: str = "") -> dict:
    if service == "brave":
        body = await _search_call(
            service, http, "GET", BRAVE_URL, deadline=deadline,
            params={"q": query, "count": SEARCH_RESULTS},
            headers={"X-Subscription-Token": _need(key), "Accept": "application/json"},
        )
        if not isinstance(body, dict):
            raise ServiceError("bad_response")
        if body and "web" not in body and body.get("type") != "search":
            raise ServiceError("bad_response")
        results = _results(_listed(body["web"]) if body.get("web") is not None else [], "title", "url", lambda item: item.get("description"))
        answer = None
    elif service == "tavily":
        body = await _search_call(
            service, http, "POST", TAVILY_SEARCH_URL, deadline=deadline,
            json={"query": query, "include_answer": True, "max_results": SEARCH_RESULTS},
            headers={"Authorization": f"Bearer {_need(key)}"},
        )  # fmt: skip
        items = _listed(body)
        results = _results(items, "title", "url", lambda item: item.get("content"))
        answer = body.get("answer") if isinstance(body, dict) else None
    elif service == "exa":
        body = await _search_call(
            service, http, "POST", EXA_URL, deadline=deadline,
            json={
                "query": query,
                "numResults": SEARCH_RESULTS,
                "contents": {"text": {"maxCharacters": SNIPPET_CHARS}},
            },
            headers={"x-api-key": _need(key)},
        )  # fmt: skip
        items = _listed(body)

        def exa_snippet(item: dict) -> Any:
            highlights = item.get("highlights")
            if isinstance(highlights, list) and highlights:
                return " ".join(h for h in highlights if isinstance(h, str))
            return item.get("text")

        results = _results(items, "title", "url", exa_snippet)
        answer = None
    elif service == "searxng":
        if not searxng_url:
            raise ServiceError("not_configured")
        base = searxng_url.rstrip("/")
        body = await _search_call(service, http, "GET", f"{base}/search", deadline=deadline, params={"q": query, "format": "json"})
        items = _listed(body)
        results = _results(items, "title", "url", lambda item: item.get("content"))
        answer = None
    else:
        from .web_backends import search as backend_search
        async def call(method, url, **kwargs):
            return await _search_call(service, http, method, url, deadline=deadline, **kwargs)
        return await backend_search(service, query, key=key, call=call, firecrawl_url=firecrawl_url)
    if not isinstance(body, dict):
        raise ServiceError("bad_response")
    found: dict[str, Any] = {"results": results}
    if isinstance(answer, str) and answer.strip():
        found["answer"] = _plain(answer, SNIPPET_CHARS * 2)
    return found


_GATE_WORDS = (
    "enable javascript", "javascript is required", "accept all cookies", "reject all cookies",
    "consent preferences", "before you continue", "agree and continue", "accept and continue", "i agree to the terms",
    "同意 cookie", "接受所有 cookie", "すべての cookie", "内容について確認しました", "同意して進む", "同意して利用",
    "同意並繼續", "同意并继续")
_GATE_TITLES = ("ご利用にあたって", "利用規約", "terms of use", "terms of service", "使用條款", "服務條款", "使用条款", "服务条款")
_GATE_PAGE_CHARS = 2500


def needs_rendered_read(page):
    if page.get("product"):
        return False
    text = page.get("text", "")
    lower = text.lower()
    short = len(text.strip())
    return (short < 600 or any(marker in lower for marker in _GATE_WORDS)
            or short < _GATE_PAGE_CHARS and any(title in lower for title in _GATE_TITLES))


_SEARCH_CHALLENGE = ("bots use duckduckgo too", "confirm this search was made by a human")


def is_search_challenge(url: str, text: str) -> bool:
    host = httpx.URL(url).host.lower()
    return (host == "duckduckgo.com" or host.endswith(".duckduckgo.com")) and any(
        words in text.lower() for words in _SEARCH_CHALLENGE)


OFFSET_REFUSAL = "offset must be a whole number of 0 or more (a character of the page), as next_offset gave it; leave it out to read from the start."


def read_offset(arguments: dict) -> int | None:
    offset = arguments.get("offset")
    if offset is None:
        return 0
    return offset if type(offset) is int and offset >= 0 else None


def window(found: dict, offset: int = 0) -> dict:
    text = found.get("text", "")
    total = len(text)
    start = min(offset, total)
    end = min(start + PAGE_CHARS, total)
    shown = {**found, "text": text[start:end], "truncated": bool(found.get("truncated")) or end < total}
    if start or end < total:
        shown["window"] = {"from": start, "to": end, "of": total}
    if end < total:
        shown["next_offset"] = end
        shown["read_on"] = (f"Characters {start} to {end} of {total} are shown. Call web_read again with offset={end} "
                            "to read on; stop when you have what the task needs.")
    return shown


def _page(title: Any, text: Any) -> dict:
    if not isinstance(text, str) or not text.strip():
        raise ServiceError("bad_response")
    kept, cut = fit(text.strip(), PAGE_BUDGET)
    return {"title": _plain(title, TITLE_CHARS), "text": kept, "truncated": cut}


async def read(
    service: str,
    url: str,
    *,
    http: httpx.AsyncClient,
    fetcher: PageFetcher,
    read_pdf: PdfReader,
    key: str | None = None,
    firecrawl_url: str = "",
) -> dict:
    address = str(checked_url(url))
    if service == "builtin":
        fetched = await fetcher.fetch(address)
        if fetched.content_type == PDF_TYPE:
            try:
                document = checked("page.pdf", PDF_TYPE, fetched.body)
            except ValueError:
                raise ServiceError("bad_pdf") from None
            found = await read_pdf(document)
            return {"title": "", "text": found["text"], "truncated": found["truncated"]}
        text = decoded(fetched)
        product = {}
        if fetched.content_type == "text/html":
            info = Metadata()
            info.feed(text)
            product = info.product_facts(fetched.url)
            title, text = html_to_text(text)
        else:
            title = ""
        if is_search_challenge(fetched.url, text):
            raise ServiceError("rate_limit")
        if product:
            return {**_page(title, text.strip() or product.get("title") or title or fetched.url), "product": product}
        return _page(title, text)
    if service == "jina":
        headers = {"Accept": "application/json"}
        if key:
            headers["Authorization"] = f"Bearer {key}"
        body = await _call(http, "GET", JINA_URL + address, headers=headers, timeout_s=READ_TIMEOUT_S)
        data = body.get("data") if isinstance(body, dict) else None
        if not isinstance(data, dict):
            raise ServiceError("bad_response")
        return _page(data.get("title"), data.get("content"))
    if service == "firecrawl":
        body = await _call(
            http, "POST", FIRECRAWL_URL,
            json={"url": address, "formats": ["markdown"], "onlyMainContent": True},
            headers={"Authorization": f"Bearer {_need(key)}"},
            timeout_s=READ_TIMEOUT_S,
        )  # fmt: skip
        data = body.get("data") if isinstance(body, dict) else None
        if not isinstance(data, dict):
            raise ServiceError("bad_response")
        metadata = data.get("metadata")
        title = metadata.get("title") if isinstance(metadata, dict) else None
        return _page(title, data.get("markdown"))
    if service == "tavily":
        body = await _call(
            http, "POST", TAVILY_EXTRACT_URL,
            json={"urls": [address]},
            headers={"Authorization": f"Bearer {_need(key)}"},
            timeout_s=READ_TIMEOUT_S,
        )  # fmt: skip
        items = body.get("results") if isinstance(body, dict) else None
        first = items[0] if isinstance(items, list) and items else None
        if not isinstance(first, dict):
            raise ServiceError("not_found")
        return _page(first.get("title"), first.get("raw_content"))
    from .web_backends import read as backend_read
    async def call(method, url, **kwargs):
        return await _call(http, method, url, timeout_s=READ_TIMEOUT_S, **kwargs)
    try:
        return await backend_read(service, address, key=key, call=call, firecrawl_url=firecrawl_url)
    except ServiceError as error:
        error.service = service
        raise
    except (ValueError, TypeError, KeyError, AttributeError, IndexError):
        raise ServiceError("bad_response", service=service) from None
