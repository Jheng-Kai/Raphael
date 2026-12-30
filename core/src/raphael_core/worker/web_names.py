import re
from urllib.parse import urlsplit

OFFER_SEARCHES = ("search_flights", "search_hotels")
PAGE_READS = ("web_read", "read_offers")
WEB_ACTIONS = ("web_search", *PAGE_READS, *OFFER_SEARCHES)


def page_urls(name, arguments):
    if name == "web_read":
        url = arguments.get("url")
        return [url.strip()] if isinstance(url, str) and url.strip() else []
    urls = arguments.get("urls")
    if set(arguments) != {"urls"} or not isinstance(urls, list) or not 1 <= len(urls) <= 12:
        return []
    try:
        for url in urls:
            if not isinstance(url, str) or len(url) > 2000 or not re.fullmatch(r"https://[^\s\\]+", url):
                return []
            parts = urlsplit(url)
            if not parts.hostname or parts.username is not None:
                return []
    except ValueError:
        return []
    return list(dict.fromkeys(urls))
