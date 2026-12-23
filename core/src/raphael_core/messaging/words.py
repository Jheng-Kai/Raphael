from raphael_core.ui_words import ui_word, with_ui_words
import re
from collections.abc import Sequence

HEARD_CHARS = 80

_WORDS: dict[str, dict[str, str]] = with_ui_words({
    "zh-TW": {
        "queued": "已排隊，會依序回答。",
        "intro": "我是拉斐爾。直接傳訊息給我，我會像在電腦前一樣回答你。傳 /stop 可以中斷正在跑的背景任務。",
        "pair": "這個機器人是私人的。請這個機器人的擁有者在電腦上的對話中，核准配對卡的 {code}（10 分鐘內有效）。",
        "paired": "已連接。現在可以傳訊息給我了。",
        "unsupported": "目前只能處理文字、語音訊息、圖片和 PDF。",
        "file_large": "這個檔案太大了（上限 {mb} MB）。",
        "files_first": "（只看了前 {count} 個檔案。）",
        "stopped": "已中斷。",
        "nothing": "目前沒有在跑的任務。",
        "confirm": "（這需要你的確認，請到電腦上回答。）",
        "failed": "這次工作未完成，請在電腦的拉斐爾開啟原對話，確認「設定 › 模型」的登入、「設定 › 聽寫與快捷鍵」的語音模型或側欄的「連結應用程式」的連接狀態後再試。",
        "heard": "聽到：「{text}」",
        "voice_empty": "沒有聽到內容。",
        "voice_large": "這則語音太大了（上限 {mb} MB）。",
        "link_file": "{name}（無法傳到這裡，請在電腦上開啟）",
        "link_local": "（這個連結只能在電腦上開啟）",
    },
    "en": {
        "queued": "Queued. I'll answer in order.",
        "intro": "I'm Raphael. Send me a message and I'll answer as I would at your computer. Send /stop to interrupt a background task.",
        "pair": "This bot is private. Ask the owner to approve code {code} on the pairing card in this bot's member conversation in Raphael on the computer (valid for 10 minutes).",
        "paired": "Connected. You can message me now.",
        "unsupported": "I can only read text, voice messages, images and PDFs for now.",
        "file_large": "That file is too large (the limit is {mb} MB).",
        "files_first": "(I looked at the first {count} files only.)",
        "stopped": "Stopped.",
        "nothing": "Nothing is running.",
        "confirm": "(This needs your confirmation. Please answer at the computer.)",
        "failed": "This task did not finish. Open the original conversation on your computer and check Settings > Models for sign-in, Settings > Dictation & shortcuts for speech models, or Connect apps (sidebar) for connected apps before retrying.",
        "heard": "Heard: “{text}”",
        "voice_empty": "I didn't hear anything.",
        "voice_large": "That voice message is too large (the limit is {mb} MB).",
        "link_file": "{name} (couldn't be sent here; open it on the computer)",
        "link_local": "(a link that opens only on the computer)",
    },
    "ja": {
        "queued": "順番にお答えします。",
        "intro": "ラファエルです。メッセージを送ってください。パソコンの前と同じように答えます。/stop でバックグラウンドの作業を止められます。",
        "pair": "このボットは非公開です。パソコンのラファエルで、このボットのメンバーとの会話に届くペアリングカードのコード {code} を承認してください（10 分間有効）。",
        "paired": "接続しました。メッセージを送ってください。",
        "unsupported": "今はテキスト、音声メッセージ、画像、PDF だけ読めます。",
        "file_large": "このファイルは大きすぎます（上限 {mb} MB）。",
        "files_first": "（最初の {count} 個のファイルだけ見ました。）",
        "stopped": "止めました。",
        "nothing": "実行中の作業はありません。",
        "confirm": "（確認が必要です。パソコンで答えてください。）",
        "failed": "作業が完了しませんでした。PC の元の会話を開き、「設定 › モデル」のログイン、「設定 › 音声入力とショートカット」の音声モデル、サイドバーの「アプリを連携」の状態を確認してから再試行してください。",
        "heard": "聞き取り：「{text}」",
        "voice_empty": "何も聞こえませんでした。",
        "voice_large": "この音声メッセージは大きすぎます（上限 {mb} MB）。",
        "link_file": "{name}（ここには送れませんでした。パソコンで開いてください）",
        "link_local": "（パソコンでしか開けないリンクです）",
    },
})


def words(language: str, key: str, **values: str) -> str:
    table = _WORDS.get(language, _WORDS["en"])
    return table[key].format(**values)


_QUESTION_WORDS: dict[str, dict[str, str]] = with_ui_words({
    "zh-TW": {"one": "回覆選項字母（例如 A）。", "many": "可複選。回覆選項字母（例如 A、C）。", "skip": "回覆「略過」可以略過。", "own": "也可以直接寫下你的答案。"},
    "en": {"one": "Reply with a letter, for example A.", "many": "Choose all that apply: reply with letters, for example A, C.",
           "skip": "Reply \"skip\" to skip it.", "own": "Or write your own answer."},
    "ja": {"one": "選択肢の記号で答えてください（例: A）。", "many": "複数選べます。記号で答えてください（例: A、C）。",
           "skip": "「スキップ」と返すと飛ばせます。", "own": "自分の言葉で答えることもできます。"},
})


def question_text(language: str, payload: dict) -> str:
    table = _QUESTION_WORDS.get(language, _QUESTION_WORDS["en"])
    options, notes = payload.get("options", []), payload.get("descriptions", [])
    lines = [payload["question"]]
    if payload.get("subtitle"):
        lines.append(payload["subtitle"])
    if options:
        lines.append("")
        for index, option in enumerate(options):
            lines.append(f"{chr(65 + index)}. {option}" + (f" — {notes[index]}" if index < len(notes) and notes[index] else ""))
        lines.append("")
        lines.append(table["many" if payload.get("multiple") else "one"])
        if payload.get("skip"):
            lines.append(table["skip"])
        if payload.get("free_text", True):
            lines.append(table["own"])
    elif payload.get("skip"):
        lines.extend(["", table["skip"]])
    return "\n".join(lines)


def heard(language: str, transcript: str) -> str:
    text = " ".join(transcript.split())
    if len(text) > HEARD_CHARS:
        head = text[:HEARD_CHARS].rstrip()
        text = f"{head}… [{len(text) - len(head):,} characters omitted]"
    return words(language, "heard", text=text)


def plain_replies(texts: Sequence[str]) -> list[str]:
    from ..agent.persona import PREFIXES

    names = "|".join(re.escape(p) for prefixes in PREFIXES.values() for p in prefixes)
    opening = re.compile(rf"^《(?:{names})[。.：:]\s*", re.I)
    plain = list(texts)
    open_at = -1

    def closed(end: int) -> bool:
        depth, at = 1, open_at
        while at < end:
            depth += plain[at].count("《") - plain[at].count("》")
            if depth <= 0:
                break
            at += 1
        if not plain[at].rstrip().endswith("》"):
            return depth <= 0
        plain[at] = plain[at].rstrip()[:-1]
        return True

    for index, text in enumerate(texts):
        found = opening.match(text.lstrip())
        if found is None or (open_at >= 0 and not closed(index - 1)):
            continue
        open_at = index
        plain[index] = text.lstrip()[found.end():]
    if open_at >= 0:
        closed(len(texts) - 1)
    return plain


def compose(prefix: str, text: str, detail: str | None) -> str:
    mark = prefix.strip().strip("《》").rstrip("。.").strip()
    body = text.strip()
    if mark:
        stop = "。" if mark in ("答", "解", "告", "否", "了", "問", "问") else ". "
        line = f"《{mark}{stop}{body}》"
    else:
        line = body
    if detail and detail.strip() and detail.strip() != text.strip():
        return f"{line}\n\n{detail.strip()}" if line else detail.strip()
    return line
