import re
from ..agent.answers import Reply, incomplete_reply, parse_reply
from ..agent.failure import AgentFailure
from ..agent.persona import PREFIXES
from dataclasses import dataclass


_PASS = re.compile(r'[*_`~\s]*[(（]?\s*pass\s*[)）]?[.。!！]?[*_`~\s]*', re.I)
_TRAILING_PASS = re.compile(r'(\S[\s\S]*?)\s*[*_`~]*[(（]\s*pass\s*[)）][.。]?[*_`~]*\s*', re.I)
_MARKED_PASS = re.compile(r'[*_`~\s]*[(（]\s*pass\s*[)）][\s\S]*|[\s\S]*\n[*_`~\s]*[(（]\s*pass\s*[)）][.。!！]?[*_`~\s]*', re.I)


def is_pass(text):
    return not text.strip() or bool(_PASS.fullmatch(text.strip()))


def ends_silent(text):
    return is_pass(text) or bool(_MARKED_PASS.fullmatch(text))


def room_reply_text(text):
    if is_pass(text):
        return text
    match = _TRAILING_PASS.fullmatch(text.strip())
    return match.group(1).rstrip() if match else text


def address_text(text):
    return re.sub(r'```[\s\S]*?```|`[^`\n]*`|(?m:^\s*>.*$)|[“「][^”」]*[”」]|"[^"\n]*"',
                  lambda match: ' ' * len(match.group()), text)


@dataclass(frozen=True)
class Terminal:
    text: str
    reason: str | None = None


def validate_terminal(text, *, names=None, wrapup=False):
    if not isinstance(text, str) or not text.strip():
        return Terminal('', 'missing_terminal')
    public = address_text(text)
    kept, end = [], 0
    for address in re.finditer(r'(?<![\w\\])@', public):
        tail = public[address.end():]
        gap = len(tail) - len(tail.lstrip())
        named = (not wrapup and tail[gap:] and (names is None or
                 any(re.match(re.escape(name) + r'(?!\w)', tail[gap:], re.I) for name in names)))
        kept.append(text[end:address.start()] + ('@' if named else ''))
        spaced = address.start() == 0 or text[address.start() - 1].isspace()
        end = address.end() + (gap if named or spaced else 0)
    cleaned = (''.join(kept) + text[end:]).strip() if kept else text
    return Terminal(cleaned) if cleaned.strip() else Terminal('', 'missing_terminal')


def report_from(final: str, language: str, *, plain: bool = False, long: bool = False, literal: bool = False,
                cut: bool = False, delivery=None, reminder_failed=False) -> Reply | None:
    if delivery and not delivery.piece:
        final = delivery.answer(final, language=language, plain=plain, cut=cut, literal=literal, reminder_failed=reminder_failed)
        if isinstance(final, Reply):
            return final
    try:
        if cut:
            return incomplete_reply(final, language, plain=plain, long=long, default_prefix=PREFIXES[language].notice)
        return parse_reply(final, language, plain=plain, long=long, default_prefix=PREFIXES[language].notice, literal=literal)
    except AgentFailure:
        return None
