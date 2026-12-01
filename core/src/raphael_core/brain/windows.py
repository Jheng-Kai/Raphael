DEFAULT_CONTEXT_TOKENS = 64000
KNOWN_CONTEXT_TOKENS = {"claude": 200_000, "codex": 200_000}
CONTEXT_HEADROOM = .80
FRESH_CONTEXT_SHARE = .50


def window_tokens(*candidates):
    return next((value for value in candidates if type(value) is int and value > 0), DEFAULT_CONTEXT_TOKENS)


def fresh_budget(window, reserve=0, byte_limit=None):
    window = window_tokens(window)
    hard, soft = (max(0, int(window * share) - reserve) for share in (CONTEXT_HEADROOM, FRESH_CONTEXT_SHARE))
    if byte_limit is not None:
        hard, soft = min(hard, byte_limit), min(soft, byte_limit)
    return hard, soft


def window_of(model, entries=None):
    cli = model.split("?", 1)[0].split(":")[1] if isinstance(model, str) and model.startswith("cli:") else ""
    try:
        from .catalog import context_window
        from .pricing import builtin_catalog
        listed = context_window(entries or builtin_catalog(), model)
    except Exception:
        listed = None
    return window_tokens(listed, KNOWN_CONTEXT_TOKENS.get(cli))
