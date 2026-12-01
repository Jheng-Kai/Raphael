import re
import unicodedata

MEMBER, OWNER = "member", "owner"

_PC = r"(?<![a-z0-9])pc(?![a-z0-9])"
_MAC = r"(?<![a-z0-9])(?:mac(?! address)|macbook(?: air| pro)?|imac|mac mini|mac studio)(?![a-z0-9])"
_MACHINE_ZH = rf"(?:電腦|电脑|筆電|笔电|筆記型電腦|笔记本|桌機|虛擬機|虚拟机|{_PC}|{_MAC})"
_MACHINE_EN = rf"(?:computer|pc|laptop|machine|{_MAC})"
_MACHINE_JA = rf"(?:パソコン|コンピューター|コンピュータ|ピーシー|{_PC}|{_MAC})"
_ZH_BETWEEN = r"\s*(?:自己|本人|自身)?\s*的?\s*(?:那台|這台|那部|這部|那個|這個|虛擬|虚拟|雲端|云端)?\s*"
_NAME_ZH = r"(?:拉斐爾|拉菲爾|拉斐尔|raphael)"

_MEMBER = re.compile("|".join([
    rf"(?:你|妳|您|{_NAME_ZH}){_ZH_BETWEEN}{_MACHINE_ZH}",
    rf"(?:你|妳|您)\s*(?:自己|去|來|来|幫我|帮我|先)?\s*(?:用|使用)\s*(?:一下)?\s*{_MACHINE_ZH}",
    rf"\b(?:your|ur|raphael'?s?)\s+(?:own\s+)?(?:virtual\s+)?{_MACHINE_EN}\b",
    rf"\byou\s+(?:use|using|can use|should use)\s+(?:the\s+|a\s+)?{_MACHINE_EN}\b",
    rf"(?:あなた|貴方|君|きみ|ラファエル)\s*(?:自身|自分)?\s*の\s*{_MACHINE_JA}",
]))

_OWNER = re.compile("|".join([
    rf"(?:我|咱|咱們|我們|俺){_ZH_BETWEEN}{_MACHINE_ZH}",
    rf"(?:這台|這部|这台|这部|本機|本机|本地|本端){_MACHINE_ZH}?",
    rf"\b(?:my|this|our)\s+(?:own\s+)?{_MACHINE_EN}\b",
    r"\b(?:locally|on this one)\b",
    rf"(?:私|僕|ぼく|わたし|俺|うち)\s*の\s*{_MACHINE_JA}",
    rf"この\s*{_MACHINE_JA}",
]))


def _plain(text: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", text).casefold().split())


def whose_computer(text: str) -> str | None:
    spoken = _plain(text)
    if _MEMBER.search(spoken):
        return MEMBER
    if _OWNER.search(spoken):
        return OWNER
    return None
