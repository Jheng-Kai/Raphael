import math
import re
import unicodedata
from dataclasses import dataclass

_CJK_CLASS = (
    "぀-ヿ"
    "㐀-䶿"
    "一-鿿"
    "가-힯"
    "豈-﫿"
    "ｦ-ﾟ"
    "\U00020000-\U0002ffff"
)
_CJK_RUN = re.compile(f"[{_CJK_CLASS}]+")
_CJK_CHAR = re.compile(f"[{_CJK_CLASS}]")
_SEGMENT = re.compile(f"[{_CJK_CLASS}]+|[^\\W_{_CJK_CLASS}]+")


def normalized(text: str) -> str:
    return unicodedata.normalize("NFKC", text).casefold()


@dataclass(frozen=True)
class Terms:
    pairs: str
    chars: str


def _pairs(run: str) -> list[str]:
    if len(run) == 1:
        return [run]
    return [run[i : i + 2] for i in range(len(run) - 1)]


def tokens(text: str) -> list[str]:
    found: list[str] = []
    for segment in _SEGMENT.findall(normalized(text)):
        if _CJK_RUN.fullmatch(segment):
            found.extend(_pairs(segment))
        else:
            found.append(segment)
    return found


def parts(text: str) -> list[str]:
    found: list[str] = []
    for segment in _SEGMENT.findall(normalized(text)):
        found.extend(segment if _CJK_RUN.fullmatch(segment) else (segment,))
    return found


def marks(text: str) -> set[str]:
    return set(parts(text))


def index_terms(*texts: str | None) -> Terms:
    pairs: list[str] = []
    chars: list[str] = []
    for text in texts:
        if not text:
            continue
        pairs.extend(tokens(text))
        chars.extend(_CJK_CHAR.findall(normalized(text)))
    return Terms(" ".join(pairs), " ".join(chars))


@dataclass(frozen=True)
class QueryWord:
    text: str
    pairs: tuple[str, ...]
    char: str | None = None


def query_words(query: str, *, limit: int | None = 8) -> list[QueryWord]:
    words: list[QueryWord] = []
    seen: set[str] = set()
    for word in normalized(query).split():
        terms = tuple(tokens(word))
        if not terms or word in seen:
            continue
        seen.add(word)
        char = terms[0] if len(terms) == 1 and _CJK_CHAR.fullmatch(terms[0]) else None
        words.append(QueryWord(word, terms, char))
        if limit is not None and len(words) >= limit:
            break
    return words


def fts_quote(term: str) -> str:
    return '"' + term.replace('"', '""') + '"'


_CHARS_PER_TOKEN = 4.0


def estimate_tokens(text: str | None) -> int:
    if not text:
        return 0
    cjk = len(_CJK_CHAR.findall(text))
    return cjk + math.ceil((len(text) - cjk) / _CHARS_PER_TOKEN)
