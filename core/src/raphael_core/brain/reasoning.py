import re

REASONING_PARTS = ("reasoning", "thinking", "reasoning_text", "reasoning.text", "reasoning.summary", "redacted_thinking")
TEXT_PARTS = (None, "text", "output_text")

_TAGS = r"think|thinking|thought|reasoning"
_LEADING = re.compile(rf"\s*<({_TAGS})>(.*?)</\1>", re.S | re.I)
_UNCLOSED = re.compile(rf"\s*<({_TAGS})>(.*)\Z", re.S | re.I)
_STRAY_CLOSE = re.compile(r"(.*?)</think(?:ing(?:_mode)?)?>", re.S | re.I)
_OPENING = re.compile(rf"<(?:{_TAGS}|thinking_mode)>", re.I)
_LT, _GT = r"(?:<|&lt;|(?<![A-Za-z])lt;)", r"(?:>|&gt;)"
_SHORT_TAGS = r"thinking_mode|max_thinking_length|reasoning_effort|(?:budget:)?token_budget"
_LONG_TAGS = r"system-reminder|context_window_protection|progress_reminder"
_CONTROL = (rf"(?:{_LT}(?P<short>{_SHORT_TAGS}){_GT}[^<>&\n]{{0,40}}{_LT}/(?P=short){_GT}"
            rf"|{_LT}(?P<long>{_LONG_TAGS}){_GT}.*?{_LT}/(?P=long){_GT}"
            rf"|{_LT}/(?:{_SHORT_TAGS}){_GT}"
            rf"|{_LT}(?:{_SHORT_TAGS}){_GT}(?=[\w*#「《]))")
_SETTINGS = re.compile(rf"\A(?:\s*[^\s<>`.!?。！？]{{0,4}}{_CONTROL})+\s*", re.I | re.S)
_TAGGED = re.compile(_CONTROL, re.I | re.S)

_FENCE = r"```[^\n`]*\n.*?\n[ \t]*```"
_HARMONY = re.compile(r"<\|channel\|>\s*(?:(final)|(\w+))[^<]*?<\|message\|>"
                      rf"((?:(?(1){_FENCE}|(?!))|(?!<\|(?:end|return|call|start|channel)\|>).)*)", re.S)
_HARMONY_LEADS = re.compile(r"\s*<\|(?:start|channel)\|>")
_HARMONY_TOKENS = re.compile(rf"({_FENCE})|<\|(?:start|end|return|call|channel|message|constrain)\|>", re.S)

_MARK = r"next[ \t_-]*message"
_LEFT, _RIGHT = r"(?:\\?<|\uff1c|&lt;)", r"(?:\\?>|\uff1e|&gt;)"
_BREAK = re.compile(
    rf"(?P<code>```.*?(?:```|\Z)|~~~.*?(?:~~~|\Z)|`[^`\n]+`)"
    rf"|\s*(?:^[ \t]*(?:[-*>][ \t]+)?)?[*_]*{_LEFT}{{2,}}[ \t]*{_MARK}[ \t]*{_RIGHT}{{2,}}[*_]*\s*"
    rf"|\s*^[ \t]*{_LEFT}[ \t]*{_MARK}[ \t]*{_RIGHT}[ \t]*$\s*", re.I | re.M | re.S)
_MARKED = re.compile(rf"{_LEFT}[ \t]*{_MARK}[ \t]*{_RIGHT}", re.I)


def without_breaks(text: str) -> str:
    if not text or not _MARKED.search(text):
        return text
    kept = _BREAK.sub(lambda found: found["code"] or "\n\n", text)
    return kept if kept == text else kept.strip()


def spoken(text: str, language: str) -> tuple[str, str]:
    words, thought = split_reasoning(without_breaks(text))
    return split_notes(words, language)[0], thought


def split_reasoning(text: str) -> tuple[str, str]:
    if not text:
        return text, ""
    text = _SETTINGS.sub("", text)
    if _HARMONY_LEADS.match(text):
        found = _HARMONY.findall(text)
        if found:
            answer = "".join(body for final, _, body in found if final)
            thought = "\n".join(body.strip() for final, _, body in found if not final)
            return _HARMONY_TOKENS.sub(lambda mark: mark[1] or "", answer).strip(), thought.strip()
    thoughts, rest = [], text
    while match := _LEADING.match(rest):
        thoughts.append(match.group(2).strip())
        rest = rest[match.end():]
    if match := _UNCLOSED.match(rest):
        thoughts.append(match.group(2).strip())
        rest = ""
    elif not thoughts and (stray := _STRAY_CLOSE.match(rest)) and not _OPENING.search(stray.group(1)) and "`" not in stray.group(1):
        thoughts.append(stray.group(1).strip())
        rest = rest[stray.end():]
    if not thoughts:
        return text, ""
    return rest.strip(), "\n".join(thought for thought in thoughts if thought)


_CJK_OWNER = ("zh-TW", "zh-CN", "ja", "ko")
_SCRIPT = r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]"
_OWNER_SCRIPT = re.compile(_SCRIPT)
_FRAME_OPEN = re.compile(r"\s*《[^》\n。.：:]{1,12}[。.：:]\s*")
_ORPHAN = re.compile(rf"\A\s*(?!;-?[()DPp])(?:[\ufffd,，;；、。][\ufffd,，;；、。\s]*|[:：](?={_SCRIPT}))")
_LONE_LINE = re.compile(rf"\A\s*(?![好是對对嗯有沒没可行要會会能不네예])({_SCRIPT})[ \t]*\n\s*\n\s*")
_BOUNDARY = re.compile(
    r"((?:(?<=[.!?:)\]])[ \t]*|(?<=[>…”’」』）】》])|(?<=[^\s(\[][\"'])|(?<=---))"
    rf"(?=(?:\*\*|「|《)?{_SCRIPT}))")
_STRAY = re.compile(r"\A(?:(?!\n\s*\n)[^A-Za-z。！？.!?<>`#|*\[{-])*?(?=[A-Za-z])")
_STRAY_CHARS = 4
_GLUED_STRAY = re.compile(rf"\s*{_SCRIPT}")
_SPEAKING = re.compile(r"\b(?:i|it['’]s|is|you|your|user|owner|no|keep|should)\b", re.I)
_PRODUCING = re.compile(
    r"\b(?:no tools (?:are )?needed|without tools|answer in (?:Traditional |Simplified )?(?:Chinese|Japanese|Korean)|"
    r"keep it short(?=\s*(?:[.,;]|\Z))|just (?:reply|greet|answer)|reply style|(?:user|owner) (?:said|says|wants|asks)|"
    r"(?:I['’]ll|I should|I['’]m going to) (?:(?:answer|reply)(?! (?:you|him|her|them|by|on|tomorrow|soon|to)\b)|greet|"
    r"check (?:the )?history)|gently note|supplied time|(?:with|has|have) no (?:prior )?context|"
    r"no (?:prior )?context (?:here|visible|given|in this))\b"
    r"|[-—–] ?no (?:prior )?context\b"
    rf"|\bit['’]s \d{{1,2}}:\d\d,? so [\"'“「]?{_SCRIPT}", re.I)
_LETTER = re.compile(r"\s*(?:Dear|Hi|Hello|Hey|Good (?:morning|afternoon|evening))\b")
_QUOTED = re.compile(r"\s*[\"“][^\"“”]*[\"”]\s*\Z")
_PLANNING = re.compile(
    r"\b(?:I (?:should|need to|must|will|want to) (?:respond|reply|answer|explain|confirm|ask|check|compute|calculate|say|tell|mention|"
    r"give|offer|keep|avoid|first|also|then|not)\b|(?:the|this) (?:user|owner)\b(?! must (?!be (?:told|asked)\b))|"
    r"(?:he|she|they) (?:says?|said|wants?|asked|answered|is asking|mentioned)\b|plan\s*:|next,? I\b)", re.I)
_ABOUT_OWNER = re.compile(
    r"(?:\b(?:the|this) (?:user|owner)|\([A-Z][A-Za-z]*\)) (?:says?\b|said\b|wants?\b|asks\b|asked\b|answered\b|is asking\b|mentioned\b|must be (?:told|asked)\b)", re.I)
_OWNER_MUST = re.compile(r"\b(?:the|this) (?:user|owner) must\b", re.I)
_OWN_STEP = re.compile(
    r"(?:^|[.,;:!?()]\s*|\n\s*|\b(?i:so|and|or|but|then|before|after|when|while|until|if|because|since|that|once|which|what|how|as|"
    r"first|now|maybe|perhaps|though|therefore)\s+)I(?=['\u2019]|\s+[a-z])")
_NOTE_WORDS = 8
_EVIDENT_WORDS = 4


def _latin_note(piece: str) -> bool:
    latin, owner = len(re.findall(r"[A-Za-z]", piece)), len(_OWNER_SCRIPT.findall(piece))
    return (latin >= 3 and owner * 3 <= latin and "```" not in piece and piece.count("`") % 2 == 0
            and not piece.rstrip().endswith(("。", "！", "？"))
            and not re.match(rf"\s*(?:\*\*|「|《)?{_SCRIPT}", piece)
            and not piece.lstrip().startswith(("#", "|", "-", "*", "{", "[", ">", "    ")))


def _pieces(body: str):
    last = 0
    for tag in [*_TAGGED.finditer(body), None]:
        for part in re.split(r"(\n\s*\n)", body[last:tag.start() if tag else len(body)]):
            yield from ((piece, False) for piece in _BOUNDARY.split(part))
        if tag:
            yield tag[0], True
            last = tag.end()


def _notes_length(body: str) -> int:
    stray = _STRAY.match(body)
    start = stray.end() if stray and 0 < len(_OWNER_SCRIPT.findall(stray[0])) <= _STRAY_CHARS else 0
    taken, tagged = start, False
    for piece, tag in _pieces(body[start:]):
        if not (tag or not piece.strip() or _latin_note(piece)):
            break
        tagged |= tag
        taken += len(piece)
    note = body[:taken]
    if _LETTER.match(note) or _QUOTED.match(note):
        return 0
    words = len(re.findall(r"[A-Za-z]+(?:['’][A-Za-z]+)*", _TAGGED.sub(" ", note)))
    said = note[start:]
    glued_stray = start and _GLUED_STRAY.fullmatch(note[:start])
    if words >= _EVIDENT_WORDS and (tagged or _PRODUCING.search(said) or glued_stray and _SPEAKING.search(said)):
        return taken
    glued = not re.search(r"\n\s*\n\s*\Z", note)
    planned = (_ABOUT_OWNER.search(note) or _OWNER_MUST.search(note) and _OWN_STEP.search(note)
               or glued and _PLANNING.search(note))
    return taken if words >= _NOTE_WORDS and planned else 0


def split_notes(text: str, language: str) -> tuple[str, str]:
    cut = []
    if text and (orphan := _ORPHAN.match(text)) and text[orphan.end():].strip():
        cut.append(orphan[0])
        text = text[orphan.end():]
    if language in _CJK_OWNER and text:
        if (lone := _LONE_LINE.match(text)) and len(_OWNER_SCRIPT.findall(text[lone.end():])) >= 2:
            cut.append(lone[1])
            text = text[lone.end():]
        frame = _FRAME_OPEN.match(text)
        body = text[frame.end():] if frame else text
        taken = _notes_length(body)
        if body[:taken].strip() and len(_OWNER_SCRIPT.findall(body[taken:])) >= 2:
            cut.append(body[:taken])
            text = (frame[0] if frame else "") + body[taken:].lstrip()
    return text, "\n".join(part.strip() for part in cut if part.strip())
