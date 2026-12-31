import { getVersion } from "@tauri-apps/api/app";
import { formatTime } from "./format";
import { t } from "./i18n";
import type { MessageKey } from "./i18n/zh-TW";
import { openDialog } from "./member-dialogs";
import { paintOwnerBubble } from "./owner-bubble";
import { slimeColorOf } from "./slime";
import { esc, ico, type IconName } from "./ui";
import "./whats-new.css";

export interface News {
  version: string;
  picture?: () => string;
  items?: readonly { icon: IconName; title: MessageKey; text: MessageKey }[];
  fixes?: readonly MessageKey[];
}

export const NEWS: readonly News[] = [{
  version: "3.3.3",
  fixes: ["news.fixGlide"],
}, {
  version: "3.3.2",
  fixes: ["news.fixFingers", "news.fixSmooth"],
}, {
  version: "3.3.1",
  items: [
    { icon: "reply", title: "news.reply", text: "news.replyText" },
    { icon: "clock", title: "news.days", text: "news.daysText" },
    { icon: "chat", title: "news.unread", text: "news.unreadText" },
  ],
}, {
  version: "3.3.0",
  picture: timesPicture,
  items: [
    { icon: "clock", title: "news.times", text: "news.timesText" },
    { icon: "mic", title: "news.corner", text: "news.cornerText" },
    { icon: "sideChat", title: "news.side", text: "news.sideText" },
    { icon: "monitor", title: "news.here", text: "news.hereText" },
  ],
}];

const SEEN_KEY = "raphael.news.seen", MOST = 5;
const PICTURE_COLOR = slimeColorOf({ id: 1, avatar: "slime:purple-plain" });

function newer(a: string, b: string): boolean {
  const [left, right] = [a, b].map(version => version.split("-")[0]!.split(".").map(Number));
  const at = left!.findIndex((part, i) => part !== right![i]);
  return at >= 0 && left![at]! > right![at]!;
}

export function unseenNews(seen: string | null, version: string, all: readonly News[] = NEWS): readonly News[] {
  const out = all.filter(news => !newer(news.version, version)).sort((a, b) => newer(a.version, b.version) ? -1 : 1);
  const missed = seen === null ? out : out.filter(news => newer(news.version, seen));
  const features = missed.filter(news => news.items), told = features.length ? features : missed;
  return seen === null ? told.slice(0, 1) : told;
}

function timesPicture(): string {
  const lines = [["me", "news.pictureAsk", 38], ["it", "news.pictureAnswer", 41], ["me", "news.pictureMore", 44]] as const;
  return `<div class="nw-pic" aria-hidden="true"><div class="nw-lines">${lines.map(([who, words, minute]) =>
    `<div class="nw-line"><span class="nw-${who}">${esc(t(words))}</span><span class="nw-time">${esc(formatTime(new Date(2026, 0, 1, 14, minute).getTime()))}</span></div>`).join("")}</div><i class="nw-touch"></i></div>`;
}

export function openNews(news: readonly News[], onClose: () => void): void {
  const picture = news.find(entry => entry.picture)?.picture;
  const items = news.flatMap(entry => entry.items ?? []).slice(0, MOST), fixes = news.flatMap(entry => entry.fixes ?? []).slice(0, MOST);
  const dialog = openDialog({
    title: t(items.length ? "news.title" : "news.fixes", { p0: news[0]!.version }),
    cls: "nw-dialog",
    describedByBody: true,
    body: items.length ? `${picture?.() ?? ""}<ul class="nw-list">${items.map(item =>
      `<li>${ico(item.icon)}<div><b>${esc(t(item.title))}</b><p>${esc(t(item.text))}</p></div></li>`).join("")}</ul>`
      : `<ul class="nw-fixes">${fixes.map(fix => `<li>${esc(t(fix))}</li>`).join("")}</ul>`,
    actions: { primary: { label: t("learnHint.dismiss"), attrs: ' data-dlg="close"' } },
    onAct() {},
    onClose,
  });
  const drawn = dialog.el.querySelector<HTMLElement>(".nw-pic");
  if (drawn) paintOwnerBubble(drawn, PICTURE_COLOR);
}

const remember = (version: string): void => { try { localStorage.setItem(SEEN_KEY, version); } catch { } };

export async function tellNews(firstRun: boolean): Promise<void> {
  const version = await getVersion();
  if (firstRun) { remember(version); return; }
  let seen: string | null;
  try { seen = localStorage.getItem(SEEN_KEY); } catch { return; }
  const news = unseenNews(seen, version);
  if (news.length) openNews(news, () => remember(version));
  else remember(version);
}
