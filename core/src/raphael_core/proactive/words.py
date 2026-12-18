from ..ui_languages import LANGUAGES, normalize_language

_ORDER = ("zh-TW", "en", "ja", "zh-CN", "ko", "es", "fr", "de", "pt-BR", "it", "ru", "vi", "th", "id", "tr")

_ROWS = {
    "plan_intro": (
        "我打算這樣做，每一步右邊是負責的人", "Here is how I would do it. Each step names who takes it.",
        "このように進めます。各ステップの右側が担当者です", "我打算这样做，每一步右边是负责的人",
        "이렇게 진행하려고 합니다. 각 단계 오른쪽이 담당자입니다", "Así lo haría. Cada paso indica quién se encarga.",
        "Voici comment je procéderais. Chaque étape indique qui s'en charge.",
        "So würde ich vorgehen. Jeder Schritt nennt, wer ihn übernimmt.",
        "É assim que eu faria. Cada etapa indica quem cuida dela.", "Farei così. Ogni passaggio indica chi se ne occupa.",
        "Вот как я бы это сделал. У каждого шага указан исполнитель.",
        "Tôi định làm như sau. Mỗi bước ghi rõ ai phụ trách.", "ฉันจะทำแบบนี้ แต่ละขั้นระบุผู้รับผิดชอบไว้",
        "Begini rencana saya. Setiap langkah menyebut siapa yang mengerjakannya.",
        "Şöyle yapardım. Her adımda kimin üstlendiği yazıyor."),
    "ask_start": (
        "照這樣開始嗎？", "Start like this?", "この内容で始めますか？", "照这样开始吗？", "이대로 시작할까요?", "¿Empiezo así?",
        "Je commence ainsi ?", "So beginnen?", "Começo assim?", "Comincio così?", "Начать так?", "Bắt đầu như vậy nhé?",
        "เริ่มตามนี้ไหม", "Mulai seperti ini?", "Böyle başlayayım mı?"),
    "start": (
        "開始", "Start", "開始", "开始", "시작", "Empezar", "Commencer", "Starten", "Começar", "Inizia", "Начать", "Bắt đầu",
        "เริ่ม", "Mulai", "Başlat"),
    "not_now": (
        "先不要", "Not now", "今はしない", "先不要", "나중에", "Ahora no", "Pas maintenant", "Jetzt nicht", "Agora não",
        "Non ora", "Не сейчас", "Để sau", "ยังไม่ทำ", "Nanti saja", "Şimdi değil"),
    "started": (
        "開始了，每完成一步我會在這裡打勾", "Started. I tick each step here as it finishes.",
        "始めました。完了したステップからここにチェックを付けます", "开始了，每完成一步我会在这里打勾",
        "시작했습니다. 단계가 끝날 때마다 여기에 체크합니다", "En marcha. Marco aquí cada paso al terminarlo.",
        "C'est parti. Je coche chaque étape ici dès qu'elle est terminée.",
        "Gestartet. Ich hake hier jeden Schritt ab, sobald er fertig ist.",
        "Comecei. Marco cada etapa aqui quando ela termina.", "Avviato. Spunto qui ogni passaggio appena finisce.",
        "Начал. Отмечаю здесь каждый шаг по мере завершения.", "Đã bắt đầu. Xong bước nào tôi đánh dấu ở đây.",
        "เริ่มแล้ว เสร็จขั้นไหนฉันจะติ๊กไว้ตรงนี้", "Sudah dimulai. Setiap langkah yang selesai saya centang di sini.",
        "Başladım. Biten her adımı burada işaretliyorum."),
    "shelved": (
        "先放著，不會執行任何步驟", "Shelved. Nothing will run.", "保留しました。何も実行しません", "先放着，不会执行任何步骤",
        "보류했습니다. 아무것도 실행하지 않습니다", "Lo dejo aparcado. No se ejecutará nada.",
        "Mis de côté. Rien ne sera lancé.", "Zurückgestellt. Es wird nichts ausgeführt.",
        "Deixei de lado. Nada será executado.", "Messo da parte. Non verrà eseguito nulla.",
        "Отложено. Ничего не будет запущено.", "Tạm gác lại. Sẽ không chạy bước nào.", "พักไว้ก่อน จะไม่มีขั้นใดทำงาน",
        "Ditunda. Tidak ada yang dijalankan.", "Rafa kaldırdım. Hiçbir şey çalışmayacak."),
    "stopped": (
        "停在這裡，剩下的步驟不會執行", "Stopped here. The remaining steps will not run.",
        "ここで止めました。残りのステップは実行しません", "停在这里，剩下的步骤不会执行",
        "여기서 멈췄습니다. 남은 단계는 실행하지 않습니다", "Me detengo aquí. Los pasos restantes no se ejecutarán.",
        "Arrêté ici. Les étapes restantes ne seront pas lancées.",
        "Hier angehalten. Die übrigen Schritte laufen nicht.", "Parei aqui. As etapas restantes não serão executadas.",
        "Fermato qui. I passaggi rimanenti non verranno eseguiti.", "Остановлено. Оставшиеся шаги не будут выполнены.",
        "Dừng tại đây. Các bước còn lại sẽ không chạy.", "หยุดไว้ตรงนี้ ขั้นที่เหลือจะไม่ทำงาน",
        "Berhenti di sini. Langkah sisanya tidak dijalankan.", "Burada durdum. Kalan adımlar çalışmayacak."),
    "finished": (
        "全部完成了，成果整理在下面這一頁", "All done. The results are on the page below.",
        "すべて完了しました。成果は下のページにまとめています", "全部完成了，成果整理在下面这一页",
        "모두 끝났습니다. 결과는 아래 페이지에 정리했습니다", "Todo listo. Los resultados están en la página de abajo.",
        "Tout est terminé. Les résultats sont sur la page ci-dessous.",
        "Alles erledigt. Die Ergebnisse stehen auf der Seite unten.",
        "Tudo pronto. Os resultados estão na página abaixo.", "Tutto fatto. I risultati sono nella pagina qui sotto.",
        "Всё готово. Результаты — на странице ниже.", "Đã xong tất cả. Kết quả nằm ở trang bên dưới.",
        "เสร็จทั้งหมดแล้ว ผลลัพธ์อยู่ในหน้าด้านล่าง", "Semua selesai. Hasilnya ada di halaman di bawah.",
        "Hepsi tamam. Sonuçlar aşağıdaki sayfada."),
    "stuck": (
        "「{step}」沒有完成：{reason}。請選擇接下來交給誰，或先停在這裡",
        "“{step}” could not be finished: {reason}. Choose who tries next, or stop here.",
        "「{step}」は完了できませんでした：{reason}。次の担当を選ぶか、ここで止めてください",
        "“{step}”没有完成：{reason}。请选择接下来交给谁，或先停在这里",
        "“{step}” 단계를 끝내지 못했습니다: {reason}. 다음 담당자를 고르거나 여기서 멈추세요",
        "«{step}» no se pudo terminar: {reason}. Elige quién lo intenta ahora o detente aquí.",
        "« {step} » n'a pas pu être terminée : {reason}. Choisissez qui essaie ensuite, ou arrêtez ici.",
        "„{step}“ konnte nicht abgeschlossen werden: {reason}. Wähle, wer es als Nächstes versucht, oder halte hier an.",
        "“{step}” não pôde ser concluída: {reason}. Escolha quem tenta em seguida ou pare aqui.",
        "«{step}» non è stato completato: {reason}. Scegli chi prova ora oppure fermati qui.",
        "«{step}» не удалось завершить: {reason}. Выберите, кто попробует дальше, или остановитесь.",
        "“{step}” chưa hoàn thành: {reason}. Hãy chọn ai làm tiếp hoặc dừng tại đây.",
        "“{step}” ทำไม่สำเร็จ: {reason} เลือกว่าจะให้ใครลองต่อ หรือหยุดไว้ตรงนี้",
        "“{step}” belum selesai: {reason}. Pilih siapa yang mencoba berikutnya, atau berhenti di sini.",
        "“{step}” tamamlanamadı: {reason}. Sıradaki kişiyi seçin ya da burada durun."),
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
        "這件事需要一位新的人選「{name}」，要建立嗎？", "This needs someone new, “{name}”. Create them?",
        "この作業には新しい担当「{name}」が必要です。作成しますか？", "这件事需要一位新的人选“{name}”，要建立吗？",
        "이 일에는 새 담당자 “{name}”이(가) 필요합니다. 만들까요?", "Esto necesita a alguien nuevo, «{name}». ¿Lo creo?",
        "Cela demande quelqu'un de nouveau, « {name} ». Je le crée ?",
        "Dafür braucht es jemand Neues, „{name}“. Anlegen?", "Isso precisa de alguém novo, “{name}”. Criar?",
        "Serve qualcuno di nuovo, «{name}». Lo creo?", "Для этого нужен новый участник «{name}». Создать?",
        "Việc này cần một người mới, “{name}”. Tạo nhé?", "งานนี้ต้องมีคนใหม่ “{name}” จะสร้างไหม",
        "Ini perlu anggota baru, “{name}”. Buat?", "Bunun için yeni biri gerekiyor: “{name}”. Oluşturayım mı?"),
    "created": (
        "已建立 {name}", "Created {name}", "{name} を作成しました", "已建立 {name}", "{name} 생성됨", "{name} creado",
        "{name} créé", "{name} angelegt", "{name} criado", "{name} creato", "Создано: {name}", "Đã tạo {name}",
        "สร้าง {name} แล้ว", "{name} dibuat", "{name} oluşturuldu"),
    "declined": (
        "你沒有同意", "You declined", "許可されませんでした", "你没有同意", "동의하지 않았습니다", "No lo aprobaste",
        "Vous avez refusé", "Du hast abgelehnt", "Você recusou", "Hai rifiutato", "Вы отклонили", "Bạn đã từ chối",
        "คุณไม่อนุญาต", "Anda menolak", "Onaylamadınız"),
    "nobody": (
        "沒有其他合適的人選", "nobody suitable is left", "ほかに適任者がいません", "没有其他合适的人选",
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
    "feed_done": (
        "完成了：{title}", "Finished: {title}", "完了しました：{title}", "完成了：{title}", "완료: {title}",
        "Terminado: {title}", "Terminé : {title}", "Erledigt: {title}", "Concluído: {title}", "Completato: {title}",
        "Готово: {title}", "Đã xong: {title}", "เสร็จแล้ว: {title}", "Selesai: {title}", "Tamamlandı: {title}"),
    "feed_needs": (
        "等你確認：{title}", "Waiting for you: {title}", "確認待ち：{title}", "等你确认：{title}", "확인 대기: {title}",
        "Esperando tu respuesta: {title}", "En attente de vous : {title}", "Wartet auf dich: {title}",
        "Aguardando você: {title}", "In attesa di te: {title}", "Ждёт вас: {title}", "Đang chờ bạn: {title}",
        "รอคุณยืนยัน: {title}", "Menunggu Anda: {title}", "Sizi bekliyor: {title}"),
    "feed_proposal": (
        "有新的提議：{title}", "A new proposal: {title}", "新しい提案：{title}", "有新的提议：{title}", "새 제안: {title}",
        "Nueva propuesta: {title}", "Nouvelle proposition : {title}", "Neuer Vorschlag: {title}",
        "Nova proposta: {title}", "Nuova proposta: {title}", "Новое предложение: {title}", "Đề xuất mới: {title}",
        "ข้อเสนอใหม่: {title}", "Usulan baru: {title}", "Yeni öneri: {title}"),
    "report_title": (
        "{title} · 成果", "{title} · results", "{title} · 成果", "{title} · 成果", "{title} · 결과", "{title} · resultados",
        "{title} · résultats", "{title} · Ergebnisse", "{title} · resultados", "{title} · risultati",
        "{title} · результаты", "{title} · kết quả", "{title} · ผลลัพธ์", "{title} · hasil", "{title} · sonuçlar"),
    "report_summary": (
        "完成 {done} / {total} 個步驟", "{done} of {total} steps finished", "{total} ステップ中 {done} 完了",
        "完成 {done} / {total} 个步骤", "{total}단계 중 {done}단계 완료", "{done} de {total} pasos terminados",
        "{done} étapes terminées sur {total}", "{done} von {total} Schritten erledigt",
        "{done} de {total} etapas concluídas", "{done} passaggi su {total} completati",
        "Выполнено шагов: {done} из {total}", "Hoàn thành {done} / {total} bước", "เสร็จ {done} จาก {total} ขั้น",
        "{done} dari {total} langkah selesai", "{total} adımdan {done} tanesi tamam"),
    "report_steps": (
        "做了什麼", "What was done", "実施内容", "做了什么", "진행한 일", "Qué se hizo", "Ce qui a été fait",
        "Was erledigt wurde", "O que foi feito", "Cosa è stato fatto", "Что сделано", "Đã làm gì", "สิ่งที่ทำไป",
        "Yang dikerjakan", "Yapılanlar"),
    "report_step": (
        "步驟", "Step", "ステップ", "步骤", "단계", "Paso", "Étape", "Schritt", "Etapa", "Passaggio", "Шаг", "Bước",
        "ขั้น", "Langkah", "Adım"),
    "report_who": (
        "負責", "By", "担当", "负责", "담당", "A cargo de", "Par", "Von", "Por", "A cura di", "Исполнитель", "Phụ trách",
        "ผู้รับผิดชอบ", "Oleh", "Sorumlu"),
    "report_result": (
        "結果", "Result", "結果", "结果", "결과", "Resultado", "Résultat", "Ergebnis", "Resultado", "Risultato",
        "Результат", "Kết quả", "ผลลัพธ์", "Hasil", "Sonuç"),
    "brief_title": (
        "晨間簡報", "Morning brief", "朝のブリーフィング", "晨间简报", "아침 브리핑", "Resumen matutino", "Point du matin",
        "Morgenbriefing", "Resumo da manhã", "Briefing del mattino", "Утренняя сводка", "Bản tin buổi sáng",
        "สรุปยามเช้า", "Ringkasan pagi", "Sabah özeti"),
    "patrol_title": (
        "定時巡查", "Patrol", "定期巡回", "定时巡查", "정기 순찰", "Ronda", "Ronde", "Rundgang", "Ronda", "Ronda", "Обход",
        "Tuần tra định kỳ", "ตรวจตราตามเวลา", "Patroli", "Devriye"),
}

WORDS = {key: dict(zip(_ORDER, row, strict=True)) for key, row in _ROWS.items()}

assert set(_ORDER) == set(LANGUAGES)


def say(language: str, key: str, **fields: object) -> str:
    text = WORDS[key][normalize_language(language)]
    return text.format(**fields) if fields else text
