# Adapted from NousResearch/hermes-agent (MIT); see core/packaging/licenses/NOTICES.md.

import json
import re

LENGTH = "length"
PAUSE = "pause"
MAX_NUDGES = 2
MAX_PIECES = 4
MAX_LOOPS = 2
MAX_PAUSES = 4

CONTINUE_NOW = (
    "<harness_note>Continue now. Make the tool calls the task needs, and send your final answer only "
    "after the task is done.</harness_note>"
)
CONTINUE_TEXT = (
    "<harness_note>Your last reply was cut off by the output limit. Continue exactly where it stopped, "
    "without repeating what you wrote.</harness_note>"
)
LOOPED = (
    "<harness_note>Your last reply went round in circles and was dropped. Do not repeat yourself: go on "
    "with the task from where it stands.</harness_note>"
)

_MAX_CHARS = 400
_STEP = r"(?:看|查|找|讀|读|開|开|打開|打开|搜|試|试|確認|确认|檢查|检查|讀取|读取|下載|下载|整理|處理|处理|做)"
_INTENT = re.compile(
    r"(?:\blet me now\b|\bi(?:['’])?ll now\b|\bi will now\b|\bnow i(?:['’]ll| will)\b|\bnext[,:] i\b"
    r"|\blet me (?:first |quickly )?(?:check|look|open|read|search|try|fetch|find|pull)\b"
    r"|\bi(?:['’]ll| will) (?:first |go ahead and |quickly )?(?:check|look|open|read|search|try|fetch|find|pull)\b"
    r"|讓我(?:先|來|現在|接著|馬上|立刻)|我(?:現在|馬上|立刻|接著)(?:就)?(?:來|去|會|將|開始)"
    r"|接下來(?:我)?(?:會|將|要|來)|現在(?:就)?(?:來|開始)"
    rf"|我先(?:來|去)?{_STEP}|(?:^|[，,。！？\s])先(?:來|去)?{_STEP}|接著(?:我)?(?:會|將|要|來|去)?{_STEP}"
    r"|(?:これから|次に|まず)[^。！？\n]{0,40}(?:します|いたします|いきます|みます))"
    r"[^.!?。！？\n]{0,100}[.:：…。]?\s*$",
    re.IGNORECASE,
)


def trailing_continue_intent(text: str) -> bool:
    text = (text or "").strip()
    return bool(text) and len(text) <= _MAX_CHARS and bool(_INTENT.search(text[-160:]))


def _spoken(content: str) -> tuple[str, bool]:
    try:
        data = json.loads(content)
    except ValueError:
        return content, False
    if not isinstance(data, dict):
        return content, False
    messages = data.get("messages")
    last = messages[-1] if isinstance(messages, list) and messages else data.get("text")
    if isinstance(last, str) and last.strip():
        return last, False
    progress = data.get("progress")
    return "", isinstance(progress, str) and bool(progress.strip())


def stalled(content: str) -> bool:
    said, progress_only = _spoken(content)
    return progress_only or trailing_continue_intent(said)
