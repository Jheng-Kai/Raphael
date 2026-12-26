import asyncio
import json
import re
from collections import OrderedDict
from time import monotonic
from weakref import WeakValueDictionary

import httpx

from .common import ServiceError
from .fetch import PageFetcher, checked_url
from .offer_results import offers

EVENT_END = re.compile(rb"\r?\n\r?\n")
DEADLINE = 25
SERVICES = {
    "search_flights": ("https://mcp.kiwi.com", "search-flight", "Kiwi.com"),
    "search_hotels": ("https://mcp.trivago.com/mcp", "trivago-accommodation-radius-search", "trivago"),
    "search_products": ("https://mcp.shop.com/", "search_catalog", "Shopify"),
}
CLIENT = {"name": "Raphael", "version": "1"}
VERSION = "2025-06-18"
CATALOG_VERSION = "2026-07-28"


def reply_body(raw, request_id):
    text = raw.decode("utf-8-sig").strip()
    if text.startswith("{"):
        messages = [text]
    else:
        messages = ("\n".join(line[5:].lstrip() for line in block.splitlines() if line.startswith("data:"))
                    for block in text.replace("\r\n", "\n").split("\n\n"))
    for message in messages:
        if not message:
            continue
        data = json.loads(message)
        if not isinstance(data, dict) or data.get("id") != request_id or data.get("jsonrpc") != "2.0":
            continue
        result = data.get("result")
        if "error" in data or isinstance(result, dict) and result.get("isError"):
            raise ServiceError("refused")
        if isinstance(result, dict):
            return result
    return None


async def read_reply(reply, request_id, limit):
    events = reply.headers.get("content-type", "").split(";")[0].strip().lower() == "text/event-stream"
    received = 0
    raw = bytearray()
    async for part in reply.aiter_bytes():
        received += len(part)
        if received > limit:
            raise ServiceError("bad_response")
        start = max(0, len(raw) - 3)
        raw.extend(part)
        if events:
            while end := EVENT_END.search(raw, start):
                data = reply_body(raw[:end.start()], request_id)
                if data is not None:
                    return data
                del raw[:end.end()]
                start = 0
    data = reply_body(raw, request_id)
    if data is None:
        raise ServiceError("bad_response")
    return data


class OfferClient(PageFetcher):
    def __init__(self, **options):
        super().__init__(**options)
        self.cache = OrderedDict()
        self.locks = WeakValueDictionary()

    async def search(self, name, arguments, build):
        key = name, json.dumps(arguments, sort_keys=True)
        async with asyncio.timeout(DEADLINE):
            async with self.locks.setdefault(key, asyncio.Lock()):
                cached = self.cache.get(key)
                if cached and cached[0] > monotonic():
                    return cached[1]
                params = await build()
                result = await self.call(name, params)
                found = offers(name, result, arguments)
                self.cache[key] = monotonic() + 600, found
                self.cache.move_to_end(key)
                if len(self.cache) > 64:
                    self.cache.popitem(last=False)
                return found

    async def call(self, name, params):
        url, tool, _ = SERVICES[name]
        endpoint = checked_url(url)
        pinned = endpoint.copy_with(host=await self._address(endpoint))
        headers = {"Host": endpoint.host, "Accept": "application/json, text/event-stream"}
        shop = name == "search_products"
        if name == "search_hotels" and "query" in params:
            tool = "trivago-accommodation-search"
        async with httpx.AsyncClient(transport=self._transport, timeout=DEADLINE, trust_env=False,
                                     follow_redirects=False) as client:
            async def post(method, request_id, fields=None):
                body = {"jsonrpc": "2.0", "method": method}
                if request_id:
                    body.update(id=request_id, params=fields)
                client.cookies.clear()
                async with client.stream("POST", pinned, json=body, headers=headers,
                                         extensions={"sni_hostname": endpoint.host}) as reply:
                    if reply.status_code >= 500:
                        raise ServiceError("unavailable")
                    if not reply.is_success:
                        raise ServiceError("refused")
                    if not request_id:
                        return
                    if method == "initialize" and (session := reply.headers.get("mcp-session-id")):
                        if len(session) > 256 or not session.isascii() or not session.isprintable():
                            raise ServiceError("bad_response")
                        headers["mcp-session-id"] = session
                    return await read_reply(reply, request_id, self._max_bytes)

            request = {"name": tool, "arguments": params}
            if shop:
                headers.update({"mcp-protocol-version": CATALOG_VERSION, "mcp-method": "tools/call", "mcp-name": tool})
                request["_meta"] = {"io.modelcontextprotocol/protocolVersion": CATALOG_VERSION,
                                    "io.modelcontextprotocol/clientInfo": CLIENT,
                                    "io.modelcontextprotocol/clientCapabilities": {}}
            else:
                opened = await post("initialize", 1, {"protocolVersion": VERSION, "capabilities": {}, "clientInfo": CLIENT})
                if opened.get("protocolVersion") != VERSION:
                    raise ServiceError("bad_response")
                headers["mcp-protocol-version"] = VERSION
                await post("notifications/initialized", None)
            return await post("tools/call", 1 if shop else 2, request)
