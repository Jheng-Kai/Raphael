from urllib.parse import urlsplit

_PORTS = {"https": 443, "http": 80}


def _server(url: str) -> tuple:
    try:
        parts = urlsplit(url)
        return parts.scheme, (parts.hostname or "").rstrip("."), parts.port or _PORTS.get(parts.scheme)
    except ValueError:
        return (url,)


def same_server(first: str, second: str) -> bool:
    return _server(first) == _server(second)
