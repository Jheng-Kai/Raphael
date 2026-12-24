import { plainMemberLinks } from "../shared/member-links";
import * as api from "./api";
import { t } from "./i18n";
import { relativeTime } from "./conversation-list";
import { esc, patchHTML } from "./ui";
import { searchLabelHTML } from "./shortcuts";
import { describeError } from "./format";
import { publicEventText } from "./public-event";

interface Hit {
  id: number; member_id: number; conversation_id: number; conversation_title: string;
  question: string; text: string; created_at_ms: number; messages?: {kind: string; text: string}[];
}

function snippet(hit: Hit, query: string): string {
  const text = [hit.question, hit.text, ...(hit.messages ?? []).filter(message => message.kind === "reply" || message.kind === "event").map(publicEventText)].map(plainMemberLinks).find(text => text.toLocaleLowerCase().includes(query.toLocaleLowerCase())) ?? hit.question;
  const index = text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  const start = Math.max(0, index - 24), end = Math.min(text.length, Math.max(index, start) + query.length + 65);
  if (index < 0) return esc(text.slice(0, 100));
  return (start ? "…" : "") + esc(text.slice(start, index)) + `<mark>${esc(text.slice(index, index + query.length))}</mark>` + esc(text.slice(index + query.length, end)) + (end < text.length ? "…" : "");
}

export function createMessageSearch(host: HTMLElement, options: { face(member: number): string; name(member: number): string; open(member: number, conversation: number, turn: number): void; drawn?(query: string): void }): { draw(query: string, rowsHTML: string, lastHTML?: string): void } {
  let query = "", rows = "", last = "", hits: Hit[] = [], error = "", waiting = false, epoch = 0, drawnRows = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hitHTML = (hit: Hit): string =>
    `<button type="button" class="nav side-search-row" data-message-result="${hit.id}">${options.face(hit.member_id)}` +
    `<span class="side-search-main"><b>${snippet(hit, query)}</b><span>${esc([options.name(hit.member_id), relativeTime(hit.created_at_ms)].filter(Boolean).join(" · "))}</span></span></button>`;
  let afterRows: Element | null = null;
  function render(late = false): void {
    if (!query) {
      const plain = (rows + last).replace(/--slime-(?:delay|since):-?[\d.]+ms;?| data-slime-mounted="[\d.]+"/g, "");
      if (plain !== drawnRows) { drawnRows = plain; patchHTML(host, rows + last); }
      return;
    }
    drawnRows = "";
    const found = error ? `<p class="mb-none">${esc(error)}</p>` : hits.length ? searchLabelHTML(t("chat.messages")) + hits.map(hitHTML).join("") : "";
    const result = found || (!rows && !last && !waiting ? `<p class="mb-none">${esc(t("chat.findEmpty"))}</p>` : "");
    if (!late) {
      host.innerHTML = rows;
      const count = host.childElementCount;
      if (last) host.insertAdjacentHTML("beforeend", last);
      afterRows = host.children.item(count);
    }
    if (result) {
      if (afterRows) afterRows.insertAdjacentHTML("beforebegin", result);
      else host.insertAdjacentHTML("beforeend", result);
      if (late && host.contains(document.activeElement)) document.activeElement?.scrollIntoView?.({ block: "nearest" });
    }
  }
  const show = (late = false): void => { render(late); options.drawn?.(query); };
  host.addEventListener("click", event => {
    const id = (event.target as Element).closest<HTMLElement>("[data-message-result]")?.dataset.messageResult;
    const hit = hits.find(hit => String(hit.id) === id);
    if (hit) options.open(hit.member_id, hit.conversation_id, hit.id);
  });
  return { draw(next, html, lastHTML = "") {
    rows = html; last = lastHTML;
    const changed = next.trim() !== query;
    query = next.trim();
    if (changed) {
      const mine = ++epoch;
      clearTimeout(timer); hits = []; error = ""; waiting = !!query;
      if (query) timer = setTimeout(() => {
        void api.core<{ turns: Hit[] }>("messages.search", { query }).then(result => {
          if (mine === epoch) { hits = result.turns; waiting = false; show(true); }
        }).catch(reason => { if (mine === epoch) { error = describeError(reason); waiting = false; show(true); } });
      }, 200);
    }
    show();
  } };
}
