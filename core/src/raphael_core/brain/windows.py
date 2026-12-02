from ..worker.context import DEFAULT_WINDOW, threshold_tokens

_reported = {}
_catalog = None


def use_catalog(entries):
    global _catalog
    _catalog = entries


def _model_id(model):
    return model.partition("?")[0] if isinstance(model, str) else None


def remember(model, window):
    if _model_id(model) and type(window) is int and window > 0:
        _reported[_model_id(model)] = window


def reported_window(model):
    return _reported.get(_model_id(model))


def known_window(model):
    from .catalog import context_window
    from .pricing import builtin_catalog
    return reported_window(model) or context_window((_catalog and _catalog()) or builtin_catalog(), model)


def effective_window(model):
    return known_window(model) or DEFAULT_WINDOW


def fresh_budget(window, reserve=0):
    hard = max(0, threshold_tokens(window) - reserve)
    return hard, hard // 2
