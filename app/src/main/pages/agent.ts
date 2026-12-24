import { bindNavLayer } from "../nav-layers";
import type { ChatPlace } from "../place-history";
import { visibilityGate, windowVisible } from "../window-visibility";
import { mergeDrafts, readDraftWords, writeDraftWords, type ComposerDraft, type ComposerFile } from "../composer-drafts";
import { cardDisclosureHTML, cardFailure, cardHTML, cardPromptText } from "../card";
import { patchThread, threadLineIdentity } from "../thread-diff";
import { sameWire, ThreadRenderCache } from "../thread-render";
import { mountTranscriptWindow, TranscriptWindow } from "../transcript-window";
import { composioAction, composioText } from "../composio-result";

import { conversationChange, newestConversation, type ConversationInfo } from "../conversation-list";
import { eventRead } from '../event-read';
import { cancelGesture } from "../../shared/cancel-gesture";
import { openActions } from "../member-column";
import { modelMissingHTML } from "../models-notice";
import { mountConversationFind } from "../conversation-find";
import { mountStatusLight } from "../status-light";
import { liveStates } from "../slime";
import { mountCardFloat } from "../card-float";
import { openRoutineView } from "../routine-view";
import { createAttachmentMedia } from "../attachment-media";
import { adoptPicture } from "../media-cache";
import { ATTACH_MAX, FILE_MAX_BYTES, TOTAL_MAX_BYTES, attachmentLimit, readComposerFile, attachRefusal, base64Of, bindFilePaste, draftFileHTML, fileMime, fileKind, mountStageDrop } from "../attachments";
import { closeMediaLightbox, openMediaLightbox } from "../media-lightbox";
import { keepReadingPlace } from "../reading-place";
import { wholeLinks } from "../composer-links";
import { mountSlashMenu } from "../slash-menu";
import { appCommandOf, runAppCommand, sentAsMessage } from "../app-commands";
import { skillReportHTML } from "../skill-report";
import { getLocale, onLocaleChange, t } from "../i18n";

import { plainReplies } from "../../shared/anime";
import * as api from "../api";
import { createContextReading } from "../context-reading";
import { createLinkPreviews, type LinkPreview } from "../link-previews";
import { messageClipboardHTML, messagePlainText, pressedPart } from "../message-content";
import { onReplySpeechChanged, playReplySpeech, stopReplySpeech } from "../reply-speech";
import { mountRichContent, preserveRichScroll, richScrollFollows, followRichScroll, releaseRichScroll, RICH_POINT, type RichPoint } from "../message-rich";
import { mountConversationScroll, passWheelUnder } from "../conversation-scroll";
import { openUnread, unreadInTail, unreadLine } from "../unread-divider";
import { measureMessagePreviews, messagePreviewMeasure } from "../message-preview";
import { messageTooltip } from "../message-tooltip";
import { quoteHTML, selectionQuote } from "../message-quote";
import { copyStoredPicture, mediaAttachment, mediaPicture, mediaVideo, pictureQuote } from "../picture-message";
import { contextMenuTarget } from "../context-menu";
import { ReplyPacing } from "../reply-pacing";
import { onAvatarChange } from "../avatar";
import "../background-questions.css";
import type { BackgroundQuestions } from "../background-questions";
import { RAPHAEL_ID, faceHTML, liveWords, memberPlaceholder, unreadFromIn } from "../members";
import { createMembers } from "../members-shell";
import { createProactive } from "../proactive";
import { cardTurns, livePlan, outHTML, planHTML } from "../proactive-cards";
import { createDraftPanel, hasDrafts } from "../member-draft";
import { mountBackgroundQuestions } from "../background-mount";
import { TYPED, VOICE, delegatedTurn, exchangeTurn, mergeTurns, newestMatch, oldestId, refreshTurns, sourceOf, startedTurns, threadItems, threadOrder, turnMessageOrder, visibleTurn, waitingTurn } from "../conversation";
import { carryTyped } from "../secret-card";
import { carryMoved } from "../typed-carry";
import { carryEditor, lastOwnerTurnId, ownerEditable } from "../message-edit";
import { chatCardAction } from "../chat-cards";
import { carryInlineSetup, mountInlineConnectionSetup } from "../connection-setup";
import { carryMail } from "../mail-card";
import { mountPages } from "../page-card";
import { menuReactionsHTML, mountMessageMetadata, ownReaction } from "../message-metadata";
import { MORE_EMOJI, openEmojiPicker } from "../emoji-picker";
import { mountMailActions } from "../mail-actions";
import { answerOwnerPage, mountOwnerQuestions, questionWaits } from "../owner-questions";
import { mountPendingQuestions } from "../pending-questions";
import { approvalCopy, permissionFor } from "../permission-card";
import { memberAccent, memberColor, memberSwitch, ownerBubble } from "../owner-bubble";
import { openPeerChat, type PeerChatView } from "../peer-chat";
import { exchangeView } from "../exchange-line";
import { dayLabel, describeError } from "../format";
import { CHATGPT_USAGE_URL, CLAUDE_USAGE_URL } from "../cli-brains";
import { CLIS } from "../cli-list";
import { subscriptionName } from "../usage-blocks";
import { quotaWarningText, type QuotaWarning } from "../quota-warning";
import { createCliSignin, signinRetry } from "../cli-signin";
import { loadingHTML } from "../loading";
import {
  type TimelineState,
  type TurnLook,
  dayHTML,
  emptyTimelineState,
  forgetReruns,
  updateLiveTimes,
  hasWorkerTask,
  isLive,
  markSeen,
  noteTaskEnds,
  pendingTurnHTML,
  latestProgress,
  presenceWant,
  standingPresence,
  knownFiles,
  fileLinks,
  livePresenceHTML,
  parseMediaPayload,
  requestRerun,
  requestStop,
  safeMediaSrc,
  signinOf,
  stepsOpen,
  turnDoer,
  turnHTML,
  wantsRefresh,
} from "../timeline";
import type { PageArgument, AgentQuestion, AgentTurn, AppContext, CliBrainId, GroupDraft, Member, MemberDraft, MessageQuote, OwnerQuestion, Page, TurnAttachment, WireAttachment } from "../types";
import { closeAndPress } from "../dismissals";
import { btn, closeMenu, copyButton, copyRich, esc, ico, iconButton, infoMs, openMenu, patchHTML, toaster } from "../ui";
import { askInChat } from "../chat-ask";
import { createRoomPane, currentRoomId, openGroupChat, roomExists } from "../group-chats";
import { bindActionMode, bindComposerPrediction, bindComposerRow, bindPageComposer, composerHTML, drawTaskSlot, openWaitingFileMenu } from "../chat-composer";
import { mountRichField, richFieldOf } from "../composer-rich-field";
import { mountComposerBrain } from "../composer-brain";
import { mountComposerFolder } from "../composer-folder";
import { mountComposerPlus } from "../composer-plus";
import { bindComposerHistory } from "../composer-history";
import { bindComposerLearning, learnComposerCorrections } from "../composer-learning";
import { earlierMessage, rewindItem, rewindMessage, rewindRefusal, showReadNotice } from "../message-rewind";
import { mountDesktopViewer } from "../desktop-viewer";
import "../agent.css";
import "../members.css";
import { raphaelName } from "../raphael";

const PAGE_SIZE = 50;
const BOTTOM_SLACK_PX = 80;
const REFRESH_DELAY_MS = 150;
const STOP_RECHECK_MS = 15_000;
const T3_ARMS_AFTER_MS = 600;
export const TYPED_MAX_CHARS = 100_000;
const HEARING_MAX_MS = 120_000;

export function openQuestion(q: AgentQuestion): AgentQuestion {
  const always = typeof q.always === "string" && q.always !== "" ? q.always : undefined;
  return { ...q, always, tier: always ? "T2" : q.tier };
}

export function askLabels(q: AgentQuestion | null): { yes: string; no: string; always: string | null } {
  const always = q?.always ? q.always : null;
  return {
    yes: (always !== null && q?.yes) || t("local.allow"),
    no: (always !== null && q?.no) || t("perm.deny"),
    always,
  };
}

export function typedQuestion(words: string, withFiles = false): string | null {
  const text = words.trim();
  if ((text === "" && !withFiles) || text.length > TYPED_MAX_CHARS) return null;
  return text;
}

export { ATTACH_MAX, FILE_MAX_BYTES, TOTAL_MAX_BYTES, attachRefusal, base64Of };
export const IMAGE_MAX_BYTES = FILE_MAX_BYTES;
export const PDF_MAX_BYTES = FILE_MAX_BYTES;
export const PDF_TYPE = "application/pdf";
export const PICKER_ACCEPT = "";
export const attachmentType = fileMime;
export const attachLimit = attachmentLimit;
export type { ComposerFile } from "../composer-drafts";
export const wireAttachments = (files: readonly ComposerFile[]): WireAttachment[] => files.map(({ name, mime, data, stored_id }) => ({ name, mime, data, ...(stored_id ? { stored_id } : {}) }));

export const sendsOnEnter = (e: Pick<KeyboardEvent, "key" | "shiftKey" | "isComposing" | "keyCode">): boolean =>
  e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229;

export function draftText(arg: PageArgument | undefined): string | null {
  if (typeof arg !== "string" || !arg.startsWith("draft:")) return null;
  return arg.slice("draft:".length).slice(0, TYPED_MAX_CHARS);
}

interface Outgoing {
  key: string;
  requestId: string;
  member: number;
  conversationId?: number;
  text: string;
  sentAt: number;
  files: TurnAttachment[];
  quote?: MessageQuote;
  replaces?: AgentTurn;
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
  keepReadingPlace(scroller, ".thread > li");
  const none = el.querySelector<HTMLElement>(".ra-none")!;
  const wait = el.querySelector<HTMLElement>(".ra-wait")!;
  const dock = el.querySelector<HTMLElement>(".ra-dock")!;
  let waiting: BackgroundQuestions | null = null;
  const backgroundSlot = document.createElement("div");
  backgroundSlot.className = "ra-bgq";
  backgroundSlot.dataset.mount = "background-questions";

  let visible = false;
  let unreadFrom: number | null = null;
  let unreadCaptured = false;
  let openingThread = true;
  let composerBrain: ReturnType<typeof mountComposerBrain> | undefined;
  let composerFolder: ReturnType<typeof mountComposerFolder> | undefined;
  const chosenConversations = new Map<number, number>();
  let unreadStatusVisit: number | undefined;
  const contextReading = createContextReading({ usageContext: async id => api.usageContext(id), changed: () => members.refreshContext() });
  const members = createMembers({
    app,
    context: () => contextReading.current(),
    onOpenConversation: (member, conversation, turn) => openConversation(member, conversation, turn),
    onOpenPage: (_member, page) => void openLibraryPage(page),
    conversationOf: member => chosenConversations.get(member),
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
        if (unreadFrom !== null) {
          render();
          if (needsUnreadHistory()) { void load(true); return; }
        }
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
  const cardFloat = mountCardFloat({ stage, scroller, thread, memberOfCard: () => members.member() });
  el.prepend(members.column);
  el.append(members.details);
  el.append(members.settings.el);
  let screenOf = (): number => members.current();
  const desktop = mountDesktopViewer(members.details, () => screenOf(), {
    timeline: el.querySelector<HTMLElement>(".thread")!, conversation: () => conversationId(),
    name: () => members.nameOf(screenOf()),
    face: () => members.faceOf(screenOf(), 22),
    closePanel: () => members.setDetails(false),
    openPanel: () => { if (!members.settings.isOpen()) members.computer(); }, panelVisible: () => members.detailsOpen() && members.details.dataset.detailsTab === 'computer',
    detailsOpen: () => members.detailsOpen(),
    changed: () => { if (visible && !scroller.hidden) drawThread(); },
    trySkill: text => void send({ text }),
    showConversation: () => app.go("agent"),
    stop: turnId => { const turn = turns.find(turn => turn.id === turnId); return turn?.task ? api.workerCancel(turn.task.id) : turn?.session_id ? api.agentStop(turn.session_id, memberId()) : Promise.resolve(); },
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
    open: (member, conversation) => {
      if (conversation === null) members.select(member);
      else openConversation(proactive.taskOf(conversation) ? RAPHAEL_ID : member, conversation);
    },
  });
  const raphaelMember = () => members.roster().find(member => member.id === RAPHAEL_ID);
  const proactive = createProactive({
    el, head, trigger: conversationButton, headLeft: el.querySelector<HTMLElement>(".mb-head-l")!, headRight: el.querySelector<HTMLElement>(".ra-tools")!, column: el.querySelector<HTMLElement>(".ra-col")!, scroller,
    sidebarTop: members.column.querySelector<HTMLElement>(".mb-top"),
    ready: () => named,
    raphael: raphaelMember,
    inRaphael: () => members.current() === RAPHAEL_ID,
    shown: () => visible && windowVisible() && !roomPane.active,
    conversation: () => chosenConversations.get(members.current()),
    mainConversation: () => raphaelMember()?.main_conversation_id ?? conversationCache.get(RAPHAEL_ID)?.find(item => item.is_default && !item.task)?.id,
    feedUnread: () => { const raphael = raphaelMember(); return !!raphael && unreadFromIn(raphael, raphael.main_conversation_id ?? undefined) !== null; },
    face: (id, size) => members.faceOf(id, size),
    openConversation: id => openConversation(RAPHAEL_ID, id),
    openRaphael: () => app.go("agent", "raphael"),
    openMember: id => members.select(id),
    redraw: () => { presentationVersion++; statusLight.draw(); drawComposerTask(); if (visible && !scroller.hidden) { render(); desktop.sync(); greetIfSilent(); } },
    refresh: () => scheduleRefresh(),
    reread: () => { wholeReadDue(RAPHAEL_ID); scheduleRefresh(); },
  });
  screenOf = () => (members.current() === RAPHAEL_ID ? proactive.taskOf(conversationId())?.out : undefined) ?? members.current();
  document.addEventListener("visibilitychange", proactive.draw);
  const conversationCache = new Map<number, ConversationInfo[]>();
  let targetTurn: number | undefined;
  let targetQuiet = false;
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
  const belongs = (sent: Outgoing): boolean => sent.member === memberId() && sent.conversationId === conversationId();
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
        if (transient && !restored.has(draftKey()) && !readDraftWords(`member:${draftKey()}`)) {
          restored.set(draftKey(), transient);
          setNotSent(draftKey(), notSent.get(composerKey));
          discardComposerDraft(composerKey);
          writeDraftWords(`member:${draftKey()}`, { text: wholeLinks(transient.text), quote: transient.quote });
        }
        input.value = ""; files = []; missingFiles = []; composerQuote = undefined;
        loadComposerDraft(); drawQuote(); drawFile(); fit();
      }
      if (same && chosen === chosenConversations.get(member)) return;
      if (member === memberId()) drawConversation();
      window.dispatchEvent(new CustomEvent("conversation-opened", { detail: member }));
    } catch { }
  }

  function openConversation(member: number, id: number, turnId?: number, quiet = false, keepDetailsTab = false): void {
    const changed = memberId() !== member;
    if (!changed && !roomPane.active && conversationId() === id && turnId === undefined) {
      members.select(member, keepDetailsTab);
      return;
    }
    chosenConversations.set(member, id); targetTurn = turnId; targetQuiet = quiet;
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

  const memberChat = el.querySelector<HTMLElement>(".mb-chat")!;
  let peer: PeerChatView | null = null;
  const roomPane = createRoomPane(app, () => {
    el.classList.remove("is-room"); memberChat.hidden = false;
    el.querySelector(".mb-head-l")!.append(members.picker);
    if (visible) { members.show(); desktop.show(); }
  }, () => { if (visible) attachmentMedia.sync(); });
  el.append(roomPane.el);
  window.addEventListener("raphael:open-room", event => {
    if (!el.isConnected) return;
    prediction.clear();
    unreadFrom = null;
    unreadCaptured = false;
    openingThread = true;
    if (!roomPane.active) input.value = input.value;
    desktop.hide(true);
    el.classList.add("is-room"); memberChat.hidden = true;
    roomPane.el.querySelector(".room-picker")!.append(members.picker);
    members.show();
    void members.load();
    void roomPane.open((event as CustomEvent<{roomId:number}>).detail.roomId);
  });

  const composer = document.createElement("form");
  composer.className = "composer";
  composer.noValidate = true;
  composer.innerHTML = composerHTML(true);
  const input = mountRichField(composer.querySelector<HTMLElement>(".cmp-input")!);
  const prediction = bindComposerPrediction(input);
  const predictionNotices = new Map<number, { revision: number }>();
  const predictedTurns = new Map<number, number>();
  let predictionSettingsRead = 0, predictionEnabled = false, predictionTurn = 0, predictionBaseline = 0;
  const pageDraft = bindPageComposer(input);
  const correctionLearning = bindComposerLearning(input);
  const commandRunner = { go: (page: "settings", argument: PageArgument) => app.go(page, argument),
    send: (text: string) => { input.value = text; void send(); }, skillReport: () => void showSkillReport() };
  async function showSkillReport(): Promise<void> {
    const id = memberId(), conversation = conversationId();
    try {
      const { report } = await api.membersSkillReport(id);
      if (id !== memberId() || conversation !== conversationId()) return;
      reportFrom = newestDrawn;
      reportSlot.innerHTML = skillReportHTML(report);
      followRichScroll(scroller);
      scroller.scrollTop = scroller.scrollHeight;
    } catch (err) {
      toaster.info(describeError(err));
    }
  }
  const slashMenu = mountSlashMenu(input, { memberId, scope: app, changed: () => { presentationVersion++; render(); },
    appCommand: command => runAppCommand(command, commandRunner) });
  const attachButton = composer.querySelector<HTMLElement>(".cmp-attach")!;
  bindActionMode(composer.querySelector<HTMLElement>(".cmp-mode")!);
  composerFolder = mountComposerFolder(composer.querySelector<HTMLElement>(".cmp-folder")!,
    () => members.member(), { onEvent: handler => app.onEvent(handler) });
  bindComposerRow(composer);
  composerBrain = mountComposerBrain(composer.querySelector<HTMLElement>(".cmp-model")!, () => members.member(), { onEvent: handler => app.onEvent(handler), changed: () => { drawModelLine(); greetIfSilent(); drawQuotas(); } });
  modelHost.addEventListener("click", event => { if ((event.target as Element).closest("[data-model-missing]")) composer.querySelector<HTMLButtonElement>(".cmp-model .mp-trigger")?.click(); });
  const voiceButton = composer.querySelector<HTMLButtonElement>(".cmp-voice")!;
  const sendButton = composer.querySelector<HTMLButtonElement>(".cmp-send")!;
  const fileChip = composer.querySelector<HTMLElement>(".cmp-file")!;
  const picker = composer.querySelector<HTMLInputElement>(".cmp-picker")!;
  fileChip.addEventListener("contextmenu", event => {
    const chip = (event.target as Element).closest<HTMLElement>(".cmp-chip[data-file]"), file = files.find(item => String(item.id) === chip?.dataset.file);
    if (!chip || !file) return;
    event.preventDefault();
    openWaitingFileMenu(chip, { x: event.clientX, y: event.clientY }, file, () => { files = files.filter(item => item !== file); drawFile(); });
  });
  mountComposerPlus(attachButton, {
    input, member: () => members.member(), update: (id, patch) => members.update(id, patch),
    pickFiles: () => { picker.value = ""; picker.click(); },
    browseApps: () => app.go("settings", "connections"),
    manage: tab => { app.go("agent", `member-settings:${memberId()}`); members.settings.showNavView(tab); },
    skillsChanged: () => slashMenu.invalidate(),
    onEvent: handler => app.onEvent(handler),
  });
  const hideTooltip = messageTooltip(el);
  const quoteCard = composer.querySelector<HTMLElement>(".cmp-quote")!;
  const hideSelection = selectionQuote({ host: el, thread, active: () => visible,
    author: message => message.matches(".bubble") ? t("chat.you") : members.nameOf(memberId()),
    onQuote: quote => { composerQuote = quote; drawQuote(); focusComposer(); },
  });
  thread.addEventListener(RICH_POINT, event => {
    const { label, text } = (event as CustomEvent<RichPoint>).detail;
    composerQuote = { text, author: t("chat.aboutPoint", { p0: label }) };
    drawQuote(); focusComposer();
  });

  const askCard = document.createElement("div");
  askCard.className = "ask-card-host";
  askCard.hidden = true;
  askCard.setAttribute("role", "group");
  askCard.innerHTML = cardHTML({ title: t("cards.permission", { p0: raphaelName() }), status: "waiting", statusText: cardPromptText("permission"), cls: "ask-card",
    body: t("perm.title"),
    content: `<pre class="local-command ask-cmd" hidden></pre>` + cardDisclosureHTML("approval", `<p class="ask-q card-body"></p>`),
    actions: `<button type="button" class="btn sm pri ask-yes" data-act="yes"><span class="ask-yes-t"></span></button>` +
      `<button type="button" class="btn sm ask-always" data-act="always" hidden></button>` +
      `<button type="button" class="btn sm ask-no" data-act="no"></button>`,
  });
  const askText = askCard.querySelector<HTMLElement>(".ask-q")!;
  const noButton = askCard.querySelector<HTMLButtonElement>(".ask-no")!;
  const alwaysButton = askCard.querySelector<HTMLButtonElement>(".ask-always")!;
  const yesButton = askCard.querySelector<HTMLButtonElement>(".ask-yes")!;
  const draftPanel = createDraftPanel({
    groups: () => members.groups(),
    onConfirm: (edited, groups) => void answer(true, false, edited, groups),
    onCancel: () => void answer(false),
  });

  let turns: AgentTurn[] = [];
  let pendingQuestions: { member: number; conversation?: number; questions: OwnerQuestion[] } | undefined;
  let canLoadEarlier = false;
  let loadingEarlier = false;
  let failure: (() => string) | null = null;
  let pending = false;
  let loads = 0;
  let loadedThread = false;
  const REMEMBERED_THREADS = 12;
  const remembered = new Map<string, { turns: AgentTurn[]; canLoadEarlier: boolean }>();
  let shownThread = "";
  const greetAsked = new Set<number>();
  let hadTurns = false;
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const pacing = new ReplyPacing(() => { if (visible) render(); }, () => reducedMotion?.matches ?? false);
  reducedMotion?.addEventListener("change", () => { pacing.flush(); if (visible) render(); });
  const details = new Set<number>();
  const state: TimelineState = emptyTimelineState();
  const attachmentMedia = createAttachmentMedia(el, id => api.core("attachments.get", { id }));
  const previews = createLinkPreviews(scroller, url => api.core<LinkPreview | null>("links.preview", { url }));
  const regenerating = new Set<number>();
  let unfinishedError: { id: number; text: string } | null = null;
  const signin = createCliSignin({
    phases: state.signin,
    redraw: () => { drawQuotas(); if (visible) render(); },
    retry: async key => {
      const cli = (Object.keys(SIGNIN_KEYS) as CliBrainId[]).find(name => SIGNIN_KEYS[name] === key);
      const turnId = cli ? look().regenerateTurnId : key;
      const turn = turns.find(item => item.id === turnId);
      if (!turn || turn.status !== "error" || look().regenerateTurnId !== turn.id || (cli && signinOf(turn)?.cli !== cli)) { void readSignin(); return; }
      if (signinRetry(turn).kind === "ask") await regenerateTurn(turn);
      void readSignin();
    },
  });
  const measureAllMessages = messagePreviewMeasure(thread);
  const messageResize = typeof ResizeObserver === "function" ? new ResizeObserver(measureAllMessages) : null;
  void document.fonts?.ready.then(measureAllMessages);
  scroller.addEventListener("conversation-measure", () => measureMessagePreviews(thread, { all: true }));
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let ticker: ReturnType<typeof setInterval> | null = null;
  let outgoing: Outgoing[] = [];
  let sent = 0;
  const sentPictures = new WeakMap<TurnAttachment, HTMLImageElement>();
  const outgoingFiles = (sending: readonly ComposerFile[]): TurnAttachment[] => sending.map(({ name, mime, data, size }) => {
    const file: TurnAttachment = { name, mime, size, preview: fileKind(mime) !== "file" && data ? `data:${mime};base64,${data}` : undefined };
    if (file.preview && fileKind(mime) === "image") {
      const image = new Image();
      image.src = file.preview;
      void image.decode().catch(() => { });
      sentPictures.set(file, image);
    }
    return file;
  });
  function adoptSentPictures(got: readonly AgentTurn[]): void {
    for (const going of outgoing) {
      const turn = got.find(item => item.session_id === going.requestId);
      going.files.forEach((file, at) => {
        const stored = turn?.attachments?.[at], image = sentPictures.get(file);
        if (image && file.preview && stored?.id && stored.name === file.name) adoptPicture(stored.id, file.preview, image);
      });
    }
  }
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
  const drafts = new Map<string, ComposerDraft>();
  const restored = new Map<string, ComposerDraft>();
  const notSent = new Map<string, { reason: string | null; retry: () => void }>();
  const draftKey = (member = memberId(), conversation = conversationId()): string => `${member}:${conversation ?? "main"}`;
  let composerKey = draftKey();
  let draftTimer: ReturnType<typeof setTimeout> | undefined;
  function saveComposerDraft(): void {
    clearTimeout(draftTimer);
    if (composerKey === "deleted") return;
    keepDraft(composerKey, { text: input.value, files: files.filter(file => !file.pending), missing: [...missingFiles], quote: composerQuote, dictation: correctionLearning.snapshot(), pageId: pageDraft.pageId });
  }
  function keepDraft(key: string, draft: ComposerDraft | undefined): void {
    if (draft && (draft.text || draft.files.length || draft.missing.length || draft.quote)) restored.set(key, draft);
    else restored.delete(key);
    writeDraftWords(`member:${key}`, draft ? { text: wholeLinks(draft.text), quote: draft.quote, pageId: draft.pageId } : undefined);
  }
  function savedDraft(key: string): ComposerDraft | undefined {
    const words = restored.has(key) ? undefined : readDraftWords<MessageQuote>(`member:${key}`);
    return words ? { files: [], missing: [], ...words } : restored.get(key);
  }
  function loadComposerDraft(): void {
    composerKey = draftKey();
    input.dispatchEvent(new Event("composer-draft-restored"));
    const saved = savedDraft(composerKey);
    if (saved) {
      restoreDraft(saved, false);
      input.setSelectionRange(input.value.length, input.value.length);
    }
    drawNotSent();
  }
  function discardComposerDraft(key: string): void {
    restored.delete(key); writeDraftWords(`member:${key}`);
    setNotSent(key);
  }
  function setNotSent(key: string, failure?: { reason: string | null; retry: () => void }): void {
    if (failure) notSent.set(key, failure); else notSent.delete(key);
    if (key === composerKey) drawNotSent();
  }
  function drawNotSent(): void {
    composer.querySelector(".composer-failure")?.remove();
    const key = composerKey, failure = notSent.get(key);
    if (!failure) return;
    const failed = document.createElement("div"); failed.className = "composer-failure"; failed.setAttribute("role", "alert");
    failed.innerHTML = cardHTML({ title: t("cards.yourMessage"), status: "failed", statusText: t("cards.sendFailed") });
    composer.prepend(failed);
    cardFailure(failed.firstElementChild, () => { setNotSent(key); failure.retry(); }, () => setNotSent(key), failure.reason);
  }
  window.addEventListener("pagehide", saveComposerDraft);
  const retracting = new Set<string>();
  let bubbleEdit: { key: string; draft: ComposerDraft } | null = null, rewinding = false, rewinds = 0;
  const shownVersions = new Map<string, { version: number; versions: number }>();
  const versionTurns = new Map<string, AgentTurn>();
  const versionKey = (turnId: number): string => `${draftKey()}:${turnId}`;
  const retracted = new Set<string>();
  let attachmentEpoch = 0;
  let attaching = 0;
  let attachQueue: Promise<void> = Promise.resolve();
  const { measure: measureDrop, reset: resetDrop } = mountStageDrop(stage, () => composer.hidden ? (draftPanel.el.hidden ? askCard : draftPanel.el) : composer, list => { void attachAll(list); });
  const dropResize = typeof ResizeObserver === "function" ? new ResizeObserver(measureDrop) : null;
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
  const pagesHost = mountPages(thread, { place: pageDraft.place, people: () => ({ nameOf: id => members.nameOf(id), colorOf: id => members.colorOf(id) }),
    shell: { fold: () => members.foldForPage(), unfold: () => members.unfoldAfterPage() } });
  mountOwnerQuestions(thread, () => { void load(false); });
  const floatingQuestions = mountPendingQuestions(thread, scroller, () => { proactive.leavePane(); return load(false); }, () => pendingQuestions?.member === memberId() && pendingQuestions.conversation === conversationId() ? pendingQuestions.questions : [], revealTurn);
  let newestDrawn = 0;
  let drewOnce = false;

  const own = (): AgentTurn[] => startedTurns(turns).filter((turn) => !exchangeTurn(turn));
  mountConversationScroll(scroller);
  passWheelUnder(el.querySelector<HTMLElement>(":scope > .mb-chat > .mb-head")!, scroller.parentElement!);
  const turnWindow = new TranscriptWindow();
  const windowMount = mountTranscriptWindow(scroller, thread, turnWindow, { draw: () => render(), older: () => load(true), canOlder: () => canLoadEarlier && !loadingEarlier && !searching });
  let drawingFollows = false;
  let openingWindowTarget: number | undefined;
  mountRichContent(scroller);
  const atBottom = (): boolean => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= BOTTOM_SLACK_PX;
  const newestId = (): number => turns.reduce((max, turn) => Math.max(max, turn.id), 0);
  const isEmpty = (): boolean =>
    !turns.some(visibleTurn) && !outgoing.some(belongs) && !hearingBelongs() && !(turns.length && proactive.planOf(conversationId()));

  const latestAnsweredId = (): number => turns.filter(turn => (turn.question.trim() || sourceOf(turn) === "continuation") && sourceOf(turn) !== "routine" && sourceOf(turn) !== "member" && turn.route !== "exchange" && !delegatedTurn(turn) && (turn.text.trim() || turn.messages?.some(m => m.kind === "reply"))).reduce((id, turn) => Math.max(id, turn.id), 0);
  const look = (): TurnLook => {
    const latest = latestAnsweredId();
    const busy = pacing.active || regenerating.size > 0 || outgoing.some(belongs) || own().some(turn => turn.status === "running" || isLive(turn.task));
    const last = newestMatch(turns, turn => turn.route !== "owner_input" || !!turn.steering);
    const unfinishedTurnId = last?.unfinished_cause && !regenerating.has(last.id) && !outgoing.some(belongs) ? last.id : undefined;
    const shared = { unfinishedTurnId, unfinishedError: unfinishedError && unfinishedError.id === unfinishedTurnId ? unfinishedError.text : undefined, regenerateTurnId: busy ? undefined : latest, revealing: (id: number) => pacing.waiting(id), waitingForOwner: desktop.waitingForOwner, memberName: members.nameOf, memberFace: (id: number, size = 18) => members.faceOf(id, size), memberAccent: members.accentOf, mentions: members.mentionTargets(),
      skills: new Map(slashMenu.skills().filter(skill => skill.enabled).map(skill => [(skill.slash_name ?? skill.name).toLowerCase(), skill.id])),
      answerable: (cardId: string) => question?.id === cardId && !answering, taskState: proactive.taskState, proposalOf: proactive.proposalOf };
    const member = members.member();
    return { ...shared, face: moving => faceHTML(member, 26, { moving }), liveFace: doer => faceHTML(person(doer), 28, { moving: true }), activityLabel: liveWords(member) };
  };
  const person = (id: number | undefined): Member => members.roster().find(one => one.id === id) ?? members.member();
  function setQuestion(next: AgentQuestion | null): void {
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
    cardFloat.sync();
    drawComposerTask();
    const member = members.member(), color = memberColor(member);
    const bubble = ownerBubble(color);
    memberChat.dataset.memberBubble = bubble.words;
    memberChat.style.setProperty("--member-bubble", bubble.fill);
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
    const asked = questionWaits(turns, pendingQuestions?.member === memberId() && pendingQuestions.conversation === conversationId() ? pendingQuestions.questions : []);
    const words = setup ? t("chat.askAboutSetup", { p0: brand[setup] ?? setup }) : asked ? t("ownerQuestion.type") : inRaphael() && proactive.taskOf(conversationId()) ? t("proactive.replyTask") : named ? memberPlaceholder(members.member().name) : "";
    if (input.placeholder !== words) input.placeholder = words;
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
    sendButton.setAttribute("aria-label", t("chat.send"));
    sendButton.dataset.tooltip = t("chat.send");
    voiceButton.setAttribute("aria-label", t("agent.voice"));
    for (const [button, label] of [
      [attachButton, t("composerPlus.label")],
    ] as const) {
      button.setAttribute("aria-label", label);
      button.title = label;
    }
    drawAskLabels();
    drawConversation();
    askCard.setAttribute("aria-label", t("agent.asking"));
    drawFile();
    drawQuote();
  }

  const sendable = (): boolean => !files.some(file => file.pending) && missingFiles.length === 0 && typedQuestion(input.value, files.length > 0) !== null;

  function drawFile(): void {
    sendButton.disabled = !sendable();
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
    quoteCard.hidden = !composerQuote;
    quoteCard.innerHTML = composerQuote ? quoteHTML(composerQuote) +
      iconButton("x", t("chat.removeQuote"), ' data-act="remove-quote"').replace(" title=", " data-tooltip=") : "";
    if (quoteCard.querySelector("img[data-attachment]")) attachmentMedia.sync();
  }

  function fileChipElement(file: ComposerFile): HTMLElement {
    const chip = document.createElement("span");
    chip.className = "cmp-chip";
    chip.dataset.file = String(file.id);
    chip.innerHTML = draftFileHTML(file, `data-act="unattach-file" data-file="${file.id}"`);
    const thumb = chip.querySelector<HTMLImageElement>(".cmp-thumb");
    if (thumb) {
      if (file.preview) { thumb.src = file.preview; chip.dataset.preview = file.preview; }
      else if (file.stored_id) void api.attachmentSource(file.stored_id).then(url => { if (thumb.isConnected) thumb.src = url; }).catch(() => {});
      else thumb.src = `data:${file.mime};base64,${file.data}`;
    }
    return chip;
  }

  function drawAskLabels(): void {
    const labels = askLabels(question);
    noButton.textContent = labels.no;
    askCard.querySelector<HTMLElement>(".ask-yes-t")!.textContent = labels.yes;
    alwaysButton.textContent = labels.always ?? "";
    alwaysButton.hidden = labels.always === null;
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
    askText.textContent = q.text;
    const asker = inRaphael() ? members.member().name || raphaelName() : members.nameOf(memberId());
    const [lead = "", ...rest] = q.text.split("\n");
    const command = lead.trim() === t("local.title") ? rest.join("\n").trim() : "";
    const copy = command ? { title: t("cards.localCommand", { p0: asker }), body: t("cards.localReview") } : approvalCopy(q.text, asker);
    askCard.querySelector(".card-title")!.textContent = copy.title;
    askCard.querySelector(".card-body.cc-state")!.textContent = copy.body;
    const commandBox = askCard.querySelector<HTMLElement>(".ask-cmd")!;
    commandBox.textContent = command;
    commandBox.hidden = !command;
    const disclosure = askCard.querySelector<HTMLElement>(".card-disclosure")!;
    const readable = q.text.split("\n").slice(1).join("\n").trim();
    const reads = q.tier === "T3" && !command;
    if (reads && copy.body === lead.trim() && readable !== "") askText.textContent = readable;
    disclosure.hidden = !!command || q.text.trim() === copy.body || copy.title.includes(q.text.trim());
    const toggle = disclosure.querySelector<HTMLElement>("[data-card-disclosure]")!;
    const open = reads && !disclosure.hidden;
    disclosure.querySelector<HTMLElement>(".card-detail")!.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.dataset.closedLabel = t("cards.show");
    const toggleLabel = toggle.querySelector("span");
    if (toggleLabel) toggleLabel.textContent = open ? t("cards.hide") : t("cards.show");
    drawAskLabels();
    noButton.disabled = alwaysButton.disabled = yesButton.disabled = answering;
  }

  function shownTurn(turn: AgentTurn): AgentTurn {
    const versions = turn.versions ?? 1, key = versionKey(turn.id);
    const pick = versions > 1 ? shownVersions.get(key) : undefined;
    if (!pick) return turn;
    if (pick.versions !== versions || pick.version >= versions) { shownVersions.delete(key); return turn; }
    return versionTurns.get(`${key}:${versions}:${pick.version}`) ?? turn;
  }

  function lastOwnerId(): number | undefined {
    return lastOwnerTurnId(turns, outgoing.some(sent => belongs(sent) && !sent.replaces));
  }

  const editable = (turn: AgentTurn): boolean => ownerEditable(turn, lastOwnerId() === turn.id);

  const renderedTurns = new ThreadRenderCache();
  let presentationVersion = 0;
  const answeredNextSteps = new Map<string, number>();
  function lines(): { key: string; html: string; turnId?: number }[] {
    const shape = look();
    const shown = startedTurns(turns);
    const active = newestMatch(shown, turn => turn.status === "running" || turn.status === "confirm" || isLive(turn.task) || turn.task?.state === "waiting");
    const placed = new Map(outgoing.filter(sent => belongs(sent) && sent.replaces).map(sent => [sent.replaces!.id, sent]));
    const sentHere = outgoing.filter(sent => belongs(sent) && !placed.has(sent.replaces?.id ?? -1));
    const held = [...placed.values()].map(sent => sent.replaces!).filter(old => !turns.some(turn => turn.id === old.id));
    const chronological = threadOrder([...shown, ...held]);
    state.files = knownFiles(chronological);
    const hearingHere = hearingBelongs();
    const latestTurnId = newestMatch(chronological, turn => turn.source !== "proactive")?.id;
    const nextStepTurnId = outgoing.some(belongs) || hearingHere || searching || latestTurnId === answeredNextSteps.get(draftKey()) ? undefined : latestTurnId;
    const unseen = openingThread && unreadFrom !== null ? chronological.findIndex(turn => turn.id >= unreadFrom!) : -1;
    const openingTarget = targetTurn ?? (unseen >= 0 && !unreadInTail(unseen, chronological.length) ? chronological[unseen]!.id : undefined);
    if (openingTarget !== undefined && openingTarget !== openingWindowTarget && chronological.some(turn => turn.id === openingTarget)) {
      turnWindow.focus(String(openingTarget), chronological.map(turn => String(turn.id))); openingWindowTarget = openingTarget;
    }
    const mounted = turnWindow.select(chronological, turn => String(turn.id), drawingFollows && !searching);
    const items = threadItems(mounted, state.nowMs);
    const last = newestMatch(items, item => item.kind === "turn" && !waitingTurn(item.turn));
    const standing = standingPresence(chronological, shape);
    const standingWants = standing ? presenceWant(standing, shape) : null;
    const kept = searching || mounted[mounted.length - 1] !== chronological[chronological.length - 1] ? undefined : proactive.planOf(conversationId());
    const plan = kept && livePlan(kept) ? planHTML(kept, { face: members.faceOf, answering: proactive.answering }) : "";
    const additions = sentHere.length > 1 || active && sentHere.length > 0 || !!plan && (sentHere.length > 0 || hearingHere);
    const tailPresence = additions || !!standing && (!!plan || !sentHere.length && !hearingHere && last?.kind === "turn" && last.turn.id !== standing.id &&
      standingWants === "words" && mounted.some(turn => turn.id === standing.id));
    const tail = tailPresence || sentHere.length > 0 || hearingHere;
    const cardTurn = cardTurns(turns, proactive.proposalOf);
    const turnLook = { ...shape, cardTurn, deferPresence: tailPresence, presenceTurnId: tail ? null : standing?.id ?? null };
    const compacting = sentHere.some(sent => appCommandOf(sent.text) === "compact");
    const tailWords = { progress: compacting ? t("work.compacting") : standing ? latestProgress(standing) : undefined, words: compacting || !standing || standingWants === "words", doer: standing?.task_step?.member_id };
    const latestFailedTurnId = newestMatch(chronological, turn => turn.status === "error" || !!turn.task && ["failed", "interrupted", "cancelled", "limit"].includes(turn.task.state))?.id;
    const signinTurnId = latestAnsweredId();
    windowMount.sync();
    const out = items.map((item) =>
      item.kind === "day"
        ? { key: item.key, html: dayHTML(item.label) }
        : { key: item.key, html: (() => {
          const turn = item.turn, waiting = placed.get(turn.id);
          if (waiting && turn.session_id !== waiting.requestId) {
            if (item.key !== `turn:${turn.id}`) return "";
            return pendingTurnHTML(waiting.text, TYPED, shape, waiting.files, { id: waiting.requestId, time: waiting.sentAt, quote: waiting.quote }, state.nowMs, state.expandedMessages.has(`pending:${waiting.requestId}:question`), !tail && turnLook.presenceTurnId === null, tailWords);
          }
          const shown = shownTurn(turn);
          const view = shown === turn ? pacing.view(turn) : shown, task = turn.task?.id;
          const nextStep = shown === turn && turn.id === nextStepTurnId;
          const editing = state.bubbleEditing?.turnId === turn.id ? `${state.bubbleEditing.missing.length}:${state.bubbleEditing.sendable}:${state.bubbleEditing.text}` : "";
          const expanded = [...state.expandedMessages].filter(key => key.startsWith(`${turn.id}:`)).join("\0");
          const live = turn.status === "running" || turn.status === "confirm" || isLive(turn.task) || turn.task?.state === "waiting" || pacing.waiting(turn.id);
          return renderedTurns.line(item.key, shown === turn ? historyRevisions.get(turn) ?? turn : shown, [presentationVersion, getLocale(), shape.mentions, turnLook.query ?? "", details.has(turn.id),
            state.open.get(turn.id), state.thinkingOpen.get(turn.id), expanded, task !== undefined && state.stopping.has(task), state.sendingNow.has(turn.id), task !== undefined && state.rerunning.has(task),
            state.workStartedAt.get(turn.id), state.signin.get(turn.id), view.messages?.length, pacing.waiting(turn.id), desktop.waitingForOwner(turn.id),
            turnLook.presenceTurnId === turn.id, fileLinks(turn, state.files), live ? shape.activityLabel : "", live ? person(turnDoer(turn)).activity ?? "" : "", turn.permissions?.some(card => shape.answerable?.(card.id)), turn.id === latestFailedTurnId, turn.id === signinTurnId, turn.id === shape.unfinishedTurnId, turn.id === shape.unfinishedTurnId && shape.unfinishedError,
            item.together?.map(earlier => `${earlier.id}:${earlier.status}:${earlier.messages?.length ?? 0}`).join(",") ?? "",
            editing, shown.version ?? 0, nextStep, proactive.stamp(turn, cardTurn),
            item.part ? `${item.part.from ?? ""}-${item.part.until ?? ""}-${item.part.owner ?? ""}` : "", tailPresence],
            () => turnHTML(view, state, details.has(turn.id), { ...turnLook, regenerateTurnId: turn.id, latestFailedTurnId, signinTurnId, nextStepTurnId: nextStep ? turn.id : undefined, exchangeTogether: item.together, part: item.part }));
        })(), turnId: item.turn.id },
    ).filter(line => line.html !== "");
    renderedTurns.retain(new Set(out.map(line => line.key)));
    const boundary = unreadFrom;
    if (boundary !== null) {
      const firstUnread = chronological.find(turn => turn.id >= boundary)?.id;
      const at = out.findIndex(line => line.turnId !== undefined && line.turnId === firstUnread);
      if (at >= 0) out.splice(at, 0, unreadLine(boundary));
    }
    const pendingAt = sentHere[0]?.sentAt ?? (hearingBelongs() ? hearing!.since : undefined);
    const lastAt = newestMatch(chronological, visibleTurn)?.created_at_ms;
    if (pendingAt !== undefined && (!lastAt || new Date(pendingAt).toDateString() !== new Date(lastAt).toDateString())) out.push({ key: `time:pending:${pendingAt}`, html: dayHTML(dayLabel(pendingAt, state.nowMs)) });
    for (const sent of sentHere) out.push({ key: sent.key, html: pendingTurnHTML(sent.text, TYPED, shape, sent.files, { id: sent.requestId, time: sent.sentAt, quote: sent.quote }, state.nowMs, state.expandedMessages.has(`pending:${sent.requestId}:question`), !additions && !hearingHere, tailWords) });
    if (hearingBelongs()) out.push({ key: "hearing", html: pendingTurnHTML(null, VOICE, shape, [], { time: hearing!.since }, state.nowMs, false, !additions, tailWords) });
    if (plan) out.push({ key: `plan:${kept!.id}`, html: `<li class="tn tn-plan"><div class="ra"><div class="ra-body">${plan}</div></div></li>` });
    if (tailPresence) {
      const at = !plan && last && mounted.some(waitingTurn) ? out.findIndex(line => line.key === last.key) + 1 : out.length;
      out.splice(at, 0, { key: `presence:${memberId()}:${conversationId()}`, html: `<li class="tn tn-presence"><div class="ra"><div class="ra-body">${livePresenceHTML(shape, tailWords.progress, tailWords.words, tailWords.doer)}</div></div></li>` });
    }
    return out;
  }

  let renderedThread: ReturnType<typeof lines> = [];
  function showLastEdit(): void {
    const last = String(lastOwnerId() ?? "");
    for (const edit of thread.querySelectorAll<HTMLElement>('.owner-message [data-act="edit-message"]')) edit.hidden = edit.closest<HTMLElement>(".tn")?.dataset.id !== last;
  }

  function drawThread(wanted = lines()): void {
    hideSelection();
    const droppedPending = [...thread.children].some(node => {
      const key = (node as HTMLElement).dataset.key ?? "";
      return (key.startsWith("out:") || key === "hearing") && !wanted.some(line => line.key === key);
    });
    const changed = patchThread(thread, wanted, drawnHTML, {
      moved: carryMoved, arrives: line => drewOnce && (line.turnId === undefined ? !line.key.startsWith("day:") : line.turnId > newestDrawn && !droppedPending),
      carry(node, made) {
        const bubble = node.querySelector(".owner-message:not([data-msg-editor]) .bubble");
        const next = made.querySelector(".owner-message:not([data-msg-editor]) .bubble");
        if (bubble && next) {
          if (!bubble.isEqualNode(next)) bubble.replaceChildren(...next.childNodes);
          next.replaceWith(bubble);
        }
        const restore = carryTyped(node, made), restoreMail = carryMail(node, made), restorePages = pagesHost.carry(node, made), restoreSetup = carryInlineSetup(node, made), restoreEditor = carryEditor(node, made);
        return () => { node.before(made); restorePages(); restoreSetup(); desktop.carry(node); node.remove(); restore(); restoreMail(); restoreEditor(); };
      },
    });
    newestDrawn = Math.max(newestDrawn, ...wanted.map((line) => line.turnId ?? 0));
    if (newestDrawn > reportFrom) reportSlot.replaceChildren();
    drewOnce = true;
    showLastEdit();
    if (!changed) return;
    if (visible) attachmentMedia.sync();
    if (visible) previews.sync();
    else previews.pause();
    desktop.sync();
    pagesHost.sync();
    measureMessages();
    updateLiveTimes(thread);
  }

  function measureMessages(): void {
    measureMessagePreviews(thread);
  }

  const historyRevisions = new WeakMap<AgentTurn, number>();
  const historyVersions = new Map<number, { turn: AgentTurn; revision: number }>();
  let historyRevision = 0;
  function sameValue(a: unknown, b: unknown): boolean {
    return sameWire(a, b);
  }
  function historyStamp(items: AgentTurn[]): string {
    const ids = new Set(items.map(turn => turn.id));
    for (const id of historyVersions.keys()) if (!ids.has(id)) historyVersions.delete(id);
    return items.map(turn => {
      let revision = historyRevisions.get(turn);
      if (revision === undefined) {
        const previous = historyVersions.get(turn.id);
        revision = previous && sameValue(previous.turn, turn) ? previous.revision : ++historyRevision;
        historyRevisions.set(turn, revision);
        historyVersions.set(turn.id, { turn, revision });
      }
      return `${turn.id}:${revision}:${turn.messages?.length ?? 0}`;
    }).join(",");
  }
  let renderedPage = "";
  const pageStamp = (): string => JSON.stringify([new Date(Date.now()).toDateString(), memberId(), conversationId(), unreadFrom, pending, historyStamp(turns), proactive.planOf(conversationId()), outgoing, hearing, question, failure !== null, canLoadEarlier, loadingEarlier,
    [...state.stopping], [...state.sendingNow], [...state.rerunning], answering, searching]);
  function render(follow = false): void {
    renderedPage = pageStamp();
    if (state.bubbleEditing) {
      const edited = turns.find(turn => turn.id === state.bubbleEditing!.turnId);
      if (bubbleEdit?.key !== draftKey() || !edited || !editable(edited)) { state.bubbleEditing = null; bubbleEdit = null; }
    }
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
    const keepUp = !searching && (follow || wasEmpty || richScrollFollows(scroller));
    if (follow) turnWindow.latest();
    drawingFollows = keepUp && !turnWindow.after;
    drawDock();
    state.nowMs = Date.now();
    noteTaskEnds(shown, state);
    const wanted = lines();
    if (wanted.length !== renderedThread.length || wanted.some((line,index) => line.key !== renderedThread[index]?.key || line.html !== renderedThread[index]?.html)) {
      preserveRichScroll(scroller, () => drawThread(wanted)); renderedThread = wanted;
    } else showLastEdit();
    drawDock();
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
    if (wasEmpty && canLoadEarlier && !turnWindow.before && !loadingEarlier && !searching && scroller.scrollHeight <= scroller.clientHeight) void load(true);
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
  let newestReadId = 0;
  let readAgain = false;
  const needsUnreadHistory = (): boolean => openingThread && unreadFrom !== null && canLoadEarlier && (oldestId(turns) ?? 0) > unreadFrom;
  function finishOpening(): void {
    if (!openingThread || !unreadCaptured || pending || needsUnreadHistory() || !visible || scroller.hidden || targetTurn !== undefined || members.settings.isOpen()) return;
    openingThread = false;
    releaseRichScroll(scroller);
    if (!openUnread(scroller)) followRichScroll(scroller);
    holdOpening();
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
      if (!unreadCaptured) { unreadCaptured = true; unreadFrom = null; }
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
    const known = members.loaded();
    unreadFrom = known ? unreadFromIn(members.member(), conversationId()) : null;
    unreadCaptured = known;
    openingThread = true;
    openingWindowTarget = undefined;
    turnWindow.latest();
    openedAt = Date.now();
  }
  async function load(earlier: boolean, fromEvent = false): Promise<void> {
    if (earlier) return readPage(true);
    if (!members.loaded()) {
      const before = loads;
      await members.ready();
      if (loads !== before) return activeRead?.promise;
    }
    const key = `${memberId()}:${conversationId()}:${loads}`;
    if (activeRead?.key === key) { readAgain = true; return activeRead.promise; }
    const promise = readPage(false,fromEvent);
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
  async function readPage(earlier: boolean, fromEvent = false): Promise<void> {
    if (earlier && (loadingEarlier || !canLoadEarlier)) return;
    const mine = earlier ? loads : ++loads;
    const predictionReads = earlier ? undefined : new Map(predictionNotices);
    if (earlier) loadingEarlier = true;
    else pending = true;
    if (turns.length === 0 && !earlier) render();
    else stage.setAttribute("aria-busy", "true");
    let got: AgentTurn[];
    const staleVersion = staleHistory.get(memberId());
    const deltaRead = fromEvent && loadedThread && turns.length > 0 && targetTurn === undefined && staleVersion === undefined;
    const requestedIds = deltaRead ? [...new Set([...dirtyTurnIds, ...turns.filter(turn => turn.status === "running" || turn.status === "confirm" || isLive(turn.task) || turn.task?.state === "waiting" || turn.handoffs?.some(handoff => OPEN_HANDOFF.has(handoff.state))).map(turn => turn.id)])].slice(0, 50) : [];
    requestedIds.forEach(id => dirtyTurnIds.delete(id));
    let delta = false, more = false, trimmed = false, removed: number[] = [];
    try {
      const before = earlier ? oldestId(turns) : undefined;
      const member = memberId();
      if (conversationsDirty.has(member) || (!fromEvent && !conversationCache.has(member))) await readConversations(member,fromEvent);
      if (mine !== loads) {
        if (earlier) loadingEarlier = false;
        return;
      }
      const chosen = conversationId();
      const params = {
          limit: PAGE_SIZE,
          ...(deltaRead ? { after_id: newestReadId, turn_ids: requestedIds } : {}),
          ...(chosen !== undefined ? { conversation_id: chosen } : {}),
          ...(!earlier && targetTurn !== undefined ? { around_id: targetTurn } : {}),
          ...(before === undefined ? {} : { before_id: before }),
          ...(member === RAPHAEL_ID ? {} : { member_id: member }),
        };
      const historyRead = () => api.agentHistoryList(params);
      const history = await (fromEvent ? eventRead(`agent.history.list:${JSON.stringify(params)}`,historyRead,app) : historyRead());
      delta = history.delta === true;
      more = history.has_more === true;
      trimmed = history.trimmed === true;
      removed = history.removed_ids ?? [];
      if (mine === loads) {
        newestReadId = delta && history.next_after_id !== undefined ? history.next_after_id : Math.max(newestReadId, ...history.turns.map(turn => turn.id));
        if (!earlier && !delta && staleVersion !== undefined && staleHistory.get(member) === staleVersion) staleHistory.delete(member);
        pendingQuestions = { member, conversation: chosen, questions: history.pending_questions ?? [] };
        proactive.keepPlan(chosen, history.plan);
        floatingQuestions.sync();
        drawComposer();
        contextReading.read(roomPane.active ? undefined : chosen ?? conversationCache.get(member)?.find(item => item.is_default)?.id,
          history.turns.map(turn => `${turn.id}:${turn.status}:${turn.steps?.length ?? 0}`).join(","));
      }
      got = history.turns.filter(turn => !turn.session_id || !retracted.has(turn.session_id));
    } catch (err) {
      if (mine === loads) requestedIds.forEach(id => dirtyTurnIds.add(id));
      if (mine !== loads) {
        if (earlier) loadingEarlier = false;
        return;
      }
      if (earlier) loadingEarlier = false;
      else pending = false;
      if (turns.length === 0) {
        canLoadEarlier = false;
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
    const openingHistory = !loadedThread;
    pacing.observe(turns, got, visible && loadedThread && !earlier && !searching, new Set(outgoing.filter(belongs).map(item => item.requestId)));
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
    if (earlier) {
      loadingEarlier = false;
      turns = mergeTurns(turns, got);
      canLoadEarlier = got.length === PAGE_SIZE;
    } else if (delta) {
      pending = false;
      const updates = new Map(got.map(turn => [turn.id, turn]));
      turns = mergeTurns(turns.filter(turn => !removed.includes(turn.id)).map(turn => updates.get(turn.id) ?? turn), got);
    } else {
      pending = false;
      const next = refreshTurns(turns, got, PAGE_SIZE);
      canLoadEarlier = next.keptOlder ? canLoadEarlier : got.length === PAGE_SIZE || trimmed;
      turns = next.turns;
    }
    if (!earlier) adoptSentPictures(got);
    if (!earlier && turns.some(turn => working.has(turn.id) && turn.status !== "running" && turn.status !== "queued" && !isLive(turn.task))) scroller.dispatchEvent(new CustomEvent("conversation-news"));
    for (const turn of turns) if (turn.task && !isLive(turn.task)) state.stopping.delete(turn.task.id);
    for (const id of state.sendingNow) if (!turns.some(turn => turn.id === id && (turn.status === "queued" || turn.steering))) state.sendingNow.delete(id);
    forgetReruns(state, turns);
    settlePending();
    if (predictionReads) {
      if (openingHistory) predictionBaseline = newestMatch(turns, turn => turn.status === "done" && !predictionReads.has(turn.id))?.id ?? 0;
      predictAfterReply(predictionReads);
    }
    failure = null;
    if (earlier || renderedPage !== pageStamp()) render();
    else { stage.setAttribute("aria-busy", "false"); updateLiveTimes(thread); drawDock(); }
    if (earlier) scroller.scrollTop = scroller.scrollHeight - fromBottom;
    if (needsUnreadHistory()) {
      await readPage(true);
    }
    if (mine !== loads) return;
    if (more || dirtyTurnIds.size) scheduleRefresh();
    finishOpening();
    greetIfSilent();
    if (targetTurn !== undefined) {
      openingThread = false;
      holdOpening();
      const target = thread.querySelector<HTMLElement>(`[data-id="${targetTurn}"]`);
      if (target) {
        target.scrollIntoView?.({ block: "center" });
        if (!targetQuiet) { target.classList.add("is-search-target"); setTimeout(() => target.classList.remove("is-search-target"), 2400); }
      }
      targetTurn = undefined;
      targetQuiet = false;
    }
  }

  function greetIfSilent(): void {
    const member = memberId();
    if (!loadedThread || greetAsked.has(member) || canLoadEarlier || searching || !isEmpty() || turns.some(turn => turn.route === "greeting") || proactive.outIn(member)) return;
    if (member === RAPHAEL_ID && composerBrain?.answerChosen() !== true) return;
    greetAsked.add(member);
    void api.membersGreet(member).then(() => { if (visible && memberId() === member) void load(false); }, () => undefined);
  }

  function readPredictionSetting(): void {
    const read = ++predictionSettingsRead;
    predictionEnabled = false;
    prediction.clear();
    void api.core<{ settings: { next_message_prediction?: boolean } }>("settings.get").then(result => {
      if (read === predictionSettingsRead) predictionEnabled = !!result?.settings && result.settings.next_message_prediction !== false;
    }, () => {});
  }

  function predictionAllowed(): boolean {
    return predictionEnabled && visible && !memberChat.hidden && !members.settings.isOpen() && !desktop.expanded()
      && !pagesHost.shown() && !peer && !composer.hidden && !listening && !hearing && !voiceRequested
      && !files.length && !missingFiles.length && !composerQuote && !outgoing.some(belongs);
  }

  function canShowPrediction(): boolean {
    return predictionAllowed() && prediction.empty();
  }

  function predictAfterReply(read: ReadonlyMap<number, { revision: number }>): void {
    for (const [id, notice] of read) if (predictionNotices.get(id) === notice) predictionNotices.delete(id);
    if (!read.size && !predictionTurn) return;
    const conversation = conversationId();
    const latest = newestMatch(turns, turn =>
      (turn.scope ?? "private") === "private" && (sourceOf(turn) === TYPED || sourceOf(turn) === VOICE));
    const observed = latest && read.get(latest.id)?.revision === prediction.revision;
    if (predictionTurn && (latest?.id !== predictionTurn || latest.status !== "done")) {
      prediction.clear();
      predictionTurn = 0;
    }
    if (!latest || conversation === undefined || latest.status !== "done" || !latest.text.trim()
        || ["compact", "owner_input", "draft"].includes(latest.route) || !observed
        || latest.id <= Math.max(predictionBaseline, predictedTurns.get(conversation) ?? 0) || !canShowPrediction()
        || turns.some(turn => (turn.scope ?? "private") === "private" && ["queued", "running", "confirm"].includes(turn.status))) return;
    predictedTurns.set(conversation, latest.id);
    predictionTurn = latest.id;
    const requested = prediction.revision;
    const member = memberId();
    void api.core<{ text: string }>("agent.predict_next", { turn_id: latest.id }).then(result => {
      if (result?.text && requested === prediction.revision && member === memberId() && conversation === conversationId()
          && predictionAllowed()) prediction.show(result.text);
    }, () => {});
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
    outgoing = outgoing.filter(sent => {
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

  async function send(nextStep?: { turnId?: number; text: string }): Promise<void> {
    if (!named) await members.ready();
    if (nextStep === undefined && (attaching || files.some(file => file.pending))) return;
    if (nextStep === undefined && missingFiles.length > 0) { toaster.info(t("chat.reattach")); return; }
    const command = nextStep === undefined && !files.length && !composerQuote ? appCommandOf(input.value) : null;
    if (command && !sentAsMessage(command)) {
      clearTimeout(draftTimer); discardComposerDraft(composerKey);
      input.value = "";
      input.dispatchEvent(new Event("composer-draft-restored"));
      fit();
      runAppCommand(command, commandRunner);
      return;
    }
    const text = nextStep?.text ?? typedQuestion(wholeLinks(input.value), files.length > 0);
    if (text === null) {
      if (input.value.trim() !== "") toaster.info(t("agent.tooLong"));
      return;
    }
    prediction.clear();
    reportSlot.replaceChildren();
    proactive.leavePane();
    if (nextStep === undefined && !command && pageDraft.pageId && !files.length && !composerQuote && answerOwnerPage(thread, pageDraft.pageId, text, () => { void load(false); })) {
      clearTimeout(draftTimer); discardComposerDraft(composerKey);
      input.value = "";
      input.dispatchEvent(new Event("composer-draft-restored"));
      fit();
      return;
    }
    setNotSent(composerKey);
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
      : { text, files: sending, missing: [] };
    rememberDraft(requestId, draft);
    const mine: Outgoing = { key: `out:${++sent}`, requestId, member, conversationId: sentConversation, text, sentAt: Date.now(), files: outgoingFiles(sending), quote: draft.quote };
    outgoing.push(mine);
    if (nextStep === undefined) {
      clearTimeout(draftTimer); keepDraft(composerKey, undefined);
      files = [];
      composerQuote = undefined;
      input.value = "";
      input.dispatchEvent(new Event("composer-draft-restored"));
      drawQuote();
      drawFile();
    }
    render(true);
    fit();
    drawDock();
    askingMember = member;
    try {
      if (pageTold) await pageTold;
      await api.agentAskText(text, wireAttachments(sending), member, { requestId, ...destinationOf(member, sentConversation), ...(draft.quote ? { quote: draft.quote } : {}) });
    } catch (err) {
      if (retracted.has(requestId)) return;
      if (askingMember === member) askingMember = null;
      if (!outgoing.includes(mine)) return;
      outgoing = outgoing.filter((item) => item !== mine);
      if (nextStep === undefined) giveBack(draft, member, sentConversation);
      const reason = describeError(err);
      setNotSent(draftKey(member, sentConversation), { reason: reason === t("missing.unknown") ? null : reason, retry: () => void send(nextStep) });
      render();
      return;
    }
    if (retracted.has(requestId)) return;
    if (nextStep?.turnId) answeredNextSteps.set(draftKey(member, sentConversation), nextStep.turnId);
    if (askingMember === member) askingMember = null;
    if (memberId() === member && conversationId() === sentConversation) await load(false, true);
    else members.changed();
    outgoing = outgoing.filter((item) => item !== mine);
    render();
  }

  function fit(): void {
    const disabled = !sendable();
    if (sendButton.disabled !== disabled) sendButton.disabled = disabled;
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

  async function attachAll(list: readonly File[]): Promise<void> {
    prediction.clear();
    const epoch = attachmentEpoch;
    const placed: { file: File; id: number; mime: string; name: string }[] = [];
    for (const file of list) {
      const place = placeFile(file, attachmentType(file));
      if (place === "stop") break;
      if (place) placed.push(place);
    }
    if (!placed.length) return;
    drawFile();
    input.focus();
    attaching++;
    composer.setAttribute("aria-busy", "true");
    attachQueue = attachQueue.then(async () => {
      for (const place of placed) {
        if (epoch !== attachmentEpoch) break;
        await readPlaced(place, epoch);
      }
    }).finally(() => {
      attaching--;
      if (!attaching) composer.removeAttribute("aria-busy");
    });
    await attachQueue;
  }

  function placeFile(file: File, mime: string): { file: File; id: number; mime: string; name: string } | "stop" | null {
    const name = file.name.trim() || `image.${mime.slice(mime.indexOf("/") + 1)}`;
    const refusal = attachRefusal(files.length, mime, file.size, files.reduce((sum, item) => sum + (item.size ?? 0), 0));
    if (refusal === "count") {
      toaster.info(t("agent.attachTooMany", { p0: ATTACH_MAX }));
      return "stop";
    }
    if (refusal === "size") {
      toaster.info(t("agent.attachTooBig", { p0: name, p1: attachmentLimit(mime) / 1024 / 1024 }));
      return null;
    }
    if (refusal === "total") {
      toaster.info(t("agent.attachTotal", { p0: TOTAL_MAX_BYTES / 1024 / 1024 }));
      return null;
    }
    if (refusal === "empty") {
      toaster.info(t("agent.attachUnreadable", { p0: name }));
      return null;
    }
    const id = ++fileIds;
    const preview = fileKind(mime) === "image" ? URL.createObjectURL(file) : undefined;
    files = [...files, { id, name, mime, size: file.size, data: "", pending: true, ...(preview ? { preview } : {}) }];
    const missing = missingFiles.findIndex(item => item.name === name && item.mime === mime);
    if (missing >= 0) missingFiles.splice(missing, 1);
    return { file, id, mime, name };
  }

  async function readPlaced(place: { file: File; id: number; mime: string; name: string }, epoch: number): Promise<void> {
    const kept = (): boolean => epoch === attachmentEpoch && files.some(file => file.id === place.id);
    let attached: WireAttachment;
    try {
      attached = await readComposerFile(place.file, place.mime, kept);
    } catch {
      if (!kept()) return;
      files = files.filter(file => file.id !== place.id);
      drawFile();
      toaster.info(t("agent.attachUnreadable", { p0: place.name }));
      return;
    }
    if (!kept()) return;
    files = files.map(file => file.id === place.id ? { ...attached, id: place.id, name: place.name, mime: place.mime, size: place.file.size } : file);
    drawFile();
  }

  let listening = false, listeningRun = 0;
  let voiceMember = RAPHAEL_ID;
  let voiceConversation: number | undefined;
  let voiceRequested = false;
  let listeningAfter = 0;
  let listeningKnown = false;
  function rememberVoiceBoundary(member: number, conversation = voiceConversationId(member)): void {
    voiceConversation = conversation;
    listeningKnown = member === memberId() && conversationId() === conversation;
    listeningAfter = newestId();
  }
  let pressedMember = RAPHAEL_ID;
  let voiceHandOver: Promise<void> | undefined;
  let handedRun = 0;
  let voiceDraft: { draft: ComposerDraft; member: number; conversation: number } | null = null;
  const sendVoice = (edge: "down" | "up", member: number): Promise<void> => {
    const send = (): Promise<void> => voiceConversation === undefined ? (member === RAPHAEL_ID ? api.agentVoice(edge) : api.agentVoice(edge, member)) :
      api.agentVoice(edge, member, voiceConversation);
    return voiceHandOver ? voiceHandOver.then(send) : send();
  };

  function handOverComposer(member: number): void {
    const conversation = voiceConversation;
    if (!listening || voiceMember !== member || conversation === undefined || handedRun === listeningRun) return;
    if (member !== memberId() || conversation !== conversationId() || missingFiles.length > 0) return;
    if (typedQuestion(wholeLinks(input.value), true) === null) { toaster.info(t("agent.tooLong")); return; }
    if (!input.value.trim() && !files.length && !composerQuote) return;
    handedRun = listeningRun;
    const handing = (async (): Promise<void> => {
      if (attaching) await attachQueue;
      if (member !== memberId() || conversation !== conversationId()) return;
      const sending = files, quote = composerQuote, draft: ComposerDraft = { text: input.value, files: sending, missing: [], quote, dictation: correctionLearning.snapshot(), pageId: pageDraft.pageId };
      let taken = false;
      try { taken = await api.agentVoiceComposed(typedQuestion(wholeLinks(input.value), true) ?? "", wireAttachments(sending), member, conversation, quote); }
      catch (err) { toaster.info(describeError(err)); }
      if (!taken) return;
      voiceDraft = { draft, member, conversation };
      clearTimeout(draftTimer); discardComposerDraft(composerKey);
      correctionLearning.clear();
      files = []; composerQuote = undefined; input.value = "";
      input.dispatchEvent(new Event("composer-draft-restored"));
      drawQuote(); drawFile(); fit();
    })().finally(() => { if (voiceHandOver === handing) voiceHandOver = undefined; });
    voiceHandOver = handing;
  }

  function takeBackVoiceDraft(): void {
    const back = voiceDraft;
    voiceDraft = null;
    if (!back) return;
    giveBack(back.draft, back.member, back.conversation, false);
  }

  let taskStopPressed=false;
  function voiceDown(member = memberId(), conversation = conversationId()): void {
    if (rewinding) return;
    const here = member === memberId() && conversation === conversationId();
    if(here && !(listening && voiceMember === memberId()) && composer.dataset.taskState && composer.dataset.taskState!=="idle"){taskStopPressed=true;void stopComposerTask().catch(error=>toaster.info(describeError(error)));return;}
    if (here && question) return;
    if (here) prediction.clear();
    pressedMember = member;
    const starting = !listening;
    if (starting) {
      voiceMember = pressedMember;
      rememberVoiceBoundary(pressedMember, conversation);
      voiceRequested = true;
    }
    if (starting) listening = false;
    if (!starting && app.device().dictation_mode !== "hold") handOverComposer(pressedMember);
    void sendVoice("down", pressedMember).catch((err) => {
      voiceRequested = false;
      toaster.info(describeError(err));
    });
  }
  const voiceUp = (): void => {
    if(taskStopPressed){taskStopPressed=false;return;}
    if (app.device().dictation_mode === "hold") handOverComposer(pressedMember);
    void sendVoice("up", pressedMember).catch(() => {});
  };

  async function endVoice(): Promise<void> {
    if (app.device().dictation_mode === "hold") return;
    handOverComposer(voiceMember);
    try {
      await sendVoice("down", voiceMember);
      await sendVoice("up", voiceMember);
    } catch {
    }
  }

  async function answer(approved: boolean, always = false, editedDrafts?: MemberDraft[], groups?: GroupDraft[]): Promise<void> {
    if (!question || answering) return;
    if (always && !question.always) return;
    if (approved && (armsAt.get(question.id) ?? 0) > Date.now()) return;
    const id = question.id;
    answeringQuestions.add(id);
    answering = true;
    noButton.disabled = alwaysButton.disabled = yesButton.disabled = true;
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
        noButton.disabled = alwaysButton.disabled = yesButton.disabled = false;
        if (hasDrafts(question)) draftPanel.sync(question, false);
        redrawCards();
      }
      if (question?.id !== id) return;
      cardFailure(thread.querySelector(`[data-permission-card="${CSS.escape(id)}"]`) ?? (hasDrafts(question) ? draftPanel.el : askCard).querySelector(".conversation-card"), () => { if (question?.id === id) void answer(approved, always, editedDrafts, groups); });
    }
  }

  function redrawCards(): void {
    if (visible && turns.some((turn) => turn.permissions?.length)) drawThread();
  }

  const finder = mountConversationFind({ bar: find, thread, scroll: scroller,
    records: () => turnWindow.before || turnWindow.after ? turns.map(turn => ({ key: `turn:${turn.id}`,
      texts: [turn.question, ...(turn.messages?.length ? turn.messages.filter(message => ["reply", "event"].includes(message.kind)).map(message => messagePlainText(message.text, true, composioAction(turn))) : [messagePlainText(turn.text, true, composioAction(turn))])] })) : undefined,
    reveal: key => { if (turnWindow.focus(key.replace(/^turn:/, ""))) render(); },
    revealWork: id => {
      state.thinkingOpen.set(id, true);
      const shown = lines().filter(line => line.turnId === id), drawn = thread.querySelectorAll(`.tn[data-id="${id}"]`);
      const line = shown[shown.length - 1], node = drawn[drawn.length - 1];
      if (line && node) drawnHTML.set(node, threadLineIdentity(line.html));
    },
    changed: open => {
      if (open === searching) return;
      searching = open;
      if (open) pacing.flush();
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
    canLoadEarlier = false;
    render();
    scroller.scrollTop = top + scroller.scrollHeight - height;
  }});

  function closeSearch(_draw = true): void { searching = false; finder.close(false); }
  window.addEventListener("raphael:conversation-shortcut", event => {
    if (!visible) return;
    const action = (event as CustomEvent<string>).detail;
    if (action === "find") {
      if (roomPane.active) {
        const input = roomPane.el.querySelector<HTMLInputElement>('.ra-find:not([hidden]) input');
        if (input) input.focus();
        else roomPane.find();
      }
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
    pacing.flush();
    turns = [];
    state.stopping.clear();
    state.sendingNow.clear();
    forgetReruns(state, turns);
    canLoadEarlier = false;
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

  function toggleSteps(button: HTMLElement): void {
    const id = Number(button.closest<HTMLElement>(".tn")?.dataset.id);
    const turn = turns.find((candidate) => candidate.id === id);
    const box = button.closest<HTMLElement>(".steps");
    const steps = box?.querySelector<HTMLElement>(".steps-body");
    if (!turn || !box || !steps) return;
    const open = !stepsOpen(turn, state);
    state.open.set(id, open);
    box.dataset.open = String(open);
    button.setAttribute("aria-expanded", String(open));
    steps.toggleAttribute("inert", !open);
    rememberLine(button);
  }


  function drawBackgroundQuestions(): void {
    waiting = mountBackgroundQuestions(backgroundSlot, {
      memberId: memberId(),
      asker: () => {
        const member = members.member();
        return { face: faceHTML(member, 22, { cls: "bgq-face" }), name: inRaphael() ? null : member.name };
      },
      changed: () => members.changed(),
    });
  }

  const threadKey = (): string => `${memberId()}:${conversationId() ?? ""}`;
  function rememberThread(): void {
    if (!shownThread) return;
    remembered.delete(shownThread);
    remembered.set(shownThread, { turns, canLoadEarlier });
    if (remembered.size > REMEMBERED_THREADS) remembered.delete(remembered.keys().next().value!);
  }

  function switchThread(): void {
    rememberThread();
    drawQuotas();
    prediction.clear();
    predictionNotices.clear();
    predictionTurn = 0;
    stopReplySpeech(el);
    turnWindow.reset(); openingWindowTarget = undefined; renderedTurns.clear(); renderedThread = [];
    unreadFrom = unreadFromIn(members.member(), conversationId());
    unreadCaptured = true;
    openingThread = true;
    openedAt = Date.now();
    const early = named ? "" : input.value;
    if (named && composerKey !== "deleted") saveComposerDraft();
    drawConversation();
    if (roomPane.active) roomPane.close();
    hideTooltip();
    hideSelection();
    pacing.flush();
    loadedThread = false;
    dirtyTurnIds.clear();
    newestReadId = 0;
    loads++;
    attachmentEpoch++;
    attachmentMedia.reset();
    resetDrop();
    const known = targetTurn === undefined ? remembered.get(threadKey()) : undefined;
    shownThread = known ? threadKey() : "";
    turns = known?.turns ?? [];
    hadTurns = false;
    canLoadEarlier = known?.canLoadEarlier ?? false;
    loadingEarlier = false;
    pending = false;
    failure = null;
    newestDrawn = 0;
    drewOnce = false;
    details.clear();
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
    if (listening && voiceMember === memberId() && !question) drawComposerTask();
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

  function toggleDraftDone(button: HTMLElement): void {
    const box = button.closest<HTMLElement>(".draft-done");
    const list = box?.querySelector<HTMLElement>(".draft-done-list");
    if (!box || !list) return;
    const id = Number(box.dataset.draftDone ?? button.closest<HTMLElement>(".tn")?.dataset.id);
    const next = Boolean(list.hidden);
    list.hidden = !next;
    box.classList.toggle("is-open", next);
    button.setAttribute("aria-expanded", String(next));
    if (!Number.isNaN(id)) {
      if (next) details.add(id);
      else details.delete(id);
    }
    rememberLine(button);
  }

  function toggleDetail(button: HTMLElement): void {
    const turn = button.closest<HTMLElement>(".tn");
    const detail = turn?.querySelector<HTMLElement>(".tn-detail");
    if (!turn || !detail) return;
    const id = Number(turn.dataset.id);
    detail.hidden = !detail.hidden;
    button.setAttribute("aria-expanded", String(!detail.hidden));
    if (detail.hidden) details.delete(id);
    else details.add(id);
    rememberLine(button);
  }


  function togglePdfExpand(button: HTMLElement): void {
    const card = button.closest<HTMLElement>(".media-pdf");
    if (!card) return;
    const expanded = card.classList.toggle("is-expanded");
    button.setAttribute("aria-expanded", String(expanded));
    button.textContent = expanded ? t("agent.collapsePdf") : t("agent.expandPdf");
    rememberLine(button);
  }

  function openLightbox(button: HTMLElement, localSrc?: string): void {
    const src = localSrc ?? safeMediaSrc(button.dataset.src, true);
    if (src) openMediaLightbox(button, src);
  }

  function rememberLine(control: HTMLElement): void {
    const line = control.closest<HTMLElement>("[data-key]");
    if (line) drawnHTML.delete(line);
  }

  async function rerun(button: HTMLElement): Promise<void> {
    await rerunTask(Number(button.dataset.task));
  }

  async function rerunTask(taskId: number): Promise<void> {
    const asked = requestRerun(state, taskId, api.workerRerun);
    render();
    const outcome = await asked;
    if (outcome.error !== undefined) toaster.info(describeError(outcome.error));
    if (visible) void load(false);
  }

  async function stop(button: HTMLElement): Promise<void> {
    const taskId = Number(button.dataset.task);
    const asked = requestStop(state, taskId, api.workerCancel);
    render();
    const outcome = await asked;
    if (outcome.error !== undefined) toaster.info(describeError(outcome.error));
    if (visible) void load(false);
  }

  function messageSource(control: HTMLElement): { turn: AgentTurn; key: string; text: string; markdown: boolean; picture?: TurnAttachment; video?: TurnAttachment; file?: TurnAttachment } | null {
    const id = Number(control.closest<HTMLElement>(".tn[data-id]")?.dataset.id);
    const live = turns.find(item => item.id === id), turn = live && shownTurn(live);
    const key = control.closest<HTMLElement>("[data-message]")?.dataset.message;
    if (!turn || !key) return null;
    if (key === "question") return { turn, key, text: turn.question, markdown: false };
    const message = turn.messages?.find(item => String(item.seq) === key);
    if (key !== "reply" && !message) return null;
    if (message?.kind === "media") {
      const picture = mediaPicture(message.text);
      if (picture) return { turn, key, text: pictureQuote(picture), markdown: false, picture };
      const video = mediaVideo(message.text);
      if (video) return { turn, key, text: pictureQuote(video), markdown: false, video };
      const file = mediaAttachment(message.text);
      if (file) return { turn, key, text: pictureQuote(file), markdown: false, file };
      const media = parseMediaPayload(message.text);
      return { turn, key, text: media ? [media.title, media.description, media.url].filter(Boolean).join("\n") : message.text, markdown: false };
    }
    const markdown = key === "reply" || message?.kind === "reply";
    const replies = turnMessageOrder(turn).filter(item => item.kind === "reply");
    const text = message?.kind === "reply" ? plainReplies(replies.map(item => item.text))[replies.indexOf(message)] : plainReplies([message?.text ?? turn.text])[0];
    return { turn, key, text, markdown };
  }

  async function copyMessage(control: HTMLElement, whole = false): Promise<void> {
    const source = messageSource(control);
    const pending = outgoing.find(item => item.requestId === control.closest<HTMLElement>("[data-session]")?.dataset.session);
    if (!source && !pending) return;
    const picture = source?.picture;
    const part = whole || !source?.markdown ? undefined : pressedPart(control, composioText(source.text, composioAction(source.turn)));
    const words = part !== undefined ? messagePlainText(part, true) : source ? messagePlainText(source.text, source.markdown) : pending!.text;
    const rich = part ?? (source?.markdown ? source.text : undefined);
    try { await copyButton(control, picture ? () => copyStoredPicture(picture.id ?? "", picture.name) : rich === undefined ? words : () => copyRich(words, messageClipboardHTML(rich))); }
    catch (err) { toaster.info(describeError(err)); }
  }

  function replyMessage(control: HTMLElement): void {
    const source = messageSource(control);
    const pending = outgoing.find(item => item.requestId === control.closest<HTMLElement>("[data-session]")?.dataset.session);
    if (!source && !pending) return;
    composerQuote = { text: source ? messagePlainText(source.text, source.markdown) : pending!.text,
      author: !source || source.key === "question" ? t("chat.you") : members.nameOf(source.turn.task_step?.member_id ?? source.turn.member_id ?? memberId()) };
    drawQuote(); focusComposer();
  }

  function messageMenu(control: HTMLElement): void {
    const source = messageSource(control);
    const pending = !source && outgoing.some(item => item.requestId === control.closest<HTMLElement>("[data-session]")?.dataset.session);
    if (!source && !pending) return;
    const owner = !source || source.key === "question";
    const message = control.closest<HTMLElement>(".chat-message");
    const items: Parameters<typeof openActions>[1][number][] = [];
    const pointed = contextMenuTarget(), inside = !!pointed && !!message?.contains(pointed), selection = getSelection();
    const selected = message && selection && !selection.isCollapsed && selection.rangeCount && selection.getRangeAt(0).intersectsNode(message) ? selection.toString() : "";
    const near = inside ? pointed! : control;
    const form = near.closest<HTMLElement>(".rich-form");
    const piece = form ?? near.closest(".rich-block")?.querySelector<HTMLElement>(':scope > .rich-head [data-rich-act="copy-table"], :scope > .rich-head [data-rich-act="copy-source"]')
      ?? near.closest(".ans-line")?.querySelector<HTMLElement>(':scope > .message-actions [data-act="copy-message"]') ?? null;
    const pieces = message?.querySelectorAll('.ans-line > .message-actions [data-act="copy-message"], .rich-head [data-rich-act="copy-table"], .rich-head [data-rich-act="copy-source"], .rich-form').length ?? 0;
    const whole = message?.querySelector<HTMLElement>(':scope > .message-actions:not(.part-actions) [data-act="copy-message"]') ?? control;
    const pointedFile = contextMenuTarget()?.closest<HTMLElement>(".attachment-picture[data-attachment], .attachment-file[data-act=\"attachment-open\"][data-id]");
    const pointedId = pointedFile && message?.contains(pointedFile) ? (pointedFile.dataset.attachment ?? pointedFile.dataset.id ?? "") : "";
    const pointedPicture = !!pointedId && pointedFile!.classList.contains("attachment-picture");
    const pointedName = (pointedFile?.querySelector(".me-file-t")?.textContent ?? pointedFile?.querySelector("img")?.getAttribute("alt")) || undefined;
    if (pointedId && !(pointedPicture && source?.picture)) items.push({ id: "copy-attachment", label: t(pointedPicture ? "chat.copyImage" : "chat.copyFile"), icon: "copy" });
    if (pointedId) items.push({ id: "save-attachment", label: t("chat.saveFileAs"), icon: "download" });
    if (pointedId && pointedFile!.dataset.original === "true") items.push({ id: "show-original", label: t("chat.showInExplorer"), icon: "folder" });
    if (source && !source.file) items.push({ id: "reply", label: t("chat.reply"), icon: "reply" });
    if (!source?.video && !source?.file) items.push({ id: "copy", label: t(source?.picture ? "chat.copyImage" : "chat.copy"), icon: "copy" });
    if (!source?.picture && (selected || piece) && pieces > 1) items.push({ id: "copy-whole", label: t("chat.copyWhole"), icon: "copy" });
    if (source && !owner && control.dataset.regenerate === "true" && look().regenerateTurnId === source.turn.id && source.turn.route !== "greeting") items.push({ id: "regenerate", label: t("chat.regenerate"), icon: "refresh" });
    const ownerAct = pending ? "cancel" : control.dataset.ownerAct;
    if (source && ownerAct && owner && editable(source.turn)) items.push({ id: "edit", label: t("chat.edit"), icon: "pencil" });
    const member = memberId(), conversation = conversationId(), last = turns[turns.length - 1];
    const working = (): boolean => outgoing.some(belongs) || listening || hearingBelongs() || voiceDraft !== null || voiceHandOver !== undefined || voiceRequested || turns.some(item => item.status === "running"
      || item.status === "confirm" || isLive(item.task) || item.task?.state === "waiting" || waitingTurn(item) || !!item.handoffs?.some(handoff => OPEN_HANDOFF.has(handoff.state)));
    if (owner && source && last && !state.bubbleEditing && !rewinding && earlierMessage(source.turn, turns)) items.push(rewindItem(working()));
    if (ownerAct === "cancel") items.push({ id: "cancel", label: t("common.cancel"), icon: "x" });
    const reactionKey = owner ? "owner" : source?.key ?? "";
    const reactions = source && !source.file ? ownReaction(source.turn.reactions?.[reactionKey]) : null;
    if (!items.length && !reactions) return;
    openActions(control, items, pick => {
      if (pick === "copy-attachment") {
        const copied = pointedPicture ? copyStoredPicture(pointedId, pointedName) : api.copyAttachment(pointedId, pointedName);
        void copied.catch(error => toaster.info(describeError(error)));
      } else if (pick === "save-attachment") void api.saveAttachment(pointedId, pointedName).catch(error => toaster.info(describeError(error)));
      else if (pick === "show-original") void api.revealAttachment(pointedId).catch(() => toaster.info(t("agent.pathUnavailable")));
      else if (pick === "regenerate") void regenerate(control);
      else if (pick === "reply") replyMessage(control);
      else if (pick === "edit") void editMessage(control);
      else if (pick === "rewind" && working()) toaster.info(t("chat.rewindBusy"));
      else if (pick === "rewind" && source && last && !state.bubbleEditing && !rewinding) {
        rewinding = true; rewinds++;
        const from = source.turn.read_id ?? source.turn.id, here = (): boolean => visible && memberId() === member && conversationId() === conversation;
        void rewindMessage(source.turn, last).then(async returned => {
          if (searching && here()) closeSearch(false);
          if (memberId() === member && conversationId() === conversation) {
            const gone = new Set(turns.filter(item => (item.read_id ?? item.id) >= from).map(item => item.id));
            turns = turns.filter(item => !gone.has(item.id));
            if (unreadFrom !== null && gone.has(unreadFrom)) unreadFrom = null;
          }
          giveBack(await draftFor(returned, true), member, conversation);
        }).catch(error => toaster.info(rewindRefusal(error) ?? describeError(error)))
          .then(() => here() ? readPage(false) : undefined).finally(() => { rewinding = false; });
      }
      else if (pick === "cancel") void cancelMessage(control);
      else if (pick === "copy" && selected) void copyButton(whole, selected);
      else if (pick === "copy" && form) void copyButton(whole, form.dataset.source ?? "").catch(error => toaster.info(describeError(error)));
      else if (pick === "copy" && piece) piece.click();
      else void copyMessage(whole, true);
    }, reactions && source ? { html: menuReactionsHTML(reactions), onPick: lead => {
      const react = (emoji: string): void => {
        const scope = { member_id: source.turn.member_id ?? 0, conversation_id: source.turn.conversation_id, turn_id: source.turn.id };
        void api.core("agent.react", { ...scope, message_key: reactionKey, emoji, active: !reactions.includes(emoji) })
          .then(() => { if (visible) void load(false); }).catch(err => toaster.info(describeError(err)));
      };
      if (lead === MORE_EMOJI) openEmojiPicker(control, reactions, react);
      else react(lead);
    } } : undefined);
  }

  async function continueTurn(id: number): Promise<void> {
    if (regenerating.has(id)) return;
    const member = memberId(), conversation = conversationId();
    unfinishedError = null;
    regenerating.add(id);
    render(true);
    try {
      await api.agentAskText("", [], member, { requestId: crypto.randomUUID(), resumeTurnId: id, ...destinationOf(member, conversation) });
    } catch (error) {
      unfinishedError = { id, text: describeError(error) };
    } finally {
      if (visible && memberId() === member && conversationId() === conversation) await load(false);
      regenerating.delete(id);
      if (visible) render();
    }
  }

  async function regenerate(control: HTMLElement): Promise<void> {
    const source = messageSource(control);
    const latest = look().regenerateTurnId;
    if (!source || latest === undefined || latest !== source.turn.id && !(source.turn.status === "error" && control.classList.contains("rerun"))) return;
    await regenerateTurn(source.turn);
  }

  async function regenerateTurn(turn: AgentTurn): Promise<void> {
    if (sourceOf(turn) === "continuation" && turn.status === "error") {
      if (look().regenerateTurnId === turn.id) await continueTurn(turn.id);
      return;
    }
    const member = memberId();
    if (turn.route === "greeting") {
      if (turn.status !== "error") return;
      regenerating.add(turn.id); render(true);
      try {
        await api.membersGreet(member);
        if (visible && memberId() === member) await load(false);
      } catch (err) { toaster.info(describeError(err)); }
      finally { regenerating.delete(turn.id); render(true); }
      return;
    }
    const sentConversation = conversationId();
    const requestId = crypto.randomUUID();
    const epoch = attachmentEpoch;
    const draft = await draftFor(turn, true);
    if (memberId() !== member || attachmentEpoch !== epoch) return;
    if (draft.missing.length) { giveBack(draft); toaster.info(t("chat.reattach")); return; }
    prediction.clear();
    regenerating.add(turn.id);
    rememberDraft(requestId, draft);
    const mine: Outgoing = { key: `out:${++sent}`, requestId, member, conversationId: sentConversation, text: turn.question, sentAt: Date.now(),
      files: draft.files.map(({ name, mime, size, stored_id }) => ({ id: stored_id, name, mime, size })), quote: draft.quote, replaces: turn };
    outgoing.push(mine); render(true);
    askingMember = member;
    try {
      await api.agentAskText(turn.question, wireAttachments(draft.files), member, { requestId, ...destinationOf(member, sentConversation), replaceTurnId: turn.id, ...(draft.quote ? { quote: draft.quote } : {}) });
      if (visible && memberId() === member) await load(false);
      else members.changed();
    } catch (err) { toaster.info(describeError(err)); }
    finally {
      if (askingMember === member) askingMember = null;
      regenerating.delete(turn.id);
      outgoing = outgoing.filter(item => item !== mine);
      if (visible) render();
    }
  }

  function rememberDraft(id: string, draft: ComposerDraft): void {
    drafts.set(id, draft);
    const bytes = (): number => [...drafts.values()].reduce((sum, item) => sum + item.files.reduce((size, file) => size + file.data.length, 0), 0);
    while (drafts.size > 1 && (drafts.size > 20 || bytes() > 64 * 1024 * 1024)) drafts.delete(drafts.keys().next().value!);
  }

  async function draftFor(turn: Pick<AgentTurn, "session_id" | "question" | "attachments" | "quote">, asStored = false): Promise<ComposerDraft> {
    const cached = asStored ? undefined : drafts.get(turn.session_id ?? "");
    if (cached) return cached;
    const draft: ComposerDraft = { text: turn.question, files: [], missing: [], quote: turn.quote ?? undefined };
    for (const file of turn.attachments ?? []) {
      if (file.id) {
        try {
          if (asStored || (file.size ?? 0) > 4 * 1024 * 1024) {
            const stored = await api.core<{ mime: string; size: number }>("attachments.info", { id: file.id });
            draft.files.push({ id: ++fileIds, name: file.name, mime: stored.mime, data: "", stored_id: file.id, size: stored.size });
            continue;
          }
          const stored = await api.core<{ mime: string; data: string }>("attachments.get", { id: file.id });
          if (typeof stored.data !== "string" || typeof stored.mime !== "string") throw new Error("unavailable");
          const size = file.size ?? Math.floor(stored.data.length * 3 / 4) - (stored.data.endsWith("==") ? 2 : stored.data.endsWith("=") ? 1 : 0);
          draft.files.push({ id: ++fileIds, name: file.name, mime: stored.mime, data: stored.data, size });
          continue;
        } catch {
        }
      }
      draft.missing.push({ ...file });
    }
    return draft;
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

  async function editMessage(control: HTMLElement): Promise<void> {
    const source = messageSource(control);
    if (!source || source.key !== "question" || !editable(source.turn)) return;
    await editInBubble(source.turn);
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

  const editSendable = (text: string, draft: ComposerDraft): boolean => draft.missing.length === 0 && typedQuestion(text, draft.files.length > 0) !== null;

  async function editInBubble(turn: AgentTurn): Promise<void> {
    if (state.bubbleEditing?.turnId === turn.id) { focusEditor(); return; }
    const member = memberId(), key = draftKey(), started = rewinds;
    const draft = rewinding ? undefined : await draftFor(turn);
    if (!draft || rewinding || rewinds !== started || memberId() !== member || draftKey() !== key || !turns.some(item => item.id === turn.id)) return;
    openEditor(turn.id, draft);
  }

  function openEditor(turnId: number, draft: ComposerDraft): void {
    const carried: ComposerDraft = { ...draft, files: [...draft.files], missing: draft.missing.map(file => ({ ...file })) };
    bubbleEdit = { key: draftKey(), draft: carried };
    bindNavLayer(thread, () => cancelGesture().pressTarget(bubbleEditTarget(false)), {
      active: () => bubbleEdit !== null && state.bubbleEditing != null && !roomPane.active && visible,
    });
    shownVersions.delete(versionKey(turnId));
    state.bubbleEditing = { turnId, text: carried.text, missing: carried.missing, sendable: editSendable(carried.text, carried) };
    render();
    focusEditor();
  }

  function closeEditor(redraw = true): void {
    if (!state.bubbleEditing && !bubbleEdit) return;
    state.bubbleEditing = null; bubbleEdit = null;
    if (redraw) render();
  }

  function focusEditor(): void {
    const field = thread.querySelector<HTMLTextAreaElement>("[data-edit-input]");
    if (!field) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
    field.closest("[data-msg-editor]")?.scrollIntoView({ block: "nearest" });
  }

  async function sendBubbleEdit(): Promise<void> {
    const editing = state.bubbleEditing, held = bubbleEdit;
    if (!editing || !held || held.key !== draftKey()) return;
    if (held.draft.missing.length > 0) { toaster.info(t("chat.reattach")); return; }
    const text = typedQuestion(wholeLinks(editing.text), held.draft.files.length > 0);
    if (text === null) {
      if (editing.text.trim() !== "") toaster.info(t("agent.tooLong"));
      return;
    }
    const member = memberId(), sentConversation = conversationId(), requestId = crypto.randomUUID(), sending = held.draft.files;
    prediction.clear();
    const draft: ComposerDraft = { ...held.draft, text: editing.text, missing: [] };
    rememberDraft(requestId, draft);
    const mine: Outgoing = { key: `out:${++sent}`, requestId, member, conversationId: sentConversation, text, sentAt: Date.now(), quote: draft.quote,
      files: outgoingFiles(sending), replaces: turns.find(turn => turn.id === editing.turnId) };
    outgoing.push(mine);
    closeEditor(false);
    render();
    askingMember = member;
    try {
      await api.agentAskText(text, wireAttachments(sending), member, { requestId, ...destinationOf(member, sentConversation), replaceTurnId: editing.turnId, ...(draft.quote ? { quote: draft.quote } : {}) });
    } catch (err) {
      if (retracted.has(requestId)) return;
      if (askingMember === member) askingMember = null;
      outgoing = outgoing.filter(item => item !== mine);
      toaster.info(describeError(err));
      if (memberId() === member && conversationId() === sentConversation && turns.some(turn => turn.id === editing.turnId)) openEditor(editing.turnId, draft);
      else render();
      return;
    }
    if (retracted.has(requestId)) return;
    if (askingMember === member) askingMember = null;
    if (memberId() === member && conversationId() === sentConversation) await load(false, true);
    else members.changed();
    outgoing = outgoing.filter(item => item !== mine);
    render();
  }

  async function showVersion(control: HTMLElement, step: -1 | 1): Promise<void> {
    const id = Number(control.closest<HTMLElement>(".tn[data-id]")?.dataset.id);
    const live = turns.find(turn => turn.id === id), versions = live?.versions ?? 1;
    if (!live || versions < 2) return;
    const key = versionKey(id), member = memberId(), conversation = conversationId();
    const target = (shownTurn(live).version ?? versions) + step;
    if (target < 1 || target > versions) return;
    if (target < versions && !versionTurns.has(`${key}:${versions}:${target}`)) {
      try {
        const got = await api.core<{ turn: AgentTurn }>("agent.history.version", { member_id: member, conversation_id: conversation, turn_id: id, version: target });
        versionTurns.set(`${key}:${versions}:${target}`, got.turn);
      } catch (err) { toaster.info(describeError(err)); return; }
      if (memberId() !== member || conversationId() !== conversation || turns.find(turn => turn.id === id)?.versions !== versions) return;
    }
    if (target === versions) shownVersions.delete(key); else shownVersions.set(key, { version: target, versions });
    render();
    const pager = thread.querySelector<HTMLElement>(`.tn[data-id="${id}"] .msg-versions`);
    const wanted = pager?.querySelector<HTMLButtonElement>(`[data-act="${step < 0 ? "version-previous" : "version-next"}"]:not(:disabled)`)
      ?? pager?.querySelector<HTMLButtonElement>("button:not(:disabled)");
    wanted?.focus({ preventScroll: true });
  }

  function composerTask() {
    const member = memberId();
    if(listening&&voiceMember===member)return {key:`listening:${listeningRun}`,state:"recording" as const,stop:()=>api.cancelSession()};
    const turn = newestMatch(own(), turn => turn.status === "running" || turn.status === "confirm" || turn.task?.state === "running" || (isLive(turn.task) || turn.task?.state === "waiting") && !proactive.outIn(member));
    const task = turn?.task;
    if (task && (isLive(task) || task.state === "waiting")) return { key: `task:${task.id}`, state: "running" as const, stop: async () => {
      try { return turn?.session_id ? await api.agentStop(turn.session_id, member, turn.id) : undefined; }
      finally { await api.workerCancel(task.id).catch(error => toaster.info(describeError(error))); }
    } };
    if (turn?.session_id) return { key: `request:${turn.session_id}`, state: "running" as const, stop: () => api.agentStop(turn.session_id!, member, turn.id) };
    const sent = outgoing.find(belongs);
    if (sent) return { key: `request:${sent.requestId}`, state: "ack" as const, stop: () => api.agentStop(sent.requestId, member) };
    if (hearingBelongs()) return { key: `voice:${hearing!.since}`, state: "ack" as const, stop: () => api.cancelSession() };
    return null;
  }

  function drawComposerTask(): void {
    const task = composerTask();
    if (!task) patchHTML(voiceButton, ico("mic"));
    voiceButton.setAttribute("aria-label", t("agent.voice"));
    voiceButton.disabled = !task && conversationId() === undefined;
    drawTaskSlot(composer, task ? question ? "waiting" : task.state : "idle", task !== null && stoppingComposerTasks.has(task.key));
    const out = task ? undefined : proactive.outIn(memberId());
    composer.inert = !!out;
    patchHTML(outHost, out ? outHTML(out) : "");
    if (!out) outHost.remove();
    else if (outHost.nextElementSibling !== composer) composer.before(outHost);
    watchStop();
  }

  function watchStop(): void {
    const task = composerTask();
    if (!task || task.state === "recording" || !visible) { clearTimeout(stopRecheck); stopRecheck = undefined; return; }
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
    const member = memberId(), conversation = conversationId(), asked = task.state === "recording" ? null : question;
    try {
      const result = await task.stop() as Awaited<ReturnType<typeof api.agentStop>> | undefined;
      declineLeftQuestion(asked);
      if (result?.returned?.length) {
        let returned: ComposerDraft | undefined;
        for (const item of result.returned) returned = mergeDrafts(returned, await draftFor({session_id: item.session_id, question: item.text, attachments: item.attachments, quote: item.quote}));
        const sessions = new Set(result.returned.map(item => item.session_id));
        outgoing = outgoing.filter(item => item.member !== member || item.conversationId !== conversation || !sessions.has(item.requestId));
        const ids = new Set(result.returned.map(item => item.turn_id));
        turns = turns.filter(item => !ids.has(item.id));
        if (member === memberId() && conversation === conversationId()) render();
        giveBack(returned!, member, conversation);
      }
    }
    finally { stoppingComposerTasks.delete(task.key); drawComposerTask(); }
    if (visible) void load(false);
  }

  async function cancelMessage(control: HTMLElement): Promise<void> {
    const source = messageSource(control);
    const cardTurnId = control.dataset.act === "cancel-secret-turn" ? Number(control.closest<HTMLElement>(".tn[data-id]")?.dataset.id) : undefined;
    const cardTurn = cardTurnId === undefined ? undefined : turns.find(item => item.id === cardTurnId);
    const pending = outgoing.find(item => item.requestId === control.closest<HTMLElement>("[data-session]")?.dataset.session);
    const turn = pending ? turns.find(turn => turn.session_id === pending.requestId) : source?.turn ?? cardTurn;
    const session = pending?.requestId ?? turn?.session_id;
    if (!session || retracting.has(session)) return;
    const member = memberId(), sentConversation = conversationId();
    retracting.add(session);
    try {
      const answer = await api.agentRetract(session, member, turn?.id);
      if (answer?.deleted === 0) {
        if (visible && memberId() === member) await load(false); else members.changed();
        if (answer.read) showReadNotice(members.nameOf(member) || raphaelName());
        return;
      }
      const draft = await draftFor(pending ? { session_id: session, question: pending.text, attachments: pending.files, quote: pending.quote } : turn!);
      const shared = turn?.id !== undefined && turns.some(item => item.session_id === session && item.id !== turn.id);
      if (!shared) retracted.add(session);
      outgoing = outgoing.filter(item => item.requestId !== session);
      turns = turns.filter(item => item.id !== turn?.id && (shared || item.session_id !== session));
      if (questionOwner === member && (turn?.status === "confirm" || pending)) setQuestion(null);
      if (askingMember === member) askingMember = null;
      if (memberId() === member && conversationId() === sentConversation) render();
      giveBack(draft, member, sentConversation);
      if (visible && memberId() === member) await load(false); else members.changed();
    } catch (err) { toaster.info(describeError(err)); }
    finally { retracting.delete(session); }
  }

  async function sendNow(control: HTMLElement): Promise<void> {
    const turn = messageSource(control)?.turn;
    if (!turn?.session_id || (turn.status !== "queued" && !turn.steering) || state.sendingNow.has(turn.id)) return;
    const member = memberId(), asked = question;
    state.sendingNow.add(turn.id);
    render();
    try {
      if ((await api.agentSendNow(turn.session_id, member, turn.id))?.sent) declineLeftQuestion(asked);
      else state.sendingNow.delete(turn.id);
      if (visible && memberId() === member) await load(false); else members.changed();
    } catch (err) {
      state.sendingNow.delete(turn.id);
      render();
      toaster.info(describeError(err));
    }
  }

  async function cardAction(act: HTMLElement): Promise<void> {
    const id = act.dataset.card ?? "";
    (act as HTMLButtonElement).disabled = true;
    try {
      if (act.dataset.act === "card-cancel") await api.cardCancel(id);
      else {
        const result = await api.cardConnect(id);
        if (!result.started && ["pending", "failed", "cancelled"].includes(result.card.state)) {
          toaster.info(t("card.busy"));
          (act as HTMLButtonElement).disabled = false;
        }
      }
    } catch (err) {
      if (!cardFailure(act.closest(".conversation-card"), () => { void cardAction(act); })) toaster.info(describeError(err));
      (act as HTMLButtonElement).disabled = false;
    }
  }

  async function cardSetup(act: HTMLElement): Promise<void> {
    act.closest("[data-connector]")?.querySelector<HTMLInputElement>("[data-setup-field]")?.focus();
  }

  mountInlineConnectionSetup(thread, async (id, fields) => {
    const result = await api.cardConnect(id, fields);
    return { connected: result.started || !["pending", "failed", "cancelled"].includes(result.card.state), error: result.card.error ?? undefined };
  });

  async function secretSave(act: HTMLElement): Promise<void> {
    const field = act.closest<HTMLElement>(".secret-card")?.querySelector<HTMLInputElement>("input[data-secret-input]");
    if (!field || !field.value.trim()) return;
    const username = act.closest<HTMLElement>(".secret-card")?.querySelector<HTMLInputElement>("[data-login-user]");
    const value = username ? JSON.stringify({ username: username.value, password: field.value }) : field.value;
    field.disabled = true;
    (act as HTMLButtonElement).disabled = true;
    try {
      if ((await api.cardSave(act.dataset.card ?? "", value)).saved) {
        field.value = "";
        if (username) username.value = "";
      }
    } catch (err) {
      cardFailure(act.closest(".conversation-card"), () => { field.focus(); });
    } finally {
      field.disabled = false;
    }
  }

  async function taskCardAction(act: HTMLElement): Promise<void> {
    const id = act.dataset.card ?? "";
    const buttons = [...(act.closest(".connector-card")?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    for (const button of buttons) button.disabled = true;
    try {
      if (act.dataset.act === "card-takeover") { desktop.takeover(); for (const button of buttons) button.disabled = false; return; }
      if (act.dataset.act === "card-resume") await api.cardResume(id);
      else if (act.dataset.act === "card-done") await api.cardDone(id);
      else await api.cardStop(id);
    } catch (err) {
      const card = act.closest(".conversation-card");
      const message = card?.classList.contains("computer-card") ? t(act.dataset.act === "card-stop" ? "memberComputer.stopFailed" : "memberComputer.returnFailed") : undefined;
      cardFailure(card, () => { void taskCardAction(act); }, undefined, message);
      for (const button of buttons) button.disabled = false;
    }
  }

  async function permissionAnswer(act: HTMLElement): Promise<void> {
    if (act.dataset.source === "background") return;
    const id = act.dataset.card ?? "";
    const choice = act.dataset.act === "perm-deny" ? "deny" : act.dataset.act === "perm-always" ? "always" : "allow";
    if (act.dataset.source === "run") {
      const card = act.closest<HTMLElement>(".permission-card");
      const buttons = [...(card?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
      for (const button of buttons) button.disabled = true;
      try {
        await api.permissionAnswer(choice, id, card?.dataset.digest ?? "");
      } catch (err) {
        cardFailure(card, () => { void permissionAnswer(act); });
        for (const button of buttons) button.disabled = false;
      }
      return;
    }
    if (question?.id !== id) return;
    if (act.dataset.act === "perm-never") {
      try { await api.settingsSet("local_commands_mode", "never"); }
      catch (err) { toaster.info(describeError(err)); return; }
      await answer(false);
    } else await answer(choice !== "deny", choice === "always");
  }


  mountMessageMetadata(thread, control => {
    const source = messageSource(control);
    if (!source) return null;
    const { turn, key } = source, messageKey = key === "question" ? "owner" : key;
    const scope = { member_id: turn.member_id ?? 0, conversation_id: turn.conversation_id, turn_id: turn.id };
    return { reactions: turn.reactions?.[messageKey] ?? [],
      react: (emoji, active) => api.core("agent.react", { ...scope, message_key: messageKey, emoji, active }) };
  }, () => { if (visible) void load(false); }, error => toaster.info(describeError(error)));
  mountMailActions(thread, (err) => toaster.info(describeError(err)), (words) => toaster.info(words));

  thread.addEventListener("input", (e) => {
    const field = (e.target as Element).closest<HTMLInputElement>("input[data-secret-input], input[data-login-user]");
    const save = field?.closest(".secret-card")?.querySelector<HTMLButtonElement>('[data-act="card-save"]');
    const inputs = field?.closest(".secret-card")?.querySelectorAll<HTMLInputElement>("input");
    if (inputs && save) save.disabled = [...inputs].some(input => !input.value.trim());
  });
  thread.addEventListener("input", (e) => {
    const field = (e.target as Element).closest<HTMLTextAreaElement>("[data-edit-input]");
    if (!field || !state.bubbleEditing || !bubbleEdit) return;
    state.bubbleEditing.text = field.value;
    state.bubbleEditing.sendable = editSendable(field.value, bubbleEdit.draft);
    const button = field.closest("[data-msg-editor]")?.querySelector<HTMLButtonElement>('[data-act="edit-send"]');
    if (button) button.disabled = !state.bubbleEditing.sendable;
  });
  thread.addEventListener("keydown", (e) => {
    const editor = (e.target as Element).closest<HTMLTextAreaElement>("[data-edit-input]");
    if (!editor || !sendsOnEnter(e)) return;
    e.preventDefault();
    void sendBubbleEdit();
  });
  thread.addEventListener("keydown", (e) => {
    const field = (e.target as Element).closest<HTMLInputElement>("input[data-secret-input]");
    if (!field || e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    const save = field.closest(".secret-card")?.querySelector<HTMLButtonElement>('[data-act="card-save"]');
    if (save && !save.disabled) save.click();
  });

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
    switch (act.dataset.act) {
      case "next-step": {
        const card = act.closest(".next-step");
        const buttons = card?.querySelectorAll("button");
        const turnId = Number(card?.closest<HTMLElement>(".tn")?.dataset.id);
        if (!thread.contains(act) || !buttons || !act.textContent || !Number.isSafeInteger(turnId)) break;
        buttons.forEach(button => { button.disabled = true; });
        void send({ turnId, text: act.textContent }).finally(() => buttons.forEach(button => { button.disabled = false; }));
        break;
      }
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
      case "steps":
        toggleSteps(act);
        break;
      case "draft-done":
        toggleDraftDone(act);
        break;
      case "detail":
        toggleDetail(act);
        break;
      case "peer-chat":
        peer?.close();
        peer = openPeerChat(memberChat, act, () => turns.flatMap(turn => [...(turn.handoffs ?? []), ...(exchangeTurn(turn) ? [exchangeView(turn)] : [])]),
          (id, fallback) => ({ name: members.nameOf(id) || fallback, face: members.faceOf(id, 28), accent: members.accentOf(id) }), () => { peer = null; });
        break;
      case "copy-message":
        void copyMessage(act);
        break;
      case "read-aloud": {
        const source = messageSource(act);
        if (source?.markdown) void playReplySpeech(act, messagePlainText(source.text, true, composioAction(source.turn), true));
        break;
      }
      case "reply-message":
        replyMessage(act);
        break;
      case "jump-quote":
        void jumpQuote(act).catch(err => toaster.info(describeError(err)));
        break;
      case "more-message":
        void messageMenu(act);
        break;
      case "edit-message":
        void editMessage(act);
        break;
      case "edit-send":
        void sendBubbleEdit();
        break;
      case "edit-cancel":
        closeEditor();
        break;
      case "drop-edit-missing":
        if (state.bubbleEditing && bubbleEdit) {
          bubbleEdit.draft.missing.splice(Number(act.dataset.index), 1);
          state.bubbleEditing.missing = [...bubbleEdit.draft.missing];
          state.bubbleEditing.sendable = editSendable(state.bubbleEditing.text, bubbleEdit.draft);
          render(); focusEditor();
        }
        break;
      case "version-previous":
        void showVersion(act, -1);
        break;
      case "version-next":
        void showVersion(act, 1);
        break;
      case "cancel-message":
      case "cancel-secret-turn":
        void cancelMessage(act);
        break;
      case "send-now":
        void sendNow(act);
        break;
      case "drop-missing":
        missingFiles.splice(Number(act.dataset.index), 1);
        drawFile();
        break;
      case "remove-quote":
        composerQuote = undefined;
        drawQuote(); focusComposer();
        break;
      case "copy-code": {
        const code = act.closest(".message-code")?.querySelector("code")?.textContent;
        if (code !== undefined && code !== null) void copyButton(act, code).catch(err => toaster.info(describeError(err)));
        break;
      }
      case "continue-turn": {
        const id = Number(act.closest<HTMLElement>(".tn[data-id]")?.dataset.id);
        if (look().unfinishedTurnId === id) void continueTurn(id);
        break;
      }
      case "regenerate":
        void regenerate(act);
        break;
      case "expand-message": {
        const source = messageSource(act);
        const session = act.closest<HTMLElement>('.tn[data-session]')?.dataset.session;
        if (!source && !session) break;
        const key = source ? `${source.turn.id}:${source.key}` : `pending:${session}:question`;
        if (state.expandedMessages.has(key)) state.expandedMessages.delete(key);
        else state.expandedMessages.add(key);
        render();
        break;
      }
      case "attachment-image": {
        attachmentMedia.show(act, src => openLightbox(act, src));
        break;
      }
      case "attachment-open":
        void api.openAttachment(act.dataset.id ?? "").catch(() => toaster.info(t("agent.fileUnavailable")));
        break;
      case "team-file-open":
        void api.openTeamFile(act.dataset.path ?? "").catch(() => toaster.info(t("agent.fileUnavailable")));
        break;
      case "lightbox":
        openLightbox(act);
        break;
      case "pdf-expand":
        togglePdfExpand(act);
        break;
      case "stop":
        void stop(act);
        break;
      case "rerun":
        void rerun(act);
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
        files = files.filter((file) => file.id !== id);
        drawFile();
        input.focus();
        break;
      }
      case "card-connect":
      case "card-cancel":
        void cardAction(act);
        break;
      case "card-setup":
        void cardSetup(act);
        break;
      case "card-settings":
        app.go("settings", "repair:store:composio");
        break;
      case "bot-link":
      case "pairing-allow":
      case "pairing-deny":
      case "template-view":
      case "template-save":
      case "template-share":
      case "template-copy-link":
      case "template-unshare":
        chatCardAction(act);
        break;
      case "card-save":
        void secretSave(act);
        break;
      case "card-resume":
      case "card-takeover":
      case "card-done":
      case "card-stop":
        void taskCardAction(act);
        break;
      case "perm-deny":
      case "perm-never":
      case "perm-always":
      case "perm-once":
        void permissionAnswer(act);
        break;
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
    const holding = input.value.trim() !== "" || files.length > 0 || composerQuote !== undefined;
    if (holding && listening && voiceMember === memberId() && voiceConversation === conversationId() && app.device().dictation_mode !== "hold") void endVoice();
    else void send();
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
    return visible && !roomPane.active && task ? {
      key: task.key, immediate: task.key.startsWith("listening:") || task.key.startsWith("voice:"), button: voiceButton, hint: t("common.cancelAgain"),
      cancel: () => { void (listening ? api.cancelSession() : stopComposerTask()).catch(error => toaster.info(describeError(error))); },
    } : null;
  });
  const bubbleEditTarget = (focused: boolean) => {
    const field = thread.querySelector<HTMLTextAreaElement>("[data-edit-input]");
    const cancel = field?.closest("[data-msg-editor]")?.querySelector<HTMLElement>('[data-act="edit-cancel"]');
    return visible && !roomPane.active && state.bubbleEditing && bubbleEdit && field && cancel && (!focused || document.activeElement === field) ? {
      key: `bubble-edit:${state.bubbleEditing.turnId}`, immediate: field.value === bubbleEdit.draft.text, button: cancel, hint: t("common.cancelAgain"),
      cancel: () => closeEditor(),
    } : null;
  };
  cancelGesture().register(() => bubbleEditTarget(true));
  input.addEventListener("input", () => { fit(); clearTimeout(draftTimer); draftTimer = setTimeout(() => { if (el.isConnected) saveComposerDraft(); }, 300); });
  members.bindMentions(input);
  bindComposerHistory(input, () => api.agentSent({ member_id: memberId() }));
  picker.addEventListener("change", () => {
    const chosen = Array.from(picker.files ?? []);
    if (chosen.length > 0) void attachAll(chosen);
  });
  bindFilePaste(input, pasted => { void attachAll(pasted); }, fit, () => files.map(file => file.name));

  let voicePointer: { id: number; member: number; conversation?: number } | null = null;
  let suppressVoiceClick = false;
  voiceButton.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || voicePointer) return;
    voiceButton.setPointerCapture(e.pointerId);
    suppressVoiceClick = true;
    const press = { id: e.pointerId, member: memberId(), conversation: conversationId() };
    voicePointer = press;
    voiceDown(press.member, press.conversation);
  });
  const releasePointer = (): void => {
    const press = voicePointer;
    if (!press) return;
    voicePointer = null;
    suppressVoiceClick = true;
    voiceUp();
  };
  voiceButton.addEventListener("pointerup", e => { if (e.pointerId === voicePointer?.id) releasePointer(); });
  voiceButton.addEventListener("pointercancel", e => { if (e.pointerId === voicePointer?.id) releasePointer(); });
  voiceButton.addEventListener("lostpointercapture", e => { if (e.pointerId === voicePointer?.id) releasePointer(); });
  voiceButton.addEventListener("click", e => {
    if (e.detail > 0 && suppressVoiceClick) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, { capture: true });
  let heldKey: string | null = null;
  const releaseKey = (): void => {
    heldKey = null;
    voiceUp();
  };
  voiceButton.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (e.repeat || heldKey !== null || voicePointer) return;
      heldKey = e.key;
      voiceDown();
    }
  });
  document.addEventListener("keyup", (e) => {
    if (heldKey !== null && e.key === heldKey) releaseKey();
  });
  window.addEventListener("focus", () => { if (lows.some(w => w.until === undefined)) drawQuotas(); });
  window.addEventListener("blur", () => {
    releasePointer();
    if (heldKey !== null) releaseKey();
  });

  let libraryReturn: { member: number; conversation: number | undefined; bottom: boolean; top: number; window: ReturnType<typeof turnWindow.snapshot>; spoke: boolean } | null = null;
  async function openLibraryPage(page: { id: string; title: string; conversation?: number; turn?: number }): Promise<void> {
    const back = { member: memberId(), conversation: conversationId(), bottom: atBottom(), top: scroller.scrollTop, window: turnWindow.snapshot(), spoke: false };
    libraryReturn = back;
    const opened = pagesHost.show(page.id, page.title, () => leaveLibraryPage(back));
    const conversation = page.conversation ?? back.conversation;
    try {
      if (page.turn !== undefined) {
        if (conversation !== undefined && conversation !== back.conversation) openConversation(back.member, conversation, page.turn, true);
        else if (!thread.querySelector(`.tn[data-id="${page.turn}"]`)) await revealTurn(page.turn);
      }
    } catch (error) {
      pagesHost.close();
      toaster.info(describeError(error));
      return;
    }
    await opened;
  }
  function leaveLibraryPage(back: NonNullable<typeof libraryReturn>): void {
    if (libraryReturn === back) libraryReturn = null;
    if (memberId() !== back.member || roomPane.active) return;
    const away = back.conversation !== undefined && conversationId() !== back.conversation && !back.spoke;
    const place = (): void => {
      if (memberId() !== back.member) return;
      if (turnWindow.restore(back.window)) { drawingFollows = false; render(); }
      else if (away) return;
      if (back.bottom) { followRichScroll(scroller); scroller.scrollTop = scroller.scrollHeight; }
      else { releaseRichScroll(scroller); scroller.scrollTop = back.top; }
    };
    if (away) {
      openConversation(back.member, back.conversation!);
      void load(false).then(place);
    } else if (JSON.stringify(turnWindow.snapshot()) !== JSON.stringify(back.window)) place();
  }

  async function revealTurn(id: number): Promise<void> {
    releaseRichScroll(scroller);
    const member = memberId(), conversation = conversationId();
    if (!turns.some(turn => turn.id === id)) {
      const page = await api.agentHistoryList({ member_id: member, conversation_id: conversation, around_id: id, limit: PAGE_SIZE });
      if (member !== memberId() || conversation !== conversationId()) return;
      turns = mergeTurns(turns, page.turns);
    }
    const keys = turns.map(turn => String(turn.id));
    if (turnWindow.focus(String(id), keys)) { drawingFollows = false; render(); }
  }

  async function jumpQuote(control: HTMLElement): Promise<void> {
    const quotedAt = Number(control.closest<HTMLElement>(".tn[data-id]")?.dataset.id), quote = turns.find(turn => turn.id === quotedAt)?.quote;
    if (!quote) return;
    const member = memberId(), conversation = conversationId();
    const source = (): AgentTurn | undefined => newestMatch(turns, turn => turn.id < quotedAt &&
      [messagePlainText(turn.question), ...[...plainReplies((turn.messages ?? []).filter(message => message.kind === "reply").map(message => message.text)), turn.text]
        .flatMap(text => [messagePlainText(text, true, composioAction(turn)), messagePlainText(text, true, composioAction(turn), true)]),
        ...(turn.messages ?? []).flatMap(message => { const file = message.kind === "media" ? mediaPicture(message.text) ?? mediaVideo(message.text) : null; return file ? [pictureQuote(file)] : []; })].some(text => text.includes(quote.text)));
    let target = source();
    while (!target && canLoadEarlier) {
      const before = oldestId(turns), page = await api.agentHistoryList({member_id:member,conversation_id:conversation,before_id:before,limit:PAGE_SIZE});
      if (member !== memberId() || conversation !== conversationId()) return;
      turns = mergeTurns(turns, page.turns); canLoadEarlier = page.turns.length === PAGE_SIZE && oldestId(turns) !== before;
      target = source();
    }
    if (target) { await revealTurn(target.id); thread.querySelector<HTMLElement>(`.tn[data-id="${target.id}"]`)?.scrollIntoView({block:"center"}); }
  }

  onReplySpeechChanged(() => { presentationVersion++; render(); });
  app.onEvent((event) => {
    if (event.type === "Hotkey" && event.kind === "cancel_key" && visible ) cancelGesture().press();
    if (event.type === "Hotkey" && event.kind === "cancel_reset") cancelGesture().clear();
    members.follow(event);
    proactive.follow(event);
    if (routineRead && (event.type === "RoutinesChanged" || event.type === "CoreReady")) refreshRoutineLinks();
    if (event.type === "CoreReady") {
      for (const member of conversationCache.keys()) conversationsDirty.add(member);
      wholeReadDue(memberId());
      scheduleRefresh();
    }
    if (event.type === "ConversationsChanged") { conversationsDirty.add(event.member_id); wholeReadDue(event.member_id); conversationChange(event.member_id); }
    if (event.type === "SettingsChanged" && visible) readPredictionSetting();
    if (event.type === "AgentTurn") {
      const member = event.member_id ?? RAPHAEL_ID;
      if (visible && !memberChat.hidden && member === memberId()) {
        if (!event.turn_id) predictionNotices.clear();
        if (!event.turn_id || predictionTurn && event.turn_id > predictionTurn) { prediction.clear(); predictionTurn = 0; }
        if (event.turn_id) predictionNotices.set(event.turn_id, { revision: prediction.revision });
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
        for (const turn of turns) if (turn.task?.id === event.task_id || turn.handoffs?.some(handoff => handoff.task_id === event.task_id)) dirtyTurnIds.add(turn.id);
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
      if (event.phase === "listening" || event.phase === "processing") prediction.clear();
      if (event.phase === "listening") {
        const member = event.member_id ?? RAPHAEL_ID;
        if ((!listening && !voiceRequested) || voiceMember !== member) rememberVoiceBoundary(member);
        voiceMember = member;
        if(!listening)listeningRun++;
        listening = true;
        if (visible && !question && voiceMember === memberId()) drawComposerTask();
      } else {
        if (event.phase === "processing") {
          const member = event.member_id ?? RAPHAEL_ID;
          if ((!listening && !voiceRequested) || voiceMember !== member) rememberVoiceBoundary(member);
          voiceMember = member;
        }
        listening = false;
        voiceRequested = false;
        if (event.phase === "cancelled" || event.phase === "failed") takeBackVoiceDraft();
        drawComposerTask();
        if (event.phase === "processing") {
          startHearing(voiceMember);
          if (visible) render(true);
        } else if (hearing) {
          stopHearing();
          if (visible) render();
        }
      }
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
      turns = mergeTurns(turns, result.turns);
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
    if (question || questionWaits(turns, pendingQuestions?.member === memberId()
      && pendingQuestions.conversation === conversationId() ? pendingQuestions.questions : [])) return true;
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
    conversationShown: () => !memberChat.hidden && !members.settings.isOpen() && !desktop.expanded() && !pagesHost.shown() && !peer,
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
      if (!wasVisible) readPredictionSetting();
      if (settingsFor !== null) prediction.clear();
      if (arg === "computer") { if (roomPane.active) roomPane.close(); members.computer(); }
      if (arg === "raphael") { if (roomPane.active) roomPane.close(); members.select(RAPHAEL_ID); }
      const draft = draftText(arg);
      const refocus = (): void => {
        if (!members.settings.isOpen() && (!wasVisible || draft !== null)) focusComposer();
      };
      void load(false).then(() => {
        if (visible && !scroller.hidden && (!wasVisible || draft !== null)) {
          if (openingThread) finishOpening();
          else if (unreadFrom === null) scroller.scrollTop = scroller.scrollHeight;
        }
        if (visible && listening && voiceMember === memberId() && !question) drawComposerTask();
        refocus();
      });
      if (slashStale) { slashStale = false; void slashMenu.refresh(); }
      if (!wasVisible) members.show();
      if (!roomPane.active) desktop.show();
      else void roomPane.refresh();
      messageResize?.observe(scroller);
      dropResize?.observe(stage);
      dropResize?.observe(composer);
      dropResize?.observe(askCard);
      dropResize?.observe(draftPanel.el);
      if (!wasVisible) void members.load();
      if (!wasVisible) void proactive.load();
      if (settingsFor === null && (!wasVisible || leavingSettings)) {
        statusConversationOpened();
        if (leavingSettings) members.readCurrent();
      }
      void readQuotas();
      void readSignin();
      if (draft !== null) putExample(draft);
      void api
        .agentQuestionOpen()
        .then((open) => {
          if (open) setQuestion(openQuestion(arm(open)));
          drawDock();
          refocus();
        })
        .catch(() => {});
      drawBackgroundQuestions();
      if (settingsFor !== null && settingsFor === members.current()) { if (roomPane.active) roomPane.close(); members.openSettings(); }
    },
    hide() {
      prediction.clear();
      predictionNotices.clear();
      stopReplySpeech(el);
      unreadStatusVisit = undefined;
      releasePointer();
      if (heldKey !== null) releaseKey();
      saveComposerDraft();
      desktop.hide();
      hideTooltip();
      hideSelection();
      pacing.flush();
      loadedThread = false;
      visible = false;
      cancelGesture().sync();
      closeMediaLightbox();
      resetDrop();
      attachmentMedia.reset();
      previews.pause();
      messageResize?.disconnect();
      dropResize?.disconnect();
      members.hide();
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
