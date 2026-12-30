import re
from collections.abc import Sequence

from .plugins import PluginTool

_STOP = frozenset(
    "the and for with you your can what that this from are was were have has not but any all out "
    "into about me my i".split()
)
_WORD = re.compile(r"[a-z0-9]+")
_CJK = re.compile(r"[぀-ヿ㐀-鿿]")
_READING = re.compile(r"^(search|fetch|get|list|read|find|query|retrieve|view)", re.IGNORECASE)


def words(text: str) -> set[str]:
    lowered = text.lower()
    found = {w for w in _WORD.findall(lowered) if len(w) > 2 and w not in _STOP}
    chars = [c for c in lowered if _CJK.match(c)]
    found.update(a + b for a, b in zip(chars, chars[1:], strict=False))
    return found


def _tool_words(tool: PluginTool) -> tuple[set[str], set[str]]:
    name = set(_WORD.findall(tool.name.lower().replace("_", " ").replace("-", " ")))
    return name, words(tool.description) | words(tool.server)


def scored(tools: Sequence[PluginTool], text: str) -> list[tuple[int, PluginTool]]:
    asked = words(text)

    def score(tool: PluginTool) -> int:
        name, rest = _tool_words(tool)
        return 3 * len(asked & name) + len(asked & rest)

    rows = [(score(tool), tool) for tool in tools]
    rows.sort(key=lambda r: (-r[0], not _READING.match(r[1].name), r[1].tier, r[1].name))
    return rows
