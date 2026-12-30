from raphael_core.ui_words import with_ui_words
import json
import asyncio
import re
import sqlite3
from contextlib import asynccontextmanager, contextmanager
from contextvars import ContextVar
from functools import wraps
from urllib.parse import urlsplit
from uuid import uuid4
from .offer_words import ACTIVITY
from .steps import reason_of
from ..memory.scan import find_secret
from ..messaging.words import plain_replies

_ACTIVE = ContextVar("public_action", default=None)
_PRIVATE = re.compile(r"password|passwd|token|secret|key|authorization|credential|cookie|login", re.I)
_SENSITIVE = re.compile(r"(?:https?://|(?<![\w.+-])[\w.+-]+@[\w.-]+|(?:sk|ghp|gho|eyJ)[-_A-Za-z0-9]{8,}|[A-Za-z0-9_-]{24,}|password|token|secret|authorization|api.?key)", re.I)
_UNSAID = re.compile(r"\b[a-z][\w+.-]*://|\w=\S", re.I)
_FOLDER_CHANGE = re.compile(r"^\s*(?:(?:cd|chdir|pushd|push-location|set-location|sl)(?:[ \t]+(?:/d|-literalpath|-path))?[ \t]+(?:\"[^\"\n]*\"|'[^'\n]*'|[^\s;&|]+)[ \t]*(?:&&|;|\r?\n)\s*)+", re.I)
SAID_CHARS = 200
SHOWN_AS_CARDS = frozenset({"ask_owner", "email_draft", "slack_draft", "connect_app", "request_secret",
                            "proposal_create", "task_plan"})
_APPS = {"googlecalendar":"Google Calendar", "github":"GitHub", "gmail":"Gmail", "notion":"Notion", "slack":"Slack", "googledrive":"Google Drive"}
_MEDIA_ACTIONS = {
    "image_generate": {
        "en": ("Drawing a picture", "Drew a picture"),
        "zh-TW": ("正在畫圖", "已畫好一張圖"),
        "zh-CN": ("正在画图", "已画好一张图"),
        "ja": ("絵を描いています", "絵を描きました"),
        "ko": ("그림을 그리는 중", "그림을 그렸어요"),
        "es": ("Dibujando una imagen", "Dibujé una imagen"),
        "fr": ("Création d’une image", "Image créée"),
        "de": ("Zeichne ein Bild", "Bild gezeichnet"),
        "pt-BR": ("Desenhando uma imagem", "Desenhei uma imagem"),
        "it": ("Sto disegnando un’immagine", "Ho disegnato un’immagine"),
        "ru": ("Рисую картинку", "Картинка готова"),
        "tr": ("Resim çiziyorum", "Resim çizdim"),
        "th": ("กำลังวาดภาพ", "วาดภาพแล้ว"),
        "vi": ("Đang vẽ tranh", "Đã vẽ tranh"),
        "id": ("Sedang menggambar", "Selesai menggambar"),
    },
    "video_generate": {
        "en": ("Making a video", "Made a video"),
        "zh-TW": ("正在製作影片", "已做好一支影片"),
        "zh-CN": ("正在制作视频", "已做好一个视频"),
        "ja": ("動画を作っています", "動画を作りました"),
        "ko": ("동영상을 만드는 중", "동영상을 만들었어요"),
        "es": ("Creando un vídeo", "Creé un vídeo"),
        "fr": ("Création d’une vidéo", "Vidéo créée"),
        "de": ("Erstelle ein Video", "Video erstellt"),
        "pt-BR": ("Criando um vídeo", "Criei um vídeo"),
        "it": ("Sto creando un video", "Ho creato un video"),
        "ru": ("Создаю видео", "Видео готово"),
        "tr": ("Video hazırlıyorum", "Video hazırladım"),
        "th": ("กำลังสร้างวิดีโอ", "สร้างวิดีโอแล้ว"),
        "vi": ("Đang tạo video", "Đã tạo video"),
        "id": ("Sedang membuat video", "Video selesai dibuat"),
    },
    "text_to_speech": {
        "en": ("Recording speech", "Recorded speech"),
        "zh-TW": ("正在錄製語音", "已錄好語音"),
        "zh-CN": ("正在录制语音", "已录好语音"),
        "ja": ("音声を録音しています", "音声を録音しました"),
        "ko": ("음성을 녹음하는 중", "음성을 녹음했어요"),
        "es": ("Grabando la voz", "Grabé la voz"),
        "fr": ("Enregistrement de la voix", "Voix enregistrée"),
        "de": ("Nehme Sprache auf", "Sprache aufgenommen"),
        "pt-BR": ("Gravando a voz", "Gravei a voz"),
        "it": ("Sto registrando la voce", "Ho registrato la voce"),
        "ru": ("Записываю голос", "Голос записан"),
        "tr": ("Ses kaydediyorum", "Sesi kaydettim"),
        "th": ("กำลังบันทึกเสียงพูด", "บันทึกเสียงพูดแล้ว"),
        "vi": ("Đang ghi âm giọng nói", "Đã ghi âm giọng nói"),
        "id": ("Sedang merekam suara", "Suara selesai direkam"),
    },
}
_ATTACHMENT_COPY = {
    "zh-TW": ("正在複製附件到電腦", "已複製附件到電腦"),
    "en": ("Copying an attachment to the computer", "Copied an attachment to the computer"),
    "ja": ("添付ファイルをコンピューターにコピーしています", "添付ファイルをコンピューターにコピーしました"),
    "zh-CN": ("正在将附件复制到电脑", "已将附件复制到电脑"),
    "ko": ("첨부 파일을 컴퓨터에 복사하는 중", "첨부 파일을 컴퓨터에 복사함"),
    "es": ("Copiando un archivo adjunto al equipo", "Archivo adjunto copiado al equipo"),
    "fr": ("Copie d’une pièce jointe sur l’ordinateur", "Pièce jointe copiée sur l’ordinateur"),
    "de": ("Anhang wird auf den Computer kopiert", "Anhang auf den Computer kopiert"),
    "pt-BR": ("Copiando um anexo para o computador", "Anexo copiado para o computador"),
    "it": ("Copia di un allegato sul computer", "Allegato copiato sul computer"),
    "ru": ("Вложение копируется на компьютер", "Вложение скопировано на компьютер"),
    "vi": ("Đang sao chép tệp đính kèm vào máy tính", "Đã sao chép tệp đính kèm vào máy tính"),
    "th": ("กำลังคัดลอกไฟล์แนบไปยังคอมพิวเตอร์", "คัดลอกไฟล์แนบไปยังคอมพิวเตอร์แล้ว"),
    "id": ("Menyalin lampiran ke komputer", "Lampiran disalin ke komputer"),
    "tr": ("Ek bilgisayara kopyalanıyor", "Ek bilgisayara kopyalandı"),
}
_STOP_COMMAND = {
    "zh-TW": ("正在停止背景指令", "已停止背景指令"),
    "en": ("Stopping a background command", "Stopped a background command"),
    "ja": ("バックグラウンドのコマンドを停止中", "バックグラウンドのコマンドを停止しました"),
    "zh-CN": ("正在停止后台命令", "已停止后台命令"),
    "ko": ("백그라운드 명령 중지 중", "백그라운드 명령을 중지함"),
    "es": ("Deteniendo un comando en segundo plano", "Comando en segundo plano detenido"),
    "fr": ("Arrêt d’une commande en arrière-plan", "Commande en arrière-plan arrêtée"),
    "de": ("Hintergrundbefehl wird gestoppt", "Hintergrundbefehl gestoppt"),
    "pt-BR": ("Interrompendo um comando em segundo plano", "Comando em segundo plano interrompido"),
    "it": ("Arresto di un comando in background", "Comando in background arrestato"),
    "ru": ("Останавливаю фоновую команду", "Фоновая команда остановлена"),
    "vi": ("Đang dừng lệnh chạy nền", "Đã dừng lệnh chạy nền"),
    "th": ("กำลังหยุดคำสั่งที่ทำงานอยู่เบื้องหลัง", "หยุดคำสั่งที่ทำงานอยู่เบื้องหลังแล้ว"),
    "id": ("Menghentikan perintah di latar belakang", "Perintah di latar belakang dihentikan"),
    "tr": ("Arka plandaki komut durduruluyor", "Arka plandaki komut durduruldu"),
}
_WORK_ALARM = {
    "zh-TW": ("正在更新工作提醒", "已更新工作提醒"),
    "en": ("Updating a work alarm", "Updated the work alarm"),
    "ja": ("作業用アラームを更新しています", "作業用アラームを更新しました"),
    "zh-CN": ("正在更新工作提醒", "已更新工作提醒"),
    "ko": ("작업 알림을 변경하는 중", "작업 알림을 변경함"),
    "es": ("Actualizando una alarma de trabajo", "Alarma de trabajo actualizada"),
    "fr": ("Mise à jour d’un rappel de travail", "Rappel de travail mis à jour"),
    "de": ("Arbeitserinnerung wird aktualisiert", "Arbeitserinnerung aktualisiert"),
    "pt-BR": ("Atualizando um lembrete de trabalho", "Lembrete de trabalho atualizado"),
    "it": ("Aggiornamento del promemoria di lavoro", "Promemoria di lavoro aggiornato"),
    "ru": ("Обновление рабочего напоминания", "Рабочее напоминание обновлено"),
    "vi": ("Đang cập nhật lời nhắc công việc", "Đã cập nhật lời nhắc công việc"),
    "th": ("กำลังอัปเดตการเตือนงาน", "อัปเดตการเตือนงานแล้ว"),
    "id": ("Memperbarui pengingat pekerjaan", "Pengingat pekerjaan diperbarui"),
    "tr": ("İş hatırlatıcısı güncelleniyor", "İş hatırlatıcısı güncellendi"),
}
_OWN_TOOLS = {tool: words for tools, words in (
    (("find_tools",), with_ui_words({"zh-TW": ("正在找合適的工具", "找了合適的工具"), "en": ("Finding the right tools", "Found the right tools"),
                       "ja": ("使うツールを探しています", "使うツールを探しました")})),
    (("session_search", "session_read", "history_search"), with_ui_words({
        "zh-TW": ("正在查看過去的對話", "查看了過去的對話"), "en": ("Checking past conversations", "Checked past conversations"),
        "ja": ("過去の会話を確認しています", "過去の会話を確認しました")})),
    (("team_work", "team_overview"), with_ui_words({
        "zh-TW": ("正在查看團隊的工作", "查看了團隊的工作"), "en": ("Checking the team's work", "Checked the team's work"),
        "ja": ("チームの仕事を確認しています", "チームの仕事を確認しました")})),
    (("task_manage",), with_ui_words({
        "zh-TW": ("正在處理提議和任務", "處理了提議和任務"), "en": ("Handling ideas and tasks", "Handled ideas and tasks"),
        "ja": ("提案とタスクを処理しています", "提案とタスクを処理しました")})),
    (("delegate_task",), with_ui_words({
        "zh-TW": ("正在分派工作", "分派了工作"), "en": ("Splitting up the work", "Split up the work"),
        "ja": ("作業を分担しています", "作業を分担しました")})),
    (("skill_read", "skills_list"), with_ui_words({"zh-TW": ("正在讀取技能", "讀取了技能"), "en": ("Reading a skill", "Read a skill"),
                                     "ja": ("スキルを読んでいます", "スキルを読みました")})),
    (("memory_document_read", "memory_log"), with_ui_words({"zh-TW": ("正在查看記憶", "查看了記憶"), "en": ("Checking memory", "Checked memory"),
                                              "ja": ("メモリを確認しています", "メモリを確認しました")})),
) for tool in tools}
_WORDS = with_ui_words({
    "en": {
        "read": ("Reading {x}", "Read {x}"), "write": ("Writing {x}", "Wrote {x}"),
        "edit": ("Editing {x}", "Edited {x}"), "search": ('Searching for “{x}”', 'Searched for “{x}”'),
        "page": ("Reading {x}", "Read {x}"), "command": ("Running {x}", "Ran {x}"),
        "computer_command": ("Running {x} on the computer", "Ran {x} on the computer"),
        "job": ("Checking command progress", "Checked command progress"),
        "ask": ("Asking {x}", "Asked {x}"), "routine": ("Managing routine {x}", "Managed routine {x}"),
        "click": ("Clicking on the computer", "Clicked on the computer"),
        "type": ("Typing on the computer", "Typed on the computer"),
        "computer": ("Using the computer", "Used the computer"),
        "use": ("Using {x}", "Used {x}"), "view": ("Checking {x}", "Checked {x}"),
        "create": ("Creating in {x}", "Created in {x}"), "update": ("Updating {x}", "Updated {x}"),
        "delete": ("Deleting from {x}", "Deleted from {x}"), "send": ("Sending through {x}", "Sent through {x}"),
        "private": ("Waiting for private sign-in", "Handled private sign-in"),
    },
    "zh-TW": {
        "read": ("正在讀取 {x}", "讀取了 {x}"), "write": ("正在寫入 {x}", "寫入了 {x}"),
        "edit": ("正在修改 {x}", "修改了 {x}"), "search": ("正在搜尋「{x}」", "搜尋了「{x}」"),
        "page": ("正在閱讀 {x}", "閱讀了 {x}"), "command": ("正在執行 {x}", "執行了 {x}"),
        "computer_command": ("正在電腦上執行 {x}", "在電腦上執行了 {x}"),
        "job": ("正在查看指令的進度", "查看了指令的進度"),
        "ask": ("正在問 {x}", "問了 {x}"), "routine": ("正在處理例行工作 {x}", "處理了例行工作 {x}"),
        "click": ("正在電腦上點選", "在電腦上點選了項目"), "type": ("正在電腦上輸入文字", "在電腦上輸入了文字"),
        "computer": ("正在使用電腦", "使用了電腦"), "use": ("正在使用 {x}", "使用了 {x}"),
        "view": ("正在查看 {x}", "查看了 {x}"), "create": ("正在 {x} 建立項目", "在 {x} 建立了項目"),
        "update": ("正在更新 {x}", "更新了 {x}"), "delete": ("正在刪除 {x} 的項目", "刪除了 {x} 的項目"),
        "send": ("正在透過 {x} 傳送", "透過 {x} 傳送了內容"), "private": ("正在等待私人登入", "處理了私人登入"),
    },
    "ja": {
        "read": ("{x} を読んでいます", "{x} を読みました"), "write": ("{x} を書いています", "{x} を書きました"),
        "edit": ("{x} を編集しています", "{x} を編集しました"), "search": ("「{x}」を検索しています", "「{x}」を検索しました"),
        "page": ("{x} を読んでいます", "{x} を読みました"), "command": ("{x} を実行しています", "{x} を実行しました"),
        "computer_command": ("パソコンで {x} を実行しています", "パソコンで {x} を実行しました"),
        "job": ("コマンドの進行状況を確認しています", "コマンドの進行状況を確認しました"),
        "ask": ("{x} に聞いています", "{x} に聞きました"), "routine": ("ルーティン {x} を管理しています", "ルーティン {x} を管理しました"),
        "click": ("パソコンでクリックしています", "パソコンでクリックしました"), "type": ("パソコンで入力しています", "パソコンで入力しました"),
        "computer": ("パソコンを使っています", "パソコンを使いました"), "use": ("{x} を使っています", "{x} を使いました"),
        "view": ("{x} を確認しています", "{x} を確認しました"), "create": ("{x} で作成しています", "{x} で作成しました"),
        "update": ("{x} を更新しています", "{x} を更新しました"), "delete": ("{x} から削除しています", "{x} から削除しました"),
        "send": ("{x} で送信しています", "{x} で送信しました"), "private": ("非公開のログインを待っています", "非公開のログインを処理しました"),
    },
})


def _safe(value):
    if not isinstance(value, str) or _SENSITIVE.search(value):
        return ""
    return " ".join(value.split())[:45]


def _command(value):
    words = []
    for word in str(value or "").split():
        if not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9.-]{0,20}", word) or _SENSITIVE.search(word):
            break
        words.append(word)
        if len(words) == 4:
            break
    while words and find_secret(" ".join(words)):
        words.pop()
    return " ".join(words)


def _plain(text):
    return bool(text) and not (_SENSITIVE.search(text) or _PRIVATE.search(text) or _UNSAID.search(text) or find_secret(text))


def sentence(tool, arguments, language, *, server=None):
    if str(tool).endswith("COMPOSIO_MULTI_EXECUTE_TOOL"):
        calls = [call for call in (arguments or {}).get("tools", []) if isinstance(call, dict) and re.fullmatch(r"[A-Z][A-Z0-9_]{1,100}", str(call.get("tool_slug", "")))]
        if calls:
            parts = [_sentence(call["tool_slug"], {}, language, server="composio") for call in calls]
            return tuple(_bound(" · ".join(part[index] for part in parts)) for index in (0, 1))
    return _sentence(tool, arguments, language, server=server)


def _bound(text):
    return text if len(text) <= 60 else text[:59] + "…"


def _sentence(tool, arguments, language, *, server=None):
    from ..ui_languages import fixed_language
    language = fixed_language(language)
    words = _WORDS.get(language, _WORDS["zh-TW"])
    args = {k: v for k, v in (arguments or {}).items() if not _PRIVATE.search(k)}
    short = str(tool).rsplit("/", 1)[-1].rsplit("__", 1)[-1]
    if short in _MEDIA_ACTIONS and server in (None, "media"):
        return _MEDIA_ACTIONS[short][language]
    if short == "attachment_to_computer":
        return _ATTACHMENT_COPY.get(language, _ATTACHMENT_COPY["zh-TW"])
    if (short == "local_job" and args.get("stop") is True) or (short == "stop_work" and args.get("command_job")):
        return _STOP_COMMAND[language]
    if short == "stop_work" and args.get("task_id") is None:
        return _OWN_TOOLS["team_work"][language]
    if short == "set_alarm":
        return _WORK_ALARM[language]
    if short in ACTIVITY and server in (None, "Raphael"):
        return ACTIVITY[short][language]
    if short in _OWN_TOOLS and server in (None, "Raphael"):
        return _OWN_TOOLS[short][language]
    if server and (server.lower() in ("composio", "connectors_composio") or server.startswith("composio:")):
        server = "composio"
    tokens = re.findall(r"[a-z]+", short.lower())
    action, target = "use", with_ui_words({"en": "a tool", "ja": "ツール"}).get(language, "工具")
    if _PRIVATE.search(short):
        action = "private"
    elif short in ("local_exec", "vm_exec", "exec_command", "run_command", "execute_command") or server == "computer" and short in ("exec", "command", "shell"):
        action = "command" if short == "local_exec" else "computer_command"
        line = (_FOLDER_CHANGE.sub("", str(args.get("command", args.get("cmd", "")) or ""), count=1).splitlines() or [""])[0]
        if short == "local_exec":
            from ..failures import redact
            said = " ".join(str(args.get("description") or "").split())
            if _plain(said):
                return (_bound(redact(said)),) * 2
            target = redact(line.strip()) if _plain(line) else _command(line)
        else:
            target = _command(line)
        target = target or with_ui_words({"en": "a command", "ja": "コマンド"}).get(language, "指令")
    elif short == "local_job":
        action = "job"
    elif short in ("read_file", "Read", "read_document", "write_file", "Write", "edit_file", "Edit", "apply_patch", "read_attachment", "file_history"):
        action = ("write" if "write" in short.lower() else
                  "edit" if short in ("Edit", "edit_file", "apply_patch") or short == "file_history" and args.get("action") == "restore" else "read")
        path = args.get("path", args.get("file_path", args.get("filename", args.get("checkpoint", ""))))
        target = _safe(str(path).replace("\\", "/").rsplit("/", 1)[-1]) or with_ui_words({"en": "a file", "ja": "ファイル"}).get(language, "檔案")
    elif short in ("web_search", "search_query", "search_code", "code_search", "Grep", "grep", "rg", "Glob", "glob"):
        action = "search"
        target = _safe(args.get("query", args.get("pattern", ""))) or with_ui_words({"en": "information", "ja": "情報"}).get(language, "資料")
    elif short in ("web_read", "WebFetch", "fetch_url"):
        action = "page"
        try:
            target = _safe(urlsplit(args.get("url", "")).hostname or "")
        except ValueError:
            target = ""
        target = target or with_ui_words({"en": "a web page", "ja": "ウェブページ"}).get(language, "網頁")
    elif short in ("ask_member", "consult", "handoff"):
        action, target = "ask", _safe(args.get("member_name", args.get("member", args.get("name", "")))) or with_ui_words({"en": "a colleague", "ja": "同僚"}).get(language, "同事")
    elif "routine" in tokens and server in (None, "Raphael", "local"):
        action = "routine"
        target = _safe(args.get("title", args.get("name", "")))
    elif server == "computer" or str(tool).startswith("computer__"):
        action = "type" if any(t in tokens for t in ("type", "typing", "input", "write")) else "click" if "click" in tokens else "computer"
    elif server and server not in ("Raphael", "local", "composio") or server == "composio" or short.isupper():
        app = tokens[0] if server == "composio" or short.isupper() else server
        target = _safe(_APPS.get(str(app).lower(), str(app).replace("_", " ").title())) or target
        action = next((kind for verbs, kind in (({"search", "list", "get", "fetch", "read"}, "view"), ({"create", "add"}, "create"), ({"update", "edit"}, "update"), ({"delete", "remove"}, "delete"), ({"send", "post", "reply"}, "send")) if set(tokens) & verbs), "use")
    return tuple(_bound(text.format(x=target).strip()) for text in words[action])


def is_action(text):
    try:
        return json.loads(text).get("type") == "action"
    except (ValueError, TypeError, AttributeError):
        return False


def _targets(history, tool, arguments):
    args = dict(arguments or {})
    short = str(tool).rsplit("/", 1)[-1].rsplit("__", 1)[-1]
    target = None
    if short == "stop_work" and type(args.get("task_id")) is int and 0 < args["task_id"] < 2**63:
        args["command_job"] = history._conn.execute(
            "SELECT 1 FROM worker_tasks WHERE id=? AND dispatch_policy='alarm' AND idempotency_key LIKE 'command:%'",
            (args["task_id"],)).fetchone() is not None
    elif short in ("ask_member", "handoff") and type(args.get("member_id")) is int:
        target = ("members", "name", args["member_id"], "member_name")
    elif short.startswith("routine_") and type(args.get("id")) is int:
        target = ("routines", "title", args["id"], "title")
    if target and not args.get(target[3]):
        table, column, identifier, field = target
        row = history._conn.execute(f"SELECT {column} FROM {table} WHERE id=?", (identifier,)).fetchone()
        if row:
            args[field] = row[0]
    return args


def latest_action(history, turn_id):
    steps = {}
    for message in history.messages([turn_id]).get(turn_id, []):
        if message["kind"] == "event" and is_action(message["text"]):
            step = json.loads(message["text"])
            steps[step["id"]] = step
    return next(reversed(steps.values()), None)


def waiting_step(history, turn_id):
    latest = latest_action(history, turn_id)
    return latest if latest is not None and latest["state"] == "paused" else None


def said_before(history, turn_id):
    for message in reversed(history.messages([turn_id]).get(turn_id, [])):
        if message["kind"] == "thinking" or is_action(message["text"]) and json.loads(message["text"])["state"] == "running":
            continue
        line = plain_replies([message["text"]])[0].strip().split("\n")[-1].strip()
        return line if message["kind"] == "progress" and len(line) <= SAID_CHARS else ""
    return ""


def end_waiting_step(history, turn_id, outcome, reason=None):
    step = waiting_step(history, turn_id) if turn_id else None
    if step is not None:
        ended = {**step, "state": "done", "outcome": outcome, "reason": reason_of(outcome, reason)}
        history.add_message(turn_id, "event", json.dumps(ended, ensure_ascii=False), action=True)


@contextmanager
def action_scope(history, turn_id, language, tool, arguments, *, server=None, changed=None, words=None, resumed=False):
    if not turn_id or tool in SHOWN_AS_CARDS or _ACTIVE.get() == (history._conn, turn_id):
        yield {}
        return
    present, past = words if words is not None else sentence(tool, _targets(history, tool, arguments), language, server=server)
    waited = waiting_step(history, turn_id) if resumed else None
    key = waited["id"] if waited else uuid4().hex
    result = {}
    def publish(state):
        try:
            saved = history.add_message(turn_id, "event", json.dumps({"type": "action", "id": key, "present": present, "past": past, "state": state, **result}, ensure_ascii=False), action=True)
        except sqlite3.Error:
            return
        if changed and saved:
            changed()
    token = _ACTIVE.set((history._conn, turn_id))
    ending = "done"
    try:
        publish("running")
        yield result
    except BaseException as exc:
        data = getattr(exc, "data", None)
        stop = data.get("stop") if isinstance(data, dict) else None
        if "waiting" in (stop, getattr(exc, "kind", None)):
            ending = "paused"
        else:
            outcome = "cancelled" if isinstance(exc, asyncio.CancelledError) else "error"
            result.update(outcome=outcome, reason=reason_of(outcome, stop))
        raise
    finally:
        try:
            publish(ending)
        finally:
            _ACTIVE.reset(token)


@asynccontextmanager
async def observed_action(history, turn_id, language, tool, arguments, *, server=None, changed=None, resumed=False):
    if not turn_id or _ACTIVE.get() == (history._conn, turn_id):
        yield {}
        return
    args = _targets(history, tool, arguments)
    words = await asyncio.to_thread(sentence, tool, args, language, server=server)
    with action_scope(history, turn_id, language, tool, arguments, server=server, changed=changed, words=words, resumed=resumed) as status:
        yield status


def action_call(context):
    def decorate(function):
        @wraps(function)
        async def observed(*args, **kwargs):
            details = context(*args, **kwargs)
            async with (observed_action(**details) if isinstance(details, dict) else details) as status:
                result = await function(*args, **kwargs)
                ok = getattr(result, "ok", True)
                if status is not None:
                    status.update(outcome="ok" if ok else "error", reason=reason_of("ok" if ok else "error", getattr(result, "kind", getattr(result, "error", None))))
                return result
        return observed
    return decorate
