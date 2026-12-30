import { searchOnCommit } from "./composition";
import { DRAFT_EVENT, unsentWords } from "./composer-drafts";
import { createRoomsSection, openNewGroupChat } from "./group-chats";
import { t } from "./i18n";
import { createMessageSearch } from "./message-search";
import { litRows } from "./lit-row";
import { findsName } from "./find-match";
import { searchIconHTML, searchLabelHTML } from "./shortcuts";
import { lookAgain } from "./slime-eyes";
import { unreadMore } from "./unread-more";
import { movedGroup, movedMember } from "./member-order";
import { lightHTML, lightName, lightOf } from "./sidebar-light";
import { type MemberSection, chiefFirst, faceHTML, memberMatches, memberOf, memberSections, memberRole, orderedMembers, pinReplacements, plainLine, previewOf, primaryIdOf } from "./members";
import type { Member, MembersList } from "./types";
import { type ConfirmWords, confirmDelete } from "./member-dialogs";
import { closeMenu, closeMenuAndFocus, esc, ico, iconButton, openPopover } from "./ui";
import { shortcutText } from "./keys";

export interface ColumnView {
  list: MembersList | null;
  current: number;
  active?: boolean;
  previews: ReadonlyMap<number, string>;
  folded: ReadonlySet<number>;
  unfolded?: ReadonlySet<number>;
  fresh: ReadonlySet<number>;
}

const memberLight = (member: Member, v: Pick<ColumnView, "current" | "active">) =>
  lightOf(member, v.active !== false && member.id === v.current);

export function rowWords(member: Member, last: string | undefined): { text: string; kind: "" | "is-draft" | "is-wait"; question?: string } {
  const unsent = plainLine(unsentWords("member", member.id));
  if (unsent) return { text: t("members.draft", { p0: unsent }), kind: "is-draft" };
  const { text, waiting, question } = previewOf(member, last);
  return { text, kind: waiting ? "is-wait" : "", question };
}

function pinnedTileHTML(member: Member, v: ColumnView, top: boolean): string {
  const role = memberRole(member), words = rowWords(member, v.previews.get(member.id)), light = memberLight(member, v);
  const label = [member.name, role, light && lightName(light)].filter(Boolean).join(" · ");
  const question = words.question === undefined ? "" : ` data-question="${esc(words.question)}"`;
  return (
    `<div class="mb-item" data-member-item="${member.id}" draggable="true">` +
    `<button type="button" class="nav mb-row mb-tile${top ? " mb-chief" : ""}" data-member="${member.id}" aria-current="${v.active !== false && member.id === v.current}" data-k="member:${member.id}" data-line="${esc(words.text)}"${question} aria-label="${esc(label)}">` +
    faceHTML(member, 64, { moving: true }) + `<b>${esc(member.name)}</b>${lightHTML(light, true)}</button>` +
    iconButton("more", t("members.more", { p0: member.name }), ` data-member-more="${member.id}" aria-haspopup="menu" aria-expanded="false" data-k="member-more:${member.id}"`, "mb-more") +
    `</div>`
  );
}

export function memberRowHTML(member: Member, v: Pick<ColumnView, "current" | "active" | "previews" | "fresh"> & { list?: ColumnView["list"] }): string {
  const words = rowWords(member, v.previews.get(member.id));
  const dot = lightHTML(memberLight(member, v), words.kind === "is-wait");
  return (
    `<div class="mb-item${v.fresh.has(member.id) ? " is-new" : ""}" data-member-item="${member.id}" draggable="true">` +
    `<button type="button" class="nav mb-row" data-member="${member.id}" aria-current="${v.active !== false && member.id === v.current}" data-k="member:${member.id}">` +
    faceHTML(member, 40, { moving: true }) +
    `<span class="mb-row-main"><span class="mb-row-t"><b>${esc(member.name)}</b></span>` +
    (words.text ? `<span class="mb-row-p${words.kind && ` ${words.kind}`}">${esc(words.text)}</span>` : "") +
    `</span>${dot}</button>` +
    iconButton("more", t("members.more", { p0: member.name }), ` data-member-more="${member.id}" aria-haspopup="menu" aria-expanded="false" data-k="member-more:${member.id}"`, "mb-more") +
    `</div>`
  );
}

const UNGROUPED_SECTION = 0;

function sectionHTML(section: MemberSection, v: ColumnView, headed: boolean): string {
  const group = section.group;
  const id = group ? String(group.id) : "none";
  const name = group ? group.name : t("members.ungrouped");
  const key = group ? group.id : UNGROUPED_SECTION;
  const open = !(headed && v.folded.has(key));
  return (
    `<section class="mb-sec"${group ? ' draggable="true"' : ""} data-group="${id}" data-open="${open}">` +
    (headed ? `<div class="mb-ghead"><span class="mb-gname">${esc(name)}</span>` +
    (group
      ? `<span class="mb-gcount">${section.members.length}</span>` +
        iconButton("more", t("members.more", { p0: name }), ` data-group-more="${id}" aria-haspopup="menu" aria-expanded="false" data-k="group-more:${id}"`, "mb-more")
      : "") +
    iconButton("down", t("members.toggleGroup", { p0: name }), ` data-group-fold="${key}" aria-expanded="${open}" data-k="group-fold:${id}"`, "mb-fold") +
    `</div>` : "") +
    `<div class="mb-gbody"${open ? "" : " inert"}><div class="mb-gclip">${section.members.map((member) => memberRowHTML(member, v)).join("")}</div></div>` +
    `</section>`
  );
}

export const HIDDEN_SECTION = -1;

function hiddenSectionHTML(hidden: readonly Member[], v: ColumnView, rooms: readonly string[]): string {
  const open = v.unfolded?.has(HIDDEN_SECTION) === true, name = t("members.hiddenSection");
  return `<section class="mb-sec mb-hidden" data-group="hidden" data-open="${open}"${hidden.length || rooms.length ? "" : " data-empty"}>` +
    `<div class="mb-ghead"><span class="mb-gname">${esc(name)}</span><span class="mb-gcount">${hidden.length + rooms.length}</span>` +
    iconButton("down", t("members.toggleGroup", { p0: name }), ` data-group-fold="${HIDDEN_SECTION}" aria-expanded="${open}" data-k="group-fold:hidden"`, "mb-fold") +
    `</div><div class="mb-gbody"${open ? "" : " inert"}><div class="mb-gclip">${hidden.map((member) => memberRowHTML(member, v)).join("")}` +
    `<div class="mb-hidden-rooms" data-hidden-rooms data-k="hidden-rooms">${rooms.join("")}</div></div></div></section>`;
}

export function columnHTML(v: ColumnView, rooms: readonly string[] = []): string {
  const chiefId = primaryIdOf(v.list), all = chiefFirst(v.list?.members ?? [], chiefId), top = all.find(m => m.id === chiefId);
  const pinned = all.filter(m => m.pinned && (m.id === chiefId || !m.hidden));
  const sections = memberSections({ members: all.filter(m => !m.pinned), groups: v.list?.groups ?? [] }, "", chiefId);
  const chief = top ? memberRowHTML(top, v).replace('class="nav mb-row"', 'class="nav mb-row mb-chief"') : "";
  const hidden = all.filter(m => m.hidden && m.id !== chiefId);
  return (pinned.length ? `<div class="mb-pinned">${pinned.map(m => pinnedTileHTML(m, v, m.id === chiefId)).join("")}</div>` : "") + (top?.pinned ? "" : chief) + sections.map((section) => sectionHTML(section, v, section.group !== null || sections.length > 1)).join("") + hiddenSectionHTML(hidden, v, rooms);
}

export interface ColumnHost {
  openMessage?(member: number, conversation: number, turn: number): void;
  view(): Omit<ColumnView, "folded" | "unfolded">;
  select(id: number): void;
  newMember(groupId: number | null): void;
  newGroup(): void;
  newGroupChat?(): void;
  memberAction?(id: number, action: string): void;
  moveMember(id: number, groupId: number | null, anchor: HTMLElement): void;
  deleteMember(id: number): void;
  renameGroup(id: number): void;
  editSources(id: number): void;
  deleteGroup(id: number): void;
  dropMember?(id: number, groupId: number | null, beforeId?: number): Promise<void>;
  reorderGroup?(id: number, beforeId: number | null): Promise<void>;
}

export interface MemberColumn {
  readonly el: HTMLElement;
  draw(): void;
  reveal(id: number): void;
  openSearch(anchor: HTMLElement): void;
  menu(id: number, anchor: HTMLElement): void;
}

export interface ActionItem { disabled?: string | boolean; id: string; label: string; keys?: string; icon?: Parameters<typeof ico>[0]; submenu?: boolean; ask?: ConfirmWords; danger?: boolean }
export const SEP = "-";

export function openActions(anchor: HTMLElement, items: readonly (ActionItem | typeof SEP)[], onPick: (id: string, row: HTMLElement) => void,
  lead?: { html: string; onPick(value: string): void }, placement?: "below"): void {
  const el = openPopover(
    anchor,
    (lead?.html ?? "") + items
      .map(
        (item) => item === SEP ? `<div class="menu-sep" role="separator"></div>` :
          `<button type="button" role="menuitem"${item.danger ? ' class="danger"' : ""} tabindex="-1" data-pick="${esc(item.id)}"${item.disabled ? ' disabled aria-disabled="true"' : ""}${item.ask ? " data-confirm" : ""}${item.submenu ? ' aria-haspopup="menu" aria-expanded="false"' : ""}>` +
          `<span class="ck">${item.icon ? ico(item.icon) : ""}</span>` +
          (typeof item.disabled === "string" && item.disabled ? `<span class="mtd"><span class="mt">${esc(item.label)}</span><span class="mdesc">${esc(item.disabled)}</span></span>`
            : `<span class="mt">${esc(item.label)}</span>`) + (item.keys ? `<span class="mtrail">${esc(item.keys)}</span>` : "") + (item.submenu ? ico("right") : "") + "</button>",
      )
      .join(""),
    { className: "menu mb-menu", role: "menu", label: anchor.getAttribute("aria-label") ?? undefined, placement,
      navigation: { step: direction => direction === "forward" } },
  );
  el.addEventListener("click", (e) => {
    const led = lead && (e.target as Element).closest<HTMLElement>("[data-lead]");
    if (led) { closeMenuAndFocus(anchor); lead.onPick(led.dataset.lead ?? ""); return; }
    const pick = (e.target as Element).closest<HTMLElement>("[data-pick]");
    if (!pick || pick.hasAttribute("disabled")) return;
    const id = pick.dataset.pick ?? "";
    const words = items.find((item): item is ActionItem => item !== SEP && item.id === id)?.ask;
    if (pick.hasAttribute("data-confirm") && words) {
      closeMenuAndFocus(anchor);
      void confirmDelete("", { words }).then(yes => { if (yes) onPick(id, pick); });
      return;
    }
    if (!pick.hasAttribute("aria-haspopup")) {
      closeMenuAndFocus(anchor);
    }
    onPick(id, pick);
  });
  el.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
}

export function memberMenu(id: number, anchor: HTMLElement, host: Pick<ColumnHost, "view" | "moveMember" | "deleteMember" | "memberAction">): void {
  const list = host.view().list;
  const member = list?.members.find(m => m.id === id);
  if (!member || id === 0) return;
  const primary = primaryIdOf(list);
  const isPrimary = primary === id;
  const pin: ActionItem = { id: "pin", label: t(member.pinned ? "members.sideUnpin" : "members.sidePin"), icon: member.pinned ? "pinOff" : "pin" };
  const replace: ActionItem = { id: "primary", label: t("members.sideReplacePrimary"), icon: "swap" };
  const unread: ActionItem = { id: "unread", label: t("members.sideUnread"), icon: "mail" };
  const tail: (ActionItem | typeof SEP)[] = [
    SEP, { id: "edit", label: t("members.sideEdit"), icon: "pencil" },
    SEP, { id: "export-template", label: t("template.export"), icon: "download" },
    SEP, member?.hidden ? { id: "hide", label: t("members.sideUnhide"), icon: "eye" } : { id: "hide", label: t("members.sideHide"), icon: "eyeOff" },
  ];
  const remove: ActionItem = { id: "delete", label: t("members.sideDelete"), icon: "trash", danger: true };
  const tile = !!member?.pinned && !member.hidden;
  const swap: ActionItem = { id: "replace-pinned", label: t("members.sideReplacePrimary"), icon: "swap" };
  const items: (ActionItem | typeof SEP)[] = isPrimary ? [pin, unread, ...tail, remove, ...(orderedMembers(list).length > 1 ? [SEP, replace] as const : [])]
    : tile ? [pin, unread, ...tail, remove, ...(pinReplacements(list).length ? [SEP, swap] as const : [])]
      : [pin, { id: "move", label: t("members.moveTo"), icon: "folder", submenu: true }, unread, ...tail, remove];
  openActions(anchor, items, (pick, row) => {
    if (pick === "move") host.moveMember(id, null, row);
    else if (pick === "delete") host.deleteMember(id);
    else host.memberAction?.(id, pick);
  });
}

export function createMemberColumn(host: ColumnHost): MemberColumn {
  const el = document.createElement("aside");
  el.className = "mb-col";
  el.innerHTML =
    `<div class="mb-top" data-window-drag>${iconButton("search", t("chat.searchAll"), ' data-col="search" aria-haspopup="dialog"', "mb-tool")}` +
    `${iconButton("plus", t("members.add"), ' data-col="add" aria-haspopup="menu" aria-expanded="false"', "mb-tool")}</div>` +
    `<nav class="mb-scroll"><div class="mb-list"></div></nav>`;
  const searchButton = el.querySelector<HTMLElement>('[data-col="search"]')!;
  const addButton = el.querySelector<HTMLElement>('[data-col="add"]')!;
  const list = el.querySelector<HTMLElement>(".mb-list")!;
  const nav = el.querySelector<HTMLElement>(".mb-scroll")!;
  let hiddenRooms: string[] = [];
  const rooms = createRoomsSection(() => host.view().active !== false, {
    host: list,
    draw(rows) { hiddenRooms = rows; drawList(); },
  });
  nav.append(rooms);
  unreadMore(nav);
  const folded = new Set<number>();
  const unfolded = new Set<number>();
  try { for (const id of JSON.parse(localStorage.getItem("raphael.sidebar.folders") ?? "[]")) if (Number.isInteger(id) && id !== HIDDEN_SECTION) folded.add(id); } catch { }
  const search = createMessageSearch(list, {
    name: id => memberOf(host.view().list, id)?.name ?? "",
    face: id => {
      const member = memberOf(host.view().list, id);
      return member ? faceHTML(member, 34) : "";
    },
    open: (member, conversation, turn) => host.openMessage?.(member, conversation, turn),
  });
  window.addEventListener(DRAFT_EVENT, event => { if (/^member:/.test(String((event as CustomEvent).detail)) && el.isConnected) draw(); });

  function draw(): void {
    nav.setAttribute("aria-label", t("members.title"));
    addButton.setAttribute("aria-label", t("members.add"));
    addButton.title = t("members.add");
    searchButton.setAttribute("aria-label", t("chat.searchAll"));
    searchButton.title = t("chat.searchAll");
    for (const part of [el.querySelector(".mb-top")!, rooms]) part.dispatchEvent(new Event("sidebar-draw"));
    drawList();
  }

  function drawList(): void {
    const focusKey = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-k]");
    const key = focusKey && list.contains(focusKey) ? focusKey.dataset.k : undefined;
    search.draw("", columnHTML({ ...host.view(), folded, unfolded }, hiddenRooms));
    const focused = key ? list.querySelector<HTMLElement>(`[data-k="${CSS.escape(key)}"]`) : null;
    if (focused && focused !== document.activeElement) focused.focus({ preventScroll: true });
    lookAgain();
  }

  function toggleFold(id: number): boolean {
    if (id === HIDDEN_SECTION) {
      if (unfolded.has(id)) unfolded.delete(id);
      else unfolded.add(id);
      return unfolded.has(id);
    }
    if (folded.has(id)) folded.delete(id);
    else folded.add(id);
    try { localStorage.setItem("raphael.sidebar.folders", JSON.stringify([...folded])); } catch { }
    return !folded.has(id);
  }

  function reveal(id: number): void {
    const rowOf = (): HTMLElement | null => list.querySelector<HTMLElement>(`[data-member="${id}"]`);
    const fold = rowOf()?.closest<HTMLElement>('.mb-sec[data-open="false"]')?.querySelector<HTMLElement>(":scope > .mb-ghead [data-group-fold]");
    if (fold) { toggleFold(Number(fold.dataset.groupFold)); draw(); }
    const row = rowOf();
    if (!row) return;
    const box = row.getBoundingClientRect(), view = nav.getBoundingClientRect();
    if (!box.height || box.top >= view.top && box.bottom <= view.bottom) return;
    nav.scrollTop += box.top + box.height / 2 - (view.top + view.height / 2);
  }

  function groupMenu(id: number, anchor: HTMLElement): void {
    openActions(
      anchor,
      [
        { id: "rename", label: t("members.rename"), icon: "pencil" },
        { id: "sources", label: t("members.sources"), icon: "link" },
        { id: "delete", label: t("members.delete"), icon: "trash", danger: true },
      ],
      (pick) => {
        if (pick === "rename") host.renameGroup(id);
        else if (pick === "sources") host.editSources(id);
        else host.deleteGroup(id);
      },
    );
  }

  let suppressFold = false;
  el.addEventListener("pointerdown", () => { suppressFold = false; });
  addButton.addEventListener('click', () => {
      if (document.querySelector('.tour[data-step="team"]')) { host.newMember(null); return; }
      openActions(
        addButton,
        [
          { id: "member", label: t("members.newMember"), keys: shortcutText(["Primary", "N"]), icon: "plus" },
          { id: "group", label: t("members.newGroup"), icon: "folder" },
          ...(primaryIdOf(host.view().list) === null ? [] : [{ id: "group-chat", label: t("members.sideNewGroupChat"), icon: "chat" as const }]),
          { id: "member-store", label: t("store.title"), icon: "store" },
        ],
        pick => {
          if (pick === "member") host.newMember(null);
          else if (pick === "member-store") window.dispatchEvent(new Event("raphael:member-store"));
          else if (pick === "group") host.newGroup();
          else if (host.newGroupChat) host.newGroupChat();
          else void openNewGroupChat();
        },
        undefined, "below",
      );
  });
  el.addEventListener("click", (e) => {
    const target = e.target as Element;
    const more = target.closest<HTMLElement>("[data-member-more]");
    if (more) return memberMenu(Number(more.dataset.memberMore), more, host);
    const groupMore = target.closest<HTMLElement>("[data-group-more]");
    if (groupMore) return groupMenu(Number(groupMore.dataset.groupMore), groupMore);
    const heading = target.closest<HTMLElement>(".mb-ghead");
    const fold = heading?.querySelector<HTMLElement>("[data-group-fold]");
    if (fold) {
      if (suppressFold) { suppressFold = false; if (e.detail !== 0) return; }
      const open = toggleFold(Number(fold.dataset.groupFold));
      const section = fold.closest<HTMLElement>(".mb-sec")!;
      section.dataset.open = String(open);
      fold.setAttribute("aria-expanded", String(open));
      section.querySelector(".mb-gbody")?.toggleAttribute("inert", !open);
      return;
    }
    const row = target.closest<HTMLElement>("[data-member]");
    if (row) host.select(Number(row.dataset.member));
  });

  searchButton.addEventListener("click", () => openSearch(searchButton));

  let drag: { kind: "member" | "group"; id: number; source: HTMLElement } | null = null;
  let landing: { group: HTMLElement; before: number | null; lineY: number } | null = null;
  const line = document.createElement("div");
  line.className = "mb-drop-line";
  line.hidden = true;
  line.setAttribute("aria-hidden", "true");
  const blank = typeof Image === "undefined" ? null : Object.assign(new Image(), { src: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" });
  const showLine = (y: number, box: DOMRect): void => {
    if (!line.isConnected) el.append(line);
    Object.assign(line.style, { top: `${Math.round(y - 1)}px`, left: `${Math.round(box.left + 8)}px`, width: `${Math.round(box.width - 16)}px` });
    line.hidden = false;
  };
  const clearDrop = (): void => { line.hidden = true; landing = null; };
  function landingAt(target: Element, y: number): { group: HTMLElement; before: number | null; lineY: number; box: DOMRect } | null {
    const next = candidateAt(target, y), list = host.view().list;
    if (!next || !drag || !list) return null;
    const moved = drag.kind === "member"
      ? movedMember(list, drag.id, next.group.dataset.group === "none" ? null : Number(next.group.dataset.group), next.before ?? undefined)
      : movedGroup(list, drag.id, next.before);
    return moved ? next : null;
  }
  function candidateAt(target: Element, y: number): { group: HTMLElement; before: number | null; lineY: number; box: DOMRect } | null {
    if (!drag) return null;
    if (drag.kind === "member") {
      const group = target.closest<HTMLElement>(".mb-sec[data-group]:not(.mb-hidden)");
      if (!group) return null;
      const rows = [...group.querySelectorAll<HTMLElement>("[data-member-item]")].filter(row => Number(row.dataset.memberItem) !== drag!.id && row.getBoundingClientRect().height > 0);
      const box = group.getBoundingClientRect();
      for (const row of rows) {
        const r = row.getBoundingClientRect();
        if (y < r.top + r.height / 2) return { group, before: Number(row.dataset.memberItem), lineY: r.top, box };
      }
      const last = rows[rows.length - 1]?.getBoundingClientRect();
      return { group, before: null, lineY: last ? last.bottom : (group.querySelector(".mb-gh")?.getBoundingClientRect().bottom ?? box.top), box };
    }
    const groups = [...el.querySelectorAll<HTMLElement>('.mb-sec[data-group]:not([data-group="none"])')].filter(g => Number(g.dataset.group) !== drag!.id);
    if (!groups.length || !target.closest(".mb-sec[data-group]")) return null;
    for (const group of groups) {
      const r = group.getBoundingClientRect();
      if (y < r.top + r.height / 2) return { group, before: Number(group.dataset.group), lineY: r.top, box: r };
    }
    const last = groups[groups.length - 1];
    const r = last.getBoundingClientRect();
    return { group: last, before: null, lineY: r.bottom, box: r };
  }
  el.addEventListener("dragstart", event => {
    const target = event.target as Element;
    const item = target.closest<HTMLElement>("[data-member-item]");
    const group = target.closest<HTMLElement>(".mb-sec[data-group]");
    drag = item && Number(item.dataset.memberItem) ? { kind: "member", id: Number(item.dataset.memberItem), source: item } : group && group.dataset.group !== "none" ? { kind: "group", id: Number(group.dataset.group), source: group } : null;
    if (!drag) { event.preventDefault(); return; }
    suppressFold = true;
    event.stopPropagation(); event.dataTransfer?.setData(`application/x-raphael-${drag.kind}`, String(drag.id));
    if (event.dataTransfer) { event.dataTransfer.effectAllowed = "move"; if (blank) event.dataTransfer.setDragImage(blank, 0, 0); }
    drag.source.classList.add("is-dragged");
  });
  el.addEventListener("dragover", event => {
    const next = landingAt(event.target as Element, event.clientY);
    if (!next) { clearDrop(); return; }
    event.preventDefault();
    if (landing && !line.hidden && landing.group === next.group && landing.before === next.before && landing.lineY === next.lineY) return;
    landing = { group: next.group, before: next.before, lineY: next.lineY };
    showLine(next.lineY, next.box);
  });
  const endDrag = (): void => { drag?.source.classList.remove("is-dragged"); drag = null; clearDrop(); };
  el.addEventListener("dragend", endDrag);
  el.addEventListener("drop", event => {
    const computed = landingAt(event.target as Element, event.clientY);
    const moving = drag, at = landing ?? (computed && { group: computed.group, before: computed.before });
    endDrag();
    if (!moving || !at) return;
    event.preventDefault();
    if (moving.kind === "member") void host.dropMember?.(moving.id, at.group.dataset.group === "none" ? null : Number(at.group.dataset.group), at.before ?? undefined);
    else if (at.before !== moving.id) void host.reorderGroup?.(moving.id, at.before);
  });

  function searchRowsHTML(words: string): string {
    const view = host.view();
    const members = chiefFirst(view.list?.members ?? [], primaryIdOf(view.list)).filter(m => !m.hidden && memberMatches(m, words));
    return members.length ? searchLabelHTML(t("chat.members")) + members.map(m => `<button type="button" class="nav side-search-row" data-member="${m.id}">${faceHTML(m, 32)}` +
      `<span class="side-search-main"><b>${esc(m.name)}</b><span>${esc(previewOf(m, view.previews.get(m.id)).text)}</span></span></button>`).join("") : "";
  }

  function searchNewHTML(words: string): string {
    const label = t("members.newMember");
    return words.trim() && !findsName([label], words) ? "" : searchLabelHTML(t("completion.commands")) +
      `<button type="button" class="nav side-search-row" data-search-new>${searchIconHTML("plus")}<span class="side-search-main"><b>${esc(label)}</b></span></button>`;
  }

  function openSearch(anchor: HTMLElement): void {
    if (document.querySelector(".side-search")) { closeMenu(); return; }
    const panel = openPopover(anchor,
      `<label class="side-search-field">${ico("search")}<input type="search" class="side-search-input" autocomplete="off" spellcheck="false"></label>` +
      `<div class="side-search-rows"></div>`,
      {
        className: "menu side-search", role: "dialog", label: t("chat.searchAll"),
        placement: "middle",
        onKey: event => lit.key(event),
      });
    const input = panel.querySelector<HTMLInputElement>("input")!;
    input.placeholder = t("chat.searchAll"); input.setAttribute("aria-label", t("chat.searchAll"));
    const rows = panel.querySelector<HTMLElement>(".side-search-rows")!;
    const leave = (): void => closeMenu();
    const lit = litRows(rows);
    const lookup = createMessageSearch(rows, {
      name: id => memberOf(host.view().list, id)?.name ?? "",
      face: id => {
        const member = memberOf(host.view().list, id);
        return member ? faceHTML(member, 32) : "";
      },
      open: (member, conversation, turn) => { leave(); host.openMessage?.(member, conversation, turn); },
      drawn: query => lit.drawn(query),
    });
    const redraw = (): void => lookup.draw(input.value, searchRowsHTML(input.value), searchNewHTML(input.value));
    searchOnCommit(input, redraw);
    panel.addEventListener("click", event => {
      const target = event.target as Element;
      if (target.closest("[data-search-new]")) { leave(); host.newMember(null); return; }
      const member = target.closest<HTMLElement>("[data-member]")?.dataset.member;
      if (member !== undefined) { leave(); host.select(Number(member)); }
    });
    redraw(); input.focus();
  }
  return { el, draw, reveal, openSearch, menu: (id, anchor) => memberMenu(id, anchor, host) };
}
