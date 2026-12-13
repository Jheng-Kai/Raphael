from .clis import CLI, CLIS

EFFORTS = ("none", "minimal", "low", "medium", "high", "xhigh", "max")
CODEX_ONLY_EFFORTS = ("ultra", "persistent")


def codex_effort_offered(reference: str, model_row) -> bool:
    effort = reference.partition("?effort=")[2]
    row = model_row(reference) if model_row is not None and effort in CODEX_ONLY_EFFORTS else None
    return row is None or bool(row.get("persistent") if effort == "persistent" else effort in row.get("reasoning_efforts", ()))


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


CLI_NAMES = {cli.id: cli.name for cli in CLIS}


def cli_name(reference: str | None) -> str | None:
    if not isinstance(reference, str) or not reference.startswith("cli:"):
        return None
    return CLI_NAMES.get(reference.split("?", 1)[0].split(":", 2)[1])


def compacts_itself(reference: str | None) -> bool:
    if not isinstance(reference, str) or not reference.startswith("cli:"):
        return False
    cli = CLI.get(reference.split("?", 1)[0].split(":", 2)[1])
    return bool(cli and cli.compacts)
