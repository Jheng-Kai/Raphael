import re
import unicodedata
from collections.abc import Awaitable, Callable, Iterable, Mapping
from contextvars import ContextVar
from typing import Any

from ..system_words import MAC

HANDOFF = "handoff"
CONFIRM = "confirm"
REFUSE = "refuse"
LOOK_CHARS = 20000

Look = Callable[[dict], Awaitable[bool]]
LOOK: ContextVar[Look | None] = ContextVar("computer_owner_step_look", default=None)

_PAYMENT_EN = (
    "card number", "credit card", "debit card", "cvv", "cvc", "security code", "expiry",
    "expiration", "pay", "pay now", "payment", "checkout", "check out",
)
_PAYMENT_CJK = (
    "卡號", "信用卡", "金融卡", "安全碼", "有效期限", "カード番号", "セキュリティコード", "有効期限",
    "付款", "支付", "結帳", "结账", "支払", "決済", "お支払い",
)
_HANDOFF_EN = (
    "sign in", "signin", "log in", "login", "log on", "logon", *_PAYMENT_EN, "one-time code",
    "verification code", "otp", "2fa", "passcode", "password", "passwd",
)  # fmt: skip
_HANDOFF_CJK = (
    "登入", "登錄", "登录", "ログイン", "サインイン", *_PAYMENT_CJK,
    "驗證碼", "验证码", "認証コード", "確認コード", "密碼", "パスワード",
)  # fmt: skip

_KINDS_EN = {
    "send": "send", "send now": "send", "submit": None, "post": "send", "publish": "send", "share": None,
    "tweet": "send", "reply all": "send", "forward": "send",
    "delete": "delete", "remove": None, "erase": "delete", "discard": None, "uninstall": None,
    "empty recycle bin": "delete", "permanently": "delete",
    **dict.fromkeys(("buy", "buy now", "purchase", "order", "place order"), "pay"),
    **dict.fromkeys(("subscribe", "confirm", "sign")),
    "transfer": "pay", "accept": None, "approve": None, "invite": "send", "upload": None,
}
_KINDS_CJK = {
    "傳送": "send", "發送": "send", "送出": "send", "寄出": "send", "提交": None, "發布": "send", "發佈": "send",
    "发布": "send", "公開": None, "分享": None, "轉寄": "send", "回覆全部": "send",
    "刪除": "delete", "删除": "delete", "移除": None, "永久": "delete", "解除安裝": None, "清空資源回收筒": "delete",
    **dict.fromkeys(("購買", "购买", "下單", "訂購"), "pay"),
    "訂閱": None, "確認": None, "簽署": None, "轉帳": "pay", "上傳": None, "接受": None, "核准": None, "邀請": "send",
    "送信": "send", "投稿": "send", "公開する": None, "削除": "delete", "アンインストール": None,
    "購入": "pay", "注文": "pay", "購読": None, "確定": None, "送金": "pay", "アップロード": None, "承認": None,
    "招待": "send", "共有": None, "転送": "send", "全員に返信": "send",
}
_CONFIRM_EN = tuple(_KINDS_EN)
_CONFIRM_CJK = tuple(_KINDS_CJK)

_MESSAGE_EN = ("message", "chat", "reply", "comment", "post", "tweet", "compose", "write a")
_MESSAGE_CJK = ("訊息", "消息", "聊天", "回覆", "留言", "貼文", "メッセージ", "チャット", "返信", "コメント")
_TEXT_ROLES = frozenset({"Edit", "Document"})

_CLOSE_EN = ("close", "exit", "quit")
_CLOSE_CJK = ("關閉", "关闭", "閉じる")


def _normal(text: str) -> str:
    folded = unicodedata.normalize("NFKC", text).casefold()
    return " ".join(re.split(r"[\s_\-]+", folded)).strip()


def _english(words: Iterable[str]) -> re.Pattern[str]:
    normal = sorted({_normal(word) for word in words}, key=len, reverse=True)
    alternatives = "|".join(re.escape(word) for word in normal)
    return re.compile(rf"(?<![a-z0-9])(?:{alternatives})(?![a-z0-9])")


_HANDOFF_WORDS = _english(_HANDOFF_EN)
_PAYMENT_WORDS = _english(_PAYMENT_EN)
_CONFIRM_WORDS = _english(_CONFIRM_EN)
_MESSAGE_WORDS = _english(_MESSAGE_EN)
_CLOSE_WORDS = _english(_CLOSE_EN)
_SIGN_IN = _english(("sign in",))


def _names(name: str, words: re.Pattern[str], cjk: Iterable[str]) -> bool:
    text = _normal(name)
    return bool(words.search(text)) or any(word in text for word in cjk)


def handoff_by_name(name: str) -> bool:
    return _names(name, _HANDOFF_WORDS, _HANDOFF_CJK)


def confirm_by_name(name: str) -> bool:
    return _names(_SIGN_IN.sub(" ", _normal(name)), _CONFIRM_WORDS, _CONFIRM_CJK)


def handoff_reason(element: object | None, focused: object | None = None) -> str:
    target = element if element is not None else focused
    if target is None:
        return "sign_in"
    if getattr(target, "password", False):
        return "password"
    return "payment" if _names(getattr(target, "name", ""), _PAYMENT_WORDS, _PAYMENT_CJK) else "sign_in"


_FORM_ROLES = frozenset({"Edit", "ComboBox", "Button", "Hyperlink", "Link"})


def blocks(elements: Iterable[object]) -> bool:
    for element in elements:
        if getattr(element, "password", False):
            return True
        if (getattr(element, "role", "") in _FORM_ROLES and getattr(element, "enabled", True)
                and handoff_by_name(getattr(element, "name", ""))):
            return True
    return False


def closes_by_name(name: str) -> bool:
    return _names(name, _CLOSE_WORDS, _CLOSE_CJK)


def is_message_box(name: str, role: str) -> bool:
    return role in _TEXT_ROLES and _names(name, _MESSAGE_WORDS, _MESSAGE_CJK)


def edits_text(role: str, actions: Iterable[str]) -> bool:
    return role in _TEXT_ROLES and "value" in actions


MODIFIERS = ("ctrl", "shift", "alt")
_NAMED = frozenset(
    {
        "enter", "tab", "escape", "backspace", "delete", "space", "insert",
        "up", "down", "left", "right", "home", "end", "pageup", "pagedown",
        *(f"f{n}" for n in range(1, 13)),
    }
)  # fmt: skip
_ALIASES = {
    "control": "ctrl", "ctl": "ctrl", "esc": "escape", "return": "enter", "del": "delete",
    "bksp": "backspace", "pgup": "pageup", "pgdn": "pagedown", "page_up": "pageup",
    "page_down": "pagedown", "arrowup": "up", "arrowdown": "down", "arrowleft": "left",
    "arrowright": "right", "option": "alt",
}  # fmt: skip
_WINDOWS_KEYS = frozenset({"win", "windows", "meta", "super", "cmd", "command", "lwin", "rwin"})
_SYSTEM_WITH = {"tab": {"alt"}, "f4": {"alt", "ctrl"}, "escape": {"alt", "ctrl"}, "space": {"alt"}}
_CLOSE_LETTERS = ("w", "q")
_SEND_CHORDS = frozenset({("ctrl", "enter"), ("ctrl", "shift", "enter"), ("alt", "s")})
_CONFIRM_CHORDS = _SEND_CHORDS | {("shift", "delete")}
_DELETE_CHORDS = frozenset({("ctrl", "d")})
MAX_CHORD_CHARS = 40


class KeysRefused(ValueError):
    def __init__(self, why: str) -> None:
        super().__init__(why)
        self.why = why


def parse_chord(text: object) -> tuple[str, ...]:
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_CHORD_CHARS:
        raise KeysRefused("bad")
    parts = [_ALIASES.get(part, part) for part in (p.strip().casefold() for p in text.split("+"))]
    if any(part in _WINDOWS_KEYS for part in parts):
        raise KeysRefused("windows")
    if not parts or any(not part for part in parts):
        raise KeysRefused("bad")
    *mods, key = parts
    if key in MODIFIERS or len(set(mods)) != len(mods) or any(m not in MODIFIERS for m in mods):
        raise KeysRefused("bad")
    if not (key in _NAMED or re.fullmatch(r"[a-z0-9]", key)):
        raise KeysRefused("bad")
    chord = (*sorted(mods, key=MODIFIERS.index), key)
    check_keys(chord)
    return chord


def check_keys(chord: tuple[str, ...]) -> None:
    *mods, key = chord
    if set(mods) & _SYSTEM_WITH.get(key, set()) or ("ctrl" in mods and "alt" in mods):
        raise KeysRefused("system")
    if key in _CLOSE_LETTERS and "ctrl" in mods:
        raise KeysRefused("system")
    if len(key) == 1 and not ({"ctrl", "alt"} & set(mods)):
        raise KeysRefused("typing")


def chord_text(chord: tuple[str, ...]) -> str:
    return "+".join(part.upper() if len(part) == 1 else part.capitalize() for part in chord)


_MAC_CTRL = {"enter": "⌘", "home": "⌘", "end": "⌘", "left": "⌥", "right": "⌥", "up": "⌥", "down": "⌥",
             "backspace": "⌥", "delete": "⌥", "tab": "⌃", "pageup": "⌃", "pagedown": "⌃"}
_MAC_KEYS = {"enter": "Return", "backspace": "Delete", "delete": "⌦", "escape": "Esc", "esc": "Esc", "space": "Space",
             "left": "←", "right": "→", "up": "↑", "down": "↓", "pageup": "Page Up", "pagedown": "Page Down"}


def chord_label(chord: tuple[str, ...], mac: bool | None = None) -> str:
    if not (MAC if mac is None else mac):
        return chord_text(chord)
    *mods, key = chord
    marks = set()
    if "ctrl" in mods:
        marks.add(_MAC_CTRL.get(key, "⌘"))
        key = {"home": "up", "end": "down"}.get(key, key) if "⌘" in marks else key
    if "shift" in mods:
        marks.add("⇧")
    order = "⌃⌥⇧⌘"
    return "".join(mark for mark in order if mark in marks) + _MAC_KEYS.get(key, key.upper() if len(key) == 1 else key.capitalize())


def confirm_by_keys(chord: tuple[str, ...]) -> bool:
    return tuple(chord) in _CONFIRM_CHORDS


def deletes_items(chord: tuple[str, ...]) -> bool:
    *mods, key = chord
    if key in ("delete", "backspace"):
        return "alt" not in mods
    return tuple(chord) in _DELETE_CHORDS


_LINE_BREAK = re.compile(r"[\n\r\x0b\x0c\x1c\x1d\x1e\x85  ]")
_MOVE_AWAY = frozenset({("tab",), ("shift", "tab"), ("escape",)})


def presses(chord: tuple[str, ...]) -> bool:
    return chord[-1] in ("enter", "space")


def breaks_lines(text: str) -> bool:
    return bool(_LINE_BREAK.search(text))


def judge(
    *,
    action: str,
    declared_final: bool,
    name: str = "",
    role: str = "",
    password: bool = False,
    actions: Iterable[str] = (),
    chord: tuple[str, ...] | None = None,
    text: str = "",
    focused_name: str = "",
    focused_role: str = "",
    focused_password: bool = False,
    focused_actions: Iterable[str] = (),
    targeted: bool | None = None,
    words: bool = True,
) -> str | None:
    if targeted is None:
        targeted = bool(name or role)
    if targeted:
        target_name, target_role, target_actions = name, role, frozenset(actions)
    else:
        target_name, target_role, target_actions = focused_name, focused_role, frozenset(focused_actions)
    if password or (action in ("type", "keys") and focused_password and not targeted):
        return HANDOFF
    if words and action == "click" and name and handoff_by_name(name):
        return HANDOFF
    if words and action == "type" and target_name and handoff_by_name(target_name):
        return HANDOFF
    if words and action == "keys" and chord not in _MOVE_AWAY and target_name and handoff_by_name(target_name):
        return HANDOFF
    if action == "click" and name and closes_by_name(name):
        return REFUSE
    if action == "keys" and chord is not None and presses(chord) and target_name and closes_by_name(target_name):
        return REFUSE
    if declared_final:
        return CONFIRM
    if action == "click" and name and confirm_by_name(name):
        return CONFIRM
    if action == "type" and breaks_lines(text):
        return CONFIRM
    if action == "keys" and chord is not None:
        if confirm_by_keys(chord):
            return CONFIRM
        if presses(chord) and target_name and confirm_by_name(target_name):
            return CONFIRM
        if presses(chord) and not targeted and not focused_role:
            return CONFIRM
        if chord[-1] == "enter" and is_message_box(target_name, target_role):
            return CONFIRM
        if deletes_items(chord) and not edits_text(target_role, target_actions):
            return CONFIRM
    return None


def step_kinds(step: Mapping[str, Any]) -> set[str]:
    targeted = step.get("targeted")
    if targeted is None:
        targeted = bool(step.get("name") or step.get("role"))
    prefix = "" if targeted else "focused_"
    name = step.get(prefix + "name", "")
    role = step.get(prefix + "role", "")
    action = step["action"]
    chord = step.get("chord") if action == "keys" else None
    kinds = set()
    if action == "click" or chord and presses(chord):
        text = _SIGN_IN.sub(" ", _normal(name))
        kinds.update(_KINDS_EN[match[0]] for match in _CONFIRM_WORDS.finditer(text))
        kinds.update(kind for word, kind in _KINDS_CJK.items() if word in text)
        kinds.discard(None)
    if (action in ("click", "type") or chord and chord not in _MOVE_AWAY) and _names(name, _PAYMENT_WORDS, _PAYMENT_CJK):
        kinds.add("pay")
    if chord:
        if chord in _SEND_CHORDS or chord[-1] == "enter" and is_message_box(name, role):
            kinds.add("send")
        if deletes_items(chord) and not edits_text(role, step.get(prefix + "actions", ())):
            kinds.add("delete")
    return kinds


def control_kinds(target, chord=None, *, typing=False):
    if not target or target.get("opaque") or target.get("file") or target.get("reason"):
        return set()
    role = (target.get("role") or "").casefold()
    if target.get("search") or role == "searchbox":
        return set()
    name = target.get("name") or target.get("label") or ""
    if target.get("editable") or role in ("edit", "document", "textbox", "textarea", "entry"):
        if (typing or chord and (chord[-1] == "enter" or chord in _SEND_CHORDS)) and is_message_box(name, "Edit"):
            return {"send"}
        if not (chord and chord[-1] == "enter" and target.get("submits") and target.get("submitName")):
            return set()
        return step_kinds({"action": "click", "name": target["submitName"]}) & {"pay"}
    if role not in ("button", "push button", "menuitem", "menu item", "submit") and not (
            role == "input" and (target.get("button") or target.get("submits"))):
        return set()
    if typing or chord and not presses(chord):
        return set()
    return step_kinds({"action": "click", "name": name}) & {"send", "pay"}


def step_view(where: str, step: Mapping[str, Any], submits: str = "", does: str = "") -> dict:
    targeted = step.get("targeted")
    if targeted is None:
        targeted = bool(step.get("name") or step.get("role"))
    shown = {
        "where": where,
        "does": does or step["action"],
        "target": step.get("name", "") if targeted else step.get("focused_name", ""),
        "role": step.get("role", "") if targeted else step.get("focused_role", ""),
    }
    if step.get("text"):
        shown["text"] = step["text"]
    if step.get("chord"):
        shown["keys"] = chord_text(step["chord"])
    if submits:
        shown["submits"] = submits
    return shown


async def owners(look: Look | None, shown: dict) -> bool:
    return look is None or len(shown.get("text", "")) > LOOK_CHARS or await look(shown)


async def settle(
    step: Mapping[str, Any], where: str, look: Look | None, submits: str = "", does: str = ""
) -> tuple[str | None, bool]:
    verdict = judge(**step)
    if verdict != HANDOFF and not (submits and handoff_by_name(submits)):
        return verdict, False
    bare = judge(**step, words=False)
    if bare == HANDOFF or await owners(look, step_view(where, step, submits, does)):
        return HANDOFF, False
    return bare, True
