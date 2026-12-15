# Adapted from NousResearch/hermes-agent (MIT).

from raphael_core.ui_words import ui_word, with_ui_words
import json
import logging
import math
import re
import time
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime

from .retry_utils import RETRY_AFTER_CAP_S, reset_delay_from_message

KINDS = frozenset(("no_model", "credits", "usage_limit", "rate_limit", "overloaded", "server", "auth_expired",
                   "network", "cli_stopped", "permission_denied", "not_found", "tool_broken", "invalid_request", "timeout", "refused", "unknown",
                   "chatgpt_unavailable", "chatgpt_plan_unavailable", "chatgpt_scope",
                   "context_overflow", "payload_too_large", "content_policy", "safety_filter"))
CAUSES = frozenset(("expired", "signed_out", "not_installed"))
LIMIT_CAUSES = frozenset(("plan_spent", "shared_limit"))
KEYED_HELPERS = frozenset(("tavily", "brave", "exa", "jina", "firecrawl"))
TRANSIENT = frozenset(("rate_limit", "overloaded", "server", "network", "timeout", "cli_stopped"))
RETRY_WAITS = (1.0, 3.0, 8.0)
PATIENT_WAITS = (30.0, 60.0, 120.0, 300.0)
_MCP_START = r"required MCP servers failed to initialize"
RECENT = deque(maxlen=40)
logger = logging.getLogger(__name__)

_OWNER_MESSAGES = {
    "zh-TW": {
        "invalid_request": "目前版本與 {name} 的連線不相容，請更新拉斐爾，若已是最新版請回報這項連接問題。",
        "credits": "{name} 的服務點數已用完，請到供應商帳戶補充點數，或在模型選單改用其他來源。",
        "usage_limit": "{name} 的用量已達上限，請等額度重設或選擇其他模型。",
        "rate_limit": "{name} 暫時收到太多請求，請稍後再試。",
        "overloaded": "{name} 目前忙碌中，請稍後再試或選擇其他模型。",
        "server": "{name} 的服務暫時出問題了，請稍後再試。",
        "no_model": "{name} 還沒選擇回答用的模型。",
        "auth_expired": "{name} 還沒登入或缺少金鑰，請到側欄的「連結應用程式」完成連線。",
        "network": "{name} 目前無法連線，請確認網路後再試。",
        "cli_stopped": "{name} 在回答完成前停止了。",
        "permission_denied": "{name} 尚未取得執行此操作的權限，請到側欄的「連結應用程式」檢查它的讀寫工具，並在需要時重新登入授權。",
        "not_found": "找不到 {name} 這次工作需要的項目，請重新選擇原檔、連結或模型，若是連接工具請先重新讀取工具。",
        "tool_broken": "目前無法確認 {name} 這次失敗的原因，請保留原對話並重新嘗試一次，若仍失敗請回報問題。",
        "timeout": "{name} 等待回應太久了，請稍後再試。",
        "refused": "{name} 拒絕了這項請求，請調整請求並遵守原有的限制。",
        "unknown": "目前無法確認 {name} 這次失敗的原因，請保留原對話並重新嘗試一次，若仍失敗請回報問題。",
    },
    "ja": {
        "invalid_request": "このバージョンは {name} と互換性がありません。ラファエルを更新し、最新版なら接続の問題を報告してください。",
        "credits": "{name} のクレジットがなくなりました。提供元のアカウントで追加するか、モデル選択で別のソースを選んでください。",
        "usage_limit": "{name} の利用上限に達しました。利用枠のリセットを待つか、別のモデルを選んでください。",
        "rate_limit": "{name} へのリクエストが一時的に多すぎます。しばらくしてから再試行してください。",
        "overloaded": "{name} は現在混み合っています。しばらく待つか、別のモデルを選んでください。",
        "server": "{name} のサービスで一時的な問題が起きています。しばらくしてから再試行してください。",
        "no_model": "{name} の回答用モデルが未選択です。",
        "auth_expired": "{name} にログインしていないか、必要なキーがありません。サイドバーの「アプリを連携」で接続を完了してください。",
        "network": "{name} に接続できません。ネットワークを確認してから再試行してください。",
        "cli_stopped": "{name} は回答を完了する前に停止しました。",
        "permission_denied": "{name} には操作の権限がありません。サイドバーの「アプリを連携」で読み書きツールを確認し、必要なら再ログインして許可してください。",
        "not_found": "{name} の作業に必要な項目がありません。元のファイル、リンク、モデルを選び直し、接続ツールなら再読み込みしてください。",
        "tool_broken": "{name} の失敗原因を確認できません。この会話を残して一度再試行し、続く場合は問題を報告してください。",
        "timeout": "{name} の応答を待つ時間が長すぎました。しばらくしてから再試行してください。",
        "refused": "{name} はこのリクエストを拒否しました。元の制限を守り、リクエストを見直してください。",
        "unknown": "{name} の失敗原因を確認できません。この会話を残して一度再試行し、続く場合は問題を報告してください。",
    },
    "en": {
        "invalid_request": "This version cannot connect compatibly to {name}. Update Raphael. If it is current, report this connection problem.",
        "credits": "{name} has run out of credits. Add credits in the provider account or choose another source in the model menu.",
        "usage_limit": "{name} has reached its usage limit. Wait for it to reset or choose another model.",
        "rate_limit": "{name} is receiving too many requests right now. Try again shortly.",
        "overloaded": "{name} is busy right now. Wait a little or choose another model.",
        "server": "{name} is having a temporary service problem. Try again later.",
        "no_model": "No answer model has been chosen for {name}.",
        "auth_expired": "{name} is signed out or missing a required key. Complete the connection in Connect apps (sidebar).",
        "network": "{name} cannot connect right now. Check your network and try again.",
        "cli_stopped": "{name} stopped before finishing its answer.",
        "permission_denied": "{name} lacks permission for this action. Check its read and write tools in Connect apps (sidebar) and sign in again if authorization is needed.",
        "not_found": "{name} could not find an item this task needs. Reselect the original file, link or model. Reload tools for a connected app.",
        "tool_broken": "The cause of this failure in {name} is unknown. Keep this conversation and try once more. Report the problem if it continues.",
        "timeout": "{name} took too long to respond. Try again later.",
        "refused": "{name} declined this request. Revise the request while respecting the original restrictions.",
        "unknown": "The cause of this failure in {name} is unknown. Keep this conversation and try once more. Report the problem if it continues.",
    },
}


_OWNER_MESSAGES["en"].update({
    "chatgpt_unavailable": "{name} cannot check ChatGPT plan availability right now. Try again later.",
    "chatgpt_plan_unavailable": "{name}’s selected ChatGPT account cannot use this plan. Check the account and workspace eligibility in Settings > Models > Subscription accounts > ChatGPT, or choose another source.",
    "chatgpt_scope": "{name}’s ChatGPT plan permission is missing. Sign in again and grant plan usage in Settings > Models > Subscription accounts > ChatGPT.",
})
_OWNER_MESSAGES["zh-TW"].update({
    "chatgpt_unavailable": "{name} 目前無法確認訂閱方案是否可用，請稍後重試。",
    "chatgpt_plan_unavailable": "{name} 所選的 ChatGPT 帳號無法使用這項訂閱方案，請到「設定 › 模型 › 訂閱帳號 › ChatGPT」確認登入帳號與工作區資格，或改用其他來源。",
    "chatgpt_scope": "{name} 的 ChatGPT 尚未獲准使用訂閱方案，請到「設定 › 模型 › 訂閱帳號 › ChatGPT」重新登入並允許使用方案。",
})
_OWNER_MESSAGES["ja"].update({
    "chatgpt_unavailable": "{name} は現在サブスクリプションの利用可否を確認できません。後でもう一度お試しください。",
    "chatgpt_plan_unavailable": "{name} が選択した ChatGPT アカウントはこのプランを利用できません。「設定 › モデル › サブスクリプションアカウント › ChatGPT」でアカウントとワークスペースの条件を確認するか、別のソースを選んでください。",
    "chatgpt_scope": "{name} の ChatGPT プラン利用が許可されていません。「設定 › モデル › サブスクリプションアカウント › ChatGPT」で再ログインして許可してください。",
})
_OWNER_MESSAGES["en"].update({
    "context_overflow": "{name} cannot take this much text at once. Start a new conversation or shorten the request.",
    "payload_too_large": "{name} refused the request because it is too big. Remove large attachments or shorten the request.",
    "content_policy": "{name}'s content filter blocked this request. Rephrase it or choose another model.",
    "safety_filter": "Google's safety filter blocked {name}'s reply. Rewording your request and trying again usually works.",
})
_OWNER_MESSAGES["zh-TW"].update({
    "context_overflow": "{name} 一次容納不下這麼多內容，請開新對話或縮短需求。",
    "payload_too_large": "{name} 因為請求太大而拒絕，請移除較大的附件或縮短需求。",
    "content_policy": "{name} 的內容過濾擋下了這項請求，請改寫需求或選擇其他模型。",
    "safety_filter": "Google 的安全篩選器擋下了 {name} 的回覆。換個方式表達需求後再試一次，通常就能成功。",
})
_OWNER_MESSAGES["ja"].update({
    "context_overflow": "{name} は一度にこれだけの量を扱えません。新しい会話を始めるか、依頼を短くしてください。",
    "payload_too_large": "{name} はリクエストが大きすぎるため拒否しました。大きな添付を外すか、依頼を短くしてください。",
    "content_policy": "{name} のコンテンツフィルターがこのリクエストを止めました。表現を変えるか、別のモデルを選んでください。",
    "safety_filter": "Google の安全フィルターが {name} の回答をブロックしました。リクエストの表現を変えて再試行すると、通常は解決します。",
})

_OWNER_MESSAGES = with_ui_words(_OWNER_MESSAGES)

_CAUSE_MESSAGES = with_ui_words({
    "zh-TW": {"expired": "{name} 的登入已過期。", "signed_out": "{name} 還沒登入。", "not_installed": "{name} 還沒安裝。"},
    "ja": {"expired": "{name} のログインの有効期限が切れました。", "signed_out": "{name} にログインしていません。", "not_installed": "{name} がインストールされていません。"},
    "en": {"expired": "{name}'s sign-in has expired.", "signed_out": "{name} is not signed in.", "not_installed": "{name} is not installed."},
})

_RESET_MESSAGES = with_ui_words({
    "en": "{name} has reached its usage limit; it resets {when}. Wait for it or choose another model.",
    "zh-TW": "{name} 的用量已達上限，預計{when}重設。請等額度重設或選擇其他模型。",
    "ja": "{name} の利用上限に達しました。{when}にリセットされます。リセットを待つか、別のモデルを選んでください。",
})
_LIMIT_MESSAGES = with_ui_words({
    "en": {
        "plan_spent": "Your ChatGPT plan's usage is used up. To let Raphael use your ChatGPT credits, allow other apps to use credits in ChatGPT Settings > Usage and set Raphael's app limit there to 100%. Or choose another model.",
        "plan_spent_reset": "Your ChatGPT plan's usage is used up; it resets {when}. To let Raphael use your ChatGPT credits, allow other apps to use credits in ChatGPT Settings > Usage and set Raphael's app limit there to 100%. Or choose another model.",
        "shared_limit": "ChatGPT stopped Raphael's use of your plan: the plan's usage is used up, or Raphael's app limit is reached. ChatGPT Settings > Usage shows when it resets. To go on with your ChatGPT credits, allow apps to use credits there and set Raphael's app limit to 100%. Or choose another model.",
    },
    "zh-TW": {
        "plan_spent": "ChatGPT 方案的額度已用完。要改用 ChatGPT 點數繼續，請到 ChatGPT「設定 › 用量」允許應用程式使用點數，並把拉斐爾的應用程式上限設為 100%；或選擇其他模型。",
        "plan_spent_reset": "ChatGPT 方案的額度已用完，預計{when}重設。要改用 ChatGPT 點數繼續，請到 ChatGPT「設定 › 用量」允許應用程式使用點數，並把拉斐爾的應用程式上限設為 100%；或選擇其他模型。",
        "shared_limit": "ChatGPT 暫停讓拉斐爾使用你的方案：可能是方案額度已用完，也可能是拉斐爾的應用程式上限已到。到 ChatGPT「設定 › 用量」可以看何時重設；要改用 ChatGPT 點數繼續，請在那裡允許應用程式使用點數，並把拉斐爾的應用程式上限設為 100%；或選擇其他模型。",
    },
    "ja": {
        "plan_spent": "ChatGPT プランの利用枠を使い切りました。ラファエルに ChatGPT クレジットを使わせるには、ChatGPT の「設定 › 使用量」で他のアプリによるクレジットの使用を許可し、ラファエルのアプリ上限を 100% にしてください。または別のモデルを選んでください。",
        "plan_spent_reset": "ChatGPT プランの利用枠を使い切りました。{when}にリセットされます。ラファエルに ChatGPT クレジットを使わせるには、ChatGPT の「設定 › 使用量」で他のアプリによるクレジットの使用を許可し、ラファエルのアプリ上限を 100% にしてください。または別のモデルを選んでください。",
        "shared_limit": "ChatGPT がラファエルによるプランの使用を止めました。プランの利用枠を使い切ったか、ラファエルのアプリの上限に達したためです。リセットの時期は ChatGPT の「設定 › 使用量」で確認できます。ChatGPT クレジットで続けるには、そこでアプリによるクレジットの使用を許可し、ラファエルのアプリの上限を 100% にしてください。または別のモデルを選んでください。",
    },
})
_WAITING_MESSAGES = with_ui_words({
    "en": {
        "rate_limit": "{name} is limiting requests right now. The work is intact, and I try again {when}",
        "busy": "{name} is having trouble right now. The work is intact, and I try again {when}",
        "silent": "{name} is not answering. The work is intact, and I try again {when}",
    },
    "zh-TW": {
        "rate_limit": "{name} 暫時限制了請求，工作沒有中斷，{when}再試",
        "busy": "{name} 暫時出了問題，工作沒有中斷，{when}再試",
        "silent": "{name} 暫時沒有回應，工作沒有中斷，{when}再試",
    },
    "ja": {
        "rate_limit": "{name} がリクエストを一時的に制限しています。作業はそのままで、{when}再試行します",
        "busy": "{name} で一時的な問題が起きています。作業はそのままで、{when}再試行します",
        "silent": "{name} から応答がありません。作業はそのままで、{when}再試行します",
    },
})


_SHORT_RATE_WAIT = with_ui_words({
    "ja": "{name} はレート制限中です。{seconds} 秒後に再試行します",
    "en": "{name} is rate-limited; retrying in {seconds} s",
    "zh-TW": "{name} 暫時限流，{seconds} 秒後重試",
})


def short_rate_wait(name, language, seconds):
    return _SHORT_RATE_WAIT[_language(language)].format(name=name, seconds=round(seconds))


def is_retry_notice(text):
    templates = [template for words in _WAITING_MESSAGES.values() for template in words.values()]
    templates.extend(_SHORT_RATE_WAIT.values())
    for template in templates:
        pattern = re.escape(_stopless(template)).replace(r"\{name\}", ".+?").replace(r"\{when\}", ".+?").replace(r"\{seconds\}", r"\d+")
        if re.fullmatch(pattern, _stopless(text)):
            return True
    return False


def _stopless(text):
    return re.sub(r"[.。]$", "", text).replace("。", "，")


def _language(language):
    from .ui_languages import normalize_language
    return normalize_language(language)


def _when(at, language, now=None):
    now = time.time() if now is None else now
    left = at - now
    if left < 90 * 60:
        seconds = max(1, round(left))
        count, unit = (seconds, "s") if seconds < 90 else (math.ceil(seconds / 60), "min")
        return with_ui_words({"en": f"in about {count} {unit}",
                "zh-TW": f"約 {count} {'秒' if unit == 's' else '分鐘'}後",
                "ja": f"約{count}{'秒' if unit == 's' else '分'}後"}, lambda _ui_language: ui_word('in about {p0} {p1}', _ui_language).format(p0=count, p1=ui_word(unit, _ui_language)))[language]
    moment = datetime.fromtimestamp(at)
    clock = moment.strftime("%H:%M")
    today = moment.date() == datetime.fromtimestamp(now).date()
    date = moment.strftime("%m/%d")
    return with_ui_words({"en": f"at {clock}" if today else f"on {date} at {clock}",
            "zh-TW": f"於 {clock}" if today else f"於 {date} {clock}",
            "ja": clock if today else f"{date} {clock}"}, lambda _ui_language: ui_word('at {p0}', _ui_language).format(p0=clock) if today else ui_word('on {p0} at {p1}', _ui_language).format(p0=date, p1=clock))[language]


def scrub(text: str) -> str:
    text = re.sub(r"(?i)\b(?:bearer|basic)\s+[^\s,;\"']+", "[redacted]", text)
    text = re.sub(r'''(?ix)(?<![\w-])(["']?(?:[\w-]*(?:key|token|secret|password|authorization|cookie))["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}]+)''', r"\1[redacted]", text)
    text = re.sub(r"(?i)\b(?:sk[-_]|ak_|lt_|gh[pousr]_|eyJ)[A-Za-z0-9_.-]+", "[redacted]", text)
    return re.sub(r"(?i)\b(?:refresh_token|access_token|id_token)\b", "[credential]", text)


def redact_literals(text: str, secrets) -> str:
    for secret in sorted((item for item in secrets if isinstance(item, str) and item), key=len, reverse=True):
        if isinstance(secret, str) and secret:
            for representation in {secret, json.dumps(secret)[1:-1], json.dumps(secret, ensure_ascii=False)[1:-1]}:
                text = text.replace(representation, "[redacted]")
            if secret.lower().startswith("bearer "):
                text = text.replace(secret[7:], "[redacted]")
    return text


def redact_text_fields(value, redact_text):
    if isinstance(value, str):
        return redact_text(value)
    if isinstance(value, dict):
        return {redact_text_fields(k, redact_text): redact_text_fields(v, redact_text) for k, v in value.items()}
    if isinstance(value, list):
        return [redact_text_fields(item, redact_text) for item in value]
    return value


def redact(value: object, *, secrets=(), limit=240) -> str:
    text = scrub(redact_literals(str(value), secrets))
    text = re.sub(r"[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}", "[email]", text)
    text = re.sub(r"(?i)(?:[a-z]:[\\/]+Users[\\/]+|/Users/|/home/)[^\s\"'<>|,;]+", "[profile path]", text)
    text = re.sub(r"https?://[^\s\"'<>]+", "[url]", text)
    text = re.sub(r"\b[A-Za-z0-9_+/=-]{32,}\b", "[redacted]", text)
    return " ".join(text.split())[:limit]


@dataclass(frozen=True)
class Missing:
    resource: str
    requirement: str
    state: str
    repair: str | None

    def wire(self):
        return {"resource": self.resource, "requirement": self.requirement, "state": self.state, "repair": self.repair}

    @classmethod
    def read(cls, value):
        if not isinstance(value, dict) or set(value) != {"resource", "requirement", "state", "repair"}:
            return None
        if value["state"] not in ("missing", "broken", "unknown", "off"):
            return None
        if any(not isinstance(value[k], str) or not re.fullmatch(r"[a-z0-9_-]{1,64}", value[k]) for k in ("resource", "requirement")):
            return None
        if value["repair"] not in (None, "models", "connections", "store", "search", "read", "vision", "pdf", "computer", "dictation"):
            return None
        return cls(**value)

    def sentence(self, language):
        language = _language(language)
        paths = with_ui_words({
            "zh-TW": {"models": "設定 › 模型", "connections": "側欄的「連結應用程式」", "store": "側欄的「連結應用程式」", "search": "設定 › 工具 › 服務 › 搜尋網路", "read": "設定 › 工具 › 服務 › 讀網頁", "vision": "設定 › 工具 › 服務 › 看圖片", "pdf": "設定 › 工具 › 服務 › 讀 PDF", "computer": "詳細資訊的「電腦」分頁", "dictation": "設定 › 聽寫與快捷鍵"},
            "en": {"models": "Settings > Models", "connections": "Connect apps (sidebar)", "store": "Connect apps (sidebar)", "search": "Settings > Tools > Services > Web search", "read": "Settings > Tools > Services > Read web pages", "vision": "Settings > Tools > Services > Images", "pdf": "Settings > Tools > Services > PDFs", "computer": "the member's Computer tab", "dictation": "Settings > Dictation & shortcuts"},
            "ja": {"models": "設定 › モデル", "connections": "サイドバーの「アプリを連携」", "store": "サイドバーの「アプリを連携」", "search": "設定 › ツール › サービス › ウェブ検索", "read": "設定 › ツール › サービス › ウェブページを読む", "vision": "設定 › ツール › サービス › 画像", "pdf": "設定 › ツール › サービス › PDF を読む", "computer": "メンバーのコンピュータータブ", "dictation": "設定 › 音声入力とショートカット"},
        })
        name = {"searxng": "SearXNG", "chatgpt": "ChatGPT", "composio": "Composio", "search": "Search", "read": "Page reader", "vision": "Image reading", "pdf": "PDF", "computer": "Computer"}.get(self.resource, with_ui_words({"zh-TW": "這項功能", "en": "This feature", "ja": "この機能"})[language])
        if self.resource in ("search", "read", "vision", "computer"):
            name = ui_word(name, language)
        path = paths[language].get(self.repair, "")
        if self.state == "unknown":
            return _OWNER_MESSAGES[language]["unknown"].format(name=name)
        if self.requirement in ("audio_transcriber", "audio_ffmpeg", "audio_decode"):
            return with_ui_words({"zh-TW": "影音附件無法轉錄，請改附 WAV 音訊或文字稿，並聯絡管理者檢查語音辨識與解碼元件；這裡沒有可新增的設定。", "en": "Media transcription is unavailable. Attach WAV audio or a transcript and ask an administrator to check speech recognition and decoding; no setting here can add them.", "ja": "音声を書き起こせません。WAV 音声か文字起こしを添付し、管理者に音声認識と解読機能を確認してください。ここで追加できる設定はありません。"})[language]
        if self.requirement in ("encrypted", "bad_pdf", "no_text"):
            return {"encrypted": with_ui_words({"zh-TW": "這份 PDF 受密碼保護，請在自己的電腦解鎖並另存可讀取副本後重新附加。", "en": "This PDF is password protected. Unlock it on your computer, save a readable copy and attach it again.", "ja": "PDF はパスワードで保護されています。PC で解除し、読めるコピーを添付し直してください。"}), "bad_pdf": with_ui_words({"zh-TW": "這份檔案無法當作 PDF 讀取，請確認原檔並重新匯出 PDF 後附加。", "en": "This file could not be read as a PDF. Check the original and attach a newly exported PDF.", "ja": "PDF として読めません。元のファイルを確認し、書き出し直した PDF を添付してください。"}), "no_text": with_ui_words({"zh-TW": f"這份 PDF 需要圖片辨識，請到「{path}」選擇支援圖片的模型。", "en": f"This PDF needs image recognition. Choose an image-capable model in {path}.", "ja": f"この PDF には画像認識が必要です。「{path}」で画像対応モデルを選んでください。"}, lambda _ui_language: ui_word('This PDF needs image recognition. Choose an image-capable model in {p0}.', _ui_language).format(p0=path))}[self.requirement][language]
        if self.requirement == "url" and self.resource == "searxng":
            return with_ui_words({"zh-TW": f"尚未設定 SearXNG 網址，請到「{path} › SearXNG」填入服務網址並儲存。", "en": f"SearXNG has no service URL. Enter and save it in {path} > SearXNG.", "ja": f"SearXNG の URL が未設定です。「{path} › SearXNG」で入力して保存してください。"}, lambda _ui_language: ui_word('SearXNG has no service URL. Enter and save it in {p0} > SearXNG.', _ui_language).format(p0=path))[language]
        if not path:
            return with_ui_words({"zh-TW": f"{name} 缺少安裝元件，這裡沒有可修復的設定，請聯絡管理者檢查安裝。", "en": f"{name} needs an installation component. There is no setting here to fix it; ask an administrator to check the installation.", "ja": f"{name} のインストールに必要な機能がありません。ここで修復できる設定はないため、管理者に確認してください。"}, lambda _ui_language: ui_word('{p0} needs an installation component. There is no setting here to fix it; ask an administrator to check the installation.', _ui_language).format(p0=name))[language]
        if self.state == "off":
            return with_ui_words({"zh-TW": f"{name} 已關閉，若你要使用，請到「{path}」開啟後再試。", "en": f"{name} is turned off. If you want to use it, enable it in {path} and try again.", "ja": f"{name} はオフです。利用する場合は「{path}」で有効にしてください。"}, lambda _ui_language: ui_word('{p0} is turned off. If you want to use it, enable it in {p1} and try again.', _ui_language).format(p0=name, p1=path))[language]
        if self.resource == "chatgpt" and self.requirement == "provider":
            return with_ui_words({"zh-TW": f"ChatGPT 登入已失效，請到「{path} › 訂閱帳號 › ChatGPT」重新登入。", "en": f"ChatGPT sign-in has expired. Sign in again in {path} > Subscription accounts > ChatGPT.", "ja": f"ChatGPT のログインが無効です。「{path} › アカウント › ChatGPT」で再ログインしてください。"}, lambda _ui_language: ui_word('ChatGPT sign-in has expired. Sign in again in {p0} > Subscription accounts > ChatGPT.', _ui_language).format(p0=path))[language]
        if self.requirement == "provider" and self.state == "broken":
            return with_ui_words({"zh-TW": f"所選模型的供應商無法驗證這份登入資料，請到「{path}」開啟該供應商並更新憑證。", "en": f"The selected model's provider could not verify its credentials. Open its card in {path} and update the credentials.", "ja": f"モデルのプロバイダーが認証情報を確認できません。「{path}」で該当カードを開いて更新してください。"}, lambda _ui_language: ui_word("The selected model's provider could not verify its credentials. Open its card in {p0} and update the credentials.", _ui_language).format(p0=path))[language]
        if self.requirement == "provider":
            return with_ui_words({"zh-TW": f"所選模型的供應商尚未連線，請到「{path}」開啟該供應商並補齊登入資料。", "en": f"The selected model's provider is not connected. Open its card in {path} and complete sign-in or credentials.", "ja": f"選択したモデルのプロバイダーに接続できません。「{path}」の該当カードで接続を完了してください。"}, lambda _ui_language: ui_word("The selected model's provider is not connected. Open its card in {p0} and complete sign-in or credentials.", _ui_language).format(p0=path))[language]
        return with_ui_words({"zh-TW": f"{name} 尚未設定完成，請到「{path}」補齊所需設定後再試。", "en": f"{name} is not ready. Complete its required setup in {path} and try again.", "ja": f"{name} の設定が完了していません。「{path}」で必要な設定を完了してください。"}, lambda _ui_language: ui_word('{p0} is not ready. Complete its required setup in {p1} and try again.', _ui_language).format(p0=name, p1=path))[language]


def missing_for(kind, tool, detail=None):
    if tool in ("image_generate", "video_generate") and kind == "not_configured":
        return Missing("image" if tool == "image_generate" else "video", "image_generation" if tool == "image_generate" else "video_generation", "missing", "models")
    if tool == "provider" and kind in ("provider_missing", "provider_broken", "provider_off", "chatgpt_scope", "chatgpt_plan_unavailable"):
        requirement = kind if kind.startswith("chatgpt_") else "provider"
        state = kind.removeprefix("provider_") if kind.startswith("provider_") else "broken"
        return Missing(detail or "provider", requirement, state, "models")
    if tool in ("web_search", "web_read") and kind in ("missing_secret", "no_key") and detail in KEYED_HELPERS:
        return Missing(detail, "key", "missing", "search" if tool == "web_search" else "read")
    if tool != "computer" or kind not in ("not_configured", "missing_secret", "no_key", "disabled", "vision_unsupported", "unavailable"):
        return None
    requirement = {"missing_secret": "key", "no_key": "key", "vision_unsupported": "model",
                   "unavailable": "installation"}.get(kind, "setup")
    return Missing("computer", requirement, "off" if kind == "disabled" else "missing",
                   None if requirement == "installation" else "computer")


@dataclass(frozen=True)
class Failure:
    kind: str
    reason: str
    resets_at: float | None = field(default=None, compare=False)
    missing: Missing | None = None
    detail: str | None = field(default=None, compare=False)
    cause: str | None = field(default=None, compare=False)

    @property
    def transient(self):
        return self.kind in TRANSIENT

    @property
    def retry_after(self):
        return None if self.resets_at is None else max(0.0, self.resets_at - time.time())

    def wire(self):
        wire = {"kind": self.kind, "reason": self.reason}
        if self.detail:
            wire["detail"] = self.detail
        if self.missing is not None:
            wire["missing"] = self.missing.wire()
        if self.cause is not None:
            wire["cause"] = self.cause
        if self.resets_at is not None:
            wire["resets_at"] = self.resets_at
        return wire

    def sentence(self, name, language="en", *, now=None):
        language = _language(language)
        if self.kind == "invalid_request" and self.reason == "model_mismatch":
            return _MODEL_MISMATCH[language].format(models=self.detail)
        if self.kind == 'tool_broken' and self.reason in ('CLI tool is missing', 'CLI tool failed'):
            messages = (with_ui_words({'zh-TW': '{name} 找不到這次工作需要的工具，請更新拉斐爾；若已是最新版，請保留對話並回報問題。',
                'en': '{name} could not find a required tool. Update Raphael; if it is current, keep this conversation and report the problem.',
                'ja': '{name} は必要なツールを見つけられませんでした。ラファエルを更新し、最新版ならこの会話を残して問題を報告してください。'})
                if self.reason == 'CLI tool is missing' else with_ui_words({'zh-TW': '{name} 呼叫工具時發生錯誤，請查看工作詳情並保留對話以供檢查。',
                'en': '{name} encountered a tool error. Check the work details and keep this conversation for diagnosis.',
                'ja': '{name} のツール呼び出しでエラーが発生しました。作業の詳細を確認し、この会話を残してください。'}))
            return messages[language].format(name=name)
        if self.kind in ("tool_broken", "cli_stopped") and (server := re.search(_MCP_START + r":\s*([\w., -]+)", self.reason, re.I)):
            servers = server[1].strip()[:100]
            return with_ui_words({"zh-TW": "{name} 無法啟動必要的 MCP 伺服器：{servers}。", "en": "{name} could not start the required MCP server: {servers}.", "ja": "{name} は必須の MCP サーバーを起動できませんでした：{servers}。"})[language].format(name=name, servers=servers)
        if self.cause in CAUSES:
            return _CAUSE_MESSAGES[language][self.cause].format(name=name)
        if self.missing is not None:
            text = _OWNER_MESSAGES[language][self.kind].format(name=name) if self.kind.startswith("chatgpt_") else self.missing.sentence(language)
            return f"{name}: {text}" if self.missing.requirement == "provider" and not self.kind.startswith("chatgpt_") else text
        if self.kind == "usage_limit" and self.cause in LIMIT_CAUSES:
            key = "plan_spent_reset" if self.cause == "plan_spent" and self.resets_at is not None else self.cause
            when = _when(self.resets_at, language, now) if self.resets_at is not None else ""
            return _LIMIT_MESSAGES[language][key].format(when=when)
        if self.kind == "usage_limit" and self.resets_at is not None:
            return _RESET_MESSAGES[language].format(name=name, when=_when(self.resets_at, language, now))
        messages = _OWNER_MESSAGES[language]
        return messages.get(self.kind, messages["unknown"]).format(name=name)

    def waiting(self, name, language, seconds):
        language = _language(language)
        family = ("rate_limit" if self.kind == "rate_limit" else "busy" if self.kind in ("overloaded", "server") else "silent")
        return _WAITING_MESSAGES[language][family].format(name=name, when=_when(time.time() + seconds, language))


_MODEL_MISMATCH = {
    "en": "Codex selected a different model. Requested ≠ reported: {models}.",
    "zh-TW": "Codex 選用了其他模型。指定模型 ≠ 回報模型：{models}。",
    "ja": "Codex が別のモデルを選択しました。指定 ≠ 応答：{models}。",
    "zh-CN": "Codex 选择了其他模型。指定模型 ≠ 返回模型：{models}。",
    "ko": "Codex가 다른 모델을 선택했습니다. 요청 ≠ 응답: {models}.",
    "es": "Codex eligió otro modelo. Solicitado ≠ indicado: {models}.",
    "fr": "Codex a choisi un autre modèle. Demandé ≠ annoncé : {models}.",
    "de": "Codex hat ein anderes Modell gewählt. Angefordert ≠ gemeldet: {models}.",
    "pt-BR": "O Codex escolheu outro modelo. Solicitado ≠ informado: {models}.",
    "it": "Codex ha scelto un altro modello. Richiesto ≠ comunicato: {models}.",
    "ru": "Codex выбрал другую модель. Запрошена ≠ получена: {models}.",
    "vi": "Codex đã chọn mô hình khác. Yêu cầu ≠ phản hồi: {models}.",
    "th": "Codex เลือกโมเดลอื่น โมเดลที่ขอ ≠ โมเดลที่รายงาน: {models}",
    "id": "Codex memilih model lain. Diminta ≠ dilaporkan: {models}.",
    "tr": "Codex başka bir model seçti. İstenen ≠ bildirilen: {models}.",
}


_ALIASES = {"auth": "auth_expired", "login": "auth_expired", "not_configured": "auth_expired", "missing_key": "auth_expired",
            "needs_composio_key": "auth_expired",
            "missing_secret": "auth_expired", "reconnect": "auth_expired", "scope": "permission_denied", "denied": "permission_denied",
            "toolkit_not_allowed": "permission_denied", "gone": "not_found", "protocol": "tool_broken", "http_error": "server",
            "quota": "usage_limit", "usage_limit_reached": "usage_limit", "rate_limited": "rate_limit", "offline": "network", "serverOverloaded": "overloaded",
            "refusal": "refused", "bad_request": "refused", "tool_error": "tool_broken", "no_key": "auth_expired",
            "bad_arguments": "tool_broken", "bad_response": "tool_broken", "vault": "tool_broken",
            "resume_failed": "tool_broken", "forbidden": "refused", "presence_required": "refused",
            "approval_required": "permission_denied", "descriptor_changed": "permission_denied", "secret_store": "permission_denied",
            "url_not_seen": "refused", "memory_refused": "refused", "computer_fault": "tool_broken",
            "plan_excluded": "permission_denied", "allowance_spent": "usage_limit",
            "context_length_exceeded": "context_overflow", "request_too_large": "payload_too_large",
            "content_filter": "content_policy", "content_policy_violation": "content_policy",
            "safety_violation": "content_policy"}

_CREDITS = (r"insufficient[_ ]?(?:credits|funds|quota|balance)|out of (?:credits|funds)|no credits|payment required|credit balance"
            r"|top up your|exceeded your current quota|billing[_ ](?:hard[_ ])?limit|billing_not_active|budget limit exceeded|\b402\b")
_QUOTA = r"usage[_ ]?limit|quota|hit your (?!rate)[\w ]*limit|resource_exhausted"
_QUOTA_WALL = _QUOTA + r"|limit exceeded|resource has been exhausted|(?:weekly|monthly) limit"
_THROTTLE = r"rate.?limit|too many requests|requests? per|tokens? per|per[- ]minute|throttl"
_PAYLOAD = r"request entity too large|payload too large|request_too_large|request exceeds the maximum size"
_OVERFLOW = (r"context[_ ](?:length|window|size)|maximum context|(?:prompt|input) is too long|too many tokens|token limit"
             r"|input exceeds the maximum length(?: of \d+ characters)?"
             r"|maximum (?:allowed )?input length|maximum number of (?:input )?tokens|max_model_len|maximum model length"
             r"|reduce the length|more than max tokens|上下文長度|上下文长度|超過最大長度|超过最大长度")
_CONTENT_POLICY = (r"content[_ ]filter|content[_ ]polic|usage polic|flagged (?:by|for)|safeguards? flagged|safety (?:system|filter|polic)"
                   r"|responsibleaipolicyviolation|data_inspection_failed")
_SIGN_IN_WORDS = (r"(?:please )?run /login|not signed in|not authenticated|(?:log ?in|sign ?in) again|log ?out and (?:log|sign) ?in|could not be refreshed|refresh token"
                  r"|invalid(?:ated)? (?:authentication|credentials|token|api key)|(?:please )?(?:log|sign) ?in (?:first|to continue)")
_SIGNED_OUT = (r"not (?:logged|signed) in|not authenticated|no (?:stored |saved )?(?:credentials|login session)|logged out|signed out"
               r"|authentication required\b[^\n]{0,40}\blog ?in\b")


_PLAN_REFUSAL = (r"entitlement_required|not (?:included|available) (?:in|on|with) (?:your|this|the) (?:current )?(?:plan|subscription)"
                 r"|upgrade (?:your|the) (?:plan|subscription|workspace)|requires? an? (?:paid|higher|upgraded|different) plan")
_WAIT_WORDS = (r"try again|retry (?:in|after|later)|rate.?limit|usage.?limit|quota|too many requests"
               r"|[\"']retryability[\"']\s*:\s*[\"'](?:later|soon|now)")
_TRY_AGAIN_AFTER = re.compile(r"(?:try again|retry)\s+(?:in|after)\s+(?:about|around|approximately|roughly|~)?\s*(\d+(?:\.\d+)?)\s*"
                              r"(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)\b", re.I)
_UNIT_SECONDS = {"s": 1, "m": 60, "h": 3600}


def plan_refusal(text) -> bool:
    said = str(text or "")
    return bool(re.search(_PLAN_REFUSAL, said, re.I)) and not re.search(_WAIT_WORDS, said, re.I)


def allowance_wait(text) -> tuple[bool, float | None]:
    said = str(text or "")
    if not re.search(_QUOTA_WALL + "|" + _THROTTLE, said, re.I) or re.search(_CREDITS, said, re.I):
        return False, None
    match = _TRY_AGAIN_AFTER.search(said)
    if match:
        return True, float(match[1]) * _UNIT_SECONDS[match[2][0].lower()]
    return True, reset_delay_from_message(said)


def sign_in_cause(kind, *texts):
    if kind != "auth_expired":
        return None
    return "signed_out" if re.search(_SIGNED_OUT, " ".join(str(text) for text in texts if text), re.I) else "expired"


def _status(value, error):
    candidates = [getattr(value, "status", None), getattr(value, "status_code", None)]
    for source in (value, error):
        if isinstance(source, dict):
            candidates += [source.get("status"), source.get("status_code"), source.get("httpStatusCode")]
    return next((c for c in candidates if type(c) is int and c), None)


def _seconds_to_reset(value, error, raw):
    for source in (value, error):
        given = source.get("retry_after") if isinstance(source, dict) else getattr(source, "retry_after", None)
        if type(given) in (int, float) and given > 0:
            return float(given)
        at = source.get("resets_at") if isinstance(source, dict) else None
        if type(at) in (int, float) and at > time.time():
            return at - time.time()
    seconds = reset_delay_from_message(raw)
    return seconds if seconds else None


def _turned_down(status, text):
    if status == 413 or re.search(_PAYLOAD, text, re.I):
        return "payload_too_large"
    if status != 429 and not (status or 0) >= 500 and re.search(_OVERFLOW, text, re.I) and not re.search(_THROTTLE, text, re.I):
        return "context_overflow"
    if re.search(_CONTENT_POLICY, text, re.I):
        return "content_policy"
    return None


def classify(value: object, *, secrets=(), record=True) -> Failure:
    if isinstance(value, Failure):
        return value
    if isinstance(getattr(value, "diagnostic", None), Failure):
        return value.diagnostic
    raw = json.dumps(value, ensure_ascii=False, default=str) if isinstance(value, (dict, list)) else str(value)
    code = getattr(value, "kind", None) or (value.get("kind") if isinstance(value, dict) else None)
    error = value.get("error", value) if isinstance(value, dict) else None
    status = _status(value, error)
    reason = raw
    if isinstance(value, dict):
        if isinstance(error, dict):
            code = code or error.get("code") or error.get("kind")
            reason = error.get("message") or error.get("reason") or str(code or "Unknown failure")
        else:
            reason = value.get("message") or error
    kind = _ALIASES.get(str(code), str(code)) if code else _ALIASES.get(raw, raw)
    searchable = f"{status or ''} {type(value).__name__} {raw}"
    wait = _seconds_to_reset(value, error, raw)
    said = f"{reason} {code}" if isinstance(code, str) and kind not in KINDS else str(reason)
    if kind not in KINDS or kind in ("unknown", "tool_broken", "refused", "invalid_request"):
        kind = _turned_down(status, said) or kind
    if status == 429 and kind not in KINDS:
        kind = "rate_limit"
    if kind == "rate_limit":
        soon = bool(wait and wait <= RETRY_AFTER_CAP_S)
        if re.search(_CREDITS, said, re.I) and not soon:
            kind = "credits"
        elif re.search(_QUOTA_WALL, said, re.I) and not re.search(_THROTTLE, said, re.I) and not soon:
            kind = "usage_limit"
    if kind not in KINDS or kind in ("unknown", "tool_broken", "server"):
        fallback = kind if kind in KINDS else "unknown"
        patterns = (
            ("timeout", r"docker_start_timeout"),
            ("tool_broken", r"docker_(?:stopped|start_failed|missing)"),
            ('tool_broken', r'\bCLI tool (?:is missing|failed)\b'),
            ("tool_broken", _MCP_START),
            ("cli_stopped", r"CLI (?:process|stream) ended before completion|CLI ended without an answer"),
            ("credits", _CREDITS),
            ("usage_limit", _QUOTA),
            ("refused", r"safety|policy violation|refusal|owner.{0,20}(?:denied|said no)"),
            ("auth_expired", r"\b401\b|unauthorized|auth|not logged in|token.{0,20}expired|missing[_ ](?:key|secret)|not_configured|" + _SIGN_IN_WORDS),
            ("permission_denied", r"\b403\b|forbidden|permission|access_denied|missing_scopes|toolkit_not_allowed"),
            ("not_found", r"\b404\b|not[_ ]found|no such|\bgone\b"),
            ("overloaded", r"server[_ ]?overloaded|overload|at capacity|\b529\b"),
            ("rate_limit", r"\b429\b|rate.?limit|too many requests"),
            ("server", r"\b5\d\d\b|server error|service unavailable|bad gateway"),
            ("timeout", r"timeout|timed out|\b408\b"),
            ("network", r"network|offline|econn|epipe|connection (?:failed|reset|refused)|fetch failed|ConnectError|ConnectionError"),
            ("tool_broken", r"protocol|schema|tool_error|tool_broken|bad_response|JSONDecodeError"),
        )
        kind = next((kind for kind, pattern in patterns if re.search(pattern, searchable, re.I)), fallback)
    if isinstance(value, BaseException) and kind == "unknown":
        reason = type(value).__name__
    missing = Missing.read(value.get("missing")) if isinstance(value, dict) else None
    detail = value.get("detail") if isinstance(value, dict) else None
    safe_detail = "\n".join(redact(line, secrets=secrets, limit=500) for line in str(detail).splitlines())[:4000] if detail else None
    cause = value.get("cause") if isinstance(value, dict) else None
    details = getattr(value, "details", None)
    limit = {"plan": "plan_spent", "shared": "shared_limit"}.get(details.get("limit")) if kind == "usage_limit" and isinstance(details, dict) else None
    cause = limit or (cause if cause in CAUSES and kind == ("unknown" if cause == "not_installed" else "auth_expired")
                      or cause in LIMIT_CAUSES and kind == "usage_limit" else None)
    failure = Failure(kind, redact(reason, secrets=secrets) or kind, time.time() + wait if wait else None, missing, safe_detail, cause)
    if record:
        line = f"{failure.kind}: {failure.reason}"
        RECENT.append(line)
        logger.warning("Failure %s", line)
    return failure


def tool_failure(kind, content="", *, record=True):
    try:
        data = json.loads(content)
    except (ValueError, TypeError):
        data = None
    if isinstance(data, dict) and (data.get("kind") in KINDS or data.get("error")):
        return classify(data, record=record)
    return classify({"kind": kind, "message": content or kind or "unknown"}, record=record)


CORRECTIVE_NOTE = "<harness_note>A call failed in this turn. Before you finish, take the next plausible way, or say why none fits."
LEDGER_FAILED = 6
LEDGER_UNTRIED = 40
SIGN_IN_FAILED = ("A sign-in or an authorization failure is the owner's to fix: tell the owner the app needs signing in again. "
                  "Do not take its work to a browser or your computer.")
OTHER_WAYS_TO_TRY = "Try other arguments, a source or your computer's browser when appropriate."


def signed_out(kind, content):
    return tool_failure(kind, content, record=False).kind == "auth_expired"


def failed_kind(kind, content, worded=False):
    if worded:
        return ""
    return "auth_expired" if signed_out(kind, content) else kind or "failed"


def failure_ledger(failed, untried):
    seen = list(dict.fromkeys(f"{redact(tool, limit=80)} ({redact(kind, limit=40)})" if kind else redact(tool, limit=80)
                              for tool, kind in failed))
    lines = [CORRECTIVE_NOTE]
    if seen:
        lines.append("Failed: " + ", ".join(seen[-LEDGER_FAILED:]) + ".")
    untried = list(untried)
    if untried:
        more = len(untried) - LEDGER_UNTRIED
        lines.append("Offered and not tried yet: " + ", ".join(untried[:LEDGER_UNTRIED]) + (f", and {more} more" if more > 0 else "") + ".")
    ways = SIGN_IN_FAILED if failed and failed[-1][1] == "auth_expired" else OTHER_WAYS_TO_TRY
    lines.append(f"Read the cause and fix what you can. {ways} "
                 "Check an uncertain effect before any retry. Never repeat a failed card automatically. Ask the owner only for what "
                 "only they can give or when the ways left cost far more than the result is worth. Never claim success without evidence.</harness_note>")
    return "\n".join(lines)
