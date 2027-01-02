import { bindNavLayer } from "./nav-layers";
import * as api from "./api";
import { settleAsks } from "./chat-ask";
import { shortcut, openCommandPalette, searchIconHTML, type Command } from "./shortcuts";
import { eventRead } from './event-read';
import { describeError, isMemberChanged } from "./format";
import { currentRoomId, openNewGroupChat, openRoomsMenu } from "./group-chats";
import { getLocale, onLocaleChange, t } from "./i18n";
import type { MentionField } from "./mention-field";
import type { MentionTarget } from "./mention-text";
import { bindComposerMentions, mentionTargets } from "./team-mentions";
import { createMemberActions } from "./member-actions";
import { createMemberColumn } from "./member-column";
import type { SideActions } from "./side-chat";
import { createDetails, type DetailsTab } from "./member-details";
import { PANEL_SLIDE_MS, panelSlide } from "./panel-slide";
import { createMemberSettings, type MemberSettings } from "./member-settings";
import { mountEdge } from "./edge-drag";
import { panesFor } from "./pane-widths";
import {
  askGroupName,
  confirmAsk,
  confirmDelete,
  editSources,
  offerRoutine,
} from "./member-dialogs";
import { openMemberCreator } from "./member-creator";
import { openMemberStore } from "./member-store";
import { previewTemplateFile } from "./member-templates";
import { movedGroup, movedMember, placedAs, withoutPlaces } from "./member-order";
import { RAPHAEL_ID, fallbackMemberId, faceHTML, firstUnreadTurn, isMemberNameTaken, memberOf, orderedMembers, memberRole, raphaelOf, stableMember, unreadThreads } from "./members";
import { memberColor, nameAccent } from "./owner-bubble";
import { partyName } from "./exchange-line";
import type { PeopleLook } from "./peer-chat";
import { followSlimeRoster, setSlimeState } from "./slime";
import { lightClass, lightName, lightOf, strongest } from "./sidebar-light";
import type { AppContext, MainEvent, Member, MemberGroup, MemberPatch, MembersList, MessageQuote, NewMember, TrayAction } from "./types";
import type { ContextRequest } from "./usage-analytics-types";
import { type Choice, closeMenu, esc, ico, leave, openMenu, patchHTML, toaster } from "./ui";
import { shortcutText } from "./keys";

const PANEL_CLOSE = 240;
export const DETAILS_COLUMN_MIN_PX = 1440;
const REFRESH_DELAY_MS = 300;

export interface MembersHost extends SideActions {
  onOpenConversation?(member: number, conversation: number, turn?: number): void;
  onOpenPage?(member: number, page: { id: string; title: string; conversation?: number; turn?: number }): void;
  conversationOf?(member: number): number | undefined;
  conversationShown?(): boolean;
  app: AppContext;
  onSelect(id: number, sameThread?: boolean): void;
  onUpdate?(): void;
  onReadThread?(member: Member): void;
  onOpenThread?(): void;
  visible(): boolean;
  focusHeader?(): void;
  onDetailsChange?(open: boolean): void;
  context?(): ContextRequest | null | undefined;
}

export interface MembersShell extends PeopleLook {
  readonly column: HTMLElement;
  command(id: TrayAction): void;
  readonly details: HTMLElement;
  readonly settings: MemberSettings;
  openSettings(): void;
  closeSettings(): void;
  foldForPage(): void;
  unfoldAfterPage(): void;
  computer(): void;
  readonly picker: HTMLElement;
  readonly pill: HTMLElement;
  current(): number;
  roster(): readonly Member[];
  colorOf(id: number): string;
  member(): Member;
  groups(): readonly MemberGroup[];
  bindMentions(input: HTMLTextAreaElement): () => void;
  mentionTargets(): readonly MentionTarget[];
  select(id: number, keepDetailsTab?: boolean): void;
  readCurrent(): void;
  load(): Promise<void>;
  update(id: number, patch: MemberPatch, origin?: HTMLElement): Promise<boolean>;
  loaded(): boolean;
  ready(): Promise<void>;
  show(): void;
  changed(delay?: number): void;
  follow(event: MainEvent): void;
  refreshRoutines(memberId: number): void;
  detailsOpen(): boolean;
  setDetails(open: boolean, overview?: boolean): void;
  sideChat(question?: string, quote?: MessageQuote, chat?: string): void;
  syncSideChats(): void;
  refreshContext(): void;
  hide(): void;
}

export function createMembers(host: MembersHost): MembersShell {
  let list: MembersList | null = null;
  const fields = new Set<MentionField>();
  let current = RAPHAEL_ID;
  const previews = new Map<number, string>();
  let known: Set<number> | null = null;
  let fresh = new Set<number>();
  let loads = 0;
  let listJSON = "";
  let stableJSON = "";
  let viewing: number | null | undefined;
  let viewingConversation: number | null | undefined;
  let refreshDue = 0;
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let panelOwned = false;
  let open = typeof innerWidth === "number" ? innerWidth >= DETAILS_COLUMN_MIN_PX : true;
  let panelBeforePage: { member: number; open: boolean; owned: boolean; tab: DetailsTab; top: number } | null = null;
  let stopLeaving: (() => void) | null = null;
  let panelFor: number | null = null;
  let saving = 0;
  let saved: Promise<unknown> = Promise.resolve();
  let rosterRead = (): void => {};
  const rosterReady = new Promise<void>(resolve => { rosterRead = resolve; });

  const member = (): Member => memberOf(list, current) ?? raphaelOf(list);
  const faceKey = (m: Member): string => faceHTML(m, 64).replace(/ data-tooltip="[^"]*"/, "");

  const { memberAction, moveMember, deleteMember } = createMemberActions({
    list: () => list, current: () => current, select, load, update,
    deleted: id => previews.delete(id),
  });

  const column = createMemberColumn({
    openMessage: (member, conversation, turn) => host.onOpenConversation?.(member, conversation, turn),
    view: () => ({ list, active: host.visible(), current: currentRoomId() === null ? current : -1, previews, fresh }),
    select: (id) => select(id),
    newMember: (groupId) => newMember(groupId),
    newGroup: () => void newGroup(),
    newGroupChat: () => void openNewGroupChat(),
    memberAction: (id, action) => void memberAction(id, action),
    moveMember: (id, _group, anchor) => moveMember(id, anchor),
    deleteMember: (id) => void deleteMember(id),
    renameGroup: (id) => void renameGroup(id),
    editSources: (id) => void sources(id),
    deleteGroup: (id) => void deleteGroup(id),
    async dropMember(id, groupId, beforeId) {
      const move = list && movedMember(list, id, groupId, beforeId);
      if (!move) return;
      const moving = list?.members.find(m => m.id === id);
      await reorder(move.list, () => api.membersUpdate(id, { ...(moving?.group_id === groupId ? {} : { group_id: groupId }), position: move.position }));
    },
    async reorderGroup(id, beforeId) {
      const move = list && movedGroup(list, id, beforeId);
      if (!move) return;
      await reorder(move.list, () => api.groupsUpdate(id, { position: move.position }));
    },
  });

  const partyOf = (id: number) => partyName(id) ? member() : memberOf(list, id);
  const people: PeopleLook = {
    nameOf: id => partyName(id) || (memberOf(list, id)?.name ?? ""),
    faceOf(id, size) {
      const found = partyOf(id);
      return found ? faceHTML(found, size, { cls: "sys-face" }) : "";
    },
    accentOf: id => nameAccent(partyOf(id) ?? { id }),
    personOf: (id, fallback) => ({ name: people.nameOf(id) || fallback, face: people.faceOf(id, 28),
      moving: faceHTML(partyOf(id) ?? member(), 28, { moving: true }), accent: people.accentOf(id), member: partyOf(id)?.id ?? id }),
  };

  function bindMentions(input: HTMLTextAreaElement): () => void {
    const field = bindComposerMentions(input, () => ({ list, self: current, connect: () => host.app.go("settings", "connections") }));
    fields.add(field);
    return () => void fields.delete(field);
  }

  const details = createDetails({
    people,
    manage: tab => { host.app.go("agent", `member-settings:${current}`); settings.showNavView(tab); },
    mentions: bindMentions,
    mentionTargets: () => (list ? mentionTargets(list) : []),
    visible: panelVisible,
    syncAttachments: host.syncAttachments, jumpQuote: host.jumpQuote, desktop: host.desktop, cards: host.cards,
    conversation: () => host.conversationOf?.(current),
    app: host.app,
    member,
    list: () => list,
    update,
    close: () => setDetails(false),
    openSettings: () => { if (settings.isOpen()) host.app.go("agent"); else host.app.go("agent", `member-settings:${current}`); },
    openTurn: (member, conversation, turn) => host.onOpenConversation?.(member, conversation!, turn),
    openPage: page => host.onOpenPage?.(current, page),
    context: () => host.context?.(),
  });

  const settings: MemberSettings = createMemberSettings({
    app: host.app,
    member,
    list: () => list,
    update,
    refreshList: () => void load(),
    back: () => host.app.go("agent"),
    reopen: () => host.app.go("agent", `member-settings:${current}`),
  });

  const panes = panesFor(column.el);
  const panelEdge = document.createElement("div");
  panelEdge.className = "det-edge";
  details.el.prepend(panelEdge);
  const slide = panelSlide(details.el);
  panes.bindPanel(panelEdge, () => !details.el.hidden && !details.el.classList.contains("leaving") && host.visible() && !details.el.parentElement?.classList.contains("is-room"));
  mountEdge(panelEdge, {
    label: t("nav.panelWidth"),
    grow: -1,
    fixed: () => details.el.getBoundingClientRect().right,
    width: () => panes.shown("panel"),
    resize: next => {
      if (next < Math.min(PANEL_CLOSE, panes.shown("panel"))) { setDetails(false); return false; }
      panes.resize("panel", next);
    },
    done: () => panes.keep("panel"),
    toggle: () => setDetails(false),
  });

  const pill = document.createElement("span");
  pill.className = "mb-pill";
  pill.dataset.shell = "pill";
  const picker = document.createElement("button");
  picker.type = "button";
  picker.className = "sel mb-pick";
  picker.setAttribute("aria-haspopup", "menu");
  picker.setAttribute("aria-expanded", "false");

  function drawHead(): void {
    const m = member();
    patchHTML(pill, faceHTML(m, 22, { cls: "mb-pill-face", moving: "eyes" }) + `<span class="mb-pill-t">${esc(m.name)}</span><span class="mb-pill-go" aria-hidden="true">${ico("right")}</span>`);
    const light = strongest((list?.members ?? []).filter((other) => other.id !== current).map((other) => lightOf(other)));
    patchHTML(picker, `<span>${esc(m.name)}</span>${light ? `<i class="mb-dot ${lightClass(light)}" aria-hidden="true"></i>` : ""}${ico("down")}`);
    picker.setAttribute("aria-label", `${t("members.pick")}: ${m.name}`);
  }

  function drawAll(panels = true): void {
    column.draw();
    if (panels) {
      details.draw();
      settings.draw();
    }
    drawHead();
    panes.place();
  }

  function panelVisible(): boolean {
    return open && host.visible() && !settings.isOpen() && !details.el.parentElement?.classList.contains("is-room");
  }

  function syncPanel(keepTab = false): boolean {
    if (!panelVisible()) {
      if (panelFor !== null) details.suspend();
      panelFor = null;
      return false;
    }
    if (panelFor === current) return false;
    panelFor = current;
    details.showMember(keepTab);
    return true;
  }

  async function load(fromEvent = false): Promise<void> {
    const mine = ++loads;
    let read: MembersList;
    try {
      const fetch = () => api.membersList(getLocale());
      read = await (fromEvent ? eventRead(`members.list:${getLocale()}`,fetch,host.app) : Promise.resolve().then(fetch));
      if (!read || !Array.isArray(read.members) || !Array.isArray(read.groups)) throw new Error("no members");
    } catch {
      if (mine !== loads) return;
      if (list === null) {
        drawAll();
        syncPanel();
        rosterRead();
      }
      return;
    }
    if (mine !== loads) return;
    if (saving && list) read = placedAs(list, read);
    const json = JSON.stringify(read);
    if (json === listJSON) {
      readCurrent();
      return;
    }
    if (list !== null && listJSON !== "" && withoutPlaces(list) === withoutPlaces(read)) {
      place(read, json);
      return;
    }
    const stable = JSON.stringify([read.members.map(stableMember), read.groups]);
    const first = listJSON === "", settled = !first && stable === stableJSON;
    const openMember = current, panelFace = faceKey(member());
    listJSON = json;
    stableJSON = stable;
    const ids = new Set(read.members.map((m) => m.id));
    fresh = known === null ? new Set() : new Set([...ids].filter((id) => !known!.has(id)));
    followSlimeRoster(read.members);
    for (const id of fresh) setSlimeState(id, "arriving");
    known = ids;
    list = read;
    previews.clear();
    for (const m of read.members) previews.set(m.id, m.preview ?? "");
    for (const field of fields) field.refresh();
    const open = current === RAPHAEL_ID || ids.has(current) ? current : fallbackMemberId(read, current);
    if (open !== current) {
      current = open;
      host.onSelect(current);
    }
    const started = syncPanel();
    drawAll(!settled || current !== openMember || faceKey(member()) !== panelFace);
    rosterRead();
    if (!first && !settled && !started) details.refreshResources();
    host.onUpdate?.();
    readCurrent();
  }

  function place(next: MembersList, json: string): void {
    list = next;
    listJSON = json;
    stableJSON = JSON.stringify([next.members.map(stableMember), next.groups]);
    column.draw();
  }

  async function readThread(): Promise<void> {
    const m = member();
    host.onReadThread?.(m);
    const conversation = host.conversationOf?.(m.id);
    const read = unreadThreads(m, conversation);
    if (!(read ? read.length : m.unread)) return;
    const remaining = m.unread_threads?.filter(thread => !read?.includes(thread));
    const unreadKind = remaining?.find(thread => thread.kind === "failed")?.kind ??
      remaining?.find(thread => thread.kind === "done")?.kind ?? remaining?.[0]?.kind ?? null;
    if (list) list = { ...list, members: list.members.map(other => other.id === m.id ? {
      ...other, unread: !!remaining?.length, unread_from: remaining ? firstUnreadTurn(remaining) : null, unread_kind: unreadKind,
      ...(remaining ? { unread_threads: remaining } : {}),
    } : other) };
    column.draw();
    try {
      if (read) await api.membersRead(m.id, conversation ?? null);
      else await api.membersRead(m.id);
    } catch {
    }
  }

  function readCurrent(): void {
    if (!host.visible() || currentRoomId() !== null || settings.isOpen()) return;
    void readThread();
    tellViewing(current);
  }

  function tellViewing(id: number | null): void {
    const m = member();
    const conversation = id !== null && m.unread_threads ? (host.conversationOf?.(id) ?? m.main_conversation_id ?? null) : undefined;
    if (viewing === id && viewingConversation === conversation) return;
    viewing = id;
    viewingConversation = conversation;
    void Promise.resolve()
      .then(() => conversation === undefined ? api.membersViewing(id) : api.membersViewing(id, conversation))
      .catch(() => {});
  }

  function changed(delay = REFRESH_DELAY_MS): void {
    const due = Date.now() + delay;
    if (refreshTimer !== null && refreshDue <= due) return;
    if (refreshTimer !== null) clearTimeout(refreshTimer);
    refreshDue = due;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      void load(true);
    }, delay);
  }

  function select(id: number, keepDetailsTab = false): void {
    settings.close();
    if (id === current && !host.visible()) host.app.go("agent");
    if (id === current) {
      if (list) syncPanel(true);
      if (currentRoomId() !== null) { host.onSelect(id, true); drawAll(); }
      column.reveal(id);
      host.onOpenThread?.();
      readCurrent();
      return;
    }
    current = id;
    fresh = new Set();
    host.onSelect(id);
    syncPanel(keepDetailsTab);
    drawAll();
    column.reveal(id);
    host.onOpenThread?.();
    readCurrent();
  }

  function bindPanelNavigation(): void {
    bindNavLayer(details.el, () => setDetails(false), {
      active: () => open && panelOwned && currentRoomId() === null && !settings.isOpen(),
      restore: () => {
        const tab = details.el.dataset.detailsTab as DetailsTab, owner = current;
        return () => { setDetails(true); if (owner === current) details.select(tab); };
      },
    });
  }

  function setDetails(next: boolean, overview = false, owned = true, instant = false): void {
    if (next) panelOwned = owned;
    if (next === open) { if (next && overview) details.overview(); return; }
    open = next;
    host.onDetailsChange?.(open);
    const page = details.el.parentElement;
    if (next) {
      const show = (): void => {
        stopLeaving?.();
        stopLeaving = null;
        details.el.hidden = false;
        bindPanelNavigation();
        panes.place();
        page?.setAttribute("data-det", "open");
        syncPanel();
        details.overview();
      };
      if (instant) { slide.stop(); show(); } else slide.run(show);
      if (document.documentElement.hasAttribute("data-keys")) details.el.querySelector<HTMLElement>('[data-det="close"]')?.focus({ preventScroll: true });
    } else {
      const fold = (): void => {
        slide.stop();
        details.el.hidden = true;
        details.el.style.width = "";
        panes.place();
        stopLeaving = null;
      };
      const hide = (): void => {
        syncPanel();
        const width = panes.shown("panel");
        page?.removeAttribute("data-det");
        if (instant) { fold(); return; }
        details.el.style.width = `${width}px`;
        const stop = leave(details.el, PANEL_SLIDE_MS, fold);
        stopLeaving = () => { stop(); details.el.style.width = ""; };
        panes.place();
      };
      if (instant) hide(); else slide.run(hide);
      if (host.focusHeader) host.focusHeader();
      else picker.focus({ preventScroll: true });
    }
    drawHead();
  }

  picker.addEventListener("click", () => {
    const people: Choice[] = orderedMembers(list).map((m) => {
      const light = lightOf(m, m.id === current);
      return {
        value: String(m.id),
        label: m.name,
        ...(memberRole(m) ? { detail: memberRole(m) } : {}),
        ...(light ? { tag: lightName(light) } : {}),
      };
    });
    openMenu(picker, people, String(current), (value) => select(Number(value)), undefined, [
      { label: t("chat.searchAll"), icon: "search", run: () => column.openSearch(picker) },
      { label: t("rooms.title"), icon: "chat", run: () => { closeMenu(); void openRoomsMenu(picker); } },
      {
        label: t("members.newMember"),
        icon: "plus",
        run: () => {
          closeMenu();
          picker.focus({ preventScroll: true });
          newMember(null);
        },
      },
    ]);
  });

  async function update(id: number, patch: MemberPatch, origin?: HTMLElement, failure?: string): Promise<boolean> {
    try {
      await api.membersUpdate(id, patch);
    } catch (err) {
      const field = (["personality", "instructions"] as const).find(name => patch.expected?.[name] !== undefined);
      if (field && isMemberChanged(err)) {
        void load();
        const yes = await confirmAsk({
          title: t("memberSettings.changedTitle", { p0: memberOf(list, id)?.name ?? "", p1: t(`members.${field}`) }),
          hint: t("memberSettings.changedHint"), action: t("memberSettings.changedAction"),
        });
        if (!yes) return false;
        const { expected: _expected, ...mine } = patch;
        return update(id, mine, origin, failure);
      }
      toaster.info(failure ?? describeError(err), origin);
      await load();
      return false;
    }
    await load();
    return true;
  }

  async function createMember(made: NewMember): Promise<Member | null> {
    if (isMemberNameTaken(made.name, (list?.members ?? []).map((m) => m.name))) {
      toaster.info(t("members.nameTaken", { p0: made.name }));
      return null;
    }
    let answer: Awaited<ReturnType<typeof api.membersCreate>>;
    try {
      answer = await api.membersCreate({ ...made, ui_language: getLocale() });
    } catch (err) {
      toaster.info(describeError(err));
      return null;
    }
    const id = answer.member.id;
    await load();
    select(id);
    const offer = answer.routine_offer;
    if (offer) {
      setTimeout(async () => {
        if (!(await offerRoutine(offer))) return;
        try {
          await api.routinesCreate({ member_id: id, ...offer });
        } catch (err) {
          toaster.info(describeError(err));
        }
        if (current === id) details.showMember();
      }, 0);
    }
    return answer.member;
  }

  function newMember(groupId: number | null): void {
    openMemberCreator({
      groupId,
      taken: (list?.members ?? []).map((m) => m.name),
      create: createMember,
    });
  }

  const sideAvailable = (): boolean => host.visible() && currentRoomId() === null && !settings.isOpen() && (host.conversationShown?.() ?? true);
  function sideChat(question?: string, quote?: MessageQuote, chat?: string): void {
    if (!sideAvailable()) return;
    setDetails(true, !quote);
    details.sideChat(question, quote, chat);
  }
  const command = (id: string): void => {
    if (id === "side-chat") { sideChat(); return; }
    if (id === "search") column.openSearch(picker);
    else if (id === "sidebar") window.dispatchEvent(new Event("raphael:toggle-sidebar"));
    else if (id === "new") newMember(null);
    else if (id.startsWith("member:")) { const member = orderedMembers(list)[Number(id.slice(7)) - 1]; if (member) select(member.id); }
    else if (host.visible()) window.dispatchEvent(new CustomEvent("raphael:conversation-shortcut", { detail: id }));
  };
  window.addEventListener("keydown", event => {
    const id = shortcut(event);
    if (!id || (id === "side-chat" && !sideAvailable())) return;
    if (["find", "previous", "next", "new"].includes(id) && !host.visible()) return;
    event.preventDefault();
    if (id !== "palette") { command(id); return; }
    const group = t("completion.commands"), team = t("chat.members");
    const commands: Command[] = [
      { id: "search", group, label: t("chat.searchAll"), face: searchIconHTML("search"), keys: shortcutText(["Primary", "Shift", "F"]), run: () => command("search") },
      { id: "sidebar", group, label: t("shortcuts.sidebar"), face: searchIconHTML("sidebar"), keys: shortcutText(["Primary", "B"]), run: () => command("sidebar") },
      { id: "settings", group, label: t("nav.settings"), face: searchIconHTML("gear"), run: () => host.app.go("settings", "general") },
    ];
    const people: Command[] = orderedMembers(list).map((member, index) => ({ id: "person:" + member.id, group: team, label: member.name, face: faceHTML(member, 32), keys: index < 9 ? shortcutText(["Primary", String(index + 1)]) : undefined, run: () => select(member.id) }));
    if (sideAvailable()) commands.unshift({ id: "side-chat", group, label: t("chat.side"), face: searchIconHTML("sideChat"),
      keys: shortcutText(["Primary", ";"]), run: () => sideChat() });
    if (host.visible()) commands.unshift(
      { id: "find", group, label: t("agent.search"), face: searchIconHTML("search"), keys: shortcutText(["Primary", "F"]), run: () => command("find") },
      { id: "previous", group, label: t("shortcuts.previous"), face: searchIconHTML("arrowUp"), keys: shortcutText(["Alt", "↑"]), run: () => command("previous") },
      { id: "next", group, label: t("shortcuts.next"), face: searchIconHTML("arrowDown"), keys: shortcutText(["Alt", "↓"]), run: () => command("next") },
      { id: "new", group, label: t("members.newMember"), face: searchIconHTML("plus"), keys: shortcutText(["Primary", "N"]), run: () => command("new") },
    );
    openCommandPalette(picker, [...people, ...commands]);
  });
  let lastActivity = 0;
  const ownerActivity = (): void => {
    if (document.hidden || Date.now() - lastActivity < 60_000) return;
    lastActivity = Date.now();
    void api.core("members.viewing", { activity_only: true, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }).catch(() => {});
  };
  window.addEventListener("pointerdown", ownerActivity);
  window.addEventListener("keydown", ownerActivity);

  async function groupChange(work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (err) {
      toaster.info(describeError(err));
    }
    await load();
  }

  async function reorder(next: MembersList, save: () => Promise<unknown>): Promise<void> {
    const before = list;
    saving++;
    place(next, JSON.stringify(next));
    try {
      const turn = saved.then(save);
      saved = turn.catch(() => {});
      await turn;
    } catch (err) {
      if (before && list && saving === 1) {
        const back = placedAs(before, list);
        place(back, JSON.stringify(back));
      }
      toaster.info(describeError(err));
    } finally {
      saving--;
    }
    await load();
  }

  async function newGroup(): Promise<void> {
    const name = await askGroupName(t("members.newGroup"));
    if (name !== null) await groupChange(() => api.groupsCreate(name));
  }

  async function renameGroup(id: number): Promise<void> {
    const group = list?.groups.find((g) => g.id === id);
    if (!group) return;
    const name = await askGroupName(t("members.rename"), group.name);
    if (name !== null && name !== group.name) await groupChange(() => api.groupsUpdate(id, { name }));
  }

  async function sources(id: number): Promise<void> {
    const group = list?.groups.find((g) => g.id === id);
    if (!group) return;
    const next = await editSources(group);
    if (next !== null) await groupChange(() => api.groupsUpdate(id, { sources: next }));
  }

  async function deleteGroup(id: number): Promise<void> {
    const group = list?.groups.find((g) => g.id === id);
    if (!group || !(await confirmDelete(group.name))) return;
    await groupChange(() => api.groupsDelete(id));
  }

  window.addEventListener("raphael:new-member", () => newMember(null));
  window.addEventListener("raphael:member-store", () => {
    openMemberStore({ groupId: null, create: createMember });
  });
  window.addEventListener("raphael:template-file", (event) => {
    void previewTemplateFile(String((event as CustomEvent<string>).detail ?? ""), createMember, null, () => {});
  });
  onLocaleChange(() => { panelEdge.setAttribute("aria-label", t("nav.panelWidth")); drawAll(); });
  window.addEventListener("raphael:open-room", () => settings.close());
  details.el.hidden = !open;
  if (open) bindPanelNavigation();
  column.draw();
  panes.place();

  return {
    column: column.el,
    command,
    details: details.el,
    settings,
    update,
    openSettings() {
      settings.open();
      syncPanel();
    },
    closeSettings() {
      if (!settings.isOpen()) return;
      settings.close();
      syncPanel(true);
    },
    foldForPage() {
      panelBeforePage ??= { member: current, open, owned: panelOwned, tab: (details.el.dataset.detailsTab as DetailsTab | undefined) ?? 'details', top: details.el.querySelector(".mb-det-scroll")!.scrollTop };
      setDetails(false, false, true, true);
    },
    unfoldAfterPage() {
      const was = panelBeforePage;
      panelBeforePage = null;
      if (was?.open && !open) {
        setDetails(true, false, was.owned, true);
        if (was.member === current) { details.select(was.tab); details.el.querySelector(".mb-det-scroll")!.scrollTop = was.top; }
      }
    },
    computer() { setDetails(true); details.select('computer'); },
    picker,
    pill,
    current: () => current,
    ...people,
    roster: () => list?.members ?? [],
    groups: () => [...(list?.groups ?? [])].sort((a, b) => a.position - b.position),
    bindMentions,
    mentionTargets: () => (list ? mentionTargets(list) : []),
    colorOf: id => memberColor(memberOf(list, id) ?? { id }),
    member,
    select,
    readCurrent,
    load,
    loaded: () => list !== null,
    ready: () => rosterReady,
    show: () => { column.draw(); panes.place(); if (list) syncPanel(true); },
    changed,
    detailsOpen: () => open,
    setDetails,
    sideChat,
    syncSideChats: () => details.syncSideChats(),
    refreshRoutines(memberId) {
      if (host.visible() && memberId === current) details.refreshRoutines();
    },
    follow(event) {
      const restarted = ["CoreReady"].includes(event.type);
      if (event.type === "SideChatChanged") {
        if (event.member_id === current && open) details.syncSideChats(true);
        changed();
        return;
      }
      if (restarted) { listJSON = ""; viewing = undefined; details.syncSideChats(true); }
      if (restarted || event.type === "MembersChanged" || event.type === "ConnectionsChanged") {
        if (refreshTimer !== null) clearTimeout(refreshTimer);
        refreshTimer = null;
        void load(true);
        if (event.type !== "MembersChanged") details.refreshResources();
        settings.refresh();
      } else if (event.type === "RoutinesChanged" && event.member_id === current) {
        details.refreshRoutines();
      } else if (event.type === "MemberActivity") {
        setSlimeState(event.member_id, event.state, event.label);
        settleAsks(event.member_id, event.state);
        if (event.member_id === current && open && ["idle", "done", "error", "waiting", "blocked"].includes(event.state)) details.refreshChannels();
      } else if (event.type === 'AgentTurn' && (event.member_id ?? 0) === current && open) {
        if (event.turn_id === 0) details.syncSideChats(true);
        details.refreshWork('turn');
      } else if (event.type === 'WorkerChanged' && open) {
        details.refreshWork('task');
      }
    },
    refreshContext() { details.refreshContext(); },
    hide() {
      details.suspend();
      panelFor = null;
      panes.place();
      column.draw();
      if (refreshTimer !== null) clearTimeout(refreshTimer);
      refreshTimer = null;
      tellViewing(null);
    },
  };
}
