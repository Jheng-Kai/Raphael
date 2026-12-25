import re

REASONING_PARTS = ("reasoning", "thinking", "reasoning_text", "reasoning.text", "reasoning.summary", "redacted_thinking")
TEXT_PARTS = (None, "text", "output_text")

_TAGS = r"think|thinking|thought|reasoning"
_LEADING = re.compile(rf"\s*<({_TAGS})>(.*?)</\1>", re.S | re.I)
_UNCLOSED = re.compile(rf"\s*<({_TAGS})>(.*)\Z", re.S | re.I)
_STRAY_CLOSE = re.compile(r"(.*?)</think(?:ing(?:_mode)?)?>", re.S | re.I)
_OPENING = re.compile(rf"<(?:{_TAGS}|thinking_mode)>", re.I)
_SETTINGS = re.compile(r"\A(?:\s*<(thinking_mode|max_thinking_length|reasoning_effort)>[^<>\n]{0,40}</\1>)+\s*", re.I)

_FENCE = r"```[^\n`]*\n.*?\n[ \t]*```"
_HARMONY = re.compile(r"<\|channel\|>\s*(?:(final)|(\w+))[^<]*?<\|message\|>"
                      rf"((?:(?(1){_FENCE}|(?!))|(?!<\|(?:end|return|call|start|channel)\|>).)*)", re.S)
_HARMONY_LEADS = re.compile(r"\s*<\|(?:start|channel)\|>")
_HARMONY_TOKENS = re.compile(rf"({_FENCE})|<\|(?:start|end|return|call|channel|message|constrain)\|>", re.S)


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
_OWNER_SCRIPT = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]")
_FRAME_OPEN = re.compile(r"\s*《[^》\n。.：:]{1,12}[。.：:]\s*")
_RUN_ON = re.compile(r"((?<=[.!?:)\]])[ \t]*(?=[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]))")
_PLANNING = re.compile(
    r"\b(?:I (?:should|need to|must|will|want to) (?:respond|reply|answer|explain|confirm|ask|check|compute|calculate|say|tell|mention|"
    r"give|offer|keep|avoid|first|also|then|not)\b|(?:the|this) (?:user|owner)\b(?! must (?!be (?:told|asked)\b))|"
    r"(?:he|she|they) (?:says?|said|wants?|asked|answered|is asking|mentioned)\b|plan\s*:|next,? I\b)", re.I)
_OWNER_MUST = re.compile(r"\b(?:the|this) (?:user|owner) must\b", re.I)
_OWN_STEP = re.compile(
    r"(?:^|[.,;:!?()]\s*|\n\s*|\b(?i:so|and|or|but|then|before|after|when|while|until|if|because|since|that|once|which|what|how|as|"
    r"first|now|maybe|perhaps|though|therefore)\s+)I(?=['\u2019]|\s+[a-z])")
_NOTE_WORDS = 8


def _latin_note(piece: str) -> bool:
    latin, owner = len(re.findall(r"[A-Za-z]", piece)), len(_OWNER_SCRIPT.findall(piece))
    return (latin >= 3 and owner * 3 <= latin and "```" not in piece
            and not piece.lstrip().startswith(("#", "|", "-", "*", "{", "[", ">", "    ")))


def split_notes(text: str, language: str) -> tuple[str, str]:
    if language not in _CJK_OWNER or not text:
        return text, ""
    frame = _FRAME_OPEN.match(text)
    body = text[frame.end():] if frame else text
    pieces = [piece for part in re.split(r"(\n\s*\n)", body) for piece in re.split(_RUN_ON, part)]
    taken = 0
    for piece in pieces:
        if not piece.strip() or _latin_note(piece):
            taken += len(piece)
            continue
        break
    note = body[:taken]
    if (not note.strip() or len(re.findall(r"[A-Za-z]{2,}", note)) < _NOTE_WORDS
            or not (_PLANNING.search(note) or _OWNER_MUST.search(note) and _OWN_STEP.search(note)) or len(_OWNER_SCRIPT.findall(body[taken:])) < 2):
        return text, ""
    return (text[:frame.end()] if frame else "") + body[taken:].lstrip(), note.strip()
