from collections.abc import Sequence


def is_cjk(ch: str) -> bool:
    code = ord(ch)
    return (
        0x3000 <= code <= 0x30FF
        or 0x31F0 <= code <= 0x31FF
        or 0x3400 <= code <= 0x4DBF
        or 0x4E00 <= code <= 0x9FFF
        or 0xF900 <= code <= 0xFAFF
        or 0xFF00 <= code <= 0xFFEF
        or 0x20000 <= code <= 0x2FA1F
    )


def join_segments(texts: Sequence[str]) -> str:
    joined = ""
    for text in texts:
        piece = text.strip()
        if not piece:
            continue
        if joined and not (is_cjk(joined[-1]) and is_cjk(piece[0])):
            joined += " "
        joined += piece
    return joined
