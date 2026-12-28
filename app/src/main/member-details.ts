import { clearLayerForward } from "./nav-history";
import { noticeHTML } from "./missing";
import "./messaging.css";
import { holdForSave } from "./member-save";
import { openRoutineView } from "./routine-view";
import * as api from "./api";
import "./member-panel.css";
import { createSideChats, type SideActions } from "./side-chat";
import type { PeopleLook } from "./peer-chat";
import { getLocale, t } from "./i18n";
import { openMemberAvatarMenu } from "./member-avatar-menu";
import {
  RAPHAEL_ID,
  faceHTML,
  routineSentenceHTML, routineStatusHTML, stableMember,
} from "./members";
import type { AppContext, Member, MemberPatch, MembersList, MessageQuote, Routine } from "./types";
import { esc, ico, headerCloseButton, iconButton, patchHTML, tg, toaster } from "./ui";
import { eventRead } from './event-read';
import { chipEdges, revealChip } from "./chip-scroll";
import { createAttachmentMedia } from "./attachment-media";
import { openMediaLightbox } from "./media-lightbox";
import { LIBRARY_LIMIT, panelLibraryHTML, readPanelWork, type LibraryFilter, type PanelWork } from './member-panel-work';
import { tabs } from './ui';
import { markScrolled } from './scroll-marks';
import { describeError } from "./format";
import { askInChat, askPending, onAskPending } from "./chat-ask";
import { type Messaging, type MessagingKind, chatChannelsHTML, createMemberChannel, createRaphaelChannel } from "./messaging";
import { contextAnalysisHTML, contextWaitHTML } from "./context-analysis";
import { bindUsageReadings } from "./usage-analysis";
import { modelDisplayName } from "./model-picker";
import { knownCatalog } from "./brain-lists";
import type { ContextRequest } from "./usage-analytics-types";
import { createProactiveSettings } from "./proactive-settings";

export type DetailsTab = "details" | "library" | "computer" | "analysis";
const FACE = 68;
const TAB_WORDS = { details: "members.panelTab.details", library: "members.panelTab.library", computer: "members.panelTab.computer", analysis: "analysis.tab" } as const;
const detailsTabs = (analysis: boolean): DetailsTab[] => ["details", "library", "computer", ...(analysis ? ["analysis" as const] : [])];

export interface DetailsHost extends SideActions {
  app: AppContext;
  member(): Member;
  people: PeopleLook;
  list(): MembersList | null;
  visible?(): boolean;
  conversation?(): number | undefined;
  update(id: number, patch: MemberPatch): Promise<boolean>;
  close(): void;
  openSettings?(): void;
  openTurn?(member: number, conversation: number | undefined, turn: number): void;
  openPage?(page: { id: string; title: string; conversation?: number; turn?: number }): void;
  context?(): ContextRequest | null | undefined;
}

export interface DetailsPanel {
  readonly el: HTMLElement;
  draw(): void;
  overview(): void;
  sideChat(question?: string, quote?: MessageQuote, chat?: string): void;
  syncSideChats(refresh?: boolean): void;
  select(tab: DetailsTab): void;
  showMember(keepTab?: boolean): void;
  suspend(): void;
  refreshRoutines(): void;
  refreshResources(): void;
  refreshChannels(): void;
  refreshWork(cause: 'task' | 'turn'): void;
  refreshContext(): void;
}

export function createDetails(host: DetailsHost): DetailsPanel {
  const el = document.createElement("aside");
  el.className = "mb-det";
  el.innerHTML =
    `<div class="mb-det-head" data-window-drag>${iconButton("gear", t("computer.settings"), ' data-det="gear"', "mb-tool")}<span class="mb-det-fill"></span>${headerCloseButton(t("members.close"), ' data-det="close"')}</div>` +
    `<div class="mb-det-scroll"><div class="mb-who"></div><div class="mb-tabs"></div><div class="mb-tab-body" role="tabpanel" id="member-panel-body"></div></div>`;
  const side = createSideChats(el, host.member, host.people, () => host.conversation?.(), () => host.app.device().dictation_mode === "hold", host, () => host.app.go("settings", "repair:store:composio"), () => host.list()?.groups ?? []);
  const who = el.querySelector<HTMLElement>(".mb-who")!;
  const tabBar = el.querySelector<HTMLElement>(".mb-tabs")!;
  const body = el.querySelector<HTMLElement>(".mb-tab-body")!;
  const closeButton = el.querySelector<HTMLElement>('[data-det="close"]')!;
  const gearButton = el.querySelector<HTMLElement>('[data-det="gear"]')!;
  const libraryMedia = createAttachmentMedia(el.querySelector<HTMLElement>(".mb-det-scroll")!, id => api.core("attachments.get", { id }));
  markScrolled(el.querySelector<HTMLElement>(".mb-det-scroll")!, el, 8);
  let drawn = "";

  let tab: DetailsTab = "details";
  const shownTabs = (): DetailsTab[] => detailsTabs(host.app.device().detailed_analysis === true);
  const visible = (): boolean => !el.hidden && (host.visible?.() ?? true);
  const preset = createProactiveSettings({ visible: () => visible() && host.member().id === RAPHAEL_ID, redraw: () => draw(), changed: () => void loadRoutines() });
  let readingsBound = false;
  window.addEventListener("raphael:device", () => draw());
  let work: PanelWork | null = null, workFailed = false, workEpoch = 0;
  let libraryFilter: LibraryFilter = "all";
  async function loadWork(fromEvent = false): Promise<void> {
    if (!visible()) return;
    const epoch = ++workEpoch, id = host.member().id, limit = LIBRARY_LIMIT;
    try {
      const read = async () => visible() && id === host.member().id && epoch === workEpoch ? readPanelWork(id, limit) : null;
      const result = await (fromEvent ? eventRead(`members.panel:${id}:${limit}`, read, host.app) : read());
      if (!result || epoch !== workEpoch || id !== host.member().id) return;
      work = {files: result?.files ?? [], has_more: result?.has_more ?? false}; workFailed = false;
    } catch { if (epoch !== workEpoch || id !== host.member().id) return; workFailed = true; }
    draw();
  }
  let workTimer: ReturnType<typeof setTimeout> | undefined, workSince = 0;
  function scheduleWork(): void {
    const now = performance.now();
    if (workTimer === undefined) workSince = now;
    else clearTimeout(workTimer);
    workTimer = setTimeout(() => { workTimer = undefined; if (!el.hidden) void loadWork(true); }, Math.min(1500, Math.max(0, workSince + 5000 - now)));
  }
  function select(page: DetailsTab): void {
    if (!shownTabs().includes(page)) page = "details";
    if (page !== "details") side.suspend();
    else side.leave();
    const changed = tab !== page;
    if (changed) clearLayerForward();
    if (changed && tab === "library") libraryMedia.reset();
    tab = page; draw();
    if (changed) el.querySelector<HTMLElement>(".mb-det-scroll")!.scrollTop = 0;
    el.dispatchEvent(new CustomEvent('member-panel-tab', {bubbles:true}));
    if (changed && page === "details" && !channelsRead) refreshChannels();
    if (changed && (page === "details" || page === "library") && (work || workFailed)) void loadWork();
  }
  let routines: Routine[] | "loading" | "failed" = "loading";
  let routineLoads = 0;
  const savingRoutines = new Map<number, boolean>();
  let drawnFor: number | null = null;

  function whoHTML(member: Member): string {
    if (member.id === RAPHAEL_ID) return `<span class="mb-panel-identity">${faceHTML(member, FACE)}<b>${esc(member.name)}</b></span>`;
    return `<span class="mb-panel-identity"><button type="button" class="btn mb-face-edit" data-det="avatar" data-k="det-face-edit" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(t("members.changeAvatar"))}">${faceHTML(member, FACE)}<span class="mb-face-pencil" aria-hidden="true">${ico("pencil")}</span></button><b>${esc(member.name)}</b>${member.role ? `<small>${esc(member.role)}</small>` : ''}</span>`;
  }

  function routineRowHTML(routine: Routine): string {
    const times = routine.when && !routine.when.webhook ? routineStatusHTML({ ...routine, last_error: "" }) : "";
    return (
      `<div class="mb-routine-row" data-k="routine-row:${routine.id}"><button type="button" class="btn mb-rt${routine.when ? " is-event" : ""}" data-det="routine-open" data-id="${routine.id}" data-routine="${routine.id}" data-k="routine:${routine.id}">` +
      `<span class="mb-rt-main"><b>${esc(routine.title)}</b><span>${routineSentenceHTML(routine)}</span>${times ? `<span>${times}</span>` : ""}${routine.last_error ? `<span class="mb-rt-error">${esc(routine.last_error)}</span>` : ""}</span>` +
      `</button>${tg(savingRoutines.get(routine.id) ?? routine.enabled, t("members.routineSwitch", { p0: routine.title }), ` data-det="routine-toggle" data-id="${routine.id}" data-k="routine-toggle:${routine.id}"${savingRoutines.has(routine.id) ? " disabled" : ""}`)}</div>`
    );
  }

  function routinesHTML(): string {
    const head = `<div class="mb-dh"><span>${esc(t("members.routines"))}</span></div>`;
    if (routines === "loading") return head + `<div class="mb-card mb-card-wait"><span class="spin" role="status" aria-label="${esc(t("common.loading"))}"></span></div>`;
    if (routines === "failed") return head + `<div class="mb-card mb-card-wait">${noticeHTML("routines")}</div>`;
    const builtin = host.member().id === RAPHAEL_ID ? preset.routineIds() : [];
    const rows = routines.filter(routine => !builtin.includes(routine.id));
    if (!rows.length) return head + `<p class="mb-card mp-empty">${esc(t("members.profile.noRoutines"))}</p>`;
    return head + `<div class="mb-rts mb-card">${rows.map(routineRowHTML).join("")}</div>`;
  }

  const KINDS: readonly MessagingKind[] = ["telegram", "slack", "discord"];
  const channelHost = { visible: () => el.isConnected && visible() && tab === "details", redraw: () => draw() };
  let channelsRead = false;
  function refreshChannels(): void {
    if (!channelHost.visible()) return;
    channelsRead = true;
    for (const channel of Object.values(channelsOf(host.member().id))) void channel.load();
  }
  function suspend(): void {
    side.suspend();
    libraryMedia.reset();
    clearTimeout(workTimer);
    workTimer = undefined;
    workEpoch++;
    routineLoads++;
    channelsRead = false;
    if (channels) for (const channel of Object.values(channels)) channel.reset();
  }
  let channelsFor = -1;
  let channels: Record<MessagingKind, Messaging> | null = null;
  function channelsOf(memberId: number): Record<MessagingKind, Messaging> {
    if (channels && channelsFor === memberId) return channels;
    if (channels) for (const channel of Object.values(channels)) channel.reset();
    channelsFor = memberId;
    channels = Object.fromEntries(KINDS.map((kind) => [kind, memberId === RAPHAEL_ID ? createRaphaelChannel(channelHost, kind) : createMemberChannel(channelHost, () => memberId, kind)])) as Record<MessagingKind, Messaging>;
    return channels;
  }
  const channelViews = (memberId: number): (readonly [MessagingKind, ReturnType<Messaging["view"]>])[] => KINDS.map((kind) => [kind, channelsOf(memberId)[kind].view()] as const);
  function suggestHTML(): string {
    const id = host.member().id;
    return `<div class="mb-dh"><span>${esc(t("settings.paneMessaging"))}</span></div><div class="member-msg mb-card">${chatChannelsHTML(channelViews(id), (intent) => askPending(id, intent))}</div>`;
  }
  onAskPending(() => { if (!el.hidden) draw(); });

  function revealLibraryChip(): void {
    const chip = el.querySelector('.lib-filters [aria-pressed="true"]');
    if (!chip) return;
    revealChip(chip);
    chipEdges(chip.closest<HTMLElement>('[data-chip-scroll]')!);
  }

  function draw(): void {
    if (!visible()) return;
    const pages = shownTabs();
    if (!pages.includes(tab)) { select("details"); return; }
    const member = host.member();
    if (tab === "details") side.sync();
    const sameMember = drawnFor === member.id;
    const focused = document.activeElement as HTMLElement | null;
    const face = faceHTML(member, FACE).replace(/--slime-(?:delay|since):[^;"\s]+;?| data-slime-mounted="[\d.]+"/g, "");
    const reading = tab === "analysis" ? host.context?.() : null;
    const signature = JSON.stringify([stableMember(member), face, host.list()?.groups, routines, [...savingRoutines], work, workFailed, tab, pages, libraryFilter, getLocale(),
      tab === "analysis" ? reading ?? String(reading) : null,
      member.id === RAPHAEL_ID ? preset.stamp() : null,
      tab === "details" ? channelViews(member.id).map(([kind, view]) => [kind, { ...view, token: "" }]) : null,
      (["setup-telegram", "setup-slack", "setup-discord"] as const).map((intent) => askPending(member.id, intent))]);
    if (drawn === signature) return;
    drawn = signature;
    el.dataset.detailsTab = tab;
    closeButton.setAttribute("aria-label", t("members.close"));
    closeButton.title = t("members.close");
    gearButton.title = t("computer.settings"); gearButton.setAttribute("aria-label", gearButton.title);
    el.setAttribute("aria-label", t("members.panel"));
    const scroll = el.querySelector<HTMLElement>(".mb-det-scroll")!;
    const scrollTop = scroll.scrollTop;
    const focusKey = focused && el.contains(focused) ? focused.closest<HTMLElement>("[data-k]")?.dataset.k : undefined;
    patchHTML(who, whoHTML(member));
    drawnFor = member.id;
    who.hidden = false;
    tabBar.hidden = false;
    body.hidden = tab === 'computer';
    patchHTML(tabBar, tabs(pages.map(id => ({id, label:t(TAB_WORDS[id]), attrs:` id="member-tab-${id}" data-det="tab" data-tab="${id}" aria-controls="${id === 'computer' ? 'member-computer-panel' : 'member-panel-body'}" tabindex="${tab === id ? 0 : -1}"`})), tab, {kind:'nav', plain:true, label:t('members.panel')}));
    body.setAttribute('aria-labelledby', `member-tab-${tab}`);
    if (tab === "details") {
      if (!body.querySelector('.mb-panel-routines')) {
        patchHTML(body, `<section class="mb-panel-routines" data-k="panel-routines"></section><section class="mb-panel-suggest" data-k="panel-suggest"></section>`);
      }
      const routinesSection = body.querySelector<HTMLElement>('.mb-panel-routines')!;
      patchHTML(routinesSection, routinesHTML());
      const builtinHTML = member.id === RAPHAEL_ID ? preset.html() : "";
      let section = body.querySelector<HTMLElement>(".mb-panel-proactive");
      if (!builtinHTML) section?.remove();
      else {
        if (!section) {
          section = document.createElement("section");
          section.className = "mb-panel-proactive";
          section.dataset.k = "panel-proactive";
          routinesSection.after(section);
        }
        patchHTML(section, builtinHTML);
      }
      const suggest = body.querySelector<HTMLElement>('.mb-panel-suggest');
      if (suggest) patchHTML(suggest, suggestHTML());
    } else if (tab === 'library') {
      patchHTML(body, panelLibraryHTML(work, workFailed, Date.now(), libraryFilter, member.id)); libraryMedia.sync();
      const chips = body.querySelector<HTMLElement>('.lib-filters > [data-chip-scroll]');
      if (chips) chipEdges(chips);
    } else if (tab === 'analysis') {
      if (!readingsBound) { bindUsageReadings(el); readingsBound = true; }
      patchHTML(body, reading ? contextAnalysisHTML(reading, { model: ref => modelDisplayName(knownCatalog(), ref) }) : contextWaitHTML(reading));
    } else {
      patchHTML(body, '');
    }
    if (sameMember && focusKey) el.querySelector<HTMLElement>(`[data-k="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
    if (sameMember && scroll.scrollTop !== scrollTop) scroll.scrollTop = scrollTop;
  }

  async function loadRoutines(): Promise<void> {
    if (!visible()) return;
    const mine = ++routineLoads;
    const id = host.member().id;
    if (id === RAPHAEL_ID) void preset.load();
    try {
      const { routines: read } = await api.routinesList(id);
      if (mine !== routineLoads || id !== host.member().id) return;
      routines = read;
    } catch {
      if (mine !== routineLoads || id !== host.member().id) return;
      if (!Array.isArray(routines)) routines = "failed";
    }
    draw();
  }

  el.addEventListener("click", (e) => {
    const target = e.target as Element;
    const filter = target.closest<HTMLElement>('[data-lib-filter]');
    if (filter) { libraryFilter = filter.dataset.libFilter as LibraryFilter; draw(); revealLibraryChip(); return; }
    const fileButton = target.closest<HTMLElement>('[data-panel-file]');
    if (fileButton) {
      const file = work?.files.find(file => file.id === fileButton.dataset.panelFile);
      const unavailable = (): void => { toaster.info(t('agent.pathUnavailable')); };
      if (!file) return;
      if (file.kind === 'image' && file.attachment_id) {
        fileButton.dataset.title = file.title || file.name || "";
        openMediaLightbox(fileButton, fileButton.querySelector("img")?.getAttribute("src") ?? "", libraryMedia.picture);
      } else if (file.kind === 'page') {
        const page = { id: file.id.replace(/^page:/, ''), title: file.title, conversation: file.conversation_id ?? undefined, turn: file.turn_id ?? undefined };
        if (host.openPage) host.openPage(page);
        else if (page.turn !== undefined) host.openTurn?.(host.member().id, page.conversation, page.turn);
      }
      else if (file.kind === 'link' && file.url) void api.openExternalUrl(file.url).catch(unavailable);
      return;
    }
    const channelKind = target.closest<HTMLElement>(".member-msg [data-msg-kind]")?.dataset.msgKind as MessagingKind | undefined;
    if (channelKind && !target.closest('[data-det="setup"]') && channelsOf(host.member().id)[channelKind]?.click(target)) return;
    if (preset.click(target)) return;
    const act = target.closest<HTMLElement>("[data-det]");
    if (!act || (act as HTMLButtonElement).disabled) return;
    const member = host.member();
    switch (act.dataset.det) {
      case "close":
        host.close();
        break;
      case "setup": askInChat(member.id, act.dataset.intent as api.AskIntent); break;
      case "gear": host.openSettings?.(); break;
      case "avatar":
        openMemberAvatarMenu(act, member, host.update);
        break;
      case "tab":
        if ((shownTabs() as string[]).includes(act.dataset.tab!)) select(act.dataset.tab as DetailsTab);
        break;
      case "routine-open": {
        const routine = Array.isArray(routines) ? routines.find(row => row.id === Number(act.dataset.id)) : undefined;
        if (routine) openRoutineView(routine, host.list()?.members ?? [member]);
        break;
      }
      case "routine-toggle": {
        const routine = Array.isArray(routines) ? routines.find(row => row.id === Number(act.dataset.id)) : undefined;
        if (!routine || savingRoutines.has(routine.id)) break;
        const enabled = !routine.enabled;
        const release = holdForSave(act);
        savingRoutines.set(routine.id, enabled);
        act.setAttribute("aria-checked", String(enabled));
        void api.routinesUpdate(routine.id, { enabled })
          .then(result => {
            if (host.member().id === member.id && Array.isArray(routines)) {
              routines = routines.map(row => row.id === routine.id ? result.routine ?? {...row, enabled} : row);
            }
          })
          .catch(error => toaster.info(describeError(error)))
          .finally(() => {
            savingRoutines.delete(routine.id);
            release();
            if (host.member().id !== member.id) return;
            const confirmed = Array.isArray(routines) && routines.find(row => row.id === routine.id);
            act.setAttribute("aria-checked", String(confirmed ? confirmed.enabled : routine.enabled));
            draw();
            void loadRoutines();
          });
        break;
      }
    }
  });

  el.addEventListener("keydown", (e) => {
    const target = e.target as HTMLElement;
    if (tabBar.contains(target) && target.matches('[role="tab"]') && ['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) {
      e.preventDefault(); e.stopPropagation();
      const pages = shownTabs();
      const at = pages.indexOf(tab);
      select(pages[e.key === 'Home' ? 0 : e.key === 'End' ? pages.length - 1 : (at + (e.key === 'ArrowRight' ? 1 : pages.length - 1)) % pages.length]);
      tabBar.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    }
  });

  return {
    el,
    draw,
    overview() { select('details'); },
    sideChat(question, quote, chat) { if (tab !== "details") select("details"); side.open(question, chat, quote); },
    syncSideChats(refresh) {
      if (visible() && tab === "details") {
        side.sync();
        if (refresh) void side.load(true);
      }
    },
    select,
    refreshRoutines() { void loadRoutines(); },
    refreshChannels,
    suspend,
    refreshResources() { if (tab === 'details' || tab === 'library') void loadWork(true); },
    refreshWork(cause) { if (visible() && (tab === 'library' || (cause === 'task' && tab === 'details'))) scheduleWork(); },
    refreshContext() { if (!el.hidden && tab === 'analysis') draw(); },
    showMember(keepTab) {
      suspend();
      const returning = keepTab && drawnFor === host.member().id;
      if (!returning || !shownTabs().includes(tab)) tab = "details";
      if (!visible()) return;
      refreshChannels();
      if (returning) drawn = "";
      else { libraryFilter = "all"; work = null; workFailed = false; routines = "loading"; }
      void loadWork();
      draw();
      void loadRoutines();
    },
  };
}
