import re
import unicodedata

YES = {
    "en": "sure|go ahead|allow|allow once|do it|go for it|yes indeed|absolutely|yup|sure thing",
    "zh-TW": "是|好|好的|好啊|好喔|好呀|好哦|可以|可以啊|可以喔|可以呀|可以哦|行|對|准許|允許一次|同意|請便|麻煩了|允許|沒問題",
    "zh-CN": "是|好|好的|好啊|好喔|好呀|好哦|可以|可以啊|可以喔|可以呀|可以哦|行|对|准许|允许一次|同意|请便|麻烦了|允许|没问题",
    "ja": "はい|いいよ|いいです|お願いします|許可します|うん|どうぞ|いいですよ|許可|今回だけ許可|やってください",
    "ko": "네|예|좋아요|허용합니다|응|그래요|좋아|허용|한 번 허용|진행해 주세요",
    "es": "sí|vale|de acuerdo|adelante|claro|hazlo|dale|permitir una vez",
    "fr": "oui|ouais|d'accord|d’accord|vas-y|allez-y|bien sûr|fais-le|autoriser une fois",
    "de": "ja|klar|in ordnung|mach das|mach ruhig|gerne|einmal erlauben",
    "pt-BR": "sim|pode|pode sim|tudo bem|claro|vai em frente|pode fazer|permitir uma vez",
    "it": "sì|va bene|certo|procedi|fallo|vai pure|consenti una volta",
    "ru": "да|ага|хорошо|разрешаю|давай|делай|конечно|разрешить один раз",
    "vi": "có|vâng|đồng ý|được|ừ|được nhé|cứ làm đi|cho phép một lần",
    "th": "ใช่|ได้|ตกลง|อนุญาต|ได้เลย|ทำเลย|อนุญาตครั้งเดียว",
    "id": "ya|iya|boleh|setuju|silakan|lanjut|lakukan|izinkan sekali",
    "tr": "evet|tamam|olur|onaylıyorum|tabii|devam et|yap|bir kez izin ver",
}
COURTESY = {
    "en": "please|thanks|thank you", "zh-TW": "請|謝謝|麻煩你", "zh-CN": "请|谢谢|麻烦你",
    "ja": "ありがとう|ありがとうございます|お願いします", "ko": "부탁해요|감사합니다|고마워요",
    "es": "por favor|gracias", "fr": "merci|s’il vous plaît|s'il vous plaît|s’il te plaît|s'il te plaît",
    "de": "bitte|danke|vielen dank", "pt-BR": "por favor|obrigado|obrigada", "it": "per favore|grazie",
    "ru": "пожалуйста|спасибо", "vi": "vui lòng|cảm ơn", "th": "ครับ|ค่ะ|ขอบคุณ|กรุณา",
    "id": "tolong|terima kasih", "tr": "lütfen|teşekkürler|teşekkür ederim",
}
COMMON = ("yes", "yep", "yeah", "ok", "okay")
_WIDTH = {code: code - 0xfee0 for code in range(0xff01, 0xff5f)}
_WIDTH[0x3000] = 32


def affirmative(text, *languages):
    if not isinstance(text, str) or len(text) > 80:
        return False
    word = unicodedata.normalize("NFC", text.translate(_WIDTH)).strip(" \t")
    word = re.sub(r"[ \t]+", " ", word)
    word = re.sub(r"(?:[.。]|!{1,3})\Z", "", word)
    word = re.sub("(?<=.) *👍\ufe0f?[🏻-🏿]?\\Z", "", word)
    if re.fullmatch("👍\ufe0f?[🏻-🏿]?", word) or word.lower() in COMMON:
        return True
    for language in dict.fromkeys(languages):
        if language not in YES:
            continue
        normalized = (word.translate({73: "ı", 304: "i"}) if language == "tr" else word).lower()
        answers = (*COMMON, *YES[language].split("|"))
        if normalized in answers:
            return True
        separator = r"(?: *, *| +| *、 *|)" if language in ("zh-TW", "zh-CN", "ja", "th") else r"(?: *, *| +)"
        for courtesy in COURTESY[language].split("|"):
            prefix = re.fullmatch(re.escape(courtesy) + separator + "(.+)", normalized)
            suffix = re.fullmatch("(.+?)" + separator + re.escape(courtesy), normalized)
            if any(match and match[1] in answers for match in (prefix, suffix)):
                return True
    return False
