import unicodedata

from raphael_core.brain.textnorm import to_taiwan_traditional


def normalize_for_cer(text: str) -> str:
    text = unicodedata.normalize("NFKC", to_taiwan_traditional(text)).lower()
    return "".join(ch for ch in text if unicodedata.category(ch)[0] not in "CPZ")


def edit_distance(a: str, b: str) -> int:
    if len(a) < len(b):
        a, b = b, a
    previous = list(range(len(b) + 1))
    for i, ch_a in enumerate(a, start=1):
        current = [i]
        for j, ch_b in enumerate(b, start=1):
            current.append(
                min(
                    previous[j] + 1,
                    current[j - 1] + 1,
                    previous[j - 1] + (ch_a != ch_b),
                )
            )
        previous = current
    return previous[-1]


def cer(ref: str, hyp: str) -> float:
    ref, hyp = normalize_for_cer(ref), normalize_for_cer(hyp)
    if not ref:
        return 0.0 if not hyp else 1.0
    return edit_distance(ref, hyp) / len(ref)
