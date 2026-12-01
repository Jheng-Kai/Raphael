import functools
import re
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass

_MIN_LATIN_LETTERS = 3
_MIN_CJK_CHARACTERS = 3
_MAX_EDIT_RATIO = 0.4
_MIN_STEM_LETTERS = 4

_CJK_RANGES = (
    (0x3400, 0x4DBF),
    (0x4E00, 0x9FFF),
    (0xF900, 0xFAFF),
    (0x20000, 0x2FA1F),
    (0x3040, 0x309F),
    (0x30A0, 0x30FF),
    (0x31F0, 0x31FF),
    (0xFF66, 0xFF9F),
    (0x1100, 0x11FF),
    (0x3130, 0x318F),
    (0xAC00, 0xD7AF),
)
_LAST_LATIN = 0x024F

_LATIN_FUNCTION_WORDS = frozenset(
    """
    a an the this that these those some any each every all both either neither such another other
    many much more most few less several
    i me my mine we us our ours you your yours he him his she her hers it its they them their
    theirs who whom whose which what one ones myself yourself himself herself itself ourselves
    themselves
    of in on at to for from by with about as into onto over under after before between through
    during without within against among around up down out off near than like per via upon
    and or but nor so yet if then because while when where though although unless until whether
    how why
    is am are was were be been being do does did done have has had having will would can could
    shall should may might must
    not no yes too two also only even still here there now well again once ever never always
    already maybe really quite rather very just ok okay oh ah um uh hmm yeah yep nope hey hi hello
    thanks please sorry
    """.split()
)
_CJK_FUNCTION_WORDS = frozenset(
    """
    的 了 是 在 這 这 那 我 你 他 她 它 們 们 個 个 有 不 沒 没 和 與 与 就 也 都 還 还 要 會 会 可 能 以
    嗎 吗 呢 吧 啊 喔 欸 嘛 呀 哦 呃 嗯 對 对 好 很 太 把 被 讓 让 給 给 從 从 到 於 于 為 为 因 而 但 如 若
    或 及 之 其 所 著 着 過 过 說 说 去 來 来 上 下 中 裡 里 後 后 前
    我們 我们 你們 你们 他們 他们 她們 她们 它們 它们 這個 这个 那個 那个 這些 这些 那些 什麼 什么
    怎麼 怎么 為什麼 为什么 因為 因为 所以 但是 可是 如果 不過 不过 然後 然后 而且 或者 還是 还是
    已經 已经 可以 沒有 没有 不是 就是 只是 自己 一個 一个 一些 一下 現在 现在 時候 时候 知道
    覺得 觉得 這樣 这样 那樣 那样 這裡 这里 那裡 那里 哪裡 哪里 多少 其實 其实
    の は が を に へ で と も や か ね よ わ ぞ さ です ます でした ました する した して ある いる
    この その あの どの これ それ あれ どれ ここ そこ あそこ こと もの ない なる から まで より
    ので のに けど でも ため など だけ ほど くらい ありません いません
    """.split()
)

_CJK_FUNCTION_WORDS |= frozenset("步驟 步骤 一些 一样 一樣 一直 一起 不会 不再 不是 不會 不能 不要 为什么 什么 什麼 今天 今年 他们 他們 但是 你们 你們 只是 可以 可是 可能 因为 因為 她们 她們 如何 如果 就是 已是 已經 已经 应该 怎么 怎麼 感到 感覺 感觉 應該 我们 我們 所以 明天 明年 昨天 沒有 没有 為什麼 能够 能夠 自己 虽然 覺得 觉得 記得 记得 还是 这个 这些 這些 這個 還是 那个 那些 那個 雖然 需要".split())


def _is_cjk(char: str) -> bool:
    if not char.isalpha():
        return False
    code = ord(char)
    return any(first <= code <= last for first, last in _CJK_RANGES)


def _is_latin_letter(char: str) -> bool:
    return char.isalpha() and ord(char) <= _LAST_LATIN


def _phrase(text: str) -> str:
    return " ".join(text.split()).casefold()


def _compact(text: str) -> str:
    return "".join(char for char in text.casefold() if char.isalnum())


def is_distinctive(form: str) -> bool:
    phrase = _phrase(form)
    if not phrase or phrase in _CJK_FUNCTION_WORDS:
        return False
    latin = sum(_is_latin_letter(char) for char in phrase)
    cjk = sum(_is_cjk(char) for char in phrase)
    words = re.findall(r"[^\W\d_]+", phrase)
    if cjk == 0 and all(word in _LATIN_FUNCTION_WORDS for word in words):
        return False
    return latin >= _MIN_LATIN_LETTERS or cjk >= _MIN_CJK_CHARACTERS


def _edit_distance(first: str, second: str) -> int:
    previous = list(range(len(second) + 1))
    for i, a in enumerate(first, 1):
        current = [i]
        for j, b in enumerate(second, 1):
            current.append(min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a != b)))
        previous = current
    return previous[-1]


_SOUNDEX_DIGITS = {
    **dict.fromkeys("bfpv", "1"),
    **dict.fromkeys("cgjkqsxz", "2"),
    **dict.fromkeys("dt", "3"),
    "l": "4",
    **dict.fromkeys("mn", "5"),
    "r": "6",
}


def _soundex(text: str) -> str:
    letters = "".join(
        char
        for char in unicodedata.normalize("NFKD", text.casefold())
        if char.isascii() and char.isalpha()
    )
    if not letters:
        return ""
    code = letters[0].upper()
    previous = _SOUNDEX_DIGITS.get(letters[0], "")
    for char in letters[1:]:
        digit = _SOUNDEX_DIGITS.get(char, "")
        if digit and digit != previous:
            code += digit
        if char not in "hw":
            previous = digit
    return code[:4].ljust(4, "0")


def _within_edits(first: str, second: str, limit: int) -> bool:
    if abs(len(first) - len(second)) > limit:
        return False
    previous = list(range(len(second) + 1))
    for i, a in enumerate(first, 1):
        current = [i]
        for j, b in enumerate(second, 1):
            current.append(min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a != b)))
        if min(current) > limit:
            return False
        previous = current
    return previous[-1] <= limit


@functools.lru_cache(maxsize=65_536)
def _alike_in_spelling(first: str, second: str) -> bool:
    if first == second:
        return True
    longer, shorter = max(len(first), len(second)), min(len(first), len(second))
    if shorter >= _MIN_STEM_LETTERS and (first in second or second in first):
        return True
    stem = 0
    for a, b in zip(first, second, strict=False):
        if a != b:
            break
        stem += 1
    if stem >= _MIN_STEM_LETTERS and stem * 3 >= shorter * 2:
        return True
    return _within_edits(first, second, int(_MAX_EDIT_RATIO * longer))


def _alike_in_latin(word: str, form: str) -> bool:
    first, second = _compact(word), _compact(form)
    if _alike_in_spelling(first, second):
        return True
    code = _soundex(first)
    return bool(code) and code == _soundex(second)


def _alike_in_cjk(word: str, form: str) -> bool:
    first, second = _compact(word), _compact(form)
    return len(first) == len(second) and any(a == b for a, b in zip(first, second, strict=True))


def is_plausible(word: str, form: str) -> bool:
    first, second = _compact(word), _compact(form)
    if not first or not second:
        return False
    cjk = [any(_is_cjk(char) for char in text) for text in (first, second)]
    if not any(cjk):
        return _alike_in_latin(word, form)
    if all(cjk):
        return _alike_in_cjk(word, form)
    return False


def may_become_rule(word: str, form: str) -> bool:
    return is_distinctive(form) and is_plausible(word, form)


_LATIN_RUN = re.compile(r"[0-9A-Za-zÀ-ɏ]+")
_LATIN_PHRASE = re.compile(r"[0-9A-Za-zÀ-ɏ]+(?:[\s\-_.'’]+[0-9A-Za-zÀ-ɏ]+)*")
_MAX_WINDOW_RUNS = 3


@dataclass(frozen=True)
class _Windows:
    has_cjk: bool
    joined: str
    texts: frozenset[str]
    by_length: dict[int, list[str]]
    by_stem: dict[str, list[str]]
    codes: frozenset[str]


@functools.lru_cache(maxsize=4)
def _windows(text: str) -> _Windows:
    texts: set[str] = set()
    for phrase in _LATIN_PHRASE.findall(text):
        runs = [_compact(run) for run in _LATIN_RUN.findall(phrase)]
        texts.update(
            "".join(runs[start:end])
            for start in range(len(runs))
            for end in range(start + 1, min(start + _MAX_WINDOW_RUNS, len(runs)) + 1)
        )
    by_length: dict[int, list[str]] = {}
    by_stem: dict[str, list[str]] = {}
    for window in texts:
        by_length.setdefault(len(window), []).append(window)
        if len(window) >= _MIN_STEM_LETTERS:
            by_stem.setdefault(window[:_MIN_STEM_LETTERS], []).append(window)
    return _Windows(
        has_cjk=any(_is_cjk(char) for char in text),
        joined="".join(map(_compact, _LATIN_PHRASE.findall(text))),
        texts=frozenset(texts),
        by_length=by_length,
        by_stem=by_stem,
        codes=frozenset(filter(None, map(_soundex, texts))),
    )


def _heard_like(part: str, windows: _Windows) -> bool:
    if part in windows.texts or _soundex(part) in windows.codes:
        return True
    if len(part) >= _MIN_STEM_LETTERS and part in windows.joined:
        return True
    candidates = {
        part[start:end]
        for start in range(len(part))
        for end in range(start + _MIN_STEM_LETTERS, len(part) + 1)
    } & windows.texts
    candidates.update(windows.by_stem.get(part[:_MIN_STEM_LETTERS], ()))
    for length, texts in windows.by_length.items():
        if abs(length - len(part)) <= _MAX_EDIT_RATIO * max(length, len(part)):
            candidates.update(texts)
    return any(_alike_in_spelling(part, window) for window in candidates)


_SPAN_MIN_LETTERS = 4
_SPAN_EDITS_SHORT = 1
_SPAN_EDITS_LONG = 2
_SPAN_SHORT_LETTERS = 6


def _latin_windows(text: str) -> list[tuple[str, int]]:
    windows: list[tuple[str, int]] = []
    for phrase in _LATIN_PHRASE.finditer(text):
        runs = list(_LATIN_RUN.finditer(phrase.group()))
        for start in range(len(runs)):
            for end in range(start + 1, min(start + _MAX_WINDOW_RUNS, len(runs)) + 1):
                span = phrase.group()[runs[start].start() : runs[end - 1].end()]
                windows.append((span, end - start))
    return windows


def _inflected(first: str, second: str) -> bool:
    return any(longer == shorter + end for longer, shorter in ((first, second), (second, first))
               for end in ("s", "es"))


def _near_spelling(word: str, span: str, runs: int) -> bool:
    target, found = _compact(word), _compact(span)
    if len(target) < _SPAN_MIN_LETTERS or len(found) < _SPAN_MIN_LETTERS:
        return False
    if found == target:
        return runs > 1 and len(word.split()) < runs
    if found[0] != target[0] or _inflected(found, target):
        return False
    if found.startswith(target) or target.startswith(found) or found.endswith(target) or target.endswith(found):
        return False
    longer = max(len(found), len(target))
    limit = _SPAN_EDITS_SHORT if longer <= _SPAN_SHORT_LETTERS else _SPAN_EDITS_LONG
    return _within_edits(found, target, limit)


def _holds(text: str, form: str) -> bool:
    if not form:
        return False
    if not _LATIN_RUN.search(form[0] + form[-1]):
        return form in text
    pattern = r"(?<![0-9A-Za-zÀ-ɏ])" + re.escape(form) + r"(?![0-9A-Za-zÀ-ɏ])"
    return re.search(pattern, text, re.IGNORECASE) is not None


def misheard_spans(
    word: str, text: str, forms: Sequence[str] = (), others: Sequence[str] = ()
) -> list[str]:
    spans = [form for form in forms if _holds(text, form)]
    if not any(_is_cjk(char) for char in word):
        taken = {_compact(other) for other in others} | {_compact(word)}
        for span, runs in _latin_windows(text):
            if (_compact(span) not in taken or _compact(span) == _compact(word)) and _near_spelling(
                word, span, runs
            ):
                spans.append(span)
    kept: list[str] = []
    for span in spans:
        if span.casefold() not in {k.casefold() for k in kept}:
            kept.append(span)
    return kept


def may_be_heard_in(word: str, text: str, forms: Sequence[str] = ()) -> bool:
    windows = _windows(text)
    if not windows.has_cjk:
        return True
    if any(_is_cjk(char) for char in word):
        return any(form and form in text for form in forms)
    compact_text = _compact(text)
    if any(key and key in compact_text for key in map(_compact, forms)):
        return True
    parts = {_compact(word)} | {
        key for key in map(_compact, word.split()) if len(key) >= _MIN_LATIN_LETTERS
    }
    return any(_heard_like(part, windows) for part in parts if part)
