import json
import re
from html.parser import HTMLParser
from urllib.parse import parse_qs, urljoin, urlsplit

from .common import ServiceError
from .fetch import PageFetcher, checked_url, decoded, is_public


class Metadata(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.product = None
        self.icons: set[str] = set()
        self.linked = False
        self.meta: dict[str, str] = {}
        self.title = ""
        self.in_title = False

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if tag == "script":
            self.linked = (values.get("type") or "").lower().strip() == "application/ld+json"
        if tag == "link" and "icon" in (values.get("rel") or "").lower().split() and values.get("href"):
            self.icons.add(values["href"])
        if tag == "meta":
            key = values.get("property") or values.get("name")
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
        if self.linked and not self.product:
            self.product = _declared_product(data)
        if self.in_title:
            self.title = (self.title + data)[:300]

    def product_facts(self, base: str) -> dict:
        return _product_facts(self.product, self.meta, base)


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


def _declared_product(data):
    if len(data) > 512_000:
        return None
    try:
        root = json.loads(data)
    except (ValueError, RecursionError):
        return None
    nodes = root if isinstance(root, list) else [root]
    for node in nodes:
        if not isinstance(node, dict):
            continue
        graph = node.get("@graph")
        if isinstance(graph, list):
            nodes.extend(graph)
        if isinstance(entity := node.get("mainEntity"), dict):
            nodes.append(entity)
        kind = node.get("@type")
        if any(_text(t).rsplit("/", 1)[-1] == "Product" for t in (kind if isinstance(kind, list) else [kind])):
            return node
    return None


def _first(value):
    return next(iter(value), None) if isinstance(value, list) else value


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


def _product_facts(product, meta, base):
    if not product and meta.get("og:type") not in ("product", "product.item") and not any(
            key.startswith(("product:price:", "og:price:")) for key in meta):
        return {}
    item = product or {}
    offer = _first(item.get("offers"))
    offer = offer if isinstance(offer, dict) else {}
    price = _number(offer.get("price", meta.get("product:price:amount", meta.get("og:price:amount"))))
    currency = _text(offer.get("priceCurrency") or meta.get("product:price:currency") or meta.get("og:price:currency")).upper()
    image = _first(item.get("image")) or meta.get("og:image")
    if isinstance(image, dict):
        image = image.get("contentUrl") or image.get("url")
    rating = item.get("aggregateRating")
    stars = _number(rating.get("ratingValue") if isinstance(rating, dict) else meta.get("product:rating:value"))
    status = _text(offer.get("availability") or meta.get("product:availability")).rsplit("/", 1)[-1].lower().replace(" ", "")
    data = {
        "title": _text(item.get("name")) or _text(meta.get("og:title")),
        "url": _address(item.get("url") or offer.get("url") or meta.get("og:url"), base),
        "photo": _address(image, base),
        "price": price,
        "currency": currency if re.fullmatch("[A-Z]{3}", currency) else None,
        "rating": stars if stars is not None and 0 <= stars <= 5 else None,
        "sold_out": {"instock": False, "available": False, "outofstock": True, "soldout": True, "discontinued": True}.get(status),
    }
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
