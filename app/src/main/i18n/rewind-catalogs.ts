export const rewindZh = {
  "chat.waitingCommand": "背景等待中：{p0}",
  "chat.stopCommand": "停止這個指令",
  "chat.rewind": "回到這裡",
  "chat.rewindBusy": "這段對話中沒有進行中或等你回覆的事項時才能使用",
  "chat.rewindReminder": "這段對話還有一個尚未響起的提醒。提醒響起後（一小時內）就能使用。",
  "chat.rewindShared": "這則訊息之後的內容仍在其他地方使用，例如同事、例行任務、通訊軟體或更早開始的草稿，因此這段對話無法回到它之前。",
  "chat.rewindChanged": "這段對話剛剛有變動。請再看一次後再回去。",
  "chat.rewindConfirm": "要移除這則訊息和之後的所有內容，包括之後建立的草稿和頁面嗎？這則訊息會回到輸入框，讓你修改後重新送出。檔案、記憶和已傳送到其他地方的內容都會保持原狀。",
  "chat.rewindGo": "回去",
  "agent.readCannotCancel": "{name} 已讀取這則訊息，因此無法取消。",
};

type Words = Record<keyof typeof rewindZh, string>;

export const rewindEn: Words = {
  "chat.waitingCommand": "Waiting in the background: {p0}",
  "chat.stopCommand": "Stop command",
  "chat.rewind": "Go back to here",
  "chat.rewindBusy": "Available when nothing in this conversation is running or waiting for you",
  "chat.rewindReminder": "A reminder is still set in this conversation. Available once it goes off, within an hour.",
  "chat.rewindShared": "Something after this message is still in use elsewhere, for example by a colleague, a routine, a messaging app or a draft begun earlier, so this conversation can't go back past it.",
  "chat.rewindChanged": "This conversation just changed. Look again, then go back.",
  "chat.rewindConfirm": "Remove this message and everything after it, including drafts and pages made after it? The message goes back to the composer so you can edit and send it again. Files, memories and anything already sent elsewhere stay as they are.",
  "chat.rewindGo": "Go back",
  "agent.readCannotCancel": "{name} already read this message, so it can't be cancelled.",
};

export const rewindZhCN: Words = {
  "chat.waitingCommand": "正在后台等待：{p0}",
  "chat.stopCommand": "停止命令",
  "chat.rewind": "回到这里",
  "chat.rewindBusy": "此对话中没有进行中或等待你回复的事项时才能使用",
  "chat.rewindReminder": "此对话中还有一个尚未响起的提醒。提醒响起后（一小时内）即可使用。",
  "chat.rewindShared": "这条消息之后的内容仍在其他地方使用，例如同事、例行任务、通讯应用或更早开始的草稿，因此此对话无法回到它之前。",
  "chat.rewindChanged": "此对话刚刚有变动。请再看一遍后再回去。",
  "chat.rewindConfirm": "要移除这条消息和之后的所有内容，包括之后创建的草稿和页面吗？这条消息会回到输入框，方便你编辑后重新发送。文件、记忆和已发送到其他地方的内容均保持原样。",
  "chat.rewindGo": "返回",
  "agent.readCannotCancel": "{name} 已读过这条消息，因此无法取消。",
};

export const rewindJa: Words = {
  "chat.waitingCommand": "バックグラウンドで待機中：{p0}",
  "chat.stopCommand": "コマンドを停止",
  "chat.rewind": "ここまで戻る",
  "chat.rewindBusy": "この会話で進行中の作業やあなたの返答待ちがないときに使えます",
  "chat.rewindReminder": "この会話にはまだ鳴っていないリマインダーがあります。リマインダーが鳴った後（1時間以内）に使えます。",
  "chat.rewindShared": "このメッセージ以降の内容は、同僚、ルーティン、メッセージアプリ、それより前に始めた下書きなど、ほかの場所でまだ使われています。そのため、この会話はそれより前に戻れません。",
  "chat.rewindChanged": "この会話は今変更されました。もう一度確認してから戻ってください。",
  "chat.rewindConfirm": "このメッセージと、それ以降に作成された下書きやページを含むすべての内容を削除しますか？ このメッセージは入力欄に戻り、編集して再送信できます。ファイル、記憶、他の場所に送信済みの内容は変わりません。",
  "chat.rewindGo": "戻る",
  "agent.readCannotCancel": "{name} がこのメッセージをすでに読んだため、取り消せません。",
};

export const rewindKo: Words = {
  "chat.waitingCommand": "백그라운드에서 대기 중: {p0}",
  "chat.stopCommand": "명령 중지",
  "chat.rewind": "여기로 돌아가기",
  "chat.rewindBusy": "이 대화에서 진행 중이거나 답변을 기다리는 항목이 없을 때 사용할 수 있습니다",
  "chat.rewindReminder": "이 대화에 아직 울리지 않은 알림이 있습니다. 알림이 울린 후(1시간 이내)에 사용할 수 있습니다.",
  "chat.rewindShared": "이 메시지 이후의 내용은 동료, 루틴, 메신저 앱, 더 일찍 시작한 초안처럼 다른 곳에서 아직 쓰이고 있습니다. 그래서 이 대화를 그 이전으로 되돌릴 수 없습니다.",
  "chat.rewindChanged": "이 대화가 방금 바뀌었습니다. 다시 확인한 뒤 되돌리세요.",
  "chat.rewindConfirm": "이 메시지와 이후에 만든 초안 및 페이지를 포함한 모든 후속 내용을 삭제할까요? 이 메시지는 입력란으로 돌아가며 수정해서 다시 보낼 수 있습니다. 파일, 기억, 다른 곳에 이미 보낸 내용은 그대로 유지됩니다.",
  "chat.rewindGo": "돌아가기",
  "agent.readCannotCancel": "{name} 님이 이 메시지를 이미 읽어서 취소할 수 없습니다.",
};

export const rewindEs: Words = {
  "chat.waitingCommand": "En espera en segundo plano: {p0}",
  "chat.stopCommand": "Detener comando",
  "chat.rewind": "Volver aquí",
  "chat.rewindBusy": "Disponible cuando nada en esta conversación esté en curso ni esperando tu respuesta",
  "chat.rewindReminder": "Todavía hay un recordatorio pendiente en esta conversación. Estará disponible cuando suene, en menos de una hora.",
  "chat.rewindShared": "Algo posterior a este mensaje todavía se usa en otro lugar, por ejemplo por un compañero, una rutina, una app de mensajería o un borrador empezado antes, así que esta conversación no puede volver antes de ello.",
  "chat.rewindChanged": "Esta conversación acaba de cambiar. Revísala y vuelve a intentarlo.",
  "chat.rewindConfirm": "¿Eliminar este mensaje y todo lo que viene después, incluidos los borradores y las páginas creados desde entonces? El mensaje volverá al cuadro de texto para que puedas editarlo y enviarlo de nuevo. Los archivos, los recuerdos y lo que ya se haya enviado a otros lugares quedarán intactos.",
  "chat.rewindGo": "Volver",
  "agent.readCannotCancel": "{name} ya leyó este mensaje y no se puede cancelar.",
};

export const rewindFr: Words = {
  "chat.waitingCommand": "En attente en arrière-plan : {p0}",
  "chat.stopCommand": "Arrêter la commande",
  "chat.rewind": "Revenir ici",
  "chat.rewindBusy": "Disponible quand rien n’est en cours ni en attente de votre réponse dans cette conversation",
  "chat.rewindReminder": "Un rappel est encore prévu dans cette conversation. Disponible une fois qu’il aura sonné, dans l’heure.",
  "chat.rewindShared": "Un élément après ce message est encore utilisé ailleurs, par exemple par un collègue, une routine, une messagerie ou un brouillon commencé plus tôt : cette conversation ne peut donc pas revenir avant lui.",
  "chat.rewindChanged": "Cette conversation vient de changer. Relisez-la, puis revenez en arrière.",
  "chat.rewindConfirm": "Supprimer ce message et tout ce qui suit, y compris les brouillons et les pages créés depuis ? Le message reviendra dans la zone de saisie pour que vous puissiez le modifier et le renvoyer. Les fichiers, les souvenirs et ce qui a déjà été envoyé ailleurs resteront intacts.",
  "chat.rewindGo": "Revenir",
  "agent.readCannotCancel": "{name} a déjà lu ce message. Vous ne pouvez plus l’annuler.",
};

export const rewindDe: Words = {
  "chat.waitingCommand": "Warten im Hintergrund: {p0}",
  "chat.stopCommand": "Befehl stoppen",
  "chat.rewind": "Bis hierhin zurückgehen",
  "chat.rewindBusy": "Verfügbar, wenn in dieser Unterhaltung nichts läuft oder auf deine Antwort wartet",
  "chat.rewindReminder": "In diesem Gespräch ist noch eine Erinnerung gestellt. Verfügbar, sobald sie fällig ist, innerhalb einer Stunde.",
  "chat.rewindShared": "Etwas nach dieser Nachricht wird noch anderswo verwendet, zum Beispiel von einem Kollegen, einer Routine, einer Messaging-App oder einem früher begonnenen Entwurf, daher kann diese Unterhaltung nicht davor zurückgehen.",
  "chat.rewindChanged": "Diese Unterhaltung hat sich gerade geändert. Sieh sie dir noch einmal an und geh dann zurück.",
  "chat.rewindConfirm": "Diese Nachricht und alles danach entfernen, einschließlich später erstellter Entwürfe und Seiten? Die Nachricht erscheint wieder im Eingabefeld. Du kannst sie bearbeiten und erneut senden. Dateien, Erinnerungen und bereits an anderer Stelle gesendete Inhalte bleiben unverändert.",
  "chat.rewindGo": "Zurückgehen",
  "agent.readCannotCancel": "{name} hat diese Nachricht bereits gelesen. Du kannst sie nicht mehr zurückziehen.",
};

export const rewindPtBR: Words = {
  "chat.waitingCommand": "Aguardando em segundo plano: {p0}",
  "chat.stopCommand": "Parar comando",
  "chat.rewind": "Voltar até aqui",
  "chat.rewindBusy": "Disponível quando nada nesta conversa estiver em andamento ou esperando sua resposta",
  "chat.rewindReminder": "Ainda há um lembrete pendente nesta conversa. Disponível quando ele tocar, em até uma hora.",
  "chat.rewindShared": "Algo depois desta mensagem ainda está em uso em outro lugar, por exemplo por um colega, uma rotina, um app de mensagens ou um rascunho começado antes, então esta conversa não pode voltar para antes disso.",
  "chat.rewindChanged": "Esta conversa acabou de mudar. Confira de novo e depois volte.",
  "chat.rewindConfirm": "Remover esta mensagem e tudo o que veio depois, incluindo rascunhos e páginas criados desde então? A mensagem voltará ao campo de texto para você editar e enviar de novo. Os arquivos, as memórias e o que já foi enviado a outros lugares ficarão como estão.",
  "chat.rewindGo": "Voltar",
  "agent.readCannotCancel": "{name} já leu esta mensagem, então não é possível cancelá-la.",
};

export const rewindIt: Words = {
  "chat.waitingCommand": "In attesa in background: {p0}",
  "chat.stopCommand": "Interrompi comando",
  "chat.rewind": "Torna qui",
  "chat.rewindBusy": "Disponibile quando in questa conversazione nulla è in corso o in attesa della tua risposta",
  "chat.rewindReminder": "In questa conversazione c’è ancora un promemoria in attesa. Disponibile quando suona, entro un’ora.",
  "chat.rewindShared": "Qualcosa dopo questo messaggio è ancora in uso altrove, ad esempio da un collega, una routine, un’app di messaggistica o una bozza iniziata prima, quindi questa conversazione non può tornare prima.",
  "chat.rewindChanged": "Questa conversazione è appena cambiata. Ricontrollala, poi torna indietro.",
  "chat.rewindConfirm": "Rimuovere questo messaggio e tutto ciò che segue, comprese le bozze e le pagine create in seguito? Il messaggio tornerà nel campo di testo per consentirti di modificarlo e inviarlo di nuovo. I file, i ricordi e quanto già inviato altrove resteranno invariati.",
  "chat.rewindGo": "Torna indietro",
  "agent.readCannotCancel": "{name} ha già letto questo messaggio, quindi non puoi annullarlo.",
};

export const rewindRu: Words = {
  "chat.waitingCommand": "Ожидание в фоновом режиме: {p0}",
  "chat.stopCommand": "Остановить команду",
  "chat.rewind": "Вернуться сюда",
  "chat.rewindBusy": "Доступно, когда в этом чате ничего не выполняется и не ждёт вашего ответа",
  "chat.rewindReminder": "В этом разговоре ещё есть напоминание. Будет доступно, когда оно сработает, в течение часа.",
  "chat.rewindShared": "Часть содержимого после этого сообщения ещё используется в другом месте, например коллегой, регулярной задачей, мессенджером или начатым раньше черновиком, поэтому этот чат нельзя вернуть дальше неё.",
  "chat.rewindChanged": "Этот чат только что изменился. Посмотрите ещё раз, затем вернитесь.",
  "chat.rewindConfirm": "Удалить это сообщение и всё, что было после него, включая созданные позже черновики и страницы? Сообщение вернётся в поле ввода, где его можно изменить и отправить снова. Файлы, воспоминания и уже отправленные в другие места данные останутся без изменений.",
  "chat.rewindGo": "Вернуться",
  "agent.readCannotCancel": "{name} уже прочитал это сообщение, поэтому отменить его нельзя.",
};

export const rewindVi: Words = {
  "chat.waitingCommand": "Đang chờ trong nền: {p0}",
  "chat.stopCommand": "Dừng lệnh",
  "chat.rewind": "Quay lại đây",
  "chat.rewindBusy": "Dùng được khi không có gì đang chạy hoặc đang chờ bạn trả lời trong cuộc trò chuyện này",
  "chat.rewindReminder": "Cuộc trò chuyện này vẫn còn một lời nhắc chưa đến giờ. Có thể dùng sau khi lời nhắc đến giờ, trong vòng một giờ.",
  "chat.rewindShared": "Nội dung sau tin nhắn này vẫn đang được dùng ở nơi khác, ví dụ bởi đồng nghiệp, tác vụ định kỳ, ứng dụng nhắn tin hoặc bản nháp bắt đầu từ trước, nên cuộc trò chuyện này không thể quay lại trước đó.",
  "chat.rewindChanged": "Cuộc trò chuyện này vừa thay đổi. Hãy xem lại rồi quay lại.",
  "chat.rewindConfirm": "Xóa tin nhắn này và mọi nội dung sau đó, kể cả bản nháp và trang được tạo sau tin nhắn này? Tin nhắn sẽ trở lại ô soạn thảo để bạn chỉnh sửa và gửi lại. Tệp, ký ức và nội dung đã gửi đi nơi khác vẫn giữ nguyên.",
  "chat.rewindGo": "Quay lại",
  "agent.readCannotCancel": "{name} đã đọc tin nhắn này nên bạn không thể hủy.",
};

export const rewindTh: Words = {
  "chat.waitingCommand": "กำลังรอในเบื้องหลัง: {p0}",
  "chat.stopCommand": "หยุดคำสั่ง",
  "chat.rewind": "ย้อนกลับมาที่นี่",
  "chat.rewindBusy": "ใช้ได้เมื่อไม่มีสิ่งใดกำลังทำงานหรือรอคำตอบจากคุณในบทสนทนานี้",
  "chat.rewindReminder": "ยังมีการเตือนที่ยังไม่ดังในบทสนทนานี้ ใช้ได้หลังจากการเตือนดังแล้ว ภายในหนึ่งชั่วโมง",
  "chat.rewindShared": "เนื้อหาหลังข้อความนี้ยังถูกใช้อยู่ที่อื่น เช่น โดยเพื่อนร่วมงาน งานประจำ แอปส่งข้อความ หรือฉบับร่างที่เริ่มไว้ก่อนหน้า บทสนทนานี้จึงย้อนกลับไปก่อนหน้านั้นไม่ได้",
  "chat.rewindChanged": "บทสนทนานี้เพิ่งเปลี่ยนไป โปรดดูอีกครั้งแล้วจึงย้อนกลับ",
  "chat.rewindConfirm": "ต้องการลบข้อความนี้และทุกอย่างที่ตามมา รวมถึงฉบับร่างและหน้าที่สร้างขึ้นภายหลังไหม ข้อความนี้จะกลับไปที่ช่องพิมพ์เพื่อให้คุณแก้ไขและส่งใหม่ได้ ไฟล์ ความทรงจำ และสิ่งที่ส่งไปที่อื่นแล้วจะยังคงเดิม",
  "chat.rewindGo": "ย้อนกลับ",
  "agent.readCannotCancel": "{name} อ่านข้อความนี้แล้ว จึงยกเลิกไม่ได้",
};

export const rewindId: Words = {
  "chat.waitingCommand": "Menunggu di latar belakang: {p0}",
  "chat.stopCommand": "Hentikan perintah",
  "chat.rewind": "Kembali ke sini",
  "chat.rewindBusy": "Tersedia saat tidak ada yang berjalan atau menunggu jawaban Anda dalam percakapan ini",
  "chat.rewindReminder": "Masih ada pengingat yang belum berbunyi di percakapan ini. Tersedia setelah pengingat berbunyi, dalam satu jam.",
  "chat.rewindShared": "Sesuatu setelah pesan ini masih dipakai di tempat lain, misalnya oleh rekan kerja, rutinitas, aplikasi pesan, atau draf yang dimulai lebih awal, jadi percakapan ini tidak bisa kembali ke sebelumnya.",
  "chat.rewindChanged": "Percakapan ini baru saja berubah. Periksa lagi, lalu kembali.",
  "chat.rewindConfirm": "Hapus pesan ini dan semua setelahnya, termasuk draf dan halaman yang dibuat setelahnya? Pesan akan kembali ke kotak penulisan agar Anda dapat mengedit dan mengirimnya lagi. File, ingatan, dan apa pun yang sudah dikirim ke tempat lain tetap seperti semula.",
  "chat.rewindGo": "Kembali",
  "agent.readCannotCancel": "{name} sudah membaca pesan ini, jadi pesan tidak bisa dibatalkan.",
};

export const rewindTr: Words = {
  "chat.waitingCommand": "Arka planda bekleniyor: {p0}",
  "chat.stopCommand": "Komutu durdur",
  "chat.rewind": "Buraya geri dön",
  "chat.rewindBusy": "Bu konuşmada çalışan ya da yanıtınızı bekleyen bir şey olmadığında kullanılabilir",
  "chat.rewindReminder": "Bu konuşmada henüz çalmamış bir hatırlatıcı var. Hatırlatıcı çaldıktan sonra, bir saat içinde kullanılabilir.",
  "chat.rewindShared": "Bu mesajdan sonraki bir şey hâlâ başka bir yerde kullanılıyor; örneğin bir iş arkadaşı, bir rutin, bir mesajlaşma uygulaması veya daha önce başlanmış bir taslak tarafından. Bu yüzden bu konuşma onun öncesine dönemez.",
  "chat.rewindChanged": "Bu konuşma az önce değişti. Tekrar bakın, sonra geri dönün.",
  "chat.rewindConfirm": "Bu mesaj ve sonrasında oluşturulan taslaklar ve sayfalar dahil, ardından gelen her şey kaldırılsın mı? Mesajı düzenleyip yeniden gönderebilmeniz için mesaj yazma alanına geri taşınır. Dosyalar, anılar ve başka yerlere gönderilmiş olanlar olduğu gibi kalır.",
  "chat.rewindGo": "Geri dön",
  "agent.readCannotCancel": "{name} bu mesajı zaten okuduğu için mesaj iptal edilemez.",
};
