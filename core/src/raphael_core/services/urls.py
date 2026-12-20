import json
import re
from collections.abc import Iterable

import httpx

_URL = re.compile(r"""https?://[^\s<>"'`「」『』【】《》〈〉（）［］｛｝，。、；：！？]+""", re.IGNORECASE)
_TRAILING = ".,;:!?'\"*_~"
_PAIRS = {")": "(", "]": "[", "}": "{"}


def _trimmed(url: str) -> str:
    while url:
        last = url[-1]
        if last in _TRAILING:
            url = url[:-1]
        elif last in _PAIRS and url.count(_PAIRS[last]) < url.count(last):
            url = url[:-1]
        else:
            break
    return url


def urls_in(text: str, limit: int | None = None) -> list[str]:
    found: dict[str, None] = {}
    for match in _URL.finditer(text):
        url = _trimmed(match.group(0))
        if "://" not in url or url.endswith("://") or url in found:
            continue
        found[url] = None
        if limit is not None and len(found) >= limit:
            break
    return list(found)


def page_key(url: str) -> str | None:
    try:
        parsed = httpx.URL(url.strip())
    except (httpx.InvalidURL, TypeError, ValueError):
        return None
    if parsed.scheme not in ("http", "https") or not parsed.host:
        return None
    default = 443 if parsed.scheme == "https" else 80
    port = "" if parsed.port in (None, default) else f":{parsed.port}"
    path = parsed.path or "/"
    return f"{parsed.scheme}://{parsed.host.lower()}{port}{path}"


class SeenUrls:
    def __init__(self, texts: Iterable[str] = ()) -> None:
        self._exact: set[str] = set()
        self._pages: set[str] = set()
        self._searched: set[str] = set()
        for text in texts:
            self.add_from(text)

    def add(self, url: str) -> None:
        key = page_key(url)
        if key is None:
            return
        self._exact.add(url.strip())
        self._pages.add(key)

    def add_searched(self, data: dict | None) -> None:
        for item in (data or {}).get("results") or (data or {}).get("sources") or []:
            if isinstance(item, dict) and isinstance(url := item.get("url"), str):
                self.add(url)
                self._searched.add(url.strip())

    def add_found(self, text: str) -> None:
        self.add_from(text)
        try:
            self.add_searched(json.JSONDecoder().raw_decode(text, max(text.find("{"), 0))[0])
        except (ValueError, RecursionError, AttributeError):
            return

    def searched(self, url: str) -> bool:
        return url.strip() in self._searched

    def add_from(self, text: str) -> None:
        for url in urls_in(text):
            self.add(url)

    def seen(self, url: str) -> bool:
        if url.strip() in self._exact:
            return True
        key = page_key(url)
        return key is not None and key in self._pages

    def __len__(self) -> int:
        return len(self._exact)

    def searched_snapshot(self) -> list[str]:
        return sorted(self._searched)

    def snapshot(self) -> list[str]:
        return sorted(self._exact)
