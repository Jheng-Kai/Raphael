TEXT_BUDGET = 15_000
_HEAD_SHARE = 0.75
HELPER_FAILURES = frozenset(("not_configured", "auth", "credits", "timeout", "network", "rate_limit",
                             "http_error", "vision_unsupported", "missing_secret", "no_key"))


class ServiceError(Exception):
    def __init__(self, kind: str, *, service: str | None = None) -> None:
        super().__init__(kind)
        self.kind = kind
        self.service = service


def fit(text: str, budget: int = TEXT_BUDGET) -> tuple[str, bool]:
    if len(text) <= budget:
        return text, False
    head = int(budget * _HEAD_SHARE)
    tail = budget - head
    left_out = len(text) - head - tail
    footer = (
        f"[Cut short: the text had {len(text)} characters; {left_out} in the middle were left out.]"
    )
    return f"{text[:head].rstrip()}\n\n[…]\n\n{text[-tail:].lstrip()}\n\n{footer}", True
