"""Fixed UI translations of lines the core writes into a conversation: the quiet line of a CLI's file change
(agent/cli/loop.py), the lines of a question card written for a chat and the words that stand in a chat for a link
its phone cannot open (messaging/words.py).

Each English source maps to its twelve translations, in the order of `ui_words.NEW_LANGUAGES`; the catalogue test in
tests/agent/test_ui_languages.py holds them to the same format fields as their source.
"""

_ORDER = ("zh-CN", "ko", "es", "fr", "de", "pt-BR", "it", "ru", "vi", "th", "id", "tr")

_ROWS = {
    "{name} (couldn't be sent here; open it on the computer)": (
        "{name}（无法发送到这里，请在电脑上打开）", "{name}(여기로 보낼 수 없습니다. 컴퓨터에서 여세요)",
        "{name} (no se pudo enviar aquí; ábrelo en el ordenador)", "{name} (impossible de l'envoyer ici ; ouvrez-le sur l'ordinateur)",
        "{name} (konnte nicht hierher gesendet werden; öffnen Sie es am Computer)", "{name} (não foi possível enviar aqui; abra no computador)",
        "{name} (non è stato possibile inviarlo qui; aprilo sul computer)", "{name} (не удалось отправить сюда; откройте на компьютере)",
        "{name} (không thể gửi tới đây; hãy mở trên máy tính)", "{name} (ส่งมาที่นี่ไม่ได้ เปิดได้ที่คอมพิวเตอร์)",
        "{name} (tidak bisa dikirim ke sini; buka di komputer)", "{name} (buraya gönderilemedi; bilgisayarda açın)"),
    "(a link that opens only on the computer)": (
        "（这个链接只能在电脑上打开）", "(컴퓨터에서만 열리는 링크입니다)", "(un enlace que solo se abre en el ordenador)",
        "(un lien qui ne s'ouvre que sur l'ordinateur)", "(ein Link, der sich nur am Computer öffnen lässt)",
        "(um link que só abre no computador)", "(un link che si apre solo sul computer)",
        "(ссылка, которая открывается только на компьютере)", "(liên kết chỉ mở được trên máy tính)",
        "(ลิงก์นี้เปิดได้เฉพาะในคอมพิวเตอร์)", "(tautan yang hanya bisa dibuka di komputer)",
        "(yalnızca bilgisayarda açılan bir bağlantı)"),
    "CLI reported a file change": (
        "CLI 报告文件已更改", "CLI가 파일 변경을 보고했습니다", "La CLI informó de un cambio en un archivo",
        "La CLI a signalé une modification de fichier", "Die CLI hat eine Dateiänderung gemeldet",
        "A CLI informou uma alteração em um arquivo", "La CLI ha segnalato una modifica a un file",
        "CLI сообщил об изменении файла", "CLI báo đã thay đổi một tệp", "CLI รายงานว่าไฟล์มีการเปลี่ยนแปลง",
        "CLI melaporkan perubahan pada sebuah berkas", "CLI bir dosya değişikliği bildirdi"),
    "Reply with a letter, for example A.": (
        "回复选项字母（例如 A）。", "선택지 글자로 답해 주세요(예: A).", "Responde con una letra, por ejemplo A.",
        "Répondez par une lettre, par exemple A.", "Antworten Sie mit einem Buchstaben, zum Beispiel A.",
        "Responda com uma letra, por exemplo A.", "Rispondi con una lettera, ad esempio A.",
        "Ответьте буквой, например A.", "Trả lời bằng một chữ cái, ví dụ A.", "ตอบด้วยตัวอักษร เช่น A",
        "Balas dengan satu huruf, misalnya A.", "Bir harfle yanıtlayın, örneğin A."),
    "Choose all that apply: reply with letters, for example A, C.": (
        "可多选。回复选项字母（例如 A、C）。", "해당하는 것을 모두 고르세요. 글자로 답해 주세요(예: A, C).",
        "Elige todas las que correspondan: responde con letras, por ejemplo A, C.",
        "Choisissez tout ce qui convient : répondez par des lettres, par exemple A, C.",
        "Wählen Sie alles Zutreffende: Antworten Sie mit Buchstaben, zum Beispiel A, C.",
        "Escolha todas as que se aplicam: responda com letras, por exemplo A, C.",
        "Scegli tutte quelle che valgono: rispondi con le lettere, ad esempio A, C.",
        "Выберите все подходящие: ответьте буквами, например A, C.",
        "Chọn tất cả những mục phù hợp: trả lời bằng các chữ cái, ví dụ A, C.",
        "เลือกได้หลายข้อ ตอบด้วยตัวอักษร เช่น A, C", "Pilih semua yang sesuai: balas dengan huruf, misalnya A, C.",
        "Uygun olanların hepsini seçin: harflerle yanıtlayın, örneğin A, C."),
    'Reply "skip" to skip it.': (
        "回复“略过”可以略过。", "\"건너뛰기\"라고 답하면 넘어갑니다.", "Responde «omitir» para omitirla.",
        "Répondez « passer » pour la passer.", "Antworten Sie „überspringen“, um sie zu überspringen.",
        "Responda \"pular\" para pulá-la.", "Rispondi «salta» per saltarla.",
        "Ответьте «пропустить», чтобы пропустить вопрос.", "Trả lời \"bỏ qua\" để bỏ qua.",
        "ตอบ \"ข้าม\" เพื่อข้ามคำถามนี้", "Balas \"lewati\" untuk melewatinya.", "Atlamak için \"atla\" yazın."),
    "Or write your own answer.": (
        "也可以直接写下你的答案。", "직접 답을 적어도 됩니다.", "O escribe tu propia respuesta.",
        "Ou écrivez votre propre réponse.", "Oder schreiben Sie Ihre eigene Antwort.", "Ou escreva sua própria resposta.",
        "Oppure scrivi la tua risposta.", "Или напишите свой ответ.", "Hoặc tự viết câu trả lời của bạn.",
        "หรือเขียนคำตอบของคุณเอง", "Atau tulis jawabanmu sendiri.", "Ya da kendi yanıtınızı yazın."),
    "Your ChatGPT plan's usage is used up. To let Raphael use your ChatGPT credits, allow other apps to use credits in ChatGPT Settings > Usage and set Raphael's app limit there to 100%. Or choose another model.": (
        "ChatGPT 套餐的用量已用完。要让拉斐尔改用 ChatGPT 额度，请在 ChatGPT「设置 › 用量」允许其他应用使用额度，并把拉斐尔的应用上限设为 100%；或选择其他模型。",
        "ChatGPT 요금제 사용량을 모두 썼습니다. 라파엘이 ChatGPT 크레딧을 쓰게 하려면 ChatGPT 설정 › 사용량에서 다른 앱의 크레딧 사용을 허용하고 라파엘의 앱 한도를 100%로 설정하세요. 또는 다른 모델을 선택하세요.",
        "Se agotó el uso de tu plan de ChatGPT. Para que Raphael use tus créditos de ChatGPT, permite que otras apps usen créditos en Configuración de ChatGPT > Uso y fija allí el límite de Raphael en 100 %. O elige otro modelo.",
        "L’utilisation incluse dans votre forfait ChatGPT est épuisée. Pour que Raphael utilise vos crédits ChatGPT, autorisez les autres apps à utiliser des crédits dans Paramètres de ChatGPT > Utilisation et réglez-y la limite de Raphael sur 100 %. Ou choisissez un autre modèle.",
        "Das Kontingent Ihres ChatGPT-Abos ist aufgebraucht. Damit Raphael Ihre ChatGPT-Credits nutzen kann, erlauben Sie unter Einstellungen von ChatGPT > Nutzung anderen Apps die Nutzung von Credits und setzen Sie dort Raphaels App-Limit auf 100 %. Oder wählen Sie ein anderes Modell.",
        "O uso do seu plano do ChatGPT acabou. Para o Raphael usar seus créditos do ChatGPT, permita que outros apps usem créditos em Configurações do ChatGPT > Uso e defina ali o limite do Raphael em 100%. Ou escolha outro modelo.",
        "L’utilizzo del tuo piano ChatGPT è esaurito. Per far usare a Raphael i tuoi crediti ChatGPT, consenti ad altre app di usare i crediti in Impostazioni di ChatGPT > Utilizzo e imposta lì il limite di Raphael al 100%. Oppure scegli un altro modello.",
        "Лимит вашего плана ChatGPT исчерпан. Чтобы Raphael мог тратить ваши кредиты ChatGPT, разрешите другим приложениям использовать кредиты в разделе Настройки ChatGPT > Использование и установите там лимит Raphael на 100%. Или выберите другую модель.",
        "Hạn mức của gói ChatGPT đã dùng hết. Để Raphael dùng tín dụng ChatGPT của bạn, hãy cho phép ứng dụng khác dùng tín dụng trong Cài đặt của ChatGPT > Mức sử dụng và đặt giới hạn của Raphael ở đó là 100%. Hoặc chọn mô hình khác.",
        "โควตาของแพ็กเกจ ChatGPT หมดแล้ว หากต้องการให้ Raphael ใช้เครดิต ChatGPT ของคุณ ให้อนุญาตแอปอื่นใช้เครดิตใน การตั้งค่าของ ChatGPT > การใช้งาน และตั้งขีดจำกัดของ Raphael ที่นั่นเป็น 100% หรือเลือกโมเดลอื่น",
        "Kuota paket ChatGPT Anda sudah habis. Agar Raphael bisa memakai kredit ChatGPT Anda, izinkan aplikasi lain memakai kredit di Pengaturan ChatGPT > Penggunaan dan atur batas Raphael di sana ke 100%. Atau pilih model lain.",
        "ChatGPT planınızın kullanım hakkı bitti. Raphael’in ChatGPT kredilerinizi kullanabilmesi için ChatGPT Ayarlar > Kullanım bölümünde diğer uygulamaların kredi kullanmasına izin verin ve oradaki Raphael uygulama sınırını %100 yapın. Ya da başka bir model seçin."),
    "Your ChatGPT plan's usage is used up; it resets {when}. To let Raphael use your ChatGPT credits, allow other apps to use credits in ChatGPT Settings > Usage and set Raphael's app limit there to 100%. Or choose another model.": (
        "ChatGPT 套餐的用量已用完，预计{when}重设。要让拉斐尔改用 ChatGPT 额度，请在 ChatGPT「设置 › 用量」允许其他应用使用额度，并把拉斐尔的应用上限设为 100%；或选择其他模型。",
        "ChatGPT 요금제 사용량을 모두 썼습니다. {when} 초기화됩니다. 라파엘이 ChatGPT 크레딧을 쓰게 하려면 ChatGPT 설정 › 사용량에서 다른 앱의 크레딧 사용을 허용하고 라파엘의 앱 한도를 100%로 설정하세요. 또는 다른 모델을 선택하세요.",
        "Se agotó el uso de tu plan de ChatGPT; se restablece {when}. Para que Raphael use tus créditos de ChatGPT, permite que otras apps usen créditos en Configuración de ChatGPT > Uso y fija allí el límite de Raphael en 100 %. O elige otro modelo.",
        "L’utilisation incluse dans votre forfait ChatGPT est épuisée ; réinitialisation {when}. Pour que Raphael utilise vos crédits ChatGPT, autorisez les autres apps à utiliser des crédits dans Paramètres de ChatGPT > Utilisation et réglez-y la limite de Raphael sur 100 %. Ou choisissez un autre modèle.",
        "Das Kontingent Ihres ChatGPT-Abos ist aufgebraucht; Zurücksetzung {when}. Damit Raphael Ihre ChatGPT-Credits nutzen kann, erlauben Sie unter Einstellungen von ChatGPT > Nutzung anderen Apps die Nutzung von Credits und setzen Sie dort Raphaels App-Limit auf 100 %. Oder wählen Sie ein anderes Modell.",
        "O uso do seu plano do ChatGPT acabou; renova {when}. Para o Raphael usar seus créditos do ChatGPT, permita que outros apps usem créditos em Configurações do ChatGPT > Uso e defina ali o limite do Raphael em 100%. Ou escolha outro modelo.",
        "L’utilizzo del tuo piano ChatGPT è esaurito; si ripristina {when}. Per far usare a Raphael i tuoi crediti ChatGPT, consenti ad altre app di usare i crediti in Impostazioni di ChatGPT > Utilizzo e imposta lì il limite di Raphael al 100%. Oppure scegli un altro modello.",
        "Лимит вашего плана ChatGPT исчерпан; сброс {when}. Чтобы Raphael мог тратить ваши кредиты ChatGPT, разрешите другим приложениям использовать кредиты в разделе Настройки ChatGPT > Использование и установите там лимит Raphael на 100%. Или выберите другую модель.",
        "Hạn mức của gói ChatGPT đã dùng hết; đặt lại {when}. Để Raphael dùng tín dụng ChatGPT của bạn, hãy cho phép ứng dụng khác dùng tín dụng trong Cài đặt của ChatGPT > Mức sử dụng và đặt giới hạn của Raphael ở đó là 100%. Hoặc chọn mô hình khác.",
        "โควตาของแพ็กเกจ ChatGPT หมดแล้ว จะรีเซ็ต{when} หากต้องการให้ Raphael ใช้เครดิต ChatGPT ของคุณ ให้อนุญาตแอปอื่นใช้เครดิตใน การตั้งค่าของ ChatGPT > การใช้งาน และตั้งขีดจำกัดของ Raphael ที่นั่นเป็น 100% หรือเลือกโมเดลอื่น",
        "Kuota paket ChatGPT Anda sudah habis; direset {when}. Agar Raphael bisa memakai kredit ChatGPT Anda, izinkan aplikasi lain memakai kredit di Pengaturan ChatGPT > Penggunaan dan atur batas Raphael di sana ke 100%. Atau pilih model lain.",
        "ChatGPT planınızın kullanım hakkı bitti; {when} sıfırlanacak. Raphael’in ChatGPT kredilerinizi kullanabilmesi için ChatGPT Ayarlar > Kullanım bölümünde diğer uygulamaların kredi kullanmasına izin verin ve oradaki Raphael uygulama sınırını %100 yapın. Ya da başka bir model seçin."),
    "Raphael has used all the ChatGPT plan usage its app limit allows. Set Raphael's app limit to 100% in ChatGPT Settings > Usage > App limits (credits also need 100%), or choose another model.": (
        "拉斐尔已用完 ChatGPT 应用上限允许的套餐用量。请在 ChatGPT「设置 › 用量 › 应用上限」把拉斐尔设为 100%（改用额度也需要 100%），或选择其他模型。",
        "라파엘이 앱 한도가 허용하는 ChatGPT 요금제 사용량을 모두 썼습니다. ChatGPT 설정 › 사용량 › 앱 한도에서 라파엘을 100%로 설정하거나(크레딧 사용에도 100%가 필요합니다) 다른 모델을 선택하세요.",
        "Raphael usó todo el uso del plan de ChatGPT que permite su límite de app. Fija el límite de Raphael en 100 % en Configuración de ChatGPT > Uso > Límites de apps (los créditos también lo requieren) o elige otro modelo.",
        "Raphael a utilisé toute la part de votre forfait ChatGPT que permet sa limite d’app. Réglez la limite de Raphael sur 100 % dans Paramètres de ChatGPT > Utilisation > Limites des apps (les crédits l’exigent aussi) ou choisissez un autre modèle.",
        "Raphael hat das gesamte ChatGPT-Kontingent verbraucht, das sein App-Limit erlaubt. Setzen Sie Raphaels App-Limit unter Einstellungen von ChatGPT > Nutzung > App-Limits auf 100 % (auch Credits setzen 100 % voraus) oder wählen Sie ein anderes Modell.",
        "O Raphael usou todo o uso do plano do ChatGPT que o limite do app permite. Defina o limite do Raphael em 100% em Configurações do ChatGPT > Uso > Limites de apps (os créditos também exigem 100%) ou escolha outro modelo.",
        "Raphael ha usato tutto l’utilizzo del piano ChatGPT consentito dal suo limite app. Imposta il limite di Raphael al 100% in Impostazioni di ChatGPT > Utilizzo > Limiti app (anche i crediti richiedono il 100%) oppure scegli un altro modello.",
        "Raphael израсходовал всю часть плана ChatGPT, которую разрешает его лимит приложения. Установите лимит Raphael на 100% в разделе Настройки ChatGPT > Использование > Лимиты приложений (для кредитов тоже нужно 100%) или выберите другую модель.",
        "Raphael đã dùng hết phần hạn mức gói ChatGPT mà giới hạn ứng dụng cho phép. Hãy đặt giới hạn của Raphael là 100% trong Cài đặt của ChatGPT > Mức sử dụng > Giới hạn ứng dụng (dùng tín dụng cũng cần 100%), hoặc chọn mô hình khác.",
        "Raphael ใช้โควตาแพ็กเกจ ChatGPT ครบตามขีดจำกัดของแอปแล้ว ตั้งขีดจำกัดของ Raphael เป็น 100% ใน การตั้งค่าของ ChatGPT > การใช้งาน > ขีดจำกัดแอป (การใช้เครดิตก็ต้องเป็น 100%) หรือเลือกโมเดลอื่น",
        "Raphael sudah memakai seluruh kuota paket ChatGPT yang diizinkan batas aplikasinya. Atur batas Raphael ke 100% di Pengaturan ChatGPT > Penggunaan > Batas aplikasi (kredit juga butuh 100%), atau pilih model lain.",
        "Raphael, uygulama sınırının izin verdiği tüm ChatGPT plan kullanımını tüketti. ChatGPT Ayarlar > Kullanım > Uygulama sınırları bölümünde Raphael’i %100 yapın (kredi kullanımı da %100 gerektirir) ya da başka bir model seçin."),
}

CONVERSATION_WORDS = {source: dict(zip(_ORDER, row, strict=True)) for source, row in _ROWS.items()}
