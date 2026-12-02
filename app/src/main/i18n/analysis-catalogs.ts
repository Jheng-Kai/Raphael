export const analysisZh = {
  "analysis.partsTitle": "花費去向",
  "analysis.colPart": "部分",
  "analysis.colTokens": "Tokens",
  "analysis.system": "系統提示",
  "analysis.toolsBuiltin": "內建工具定義",
  "analysis.toolsConnected": "連接的工具定義",
  "analysis.skills": "技能",
  "analysis.messages": "對話內容",
  "analysis.toolResult": "工具結果：{p0}",
  "analysis.harness": "CLI 自帶內容",
  "analysis.output": "輸出",
  "analysis.unknown": "未細分",
  "analysis.contextTitle": "上下文",
  "analysis.tokens": "{p0} tokens",
  "analysis.cacheHit": "快取命中 {p0}",
  "analysis.cacheRead": "快取讀取",
  "analysis.cacheWrite": "快取寫入",
  "analysis.cacheWriteLong": "快取寫入（1 小時）",
  "analysis.input": "新輸入",
  "analysis.reasoning": "推理",
  "analysis.promptTitle": "提示內容",
  "analysis.requestTitle": "這次請求",
  "analysis.estimated": "各部分是估計值，加起來等於這次請求的提示",
  "analysis.details": "細節",
} as const;
type Words = Record<keyof typeof analysisZh, string>;

export const analysisZhCN: Words = {
  "analysis.partsTitle": "花费去向", "analysis.colPart": "部分", "analysis.colTokens": "Tokens",
  "analysis.system": "系统提示", "analysis.toolsBuiltin": "内置工具定义", "analysis.toolsConnected": "连接的工具定义",
  "analysis.skills": "技能", "analysis.messages": "对话内容", "analysis.toolResult": "工具结果：{p0}",
  "analysis.harness": "CLI 自带内容", "analysis.output": "输出", "analysis.unknown": "未细分",
  "analysis.contextTitle": "上下文", "analysis.tokens": "{p0} tokens", "analysis.cacheHit": "缓存命中 {p0}",
  "analysis.cacheRead": "缓存读取", "analysis.cacheWrite": "缓存写入", "analysis.cacheWriteLong": "缓存写入（1 小时）",
  "analysis.input": "新输入", "analysis.reasoning": "推理", "analysis.promptTitle": "提示内容",
  "analysis.requestTitle": "这次请求", "analysis.estimated": "各部分是估计值，加起来等于这次请求的提示",
  "analysis.details": "详情",
};

export const analysisJa: Words = {
  "analysis.partsTitle": "支出の内訳", "analysis.colPart": "項目", "analysis.colTokens": "トークン",
  "analysis.system": "システムプロンプト", "analysis.toolsBuiltin": "組み込みツールの定義", "analysis.toolsConnected": "接続したツールの定義",
  "analysis.skills": "スキル", "analysis.messages": "会話", "analysis.toolResult": "ツールの結果: {p0}",
  "analysis.harness": "CLI が自分で送った内容", "analysis.output": "出力", "analysis.unknown": "内訳なし",
  "analysis.contextTitle": "コンテキスト", "analysis.tokens": "{p0} トークン", "analysis.cacheHit": "キャッシュヒット {p0}",
  "analysis.cacheRead": "キャッシュ読み取り", "analysis.cacheWrite": "キャッシュ書き込み", "analysis.cacheWriteLong": "キャッシュ書き込み（1 時間）",
  "analysis.input": "新しい入力", "analysis.reasoning": "推論", "analysis.promptTitle": "プロンプトの中身",
  "analysis.requestTitle": "今回のリクエスト", "analysis.estimated": "各項目は推定値で、合計は今回のリクエストのプロンプトと一致します",
  "analysis.details": "詳細",
};

export const analysisEn: Words = {
  "analysis.partsTitle": "Where the spend went", "analysis.colPart": "Part", "analysis.colTokens": "Tokens",
  "analysis.system": "System prompt", "analysis.toolsBuiltin": "Built-in tool definitions", "analysis.toolsConnected": "Connected tool definitions",
  "analysis.skills": "Skills", "analysis.messages": "Conversation", "analysis.toolResult": "Tool result: {p0}",
  "analysis.harness": "Sent by the CLI itself", "analysis.output": "Output", "analysis.unknown": "Not broken down",
  "analysis.contextTitle": "Context", "analysis.tokens": "{p0} tokens", "analysis.cacheHit": "Cache hit {p0}",
  "analysis.cacheRead": "Cache read", "analysis.cacheWrite": "Cache write", "analysis.cacheWriteLong": "Cache write (1 hour)",
  "analysis.input": "New input", "analysis.reasoning": "Reasoning", "analysis.promptTitle": "What the prompt held",
  "analysis.requestTitle": "This request", "analysis.estimated": "The parts are estimates that add up to this request's prompt",
  "analysis.details": "Details",
};

export const analysisKo: Words = {
  "analysis.partsTitle": "지출 내역", "analysis.colPart": "항목", "analysis.colTokens": "토큰",
  "analysis.system": "시스템 프롬프트", "analysis.toolsBuiltin": "기본 도구 정의", "analysis.toolsConnected": "연결된 도구 정의",
  "analysis.skills": "스킬", "analysis.messages": "대화", "analysis.toolResult": "도구 결과: {p0}",
  "analysis.harness": "CLI가 직접 보낸 내용", "analysis.output": "출력", "analysis.unknown": "세부 내역 없음",
  "analysis.contextTitle": "컨텍스트", "analysis.tokens": "{p0} 토큰", "analysis.cacheHit": "캐시 적중 {p0}",
  "analysis.cacheRead": "캐시 읽기", "analysis.cacheWrite": "캐시 쓰기", "analysis.cacheWriteLong": "캐시 쓰기(1시간)",
  "analysis.input": "새 입력", "analysis.reasoning": "추론", "analysis.promptTitle": "프롬프트 구성",
  "analysis.requestTitle": "이번 요청", "analysis.estimated": "각 항목은 추정치이며 합계는 이번 요청의 프롬프트와 같습니다",
  "analysis.details": "자세히",
};

export const analysisEs: Words = {
  "analysis.partsTitle": "En qué se gastó", "analysis.colPart": "Parte", "analysis.colTokens": "Tokens",
  "analysis.system": "Prompt del sistema", "analysis.toolsBuiltin": "Definiciones de herramientas integradas", "analysis.toolsConnected": "Definiciones de herramientas conectadas",
  "analysis.skills": "Habilidades", "analysis.messages": "Conversación", "analysis.toolResult": "Resultado de herramienta: {p0}",
  "analysis.harness": "Enviado por la propia CLI", "analysis.output": "Salida", "analysis.unknown": "Sin desglose",
  "analysis.contextTitle": "Contexto", "analysis.tokens": "{p0} tokens", "analysis.cacheHit": "Aciertos de caché {p0}",
  "analysis.cacheRead": "Lectura de caché", "analysis.cacheWrite": "Escritura en caché", "analysis.cacheWriteLong": "Escritura en caché (1 hora)",
  "analysis.input": "Entrada nueva", "analysis.reasoning": "Razonamiento", "analysis.promptTitle": "Qué contenía el prompt",
  "analysis.requestTitle": "Esta solicitud", "analysis.estimated": "Las partes son estimaciones que suman el prompt de esta solicitud",
  "analysis.details": "Detalles",
};

export const analysisFr: Words = {
  "analysis.partsTitle": "Où est passée la dépense", "analysis.colPart": "Partie", "analysis.colTokens": "Jetons",
  "analysis.system": "Prompt système", "analysis.toolsBuiltin": "Définitions des outils intégrés", "analysis.toolsConnected": "Définitions des outils connectés",
  "analysis.skills": "Compétences", "analysis.messages": "Conversation", "analysis.toolResult": "Résultat d'outil : {p0}",
  "analysis.harness": "Envoyé par la CLI elle-même", "analysis.output": "Sortie", "analysis.unknown": "Non détaillé",
  "analysis.contextTitle": "Contexte", "analysis.tokens": "{p0} jetons", "analysis.cacheHit": "Cache utilisé {p0}",
  "analysis.cacheRead": "Lecture du cache", "analysis.cacheWrite": "Écriture du cache", "analysis.cacheWriteLong": "Écriture du cache (1 heure)",
  "analysis.input": "Nouvelle entrée", "analysis.reasoning": "Raisonnement", "analysis.promptTitle": "Contenu du prompt",
  "analysis.requestTitle": "Cette requête", "analysis.estimated": "Les parties sont des estimations dont la somme donne le prompt de cette requête",
  "analysis.details": "Détails",
};

export const analysisDe: Words = {
  "analysis.partsTitle": "Wofür ausgegeben wurde", "analysis.colPart": "Teil", "analysis.colTokens": "Tokens",
  "analysis.system": "Systemprompt", "analysis.toolsBuiltin": "Definitionen integrierter Tools", "analysis.toolsConnected": "Definitionen verbundener Tools",
  "analysis.skills": "Skills", "analysis.messages": "Unterhaltung", "analysis.toolResult": "Tool-Ergebnis: {p0}",
  "analysis.harness": "Von der CLI selbst gesendet", "analysis.output": "Ausgabe", "analysis.unknown": "Nicht aufgeschlüsselt",
  "analysis.contextTitle": "Kontext", "analysis.tokens": "{p0} Tokens", "analysis.cacheHit": "Cache-Treffer {p0}",
  "analysis.cacheRead": "Aus dem Cache gelesen", "analysis.cacheWrite": "In den Cache geschrieben", "analysis.cacheWriteLong": "In den Cache geschrieben (1 Stunde)",
  "analysis.input": "Neue Eingabe", "analysis.reasoning": "Schlussfolgern", "analysis.promptTitle": "Inhalt des Prompts",
  "analysis.requestTitle": "Diese Anfrage", "analysis.estimated": "Die Teile sind Schätzungen, die zusammen den Prompt dieser Anfrage ergeben",
  "analysis.details": "Details",
};

export const analysisPtBR: Words = {
  "analysis.partsTitle": "Para onde foi o gasto", "analysis.colPart": "Parte", "analysis.colTokens": "Tokens",
  "analysis.system": "Prompt do sistema", "analysis.toolsBuiltin": "Definições das ferramentas integradas", "analysis.toolsConnected": "Definições das ferramentas conectadas",
  "analysis.skills": "Habilidades", "analysis.messages": "Conversa", "analysis.toolResult": "Resultado da ferramenta: {p0}",
  "analysis.harness": "Enviado pela própria CLI", "analysis.output": "Saída", "analysis.unknown": "Sem detalhamento",
  "analysis.contextTitle": "Contexto", "analysis.tokens": "{p0} tokens", "analysis.cacheHit": "Acertos de cache {p0}",
  "analysis.cacheRead": "Leitura de cache", "analysis.cacheWrite": "Gravação de cache", "analysis.cacheWriteLong": "Gravação de cache (1 hora)",
  "analysis.input": "Entrada nova", "analysis.reasoning": "Raciocínio", "analysis.promptTitle": "O que o prompt continha",
  "analysis.requestTitle": "Esta solicitação", "analysis.estimated": "As partes são estimativas que somam o prompt desta solicitação",
  "analysis.details": "Detalhes",
};

export const analysisIt: Words = {
  "analysis.partsTitle": "Dove è andata la spesa", "analysis.colPart": "Parte", "analysis.colTokens": "Token",
  "analysis.system": "Prompt di sistema", "analysis.toolsBuiltin": "Definizioni degli strumenti integrati", "analysis.toolsConnected": "Definizioni degli strumenti collegati",
  "analysis.skills": "Competenze", "analysis.messages": "Conversazione", "analysis.toolResult": "Risultato dello strumento: {p0}",
  "analysis.harness": "Inviato dalla CLI stessa", "analysis.output": "Output", "analysis.unknown": "Senza dettaglio",
  "analysis.contextTitle": "Contesto", "analysis.tokens": "{p0} token", "analysis.cacheHit": "Cache usata {p0}",
  "analysis.cacheRead": "Lettura dalla cache", "analysis.cacheWrite": "Scrittura nella cache", "analysis.cacheWriteLong": "Scrittura nella cache (1 ora)",
  "analysis.input": "Nuovo input", "analysis.reasoning": "Ragionamento", "analysis.promptTitle": "Cosa conteneva il prompt",
  "analysis.requestTitle": "Questa richiesta", "analysis.estimated": "Le parti sono stime che sommate danno il prompt di questa richiesta",
  "analysis.details": "Dettagli",
};

export const analysisRu: Words = {
  "analysis.partsTitle": "На что ушли расходы", "analysis.colPart": "Часть", "analysis.colTokens": "Токены",
  "analysis.system": "Системный промпт", "analysis.toolsBuiltin": "Описания встроенных инструментов", "analysis.toolsConnected": "Описания подключённых инструментов",
  "analysis.skills": "Навыки", "analysis.messages": "Разговор", "analysis.toolResult": "Результат инструмента: {p0}",
  "analysis.harness": "Отправлено самим CLI", "analysis.output": "Вывод", "analysis.unknown": "Без разбивки",
  "analysis.contextTitle": "Контекст", "analysis.tokens": "Токенов: {p0}", "analysis.cacheHit": "Попадания в кэш {p0}",
  "analysis.cacheRead": "Чтение из кэша", "analysis.cacheWrite": "Запись в кэш", "analysis.cacheWriteLong": "Запись в кэш (1 час)",
  "analysis.input": "Новый ввод", "analysis.reasoning": "Рассуждение", "analysis.promptTitle": "Из чего состоял промпт",
  "analysis.requestTitle": "Этот запрос", "analysis.estimated": "Части — это оценки, в сумме равные промпту этого запроса",
  "analysis.details": "Подробнее",
};

export const analysisVi: Words = {
  "analysis.partsTitle": "Chi phí đã dùng vào đâu", "analysis.colPart": "Phần", "analysis.colTokens": "Token",
  "analysis.system": "Lời nhắc hệ thống", "analysis.toolsBuiltin": "Định nghĩa công cụ tích hợp", "analysis.toolsConnected": "Định nghĩa công cụ đã kết nối",
  "analysis.skills": "Kỹ năng", "analysis.messages": "Cuộc trò chuyện", "analysis.toolResult": "Kết quả công cụ: {p0}",
  "analysis.harness": "Do chính CLI gửi", "analysis.output": "Đầu ra", "analysis.unknown": "Chưa chia nhỏ",
  "analysis.contextTitle": "Ngữ cảnh", "analysis.tokens": "{p0} token", "analysis.cacheHit": "Trúng bộ nhớ đệm {p0}",
  "analysis.cacheRead": "Đọc bộ nhớ đệm", "analysis.cacheWrite": "Ghi bộ nhớ đệm", "analysis.cacheWriteLong": "Ghi bộ nhớ đệm (1 giờ)",
  "analysis.input": "Đầu vào mới", "analysis.reasoning": "Suy luận", "analysis.promptTitle": "Lời nhắc gồm những gì",
  "analysis.requestTitle": "Yêu cầu này", "analysis.estimated": "Các phần là ước tính, cộng lại bằng lời nhắc của yêu cầu này",
  "analysis.details": "Chi tiết",
};

export const analysisTh: Words = {
  "analysis.partsTitle": "ค่าใช้จ่ายไปที่ไหน", "analysis.colPart": "ส่วน", "analysis.colTokens": "โทเค็น",
  "analysis.system": "พรอมต์ระบบ", "analysis.toolsBuiltin": "คำจำกัดความเครื่องมือในตัว", "analysis.toolsConnected": "คำจำกัดความเครื่องมือที่เชื่อมต่อ",
  "analysis.skills": "ทักษะ", "analysis.messages": "บทสนทนา", "analysis.toolResult": "ผลลัพธ์เครื่องมือ: {p0}",
  "analysis.harness": "ส่งโดย CLI เอง", "analysis.output": "เอาต์พุต", "analysis.unknown": "ไม่ได้แยกย่อย",
  "analysis.contextTitle": "บริบท", "analysis.tokens": "{p0} โทเค็น", "analysis.cacheHit": "ใช้แคช {p0}",
  "analysis.cacheRead": "อ่านแคช", "analysis.cacheWrite": "เขียนแคช", "analysis.cacheWriteLong": "เขียนแคช (1 ชั่วโมง)",
  "analysis.input": "อินพุตใหม่", "analysis.reasoning": "การให้เหตุผล", "analysis.promptTitle": "พรอมต์มีอะไรบ้าง",
  "analysis.requestTitle": "คำขอนี้", "analysis.estimated": "แต่ละส่วนเป็นค่าประมาณ รวมกันเท่ากับพรอมต์ของคำขอนี้",
  "analysis.details": "รายละเอียด",
};

export const analysisId: Words = {
  "analysis.partsTitle": "Ke mana biaya terpakai", "analysis.colPart": "Bagian", "analysis.colTokens": "Token",
  "analysis.system": "Prompt sistem", "analysis.toolsBuiltin": "Definisi alat bawaan", "analysis.toolsConnected": "Definisi alat yang terhubung",
  "analysis.skills": "Keahlian", "analysis.messages": "Percakapan", "analysis.toolResult": "Hasil alat: {p0}",
  "analysis.harness": "Dikirim oleh CLI sendiri", "analysis.output": "Keluaran", "analysis.unknown": "Tidak dirinci",
  "analysis.contextTitle": "Konteks", "analysis.tokens": "{p0} token", "analysis.cacheHit": "Cache terpakai {p0}",
  "analysis.cacheRead": "Baca cache", "analysis.cacheWrite": "Tulis cache", "analysis.cacheWriteLong": "Tulis cache (1 jam)",
  "analysis.input": "Masukan baru", "analysis.reasoning": "Penalaran", "analysis.promptTitle": "Isi prompt",
  "analysis.requestTitle": "Permintaan ini", "analysis.estimated": "Bagian-bagian ini perkiraan yang jumlahnya sama dengan prompt permintaan ini",
  "analysis.details": "Detail",
};

export const analysisTr: Words = {
  "analysis.partsTitle": "Harcama nereye gitti", "analysis.colPart": "Bölüm", "analysis.colTokens": "Token",
  "analysis.system": "Sistem istemi", "analysis.toolsBuiltin": "Yerleşik araç tanımları", "analysis.toolsConnected": "Bağlı araç tanımları",
  "analysis.skills": "Beceriler", "analysis.messages": "Konuşma", "analysis.toolResult": "Araç sonucu: {p0}",
  "analysis.harness": "CLI'nin kendisinin gönderdiği", "analysis.output": "Çıktı", "analysis.unknown": "Ayrıntılanmamış",
  "analysis.contextTitle": "Bağlam", "analysis.tokens": "{p0} token", "analysis.cacheHit": "Önbellek isabeti {p0}",
  "analysis.cacheRead": "Önbellek okuma", "analysis.cacheWrite": "Önbellek yazma", "analysis.cacheWriteLong": "Önbellek yazma (1 saat)",
  "analysis.input": "Yeni girdi", "analysis.reasoning": "Akıl yürütme", "analysis.promptTitle": "İstemin içeriği",
  "analysis.requestTitle": "Bu istek", "analysis.estimated": "Parçalar tahmindir ve toplamları bu isteğin istemine eşittir",
  "analysis.details": "Ayrıntılar",
};
