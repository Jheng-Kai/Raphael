from ..ui_languages import LANGUAGES, normalize_language

_ORDER = ("zh-TW", "en", "ja", "zh-CN", "ko", "es", "fr", "de", "pt-BR", "it", "ru", "vi", "th", "id", "tr")

_ROWS = {
    "start": (
        "開始", "Start", "開始", "开始", "시작", "Empezar", "Commencer", "Starten", "Começar", "Inizia", "Начать", "Bắt đầu",
        "เริ่ม", "Mulai", "Başlat"),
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
        "「{step}」沒有完成：{reason}。請選擇接下來交給誰，或取消這個任務",
        "“{step}” could not be finished: {reason}. Choose who tries next, or cancel the task.",
        "「{step}」は完了できませんでした：{reason}。次の担当を選ぶか、このタスクを取り消してください",
        "“{step}”没有完成：{reason}。请选择接下来交给谁，或取消这个任务",
        "“{step}” 단계를 끝내지 못했습니다: {reason}. 다음 담당자를 고르거나 작업을 취소하세요",
        "«{step}» no se pudo terminar: {reason}. Elige quién lo intenta ahora o cancela la tarea.",
        "« {step} » n'a pas pu être terminée : {reason}. Choisissez qui essaie ensuite, ou annulez la tâche.",
        "„{step}“ konnte nicht abgeschlossen werden: {reason}. Wähle, wer es als Nächstes versucht, oder brich die Aufgabe ab.",
        "“{step}” não pôde ser concluída: {reason}. Escolha quem tenta em seguida ou cancele a tarefa.",
        "«{step}» non è stato completato: {reason}. Scegli chi prova ora oppure annulla l'attività.",
        "«{step}» не удалось завершить: {reason}. Выберите, кто попробует дальше, или отмените задачу.",
        "“{step}” chưa hoàn thành: {reason}. Hãy chọn ai làm tiếp hoặc hủy nhiệm vụ.",
        "“{step}” ทำไม่สำเร็จ: {reason} เลือกว่าจะให้ใครลองต่อ หรือยกเลิกงานนี้",
        "“{step}” belum selesai: {reason}. Pilih siapa yang mencoba berikutnya, atau batalkan tugas ini.",
        "“{step}” tamamlanamadı: {reason}. Sıradaki kişiyi seçin ya da görevi iptal edin."),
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
    "feed_running": (
        "開始了，做好或需要你的時候我會在這裡說", "Started. I will say so here when it is ready or needs you.",
        "始めました。できたときや確認が必要なときはここでお知らせします", "开始了，做好或需要你的时候我会在这里说",
        "시작했습니다. 완료되거나 확인이 필요하면 여기서 알려 드릴게요", "En marcha. Te aviso aquí cuando esté listo o te necesite.",
        "C'est parti. Je vous préviens ici quand ce sera prêt ou que j'aurai besoin de vous.",
        "Gestartet. Ich sage hier Bescheid, wenn es fertig ist oder ich dich brauche.",
        "Comecei. Aviso aqui quando estiver pronto ou precisar de você.", "Avviato. Ti avviso qui quando è pronto o ho bisogno di te.",
        "Начал. Сообщу здесь, когда будет готово или понадобитесь вы.", "Đã bắt đầu. Tôi sẽ báo ở đây khi xong hoặc khi cần bạn.",
        "เริ่มแล้ว จะบอกตรงนี้เมื่อเสร็จหรือเมื่อต้องการคุณ", "Sudah dimulai. Saya kabari di sini saat selesai atau butuh Anda.",
        "Başladım. Hazır olduğunda ya da sana ihtiyaç olduğunda burada söylerim."),
    "feed_review": (
        "做好了，等你看結果：{title}", "Ready for you to look at: {title}", "できました。結果を見てください：{title}",
        "做好了，等你看结果：{title}", "완료, 결과를 확인해 주세요: {title}", "Listo para que lo veas: {title}",
        "Prêt, à vous de voir : {title}", "Fertig, schau es dir an: {title}", "Pronto para você ver: {title}",
        "Pronto, dai un'occhiata: {title}", "Готово, посмотрите результат: {title}", "Đã xong, mời bạn xem: {title}",
        "เสร็จแล้ว รอคุณดูผล: {title}", "Siap untuk Anda lihat: {title}", "Hazır, sonucuna bakın: {title}"),
    "feed_needs": (
        "等你確認：{title}", "Waiting for you: {title}", "確認待ち：{title}", "等你确认：{title}", "확인 대기: {title}",
        "Esperando tu respuesta: {title}", "En attente de vous : {title}", "Wartet auf dich: {title}",
        "Aguardando você: {title}", "In attesa di te: {title}", "Ждёт вас: {title}", "Đang chờ bạn: {title}",
        "รอคุณยืนยัน: {title}", "Menunggu Anda: {title}", "Sizi bekliyor: {title}"),
    "brief_title": (
        "晨間簡報", "Morning brief", "朝のブリーフィング", "晨间简报", "아침 브리핑", "Resumen matutino", "Point du matin",
        "Morgenbriefing", "Resumo da manhã", "Briefing del mattino", "Утренняя сводка", "Bản tin buổi sáng",
        "สรุปยามเช้า", "Ringkasan pagi", "Sabah özeti"),
    "patrol_title": (
        "定時巡查", "Patrol", "定期巡回", "定时巡查", "정기 순찰", "Ronda", "Ronde", "Rundgang", "Ronda", "Ronda", "Обход",
        "Tuần tra định kỳ", "ตรวจตราตามเวลา", "Patroli", "Devriye"),
    "checkin_title": (
        "回來時的問候", "Welcome back", "おかえりのあいさつ", "回来时的问候", "돌아왔을 때 인사", "Bienvenida al volver",
        "Accueil au retour", "Begrüßung bei der Rückkehr", "Boas-vindas ao voltar", "Bentornato", "Приветствие при возвращении",
        "Chào khi bạn quay lại", "ทักทายเมื่อกลับมา", "Sapaan saat kembali", "Dönüşte karşılama"),
}

WORDS = {key: dict(zip(_ORDER, row, strict=True)) for key, row in _ROWS.items()}

assert set(_ORDER) == set(LANGUAGES)


def say(language: str, key: str, **fields: object) -> str:
    text = WORDS[key][normalize_language(language)]
    return text.format(**fields) if fields else text
