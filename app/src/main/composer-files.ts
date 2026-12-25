import { ATTACH_MAX, TOTAL_MAX_BYTES, attachmentLimit, attachRefusal, fileMime } from "./attachments";
import { getLocale, t } from "./i18n";
import { toaster } from "./ui";

const counted = (names: string[]): string => names.length === 1 ? names[0] : `${names[0]} (+${names.length - 1})`;

export function chooseFiles(list: readonly File[], current: readonly { data: string; size?: number }[], composer: HTMLElement) {
  const accepted: { file: File; name: string; mime: string; failed(): void }[] = [];
  const oversized = new Map<number, string[]>(), failures: string[] = [];
  let total = current.reduce((sum, item) => sum + (item.size ?? item.data.length * 0.75), 0);
  let overTotal = false;
  for (const [index, file] of list.entries()) {
    const mime = fileMime(file), name = file.name.trim() || `image.${mime.slice(mime.indexOf("/") + 1)}`;
    const refusal = attachRefusal(current.length + accepted.length, mime, file.size, total);
    if (refusal === "count") { toaster.info(t("agent.attachTooMany", { p0: ATTACH_MAX }), composer); break; }
    if (refusal === "total") { overTotal = true; continue; }
    if (refusal === "size") {
      const limit = attachmentLimit(mime);
      const names = oversized.get(limit) ?? [];
      names.push(name);
      oversized.set(limit, names);
      continue;
    }
    if (refusal === "empty") { failures[index] = name; continue; }
    total += file.size;
    accepted.push({ file, name, mime, failed() { failures[index] = name; } });
  }
  if (overTotal) toaster.info(t("agent.attachTotal", { p0: TOTAL_MAX_BYTES / 1024 / 1024 }), composer);
  for (const [limit, names] of oversized) toaster.info(t("agent.attachTooBig", { p0: counted(names), p1: limit / 1024 / 1024 }), composer);
  const report = (): void => {
    const unreadable = failures.filter(Boolean);
    if (!unreadable.length) return;
    const names = unreadable.length === 2 ? () => new Intl.ListFormat(getLocale()).format(unreadable) : counted(unreadable);
    toaster.info(t("agent.attachUnreadable", { p0: names }), composer);
  };
  if (!accepted.length) report();
  return { accepted, report };
}
