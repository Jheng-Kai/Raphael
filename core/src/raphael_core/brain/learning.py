_SENTENCE_MARKS = "，。！？、；：,.!?;:\r\n\u2028\u2029"
MAX_TERM_CHARS = 40
MAX_FORM_CHARS = 60
MAX_TERM_PARTS = 3


def term(text: str, *, target: bool = True) -> bool:
    if not text or len(text) > (MAX_TERM_CHARS if target else MAX_FORM_CHARS):
        return False
    if any(c in _SENTENCE_MARKS for c in text):
        return False
    return not target or (any(c.isalpha() for c in text) and len(text.split()) <= MAX_TERM_PARTS)


def target_term(word: str) -> bool:
    return term(word)


def accepted(word: str, misheard: str) -> bool:
    if not target_term(word) or not term(misheard, target=False) or word.casefold() == misheard.casefold():
        return False
    old, new = misheard.casefold(), word.casefold()
    return not (len(new) < len(old) and (old.startswith(new) or old.endswith(new)))
