from ..ui_languages import LANGUAGES, normalize_language

_ORDER = ("zh-TW", "en", "ja", "zh-CN", "ko", "es", "fr", "de", "pt-BR", "it", "ru", "vi", "th", "id", "tr")

_ROWS = {
    "start": (
        "開始", "Start", "開始", "开始", "시작", "Empezar", "Commencer", "Starten", "Começar", "Inizia", "Начать", "Bắt đầu",
        "เริ่ม", "Mulai", "Başlat"),
    "finished": (
        "每一步都做完了，各步驟的結果如下", "Every step is finished. Here is what each one produced.",
        "すべてのステップが終わりました。それぞれの結果です", "每一步都做完了，各步骤的结果如下",
        "모든 단계가 끝났습니다. 단계별 결과입니다", "Todos los pasos están listos. Esto es lo que dio cada uno.",
        "Toutes les étapes sont terminées. Voici ce que chacune a donné.",
        "Alle Schritte sind fertig. Das hat jeder ergeben.",
        "Todas as etapas terminaram. Este é o resultado de cada uma.",
        "Tutti i passaggi sono finiti. Ecco il risultato di ciascuno.",
        "Все шаги выполнены. Вот результат каждого.", "Mọi bước đã xong. Đây là kết quả của từng bước.",
        "ทุกขั้นเสร็จแล้ว นี่คือผลของแต่ละขั้น", "Semua langkah selesai. Ini hasil masing-masing.",
        "Tüm adımlar bitti. Her birinin sonucu şöyle."),
    "stuck": (
        "「{step}」沒有完成：{reason}。請選擇接下來交給誰",
        "“{step}” could not be finished: {reason}. Choose who tries next.",
        "「{step}」は完了できませんでした：{reason}。次の担当を選んでください",
        "“{step}”没有完成：{reason}。请选择接下来交给谁",
        "“{step}” 단계를 끝내지 못했습니다: {reason}. 다음 담당자를 고르세요",
        "«{step}» no se pudo terminar: {reason}. Elige quién lo intenta ahora.",
        "« {step} » n'a pas pu être terminée : {reason}. Choisissez qui essaie ensuite.",
        "„{step}“ konnte nicht abgeschlossen werden: {reason}. Wähle, wer es als Nächstes versucht.",
        "“{step}” não pôde ser concluída: {reason}. Escolha quem tenta em seguida.",
        "«{step}» non è stato completato: {reason}. Scegli chi prova ora.",
        "«{step}» не удалось завершить: {reason}. Выберите, кто попробует дальше.",
        "“{step}” chưa hoàn thành: {reason}. Hãy chọn ai làm tiếp.",
        "“{step}” ทำไม่สำเร็จ: {reason} เลือกว่าจะให้ใครลองต่อ",
        "“{step}” belum selesai: {reason}. Pilih siapa yang mencoba berikutnya.",
        "“{step}” tamamlanamadı: {reason}. Sıradaki kişiyi seçin."),
    "stopped": (
        "「{step}」沒有完成：{reason}", "“{step}” could not be finished: {reason}.",
        "「{step}」は完了できませんでした：{reason}", "“{step}”没有完成：{reason}",
        "“{step}” 단계를 끝내지 못했습니다: {reason}",
        "«{step}» no se pudo terminar: {reason}.", "« {step} » n'a pas pu être terminée : {reason}.",
        "„{step}“ konnte nicht abgeschlossen werden: {reason}.", "“{step}” não pôde ser concluída: {reason}.",
        "«{step}» non è stato completato: {reason}.", "«{step}» не удалось завершить: {reason}.",
        "“{step}” chưa hoàn thành: {reason}.", "“{step}” ทำไม่สำเร็จ: {reason}",
        "“{step}” belum selesai: {reason}.", "“{step}” tamamlanamadı: {reason}."),
    "reassigned": (
        "{before} 沒完成，改交給 {after}", "{before} could not finish it, so {after} takes over",
        "{before} が完了できなかったため、{after} に交代", "{before} 没完成，改交给 {after}",
        "{before}이(가) 끝내지 못해 {after}에게 넘겼습니다", "{before} no pudo terminarlo; lo retoma {after}",
        "{before} n'a pas pu terminer ; {after} prend le relais", "{before} konnte es nicht abschließen, {after} übernimmt",
        "{before} não conseguiu concluir; {after} assume", "{before} non è riuscito a finire; subentra {after}",
        "{before} не справился, дальше работает {after}", "{before} chưa xong, chuyển cho {after}",
        "{before} ทำไม่เสร็จ จึงส่งต่อให้ {after}", "{before} tidak selesai, dilanjutkan {after}",
        "{before} bitiremedi, {after} devraldı"),
    "create_goal": (
        "建立{name}", "Create {name}", "{name}を作成", "建立{name}", "{name} 만들기", "Crear a {name}", "Créer {name}",
        "{name} anlegen", "Criar {name}", "Creare {name}", "Создать: {name}", "Tạo {name}", "สร้าง {name}", "Buat {name}",
        "{name} oluştur"),
    "create_ask": (
        "這件事需要新史萊姆「{name}」，要建立嗎？", "This needs a new slime, “{name}”. Create it?",
        "この作業には新しいスライム「{name}」が必要です。作成しますか？", "这件事需要新史莱姆“{name}”，要建立吗？",
        "이 일에는 새 슬라임 “{name}”이(가) 필요합니다. 만들까요?", "Esto necesita un slime nuevo, «{name}». ¿Lo creo?",
        "Cela demande un nouveau slime, « {name} ». Je le crée ?",
        "Dafür braucht es einen neuen Slime, „{name}“. Anlegen?", "Isso precisa de um slime novo, “{name}”. Criar?",
        "Serve un nuovo slime, «{name}». Lo creo?", "Для этого нужен новый слайм «{name}». Создать?",
        "Việc này cần một slime mới, “{name}”. Tạo nhé?", "งานนี้ต้องมีสไลม์ใหม่ “{name}” จะสร้างไหม",
        "Ini perlu slime baru, “{name}”. Buat?", "Bunun için yeni bir slime gerekiyor: “{name}”. Oluşturayım mı?"),
    "created": (
        "已建立 {name}", "Created {name}", "{name} を作成しました", "已建立 {name}", "{name} 생성됨", "{name} creado",
        "{name} créé", "{name} angelegt", "{name} criado", "{name} creato", "Создано: {name}", "Đã tạo {name}",
        "สร้าง {name} แล้ว", "{name} dibuat", "{name} oluşturuldu"),
    "declined": (
        "你沒有同意", "You declined", "許可されませんでした", "你没有同意", "동의하지 않았습니다", "No lo aprobaste",
        "Vous avez refusé", "Du hast abgelehnt", "Você recusou", "Hai rifiutato", "Вы отклонили", "Bạn đã từ chối",
        "คุณไม่อนุญาต", "Anda menolak", "Onaylamadınız"),
    "nobody": (
        "沒有其他合適的史萊姆", "nobody suitable is left", "ほかに適任者がいません", "没有其他合适的史莱姆",
        "맡을 만한 다른 사람이 없습니다", "no queda nadie adecuado", "il ne reste personne d'adapté",
        "es ist niemand Passendes mehr da", "não resta ninguém adequado", "non resta nessuno di adatto",
        "подходящих исполнителей не осталось", "không còn ai phù hợp", "ไม่มีคนที่เหมาะสมเหลือแล้ว",
        "tidak ada lagi yang cocok", "uygun kimse kalmadı"),
    "reason_failed": (
        "執行時出錯", "it ran into an error", "実行中にエラーが起きました", "执行时出错", "실행 중 오류가 났습니다",
        "se produjo un error", "une erreur est survenue", "es ist ein Fehler aufgetreten", "ocorreu um erro",
        "si è verificato un errore", "произошла ошибка", "đã gặp lỗi", "เกิดข้อผิดพลาด", "terjadi kesalahan",
        "bir hata oluştu"),
    "reason_limit": (
        "用量達到上限", "it hit a usage limit", "利用上限に達しました", "用量达到上限", "사용 한도에 도달했습니다",
        "alcanzó un límite de uso", "une limite d'utilisation a été atteinte", "ein Nutzungslimit wurde erreicht",
        "atingiu um limite de uso", "ha raggiunto un limite d'uso", "достигнут лимит использования",
        "đã chạm giới hạn sử dụng", "ถึงขีดจำกัดการใช้งาน", "mencapai batas pemakaian", "kullanım sınırına ulaşıldı"),
    "reason_cancelled": (
        "被停止了", "it was stopped", "停止されました", "被停止了", "중지되었습니다", "se detuvo", "a été arrêtée",
        "wurde angehalten", "foi interrompida", "è stato fermato", "было остановлено", "đã bị dừng", "ถูกหยุด",
        "dihentikan", "durduruldu"),
    "reason_interrupted": (
        "中途被打斷", "it was interrupted", "途中で中断されました", "中途被打断", "도중에 중단되었습니다",
        "se interrumpió", "a été interrompue", "wurde unterbrochen", "foi interrompida", "è stato interrotto",
        "было прервано", "đã bị gián đoạn", "ถูกขัดจังหวะ", "terputus di tengah jalan", "yarıda kesildi"),
    "feed_review": (
        "做好了", "Done.", "できました", "做好了", "완료했습니다", "Listo.", "C'est prêt.", "Fertig.", "Pronto.", "Fatto.", "Готово.",
        "Đã xong.", "เสร็จแล้ว", "Sudah selesai.", "Tamamlandı."),
    "write_result": (
        "整理結果", "Write up the result", "結果をまとめる", "整理结果", "결과 정리", "Redactar el resultado", "Rédiger le résultat",
        "Ergebnis zusammenfassen", "Redigir o resultado", "Scrivere il risultato", "Подвести итог", "Tổng hợp kết quả", "สรุปผล",
        "Merangkum hasil", "Sonucu yazmak"),
    "brief_title": (
        "今天的重點", "Today's highlights", "今日のポイント", "今天的重点", "오늘의 핵심", "Lo importante de hoy", "L'essentiel du jour",
        "Das Wichtigste heute", "Destaques de hoje", "L'essenziale di oggi", "Главное на сегодня", "Điểm chính hôm nay",
        "สรุปวันนี้", "Yang penting hari ini", "Bugünün öne çıkanları"),
    "patrol_title": (
        "定時巡查", "Patrol", "定期巡回", "定时巡查", "정기 순찰", "Ronda", "Ronde", "Rundgang", "Ronda", "Ronda", "Обход",
        "Tuần tra định kỳ", "ตรวจตราตามเวลา", "Patroli", "Devriye"),
    "brief_prompt": (
        "看看昨天到現在有什麼變化：郵件、日曆、任務、成員最近做的事。用一則短訊息告訴我重點：發生了什麼、今天有什麼在等我、哪些事有風險。",
        "Look at what changed since yesterday: mail, calendar, tasks and the team's recent work. Tell me the highlights in "
        "one short message: what happened, what waits for me today and what is at risk.",
        "昨日からの変化を確認：メール、カレンダー、タスク、メンバーの最近の作業。短いメッセージ1件で要点を伝える："
        "何があったか、今日わたしを待っていること、リスクのあること。",
        "看看昨天到现在有什么变化：邮件、日历、任务、成员最近做的事。用一则短消息告诉我重点：发生了什么、今天有什么在等我、哪些事有风险。",
        "어제부터 무엇이 바뀌었는지 살펴봐: 메일, 캘린더, 작업, 멤버들이 최근 한 일. 짧은 메시지 하나로 핵심을 알려 줘: "
        "무슨 일이 있었는지, 오늘 나를 기다리는 것, 위험이 있는 것.",
        "Mira qué ha cambiado desde ayer: correo, calendario, tareas y el trabajo reciente del equipo. Escribe un resumen breve: "
        "qué ha pasado, qué me espera hoy y qué está en riesgo.",
        "Regarde ce qui a changé depuis hier : e-mails, agenda, tâches et travail récent de l'équipe. Écris un point court : ce "
        "qui s'est passé, ce qui m'attend aujourd'hui et ce qui est à risque.",
        "Sieh nach, was sich seit gestern geändert hat: E-Mails, Kalender, Aufgaben und die letzte Arbeit des Teams. Sag mir das "
        "Wichtigste in einer kurzen Nachricht: was passiert ist, was heute auf mich wartet und was gefährdet ist.",
        "Veja o que mudou desde ontem: e-mails, agenda, tarefas e o trabalho recente da equipe. Escreva um resumo curto: o que "
        "aconteceu, o que espera por mim hoje e o que está em risco.",
        "Guarda cosa è cambiato da ieri: posta, calendario, attività e lavoro recente del team. Dimmi l'essenziale in un "
        "messaggio breve: cosa è successo, cosa mi aspetta oggi e cosa è a rischio.",
        "Посмотри, что изменилось со вчерашнего дня: почта, календарь, задачи и недавняя работа команды. Напиши короткую сводку: "
        "что произошло, что сегодня ждёт меня и что под угрозой.",
        "Xem từ hôm qua đến giờ có gì thay đổi: email, lịch, nhiệm vụ và việc gần đây của các thành viên. Cho tôi biết điểm chính "
        "trong một tin nhắn ngắn: chuyện gì đã xảy ra, hôm nay có gì đang chờ tôi và việc nào có rủi ro.",
        "ดูว่าตั้งแต่เมื่อวานมีอะไรเปลี่ยนไปบ้าง: อีเมล ปฏิทิน งาน และสิ่งที่สมาชิกเพิ่งทำ แล้วเขียนสรุปสั้นๆ หนึ่งข้อความ: เกิดอะไรขึ้น "
        "วันนี้มีอะไรรอฉันอยู่ และเรื่องใดมีความเสี่ยง",
        "Lihat apa yang berubah sejak kemarin: email, kalender, tugas, dan pekerjaan terbaru para anggota. Tulis satu ringkasan "
        "singkat: apa yang terjadi, apa yang menunggu saya hari ini, dan apa yang berisiko.",
        "Dünden beri neyin değiştiğine bak: e-posta, takvim, görevler ve ekibin son çalışmaları. Kısa bir özet yaz: ne oldu, bugün "
        "beni ne bekliyor ve ne risk altında."),
    "patrol_prompt": (
        "看看上次巡查之後有什麼新的事：郵件、未來三天的日曆、成員還沒做完的事。有新的事需要我才說，沒有就不用說。",
        "Look for anything new since the last patrol: mail, the next three days of the calendar and the team's unfinished work. "
        "Speak only when something new needs me; otherwise say nothing.",
        "前回の巡回のあとに新しいことがないか確認：メール、これから3日間のカレンダー、メンバーの未完了の作業。わたしの対応が必要な"
        "新しいことがあるときだけ伝え、なければ何も言わない。",
        "看看上次巡查之后有什么新的事：邮件、未来三天的日历、成员还没做完的事。有新的事需要我才说，没有就不用说。",
        "지난 순찰 이후 새로운 일이 있는지 살펴봐: 메일, 앞으로 3일간의 캘린더, 멤버들이 아직 끝내지 못한 일. 나를 필요로 하는 "
        "새로운 일이 있을 때만 말하고, 없으면 말하지 않아도 돼.",
        "Busca novedades desde la última ronda: correo, los próximos tres días del calendario y el trabajo sin terminar del "
        "equipo. Habla solo si algo nuevo me necesita; si no, no digas nada.",
        "Cherche ce qu'il y a de nouveau depuis la dernière ronde : e-mails, les trois prochains jours de l'agenda et le travail "
        "inachevé de l'équipe. Ne parle que si quelque chose de nouveau a besoin de moi ; sinon, ne dis rien.",
        "Sieh nach, was es seit dem letzten Rundgang Neues gibt: E-Mails, die nächsten drei Tage im Kalender und die offene "
        "Arbeit des Teams. Melde dich nur, wenn etwas Neues mich braucht, sonst sag nichts.",
        "Procure novidades desde a última ronda: e-mails, os próximos três dias da agenda e o trabalho inacabado da equipe. Fale "
        "só se algo novo precisar de mim; senão, não diga nada.",
        "Cerca novità dall'ultima ronda: posta, i prossimi tre giorni del calendario e il lavoro non finito del team. Parla solo "
        "se qualcosa di nuovo ha bisogno di me, altrimenti non dire nulla.",
        "Посмотри, что нового появилось после прошлого обхода: почта, календарь на ближайшие три дня и незаконченная работа "
        "команды. Пиши, только если что-то новое требует меня, иначе ничего не говори.",
        "Xem có gì mới từ lần tuần tra trước: email, lịch ba ngày tới và việc còn dở của các thành viên. Chỉ nói khi có việc mới "
        "cần tôi, không có thì không cần nói.",
        "ดูว่ามีอะไรใหม่ตั้งแต่การตรวจครั้งก่อน: อีเมล ปฏิทินสามวันข้างหน้า และงานที่สมาชิกยังทำไม่เสร็จ พูดเฉพาะเมื่อมีเรื่องใหม่ที่ต้องการฉัน "
        "ถ้าไม่มีก็ไม่ต้องพูด",
        "Lihat apa yang baru sejak patroli terakhir: email, kalender tiga hari ke depan, dan pekerjaan anggota yang belum "
        "selesai. Bicara hanya jika ada hal baru yang membutuhkan saya; jika tidak, tidak perlu bicara.",
        "Son devriyeden beri yeni bir şey var mı bak: e-posta, takvimin önümüzdeki üç günü ve ekibin bitmemiş işleri. Yalnızca "
        "yeni bir şey bana ihtiyaç duyuyorsa söyle, yoksa bir şey söyleme."),
}

BEFORE = {
    "brief_title": (
        "晨間簡報", "Morning brief", "朝のブリーフィング", "晨间简报", "아침 브리핑", "Resumen matutino", "Point du matin",
        "Morgenbriefing", "Resumo da manhã", "Briefing del mattino", "Утренняя сводка", "Bản tin buổi sáng",
        "สรุปยามเช้า", "Ringkasan pagi", "Sabah özeti"),
    "brief_prompt": (
        "看看昨天到現在有什麼變化：郵件、日曆、任務、成員最近做的事。寫一則短簡報：發生了什麼、今天有什麼在等我、哪些事有風險。",
        "Look at what changed since yesterday: mail, calendar, tasks and the team's recent work. Write one short brief: what "
        "happened, what waits for me today and what is at risk.",
        "昨日からの変化を確認：メール、カレンダー、タスク、メンバーの最近の作業。短いブリーフィングを1件書く：何があったか、"
        "今日わたしを待っていること、リスクのあること。",
        "看看昨天到现在有什么变化：邮件、日历、任务、成员最近做的事。写一则短简报：发生了什么、今天有什么在等我、哪些事有风险。",
        "어제부터 무엇이 바뀌었는지 살펴봐: 메일, 캘린더, 작업, 멤버들이 최근 한 일. 짧은 브리핑 하나를 써 줘: 무슨 일이 있었는지, "
        "오늘 나를 기다리는 것, 위험이 있는 것.",
        "Sieh nach, was sich seit gestern geändert hat: E-Mails, Kalender, Aufgaben und die letzte Arbeit des Teams. Schreib ein "
        "kurzes Briefing: was passiert ist, was heute auf mich wartet und was gefährdet ist.",
        "Guarda cosa è cambiato da ieri: posta, calendario, attività e lavoro recente del team. Scrivi un briefing breve: cosa è "
        "successo, cosa mi aspetta oggi e cosa è a rischio.",
        "Xem từ hôm qua đến giờ có gì thay đổi: email, lịch, nhiệm vụ và việc gần đây của các thành viên. Viết một bản tin ngắn: "
        "chuyện gì đã xảy ra, hôm nay có gì đang chờ tôi và việc nào có rủi ro."),
}

WORDS = {key: dict(zip(_ORDER, row, strict=True)) for key, row in _ROWS.items()}

assert set(_ORDER) == set(LANGUAGES)


def say(language: str, key: str, **fields: object) -> str:
    text = WORDS[key][normalize_language(language)]
    return text.format(**fields) if fields else text
