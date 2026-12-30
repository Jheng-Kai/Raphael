import * as api from "./api";
import { chipSteps } from "./chip-scroll";
import { dayNumber } from "./format";
import { t } from "./i18n";
import { spinnerHTML } from "./loading";
import { esc, ico, tabs, type IconName } from "./ui";

export type LibraryKind = "document" | "page" | "image" | "video" | "audio" | "archive" | "file" | "link";
export interface LibraryItem {
  id: string;
  title: string;
  name?: string;
  kind: LibraryKind;
  mime?: string;
  at_ms: number;
  day: string;
  turn_id?: number | null;
  conversation_id?: number | null;
  attachment_id?: string;
  url?: string;
}
export interface PanelWork { files: LibraryItem[]; has_more: boolean }
export const LIBRARY_LIMIT = 100;
export const readPanelWork = (member: number, limit = LIBRARY_LIMIT): Promise<PanelWork> => api.core("members.library", { member_id: member, limit });

const ICONS: Record<LibraryKind, IconName> = { document: "fileText", page: "report", image: "image", video: "play", audio: "voice", archive: "fileArchive", file: "file", link: "link" };

function markHTML(item: LibraryItem): string {
  if (item.kind === "image" && item.attachment_id) return `<span class="lib-icon lib-thumb" data-kind="image"><img data-attachment="${esc(item.attachment_id)}" alt=""></span>`;
  return `<span class="lib-icon" data-kind="${item.kind}">${ico(ICONS[item.kind] ?? "file")}</span>`;
}

function rowHTML(item: LibraryItem, member?: number): string {
  const saved = item.attachment_id && item.kind !== "image" ? ` data-act="attachment-open" data-id="${esc(item.attachment_id)}"`
    : member !== undefined && !item.attachment_id && item.kind !== "link" && item.kind !== "page" ? ` data-library-member="${member}"` : "";
  return `<button type="button" class="btn lib-row" data-panel-file="${esc(item.id)}"${saved}>${markHTML(item)}<span class="lib-title">${esc(item.title)}</span></button>`;
}

export type LibraryFilter = "all" | "pages" | "media" | "files";
const FILTERS: readonly LibraryFilter[] = ["all", "pages", "media", "files"];
const FILTER_OF: Record<LibraryKind, Exclude<LibraryFilter, "all"> | null> = {
  page: "pages", image: "media", video: "media", audio: "media", document: "files", archive: "files", file: "files", link: null,
};
const FILTER_KEYS = { all: "members.libraryAll", pages: "members.libraryPages", media: "members.libraryMedia", files: "members.libraryFiles" } as const;
const EMPTY_KEYS = { all: "members.panelNoFiles", pages: "members.libraryNoPages", media: "members.libraryNoMedia", files: "members.libraryNoFiles" } as const;

const GROUPS = [
  { id: "today", label: () => t("format.001") },
  { id: "yesterday", label: () => t("format.002") },
  { id: "week", label: () => t("members.libraryWeek") },
  { id: "older", label: () => t("members.libraryOlder") },
] as const;
function groupOf(at: number, now: number): (typeof GROUPS)[number]["id"] {
  const days = dayNumber(now) - dayNumber(at);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : days < 7 ? "week" : "older";
}

export function panelLibraryHTML(work: PanelWork | null, failed: boolean, now = Date.now(), filter: LibraryFilter = "all", member?: number): string {
  const all = (work?.files ?? []).filter(item => FILTER_OF[item.kind] !== null);
  const shown = FILTERS.includes(filter) ? filter : "all";
  const files = (shown === "all" ? all : all.filter(item => FILTER_OF[item.kind] === shown)).sort((a, b) => b.at_ms - a.at_ms);
  const bar = `<div class="lib-filters" data-chip-row>${tabs(FILTERS.map(id => ({ id, label: t(FILTER_KEYS[id]), attrs: ` data-lib-filter="${id}"` })), shown, { label: t("members.panelTab.library"), kind: "filter", attrs: " data-chip-scroll" })}${chipSteps()}</div>`;
  if (!work && !failed) return bar + `<div class="mb-card mb-card-wait">${spinnerHTML()}</div>`;
  if (!files.length) return bar + `<p class="mb-card mp-empty">${esc(t(failed ? "members.panelReadFailed" : EMPTY_KEYS[shown]))}</p>`;
  return bar + GROUPS.map(group => {
    const items = files.filter(item => groupOf(item.at_ms, now) === group.id);
    return items.length ? `<section class="lib-group" data-group="${group.id}"><div class="mb-dh">${esc(group.label())}</div><div class="lib-card mb-card">${items.map(item => rowHTML(item, member)).join("")}</div></section>` : "";
  }).join("");
}
