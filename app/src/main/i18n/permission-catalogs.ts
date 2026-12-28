export const permissionZh = {
  "missing.accessibility": "聽寫快捷鍵需要「{p0}」權限：請到「系統設定 › 隱私權與安全性 › {p0}」打開拉斐爾。清單裡沒有拉斐爾，或打開了仍沒有作用時，請按「＋」從「應用程式」加入拉斐爾（已在清單裡的先用「−」移除）。",
  "missing.accessibilityAdd": "聽寫快捷鍵需要「{p0}」權限：請到「系統設定 › 隱私權與安全性 › {p0}」按「＋」選擇拉斐爾，再選「{p1}」，只選部分 App 並不夠。拉斐爾已在清單裡卻沒有作用時，請先用「−」移除。",
  "permissionGuide.drag": "把下方的 {p0} 拖進上方清單，再打開它的開關。",
  "permissionGuide.add": "按上方清單的「＋」選擇 {p0}，再選「{p1}」，並逐項確認 macOS 列出的內容。清單裡已經有 {p0} 時，請先選它再按「−」移除。",
  "vault.loadFailed": "讀不到保管箱。",
  "brains.payPerUse": "已用 API 金鑰登入，按用量計費",
  "brains.statusUnknown": "無法確認登入狀態",
  "brains.unread": "讀不到訂閱帳號。",
  "providers.unread": "讀不到供應商。",
  "onboarding.savedKey": "缺少已儲存的金鑰，按「{p0}」重新設定。",
  "cards.tryAgain": "草稿與設定還在。請再試一次。",
} as const;

type Words = Record<keyof typeof permissionZh, string>;

export const permissionEn: Words = {
  "missing.accessibility": "The dictation keys need the “{p0}” permission. Turn on Raphael in System Settings > Privacy & Security > {p0}. If Raphael isn’t listed, or is on but doesn’t work, add it from Applications with + (remove the one listed with − first).",
  "missing.accessibilityAdd": "The dictation keys need the “{p0}” permission. In System Settings > Privacy & Security > {p0}, press +, choose Raphael, then “{p1}”; choosing only some apps isn’t enough. If Raphael is listed but doesn’t work, remove it with − first.",
  "permissionGuide.drag": "Drag {p0} below into the list above, then turn its switch on.",
  "permissionGuide.add": "Press + under the list above, choose {p0}, then “{p1}”, and confirm each item macOS shows. If {p0} is already in the list, select it and press − first.",
  "vault.loadFailed": "The vault can't be read.",
  "brains.payPerUse": "Signed in with an API key, billed by use",
  "brains.statusUnknown": "Couldn’t check sign-in",
  "brains.unread": "The subscription accounts can't be read.",
  "providers.unread": "The providers can't be read.",
  "onboarding.savedKey": "A saved key is missing. “{p0}” sets it up again.",
  "cards.tryAgain": "Your draft and settings are still here. Try again.",
};

export const permissionJa: Words = {
  "missing.accessibility": "ディクテーションのキーには「{p0}」の許可が必要です。「システム設定 › プライバシーとセキュリティ › {p0}」でラファエルをオンにしてください。一覧にラファエルがない場合や、オンでも効かない場合は、「＋」で「アプリケーション」からラファエルを追加してください（一覧にあるものは先に「−」で削除します）。",
  "missing.accessibilityAdd": "ディクテーションのキーには「{p0}」の許可が必要です。「システム設定 › プライバシーとセキュリティ › {p0}」で「＋」を押してラファエルを選び、続けて「{p1}」を選んでください。一部のアプリだけでは足りません。一覧にラファエルがあるのに効かない場合は、先に「−」で削除します。",
  "permissionGuide.drag": "下の {p0} を上のリストにドラッグして、スイッチをオンにしてください。",
  "permissionGuide.add": "上のリストの「＋」を押して {p0} を選び、続けて「{p1}」を選んで、macOS が示す項目を一つずつ確認してください。{p0} がすでにリストにある場合は、先に選んで「−」で削除します。",
  "vault.loadFailed": "保管庫を読み取れません。",
  "brains.payPerUse": "API キーでログイン済み（従量課金）",
  "brains.statusUnknown": "ログイン状態を確認できません",
  "brains.unread": "サブスクリプションアカウントを読み取れません。",
  "providers.unread": "プロバイダを読み取れません。",
  "onboarding.savedKey": "保存したキーがありません。「{p0}」で設定し直せます。",
  "cards.tryAgain": "下書きと設定は残っています。もう一度お試しください。",
};

export const permissionZhCN: Words = {
  "missing.accessibility": "听写快捷键需要“{p0}”权限：请在“系统设置 › 隐私与安全性 › {p0}”中打开拉斐尔。列表中没有拉斐尔，或打开了仍不起作用时，请按“＋”从“应用程序”添加拉斐尔（列表中已有的先用“−”移除）。",
  "missing.accessibilityAdd": "听写快捷键需要“{p0}”权限：请在“系统设置 › 隐私与安全性 › {p0}”中按“＋”选择拉斐尔，再选“{p1}”，只选部分 App 并不够。拉斐尔已在列表中却不起作用时，请先用“−”移除。",
  "permissionGuide.drag": "把下方的 {p0} 拖进上方列表，再打开它的开关。",
  "permissionGuide.add": "按上方列表的“＋”选择 {p0}，再选“{p1}”，并逐项确认 macOS 列出的内容。列表中已经有 {p0} 时，请先选中它再按“−”移除。",
  "vault.loadFailed": "读不到保管箱。",
  "brains.payPerUse": "已使用 API 密钥登录，按用量计费",
  "brains.statusUnknown": "无法确认登录状态",
  "brains.unread": "读不到订阅帐号。",
  "providers.unread": "读不到供应商。",
  "onboarding.savedKey": "缺少已保存的密钥，按「{p0}」重新设置。",
  "cards.tryAgain": "草稿与设置还在。请再试一次。",
};

export const permissionKo: Words = {
  "missing.accessibility": "받아쓰기 단축키에는 “{p0}” 권한이 필요합니다. 시스템 설정 › 개인정보 보호 및 보안 › “{p0}”에서 Raphael을 켜세요. 목록에 Raphael이 없거나 켜져 있는데도 작동하지 않으면 +로 응용 프로그램에서 Raphael을 추가하세요(목록에 있는 항목은 먼저 −로 제거하세요).",
  "missing.accessibilityAdd": "받아쓰기 단축키에는 “{p0}” 권한이 필요합니다. 시스템 설정 › 개인정보 보호 및 보안 › “{p0}”에서 +를 누르고 Raphael을 선택한 다음 “{p1}”을(를) 선택하세요. 일부 앱만 선택하면 충분하지 않습니다. Raphael이 목록에 있는데도 작동하지 않으면 먼저 −로 제거하세요.",
  "permissionGuide.drag": "아래의 {p0}을(를) 위 목록으로 드래그한 다음 스위치를 켜세요.",
  "permissionGuide.add": "위 목록의 +를 눌러 {p0}을(를) 선택한 다음 “{p1}”을(를) 선택하고, macOS가 보여 주는 항목을 하나씩 확인하세요. {p0}이(가) 이미 목록에 있으면 먼저 선택하고 −를 눌러 제거하세요.",
  "vault.loadFailed": "보안 저장소를 읽을 수 없습니다.",
  "brains.payPerUse": "API 키로 로그인됨 · 사용량에 따라 과금",
  "brains.statusUnknown": "로그인 상태를 확인할 수 없어요",
  "brains.unread": "구독 계정을 읽을 수 없습니다.",
  "providers.unread": "제공업체를 읽을 수 없습니다.",
  "onboarding.savedKey": "저장된 키가 없습니다. ‘{p0}’ 버튼으로 다시 설정하세요.",
  "cards.tryAgain": "초안과 설정은 여기에 남아 있습니다. 다시 시도해 주세요.",
};

export const permissionEs: Words = {
  "missing.accessibility": "Las teclas de dictado necesitan el permiso «{p0}». Activa Raphael en Ajustes del Sistema > Privacidad y seguridad > {p0}. Si Raphael no aparece, o está activado pero no funciona, añádelo desde Aplicaciones con + (quita antes con − el que aparece).",
  "missing.accessibilityAdd": "Las teclas de dictado necesitan el permiso «{p0}». En Ajustes del Sistema > Privacidad y seguridad > {p0}, pulsa +, elige Raphael y después «{p1}»; elegir solo algunas apps no basta. Si Raphael ya aparece pero no funciona, quítalo antes con −.",
  "permissionGuide.drag": "Arrastra {p0} de abajo a la lista de arriba y luego activa su interruptor.",
  "permissionGuide.add": "Pulsa + en la lista de arriba, elige {p0} y después «{p1}», y confirma cada punto que muestra macOS. Si {p0} ya está en la lista, selecciónalo y pulsa − antes.",
  "vault.loadFailed": "No se puede leer la bóveda.",
  "brains.payPerUse": "Sesión iniciada con una clave de API, con pago por uso",
  "brains.statusUnknown": "No se pudo comprobar la sesión",
  "brains.unread": "No se pueden leer las cuentas de suscripción.",
  "providers.unread": "No se pueden leer los proveedores.",
  "onboarding.savedKey": "Falta una clave guardada. Con «{p0}» se vuelve a configurar.",
  "cards.tryAgain": "Tu borrador y ajustes siguen aquí. Inténtalo de nuevo.",
};

export const permissionFr: Words = {
  "missing.accessibility": "Les touches de dictée ont besoin de l’autorisation « {p0} ». Activez Raphael dans Réglages Système > Confidentialité et sécurité > {p0}. Si Raphael n’est pas dans la liste, ou s’il est activé sans effet, ajoutez-le depuis Applications avec + (retirez d’abord avec − celui de la liste).",
  "missing.accessibilityAdd": "Les touches de dictée ont besoin de l’autorisation « {p0} ». Dans Réglages Système > Confidentialité et sécurité > {p0}, cliquez sur +, choisissez Raphael, puis « {p1} » ; choisir seulement certaines apps ne suffit pas. Si Raphael est dans la liste mais sans effet, retirez-le d’abord avec −.",
  "permissionGuide.drag": "Faites glisser {p0} ci-dessous dans la liste au-dessus, puis activez son interrupteur.",
  "permissionGuide.add": "Cliquez sur + sous la liste au-dessus, choisissez {p0}, puis « {p1} », et confirmez chaque élément affiché par macOS. Si {p0} est déjà dans la liste, sélectionnez-le et cliquez d’abord sur −.",
  "vault.loadFailed": "Impossible de lire le coffre.",
  "brains.payPerUse": "Connexion par clé API, facturation à l’usage",
  "brains.statusUnknown": "Connexion impossible à vérifier",
  "brains.unread": "Impossible de lire les comptes d’abonnement.",
  "providers.unread": "Impossible de lire les fournisseurs.",
  "onboarding.savedKey": "Une clé enregistrée manque. « {p0} » permet de la configurer à nouveau.",
  "cards.tryAgain": "Votre brouillon et vos réglages sont conservés ici. Réessayez.",
};

export const permissionDe: Words = {
  "missing.accessibility": "Die Diktiertasten brauchen die Berechtigung „{p0}“. Schalte Raphael unter Systemeinstellungen > Datenschutz & Sicherheit > {p0} ein. Fehlt Raphael in der Liste oder ist es an, wirkt aber nicht, füge es mit + aus „Programme“ hinzu (entferne den vorhandenen Eintrag zuerst mit −).",
  "missing.accessibilityAdd": "Die Diktiertasten brauchen die Berechtigung „{p0}“. Klicke unter Systemeinstellungen > Datenschutz & Sicherheit > {p0} auf +, wähle Raphael und dann „{p1}“; nur einzelne Apps auszuwählen reicht nicht. Steht Raphael in der Liste, wirkt aber nicht, entferne es zuerst mit −.",
  "permissionGuide.drag": "Ziehe {p0} von unten in die Liste darüber und schalte es dann ein.",
  "permissionGuide.add": "Klicke unter der Liste oben auf +, wähle {p0} und dann „{p1}“, und bestätige jeden Punkt, den macOS zeigt. Steht {p0} schon in der Liste, wähle es aus und klicke zuerst auf −.",
  "vault.loadFailed": "Der Tresor kann nicht gelesen werden.",
  "brains.payPerUse": "Mit API-Schlüssel angemeldet, Abrechnung nach Nutzung",
  "brains.statusUnknown": "Anmeldung nicht überprüfbar",
  "brains.unread": "Die Abonnementkonten können nicht gelesen werden.",
  "providers.unread": "Die Anbieter können nicht gelesen werden.",
  "onboarding.savedKey": "Ein gespeicherter Schlüssel fehlt. Mit „{p0}“ richten Sie ihn neu ein.",
  "cards.tryAgain": "Entwurf und Einstellungen sind noch vorhanden. Versuchen Sie es erneut.",
};

export const permissionPtBR: Words = {
  "missing.accessibility": "As teclas de ditado precisam da permissão “{p0}”. Ative o Raphael em Ajustes do Sistema > Privacidade e Segurança > {p0}. Se o Raphael não estiver na lista, ou estiver ativado mas não funcionar, adicione-o a partir de Aplicativos com + (remova antes com − o que está na lista).",
  "missing.accessibilityAdd": "As teclas de ditado precisam da permissão “{p0}”. Em Ajustes do Sistema > Privacidade e Segurança > {p0}, clique em +, escolha o Raphael e depois “{p1}”; escolher só alguns apps não basta. Se o Raphael estiver na lista mas não funcionar, remova-o antes com −.",
  "permissionGuide.drag": "Arraste o {p0} abaixo para a lista acima e ative a chave dele.",
  "permissionGuide.add": "Clique em + na lista acima, escolha o {p0} e depois “{p1}”, e confirme cada item que o macOS mostrar. Se o {p0} já estiver na lista, selecione-o e clique antes em −.",
  "vault.loadFailed": "Não é possível ler o cofre.",
  "brains.payPerUse": "Conectado com uma chave de API, com cobrança por uso",
  "brains.statusUnknown": "Não foi possível verificar o login",
  "brains.unread": "Não é possível ler as contas de assinatura.",
  "providers.unread": "Não é possível ler os provedores.",
  "onboarding.savedKey": "Falta uma chave salva. Use “{p0}” para configurá-la de novo.",
  "cards.tryAgain": "Seu rascunho e configurações continuam aqui. Tente de novo.",
};

export const permissionIt: Words = {
  "missing.accessibility": "I tasti di dettatura richiedono il permesso «{p0}». Attiva Raphael in Impostazioni di Sistema > Privacy e sicurezza > {p0}. Se Raphael non è nell’elenco, o è attivo ma non funziona, aggiungilo da Applicazioni con + (rimuovi prima con − quello in elenco).",
  "missing.accessibilityAdd": "I tasti di dettatura richiedono il permesso «{p0}». In Impostazioni di Sistema > Privacy e sicurezza > {p0}, premi +, scegli Raphael e poi «{p1}»; scegliere solo alcune app non basta. Se Raphael è in elenco ma non funziona, rimuovilo prima con −.",
  "permissionGuide.drag": "Trascina {p0} qui sotto nell’elenco qui sopra, poi attiva il suo interruttore.",
  "permissionGuide.add": "Premi + sotto l’elenco qui sopra, scegli {p0} e poi «{p1}», e conferma ogni voce mostrata da macOS. Se {p0} è già nell’elenco, selezionalo e premi prima −.",
  "vault.loadFailed": "Impossibile leggere la cassaforte.",
  "brains.payPerUse": "Accesso con chiave API, con pagamento a consumo",
  "brains.statusUnknown": "Impossibile verificare l’accesso",
  "brains.unread": "Impossibile leggere gli account in abbonamento.",
  "providers.unread": "Impossibile leggere i provider.",
  "onboarding.savedKey": "Manca una chiave salvata. Con «{p0}» la configuri di nuovo.",
  "cards.tryAgain": "Bozza e impostazioni sono ancora qui. Riprova.",
};

export const permissionRu: Words = {
  "missing.accessibility": "Клавишам диктовки нужно разрешение «{p0}». Включите Raphael в Системных настройках > Конфиденциальность и безопасность > {p0}. Если Raphael нет в списке или он включён, но не работает, добавьте его из папки «Программы» кнопкой + (сначала удалите имеющуюся запись кнопкой −).",
  "missing.accessibilityAdd": "Клавишам диктовки нужно разрешение «{p0}». В Системных настройках > Конфиденциальность и безопасность > {p0} нажмите +, выберите Raphael, затем «{p1}»; выбрать только некоторые приложения недостаточно. Если Raphael есть в списке, но не работает, сначала удалите его кнопкой −.",
  "permissionGuide.drag": "Перетащите {p0} снизу в список выше, затем включите его переключатель.",
  "permissionGuide.add": "Нажмите + под списком выше, выберите {p0}, затем «{p1}» и подтвердите каждый пункт, который покажет macOS. Если {p0} уже есть в списке, сначала выберите его и нажмите −.",
  "vault.loadFailed": "Не удаётся прочитать хранилище.",
  "brains.payPerUse": "Вход по ключу API с оплатой по мере использования",
  "brains.statusUnknown": "Не удалось проверить вход",
  "brains.unread": "Не удаётся прочитать аккаунты подписок.",
  "providers.unread": "Не удаётся прочитать провайдеров.",
  "onboarding.savedKey": "Нет сохранённого ключа. Настройте его заново кнопкой «{p0}».",
  "cards.tryAgain": "Черновик и настройки сохранены. Повторите попытку.",
};

export const permissionVi: Words = {
  "missing.accessibility": "Phím đọc chính tả cần quyền “{p0}”. Hãy bật Raphael trong Cài đặt hệ thống > Quyền riêng tư & Bảo mật > {p0}. Nếu Raphael không có trong danh sách, hoặc đã bật mà không hoạt động, hãy thêm Raphael từ Ứng dụng bằng nút + (xóa mục đang có bằng nút − trước).",
  "missing.accessibilityAdd": "Phím đọc chính tả cần quyền “{p0}”. Trong Cài đặt hệ thống > Quyền riêng tư & Bảo mật > {p0}, hãy nhấn +, chọn Raphael rồi chọn “{p1}”; chỉ chọn một số ứng dụng là không đủ. Nếu Raphael có trong danh sách mà không hoạt động, hãy xóa bằng nút − trước.",
  "permissionGuide.drag": "Kéo {p0} bên dưới vào danh sách phía trên, rồi bật công tắc của nó.",
  "permissionGuide.add": "Nhấn + dưới danh sách phía trên, chọn {p0}, rồi chọn “{p1}” và xác nhận từng mục macOS hiển thị. Nếu {p0} đã có trong danh sách, hãy chọn nó và nhấn − trước.",
  "vault.loadFailed": "Không đọc được kho bảo mật.",
  "brains.payPerUse": "Đã đăng nhập bằng khóa API, tính phí theo mức sử dụng",
  "brains.statusUnknown": "Không thể kiểm tra trạng thái đăng nhập",
  "brains.unread": "Không đọc được tài khoản đăng ký.",
  "providers.unread": "Không đọc được nhà cung cấp.",
  "onboarding.savedKey": "Thiếu khóa đã lưu. Bấm “{p0}” để thiết lập lại.",
  "cards.tryAgain": "Bản nháp và cài đặt vẫn ở đây. Hãy thử lại.",
};

export const permissionTh: Words = {
  "missing.accessibility": "ปุ่มพิมพ์ด้วยเสียงต้องใช้สิทธิ์ “{p0}” โปรดเปิด Raphael ในการตั้งค่าระบบ > ความเป็นส่วนตัวและความปลอดภัย > {p0} หากไม่มี Raphael ในรายการ หรือเปิดแล้วแต่ไม่ทำงาน ให้กดปุ่ม + เพื่อเพิ่ม Raphael จากแอปพลิเคชัน (ลบรายการเดิมด้วยปุ่ม − ก่อน)",
  "missing.accessibilityAdd": "ปุ่มพิมพ์ด้วยเสียงต้องใช้สิทธิ์ “{p0}” ในการตั้งค่าระบบ > ความเป็นส่วนตัวและความปลอดภัย > {p0} ให้กดปุ่ม + เลือก Raphael แล้วเลือก “{p1}” การเลือกเพียงบางแอปไม่เพียงพอ หากมี Raphael ในรายการแต่ไม่ทำงาน ให้ลบด้วยปุ่ม − ก่อน",
  "permissionGuide.drag": "ลาก {p0} ด้านล่างไปไว้ในรายการด้านบน แล้วเปิดสวิตช์ของแอป",
  "permissionGuide.add": "กดปุ่ม + ใต้รายการด้านบน เลือก {p0} แล้วเลือก “{p1}” และยืนยันทีละรายการที่ macOS แสดง หากมี {p0} ในรายการแล้ว ให้เลือกแล้วกดปุ่ม − ก่อน",
  "vault.loadFailed": "อ่านที่เก็บข้อมูลลับไม่ได้",
  "brains.payPerUse": "ลงชื่อเข้าใช้ด้วยคีย์ API คิดค่าบริการตามการใช้งาน",
  "brains.statusUnknown": "ตรวจสอบสถานะการลงชื่อเข้าใช้ไม่ได้",
  "brains.unread": "อ่านบัญชีสมาชิกไม่ได้",
  "providers.unread": "อ่านผู้ให้บริการไม่ได้",
  "onboarding.savedKey": "ไม่มีคีย์ที่บันทึกไว้ กด “{p0}” เพื่อตั้งค่าใหม่",
  "cards.tryAgain": "ฉบับร่างและการตั้งค่ายังอยู่ที่นี่ โปรดลองอีกครั้ง",
};

export const permissionId: Words = {
  "missing.accessibility": "Tombol dikte memerlukan izin “{p0}”. Aktifkan Raphael di Pengaturan Sistem > Privasi & Keamanan > {p0}. Jika Raphael tidak ada di daftar, atau sudah aktif tetapi tidak berfungsi, tambahkan dari Aplikasi dengan + (hapus dulu yang ada di daftar dengan −).",
  "missing.accessibilityAdd": "Tombol dikte memerlukan izin “{p0}”. Di Pengaturan Sistem > Privasi & Keamanan > {p0}, tekan +, pilih Raphael, lalu “{p1}”; memilih beberapa aplikasi saja tidak cukup. Jika Raphael ada di daftar tetapi tidak berfungsi, hapus dulu dengan −.",
  "permissionGuide.drag": "Seret {p0} di bawah ke daftar di atas, lalu aktifkan sakelarnya.",
  "permissionGuide.add": "Tekan + di bawah daftar di atas, pilih {p0}, lalu “{p1}”, dan konfirmasi setiap hal yang ditampilkan macOS. Jika {p0} sudah ada di daftar, pilih dan tekan − terlebih dahulu.",
  "vault.loadFailed": "Brankas tidak dapat dibaca.",
  "brains.payPerUse": "Masuk dengan kunci API, ditagih sesuai pemakaian",
  "brains.statusUnknown": "Status masuk tidak dapat diperiksa",
  "brains.unread": "Akun langganan tidak dapat dibaca.",
  "providers.unread": "Penyedia tidak dapat dibaca.",
  "onboarding.savedKey": "Kunci tersimpan tidak ada. Gunakan “{p0}” untuk menyiapkannya lagi.",
  "cards.tryAgain": "Draf dan pengaturan Anda masih tersimpan di sini. Coba lagi.",
};

export const permissionTr: Words = {
  "missing.accessibility": "Dikte tuşları “{p0}” iznine ihtiyaç duyar. Sistem Ayarları > Gizlilik ve Güvenlik > {p0} bölümünde Raphael’i açın. Raphael listede yoksa ya da açık olduğu hâlde çalışmıyorsa, + ile Uygulamalar’dan ekleyin (listedekini önce − ile kaldırın).",
  "missing.accessibilityAdd": "Dikte tuşları “{p0}” iznine ihtiyaç duyar. Sistem Ayarları > Gizlilik ve Güvenlik > {p0} bölümünde + düğmesine basın, Raphael’i, ardından “{p1}” seçeneğini seçin; yalnızca bazı uygulamaları seçmek yetmez. Raphael listede olduğu hâlde çalışmıyorsa önce − ile kaldırın.",
  "permissionGuide.drag": "Aşağıdaki {p0} öğesini yukarıdaki listeye sürükleyin, ardından anahtarını açın.",
  "permissionGuide.add": "Yukarıdaki listenin altındaki + düğmesine basın, {p0} öğesini, ardından “{p1}” seçeneğini seçin ve macOS’in gösterdiği her maddeyi onaylayın. {p0} zaten listedeyse önce onu seçip − düğmesine basın.",
  "vault.loadFailed": "Kasa okunamıyor.",
  "brains.payPerUse": "API anahtarıyla oturum açıldı, kullanım kadar ücret alınır",
  "brains.statusUnknown": "Oturum durumu kontrol edilemedi",
  "brains.unread": "Abonelik hesapları okunamıyor.",
  "providers.unread": "Sağlayıcılar okunamıyor.",
  "onboarding.savedKey": "Kayıtlı bir anahtar eksik. “{p0}” ile yeniden ayarlayın.",
  "cards.tryAgain": "Taslağınız ve ayarlarınız burada duruyor. Yeniden deneyin.",
};
