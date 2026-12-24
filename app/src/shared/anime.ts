const CJK_PREFIX = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const TRAILING_STOP = /[。.]+$/u;

export const PREFIXES = [
  "答", "告", "否", "了", "問", "解", "问", "Answer", "Notice", "Negative", "Understood", "Question",
  "답변", "알림", "거절", "확인", "질문", "Respuesta", "Aviso", "No", "Entendido", "Pregunta",
  "Réponse", "Avis", "Non", "Compris", "Antwort", "Hinweis", "Nein", "Verstanden", "Frage",
  "Resposta", "Não", "Pergunta", "Risposta", "Avviso", "Capito", "Domanda",
  "Ответ", "Уведомление", "Нет", "Понятно", "Вопрос", "Trả lời", "Thông báo", "Không", "Đã hiểu", "Câu hỏi",
  "คำตอบ", "แจ้งให้ทราบ", "ไม่", "เข้าใจแล้ว", "คำถาม", "Jawaban", "Pemberitahuan", "Tidak", "Dipahami", "Pertanyaan",
  "Yanıt", "Bildirim", "Hayır", "Anlaşıldı", "Soru",
] as const;
const OPENING = new RegExp(`^《(?:${PREFIXES.join("|")})[。.：:]\\s*`, "iu");

export function plainReplies(texts: readonly string[]): string[] {
  const plain = texts.map(replyBody);
  let open = -1;
  const closed = (end: number): boolean => {
    let depth = 1, at = open;
    for (; at < end; at++) if ((depth += plain[at].split("《").length - plain[at].split("》").length) <= 0) break;
    if (!plain[at].trimEnd().endsWith("》")) return depth <= 0;
    plain[at] = plain[at].trimEnd().slice(0, -1);
    return true;
  };
  plain.forEach((text, index) => {
    const opening = OPENING.exec(text.trimStart());
    if (!opening || (open >= 0 && !closed(index - 1))) return;
    open = index;
    plain[index] = text.trimStart().slice(opening[0].length);
  });
  if (open >= 0) closed(texts.length - 1);
  return plain.map((text, index) => OPENING.test(texts[index].trimStart()) && text !== texts[index] ? replyBody(text) : text);
}

export function replyBody(text: string): string {
  return replyMessages(text).join("\n\n");
}

const replyBreaks = (words: string): string => words.replace(/([.!?。！？…])([)）]?)nn(?=\d|[-+*][ \t])/gu, "$1$2\n");
const jsonString = /"(?:[^"\\]|\\[\s\S])*"/;
const replyTokens = new RegExp(jsonString.source + "|[{}\\[\\]]", "g");
const arrayString = new RegExp("\\s*(" + jsonString.source + ")\\s*,?", "y");
const fieldColon = /\s*:\s*/y;

function decodeReplyString(token: string): string {
  try { return JSON.parse(token); } catch {
    return token.slice(1, -1).replace(/\\(?:["\\/bfnrt]|u[\da-fA-F]{4})|\\[\s\S]/g, escape => {
      try { return JSON.parse('"' + escape + '"'); } catch { return escape; }
    });
  }
}

function brokenReply(body: string): string[] | null {
  const text = body.trimStart();
  if (!text.startsWith("{")) return null;
  const fields = new Map<string, string>();
  let depth = 1, key = "", start = 0, end = text.length;
  for (const token of text.matchAll(replyTokens)) {
    const mark = token[0];
    if (token.index === 0) continue;
    if (depth === 1) {
      if (mark === "}") { end = token.index; break; }
      fieldColon.lastIndex = token.index + mark.length;
      if (mark.startsWith('"') && fieldColon.test(text)) {
        if (key === "text" || key === "messages") fields.set(key, text.slice(start, token.index));
        key = mark.slice(1, -1);
        start = fieldColon.lastIndex;
      }
    }
    if (mark === "{" || mark === "[") depth++;
    else if (mark === "}" || mark === "]") depth = Math.max(1, depth - 1);
  }
  if (end < text.length && /[^\s,}\]]/.test(text.slice(end + 1))) return null;
  if (key === "text" || key === "messages") fields.set(key, text.slice(start, end));
  if (!fields.size) return null;

  const quoted = (raw: string): string => {
    const match = jsonString.exec(raw);
    return match?.index === 0 ? decodeReplyString(match[0]) : "";
  };
  const rawText = fields.get("text") ?? "", rawMessages = fields.get("messages") ?? "";
  const words = quoted(rawText), messages = [quoted(rawMessages)];
  if (rawMessages.startsWith("[")) {
    arrayString.lastIndex = 1;
    let match: RegExpExecArray | null;
    while ((match = arrayString.exec(rawMessages))) messages.push(decodeReplyString(match[1]));
  }
  const readable = messages.filter(part => part.trim());
  if (readable.length && (!words.trim() || readable.some(part => /[\r\n]/.test(part)))) return readable.map(replyBreaks);
  if (words.trim()) return [replyBreaks(words)];

  console.warn("Malformed reply envelope needed plain-text fallback", { chars: text.length });
  const strip = (raw: string) => raw.replace(/^[\s{}[\]",:]+|[\s{}[\]",:]+$/g, "");
  const fallback = strip(rawText) || strip(rawMessages);
  return fallback ? [replyBreaks(decodeReplyString('"' + fallback + '"'))] : [];
}

export function replyMessages(text: string): string[] {
  let body = text;
  for (let depth = 0; depth < 4; depth++) {
    try {
      const value = JSON.parse(body);
      if (!value || Array.isArray(value) || typeof value !== "object" || "type" in value || !("text" in value || "messages" in value)) return [body];
      const messages = Array.isArray(value.messages) ? value.messages.filter((item: unknown) => typeof item === "string" && item.trim()) : [];
      if (messages.length) return messages.map(replyBreaks);
      const words = typeof value.text === "string" ? value.text : "";
      if (typeof value.messages === "string" && value.messages.trim() && (!words.trim() || /[\r\n]/.test(value.messages))) return [replyBreaks(value.messages)];
      body = replyBreaks(words);
    } catch { return brokenReply(body) ?? [body]; }
  }
  return [];
}

export function replyLine(prefix: string, text: string): string {
  const head = prefix.trim().replace(TRAILING_STOP, "");
  const body = text.trim();
  if (head === "") return `《${body}》`;
  const cjk = CJK_PREFIX.test(head);
  if (body === "") return `《${head}${cjk ? "。" : "."}》`;
  return `《${head}${cjk ? "。" : ". "}${body}》`;
}

export const userLine = (text: string): string => `「${text.trim()}」`;
