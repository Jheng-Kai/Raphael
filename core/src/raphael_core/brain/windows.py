from ..worker.context import DEFAULT_WINDOW, threshold_tokens

_reported = {}
_catalog = None
_MILLION, _OPENAI_LARGE, _GEMINI = 1_000_000, 1_050_000, 1_048_576
FAMILY_WINDOWS = {
    "claude-fable": _MILLION, "claude-opus-5": _MILLION, "claude-sonnet-5": _MILLION, "claude-opus-4-8": _MILLION,
    "claude-opus-4-7": _MILLION, "claude-opus-4-6": _MILLION, "claude-sonnet-4-6": _MILLION, "claude": 200_000,
    "gpt-6-astra": _OPENAI_LARGE, "gpt-6-1-sol": _OPENAI_LARGE, "gpt-6-1-terra": _OPENAI_LARGE,
    "gpt-6-sol": _OPENAI_LARGE, "gpt-6-luna": _OPENAI_LARGE, "gpt-5-6-luna": _OPENAI_LARGE,
    "gpt-5-6-terra": _OPENAI_LARGE, "gpt-5-6-sol": _OPENAI_LARGE, "gpt-5-5": _OPENAI_LARGE,
    "gpt-5-4-nano": 400_000, "gpt-5-4-mini": 400_000, "gpt-5-4": _OPENAI_LARGE, "gpt-5-3-codex-spark": 128_000,
    "gpt-5-1-chat": 128_000, "gpt-5": 400_000, "gpt-4-1": 1_047_576, "gpt-4": 128_000,
    "gemini": _GEMINI, "gemma-4": 256_000, "gemma4": 256_000, "gemma-3": 131_072, "gemma": 8_192,
    "deepseek-v4": _MILLION, "deepseek-chat": _MILLION, "deepseek-reasoner": _MILLION, "deepseek-flash": _MILLION,
    "deepseek": 128_000, "llama": 131_072,
    "qwen3-8-max": _MILLION, "qwen3-8-flash": _MILLION, "qwen3-7-plus": _GEMINI, "qwen3-6-plus": _GEMINI,
    "qwen3-coder-plus": _MILLION, "qwen3-coder": 262_144, "qwen3-max": 262_144, "qwen": 131_072,
    "minimax-m3": _MILLION, "minimax": 204_800,
    "glm-5-3-flashx": _GEMINI, "glm-5-3": 1_310_720, "glm-5-2": _GEMINI, "glm-5-1": 204_800, "glm-5-turbo": 202_752,
    "glm-5v-turbo": 202_752, "glm-5": 204_800, "glm-4-7-flash": 202_752, "glm-4-7": 204_800, "glm-4-6v": 131_072,
    "glm-4-6": 204_800, "glm": 202_752,
    "grok-composer": 200_000, "grok-build-latest": 500_000, "grok-build": 256_000, "grok-code-fast": 256_000,
    "grok-2-vision": 8_192, "grok-4-fast": 2_000_000, "grok-4-20": 2_000_000, "grok-4-6": 500_000,
    "grok-4-5": 500_000, "grok-4-3": _MILLION, "grok-4": 256_000, "grok-3": 131_072, "grok-2": 131_072,
    "grok": 131_072,
    "kimi-k3": _GEMINI, "kimi": 262_144,
}
_FAMILIES = sorted(FAMILY_WINDOWS, key=len, reverse=True)
ANTIGRAVITY_WINDOWS = {"gemini-4-neon": 524_288}


def use_catalog(entries):
    global _catalog
    _catalog = entries


def catalog():
    from .pricing import builtin_catalog
    return list((_catalog and _catalog()) or builtin_catalog())


def _model_id(model):
    return model.partition("?")[0] if isinstance(model, str) else None


def remember(model, window):
    if _model_id(model) and type(window) is int and window > 0:
        _reported[_model_id(model)] = window


def reported_window(model):
    return _reported.get(_model_id(model))


def antigravity_window(model):
    from .catalog import model_name
    from .model_ref import EFFORTS
    if not (isinstance(model, str) and model.startswith("cli:gemini:")):
        return None
    name = model_name(model)
    family, _, effort = name.rpartition("-")
    return ANTIGRAVITY_WINDOWS.get(family if effort in EFFORTS else name)


def family_window(model):
    from .catalog import model_name
    if not isinstance(model, str):
        return None
    name = model_name(model)
    return next((FAMILY_WINDOWS[family] for family in _FAMILIES if family in name), None)


def known_window(model):
    from .catalog import context_window
    return reported_window(model) or antigravity_window(model) or context_window(catalog(), model) or family_window(model)


def effective_window(model):
    return known_window(model) or DEFAULT_WINDOW


def price_of(model):
    from .catalog import LLM, find, named_entry
    entries = catalog()
    entry = find(entries, LLM, model) or named_entry(entries, model)
    return None if entry is None else entry.price


def fresh_budget(window, reserve=0):
    hard = max(0, threshold_tokens(window) - reserve)
    return hard, hard // 2
