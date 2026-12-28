import json
import re
from html.parser import HTMLParser
from urllib.parse import parse_qs, urljoin, urlsplit

from .common import ServiceError
from .fetch import PageFetcher, checked_url, decoded, is_public


class Metadata(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.products = []
        self.sign_in = False
        self.icons: set[str] = set()
        self.linked = False
        self.meta: dict[str, str] = {}
        self.title = ""
        self.in_title = False

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if tag == "script":
            self.linked = (values.get("type") or "").split(";")[0].lower().strip() == "application/ld+json"
        if tag == "html" and values.get("lang"):
            self.meta["lang"] = values["lang"]
        if tag == "input" and (values.get("type") or "").lower() == "password":
            self.sign_in = True
        if tag == "link" and "icon" in (values.get("rel") or "").lower().split() and values.get("href"):
            self.icons.add(values["href"])
        if tag == "meta":
            key = values.get("property") or values.get("name") or values.get("itemprop")
            value = values.get("content")
            if key and value:
                self.meta.setdefault(key.lower(), " ".join(value.split())[:1000])
        self.in_title = self.in_title or tag == "title"

    def handle_endtag(self, tag):
        if tag == "script":
            self.linked = False
        if tag == "title":
            self.in_title = False

    def handle_data(self, data):
        if self.linked and len(self.products) < 48:
            self.products.extend(_declared_products(data))
        if self.in_title:
            self.title = (self.title + data)[:300]

    def product_facts(self, base: str) -> dict:
        return next(self.product_rows(base), {})

    def product_rows(self, base):
        if not self.products:
            if self.meta.get("og:type") in ("product", "product.item") or any(
                    key.startswith(("product:price:", "og:price:")) for key in self.meta):
                yield _product_facts({}, self.meta, base)
            return
        for item, listed in self.products[:48]:
            if listed or len(self.products) > 1:
                meta = {k: self.meta[k] for k in ("lang", "og:locale", "pricecurrency", "product:price:currency",
                                                   "og:price:currency") if k in self.meta}
                facts = _product_facts(item, meta, base)
                if facts.get("url") and facts["url"] != base:
                    yield facts
            else:
                yield _product_facts(item, self.meta, base)


def asset(url: str, base: str) -> str | None:
    try:
        parsed = checked_url(urljoin(base, url))
    except (ServiceError, ValueError):
        return None
    host = parsed.host.lower()
    if host == "localhost" or host.endswith((".localhost", ".local")):
        return None
    import ipaddress
    try:
        ipaddress.ip_address(host)
    except ValueError:
        pass
    else:
        if not is_public(host):
            return None
    return str(parsed)


def _text(value):
    return " ".join(value.split())[:300] if isinstance(value, str) else ""


def _array(value):
    return value if isinstance(value, list) else [value]


def _types(row):
    return {_text(name).rsplit("/", 1)[-1] for name in _array(row.get("@type"))}


def _declared_products(data):
    if len(data) > 512_000:
        return
    try:
        root = json.loads(data)
    except (ValueError, RecursionError):
        return
    nodes = [node for node in _array(root) if isinstance(node, dict)]
    for node in nodes:
        for key in ("@graph", "mainEntity"):
            nodes.extend(x for x in _array(node.get(key)) if isinstance(x, dict))
    index = {node["@id"]: node for node in nodes if isinstance(node.get("@id"), str)}

    def resolve(value):
        if isinstance(value, str):
            return index.get(value, {"url": value})
        if isinstance(value, dict):
            return {**index.get(_text(value.get("@id")), {}), **value}
        return {}

    def product(row):
        if _types(row) & {"Offer", "AggregateOffer"}:
            return {**resolve(row.get("itemOffered")), "offers": row}
        return {**row, "offers": [resolve(x) for x in _array(row.get("offers")) if isinstance(x, dict)]}

    lists = [node for node in nodes if "ItemList" in _types(node)]
    if lists:
        for node in lists:
            for element in _array(node.get("itemListElement"))[:48]:
                row = resolve(element)
                item = product({**row, **resolve(row.get("item"))})
                if item.get("url") or item.get("offers"):
                    yield item, True
        return
    products = [node for node in nodes if "Product" in _types(node)]
    for node in (products or [node for node in nodes if _types(node) & {"Offer", "AggregateOffer"}])[:48]:
        yield product(node), False


def _number(value):
    if type(value) not in (int, float, str) or not re.fullmatch(r"[0-9]{1,16}(?:\.[0-9]{1,8})?", str(value)):
        return None
    return float(value)


def _address(value, base):
    if not isinstance(value, str) or not value or len(value) > 2048 or re.search(r"[\s\\\x00-\x1f]", value):
        return None
    try:
        parsed = urlsplit(value)
        if parsed.scheme and not parsed.netloc:
            return None
        return asset(value, base)
    except ValueError:
        return None


_CURRENCIES = {
    "USD": "US", "CAD": "CA", "GBP": "GB", "AUD": "AU", "NZD": "NZ", "JPY": "JP", "CNY": "CN",
    "TWD": "TW", "HKD": "HK", "KRW": "KR", "SGD": "SG", "THB": "TH", "VND": "VN", "IDR": "ID",
    "INR": "IN", "PHP": "PH", "MYR": "MY", "BRL": "BR", "MXN": "MX", "TRY": "TR", "RUB": "RU",
    "CHF": "CH", "SEK": "SE", "NOK": "NO", "DKK": "DK", "PLN": "PL", "CZK": "CZ",
    "EUR": "AT BE BG CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK",
}
_BY_REGION = {region: code for code, regions in _CURRENCIES.items() for region in regions.split()}


def _currency(offer, meta):
    value = offer.get("priceCurrency") or meta.get("product:price:currency") or meta.get("og:price:currency") or meta.get("pricecurrency")
    if value:
        code = _text(value).upper()
        return code if re.fullmatch("[A-Z]{3}", code) and code not in ("XXX", "XTS") else None
    locale = meta.get("og:locale") or meta.get("lang", "")
    if match := re.fullmatch(r"[A-Za-z]{2,3}(?:[-_][A-Za-z]{4})?[-_]([A-Za-z]{2})", locale):
        return _BY_REGION.get(match[1].upper())


def _offer(row, meta):
    price = _number(row.get("price") if row.get("price") is not None else row.get("lowPrice"))
    status = _text(row.get("availability") or meta.get("product:availability") or meta.get("og:availability"))
    status = re.sub(r"[ _-]", "", status.rsplit("/", 1)[-1].lower())
    return {
        "price": price if price and price <= 1e12 else None,
        "currency": _currency(row, meta),
        "sold_out": {"instock": False, "available": False, "outofstock": True, "soldout": True, "discontinued": True}.get(status),
        "url": row.get("url"),
    }


def _product_address(value, base):
    if not isinstance(value, str) or not value:
        return None
    page = urlsplit(base)
    first, slash, _ = value.partition("/")
    if first.lower() == page.hostname or slash and "." in first and first not in (".", ".."):
        value = "//" + value
    address = _address(value, base)
    if not address:
        return None
    target = urlsplit(address)
    if target.hostname != page.hostname:
        return None
    if page.scheme == "https" and target.path == page.path:
        if target.scheme == "http" or value.startswith("//") or not target.query and not urlsplit(value).scheme:
            return base
    return address if target.scheme == "https" else None


def _product_facts(item, meta, base):
    rows = [row for row in _array(item.get("offers")) if isinstance(row, dict)]
    offers = []
    for row in rows or [item]:
        children = [child for child in _array(row.get("offers")) if isinstance(child, dict)]
        offers.extend(_offer({**row, **child}, meta) for child in children)
        offers.append(_offer(row, meta))
    if not any(offer["price"] for offer in offers):
        price = meta.get("product:price:amount") or meta.get("og:price:amount")
        if price:
            offers.append(_offer({"price": price}, meta))
    offer = min(offers, key=lambda x: (not x["price"], not x["currency"], bool(x["sold_out"]), x["sold_out"] is None))
    image = next(iter(_array(item.get("image"))), None) or meta.get("og:image")
    if isinstance(image, dict):
        image = image.get("contentUrl") or image.get("url")
    rating = item.get("aggregateRating")
    stars = _number(rating.get("ratingValue") if isinstance(rating, dict) else meta.get("product:rating:value"))
    brand = item.get("brand") or meta.get("product:brand")
    data = {
        "title": _text(item.get("name")) or _text(meta.get("og:title")),
        "brand": _text(brand.get("name") if isinstance(brand, dict) else brand),
        "url": _product_address(item.get("url") or offer["url"] or meta.get("og:url"), base),
        "photo": _address(image, base),
        "rating": stars if stars is not None and 0 <= stars <= 5 else None,
        "sold_out": offer["sold_out"],
    }
    if offer["price"] and offer["currency"]:
        data.update(price=offer["price"], currency=offer["currency"])
    return {k: v for k, v in data.items() if v is not None and v != ""}


def youtube_id(url: str) -> str | None:
    parsed = urlsplit(url)
    host = (parsed.hostname or "").lower()
    if host in ("youtu.be", "www.youtu.be"):
        value = parsed.path.strip("/")
    elif host in ("youtube.com", "www.youtube.com", "m.youtube.com", "www.youtube-nocookie.com"):
        value = parse_qs(parsed.query).get("v", [""])[0]
        if parsed.path.startswith(("/embed/", "/shorts/", "/live/")):
            value = parsed.path.split("/")[2]
    else:
        return None
    return value if re.fullmatch(r"[A-Za-z0-9_-]{11}", value) else None


async def preview(url: str, fetcher: PageFetcher) -> dict:
    checked_url(url)
    fetched = await fetcher.fetch(url)
    parsed = urlsplit(fetched.url)
    video = youtube_id(fetched.url)
    path = parsed.path.lower()
    kind = "video" if video else "pdf" if fetched.content_type == "application/pdf" or path.endswith(".pdf") else "image" if fetched.content_type.startswith("image/") or path.endswith((".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif")) else "link"
    info = Metadata()
    if fetched.content_type == "text/html":
        info.feed(decoded(fetched))
    meta = info.meta
    product = info.product_facts(fetched.url)
    thumbnail = product.get("photo") or (asset(meta["og:image"], fetched.url) if meta.get("og:image") else None)
    if thumbnail and (re.search(r"(?:^|[/_.-])(?:favicon|icon|logo)(?:[/_.-]|$)", urlsplit(thumbnail).path, re.I)
                      or any(thumbnail == _address(icon, fetched.url) for icon in info.icons)):
        thumbnail = None
    if thumbnail:
        try:
            thumbnail = await fetcher.public_url(thumbnail)
        except ServiceError:
            thumbnail = None
    return {
        "type": kind, "url": fetched.url,
        "title": meta.get("og:title") or " ".join(info.title.split()) or parsed.hostname or url,
        "site": meta.get("og:site_name") or parsed.hostname or "",
        "description": meta.get("og:description") or meta.get("description", ""),
        "thumbnail": fetched.url if kind == "image" else thumbnail,
        "embed": f"https://www.youtube-nocookie.com/embed/{video}" if video else None,
    }
