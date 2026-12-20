import re

_NAME = re.compile(r"`([a-zA-Z][\w-]*)`|(?<![\w.:/-])([a-zA-Z][\w-]*)\(")
LISTED = 80


def known_names() -> frozenset[str]:
    from ..background.snapshot import TAKEN
    from ..management import MANAGEMENT_TOOLS

    return TAKEN | MANAGEMENT_TOOLS


def unknown_in(prompt: str, available: set[str] | frozenset[str], known: frozenset[str] | None = None) -> list[str]:
    known = known_names() if known is None else known
    found = []
    for match in _NAME.finditer(prompt):
        name = match[1] or match[2]
        if name in known and name not in available and name not in found:
            found.append(name)
    return found


def refusal(unknown: list[str], available: set[str] | frozenset[str]) -> str:
    names = sorted(available)
    listed = ", ".join(names[:LISTED]) + (", ..." if len(names) > LISTED else "")
    return (f"The routine's instructions name {', '.join(unknown)}, which a routine's run does not have, so it could "
            "never follow them. Rewrite them with only the tools a routine has, or without naming a tool "
            "(find_tools finds the rest, and self_check reads the app's own state and recent failures). "
            f"The tools a routine's run has: {listed}.")
