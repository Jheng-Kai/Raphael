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
        "ChatGPT 套餐的用量已用完。要让拉斐尔改用 ChatGPT 额度，请在 ChatGPT「设置 › 用量」允许应用使用额度，并把拉斐尔的应用限额设为 100%；或选择其他模型。",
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
        "ChatGPT 套餐的用量已用完，预计{when}重设。要让拉斐尔改用 ChatGPT 额度，请在 ChatGPT「设置 › 用量」允许应用使用额度，并把拉斐尔的应用限额设为 100%；或选择其他模型。",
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
    "ChatGPT stopped Raphael's use of your plan: the plan's usage is used up, or Raphael's app limit is reached. ChatGPT Settings > Usage shows when it resets. To go on with your ChatGPT credits, allow apps to use credits there and set Raphael's app limit to 100%. Or choose another model.": (
        "ChatGPT 暂停了拉斐尔对你套餐的使用：可能是套餐用量已用完，也可能是拉斐尔的应用限额已到。在 ChatGPT「设置 › 用量」可以查看何时重设；要改用 ChatGPT 额度继续，请在那里允许应用使用额度，并把拉斐尔的应用限额设为 100%；或选择其他模型。",
        "ChatGPT가 라파엘의 요금제 사용을 멈췄습니다. 요금제 사용량을 모두 썼거나 라파엘의 앱 한도에 도달했기 때문입니다. 초기화 시점은 ChatGPT 설정 › 사용량에서 확인할 수 있습니다. ChatGPT 크레딧으로 계속하려면 그곳에서 앱의 크레딧 사용을 허용하고 라파엘의 앱 한도를 100%로 설정하세요. 또는 다른 모델을 선택하세요.",
        "ChatGPT dejó de permitir que Raphael use tu plan: se agotó el uso del plan o Raphael llegó a su límite de app. En Configuración de ChatGPT > Uso verás cuándo se restablece. Para seguir con tus créditos de ChatGPT, permite allí que las apps usen créditos y fija el límite de Raphael en 100 %. O elige otro modelo.",
        "ChatGPT a cessé de laisser Raphael utiliser votre forfait : l’utilisation incluse est épuisée, ou Raphael a atteint sa limite d’app. Paramètres de ChatGPT > Utilisation indique quand elle se réinitialise. Pour continuer avec vos crédits ChatGPT, autorisez-y les apps à utiliser des crédits et réglez la limite de Raphael sur 100 %. Ou choisissez un autre modèle.",
        "ChatGPT lässt Raphael Ihr Abo nicht mehr nutzen: Entweder ist das Kontingent aufgebraucht oder Raphaels App-Limit ist erreicht. Unter Einstellungen von ChatGPT > Nutzung sehen Sie, wann es zurückgesetzt wird. Um mit Ihren ChatGPT-Credits weiterzumachen, erlauben Sie dort Apps die Nutzung von Credits und setzen Sie Raphaels App-Limit auf 100 %. Oder wählen Sie ein anderes Modell.",
        "O ChatGPT parou de deixar o Raphael usar seu plano: o uso do plano acabou ou o Raphael atingiu o limite do app. Em Configurações do ChatGPT > Uso você vê quando ele renova. Para continuar com seus créditos do ChatGPT, permita ali que apps usem créditos e defina o limite do Raphael em 100%. Ou escolha outro modelo.",
        "ChatGPT ha smesso di far usare a Raphael il tuo piano: l’utilizzo del piano è esaurito oppure Raphael ha raggiunto il suo limite app. In Impostazioni di ChatGPT > Utilizzo vedi quando si ripristina. Per continuare con i tuoi crediti ChatGPT, consenti lì alle app di usare i crediti e imposta il limite di Raphael al 100%. Oppure scegli un altro modello.",
        "ChatGPT перестал давать Raphael пользоваться вашим планом: либо лимит плана исчерпан, либо Raphael достиг своего лимита приложения. В разделе Настройки ChatGPT > Использование видно, когда он сбросится. Чтобы продолжить с кредитами ChatGPT, разрешите там приложениям использовать кредиты и установите лимит Raphael на 100%. Или выберите другую модель.",
        "ChatGPT đã ngừng cho Raphael dùng gói của bạn: hạn mức của gói đã hết, hoặc Raphael đã chạm giới hạn ứng dụng. Cài đặt của ChatGPT > Mức sử dụng cho biết khi nào đặt lại. Để tiếp tục bằng tín dụng ChatGPT, hãy cho phép ứng dụng dùng tín dụng ở đó và đặt giới hạn của Raphael là 100%. Hoặc chọn mô hình khác.",
        "ChatGPT หยุดให้ Raphael ใช้แพ็กเกจของคุณ เพราะโควตาของแพ็กเกจหมด หรือ Raphael ถึงขีดจำกัดของแอปแล้ว ดูเวลารีเซ็ตได้ที่ การตั้งค่าของ ChatGPT > การใช้งาน หากต้องการใช้เครดิต ChatGPT ต่อ ให้อนุญาตแอปใช้เครดิตที่นั่นและตั้งขีดจำกัดของ Raphael เป็น 100% หรือเลือกโมเดลอื่น",
        "ChatGPT berhenti mengizinkan Raphael memakai paket Anda: kuota paket sudah habis, atau Raphael mencapai batas aplikasinya. Di Pengaturan ChatGPT > Penggunaan Anda bisa melihat kapan direset. Untuk lanjut dengan kredit ChatGPT Anda, izinkan aplikasi memakai kredit di sana dan atur batas Raphael ke 100%. Atau pilih model lain.",
        "ChatGPT, Raphael’in planınızı kullanmasını durdurdu: ya plan kullanım hakkı bitti ya da Raphael uygulama sınırına ulaştı. Ne zaman sıfırlanacağını ChatGPT Ayarlar > Kullanım bölümünde görebilirsiniz. ChatGPT kredilerinizle devam etmek için orada uygulamaların kredi kullanmasına izin verin ve Raphael uygulama sınırını %100 yapın. Ya da başka bir model seçin."),
    "I tried the same step several times ({step}) and kept getting the same result. I am stuck repeating it. How would you like me to continue?": (
        "同一个步骤（{step}）已试了好几次，结果都一样，目前卡在重复。请告诉我接下来该如何继续。",
        "같은 단계({step})를 여러 번 시도했지만 결과가 계속 같아 반복에 갇혀 있습니다. 어떻게 계속할지 알려 주세요.",
        "Probé el mismo paso varias veces ({step}) y obtuve siempre el mismo resultado; sigo repitiéndolo sin avanzar. ¿Cómo quieres que continúe?",
        "J'ai essayé plusieurs fois la même étape ({step}) et j'ai toujours obtenu le même résultat : je tourne en rond. Comment souhaitez-vous que je continue ?",
        "Ich habe denselben Schritt ({step}) mehrmals versucht und immer dasselbe Ergebnis erhalten; ich wiederhole mich nur noch. Wie soll es weitergehen?",
        "Tentei o mesmo passo várias vezes ({step}) e obtive sempre o mesmo resultado; sigo repetindo sem avançar. Como você quer que eu continue?",
        "Ho provato più volte lo stesso passaggio ({step}) ottenendo sempre lo stesso risultato: continuo a ripeterlo senza avanzare. Come vuoi che prosegua?",
        "Один и тот же шаг ({step}) выполнялся несколько раз с одним и тем же результатом, и дело не движется. Как продолжить?",
        "Tôi đã thử cùng một bước ({step}) nhiều lần và lần nào cũng ra cùng một kết quả, nên đang bị kẹt trong vòng lặp. Bạn muốn tôi tiếp tục như thế nào?",
        "ฉันลองขั้นตอนเดิม ({step}) หลายครั้งแล้วได้ผลลัพธ์เดิมทุกครั้ง จึงติดอยู่กับการทำซ้ำ ต้องการให้ดำเนินการต่ออย่างไร",
        "Saya sudah mencoba langkah yang sama ({step}) beberapa kali dan hasilnya selalu sama, sehingga terjebak mengulang. Bagaimana sebaiknya saya melanjutkan?",
        "Aynı adımı ({step}) birkaç kez denedim ve hep aynı sonucu aldım; tekrarın içinde takılı kaldım. Nasıl devam etmemi istersiniz?"),
    "I am stuck repeating the same step ({step}) with the same result, so I stopped without an answer. Ask again with a different request, or try another way.": (
        "同一个步骤（{step}）重复了好几次，结果都一样，所以停止了，没有答案。请换个说法再问一次，或改用别的办法。",
        "같은 단계({step})를 반복해도 결과가 같아 답변 없이 멈췄습니다. 요청을 바꿔 다시 물어보거나 다른 방법을 시도해 주세요.",
        "Repetí el mismo paso ({step}) con el mismo resultado, así que me detuve sin una respuesta. Pregunta de nuevo con otra petición o prueba otro camino.",
        "J'ai répété la même étape ({step}) avec le même résultat : l'exécution s'est arrêtée sans réponse. Reformulez la demande ou essayez une autre voie.",
        "Derselbe Schritt ({step}) wurde mit demselben Ergebnis wiederholt, deshalb wurde ohne Antwort abgebrochen. Bitte mit einer anderen Anfrage erneut fragen oder einen anderen Weg versuchen.",
        "Repeti o mesmo passo ({step}) com o mesmo resultado, então parei sem uma resposta. Pergunte de novo com outro pedido ou tente outro caminho.",
        "Ho ripetuto lo stesso passaggio ({step}) con lo stesso risultato e l'esecuzione si è fermata senza una risposta. Riformula la richiesta o prova un'altra strada.",
        "Один и тот же шаг ({step}) повторялся с тем же результатом, поэтому работа остановлена без ответа. Задайте вопрос иначе или попробуйте другой путь.",
        "Bước giống nhau ({step}) lặp lại với cùng một kết quả nên tôi đã dừng mà không có câu trả lời. Hãy hỏi lại bằng yêu cầu khác hoặc thử cách khác.",
        "ขั้นตอนเดิม ({step}) ซ้ำและได้ผลลัพธ์เดิม จึงหยุดโดยไม่มีคำตอบ โปรดถามใหม่ด้วยคำขออื่นหรือลองวิธีอื่น",
        "Langkah yang sama ({step}) terulang dengan hasil yang sama, sehingga saya berhenti tanpa jawaban. Ajukan lagi dengan permintaan lain atau coba cara lain.",
        "Aynı adım ({step}) aynı sonuçla tekrarlandı, bu yüzden yanıt vermeden durdum. İsteği değiştirerek yeniden sorun ya da başka bir yol deneyin."),
}

CONVERSATION_WORDS = {source: dict(zip(_ORDER, row, strict=True)) for source, row in _ROWS.items()}
