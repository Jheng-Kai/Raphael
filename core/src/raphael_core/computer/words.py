from raphael_core.ui_words import ui_word, with_ui_words
from ..agent.persona import PREFIXES
from ..ui_languages import fixed_language
from .snapshot import clean_text

ANSWERS = with_ui_words({
    "zh-TW": {"once": "允許一次", "always": "一律允許", "deny": "不要"},
    "en": {"once": "Allow once", "always": "Always allow", "deny": "Deny"},
    "ja": {"once": "今回のみ許可", "always": "常に許可", "deny": "許可しない"},
})

STEPS = with_ui_words({
    "zh-TW": {
        "line": "操作中：{step}",
        "apps": "查看開啟的視窗",
        "open": "開啟「{app}」",
        "look": "查看「{app}」",
        "click": "點擊「{target}」",
        "type": "輸入文字",
        "keys": "按下 {keys}",
        "scroll": "捲動",
        "focus": "移到「{target}」",
        "start": "開始",
    },
    "en": {
        "line": "Operating: {step}",
        "apps": "listing the windows",
        "open": "opening {app}",
        "look": "reading {app}",
        "click": "clicking {target}",
        "type": "typing",
        "keys": "pressing {keys}",
        "scroll": "scrolling",
        "focus": "moving to {target}",
        "start": "starting",
    },
    "ja": {
        "line": "操作中：{step}",
        "apps": "ウィンドウを確認",
        "open": "「{app}」を起動",
        "look": "「{app}」を確認",
        "click": "「{target}」をクリック",
        "type": "文字を入力",
        "keys": "{keys} を押下",
        "scroll": "スクロール",
        "focus": "「{target}」へ移動",
        "start": "開始",
    },
})
TARGET_CHARS = 24
_UNNAMED = with_ui_words({"zh-TW": "此項目", "en": "this item", "ja": "この項目"})
_BRACKETS = str.maketrans({"「": "『", "」": "』", "《": "〈", "》": "〉"})


def target(language: str, name: str) -> str:
    text = clean_text(name, TARGET_CHARS).translate(_BRACKETS)
    return text or _UNNAMED[fixed_language(language)]


def step_line(language: str, step: str, **fields: str) -> str:
    words = STEPS[fixed_language(language)]
    said = words.get(step, words["start"]).format(**fields)
    return wrapped(language, words["line"].format(step=said))


def wrapped(language: str, text: str, which: str = "notice") -> str:
    prefix = getattr(PREFIXES[language], which)
    return f"《{prefix}。{text}》" if language in ("zh-TW", "zh-CN", "ja") else f"《{prefix}. {text}》"


def answers(language: str) -> dict[str, str]:
    return ANSWERS[fixed_language(language)]
