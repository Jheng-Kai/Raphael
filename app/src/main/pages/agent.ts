import { sideChatAt } from "../side-chat";
import { mountThreadActions, sendsOnEnter, typedQuestion, wireAttachments, TYPED_MAX_CHARS, type Outgoing } from "../thread-actions";
import { arrangeThread, latestAnsweredId as answeredId, stillWorking, threadLines } from "../thread-lines";
import { createNextMessage } from "../next-message";
import { returnUnjudged, typedPermission, openQuestion, askLabels, hasOffer, refreshOffers } from "../typed-permission";
export { openQuestion, askLabels };

import type { ChatPlace } from "../place-history";
import { visibilityGate, windowVisible } from "../window-visibility";
import { appendSpeech, withSpeech } from "../spoken-draft";
import { mergeDrafts, readDraftWords, writeDraftWords, type ComposerDraft, type ComposerFile } from "../composer-drafts";
import { cardAttempt, cardFailure, cardFailureReason } from "../card";
import { patchThread } from "../thread-diff";
import { ThreadRenderCache } from "../thread-render";
import { mountTranscriptWindow } from "../transcript-window";
import { HistoryRange, PAGE_SIZE, PagedTranscript, TurnRevisions, type HistoryPage } from "./agent-history";
import { LibraryVisit, type LibraryPage } from "./agent-library";

import { conversationChange, newestConversation, type ConversationInfo } from "../conversation-list";
import { eventRead } from '../event-read';
import { cancelGesture } from "../../shared/cancel-gesture";

import { modelMissingHTML } from "../models-notice";

import { FindRecords } from "../find-records";
import { mountConversationFind } from "../conversation-find";
import { mountStatusLight } from "../status-light";
import { liveStates } from "../slime";
import { openRoutineView } from "../routine-view";
import { createAttachmentMedia } from "../attachment-media";

import { cancelFile, composerFiles, filePreview, filesReady, keepFileReads } from "../composer-files";
import { ATTACH_MAX, FILE_MAX_BYTES, TOTAL_MAX_BYTES, attachmentLimit, attachRefusal, base64Of, bindFilePaste, draftFileHTML, fileMime, mountStageDrop } from "../attachments";
import { closeMediaLightbox, openMediaLightbox } from "../media-lightbox";
import { keepReadingPlace } from "../reading-place";
import { pendingSend } from "../composer-send";
import { wholeLinks } from "../composer-links";
import { skillLinks } from "../slash-menu";
import { appCommandOf, submitAppCommand } from "../app-commands";
import { drawSkillReport } from "../skill-report";
import { getLocale, onLocaleChange, t } from "../i18n";

import * as api from "../api";
import { createContextReading } from "../context-reading";
import { createLinkPreviews, type LinkPreview } from "../link-previews";

import { quotedTurn } from "../message-content";
import { onReplySpeechChanged, stopReplySpeech } from "../reply-speech";
import { mountRichContent, preserveRichScroll, richScrollFollows, followRichScroll, releaseRichScroll } from "../message-rich";
import { mountOffers } from "../offer-choices";
import { mountConversationScroll, passWheelUnder } from "../conversation-scroll";
import { messagePlace } from "../message-place";
import { unreadInTail, unreadLine } from "../unread-divider";
import { measureMessagePreviews, messagePreviewMeasure } from "../message-preview";
import { messageTooltip } from "../message-tooltip";
import { mountComposerQuote, selectionQuote, showQuoted } from "../message-quote";

import { onAvatarChange } from "../avatar";
import "../background-questions.css";
import type { BackgroundQuestions } from "../background-questions";
import { RAPHAEL_ID, faceHTML, liveWords, memberPlaceholder, unreadFromIn } from "../members";
import { createMembers } from "../members-shell";
import { createProactive } from "../proactive";
import { livePlan, outHTML, planHTML } from "../proactive-cards";
import { createDraftPanel, hasDrafts } from "../member-draft";
import { mountBackgroundQuestions } from "../background-mount";
import { TYPED, VOICE, exchangeTurn, newestMatch, oldestId, sourceOf, startedTurns, threadItems, threadOrder, visibleTurn, waitingTurn } from "../conversation";
import { carryCardInputs, mountConversationCardActions } from "../conversation-card-actions";
import { carryMoved } from "../typed-carry";
import { mountPages } from "../page-card";
import { mountMessageMetadata } from "../message-metadata";
import { keepPageAnswer, pageAnswers } from "../page-answers";
import { mountOwnerQuestions, questionWaits } from "../owner-questions";
import { standingQuestions } from "../standing-question";
import { mountWaitingCards } from "../waiting-cards";
import { approvalHTML } from "../approval";
import { permissionFor } from "../permission-card";
import { memberAccent, memberColor, memberSwitch, paintOwnerBubble } from "../owner-bubble";
import type { PeerChatView } from "../peer-chat";
import { openMemberConversation } from "../subagent-chat";
import { describeError } from "../format";
import { CHATGPT_USAGE_URL, CLAUDE_USAGE_URL } from "../cli-brains";
import { CLIS } from "../cli-list";
import { subscriptionName } from "../usage-blocks";
import { quotaWarningText, type QuotaWarning } from "../quota-warning";
import { createCliSignin, signinRetry } from "../cli-signin";
import { loadingHTML } from "../loading";
import {
  type TimelineState,
  type TurnLook,
  emptyTimelineState,
  forgetReruns,
  updateLiveTimes,
  hasWorkerTask,
  isLive,
  markSeen,
  noteTaskEnds,
  stoppableWork,
  knownFiles,
  fileLinks,
  safeMediaSrc,
  signinOf,
  turnDoer,
  turnHTML,
  wantsRefresh,
} from "../timeline";
import type { PageArgument, AgentQuestion, AgentTurn, AppContext, CliBrainId, GroupDraft, Member, MemberDraft, MessageQuote, OwnerQuestion, Page, TurnAttachment } from "../types";
import { closeAndPress } from "../dismissals";
import { isTrayAction } from "../tray-open";
import { btn, closeMenu, copyButton, esc, ico, iconButton, infoMs, openMenu, patchHTML, toaster } from "../ui";
import { askInChat } from "../chat-ask";
import { createRoomPane, currentRoomId, openGroupChat, roomExists } from "../group-chats";
import { bindComposerVoice } from "../composer-voice";
import { bindComposerPrediction, bindComposerRow, bindPageComposer, composerFailure, composerHTML, openWaitingFileMenu } from "../chat-composer";
import { mountRichField, richFieldOf } from "../composer-rich-field";
import { mountMemberSettings, mountMemberTools } from "../composer-member";

import { bindComposerHistory, unsentEntry } from "../composer-history";
import { bindComposerLearning, learnComposerCorrections } from "../composer-learning";
import { mountDesktopViewer } from "../desktop-viewer";
import "../agent.css";
import "../members.css";
import { raphaelName } from "../raphael";

const BOTTOM_SLACK_PX = 80;
const REFRESH_DELAY_MS = 150;
const STOP_RECHECK_MS = 15_000;
const T3_ARMS_AFTER_MS = 600;
const HEARING_MAX_MS = 120_000;

export { ATTACH_MAX, FILE_MAX_BYTES, TOTAL_MAX_BYTES, attachRefusal, base64Of };
export const IMAGE_MAX_BYTES = FILE_MAX_BYTES;
export const PDF_MAX_BYTES = FILE_MAX_BYTES;
export const PDF_TYPE = "application/pdf";
export const PICKER_ACCEPT = "";
export const attachmentType = fileMime;
export const attachLimit = attachmentLimit;
export type { ComposerFile } from "../composer-drafts";
export { TYPED_MAX_CHARS, typedQuestion, wireAttachments, sendsOnEnter };

export function draftText(arg: PageArgument | undefined): string | null {
  if (typeof arg !== "string" || !arg.startsWith("draft:")) return null;
  return arg.slice("draft:".length).slice(0, TYPED_MAX_CHARS);
}

export function createAgent(app: AppContext, places?: {
  changed(): void;
  resolved(member: number, conversation: number): void;
}): Page & {
  sidebar: HTMLElement; loadSidebar(): Promise<void>; settingsOf(): number | null;
  conversationShown(): boolean;
  keepNavigationPlace(): boolean;
  placeKnown(): boolean;
  currentChatPlace(): ChatPlace; chatPlaceExists(place: ChatPlace): boolean; showChatPlace(place: ChatPlace): void;
} {
  const el = document.createElement("div");
  el.className = "page page-agent";
  el.dataset.page = "agent";
  el.hidden = true;
  el.innerHTML =
    `<section class="mb-chat">` +
    `<div class="page-head mb-head" data-window-drag><h1 class="mb-h1">${esc(t("agent.title"))}</h1><span class="mb-head-l">` +
    iconButton("steps", t("status.idle"), ' data-act="status" aria-haspopup="menu" aria-expanded="false" data-level="idle"', "ra-tool status-light") +
    `</span><span class="mb-head-c"></span><div class="ra-tools">${iconButton("share", t("template.export"), ' data-act="share-member" aria-haspopup="menu" aria-expanded="false" hidden', "ra-tool")}` +
    `</div></div>` +
    `<div class="ra-find" hidden></div>` +
    `<div class="ra-stage">` +
    `<div class="ra-scroll"><div class="ra-col"><div class="ra-older" hidden></div><ol class="thread"></ol><p class="ra-none" hidden></p></div></div>` +
    `<div class="ra-wait" hidden></div>` +
    `<div class="ra-dock"></div>` +
    `</div>` +
    `</section>`;
  const heading = el.querySelector<HTMLElement>("h1")!;
  const statusButton = el.querySelector<HTMLElement>('[data-act="status"]')!;
  const shareButton = el.querySelector<HTMLElement>('[data-act="share-member"]')!;
  const find = el.querySelector<HTMLElement>(".ra-find")!;

  const stage = el.querySelector<HTMLElement>(".ra-stage")!;
  const scroller = el.querySelector<HTMLElement>(".ra-scroll")!;
  const older = el.querySelector<HTMLElement>(".ra-older")!;
  const thread = el.querySelector<HTMLOListElement>(".thread")!;
  const reportSlot = document.createElement("div");
  reportSlot.className = "sr-slot";
  thread.after(reportSlot);
  let reportFrom = 0;
  const reading = keepReadingPlace(scroller, ".thread > li");
  const none = el.querySelector<HTMLElement>(".ra-none")!;
  const wait = el.querySelector<HTMLElement>(".ra-wait")!;
  const dock = el.querySelector<HTMLElement>(".ra-dock")!;
  let waiting: BackgroundQuestions | null = null;
  const backgroundSlot = document.createElement("div");
  backgroundSlot.className = "ra-bgq";
  backgroundSlot.dataset.mount = "background-questions";

  let visible = false;
  let unreadFrom: number | null = null, lineFrom: number | null = null;
  let unreadCaptured = false;
  let openingThread = true;
  let composerBrain: ReturnType<typeof mountMemberSettings>["brain"] | undefined;
  let composerFolder: ReturnType<typeof mountMemberSettings>["folder"] | undefined;
  const chosenConversations = new Map<number, number>();
  let unreadStatusVisit: number | undefined;
  const contextReading = createContextReading({ usageContext: async id => api.usageContext(id), changed: () => members.refreshContext() });
  const conversationShown = (): boolean => !memberChat.hidden && !members.settings.isOpen() && !desktop.expanded() && !pagesHost.shown() && !peer;
  const members = createMembers({
    conversationShown,
    app,
    context: () => contextReading.current(),
    onOpenConversation: (member, conversation, turn) => openConversation(member, conversation, turn),
    onOpenPage: (_member, page) => void openLibraryPage(page),
    conversationOf: member => chosenConversations.get(member),
    syncAttachments: () => attachmentMedia.sync(), desktop: () => desktop,
    cards: () => ({ signin: state.signin, taskState: proactive.taskState, proposalOf: proactive.proposalOf }),
    jumpQuote: quote => { void jumpQuote(quote).catch(err => toaster.info(describeError(err))); },
    visible: () => visible,
    onReadThread: member => {
      if (unreadStatusVisit === member.id) {
        unreadStatusVisit = undefined;
        statusLight.opened(member.id, conversationId());
      }
      if (unreadCaptured) return;
      unreadCaptured = true;
      unreadFrom = unreadFromIn(member, conversationId());
      if (loadedThread) {
        render();
        if (needsUnreadHistory()) { void load(true); return; }
        finishOpening();
      }
      holdOpening();
    },
    onOpenThread: statusConversationOpened,
    focusHeader: () => conversationButton.focus({ preventScroll: true }),
    onDetailsChange: open => { conversationButton.setAttribute("aria-expanded", String(open)); queueMicrotask(() => open && visible && !roomPane.active ? desktop.show() : desktop.sync()); },
    onSelect: (_id, sameThread) => {
      if (!sameThread) { switchThread(); app.go("agent"); return; }
      if (openingThread) openedAt = Date.now();
      roomPane.close(); app.go("agent"); void load(false); focusComposer();
    },
    onUpdate: () => {
      statusLight.draw();
      composerBrain?.draw();
      drawQuotas();
      composerFolder?.draw();
      drawComposer();
      drawDock();
      drawFaces();
      drawConversation();
      draftPanel.redraw();
      if (visible && !scroller.hidden) drawThread();
    },
  });
  el.prepend(members.column);
  el.append(members.details, members.settings.el);
  let screenOf = (): number => members.current();
  const desktop = mountDesktopViewer(members.details, () => screenOf(), {
    timeline: el, conversation: () => conversationId(),
    name: () => members.nameOf(screenOf()),
    closePanel: () => members.setDetails(false),
    openPanel: () => { if (!members.settings.isOpen()) members.computer(); }, panelVisible: () => !members.settings.isOpen() && members.detailsOpen() && members.details.dataset.detailsTab === 'computer',
    detailsOpen: () => members.detailsOpen(),
    changed: () => { if (visible && !scroller.hidden) drawThread(); },
    trySkill: text => void send({ text }),
    showConversation: () => app.go("agent"),
    stop: (turnId, button) => {
      return (sideChatAt(button)?.actions ?? actions).stopTurn(turnId);
    },
  });
  members.settings.attachComputerSettings(desktop.computerSettings, desktop.settingsShown);
  members.details.addEventListener('member-panel-tab', () => { if (visible && !roomPane.active) desktop.show(); desktop.sync(); });
  const detailsScrim = document.createElement("div");
  detailsScrim.className = "mb-det-scrim";
  detailsScrim.innerHTML = '<span class="mb-det-scrim-row" data-window-drag></span>';
  detailsScrim.setAttribute("aria-hidden", "true");
  detailsScrim.addEventListener("click", event => {
    if (!desktop.expanded()) closeAndPress(event, detailsScrim, () => members.setDetails(false), conversationButton);
  });
  el.insertBefore(detailsScrim, members.details);
  if (members.detailsOpen()) el.dataset.det = "open";
  el.querySelector(".mb-head-l")!.append(members.picker);
  const head = document.createElement("div"); head.className = "conversation-head";
  const conversationButton = document.createElement("button");
  conversationButton.type = "button"; conversationButton.className = "btn conversation-trigger";
  members.details.id = "member-details";
  conversationButton.setAttribute("aria-controls", members.details.id);
  conversationButton.setAttribute("aria-expanded", String(members.detailsOpen()));
  conversationButton.append(members.pill);
  head.append(conversationButton);
  head.hidden = true;
  let named = false;
  void members.ready().then(() => { named = true; head.hidden = false; drawComposer(); places?.changed(); void proactive.load(); });
  el.querySelector(".mb-head-c")!.append(head);
  const statusLight = mountStatusLight(statusButton, {
    roster: () => members.roster(),
    face: member => faceHTML(member, 22, { moving: true }),
    task: conversation => proactive.taskOf(conversation ?? undefined)?.title,
    out: member => proactive.outIn(member)?.conversation_id,
    open: openWaiting,
  });
  const raphaelMember = () => members.roster().find(member => member.id === RAPHAEL_ID);
  const memberChat = el.querySelector<HTMLElement>(".mb-chat")!;
  const openSide = () => sideChatAt(members.details.querySelector(".side-chat") ?? members.details);
  const proactive = createProactive({
    el: memberChat, head, trigger: conversationButton, headLeft: el.querySelector<HTMLElement>(".mb-head-l")!, headRight: el.querySelector<HTMLElement>(".ra-tools")!, column: el.querySelector<HTMLElement>(".ra-col")!, scroller,
    sidebarTop: members.column.querySelector<HTMLElement>(".mb-top"),
    ready: () => named,
    raphael: raphaelMember,
    inRaphael: () => members.current() === RAPHAEL_ID,
    shown: () => visible && windowVisible() && currentRoomId() === null,
    conversation: () => chosenConversations.get(members.current()),
    mainConversation: () => raphaelMember()?.main_conversation_id ?? conversationCache.get(RAPHAEL_ID)?.find(item => item.is_default && !item.task)?.id,
    feedUnread: () => { const raphael = raphaelMember(); return !!raphael && unreadFromIn(raphael, raphael.main_conversation_id ?? undefined) !== null; },
    face: (id, size) => members.faceOf(id, size),
    openConversation: id => openConversation(RAPHAEL_ID, id),
    openRaphael: () => app.go("agent", "raphael"),
    openMember: id => members.select(id),
    redraw: () => { presentationVersion++; statusLight.draw(); drawComposerTask(); if (visible && !scroller.hidden) { render(); desktop.sync(); greetIfSilent(); } openSide()?.draw(); },
    refresh: () => scheduleRefresh(),
    reread: () => { wholeReadDue(RAPHAEL_ID); scheduleRefresh(); },
  });
  screenOf = () => (members.current() === RAPHAEL_ID ? proactive.taskOf(conversationId())?.out : undefined) ?? members.current();
  document.addEventListener("visibilitychange", proactive.draw);
  const conversationCache = new Map<number, ConversationInfo[]>();
  let readingTarget: { member: number; conversation?: number; id: number; quiet: boolean } | undefined;
  const quotaHost = document.createElement("div"); quotaHost.className = "quota-chips";
  quotaHost.hidden = true;
  const modelHost = document.createElement("div"); modelHost.className = "model-chips";
  const outHost = document.createElement("div"); outHost.className = "model-chips";
  let quotas: { provider: string; reset_at_ms: number | null }[] = [];
  let lows: (QuotaWarning & { until?: number })[] = [];
  const quotaClosed = new Set<string>();
  const quotaKey = (q: { provider: string; reset_at_ms: number | null }): string => `quota:${q.provider}:${q.reset_at_ms ?? ""}`;
  const lowKey = (w: QuotaWarning): string => `low:${w.provider}:${w.period}:${w.resets_at ?? ""}`;
  const quotaClose = (key: string): string => iconButton("x", t("common.close"), ` data-act="quota-close" data-quota="${esc(key)}"`, "quota-close");
  let quotaTimer: ReturnType<typeof setTimeout> | undefined;
  let signinLost: { cli: CliBrainId; name: string; cause: "expired" | "signed_out" }[] = [];
  const SIGNIN_KEYS = Object.fromEntries(CLIS.map((cli, index) => [cli.id, -1 - index])) as Record<CliBrainId, number>;
  const conversationId = (): number | undefined => chosenConversations.get(memberId());
  function statusConversationOpened(): void {
    if (!visible || roomPane.active || members.settings.isOpen() || pagesHost.shown()) return;
    const member = members.current();
    if (members.loaded()) statusLight.opened(member, conversationId());
    else unreadStatusVisit = member;
  }
  const belongs = (sent: { member: number; conversationId?: number }): boolean => sent.member === memberId() && sent.conversationId === conversationId();
  const destinationOf = (_member: number, conversation: number | undefined): { conversationId?: number } =>
    conversation === undefined ? {} : { conversationId: conversation };

  function drawConversation(): void {
    composerBrain?.draw();
    composerFolder?.draw();
    drawTitleLabel();
    proactive.draw();
  }

  function drawTitleLabel(): void {
    const name = members.member().name;
    const working = liveStates().get(memberId()) === "computer" ? ` · ${t("desktop.working")}` : "";
    const label = name + working, tip = name + working;
    if (conversationButton.getAttribute("aria-label") !== label) conversationButton.setAttribute("aria-label", label);
    if (conversationButton.title !== tip) conversationButton.title = tip;
  }
  window.addEventListener("slime-activity", () => drawTitleLabel());

  const conversationsDirty = new Set<number>();
  let slashStale = false;
  async function readConversations(member: number, fromEvent = false): Promise<void> {
    conversationsDirty.delete(member);
    try {
      const fetch = () => api.core<{ conversations: ConversationInfo[] }>("conversations.list", member === RAPHAEL_ID ? { member_id: member, tasks: true } : { member_id: member });
      const result = await (fromEvent ? eventRead(`conversations.list:${member}`,fetch,app) : fetch());
      if (!Array.isArray(result?.conversations)) return;
      const previous = conversationCache.get(member);
      const same = JSON.stringify(previous) === JSON.stringify(result.conversations);
      conversationCache.set(member, result.conversations);
      const chosen = chosenConversations.get(member);
      const available = new Set(result.conversations.map(c => c.id));
      const missing = new Set((previous ?? []).filter(c => !available.has(c.id)).map(c => c.id));
      if (chosen !== undefined && !available.has(chosen)) missing.add(chosen);
      for (const id of missing) {
        const removed = draftKey(member, id);
        discardComposerDraft(removed);
        if (composerKey === removed) { composerKey = "deleted"; clearTimeout(draftTimer); }
      }
      if (!result.conversations.some(c => c.id === chosen)) {
        const next = newestConversation(result.conversations.filter(c => !c.task));
        if (next) {
          chosenConversations.set(member, next.id);
          if (chosen === undefined) places?.resolved(member, next.id);
        }
        else chosenConversations.delete(member);
      }
      if (member === memberId() && composerKey !== draftKey()) {
        saveComposerDraft();
        const transient = composerKey === `${member}:main` && chosen === undefined ? restored.get(composerKey) : undefined;
        if (transient) {
          keepDraft(draftKey(), mergeDrafts(savedDraft(draftKey()), transient));
          setNotSent(draftKey(), notSent.get(composerKey) ?? notSent.get(draftKey()));
          discardComposerDraft(composerKey);
        }
        input.value = ""; files = []; missingFiles = []; composerQuote = undefined;
        loadComposerDraft(); drawQuote(); drawFile(); fit();
      }
      if (same && chosen === chosenConversations.get(member)) return;
      if (member === memberId()) drawConversation();
      window.dispatchEvent(new CustomEvent("conversation-opened", { detail: member }));
    } catch { }
  }

  function openWaiting(member: number, conversation: number | null, chat?: string): void {
    if (roomPane.active) roomPane.close();
    if (conversation === null) members.select(member);
    else openConversation(proactive.taskOf(conversation) ? RAPHAEL_ID : member, conversation);
    if (chat) {
      proactive.leavePane();
      members.sideChat(undefined, undefined, chat);
    }
  }

  function openConversation(member: number, id: number, turnId?: number, quiet = false, keepDetailsTab = false): void {
    const changed = memberId() !== member;
    if (!changed && !roomPane.active && conversationId() === id && turnId === undefined) {
      members.select(member, keepDetailsTab);
      return;
    }
    chosenConversations.set(member, id);
    readingTarget = turnId === undefined ? undefined : { member, conversation: id, id: turnId, quiet };
    if (changed) members.select(member, keepDetailsTab);
    else {
      switchThread(); places?.changed();
      if (!quiet) { statusConversationOpened(); members.readCurrent(); }
    }
    drawConversation();
    window.dispatchEvent(new CustomEvent("conversation-opened", { detail: member }));
  }

  conversationButton.addEventListener("click", () => {
    if (!desktop.expanded()) members.setDetails(!members.detailsOpen());
  });
  window.addEventListener("conversations-changed", (event) => {
    const member = (event as CustomEvent<number>).detail;
    if (!visible) { conversationsDirty.add(member); return; }
    const old = conversationId();
    void readConversations(member,true).then(() => {
      if (visible && member === memberId() && old !== conversationId()) switchThread();
    });
  });

  function drawQuotas(): void {
    clearTimeout(quotaTimer);
    const now = Date.now(); quotas = quotas.filter(q => q.reset_at_ms === null || q.reset_at_ms > now);
    lows = lows.filter(w => (!w.resets_at || w.resets_at * 1000 > now) && (w.until === undefined || w.until > now));
    const low = lows.filter(w => !quotas.some(q => q.provider === w.provider) && !quotaClosed.has(lowKey(w)));
    const full = quotas.filter(q => !quotaClosed.has(quotaKey(q)));
    if (visible && document.hasFocus()) for (const w of low) w.until ??= now + infoMs(quotaWarningText(w, now));
    const time =(ms: number): string => new Intl.DateTimeFormat(getLocale(), { hour: "numeric", minute: "2-digit" })
      .formatToParts(new Date(ms)).map(part => part.type === "dayPeriod" ? `${part.value} ` : part.value).join("").trim();
    const newest = turns.find(turn => turn.id === latestAnsweredId()), mended = newest ? signinOf(newest)?.cli : undefined;
    const lost = signinLost.filter(item => item.cli !== mended);
    const fastOff = composerBrain?.fastOff() ?? "", fastKey = `fast:${fastOff}`;
    if (fastOff) for (const key of quotaClosed) if (key.startsWith("fast:") && key !== fastKey) quotaClosed.delete(key);
    const fast = fastOff && !quotaClosed.has(fastKey) ? fastChipHTML(fastOff, fastKey) : "";
    patchHTML(quotaHost, fast + full.map(q => `<span class="quota-chip" role="status">${ico("clock")}<span>${esc(t("chat.quota", { p0: subscriptionName(q.provider) }))}${q.reset_at_ms ? esc(t("chat.quotaReset", { p0: time(q.reset_at_ms) })) : ""}</span>${quotaClose(quotaKey(q))}</span>`).join("") +
      low.map(w => `<span class="quota-chip quota-warning" role="status">${ico("clock")}<span>${esc(quotaWarningText(w, now))}</span>${quotaClose(lowKey(w))}</span>`).join("") +
      lost.map(signinChipHTML).join(""));
    quotaHost.hidden = !fast && full.length === 0 && low.length === 0 && lost.length === 0;
    if (quotaHost.hidden) quotaHost.remove();
    else if (composer.firstElementChild !== quotaHost) composer.prepend(quotaHost);
    const next = Math.min(...quotas.map(q => q.reset_at_ms ?? Infinity), ...low.map(w => Math.min(w.until ?? Infinity, w.resets_at ? w.resets_at * 1000 : Infinity)));
    if (Number.isFinite(next)) quotaTimer = setTimeout(drawQuotas, Math.min(2_147_483_647, Math.max(1, next - now)));
  }
  function fastChipHTML(off: string, key: string): string {
    const credits = off === "extra_usage_disabled";
    return `<div class="quota-chip signin-chip fast-chip" role="status">${ico("alert")}<span>${esc(t(credits ? "chooser.fastNeedsCredits" : "chooser.fastUnavailable"))}</span>` +
      `${credits ? btn(esc(t("brains.manageUsage")), "sm", ' data-act="claude-usage"') : ""}${quotaClose(key)}</div>`;
  }
  function signinChipHTML(item: { cli: CliBrainId; name: string; cause: "expired" | "signed_out" }): string {
    const phase = state.signin.get(SIGNIN_KEYS[item.cli]);
    const words = phase === "waiting" ? t("brains.signinWaiting") : phase === "done" ? t("brains.signinDone") : phase === "stopped" ? t("brains.signinFailed")
      : t(item.cause === "expired" ? "brains.signinLost" : "brains.signinNone", { p0: item.name });
    const button = phase === "waiting" ? btn(esc(t("common.cancel")), "sm", ` data-act="notice-signin-cancel" data-cli="${item.cli}"`)
      : phase === "done" ? "" : btn(esc(t(item.cause === "expired" ? "conn.relogin" : "brains.signinFirst")), "sm", ` data-act="notice-signin" data-cli="${item.cli}"`);
    return `<div class="quota-chip signin-chip" role="status" data-cli="${item.cli}" data-phase="${phase ?? "idle"}">${ico("alert")}<span>${esc(words)}</span>${button}</div>`;
  }
  async function readSignin(): Promise<void> {
    try {
      const { clis } = await api.brainsCli();
      signinLost = clis.flatMap(row => row.sign_in_lost === "expired" || row.sign_in_lost === "signed_out" ? [{ cli: row.id, name: row.name, cause: row.sign_in_lost }] : []);
      drawQuotas();
    } catch { }
  }
  quotaHost.addEventListener("click", event => {
    const act = (event.target as Element).closest<HTMLElement>("[data-act]"), cli = act?.dataset.cli as CliBrainId | undefined;
    if (act?.dataset.act === "quota-close") { quotaClosed.add(act.dataset.quota ?? ""); drawQuotas(); composer.querySelector<HTMLElement>(".cmp-input")?.focus(); return; }
    if (act?.dataset.act === "claude-usage") { void api.openExternalUrl(CLAUDE_USAGE_URL).catch(error => toaster.info(describeError(error))); return; }
    if (!act || !cli || !(cli in SIGNIN_KEYS)) return;
    if (act.dataset.act === "notice-signin") void signin.start(SIGNIN_KEYS[cli], cli);
    else if (act.dataset.act === "notice-signin-cancel") void signin.cancel(SIGNIN_KEYS[cli], cli);
  });
  async function readQuotas(): Promise<void> {
    try { const result = await api.core<{ quotas: typeof quotas }>("quota.list"); if (Array.isArray(result?.quotas)) { quotas = result.quotas; drawQuotas(); } } catch { }
  }
  const memberId = (): number => members.current();
  const inRaphael = (): boolean => memberId() === RAPHAEL_ID;
  drawConversation();

  let peer: PeerChatView | null = null;
  const roomPane = createRoomPane(app, () => {
    el.classList.remove("is-room"); memberChat.hidden = false;
    el.querySelector(".mb-head-l")!.append(members.picker);
    if (visible) { showDrop(); members.show(); desktop.show(); proactive.draw(); }
  }, () => { if (visible) { attachmentMedia.sync(); previews.sync(); } });
  el.append(roomPane.el);
  window.addEventListener("raphael:open-room", event => {
    if (!el.isConnected) return;
    prediction.clear();
    latestMessages.reset();
    unreadFrom = lineFrom = null;
    unreadCaptured = false;
    openingThread = true;
    reading.cancel();
    if (!roomPane.active) input.value = input.value;
    desktop.hide(true);
    if (pagesHost.shown()?.kind === "file") pagesHost.close();
    hideDrop(); el.classList.add("is-room"); memberChat.hidden = true;
    roomPane.el.querySelector(".room-picker")!.append(members.picker);
    members.show();
    void members.load();
    fileSend.cancel();
    void roomPane.open((event as CustomEvent<{roomId:number}>).detail.roomId); proactive.draw();
  });

  const composer = document.createElement("form");
  composer.className = "composer";
  composer.noValidate = true;
  composer.innerHTML = composerHTML(true);
  const input = mountRichField(composer.querySelector<HTMLElement>(".cmp-input")!);
  const prediction = bindComposerPrediction(input);
  const pageDraft = bindPageComposer(input);
  const correctionLearning = bindComposerLearning(input);
  const commandRunner = { go: (page: "settings", argument: PageArgument) => app.go(page, argument),
    send: (text: string) => { input.value = text; void send(); }, skillReport: () => void showSkillReport(),
    sideChat(question?: string) {
      const quote = input.value.trim() ? undefined : composerQuote;
      if (quote) { composerQuote = undefined; drawQuote(); saveComposerDraft(); }
      members.sideChat(question, quote);
    } };
  async function showSkillReport(): Promise<void> {
    const id = memberId(), conversation = conversationId();
    if (await drawSkillReport(reportSlot, scroller, id, () => id === memberId() && conversation === conversationId())) reportFrom = newestDrawn;
  }
  const manageMember = (tab: "tools" | "skills"): void => { app.go("agent", `member-settings:${memberId()}`); members.settings.showNavView(tab); };
  const tools = mountMemberTools(composer, input, {
    member: () => members.member(), update: (id, patch, origin) => members.update(id, patch, origin),
    app: { go: (page, argument) => app.go(page, argument), onEvent: handler => app.onEvent(handler) },
    manage: manageMember, commands: commandRunner, scope: app, skillsRead: () => { presentationVersion++; render(); },
  }, () => { picker.value = ""; picker.click(); });
  const slashMenu = tools.slash;
  ({ folder: composerFolder, brain: composerBrain } = mountMemberSettings(composer, () => members.member(), {
    onEvent: handler => app.onEvent(handler), changed: () => { drawModelLine(); greetIfSilent(); drawQuotas(); },
  }));
  const attachButton = composer.querySelector<HTMLElement>(".cmp-attach")!;
  bindComposerRow(composer);
  modelHost.addEventListener("click", event => { if ((event.target as Element).closest("[data-model-missing]")) composer.querySelector<HTMLButtonElement>(".cmp-model .mp-trigger")?.click(); });
  const sendButton = composer.querySelector<HTMLButtonElement>(".cmp-send")!;
  const fileChip = composer.querySelector<HTMLElement>(".cmp-file")!;
  const picker = composer.querySelector<HTMLInputElement>(".cmp-picker")!;
  fileChip.addEventListener("contextmenu", event => {
    const chip = (event.target as Element).closest<HTMLElement>(".cmp-chip[data-file]"), file = files.find(item => String(item.id) === chip?.dataset.file);
    if (!chip || !file) return;
    event.preventDefault();
    openWaitingFileMenu(chip, { x: event.clientX, y: event.clientY }, file, () => removeFile(file.id));
  });
  const hideTooltip = messageTooltip(el);
  const paintQuote = mountComposerQuote(composer, () => { composerQuote = undefined; drawQuote(); focusComposer(); });
  const onQuote = (quote: MessageQuote) => { composerQuote = quote; drawQuote(); focusComposer(); };
  const { hide: hideSelection } = selectionQuote({ host: el, thread, active: () => visible && conversationShown(), onQuote, side: quote => members.sideChat(undefined, quote),
    author: message => message.matches(".bubble") ? t("chat.you") : members.nameOf(memberId()),
  });
  const drawOffers = mountOffers(thread, onQuote, send,
    () => composer.inert || !visible || roomPane.active || !!composer.hidden || answers.pending);

  const askCard = document.createElement("div");
  askCard.className = "ask-card-host";
  askCard.hidden = true;
  askCard.setAttribute("role", "group");
  const draftPanel = createDraftPanel({
    groups: () => members.groups(),
    onConfirm: (edited, groups) => void answer(true, false, edited, groups),
    onCancel: () => void answer(false),
  });

  let turns: AgentTurn[] = [];
  let pendingQuestions: { member: number; conversation?: number; questions: OwnerQuestion[]; commands?: number } | undefined;
  const pendingHere = (): OwnerQuestion[] => pendingQuestions?.member === memberId() && pendingQuestions.conversation === conversationId() ? pendingQuestions.questions : [];
  let range = new HistoryRange();
  let libraryReturn: LibraryVisit | null = null;
  let loadingEarlier = false;
  let failure: (() => string) | null = null;
  let pending = false;
  let loads = 0;
  let loadedThread = false;
  const REMEMBERED_THREADS = 12;
  const remembered = new Map<string, { turns: AgentTurn[]; range: HistoryRange }>();
  let shownThread = "";
  const greetAsked = new Set<number>();
  let hadTurns = false;
  const state: TimelineState = emptyTimelineState();
  const attachmentMedia = createAttachmentMedia(el, id => api.core("attachments.get", { id }));
  const previews = createLinkPreviews(scroller, url => api.core<LinkPreview | null>("links.preview", { url }), el);
  const signin = createCliSignin({
    phases: state.signin,
    redraw: () => { drawQuotas(); if (visible) render(); openSide()?.draw(); },
    retry: async key => {
      const cli = (Object.keys(SIGNIN_KEYS) as CliBrainId[]).find(name => SIGNIN_KEYS[name] === key);
      const turnId = cli ? look().regenerateTurnId : key;
      const turn = turns.find(item => item.id === turnId);
      const side = openSide();
      const asked = !turn && !cli ? side?.turns().find(item => item.id === turnId) : undefined;
      if (side && asked && asked.status === "error" && signinRetry(asked).kind === "ask") { await side.actions.regenerateTurn(asked); void readSignin(); return; }
      if (!turn || turn.status !== "error" || look().regenerateTurnId !== turn.id || (cli && signinOf(turn)?.cli !== cli)) { void readSignin(); return; }
      if (signinRetry(turn).kind === "ask") await actions.regenerateTurn(turn);
      void readSignin();
    },
  });
  const measureAllMessages = messagePreviewMeasure(thread, scroller);
  const messageResize = typeof ResizeObserver === "function" ? new ResizeObserver(measureAllMessages.resize) : null;
  void document.fonts?.ready.then(measureAllMessages);
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let ticker: ReturnType<typeof setInterval> | null = null;
  let hearing: { since: number; after: number | null; member: number; conversation?: number } | null = null;
  let hearingTimer: ReturnType<typeof setTimeout> | undefined;
  let stopRecheck: ReturnType<typeof setTimeout> | undefined;
  const stoppingComposerTasks = new Set<string>();
  const voiceConversationId = (member: number): number | undefined =>
    conversationCache.get(member)?.find(c => c.is_default)?.id ?? conversationCache.get(member)?.[0]?.id;
  const hearingBelongs = (): boolean => hearing !== null && hearing.member === memberId() && conversationId() === hearing.conversation;
  let files: ComposerFile[] = [];
  let fileIds = 0;
  let missingFiles: TurnAttachment[] = [];
  let composerQuote: MessageQuote | undefined;
  const restored = new Map<string, ComposerDraft>();
  const notSent = new Map<string, { reason: string | null; retry?: () => void }>();
  const draftKey = (member = memberId(), conversation = conversationId()): string => `${member}:${conversation ?? "main"}`;
  let composerKey = draftKey();
  let draftTimer: ReturnType<typeof setTimeout> | undefined;
  function saveComposerDraft(): void {
    clearTimeout(draftTimer);
    if (composerKey === "deleted") return;
    keepDraft(composerKey, { answer: answers.sent, ...(voiceControls.phase ? { text: input.value, pageId: pageDraft.pageId } : unsentEntry(input, pageDraft.pageId)), files: [...files], missing: [...missingFiles], quote: composerQuote, dictation: correctionLearning.snapshot() });
  }
  function keepDraft(key: string, draft: ComposerDraft | undefined): void {
    if (draft && (draft.text.trim() || draft.files.length || draft.missing.length || draft.quote || draft.answer)) restored.set(key, draft);
    else restored.delete(key);
    if (draft) {
      const save = () => { if (restored.get(key) === draft) keepDraft(key, draft); };
      keepPageAnswer(draft, save);
      keepFileReads(draft, save);
    }
    writeDraftWords(`member:${key}`, draft ? { text: wholeLinks(draft.text), quote: draft.quote, pageId: draft.pageId } : undefined);
  }
  function savedDraft(key: string): ComposerDraft | undefined {
    const words = restored.has(key) ? undefined : readDraftWords<MessageQuote>(`member:${key}`);
    return words ? { files: [], missing: [], ...words } : restored.get(key);
  }
  const permissionInput = typedPermission(memberChat, scroller, input, () => toaster.info(t("perm.useCard")));
  function loadComposerDraft(): void {
    composerKey = draftKey();
    input.dispatchEvent(new Event("composer-draft-restored"));
    returnUnjudged("member:", composerKey);
    const saved = savedDraft(composerKey);
    answers.restore(saved?.answer);
    if (saved) {
      restoreDraft(saved, false);
      input.setSelectionRange(input.value.length, input.value.length);
    }
    drawNotSent();
  }
  function discardComposerDraft(key: string): void { keepDraft(key, undefined); setNotSent(key); }
  function setNotSent(key: string, failure?: { reason: string | null; retry?: () => void }): void {
    if (failure) notSent.set(key, failure); else notSent.delete(key);
    if (key === composerKey) drawNotSent();
  }
  const drawNotSent = (key = composerKey): void => composerFailure(composer, notSent.get(key), () => { answers.dismiss(); setNotSent(key); });
  window.addEventListener("pagehide", saveComposerDraft);
  let attachmentEpoch = 0;
  const reads = composerFiles(composer, (file, failed) => {
    if (failed) files = files.filter(item => item !== file);
    drawFile();
  });
  let drop: ReturnType<typeof mountStageDrop> | undefined;
  const showDrop = () => drop ??= mountStageDrop(stage, () => composer.hidden ? (draftPanel.el.hidden ? askCard : draftPanel.el) : composer, list => { void attachAll(list); });
  const hideDrop = () => { drop?.dispose(); drop = undefined; };
  const dropResize = typeof ResizeObserver === "function" ? new ResizeObserver(() => drop?.measure()) : null;
  const fileChips = new Map<number, HTMLElement>();
  let question: AgentQuestion | null = null;
  const questions = new Map<string, { prompt: AgentQuestion; owner: number }>();
  const answeringQuestions = new Set<string>();
  const armsAt = new Map<string, number>();
  const cardReads = new Map<string, boolean>();
  const arm = (asked: AgentQuestion): AgentQuestion => {
    if (asked.tier === "T3" && !armsAt.has(asked.id)) armsAt.set(asked.id, Date.now() + T3_ARMS_AFTER_MS);
    return asked;
  };
  let answering = false;
  let askingMember: number | null = null;
  let questionOwner = RAPHAEL_ID;
  let searching = false;
  const drawnHTML = new WeakMap<Element, string>();
  const pagesHost = mountPages(thread, { fileRoot: el, place: pageDraft.place, people: () => ({ nameOf: id => members.nameOf(id), colorOf: id => members.colorOf(id) }),
    shell: { fold() { fileSend.sync(); members.foldForPage(); }, unfold() { fileSend.sync(); members.unfoldAfterPage(); }, face: size => members.faceOf(memberId(), size) } });
  mountOwnerQuestions(thread, () => { void load(false); }, () => { const member = memberId(), conversation = conversationId(); return { origin: composer, giveBack: text => giveBack({ text, files: [], missing: [] }, member, conversation, false) }; });
  let newestDrawn = 0;
  let drewOnce = false;
  const actions = mountThreadActions({
    thread, scroller, state, drawn: drawnHTML,
    place: () => ({ member: memberId(), conversationId: conversationId() }),
    key: () => draftKey(),
    shows: belongs,
    visible: () => visible && !roomPane.active,
    alive: () => true,
    turns: () => turns,
    hasLaterTurns: () => range.more,
    pending: () => pendingHere(),
    look: () => look(),
    render: follow => render(follow),
    async settled(place, fromEvent) {
      if (visible && belongs(place)) await load(false, fromEvent);
      else members.changed();
    },
    drop(_place, gone) {
      const ids = new Set(turns.filter(gone).map(item => item.id));
      turns = turns.filter(item => !ids.has(item.id));
      if (unreadFrom !== null && ids.has(unreadFrom)) unreadFrom = null;
      if (lineFrom !== null && ids.has(lineFrom)) lineFrom = null;
    },
    ask: (place, text, files, options) => api.agentAskText(text, files, place.member, { ...options, ...destinationOf(place.member, place.conversationId) }),
    greet: member => api.membersGreet(member),
    giveBack: (draft, place, focus) => giveBack(draft, place.member, place.conversationId, focus),
    nextStep: (turnId, text) => send({ turnId, text }),
    reply: quote => onQuote(quote),
    nameOf: id => members.nameOf(id),
    sending: () => prediction.clear(),
    busy: () => listening || hearingBelongs() || voiceDraft !== null || !!voiceControls.phase,
    searchClosed: () => { if (searching) closeSearch(false); },
    asked: () => question,
    declineAsked: asked => declineLeftQuestion(asked as AgentQuestion | null),
    retracted(place, turn, pending) {
      if (questionOwner === place.member && (turn?.status === "confirm" || pending)) setQuestion(null);
      if (askingMember === place.member) askingMember = null;
    },
    asking(member, on) {
      if (on) askingMember = member;
      else if (askingMember === member) askingMember = null;
    },
    nextFileId: () => ++fileIds,
  });
  const next = createNextMessage(prediction, {
    scope: () => String(memberId()), conversation: () => conversationId(), turns: () => turns,
    own: turn => (turn.scope ?? "private") === "private",
    typed: turn => (turn.scope ?? "private") === "private" && (sourceOf(turn) === TYPED || sourceOf(turn) === VOICE),
    allowed: () => visible && !memberChat.hidden && !members.settings.isOpen() && !desktop.expanded()
      && !pagesHost.shown() && !peer && !composer.hidden && !listening && !hearing && !voiceControls.phase
      && !files.length && !missingFiles.length && !composerQuote && !actions.here().length,
    photos: shown => previews.photos(shown),
  });

  const own = (): AgentTurn[] => startedTurns(turns).filter((turn) => !exchangeTurn(turn));
  const latestMessages = mountConversationScroll<AgentTurn>(scroller, () => visible && !openingThread && conversationShown());
  const waitingCards = mountWaitingCards({ thread, scroller, changed: () => load(false), leavePane: proactive.leavePane,
    questions: () => standingQuestions(turns, pendingHere()), reveal: revealTurn, memberOfCard: () => members.member() });
  const openingPlace = () => messagePlace<AgentTurn>("member:" + threadKey(), unreadFrom);
  const projectTurn = (turn: AgentTurn) => turnHTML(turn, { ...state, cardsShown: new Set() }, false, { ...look(), cardsStand: true });
  passWheelUnder(el.querySelector<HTMLElement>(":scope > .mb-chat > .mb-head")!, scroller.parentElement!);
  const turnWindow = new PagedTranscript(() => range.browsing, () => load(false, true), () => render());
  scroller.addEventListener("conversation-latest", event => {
    if (!range.more && !readingTarget) return;
    event.stopImmediatePropagation();
    void loadLatest();
  });
  const windowMount = mountTranscriptWindow(scroller, thread, turnWindow, { draw: () => render(), older: () => load(true), canOlder: () => range.before !== undefined && !loadingEarlier && !searching });
  let drawingFollows = false;
  let openingWindowTarget: number | undefined;
  mountRichContent(scroller);
  const atBottom = (): boolean => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= BOTTOM_SLACK_PX;
  const newestId = (): number => turns.reduce((max, turn) => Math.max(max, turn.id), 0);
  const isEmpty = (): boolean =>
    !turns.some(visibleTurn) && !actions.here().length && !hearingBelongs() && !(turns.length && proactive.planOf(conversationId()));

  const latestAnsweredId = (): number => range.more ? 0 : answeredId(turns);
  const look = (): TurnLook => {
    const latest = latestAnsweredId();
    const busy = actions.regenerating || actions.here().length > 0 || own().some(stillWorking);
    const last = newestMatch(turns, turn => turn.route !== "owner_input" || !!turn.steering);
    const shared = { ...actions.unfinished(last), regenerateTurnId: busy || range.more ? undefined : latest, waitingForOwner: desktop.waitingForOwner, memberName: members.nameOf, memberFace: (id: number, size = 18) => members.faceOf(id, size), memberAccent: members.accentOf, mentions: members.mentionTargets(),
      skills: skillLinks(slashMenu.skills()),
      answerable: (cardId: string) => question?.id === cardId && !answering, taskState: proactive.taskState, proposalOf: proactive.proposalOf };
    const member = members.member();
    return { ...shared, face: moving => faceHTML(member, 26, { moving }), liveFace: doer => faceHTML(person(doer), 28, { moving: true }), activityLabel: liveWords(member) };
  };
  const person = (id: number | undefined): Member => members.roster().find(one => one.id === id) ?? members.member();
  function setQuestion(next: AgentQuestion | null): void {
    if (next?.chat_id) return;
    if (next) questions.set(next.id, { prompt: next, owner: next.member_id ?? questions.get(next.id)?.owner ?? askingMember ?? RAPHAEL_ID });
    else if (question) { questions.delete(question.id); answeringQuestions.delete(question.id); }
    selectQuestion();
  }

  function selectQuestion(): void {
    const selected = [...questions.values()].find(({ prompt, owner }) => owner === memberId() &&
      (prompt.conversation_id !== undefined ? prompt.conversation_id === conversationId() : conversationCache.get(memberId())?.find(c => c.id === conversationId())?.is_default !== 0));
    question = selected?.prompt ?? null;
    answering = question !== null && answeringQuestions.has(question.id);
    questionOwner = selected?.owner ?? RAPHAEL_ID;
  }

  function drawFaces(): void {
    waitingCards.sync();
    drawComposerTask();
    const member = members.member(), color = memberColor(member);
    paintOwnerBubble(memberChat, color);
    memberChat.style.setProperty("--member-accent", memberAccent(color));
    const { track, knob } = memberSwitch(color), tint = { "--member-accent": memberAccent(color), "--member-switch": track, "--member-knob": knob };
    for (const place of [members.details, members.settings.el]) {
      if (place.dataset.memberSwitch === undefined) place.dataset.memberSwitch = "";
      for (const [name, value] of Object.entries(tint)) if (place.style.getPropertyValue(name) !== value) place.style.setProperty(name, value);
    }
  }

  function waitingSetup(): string | null {
    for (let index = turns.length - 1; index >= 0; index--) for (const card of turns[index]!.secrets ?? []) {
      if (card.platform && card.secret === "bot_token" && (card.state === "pending" || card.state === "failed")) return card.platform;
    }
    return null;
  }

  function drawComposer(): void {
    const setup = waitingSetup();
    const brand: Record<string, string> = { telegram: "Telegram", slack: "Slack", discord: "Discord" };
    const asked = questionWaits(turns, pendingHere());
    const words = setup ? t("chat.askAboutSetup", { p0: brand[setup] ?? setup }) : asked ? t("ownerQuestion.type") : inRaphael() && proactive.taskOf(conversationId()) ? t("proactive.replyTask") : named ? memberPlaceholder(members.member().name) : "";
    const hint = voiceControls.hint() || words;
    if (input.placeholder !== hint) input.placeholder = hint;
    if (!words) input.removeAttribute("aria-label");
    else if (input.getAttribute("aria-label") !== words) input.setAttribute("aria-label", words);
  }

  function drawModelLine(): void {
    const missing = inRaphael() && composerBrain?.answerChosen() === false && loadedThread && isEmpty();
    if (missing === modelHost.isConnected) return;
    if (!missing) { modelHost.remove(); modelHost.replaceChildren(); return; }
    modelHost.innerHTML = `<div class="quota-chip signin-chip model-chip" role="status">${ico("alert")}${modelMissingHTML()}</div>`;
    dock.prepend(modelHost);
  }

  function drawWords(): void {
    heading.textContent = t("agent.title");
    for (const [button, label] of [
      [attachButton, t("composerPlus.label")],
    ] as const) {
      button.setAttribute("aria-label", label);
      button.title = label;
    }
    delete askCard.dataset.id;
    drawConversation();
    askCard.setAttribute("aria-label", t("agent.asking"));
    drawFile();
    drawQuote();
  }

  const fileSend = pendingSend(sendButton, () => ({ files, text: input.value, visit: attachmentEpoch, destination: draftKey(), quote: composerQuote, draftPage: pageDraft.pageId, openPage: pagesHost.shown()?.id }));
  const answerPage = () => pageDraft.pageId ?? pagesHost.shown()?.id;
  const answers = pageAnswers(thread, {
    words: () => ({ text: input.value, pageId: pageDraft.pageId }), changed: fit,
    answerText: () => typedQuestion(wholeLinks(input.value)),
    clear() { input.value = ""; input.dispatchEvent(new Event("composer-draft-restored")); },
    failed: (reason, retry) => setNotSent(composerKey, { reason, retry }),
    settled(refreshThread) { saveComposerDraft(); if (refreshThread) void load(false); },
  });
  const sendable = (): boolean => !answers.pending && missingFiles.length === 0 && typedQuestion(input.value, files.length > 0) !== null;

  function drawFile(): void {
    reads.watch(files);
    fit();
    if (!files.length && !missingFiles.length && fileChip.hidden && !fileChip.childElementCount) return;
    const label = esc(t("agent.unattach"));
    for (const [id, chip] of fileChips) {
      if (files.some((file) => file.id === id)) continue;
      if (chip.dataset.preview) URL.revokeObjectURL(chip.dataset.preview);
      chip.remove();
      fileChips.delete(id);
    }
    for (const file of files) {
      let chip = fileChips.get(file.id);
      if (!chip) {
        chip = fileChipElement(file);
        fileChips.set(file.id, chip);
      }
      if (file.pending) chip.setAttribute("aria-busy", "true");
      else chip.removeAttribute("aria-busy");
      fileChip.append(chip);
      const x = chip.querySelector<HTMLElement>(".chip-x")!;
      x.setAttribute("aria-label", t("agent.unattach"));
      x.title = t("agent.unattach");
    }
    fileChip.querySelectorAll("[data-missing]").forEach(chip => chip.remove());
    for (const [index, file] of missingFiles.entries()) fileChip.insertAdjacentHTML("beforeend",
      `<span class="cmp-chip" data-missing><span class="cmp-chip-t">${esc(file.name)} · ${esc(t("chat.reattach"))}</span>` +
      `<button type="button" class="chip-x" data-act="drop-missing" data-index="${index}" aria-label="${label}">${ico("x")}</button></span>`);
    fileChip.hidden = files.length === 0 && missingFiles.length === 0;
  }

  function drawQuote(): void {
    paintQuote(composerQuote);
    if (composer.querySelector(".cmp-quote [data-attachment]")) attachmentMedia.sync();
  }

  function fileChipElement(file: ComposerFile): HTMLElement {
    const chip = document.createElement("span");
    chip.className = "cmp-chip";
    chip.dataset.file = String(file.id);
    chip.innerHTML = draftFileHTML(file, `data-act="unattach-file" data-file="${file.id}"`);
    const thumb = chip.querySelector<HTMLImageElement>(".cmp-thumb");
    if (thumb) {
      const preview = filePreview(file);
      if (preview) { thumb.src = preview; chip.dataset.preview = preview; }
      else if (file.stored_id) void api.attachmentSource(file.stored_id).then(url => { if (thumb.isConnected) thumb.src = url; }).catch(() => {});
      else thumb.src = `data:${file.mime};base64,${file.data}`;
    }
    return chip;
  }

  function disableApproval(disabled: boolean): void {
    for (const button of askCard.querySelectorAll<HTMLButtonElement>(".card-actions button")) button.disabled = disabled;
  }

  async function readQuestionCard(id: string): Promise<void> {
    cardReads.set(id, false);
    try {
      await activeRead?.promise;
      if (!permissionFor(turns, id)) await load(false, true);
    } finally {
      if (questions.has(id)) cardReads.set(id, true);
      drawDock();
    }
  }

  function drawDock(): void {
    selectQuestion();
    drawComposerTask();
    drawModelLine();
    const home = dock;
    if (backgroundSlot.parentElement !== home) home.prepend(backgroundSlot);
    if (composer.parentElement !== home) home.append(composer);
    if (!quotaHost.hidden && composer.firstElementChild !== quotaHost) composer.prepend(quotaHost);
    const asking = question !== null;
    const waitingTurn = newestMatch(turns, turn => turn.status === "confirm");
    const inline = asking && waitingTurn ? thread.querySelector<HTMLElement>(`[data-question-turn="${waitingTurn.id}"]`) : null;
    const cardHome = inline ?? home;
    if (asking && hasDrafts(question)) {
      askCard.hidden = true;
      delete askCard.dataset.id;
      composer.hidden = false;
      if (draftPanel.el.parentElement !== cardHome) cardHome.append(draftPanel.el);
      draftPanel.sync(question, answering);
      return;
    }
    draftPanel.sync(null);
    const unread = asking && (!cardReads.get(question!.id) || (pending && !loadedThread));
    if (unread && visible && !roomPane.active && !cardReads.has(question!.id)) void readQuestionCard(question!.id);
    if (asking && (unread || permissionFor(turns, question!.id))) {
      askCard.hidden = true;
      delete askCard.dataset.id;
      composer.hidden = false;
      return;
    }
    if (cardHome === home) {
      const anchor = home.querySelector<HTMLElement>(':scope > [data-mount="background-questions"]') ?? composer;
      if (askCard.nextElementSibling !== anchor) home.insertBefore(askCard, anchor);
    }
    else if (askCard.parentElement !== cardHome) cardHome.append(askCard);
    askCard.classList.toggle("is-member", !inRaphael());
    if (asking && !askCard.hidden && askCard.dataset.id === question!.id) return;
    askCard.hidden = !asking;
    composer.hidden = false;
    if (!asking) {
      delete askCard.dataset.id;
      return;
    }
    const q = question!;
    if (askCard.dataset.id !== q.id) askCard.querySelector<HTMLButtonElement>("[data-card-dismiss]")?.click();
    askCard.dataset.id = q.id;
    askCard.dataset.tier = q.tier;
    const actor = inRaphael() ? members.member().name || raphaelName() : members.nameOf(memberId());
    const labels = askLabels(q);
    askCard.innerHTML = approvalHTML({ id: q.id, actor, facts: q.facts, summary: q.text, cls: "ask-card",
      actions: btn(esc(labels.yes), "sm pri ask-yes", ' data-act="yes"') +
        (labels.always ? btn(esc(labels.always), "sm ask-always", ' data-act="always"') : "") +
        btn(esc(labels.no), "sm ask-no", ' data-act="no"'),
    });
    disableApproval(answering);
  }

  const renderedTurns = new ThreadRenderCache(), findRecords = new FindRecords();
  let presentationVersion = 0;
  const answeredNextSteps = new Map<string, number>();
  function lines(): { key: string; html: string; turnId?: number }[] {
    const shape = look();
    const pending = pendingHere();
    const arranged = arrangeThread(actions, turns, pending);
    const { chronological } = arranged;
    state.files = knownFiles(chronological);
    const hearingHere = hearingBelongs();
    const latestTurnId = newestMatch(chronological, turn => turn.source !== "proactive")?.id;
    const nextStepTurnId = range.more || actions.here().length || hearingHere || searching || latestTurnId === answeredNextSteps.get(draftKey()) ? undefined : latestTurnId;
    const locating = openingThread && loadedThread && unreadCaptured && !needsUnreadHistory() && readingTarget?.id === undefined;
    const unseen = locating ? latestMessages.locate(chronological, projectTurn, openingPlace()) : -1;
    if (locating) lineFrom = unseen >= 0 && unreadFrom !== null ? Math.max(chronological[unseen]!.id, unreadFrom) : null;
    const openingTarget = readingTarget?.id ?? (unseen >= 0 && !unreadInTail(unseen, chronological.length) ? chronological[unseen]!.id : undefined);
    if (openingTarget !== undefined && openingTarget !== openingWindowTarget && chronological.some(turn => turn.id === openingTarget)) {
      turnWindow.focus(String(openingTarget), chronological.map(turn => String(turn.id))); openingWindowTarget = openingTarget;
    }
    const mounted = turnWindow.select(chronological, turn => String(turn.id), drawingFollows && !searching && openingTarget === undefined);
    const items = threadItems(mounted, state.nowMs);
    const kept = range.more || searching || mounted[mounted.length - 1] !== chronological[chronological.length - 1] ? undefined : proactive.planOf(conversationId());
    const plan = kept && livePlan(kept) ? planHTML(kept, { face: members.faceOf, answering: proactive.answering }) : "";
    windowMount.sync();
    const out = threadLines({ actions, state, shape, turns, arranged, mounted, items, pending, nextStepTurnId,
      hearing: hearingHere ? hearing!.since : undefined, plan: plan ? { key: kept!.id, body: plan } : undefined,
      proposalOf: proactive.proposalOf, signinTurnId: latestAnsweredId(), presenceKey: `presence:${memberId()}:${conversationId()}`,
      commands: pendingQuestions?.member === memberId() && pendingQuestions.conversation === conversationId() ? pendingQuestions.commands : undefined,
      later: !!turnWindow.after,
      line({ key, item, view, look: shown, cardTurn, stamp }) {
        const turn = item.turn, live = stoppableWork(turn, pending);
        return renderedTurns.line(key, view === turn ? historyRevisions.source(turn) : view, [presentationVersion, getLocale(), shown.mentions, shown.query ?? "", ...stamp,
          desktop.waitingForOwner(turn.id), fileLinks(turn, state.files), live ? shape.activityLabel : "", live ? person(turnDoer(turn)).activity ?? "" : "",
          turn.permissions?.some(card => shape.answerable?.(card.id)), proactive.stamp(turn, cardTurn!)],
          () => turnHTML(view, state, actions.details.has(turn.id), shown));
      },
    });
    renderedTurns.retain(new Set(out.map(line => line.key)));
    if (lineFrom !== null) {
      const from = chronological.find(turn => turn.id >= lineFrom!)?.id;
      const at = out.findIndex(line => line.turnId !== undefined && line.turnId === from);
      if (at >= 0) out.splice(at, 0, unreadLine(lineFrom));
    }
    if (libraryReturn?.member === memberId() && libraryReturn.destination === conversationId()) libraryReturn.keepCard(out, mounted, turns);
    return out;
  }

  let renderedThread: ReturnType<typeof lines> = [];
  function drawThread(wanted = lines()): void {
    hideSelection();
    const droppedPending = [...thread.children].some(node => {
      const key = (node as HTMLElement).dataset.key ?? "";
      return (key.startsWith("out:") || key === "hearing") && !wanted.some(line => line.key === key);
    });
    const changed = patchThread(thread, wanted, drawnHTML, {
      moved: carryMoved, arrives: line => drewOnce && (line.turnId === undefined ? !line.key.startsWith("day:") : line.turnId > newestDrawn && !droppedPending),
      carry(node, made) {
        const restoreEditor = actions.carry(node, made);
        const carry = carryCardInputs(node, made, pagesHost, () => desktop.carry(node));
        return () => { carry(); restoreEditor(); };
      },
    });
    newestDrawn = Math.max(newestDrawn, ...wanted.map((line) => line.turnId ?? 0));
    if (newestDrawn > reportFrom) reportSlot.replaceChildren();
    drewOnce = true;
    actions.showLastEdit();
    if (!changed) return;
    drawOffers();
    if (visible) { attachmentMedia.sync(); previews.sync(); }
    else previews.pause();
    desktop.sync();
    pagesHost.sync();
    measureMessagePreviews(thread);
    updateLiveTimes(thread);
  }

  const historyRevisions = new TurnRevisions();
  function historyStamp(items: AgentTurn[]): string {
    findRecords.retain(new Set(items.map(turn => turn.id)));
    return historyRevisions.stamp(items);
  }

  let renderedPage = "";
  const pageStamp = (): string => JSON.stringify([new Date(Date.now()).toDateString(), memberId(), conversationId(), unreadFrom, pending, historyStamp(turns), pendingHere(), pendingQuestions?.commands, proactive.planOf(conversationId()), actions.sent(), hearing, question, failure !== null, range.before, range.more, loadingEarlier, libraryReturn?.revision,
    [...state.stopping], [...state.sendingNow], [...state.rerunning], answering, searching]);
  function render(follow = false): void {
    renderedPage = pageStamp();
    actions.checkEditor();
    drawComposer();
    if (signinLost.length) drawQuotas();
    if (peer) queueMicrotask(() => peer?.update());
    stage.setAttribute("aria-busy", String(pending));
    el.toggleAttribute("data-raphael", inRaphael());
    shareButton.hidden = inRaphael();
    wait.hidden = !pending || !isEmpty() || loadedThread;
    if (!wait.hidden) {
      wait.innerHTML = loadingHTML();
      scroller.hidden = true;
      drawDock();
      return;
    }
    const shown = turns;
    if (shown.length === 0 && searching) closeSearch(false);
    if (isEmpty()) {
      thread.replaceChildren();
      renderedThread = [];
      scroller.hidden = false;
      if (loadedThread && !pending && !failure) {
        if (openingThread && unreadCaptured) latestMessages.locate([], projectTurn, openingPlace());
        latestMessages.track([], projectTurn);
      }
      none.textContent = failure ? `${t("agent.loadFailed")} ${failure()}` : "";
      none.hidden = failure === null;
      drawDock();
      stopTicker();
      if (hadTurns) { hadTurns = false; greetAsked.delete(memberId()); greetIfSilent(); }
      return;
    }
    hadTurns = true;
    const wasEmpty = scroller.hidden || renderedThread.length === 0;
    scroller.hidden = false;
    const keepUp = !searching && !range.browsing && (follow || wasEmpty || richScrollFollows(scroller));
    if (follow) turnWindow.latest();
    drawingFollows = keepUp && !turnWindow.after;
    drawDock();
    state.nowMs = Date.now();
    noteTaskEnds(shown, state);
    const wanted = lines();
    if (wanted.length !== renderedThread.length || wanted.some((line,index) => line.key !== renderedThread[index]?.key || line.html !== renderedThread[index]?.html)) {
      preserveRichScroll(scroller, () => drawThread(wanted)); renderedThread = wanted;
    } else actions.showLastEdit();
    drawDock();
    latestMessages.track(shown, projectTurn);
    markSeen(shown, state);
    none.hidden = true;
    finder.refresh();
    if (older.hidden === loadingEarlier) {
      older.hidden = !loadingEarlier;
      older.innerHTML = loadingEarlier ? loadingHTML() : "";
    }
    if (keepUp && (follow || wasEmpty)) followRichScroll(scroller);
    if (thread.querySelector(".work-section.is-live")) startTicker();
    else stopTicker();
    holdOpening();
    if (wasEmpty && range.before !== undefined && !turnWindow.before && !loadingEarlier && !searching && scroller.scrollHeight <= scroller.clientHeight) void load(true);
  }

  const clockGate = visibilityGate(tick, () => visible && !roomPane.active, () => { tick(); scheduleRefresh(); });
  function tick(): void {
    if (!windowVisible()) return;
    const now = Date.now();
    state.nowMs = now;
    updateLiveTimes(thread, now);
  }
  function startTicker(): void {
    if (ticker === null && visible) ticker = setInterval(clockGate.run, 1000);
  }
  function stopTicker(): void {
    if (ticker !== null) clearInterval(ticker);
    ticker = null;
  }

  const routineEvents = new Set<string>();
  let routineIds: Set<number> | undefined;
  let routineRead: symbol | undefined;
  function refreshRoutineLinks(): void {
    const mine = Symbol();
    routineRead = mine;
    void api.routinesList().then(({ routines }) => {
      if (mine !== routineRead) return;
      if (routineIds?.size === routines.length && routines.every(routine => routineIds?.has(routine.id))) return;
      routineIds = new Set(routines.map(routine => routine.id));
      presentationVersion++;
      if (visible) render();
    }, () => {
      if (mine === routineRead) routineRead = undefined;
    });
  }
  state.hasRoutine = id => {
    if (!routineRead) refreshRoutineLinks();
    return routineIds?.has(id) ?? false;
  };

  let activeRead: { key: string; promise: Promise<void> } | null = null;
  const dirtyTurnIds = new Set<number>();
  const OPEN_HANDOFF = new Set(["queued", "running", "waiting"]);
  const staleHistory = new Map<number, number>();
  const wholeReadDue = (member: number): void => { staleHistory.set(member, (staleHistory.get(member) ?? 0) + 1); };
  let readAgain = false;
  const needsUnreadHistory = (): boolean => {
    if (!openingThread || readingTarget || range.before === undefined) return false;
    const { from, since } = openingPlace();
    return (oldestId(turns) ?? 0) > ((since === undefined ? from : since) ?? Infinity);
  };
  function finishOpening(): void {
    if (!openingThread || !unreadCaptured || pending || needsUnreadHistory() || !visible || scroller.hidden || readingTarget || members.settings.isOpen()) return;
    openingThread = false;
    holdOpening();
    if (!memberChat.dataset.rzView) latestMessages.open();
  }
  const OPEN_HOLD_MS = 1500;
  let openedAt = 0;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  function holdOpening(): void {
    const waiting = visible && openingThread && (!unreadCaptured || needsUnreadHistory()) && Date.now() - openedAt < OPEN_HOLD_MS;
    scroller.classList.toggle("is-opening", waiting);
    clearTimeout(holdTimer);
    holdTimer = undefined;
    if (waiting) holdTimer = setTimeout(() => {
      holdTimer = undefined;
      if (!unreadCaptured) {
        unreadCaptured = true; unreadFrom = lineFrom = null;
        render();
        if (needsUnreadHistory()) { void load(true); return; }
      }
      holdOpening();
      finishOpening();
    }, OPEN_HOLD_MS - (Date.now() - openedAt) + 1);
  }
  let chatPlace: { bottom: boolean; top: number } | null = null;
  function restoreChatPlace(): void {
    const place = chatPlace;
    chatPlace = null;
    if (!place || scroller.hidden) return;
    if (openingThread) { finishOpening(); return; }
    if (place.bottom) { followRichScroll(scroller); scroller.scrollTop = scroller.scrollHeight; }
    else { releaseRichScroll(scroller); scroller.scrollTop = place.top; }
  }
  function beginOpening(): void {
    latestMessages.reset();
    const known = members.loaded();
    unreadFrom = known ? unreadFromIn(members.member(), conversationId()) : null;
    lineFrom = null;
    unreadCaptured = known;
    openingThread = true;
    openingWindowTarget = undefined;
    turnWindow.latest();
    openedAt = Date.now();
  }
  async function load(earlier: boolean, fromEvent = false, latest = false): Promise<void> {
    if (earlier) return readPage(true);
    if (!members.loaded()) {
      const before = loads;
      await members.ready();
      if (loads !== before) return activeRead?.promise;
    }
    const key = `${memberId()}:${conversationId()}:${loads}`;
    if (!latest && activeRead?.key === key) { readAgain = true; return activeRead.promise; }
    const promise = readPage(false, fromEvent, latest);
    const active = { key: `${memberId()}:${conversationId()}:${loads}`, promise };
    activeRead = active;
    try { await promise; }
    finally {
      if (activeRead === active) {
        activeRead = null;
        if (readAgain) { readAgain = false; scheduleRefresh(); }
      }
    }
  }
  function loadLatest(): Promise<void> {
    readingTarget = undefined;
    openingThread = false;
    holdOpening();
    return load(false, false, true);
  }

  async function readPage(earlier: boolean, fromEvent = false, latest = false): Promise<void> {
    if (earlier && (loadingEarlier || range.before === undefined)) return;
    const mine = earlier ? loads : ++loads;
    const predictionReads = earlier ? undefined : next.snapshot();
    if (earlier) loadingEarlier = true;
    else pending = true;
    if (turns.length === 0 && !earlier) render();
    else stage.setAttribute("aria-busy", "true");
    let got: AgentTurn[];
    const staleVersion = staleHistory.get(memberId());
    const deltaRead = !earlier && !latest && (fromEvent || range.more) && loadedThread && turns.length > 0 && !readingTarget && staleVersion === undefined;
    const requestedIds = deltaRead ? [...new Set([...dirtyTurnIds, ...turns.filter(turn => turn.status === "running" || turn.status === "confirm" || isLive(turn.task) || turn.task?.state === "waiting" || hasOffer(turn) || turn.handoffs?.some(handoff => OPEN_HANDOFF.has(handoff.state))).map(turn => turn.id)])].slice(0, 50) : [];
    requestedIds.forEach(id => dirtyTurnIds.delete(id));
    let page: HistoryPage;
    let params: api.AgentHistoryQuery;
    try {
      const before = earlier ? range.before : undefined;
      const member = memberId();
      if (conversationsDirty.has(member) || (!fromEvent && !conversationCache.has(member))) await readConversations(member,fromEvent);
      if (mine !== loads) {
        if (earlier) loadingEarlier = false;
        return;
      }
      const chosen = conversationId();
      params = {
          limit: PAGE_SIZE,
          ...(deltaRead ? { after_id: range.after, turn_ids: requestedIds } : {}),
          ...(chosen !== undefined ? { conversation_id: chosen } : {}),
          ...(!earlier && readingTarget ? { around_id: readingTarget.id } : {}),
          ...(before === undefined ? {} : { before_id: before }),
          ...(member === RAPHAEL_ID ? {} : { member_id: member }),
        };
      const historyRead = () => api.agentHistoryList(params);
      page = await (fromEvent ? eventRead(`agent.history.list:${JSON.stringify(params)}`,historyRead,app) : historyRead());
      if (mine === loads) {
        if (!earlier && !page.delta && staleVersion !== undefined && staleHistory.get(member) === staleVersion) staleHistory.delete(member);
        pendingQuestions = { member, conversation: chosen, questions: page.pending_questions ?? [], commands: page.commands?.length };
        proactive.keepPlan(chosen, page.plan);
        waitingCards.sync();
        drawComposer();
        contextReading.read(roomPane.active ? undefined : chosen ?? conversationCache.get(member)?.find(item => item.is_default)?.id,
          page.turns.map(turn => `${turn.id}:${turn.status}:${turn.steps?.length ?? 0}`).join(","));
      }
      got = range.rows(page, actions.retracted);
    } catch (err) {
      if (mine === loads) requestedIds.forEach(id => dirtyTurnIds.add(id));
      if (mine !== loads) {
        if (earlier) loadingEarlier = false;
        return;
      }
      if (earlier) loadingEarlier = false;
      else pending = false;
      if (turns.length === 0) {
        range = new HistoryRange();
        failure = () => describeError(err);
      } else {
        toaster.info(describeError(err));
      }
      render();
      return;
    }
    if (mine !== loads) {
      if (earlier) loadingEarlier = false;
      return;
    }
    if (earlier && params.before_id !== range.before) { loadingEarlier = false; render(); return; }
    const openingHistory = !loadedThread;
    loadedThread = true;
    shownThread = threadKey();
    let routinesChanged = false, newRoutineEvent = false;
    for (const turn of got) {
      for (const message of turn.messages ?? []) {
        if (message.kind !== "event") continue;
        const key = `${turn.id}:${message.seq}`;
        if (routineEvents.has(key)) continue;
        routineEvents.add(key);
        routinesChanged = true;
        if (message.text.includes('"routine"')) newRoutineEvent = true;
      }
    }
    if (routinesChanged) members.refreshRoutines(memberId());
    if (routineRead && newRoutineEvent) refreshRoutineLinks();
    const fromBottom = earlier ? scroller.scrollHeight - scroller.scrollTop : 0;
    const working = new Set(turns.filter(turn => turn.status === "running" || turn.status === "queued" || isLive(turn.task)).map(turn => turn.id));
    if (earlier) loadingEarlier = false;
    else pending = false;
    turns = range.apply(turns, params, page, got);
    if (page.delta && libraryReturn?.member === memberId() && libraryReturn.destination === conversationId()) libraryReturn.refresh(page);
    if (!earlier) actions.adoptSentPictures(got);
    refreshOffers(turns, scheduleRefresh);
    actions.settle(turns);
    if (!earlier && turns.some(turn => working.has(turn.id) && turn.status !== "running" && turn.status !== "queued" && !isLive(turn.task))) scroller.dispatchEvent(new CustomEvent("conversation-news"));
    settlePending();
    if (predictionReads) {
      if (openingHistory) next.opened(turns, predictionReads);
      next.after(predictionReads);
    }
    failure = null;
    if (latest || openingThread || earlier || renderedPage !== pageStamp()) render(latest);
    else { stage.setAttribute("aria-busy", "false"); updateLiveTimes(thread); drawDock(); }
    if (earlier) scroller.scrollTop = scroller.scrollHeight - fromBottom;
    if (needsUnreadHistory()) {
      await readPage(true);
    }
    if (mine !== loads) return;
    if ((page.has_more && !range.browsing) || dirtyTurnIds.size) scheduleRefresh();
    finishOpening();
    greetIfSilent();
    if (readingTarget) {
      openingThread = false;
      holdOpening();
      releaseRichScroll(scroller);
      const target = thread.querySelector<HTMLElement>(`[data-id="${readingTarget.id}"]`);
      if (target) {
        target.scrollIntoView?.({ block: "center" });
        if (!readingTarget.quiet) { target.classList.add("is-search-target"); setTimeout(() => target.classList.remove("is-search-target"), 2400); }
      }
      readingTarget = undefined;
    }
  }

  function greetIfSilent(): void {
    const member = memberId();
    if (!loadedThread || greetAsked.has(member) || range.before !== undefined || range.more || searching || !isEmpty() || turns.some(turn => turn.route === "greeting") || proactive.outIn(member)) return;
    if (member === RAPHAEL_ID && composerBrain?.answerChosen() !== true) return;
    greetAsked.add(member);
    void api.membersGreet(member).then(() => { if (visible && memberId() === member) void load(false); }, () => undefined);
  }

  function settlePending(): void {
    const current = memberId();
    const sinceSent = (sent: Outgoing): AgentTurn | undefined =>
      sent.member === current
        ? turns.find(
            (turn) =>
              (turn.member_id ?? RAPHAEL_ID) === sent.member &&
              sourceOf(turn) === TYPED &&
              (turn.session_id ? turn.session_id === sent.requestId : turn.question.trim() === sent.text.trim() && turn.created_at_ms >= sent.sentAt - 5_000),
          )
        : undefined;
    actions.filter(sent => {
      const turn = sinceSent(sent);
      if (turn) state.workStartedAt.set(turn.id, sent.sentAt);
      return turn === undefined;
    });
    const spoken = hearingBelongs() ? turns.find(turn => sourceOf(turn) === VOICE &&
      (hearing!.after === null ? turn.created_at_ms >= hearing!.since : turn.id > hearing!.after)) : undefined;
    if (spoken) state.workStartedAt.set(spoken.id, hearing!.since);
    if (
      hearing &&
      (spoken ||
        Date.now() - hearing.since > HEARING_MAX_MS)
    ) {
      stopHearing();
    }
  }

  function startHearing(member: number): void {
    hearing = { since: Date.now(), after: listeningKnown ? listeningAfter : null, member, conversation: voiceConversation };
    clearTimeout(hearingTimer);
    hearingTimer = setTimeout(() => {
      hearingTimer = undefined;
      if (!hearing) return;
      hearing = null;
      if (visible) render();
    }, HEARING_MAX_MS);
  }
  function stopHearing(): void {
    hearing = null;
    clearTimeout(hearingTimer);
    hearingTimer = undefined;
  }

  let refreshDue = 0;
  function scheduleRefresh(delay = REFRESH_DELAY_MS): void {
    if (!visible || roomPane.active || !windowVisible()) return;
    const wait = Math.max(REFRESH_DELAY_MS, delay), due = Date.now() + wait;
    if (refreshTimer !== null && refreshDue <= due) return;
    if (refreshTimer !== null) clearTimeout(refreshTimer);
    refreshDue = due;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      if (windowVisible()) void load(false,true);
    }, wait);
  }

  function showSentMessage(): void {
    if (range.more || readingTarget) void loadLatest();
    else render(true);
  }

  async function send(nextStep?: { turnId?: number; text: string; quote?: MessageQuote }): Promise<void> {
    if (nextStep === undefined && sendable() && fileSend.defer(filesReady(files), () => { if (visible && !roomPane.active) void send(); })) return;
    if (!named) await members.ready();
    if (nextStep === undefined && missingFiles.length > 0) { toaster.info(t("chat.reattach")); return; }
    const command = nextStep === undefined ? appCommandOf(input.value, !!files.length || !!composerQuote) : null;
    if (command && submitAppCommand(command, input, commandRunner, () => { saveComposerDraft(); fit(); })) return;
    const text = nextStep?.text ?? typedQuestion(wholeLinks(input.value), files.length > 0);
    if (text === null) {
      if (input.value.trim() !== "") toaster.info(t("agent.tooLong"));
      return;
    }
    prediction.clear();
    reportSlot.replaceChildren();
    proactive.leavePane();
    const page = answerPage();
    if (answers.pending) return;
    if (!nextStep) { answers.dismiss(); setNotSent(composerKey); }
    if (nextStep === undefined && !command && page && !files.length && !composerQuote && answers.send(page, text)) return;
    const pageTold = pagesHost.sent();
    if (libraryReturn && pagesHost.shown()) {
      libraryReturn.spoke = true;
      places?.changed();
    }
    const sending = nextStep === undefined ? files : [];
    const dictation = nextStep === undefined ? correctionLearning.snapshot() : undefined;
    const corrections = nextStep === undefined ? correctionLearning.take(input.value) : [];
    const member = memberId();
    const sentConversation = conversationId();
    const requestId = crypto.randomUUID();
    void learnComposerCorrections(corrections);
    const draft: ComposerDraft = nextStep === undefined
      ? { text: input.value, files: sending, missing: [], quote: composerQuote, dictation: corrections.length ? undefined : dictation, pageId: pageDraft.pageId }
      : { text, files: sending, missing: [], quote: nextStep.quote };
    actions.rememberDraft(requestId, draft);
    const ordinary = () => api.agentAskText(text, wireAttachments(sending), member, { requestId, ...destinationOf(member, sentConversation), ...(draft.quote ? { quote: draft.quote } : {}) });
    const typed = nextStep || command || files.length || composerQuote || dictation ? null
      : permissionInput(member, sentConversation, turns, revealTurn, ordinary, () => { giveBack(draft, member, sentConversation); saveComposerDraft(); }, requestId);
    const mine = actions.queue({ member, conversationId: sentConversation, requestId, text, sentAt: Date.now(), files: actions.files(sending), quote: draft.quote });
    if (nextStep === undefined) {
      clearTimeout(draftTimer); keepDraft(composerKey, undefined);
      files = []; composerQuote = undefined; input.value = "";
      input.dispatchEvent(new Event("composer-draft-restored"));
      drawQuote(); drawFile();
    }
    showSentMessage();
    fit();
    drawDock();
    askingMember = member;
    try {
      if (pageTold) await pageTold;
      await (typed ?? ordinary());
    } catch (err) {
      if (actions.wasRetracted(requestId)) return;
      if (askingMember === member) askingMember = null;
      if (!actions.sent().includes(mine)) return;
      actions.remove(mine);
      if (nextStep === undefined) giveBack(draft, member, sentConversation);
      setNotSent(draftKey(member, sentConversation), { reason: cardFailureReason(err) ?? null, retry: () => void send(nextStep) });
      render();
      return;
    }
    if (actions.wasRetracted(requestId)) return;
    if (nextStep?.turnId) answeredNextSteps.set(draftKey(member, sentConversation), nextStep.turnId);
    if (askingMember === member) askingMember = null;
    if (memberId() === member && conversationId() === sentConversation) await (range.more ? loadLatest() : load(false, true));
    else members.changed();
    actions.remove(mine);
    render();
  }

  function fit(): void {
    voiceControls.setSendable(sendable());
    fileSend.sync();
  }

  let example = "";
  function putExample(words: string): void {
    prediction.clear();
    if (example && input.value === example) input.value = "";
    example = words;
    giveBack({ text: words, files: [], missing: [] });
  }

  function focusComposer(): void {
    if (!visible || composer.hidden || !composer.isConnected) return;
    richFieldOf(input)!.view.focus();
    const end = input.value.length;
    if (input.selectionStart !== end || input.selectionEnd !== end) input.setSelectionRange(end, end);
  }

  function removeFile(id: number): void {
    const removed = files.find(file => file.id === id);
    if (removed) cancelFile(removed);
    files = files.filter(file => file.id !== id);
    drawFile();
  }

  function attachAll(list: readonly File[]): void {
    prediction.clear();
    const placed = reads.add(list, files, file => ({ ...file, id: ++fileIds }), true);
    if (!placed.length) return;
    files = [...files, ...placed];
    for (const { name, mime } of placed) {
      const missing = missingFiles.findIndex(item => item.name === name && item.mime === mime);
      if (missing >= 0) missingFiles.splice(missing, 1);
    }
    drawFile();
    input.focus();
  }

  let listening = false;
  let voiceMember = RAPHAEL_ID;
  let voiceConversation: number | undefined;
  let listeningAfter = 0;
  let listeningKnown = false;
  function rememberVoiceBoundary(member: number, conversation = voiceConversationId(member)): void {
    voiceConversation = conversation;
    listeningKnown = !range.more && member === memberId() && conversationId() === conversation;
    listeningAfter = newestId();
  }
  let voiceDraft: { draft: ComposerDraft; member: number; conversation: number } | null = null;
  function preparingVoice(): Promise<void> | undefined {
    const member = voiceMember, conversation = voiceConversation;
    if (conversation === undefined) return;
    const key = draftKey(member, conversation);
    if (key !== composerKey || missingFiles.length > 0) return;
    if (typedQuestion(wholeLinks(input.value), true) === null) { toaster.info(t("agent.tooLong")); return; }
    if (!input.value.trim() && !files.length && !composerQuote) return;
    const run = voiceControls.session;
    return (async () => {
      if (files.some(file => file.pending)) await filesReady(files);
      if (key !== composerKey || run !== voiceControls.session) return;
      const sending = files, quote = composerQuote, draft: ComposerDraft = { text: input.value, files: sending, missing: [], quote, dictation: correctionLearning.snapshot(), pageId: pageDraft.pageId };
      let taken = false;
      try { taken = await api.agentVoiceComposed(typedQuestion(wholeLinks(input.value), true) ?? "", wireAttachments(sending), member, conversation, quote); }
      catch (err) { toaster.info(describeError(err)); }
      if (!taken || run !== voiceControls.session || key !== composerKey || pageDraft.pageId || draft.text !== input.value || sending !== files || quote !== composerQuote) return;
      voiceDraft = { draft, member, conversation };
      clearTimeout(draftTimer); discardComposerDraft(composerKey);
      correctionLearning.clear();
      files = []; composerQuote = undefined; input.value = "";
      input.dispatchEvent(new Event("composer-draft-restored"));
      drawQuote(); drawFile(); fit();
    })();
  }

  function takeBackVoiceDraft(): void {
    const back = voiceDraft;
    voiceDraft = null;
    if (!back) return;
    giveBack(back.draft, back.member, back.conversation, false);
  }

  async function answer(approved: boolean, always = false, editedDrafts?: MemberDraft[], groups?: GroupDraft[], action?: HTMLElement): Promise<void> {
    if (!question || answering) return;
    if (always && !question.always) return;
    if (approved && (armsAt.get(question.id) ?? 0) > Date.now()) return;
    const id = question.id;
    const failed = action && cardAttempt(thread, action);
    answeringQuestions.add(id);
    answering = true;
    disableApproval(true);
    redrawCards();
    try {
      if (hasDrafts(question)) draftPanel.sync(question, true);
      await (editedDrafts !== undefined
        ? api.agentQuestionAnswer(question.id, approved, always, editedDrafts, groups)
        : always
          ? api.agentQuestionAnswer(question.id, true, true)
          : api.agentQuestionAnswer(question.id, approved));
    } catch (err) {
      answeringQuestions.delete(id);
      if (question?.id === id) {
        answering = false;
        disableApproval(false);
        if (hasDrafts(question)) draftPanel.sync(question, false);
        redrawCards();
      }
      if (question?.id !== id) return;
      if (failed) { failed(cardFailureReason(err)); return; }
      cardFailure((hasDrafts(question) ? draftPanel.el : askCard).querySelector(".conversation-card"), () => { if (question?.id === id) void answer(approved, always, editedDrafts, groups); }, undefined, cardFailureReason(err));
    }
  }

  function redrawCards(): void {
    if (visible && turns.some((turn) => turn.permissions?.length)) drawThread();
  }

  const finder = mountConversationFind({ bar: find, thread, scroll: scroller,
    records: () => {
      if (!turnWindow.before && !turnWindow.after) return;
      return findRecords.turns(startedTurns(turns).filter(visibleTurn).map(actions.shownTurn), state, look());
    },
    reveal: key => { if (turnWindow.focus(key.replace(/^turn:/, ""))) render(); },
    changed: open => {
      if (open === searching) return;
      searching = open;
      render();
    }, load: async current => {
    const member = memberId(), conversation = conversationId();
    const gathered: AgentTurn[] = [];
    let before: number | undefined;
    for (;;) {
      const result = await api.agentHistoryList({member_id:member, ...(conversation !== undefined ? {conversation_id:conversation} : {}), limit:200, ...(before !== undefined ? {before_id:before} : {})});
      if (!current() || member !== memberId() || conversation !== conversationId()) return;
      gathered.push(...result.turns);
      const next = Math.min(...result.turns.map(turn => turn.id));
      if (result.turns.length < 200 || next === before) break;
      before = next;
    }
    const height = scroller.scrollHeight, top = scroller.scrollTop;
    turns = threadOrder([...new Map([...gathered, ...turns].map(turn => [turn.id,turn])).values()]);
    range = new HistoryRange();
    range.after = newestId();
    render();
    scroller.scrollTop = top + scroller.scrollHeight - height;
  }});

  function closeSearch(_draw = true): void { searching = false; finder.close(false); }
  window.addEventListener("raphael:conversation-shortcut", event => {
    if (!visible) return;
    const action = (event as CustomEvent<string>).detail;
    if (action === "find") {
      if (roomPane.active) roomPane.find();
      else finder.open();
      return;
    }
    if (roomPane.active) return;
    const items = conversationCache.get(memberId()) ?? [];
    const current = conversationId() ?? items.find(item => item.is_default)?.id;
    const at = items.findIndex(item => item.id === current);
    const next = items[at + (action === "previous" ? -1 : 1)];
    if (next) openConversation(memberId(), next.id);
  });

  function forgetTurns(): void {
    turns = [];
    findRecords.clear();
    state.stopping.clear();
    state.sendingNow.clear();
    forgetReruns(state, turns);
    range = new HistoryRange();
    newestDrawn = 0;
    if (visible) render();
  }

  app.cleared.on("conversation", () => {
    remembered.clear();
    if (memberId() !== RAPHAEL_ID) return;
    loads++;
    pending = false;
    loadingEarlier = false;
    failure = null;
    forgetTurns();
  });

  function drawBackgroundQuestions(): void {
    waiting = mountBackgroundQuestions(backgroundSlot, {
      memberId: memberId(),
      asker: () => inRaphael() ? null : members.member().name,
      changed: () => members.changed(),
    });
  }

  const threadKey = (): string => `${memberId()}:${conversationId() ?? ""}`;
  function rememberThread(): void {
    if (!shownThread) return;
    remembered.delete(shownThread);
    if (!range.more) remembered.set(shownThread, { turns, range });
    if (remembered.size > REMEMBERED_THREADS) remembered.delete(remembered.keys().next().value!);
  }

  function switchThread(): void {
    if (pagesHost.shown()?.kind === "file") pagesHost.close();
    members.syncSideChats();
    reading.cancel();
    if (readingTarget && (readingTarget.member !== memberId() || readingTarget.conversation !== conversationId())) readingTarget = undefined;
    rememberThread();
    drawQuotas();
    next.reset();
    stopReplySpeech(el);
    turnWindow.reset(); renderedTurns.clear(); findRecords.clear(); renderedThread = [];
    beginOpening();
    const early = named ? "" : input.value;
    if (named && composerKey !== "deleted") saveComposerDraft();
    drawConversation();
    if (roomPane.active) roomPane.close();
    hideTooltip();
    hideSelection();
    loadedThread = false;
    dirtyTurnIds.clear();
    loads++;
    attachmentEpoch++;
    attachmentMedia.reset();
    drop?.reset();
    const known = !readingTarget ? remembered.get(threadKey()) : undefined;
    shownThread = known ? threadKey() : "";
    turns = known?.turns ?? [];
    hadTurns = false;
    range = known?.range ?? new HistoryRange();
    loadingEarlier = false;
    pending = false;
    failure = null;
    newestDrawn = 0;
    drewOnce = false;
    actions.details.clear();
    if (searching) closeSearch(false);
    thread.replaceChildren();
    reportSlot.replaceChildren();
    input.value = "";
    correctionLearning.clear();
    files = [];
    missingFiles = [];
    composerQuote = undefined;
    drawQuote();
    loadComposerDraft();
    if (early && !input.value) input.value = early;
    drawFile();
    fit();
    drawComposer();
    drawFaces();
    delete askCard.dataset.id;
    render();
    drawComposerTask();
    if (visible) {
      const generation = loads + 1;
      const loading = load(false);
      if (!members.settings.isOpen()) focusComposer();
      void loading.then(() => {
        if (generation !== loads || !visible || scroller.hidden) return;
        if (!thread.querySelector(".is-search-target")) finishOpening();
      });
      desktop.refresh();
      void slashMenu.refresh();
      drawBackgroundQuestions();
    } else slashStale = true;
  }

  function togglePdfExpand(button: HTMLElement): void {
    const card = button.closest<HTMLElement>(".media-pdf");
    if (!card) return;
    const expanded = card.classList.toggle("is-expanded");
    button.setAttribute("aria-expanded", String(expanded));
    button.textContent = expanded ? t("agent.collapsePdf") : t("agent.expandPdf");
    actions.rememberLine(button);
  }

  function openLightbox(button: HTMLElement, localSrc?: string): void {
    const src = localSrc ?? safeMediaSrc(button.dataset.src, true);
    if (src) openMediaLightbox(button, src, attachmentMedia.picture);
  }

  function restoreDraft(draft: ComposerDraft, focus = true): void {
    correctionLearning.restore(draft.dictation);
    input.value = draft.text;
    pageDraft.restore(draft.pageId);
    if (!draft.files.some(file => file.pending)) attachmentEpoch++;
    files = [...draft.files];
    missingFiles = draft.missing.map(file => ({ ...file }));
    composerQuote = draft.quote;
    drawQuote();
    drawFile(); fit(); if (focus) focusComposer();
  }

  function heldDraft(): ComposerDraft | undefined {
    if (!input.value && !files.length && !missingFiles.length && !composerQuote) return undefined;
    return { text: input.value, files, missing: missingFiles.map(file => ({ ...file })), quote: composerQuote, dictation: correctionLearning.snapshot(), pageId: pageDraft.pageId };
  }

  function giveBack(draft: ComposerDraft, member = memberId(), conversation = conversationId(), focus = true): void {
    if (memberId() === member && conversationId() === conversation) { restoreDraft(mergeDrafts(heldDraft(), draft)!, focus); return; }
    const key = draftKey(member, conversation);
    keepDraft(key, mergeDrafts(savedDraft(key), draft));
  }

  function composerTask() {
    const task = actions.composerTask(own(), !!proactive.outIn(memberId()));
    if (task) return task;
    if (hearingBelongs()) return { key: `voice:${hearing!.since}`, state: "ack" as const, stop: () => api.cancelSession() };
    return null;
  }

  function drawComposerTask(): void {
    const task = composerTask();
    voiceControls.draw(task ? question ? "waiting" : task.state : "idle", task !== null && stoppingComposerTasks.has(task.key), conversationId() === undefined);
    const out = task || voiceControls.phase ? undefined : proactive.outIn(memberId());
    composer.inert = !!out;
    patchHTML(outHost, out ? outHTML(out) : "");
    if (!out) outHost.remove();
    else if (outHost.nextElementSibling !== composer) composer.before(outHost);
    watchStop();
  }

  function watchStop(): void {
    const task = composerTask();
    if (!task || !visible) { clearTimeout(stopRecheck); stopRecheck = undefined; return; }
    if (stopRecheck !== undefined) return;
    stopRecheck = setTimeout(() => {
      stopRecheck = undefined;
      if (!visible) return;
      if (!roomPane.active) scheduleRefresh(0);
      watchStop();
    }, STOP_RECHECK_MS);
  }

  function declineLeftQuestion(asked: AgentQuestion | null): void {
    if (asked && questions.has(asked.id)) void api.agentQuestionAnswer(asked.id, false).catch(() => {});
  }

  async function stopComposerTask(): Promise<void> {
    const task = composerTask();
    if (!task || stoppingComposerTasks.has(task.key)) return;
    stoppingComposerTasks.add(task.key);
    drawComposerTask();
    try { await actions.stopTask(task); }
    finally { stoppingComposerTasks.delete(task.key); drawComposerTask(); }
    if (visible) void load(false);
  }

  mountConversationCardActions(thread, () => app.go("settings", "repair:store:composio"), {
    takeover: () => desktop.takeover(), refresh: () => load(false, true),
    async answer(act, approved, always) {
      if (question?.id === act.dataset.card) await answer(approved, always, undefined, undefined, act);
    },
  });

  mountMessageMetadata(el, control => {
    const side = sideChatAt(control);
    if (!side && !thread.contains(control)) return null;
    return (side?.actions ?? actions).reactionSource(control);
  }, button => { const side = sideChatAt(button); if (side) void side.read(); else if (visible) void load(false); }, error => toaster.info(describeError(error)));
  const openSkillLink = (event: MouseEvent): boolean => {
    const link = (event.target as Element).closest<HTMLElement>('[data-act="open-owner-skill"]');
    if (!link) return false;
    event.preventDefault();
    const skill = slashMenu.skills().find(item => item.id === Number(link.dataset.skill));
    if (!skill) return true;
    if (skill.shared) app.go("settings", `skill:${skill.id}`);
    else {
      app.go("agent", `member-settings:${memberId()}`);
      members.settings.showNavView(`skills/skill:${skill.id}`);
    }
    return true;
  };
  el.addEventListener("auxclick", event => { if (event.button === 1) openSkillLink(event); });
  el.addEventListener("click", (e) => {
    if (openSkillLink(e)) return;
    if (proactive.click(e)) return;
    const act = (e.target as Element).closest<HTMLElement>("[data-act]");
    if (!act || (act as HTMLButtonElement).disabled) return;
    if ((sideChatAt(act)?.actions ?? actions).click(act)) return;
    switch (act.dataset.act) {
      case "open-routine":
        void Promise.all([api.routinesList(Number(act.dataset.routineMember ?? memberId())), api.membersList()]).then(([routines, team]) => {
          const routine = routines.routines.find(r => r.id === Number(act.dataset.routine));
          if (routine) openRoutineView(routine, team.members);
          else refreshRoutineLinks();
        }).catch(error => toaster.info(describeError(error)));
        break;
      case "search":
      case "search-close":
        break;
      case "share-member": {
        const member = memberId();
        const face = (size: number): string => members.faceOf(member, size).replace(/ data-presence-member="\d+"/g, "");
        openMenu(act, [], "", () => {}, undefined, [{ label: t("template.copyTitle"), desc: t("template.copyHint"), ...(face(24) ? { mark: `<span class="share-faces">${face(20)}${face(24)}</span>` } : { icon: "copy" as const }),
          run() { closeMenu(); askInChat(member, "share-template"); } }], { className: "share-card" });
        break;
      }
      case "peer-chat": case "subagent-chat":
        peer?.close();
        peer = openMemberConversation(memberChat, act, () => turns, members.personOf, waiting, () => state.files, () => { peer = null; });
        break;
      case "jump-quote":
        void jumpQuote(act).catch(err => toaster.info(describeError(err)));
        break;
      case "drop-missing":
        missingFiles.splice(Number(act.dataset.index), 1);
        drawFile();
        break;
      case "copy-code": {
        const code = act.closest(".message-code")?.querySelector("code")?.textContent;
        if (code !== undefined && code !== null) void copyButton(act, code).catch(err => toaster.info(describeError(err)));
        break;
      }
      case "attachment-image": {
        attachmentMedia.show(act, src => openLightbox(act, src));
        break;
      }
      case "lightbox":
        openLightbox(act);
        break;
      case "pdf-expand":
        togglePdfExpand(act);
        break;
      case "manage-usage":
        void api.openExternalUrl(CHATGPT_USAGE_URL).catch((error) => toaster.info(describeError(error)));
        break;
      case "cli-signin":
      case "cli-signin-cancel":
      case "cli-install": {
        const turnId = Number(act.closest<HTMLElement>(".tn[data-id]")?.dataset.id), cli = act.dataset.cli as CliBrainId;
        if (!Number.isSafeInteger(turnId) || !CLIS.some((known) => known.id === cli)) break;
        if (act.dataset.act === "cli-install") void signin.install(cli);
        else if (act.dataset.act === "cli-signin") void signin.start(turnId, cli);
        else void signin.cancel(turnId, cli);
        break;
      }
      case "attach":
        picker.value = ""; picker.click();
        break;
      case "unattach-file": {
        const id = Number(act.dataset.file);
        removeFile(id);
        input.focus();
        break;
      }
      case "no":
        void answer(false);
        break;
      case "always":
        void answer(true, true);
        break;
      case "yes":
        void answer(true);
        break;
    }
  });

  const sendOrEndRecording = (): void => {
    if (!voiceControls.submit()) void send();
  };
  composer.addEventListener("submit", (e) => {
    e.preventDefault();
    sendOrEndRecording();
  });
  input.addEventListener("keydown", (e) => {
    if (!sendsOnEnter(e)) return;
    e.preventDefault();
    sendOrEndRecording();
  });
  cancelGesture().register(() => {
    const task = composerTask();
    return visible && !roomPane.active && !fileSend.busy && task && !document.activeElement?.closest(".side-chat") ? {
      key: task.key, immediate: task.key.startsWith("voice:"), button: voiceControls.stop, hint: t("common.cancelAgain"),
      cancel: () => { void stopComposerTask().catch(error => toaster.info(describeError(error))); },
    } : null;
  });
  actions.registerCancel();
  input.addEventListener("input", () => { fit(); clearTimeout(draftTimer); draftTimer = setTimeout(() => { if (el.isConnected) saveComposerDraft(); }, 300); });
  members.bindMentions(input);
  bindComposerHistory(input, () => api.agentSent({ member_id: memberId() }), pageDraft);
  picker.addEventListener("change", () => {
    const chosen = Array.from(picker.files ?? []);
    if (chosen.length > 0) void attachAll(chosen);
  });
  bindFilePaste(input, pasted => { void attachAll(pasted); }, fit, () => files.map(file => file.name));

  const voiceControls = bindComposerVoice(composer, {
    hold: () => app.device().dictation_mode === "hold",
    scope: () => visible && !roomPane.active && conversationId() !== undefined ? draftKey() : undefined,
    canStart: () => !actions.rewinding && !listening,
    stopTask() {
      if (!actions.rewinding && composerTask()) void stopComposerTask().catch(error => toaster.info(describeError(error)));
    },
    start() {
      prediction.clear();
      voiceMember = memberId();
      const conversation = conversationId()!;
      rememberVoiceBoundary(voiceMember, conversation);
      return { memberId: voiceMember, conversationId: conversation };
    },
    keep() {
      const key = draftKey(voiceMember, voiceConversation);
      return !!(key === composerKey ? pageDraft.pageId : savedDraft(key)?.pageId);
    },
    prepare: preparingVoice,
    draw() { drawComposerTask(); drawComposer(); fit(); },
    deliver(words) {
      const key = draftKey(voiceMember, voiceConversation);
      if (key !== composerKey) keepDraft(key, withSpeech(savedDraft(key) ?? { text: "", files: [], missing: [] }, words));
      else {
        appendSpeech(input, words);
        correctionLearning.seed(input.value, words);
        saveComposerDraft();
        focusComposer();
      }
    },
    finished(sent) {
      if (sent) {
        startHearing(voiceMember);
        if (visible) render(true);
      } else takeBackVoiceDraft();
    },
  });
  window.addEventListener("focus", () => { if (lows.some(w => w.until === undefined)) drawQuotas(); });

  async function openLibraryPage(page: LibraryPage): Promise<void> {
    const anchor = range.more ? turns[turnWindow.before + Math.floor((turnWindow.mounted - 1) / 2)]?.id : undefined;
    const back = new LibraryVisit(page, memberId(), conversationId(), turnWindow.snapshot(), scroller.scrollTop, !turnWindow.after && atBottom(), anchor);
    libraryReturn = back;
    const opened = pagesHost.show(page.id, page.title, () => leaveLibraryPage(back));
    try {
      if (page.turn === undefined) {
        await opened;
        return;
      }
      if (back.destination !== undefined && back.destination !== back.conversation) openConversation(back.member, back.destination, page.turn, true);
      else {
        await back.readCard(turns);
        if (libraryReturn === back && !thread.querySelector(`.tn[data-id="${page.turn}"]`)) render();
      }
    } catch (error) {
      if (libraryReturn !== back) return;
      pagesHost.close();
      toaster.info(describeError(error));
      return;
    }
    await opened;
  }
  function leaveLibraryPage(back: LibraryVisit): void {
    if (libraryReturn !== back) return;
    libraryReturn = null;
    if (memberId() !== back.member || roomPane.active || conversationId() !== back.destination) return;
    if (back.spoke) { render(true); return; }
    if (back.conversation === undefined || conversationId() === back.conversation) { render(); return; }
    openConversation(back.member, back.conversation, back.anchor, true);
    const home = range;
    void load(false).then(() => {
      if (range !== home || !turnWindow.restore(back.window)) return;
      releaseRichScroll(scroller);
      render();
      if (back.bottom) { followRichScroll(scroller); scroller.scrollTop = scroller.scrollHeight; }
      else scroller.scrollTop = back.top;
    });
  }

  async function revealTurn(id: number): Promise<void> {
    releaseRichScroll(scroller);
    if (!turns.some(turn => turn.id === id)) {
      readingTarget = { member: memberId(), conversation: conversationId(), id, quiet: true };
      openingWindowTarget = undefined;
      return readPage(false);
    }
    if (turnWindow.focus(String(id), turns.map(turn => String(turn.id)))) { drawingFollows = false; render(); }
  }

  async function jumpQuote(control: HTMLElement | MessageQuote): Promise<void> {
    const quotedAt = control instanceof HTMLElement ? Number(control.closest<HTMLElement>(".tn[data-id]")?.dataset.id) : Infinity;
    const quote = control instanceof HTMLElement ? turns.find(turn => turn.id === quotedAt)?.quote : control;
    if (!quote) return;
    const member = memberId(), conversation = conversationId(), origin = range;
    const source = (items: AgentTurn[]) => quotedTurn(items.filter(turn => turn.id < quotedAt), quote.text);
    let target = source(turns), pagesPastMatch = 1;
    while (range.before !== undefined && (!target || target.rank < 3 && pagesPastMatch-- > 0)) {
      const before = range.before, page = await api.agentHistoryList({member_id:member,conversation_id:conversation,before_id:before,limit:PAGE_SIZE});
      if (origin !== range || range.before !== before || member !== memberId() || conversation !== conversationId()) return;
      turns = range.apply(turns, { before_id: before }, page, range.rows(page, actions.retracted));
      const older = source(threadOrder(page.turns)); if (older && older.rank > (target?.rank ?? 0)) target = older;
    }
    if (target) { await revealTurn(target.turn.id); showQuoted(thread.querySelector(`.tn[data-id="${target.turn.id}"]`), quote.text); }
  }

  onReplySpeechChanged(() => { presentationVersion++; render(); });
  app.onEvent((event) => {
    if (event.type === "Hotkey" && event.kind === "cancel_key" && visible ) cancelGesture().press();
    if (event.type === "Hotkey" && event.kind === "cancel_reset") cancelGesture().clear();
    if (event.type === "OpenSideChat") {
      app.go("agent");
      void members.ready().then(() => openWaiting(event.member_id, event.conversation_id, event.chat_id));
      return;
    }
    members.follow(event);
    proactive.follow(event);
    if (routineRead && (event.type === "RoutinesChanged" || event.type === "CoreReady")) refreshRoutineLinks();
    if (event.type === "CoreReady") {
      for (const member of conversationCache.keys()) conversationsDirty.add(member);
      wholeReadDue(memberId());
      scheduleRefresh();
    }
    if (event.type === "ConversationsChanged") { conversationsDirty.add(event.member_id); wholeReadDue(event.member_id); conversationChange(event.member_id); }
    if (event.type === "SettingsChanged" && visible) next.readSetting();
    if (event.type === "AgentTurn") {
      const member = event.member_id ?? RAPHAEL_ID;
      if (visible && !memberChat.hidden && member === memberId()) {
        next.changed(event.turn_id);
        if (event.turn_id) peer?.changed?.(-event.turn_id);
      }
      conversationsDirty.add(member);
      conversationChange(member);
      if (voiceDraft?.member === member && event.turn_id) voiceDraft = null;
    }
    if (event.type === "QuotaChanged") void readQuotas();
    if (event.type === "QuotaWarning") { lows = [...lows.filter(w => w.provider !== event.provider || w.period !== event.period), event]; drawQuotas(); }
    if (event.type === "BrainsChanged") void readSignin();
    if (event.type === "MembersChanged") slashMenu.invalidate();
    if (wantsRefresh(event)) {
      if (event.type === "WorkerChanged") {
        peer?.changed?.(event.task_id);
        for (const turn of turns) if (hasWorkerTask([turn], event.task_id)) dirtyTurnIds.add(turn.id);
        const loaded=hasWorkerTask(turns,event.task_id);
        if (!loaded && visible && !roomPane.active && renderedPage!==pageStamp()) render();
        scheduleRefresh(loaded ? 0 : 1000+REFRESH_DELAY_MS);
      }
      else if (event.type === "AgentTurn" && (event.member_id ?? RAPHAEL_ID) === memberId()) { desktop.refreshStatus(); if (event.turn_id) dirtyTurnIds.add(event.turn_id); scheduleRefresh(); }
      if (event.type !== "WorkerChanged" || event.state !== "running" || !hasWorkerTask(turns, event.task_id)) members.changed(event.type === "WorkerChanged" ? 1000 : undefined);
    }
    waiting?.follow(event);
    if (event.type === "AgentQuestion") {
      setQuestion(openQuestion(arm(event)));
      drawDock();
      redrawCards();
      members.changed();
    } else if (event.type === "AgentQuestionClosed") {
      questions.delete(event.id);
      answeringQuestions.delete(event.id);
      armsAt.delete(event.id);
      cardReads.delete(event.id);
      drawDock();
      redrawCards();
      members.changed();
    } else if (event.type === "Dictation" && event.agent) {
      const member = event.member_id ?? RAPHAEL_ID;
      if (event.phase === "listening" || event.phase === "processing") {
        prediction.clear();
        if (!listening || voiceMember !== member) rememberVoiceBoundary(member);
        voiceMember = member;
      }
      listening = event.phase === "listening";
      if (event.phase === "processing") startHearing(member);
      else if (!listening) {
        if (event.phase === "cancelled" || event.phase === "failed") takeBackVoiceDraft();
        stopHearing();
      }
      drawComposerTask();
      if (visible) render(event.phase === "processing");
    }
  });

  onAvatarChange(() => {
    presentationVersion++;
    drawFaces();
    void members.load();
    if (visible) render();
  });

  onLocaleChange(() => {
    presentationVersion++;
    closeMediaLightbox();
    void slashMenu.refresh();
    drawWords();
    draftPanel.redraw();
    drawQuotas();
    drawComposer();
    for (const child of thread.children) drawnHTML.delete(child);
    render();
  });
  drawWords();
  drawFaces();
  drawComposer();
  drawBackgroundQuestions();

  let memberJump = 0;
  window.addEventListener("raphael:open-member", event => {
    if (!el.isConnected) return;
    const jump = ++memberJump;
    const { memberId, turnId } = (event as CustomEvent<{ memberId: number; turnId?: number }>).detail;
    void members.load().then(async () => {
      if (jump !== memberJump) return;
      members.select(memberId);
      if (!turnId) return;
      await load(false);
      const generation = loads;
      const result = await api.agentHistoryList({ member_id: memberId, before_id: turnId + 1, limit: PAGE_SIZE });
      if (!visible || jump !== memberJump || generation !== loads || memberId !== members.current()) return;
      const target = result.turns.find(turn => turn.id === turnId);
      if (target?.conversation_id !== undefined) {
        openConversation(memberId, target.conversation_id, turnId);
        return;
      }
      if (target && !turns.some(turn => turn.id === turnId)) turns = range.through(turnId, result, actions.retracted);
      await revealTurn(turnId);
      el.querySelector<HTMLElement>(`.tn[data-id="${turnId}"]`)?.scrollIntoView({ block: "center" });
    }).catch(error => toaster.info(describeError(error)));
  });

  function currentChatPlace(): ChatPlace {
    const room = currentRoomId();
    if (room !== null) return { page: "room", room };
    const preview = libraryReturn?.member === memberId() && !libraryReturn.spoke;
    return { page: "member", member: memberId(), conversation: preview ? libraryReturn?.conversation : conversationId() };
  }

  function chatPlaceExists(place: ChatPlace): boolean {
    if (place.page === "room") return roomExists(place.room);
    if (!members.nameOf(place.member)) return false;
    const list = conversationCache.get(place.member);
    return place.conversation === undefined || !list || list.some(conversation => conversation.id === place.conversation);
  }

  function showChatPlace(place: ChatPlace): void {
    if (place.page === "room") { void openGroupChat(place.room); return; }
    if (place.conversation !== undefined) openConversation(place.member, place.conversation, undefined, false, true);
    else members.select(place.member, true);
  }

  function keepNavigationPlace(): boolean {
    if (roomPane.active) return roomPane.keepNavigationPlace();
    if (question || questionWaits(turns, pendingHere())) return true;
    if (!heldDraft() && !state.bubbleEditing) return false;
    (state.bubbleEditing ? thread.querySelector("textarea") : input)?.focus({ preventScroll: true });
    return true;
  }

  return {
    id: "agent",
    el,
    sidebar: members.column,
    loadSidebar: () => members.load(),
    settingsOf: () => members.settings.isOpen() ? members.current() : null,
    conversationShown,
    keepNavigationPlace,
    placeKnown: () => named,
    currentChatPlace,
    chatPlaceExists,
    showChatPlace,
    show(arg) {
      const wasVisible = visible;
      const settingsFor = typeof arg === "string" && arg.startsWith("member-settings:") ? Number(arg.slice("member-settings:".length)) : null;
      if (settingsFor !== null && !members.settings.isOpen() && !roomPane.active) chatPlace = wasVisible && !scroller.hidden ? { bottom: atBottom(), top: scroller.scrollTop } : { bottom: true, top: 0 };
      const leavingSettings = settingsFor === null && members.settings.isOpen();
      if (settingsFor === null) members.closeSettings();
      if (leavingSettings) restoreChatPlace();
      if (!wasVisible) beginOpening();
      visible = true;
      if (!wasVisible) next.readSetting();
      if (settingsFor !== null) { reading.cancel(); prediction.clear(); }
      if (settingsFor === members.current()) { members.openSettings(); if (roomPane.active) roomPane.close(); desktop.sync(); }
      if (arg === "computer") { if (roomPane.active) roomPane.close(); members.computer(); }
      if (arg === "raphael") { if (roomPane.active) roomPane.close(); members.select(RAPHAEL_ID); }
      const draft = draftText(arg);
      const refocus = (): void => {
        if (!isTrayAction(arg) && !members.settings.isOpen() && (!wasVisible || draft !== null)) focusComposer();
      };
      void load(false).then(() => {
        if (visible && !scroller.hidden && (!wasVisible || draft !== null)) {
          if (openingThread) finishOpening();
          else if (draft !== null && !memberChat.dataset.rzView) scroller.scrollTop = scroller.scrollHeight;
        }
        if (visible) drawComposerTask();
        refocus();
      });
      if (slashStale) { slashStale = false; void slashMenu.refresh(); }
      if (!wasVisible) { members.show(); proactive.drawEntry(); }
      if (!roomPane.active) desktop.show();
      else void roomPane.refresh();
      messageResize?.observe(scroller);
      if (!roomPane.active) showDrop();
      for (const target of [stage, composer, askCard, draftPanel.el]) dropResize?.observe(target);
      if (!wasVisible) void members.load();
      if (!wasVisible) void proactive.load();
      if (settingsFor === null && (!wasVisible || leavingSettings)) {
        statusConversationOpened();
        if (leavingSettings) members.readCurrent();
      }
      void readQuotas();
      void readSignin();
      if (draft !== null) putExample(draft);
      if (isTrayAction(arg)) members.command(arg);
      void api
        .agentQuestionOpen()
        .then((open) => {
          if (open) setQuestion(openQuestion(arm(open)));
          drawDock();
          refocus();
        })
        .catch(() => {});
      drawBackgroundQuestions();
    },
    hide() {
      latestMessages.reset(); reading.cancel();
      roomPane.cancelReading();
      next.reset();
      stopReplySpeech(el);
      unreadStatusVisit = undefined;
      voiceControls.release();
      saveComposerDraft();
      desktop.hide();
      hideTooltip();
      hideSelection();
      loadedThread = false;
      visible = false;
      drawComposerTask();
      fileSend.cancel();
      cancelGesture().sync();
      closeMediaLightbox();
      hideDrop();
      attachmentMedia.reset();
      previews.pause();
      messageResize?.disconnect();
      dropResize?.disconnect();
      members.hide(); proactive.drawEntry();
      input.dispatchEvent(new Event("blur"));
      clearTimeout(holdTimer);
      scroller.classList.remove("is-opening");
      loads++;
      loadingEarlier = false;
      stopTicker();
      if (refreshTimer !== null) clearTimeout(refreshTimer);
      refreshTimer = null;
      clearTimeout(stopRecheck);
      stopRecheck = undefined;
    },
  };
}
