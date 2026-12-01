import re

_NAME = re.compile(r"(?<![\w.:/-])([a-z][a-z0-9]*(?:_[a-z0-9]+)+)(?![\w.:/-])")
_TOOL_WORD = re.compile(r"\b(?:tools?|call(?:s|ed)?|use|uses|invoke|run|calling)\b|工具|呼叫|調用|使用|用|ツール|呼び出", re.I)
LISTED = 80


def known_names() -> frozenset[str]:
    from ..agent.harness_tools import DEFINITIONS as HARNESS
    from ..agent.team import TEAM_TOOLS
    from ..background.snapshot import TAKEN
    from ..computer.tools import PRESENCE_TOOLS
    from ..management import MANAGEMENT_TOOLS

    return frozenset({*HARNESS, *TEAM_TOOLS, *TAKEN, *PRESENCE_TOOLS, *MANAGEMENT_TOOLS})


def unknown_in(prompt: str, available: set[str] | frozenset[str], known: frozenset[str] | None = None) -> list[str]:
    known = known_names() if known is None else known
    found: list[str] = []
    for line in prompt.splitlines():
        for match in _NAME.finditer(line):
            name = match.group(1)
            if name in available or name in found:
                continue
            quoted = line[match.start() - 1:match.start()] == "`" or line[match.end():match.end() + 1] in ("(", "`")
            if name in known or (quoted and _TOOL_WORD.search(line)):
                found.append(name)
    return found


def refusal(unknown: list[str], available: set[str] | frozenset[str]) -> str:
    names = sorted(available)
    listed = ", ".join(names[:LISTED]) + (", ..." if len(names) > LISTED else "")
    return (f"The routine's instructions name {', '.join(unknown)}, which a routine's run does not have, so it could "
            "never follow them. Rewrite them with only the tools a routine has, or without naming a tool "
            "(find_tools finds the rest, and self_check reads the app's own state and recent failures). "
            f"The tools a routine's run has: {listed}.")
