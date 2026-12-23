import difflib
import functools
import json
import re
import string
from collections.abc import Callable, Iterator, Sequence

import opencc

_SENTENCE = re.compile(r"[^。！？!?\n]+[。！？!?\n]*|[。！？!?\n]+")


def _in_blocks(*blocks: tuple[int, int]) -> re.Pattern[str]:
    return re.compile("[" + "".join(f"{chr(first)}-{chr(last)}" for first, last in blocks) + "]")


_HIRAGANA_BLOCK = (0x3040, 0x309F)
_HIRAGANA = _in_blocks(_HIRAGANA_BLOCK)
_CJK = _in_blocks(
    _HIRAGANA_BLOCK,
    (0x30A0, 0x30FF),
    (0x31F0, 0x31FF),
    (0xFF66, 0xFF9F),
    (0x3400, 0x4DBF),
    (0x4E00, 0x9FFF),
    (0xF900, 0xFAFF),
)

_JAPANESE_PERCENT = 10
_JAPANESE_MIN_HIRAGANA = 3

_ASCII_LETTERS_AND_DIGITS = string.ascii_letters + string.digits


@functools.cache
def _converter() -> opencc.OpenCC:
    return opencc.OpenCC("s2twp.json")


_TO_TRADITIONAL = {"zh-TW": "s2twp.json", "zh-HK": "s2hk.json", "yue-HK": "s2hk.json"}
CHINESE_VARIANTS = ("zh-TW", "zh-HK", "zh-CN", "yue-HK")


@functools.cache
def _opencc(config: str) -> opencc.OpenCC:
    return _converter() if config == "s2twp.json" else opencc.OpenCC(config)


def _checked_variant(chinese: str | None) -> str | None:
    if chinese is not None and chinese not in CHINESE_VARIANTS:
        raise ValueError(f"Unknown Chinese variant {chinese!r}: use {', '.join(CHINESE_VARIANTS)}")
    return chinese


def _is_japanese(sentence: str) -> bool:
    hiragana = len(_HIRAGANA.findall(sentence))
    cjk = len(_CJK.findall(sentence))
    return hiragana >= _JAPANESE_MIN_HIRAGANA and hiragana * 100 >= _JAPANESE_PERCENT * cjk


def to_taiwan_traditional(text: str) -> str:
    return _convert_sentences(text, _converter())


def _convert_sentences(text: str, converter: opencc.OpenCC) -> str:
    return "".join(
        sentence if _is_japanese(sentence) else converter.convert(sentence)
        for sentence in _SENTENCE.findall(text)
    )


def to_chinese_variant(text: str, chinese: str | None) -> str:
    chinese = _checked_variant(chinese)
    if chinese is None:
        return text
    if chinese == "zh-CN":
        return _convert_sentences(text, _to_simplified())
    return _convert_sentences(text, _opencc(_TO_TRADITIONAL[chinese]))


_SHARED_CHARACTERS = frozenset(
    "㐹万丑丰了于云亘仆仇价仿伙余佛佣俊修借僵克党具冢冬准凌几凶出划刮制千升卜占卷厂厘"
    "只台叶吁吃合吊同后向吣呆周咨咸咽哄唇喂噪回困坐坯堤夫夸奸姜娘它家尸局岩岳巨布帘席"
    "干幸广庵弦彩征御志念恤愈愿戚扇才扎托扣折抵拐拿挂挨挽捆捍据搜斗斤斫旋昆暗曲札朱朴"
    "杆杠杯杰松板极果柜栗核梁棱檗欲沈沾泛注浚涂涌淀游溪漓澄焰熏狸玩琅璇症皂矩确硷私秋"
    "种穗筑筱糊系累耇胄背胜胡腊腌膻致舍芸苔苹范荐蒙蔑藤虫蚝蜡蝎表谷豆象跖辟适郁酸采里"
    "雇雕面"
)

_FIRST_CJK = 0x2E80


@functools.cache
def _to_simplified() -> opencc.OpenCC:
    return opencc.OpenCC("t2s.json")


def to_simplified(text: str) -> str:
    return _to_simplified().convert(text)


@functools.cache
def _to_mainland() -> opencc.OpenCC:
    return opencc.OpenCC("tw2sp.json")


def to_mainland(text: str) -> str:
    return _to_mainland().convert(text)


@functools.lru_cache(maxsize=8192)
def _is_simplified_only(char: str, config: str = "s2twp.json") -> bool:
    return (
        ord(char) >= _FIRST_CJK
        and char not in _SHARED_CHARACTERS
        and _opencc(config).convert(char) != char
    )


@functools.lru_cache(maxsize=8192)
def _is_traditional_only(char: str) -> bool:
    return ord(char) >= _FIRST_CJK and _to_simplified().convert(char) != char


def _convert_simplified_words(sentence: str, config: str = "s2twp.json") -> str:
    def simplified_only(char: str) -> bool:
        return _is_simplified_only(char, config)

    if not any(map(simplified_only, sentence)):
        return sentence
    converted = _opencc(config).convert(sentence)
    if not any(map(_is_traditional_only, sentence)):
        return converted
    pieces: list[str] = []
    changed_from: list[str] = []
    changed_to: list[str] = []

    def take_changes() -> None:
        before = "".join(changed_from)
        pieces.append("".join(changed_to) if any(map(simplified_only, before)) else before)
        changed_from.clear()
        changed_to.clear()

    matcher = difflib.SequenceMatcher(None, sentence, converted, autojunk=False)
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            take_changes()
            pieces.append(sentence[i1:i2])
        else:
            changed_from.append(sentence[i1:i2])
            changed_to.append(converted[j1:j2])
    take_changes()
    return "".join(pieces)


def convert_leftover_simplified(text: str, config: str = "s2twp.json") -> str:
    return "".join(
        sentence if _is_japanese(sentence) else _convert_simplified_words(sentence, config)
        for sentence in _SENTENCE.findall(text)
    )


def convert_leftover_traditional(text: str) -> str:
    return "".join(
        _to_simplified().convert(sentence)
        if not _is_japanese(sentence) and any(map(_is_traditional_only, sentence))
        else sentence
        for sentence in _SENTENCE.findall(text)
    )


_ASCII_LOWER = str.maketrans(string.ascii_uppercase, string.ascii_lowercase)


def replacement_key(text: str) -> str:
    return text.translate(_ASCII_LOWER)


def _misheard_pattern(misheard: str) -> re.Pattern[str]:
    letters_and_digits = f"[{_ASCII_LETTERS_AND_DIGITS}]"
    not_after = f"(?<!{letters_and_digits})" if misheard[0] in _ASCII_LETTERS_AND_DIGITS else ""
    not_before = f"(?!{letters_and_digits})" if misheard[-1] in _ASCII_LETTERS_AND_DIGITS else ""
    return re.compile(not_after + re.escape(misheard) + not_before, re.IGNORECASE | re.ASCII)


def _window(start: int, end: int, word: str) -> tuple[int, int]:
    return max(0, start - len(word) + 1), end + len(word) - 1


def _overlaps_word(text: str, start: int, end: int, word: str) -> bool:
    return text.find(word, *_window(start, end, word)) != -1


def _apply_rule(text: str, misheard: str, word: str) -> str:
    pattern = _misheard_pattern(misheard)
    protect_word = len(word) >= len(misheard)
    word_in_any_case = re.compile(re.escape(word), re.IGNORECASE | re.ASCII)
    pieces: list[str] = []
    copied = 0
    position = 0
    while (match := pattern.search(text, position)) is not None:
        start, end = match.span()
        first, last = start, end
        if protect_word:
            if _overlaps_word(text, start, end, word):
                position = start + 1
                continue
            other_case = word_in_any_case.search(text, *_window(start, end, word))
            if other_case is not None:
                first, last = other_case.span()
                if first < copied or _overlaps_word(text, first, last, word):
                    position = start + 1
                    continue
        pieces.append(text[copied:first])
        pieces.append(word)
        copied = position = last
    pieces.append(text[copied:])
    return "".join(pieces)


def apply_replacements(text: str, rules: Sequence[tuple[str, str]]) -> str:
    for misheard, word in rules:
        if misheard:
            text = _apply_rule(text, misheard, word)
    return text


_LATIN_TOKEN = re.compile(r"[0-9A-Za-zÀ-ɏ]+")
_SPLIT_GAP = re.compile(r"[ \t\-]+")
_WORD_GAP = re.compile(r"[ \t]+")
_MAX_SPLIT = 3


def _compact_key(text: str) -> str:
    return "".join(char for char in text.casefold() if char.isalnum())


def _cjk_mark(char: str) -> bool:
    return "　" <= char <= "〿" or "＀" <= char <= "￯"


def _in_cjk_text(text: str, start: int, end: int) -> bool:
    from .mishearing import _is_cjk

    def nearest(indices) -> str | None:
        for i in indices:
            if text[i].isalnum() or _cjk_mark(text[i]):
                return text[i]
        return None

    before, after = nearest(range(start - 1, -1, -1)), nearest(range(end, len(text)))
    sides = [char for char in (before, after) if char is not None]
    return bool(sides) and all(_is_cjk(char) or _cjk_mark(char) for char in sides)


_MIN_RESPELLED_LETTERS = 5


def _spelled_as(texts: list[str], gaps: list[str], targets: dict[str, str]) -> str | None:
    from .mishearing import _LATIN_FUNCTION_WORDS

    word = targets.get("".join(text.casefold() for text in texts))
    if word is None:
        return None
    parts = word.split()
    if len(parts) == len(texts):
        same = all(_WORD_GAP.fullmatch(gap) for gap in gaps) and all(
            text.casefold() == part.casefold() for text, part in zip(texts, parts, strict=True)
        )
        return word if same else None
    if len(parts) == 1 and all(_SPLIT_GAP.fullmatch(gap) for gap in gaps) and not any(
        text.casefold() in _LATIN_FUNCTION_WORDS for text in texts
    ):
        return word
    return None


_PLURAL_ENDINGS = ("es", "s")
_MIN_PLURAL_STEM_LETTERS = 3


def _plural_of(texts: list[str], gaps: list[str], targets: dict[str, str]) -> str | None:
    if "".join(text.casefold() for text in texts) in targets:
        return None
    last = texts[-1]
    for ending in _PLURAL_ENDINGS:
        stem = last[: -len(ending)]
        if last.endswith(ending) and len(_compact_key(stem)) >= _MIN_PLURAL_STEM_LETTERS:
            word = _spelled_as([*texts[:-1], stem], gaps, targets)
            if word is not None:
                return word + ending
    return None


def _recorded_misheard(texts: list[str], recorded: dict[str, tuple[str, int]]) -> str | None:
    found = recorded.get(_compact_key("".join(texts)))
    return found[0] if found is not None and found[1] == len(texts) else None


def _misspelt_name(
    group: list[re.Match[str]], gaps: list[str], span: str, targets: dict[str, str]
) -> str | None:
    from .mishearing import _LATIN_FUNCTION_WORDS, _near_spelling

    if _compact_key(span) in targets:
        return None
    if len(group) > 1:
        if not all(_SPLIT_GAP.fullmatch(gap) for gap in gaps) or any(
            token.group().casefold() in _LATIN_FUNCTION_WORDS for token in group
        ):
            return None
    elif not span[0].isupper():
        return None
    for key, word in targets.items():
        if " " not in word and len(key) >= _MIN_RESPELLED_LETTERS and _near_spelling(
            word, span, len(group)
        ):
            return word
    return None


_MIN_RECORDED_LETTERS = 4


def _recorded_forms(
    forms: Sequence[tuple[str, str]], targets: dict[str, str]
) -> dict[str, tuple[str, int]]:
    from .mishearing import _is_cjk, may_become_rule

    spelled = {_compact_key(word): word for word in targets.values()}
    recorded: dict[str, tuple[str, int]] = {}
    for form, word in forms:
        form = " ".join(form.split())
        key = _compact_key(form)
        count = len(_LATIN_TOKEN.findall(form))
        if (
            _compact_key(word) in spelled
            and len(key) >= _MIN_RECORDED_LETTERS
            and key not in targets
            and not any(_is_cjk(char) for char in form)
            and 0 < count <= _MAX_SPLIT
            and may_become_rule(word, form)
        ):
            recorded.setdefault(key, (spelled[_compact_key(word)], count))
    return recorded


def respell_dictionary_words(
    text: str, words: Sequence[str], forms: Sequence[tuple[str, str]] = ()
) -> str:
    from .mishearing import _is_cjk

    targets: dict[str, str] = {}
    for word in words:
        word = " ".join(word.split())
        if word and not any(_is_cjk(char) for char in word) and len(_compact_key(word)) >= 2:
            targets.setdefault(_compact_key(word), word)
    if not targets:
        return text
    recorded = _recorded_forms(forms, targets)
    tokens = list(_LATIN_TOKEN.finditer(text))
    pieces: list[str] = []
    copied = index = 0
    while index < len(tokens):
        found = None
        for size in range(min(_MAX_SPLIT, len(tokens) - index), 0, -1):
            group = tokens[index : index + size]
            gaps = [text[a.end() : b.start()] for a, b in zip(group, group[1:], strict=False)]
            start, end = group[0].start(), group[-1].end()
            span = text[start:end]
            texts = [token.group() for token in group]
            word = (
                _spelled_as(texts, gaps, targets)
                or _plural_of(texts, gaps, targets)
                or _recorded_misheard(texts, recorded)
                or _misspelt_name(group, gaps, span, targets)
            )
            if word is None or span == word:
                continue
            if _in_cjk_text(text, start, end):
                found = (start, end, word, size)
                break
        if found is None:
            index += 1
            continue
        start, end, word, size = found
        pieces += [text[copied:start], word]
        copied = end
        index += size
    pieces.append(text[copied:])
    return "".join(pieces)


def normalize_transcript(
    text: str, rules: Sequence[tuple[str, str]], *, chinese: str | None = "zh-TW"
) -> str:
    chinese = _checked_variant(chinese)
    if chinese in _TO_TRADITIONAL:
        text = convert_leftover_simplified(text, _TO_TRADITIONAL[chinese])
    else:
        text = to_chinese_variant(text, chinese)
    return apply_replacements(text, rules)


def finish_cleaned_text(
    text: str, rules: Sequence[tuple[str, str]], *, chinese: str | None = "zh-TW"
) -> str:
    chinese = _checked_variant(chinese)
    if chinese is not None and not _is_japanese(text):
        if chinese == "zh-CN":
            text = convert_leftover_traditional(text)
        else:
            text = convert_leftover_simplified(text, _TO_TRADITIONAL[chinese])
    return apply_replacements(text, rules)


_AROUND_COMMA = r"[ \t\u3000]*[,\uff0c\u3001][ \t\u3000]*"
_LATIN_STUTTER = re.compile(
    r"(?<![A-Za-z0-9])([A-Za-z][A-Za-z']*)" + _AROUND_COMMA + r"(\1)(?![A-Za-z0-9'])",
    re.IGNORECASE | re.ASCII,
)
_CJK_STUTTER = re.compile(rf"({_CJK.pattern}{{2,4}})" + _AROUND_COMMA + r"(\1)")
_SAID_TWICE = frozenset(
    "very so really no yes bye ha oh ok okay hey sorry please well more much".split()
)
_ONE_LETTER_WORDS = frozenset("ia")
_NUMERAL = re.compile(r"[零〇一二三四五六七八九十百千萬万億亿兩两幾几半]")
_STUTTER_PASSES = 4


def _latin_stutter(match: re.Match[str]) -> str:
    word = match.group(1).lower()
    if (len(word) == 1 and word not in _ONE_LETTER_WORDS) or word in _SAID_TWICE:
        return match.group(0)
    return match.group(2)


def _cjk_stutter(match: re.Match[str]) -> str:
    word, before = match.group(1), match.string[max(0, match.start() - 2):match.start()]
    asks = len(before) == 2 and before[0] == word[0] and before[1] in "不沒没"
    return match.group(0) if asks or _NUMERAL.search(word) else match.group(2)


def remove_stutters(text: str) -> str:
    for _ in range(_STUTTER_PASSES):
        fixed = _CJK_STUTTER.sub(_cjk_stutter, _LATIN_STUTTER.sub(_latin_stutter, text))
        if fixed == text:
            break
        text = fixed
    return text


_HAN = re.compile(r"[㐀-鿿豈-﫿]")
_KANA = re.compile(r"[぀-ヿ]")


_CLEANUP_UNITS = re.compile(r"[A-Za-z\u00c0-\u024f]+(?:['’][A-Za-z\u00c0-\u024f]+)*|[^\W\d_]", re.UNICODE)
MIN_PARAGRAPH_SHARE = 0.5
_WORD_PARTS = 4
_LIST_ITEM = re.compile(r"[ \t]*(?:(\d{1,3})[.)\u3001\uff0e]|[-*\u2022])[ \t]*(?=\S)")


def _written_together(tokens: Sequence[str]) -> Iterator[tuple[range, str]]:
    for size in range(2, _WORD_PARTS + 1):
        for start in range(len(tokens) - size + 1):
            parts = tokens[start:start + size]
            if all(part.isascii() for part in parts):
                yield range(start, start + size), "".join(parts)


def _same_list(line: str, neighbour: str, step: int) -> bool:
    item, other = _LIST_ITEM.match(line), _LIST_ITEM.match(neighbour)
    if item is None or other is None:
        return False
    if item[1] and other[1]:
        return int(item[1]) == int(other[1]) + step
    return item[0].strip() == other[0].strip()


def guard_cleanup_text(raw: str, cleaned: str, *, dictionary_words: Sequence[str] = ()) -> str:
    def units(text: str, convert: Callable[[str], str]) -> list[str]:
        return _CLEANUP_UNITS.findall(convert(text).casefold())

    conversions = (to_simplified, to_mainland)
    heard = []
    for convert in conversions:
        said = units(raw + "\n" + "\n".join(dictionary_words), convert)
        heard.append({*said, *(word for _, word in _written_together(said))})

    def supported(text: str) -> bool:
        for convert, present in zip(conversions, heard, strict=True):
            tokens = units(text, convert)
            found = {at for at, token in enumerate(tokens) if token in present}
            found.update(at for span, word in _written_together(tokens) if word in present for at in span)
            if not tokens or len(found) / len(tokens) >= MIN_PARAGRAPH_SHARE:
                return True
        return False

    def dictated_list(text: str, before: str) -> bool:
        lead, *items = [line.strip() for line in (*before.splitlines()[-1:], *text.splitlines()) if line.strip()]
        if items and not _LIST_ITEM.match(items[0]):
            lead, *items = items
        return (bool(items) and lead.endswith((":", "\uff1a")) and supported(lead)
                and all(_LIST_ITEM.match(item) for item in items))

    spans = []
    start = 0
    for boundary in re.finditer(r"\r?\n[ \t]*\r?\n(?:[ \t]*\r?\n)*", cleaned):
        if cleaned[start:boundary.start()].strip():
            spans.append((start, boundary.start()))
        start = boundary.end()
    if cleaned[start:].strip():
        spans.append((start, len(cleaned)))
    if not spans:
        return ""

    adjusted = list(spans)
    for index in dict.fromkeys((0, len(spans) - 1)):
        start, end = spans[index]
        paragraph = cleaned[start:end]
        lines = paragraph.splitlines(keepends=True)
        if len(lines) < 2 or re.search(r"(?m)^ {0,3}(?:`{3,}|~{3,})", paragraph):
            continue
        left, right = start, end
        if index == 0 and not supported(lines[0]) and not _same_list(lines[0], lines[1], -1):
            left = start + len(lines[0])
        if (index == len(spans) - 1 and not supported(lines[-1])
                and not _same_list(lines[-1], lines[-2], 1) and not dictated_list(lines[-1], lines[-2])):
            right = end - len(lines[-1])
            while right > left and cleaned[right - 1] in "\r\n":
                right -= 1
        adjusted[index] = (left, right)

    kept = [index for index, (start, end) in enumerate(adjusted)
            if index not in (0, len(spans) - 1) or
            (end > start and cleaned[start:end].strip() and
             (supported(cleaned[start:end]) or
              dictated_list(cleaned[start:end], cleaned[slice(*spans[index - 1])] if index else "")))]
    if not kept:
        return ""
    left = adjusted[kept[0]][0]
    right = adjusted[kept[-1]][1]
    if kept[0] == 0 and left == spans[0][0]:
        left = 0
    if kept[-1] == len(spans) - 1 and right == spans[-1][1]:
        right = len(cleaned)
    return cleaned[left:right] if right > left else ""


def _dictation_prose(text: str, change: Callable[[str, set[int], int], str], *, skip_kana: bool = True) -> str:
    fence = ""
    size = 0
    result = []
    offset = 0
    prose: list[tuple[str, int]] = []

    def flush() -> None:
        if not prose:
            return
        block = "".join(line for line, _ in prose)
        protected = set()
        for span in re.finditer(r"(?<![`\\])(`+)(?!`)(.*?)(?<!`)\1(?!`)", block, re.DOTALL):
            protected.update(range(span.start(), span.end()))
        base = prose[0][1]
        for line, start in prose:
            if skip_kana and re.search(r"[\u3040-\u30ff\u31f0-\u31ff\uff66-\uff9f]", line):
                result.append(line)
            else:
                begin = start - base
                local = {index - begin for index in range(begin, begin + len(line)) if index in protected}
                result.append(change(line, local, start))
        prose.clear()

    for line in text.splitlines(keepends=True):
        start = offset
        offset += len(line)
        marker = re.match(r"^ {0,3}(`{3,}|~{3,})(.*)$", line.rstrip("\r\n"))
        if fence:
            if marker and marker[1][0] == fence and len(marker[1]) >= size and not marker[2].strip():
                fence = ""
            result.append(line)
            continue
        if marker:
            flush()
            fence, size = marker[1][0], len(marker[1])
            result.append(line)
            continue
        prose.append((line, start))
    flush()
    return "".join(result)


_SENTENCE_STOPS = "。｡︒।۔։።᠃"
_BEFORE_NO_STOP = _SENTENCE_STOPS + ".．…"


def drop_final_full_stop(text: str) -> str:
    final = len(text.rstrip()) - 1

    def finish(line: str, protected: set[int], offset: int) -> str:
        index = final - offset
        if (
            0 <= index < len(line)
            and line[index] in _SENTENCE_STOPS
            and index not in protected
            and not (index and line[index - 1] in _BEFORE_NO_STOP)
        ):
            return line[:index] + line[index + 1:]
        return line

    return _dictation_prose(text, finish, skip_kana=False)


def authored_chinese(text: str, chinese: str | None) -> str:
    chinese = _checked_variant(chinese)
    if chinese is None:
        return text

    def convert(line: str, protected: set[int], offset: int) -> str:
        if line.startswith(("    ", "\t")):
            return line
        pieces = []
        start = 0
        for end in range(1, len(line) + 1):
            if end < len(line) and (end in protected) == (start in protected):
                continue
            piece = line[start:end]
            if start not in protected:
                piece = (convert_leftover_traditional(piece) if chinese == "zh-CN" else
                         convert_leftover_simplified(piece, _TO_TRADITIONAL[chinese]))
            pieces.append(piece)
            start = end
        return "".join(pieces)

    return _dictation_prose(text, convert)


def public_line(text: str, language: str) -> str:
    text = text.strip()
    if "{" in text or "}" in text or "```" in text:
        start = text.find("{")
        if start < 0:
            return ""
        try:
            value, _ = json.JSONDecoder().raw_decode(text, start)
        except ValueError:
            return ""
        if not isinstance(value, dict):
            return ""
        value = value.get("progress", value.get("text", ""))
        if not isinstance(value, str) or any(mark in value for mark in ("{", "}", "```")):
            return ""
        text = value.strip()
    if not text:
        return ""
    if language == "zh-TW":
        return convert_leftover_simplified(text) if _HAN.search(text) else ""
    if language == "ja":
        return text if (_KANA.search(text) or _HAN.search(text)) else ""
    return text
