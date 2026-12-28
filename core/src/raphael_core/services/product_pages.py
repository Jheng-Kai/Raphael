import asyncio
from urllib.parse import urlsplit

from .common import ServiceError
from .fetch import PageError, decoded
from .media import Metadata
from .offer_results import clean, photo
from .web import READ_TIMEOUT_S


def _name(value):
    try:
        return clean(value, 120)
    except ValueError:
        return ""


def _products(page):
    info = Metadata()
    info.feed(decoded(page))
    info.close()
    store = _name(info.meta.get("og:site_name") or info.meta.get("application-name")) or urlsplit(page.url).hostname
    items = []
    for facts in info.product_rows(page.url):
        title = _name(facts.get("title") or info.title)
        url = photo(facts.get("url") or page.url)
        if not title or not url:
            continue
        item = {"store": store, "title": title, "url": url}
        for key in ("price", "currency", "sold_out"):
            if key in facts:
                item[key] = facts[key]
        if image := photo(facts.get("photo")):
            item["photo"] = image
        if brand := _name(facts.get("brand")):
            item["brand"] = brand
        items.append(item)
    if info.sign_in and not any("price" in item for item in items):
        return [], "sign_in_required"
    return items, "" if items else "no_offer"


async def read_pages(fetcher, urls):
    limit = asyncio.Semaphore(3)
    deadline = asyncio.get_running_loop().time() + READ_TIMEOUT_S

    async def one(url):
        try:
            async with asyncio.timeout_at(deadline), limit:
                page = await fetcher.fetch(url)
                if page.content_type != "text/html":
                    return [], "no_offer"
                return await asyncio.to_thread(_products, page)
        except PageError as error:
            if error.status == 401:
                return [], "sign_in_required"
            return [], "refused" if error.status in (403, 429, 451) else "http_error"
        except ServiceError as error:
            return [], error.kind
        except TimeoutError:
            return [], "timeout"
        except (ValueError, AssertionError, RecursionError):
            return [], "unreadable"

    pages = await asyncio.gather(*(one(url) for url in urls))
    found, problems = {}, []
    for i, (items, reason) in enumerate(pages, 1):
        if reason:
            problems.append({"page": i, "site": urlsplit(urls[i - 1]).hostname, "reason": reason})
        for item in items:
            found.setdefault(item["url"], item)
    return list(found.values())[:12], problems
