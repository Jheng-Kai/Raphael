EFFORTS = ("none", "minimal", "low", "medium", "high", "xhigh", "max")


def split_api_ref(reference: str) -> tuple[str, str | None]:
    if reference.startswith("cli:"):
        return reference, None
    model, separator, effort = reference.partition("?effort=")
    if separator and (not model or effort not in EFFORTS):
        raise ValueError("Invalid model reasoning effort")
    return model.removeprefix("@openrouter:"), effort if separator else None


def api_ref(reference: str) -> str:
    model, effort = split_api_ref(reference)
    return model + (f"?effort={effort}" if effort is not None else "")


def short_name(reference: str) -> str:
    return reference.split("?", 1)[0].rsplit(":", 1)[-1].rsplit("/", 1)[-1]


CLI_NAMES = {"claude": "Claude Code", "codex": "Codex CLI", "gemini": "Antigravity", "cursor": "Cursor"}


def cli_name(reference: str | None) -> str | None:
    if not isinstance(reference, str) or not reference.startswith("cli:"):
        return None
    return CLI_NAMES.get(reference.split("?", 1)[0].split(":", 2)[1])
