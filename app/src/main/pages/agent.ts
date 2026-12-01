import { bindNavLayer } from "../nav-layers";
import type { ChatPlace } from "../place-history";
import { visibilityGate, windowVisible } from "../window-visibility";
import { readDraftWords, writeDraftWords } from "../composer-drafts";
import { cardDisclosureHTML, cardFailure, cardHTML, cardPromptText } from "../card";
import { patchThread, threadLineIdentity } from "../thread-diff";
import { sameWire, ThreadRenderCache } from "../thread-render";
import { mountTranscriptWindow, TranscriptWindow } from "../transcript-window";
import { composioAction } from "../composio-result";
// 拉斐爾: the one conversation with Raphael (`agent.history.list`), oldest at the top and newest at
// the bottom, under the days it was had, whether it was said to the emblem, sent from a chat app or
// typed here. Scrolling up brings the earlier turns; the page follows the newest only while it is
// read to the end. A turn written or completed (`AgentTurn`) and a background task that took a step
// (`WorkerChanged`) bring the newest turns again, and a task under way can be stopped here.
//
// The composer accepts any file type through the picker, clipboard or thread drop target.
// Up to four files share a 100 MB budget; each file may be up to 50 MB. Media thumbnails and
// file cards show in the tray before sending, and stored copies remain available in history.
// The field asks Raphael in writing
// (`agent_ask_text`, Enter sends, Shift+Enter starts a new line) and Raphael's face is the voice
// button, which does what the question key does (the same `window_hotkey` path) and flies up while
// it listens (voice-mode.ts). When it asks a YES/NO question, a gold card takes the composer's
// place: it is the overlay's question again (`AgentQuestion`), and answering either one answers
// both. With no turn at all the page is Raphael alone, the composer under it. A background task
// that waits for the owner's yes shows its question where the thread ends, as a gold card of its own
// (background-questions.ts), answered here only.
//
// Raphael's own settings (the question key, the weather city) are the 拉斐爾 tab of Settings, which
// the gear button at the top opens; Telegram is in its 訊息平台 tab.
//
// The page is also where the members are (members-shell.ts): the member column on the left, the
// details panel on the right, and the centred pill over the chat. Each member has one thread, as
// Raphael has: picking a member loads its turns (`agent.history.list {member_id}`), and the composer
// asks it (`agent_ask_text {memberId}`). Every thread reads like colleagues talking: answers and
// questions are plain words, Raphael's 《prefix。》 included only on the desktop overlay. A member's
// composer says 「傳訊息給 <name>」 and shares Raphael's emblem voice button, and the gold card
// shows in the thread whose member asked. While the page is on screen the main sidebar is an icon rail (main.ts). Above the composer
// is the slot of the thread's questions from the background (background-mount.ts). A member's
// thread is its own: the search looks in it alone, and no turn of another thread shows in it but
// the closed line of what a colleague asked it (exchange-line.ts).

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
import { appCommandOf, runAppCommand } from "../app-commands";
import { getLocale, onLocaleChange, t } from "../i18n";

import { plainReplies } from "../../shared/anime";
import * as api from "../api";
import { createLinkPreviews, type LinkPreview } from "../link-previews";
import { messagePlainText } from "../message-content";
import { onReplySpeechChanged, playReplySpeech, stopReplySpeech } from "../reply-speech";
import { mountRichContent, preserveRichScroll, richScrollFollows, followRichScroll, releaseRichScroll } from "../message-rich";
import { mountConversationScroll, passWheelUnder } from "../conversation-scroll";
import { openUnread, unreadInTail, unreadLine } from "../unread-divider";
import { measureMessagePreviews, messagePreviewMeasure } from "../message-preview";
import { messageTooltip } from "../message-tooltip";
import { quoteHTML, selectionQuote } from "../message-quote";
import { copyStoredPicture, mediaPicture, mediaVideo, pictureQuote } from "../picture-message";
import { contextMenuTarget } from "../context-menu";
import { ReplyPacing } from "../reply-pacing";
import { avatarHTML, currentAvatar, onAvatarChange } from "../avatar";
import "../background-questions.css";
import type { BackgroundQuestions } from "../background-questions";
import { RAPHAEL_ID, faceHTML, memberPlaceholder, unreadFromIn } from "../members";
import { createMembers } from "../members-shell";
import { createDraftPanel, hasDrafts } from "../member-draft";
import { mountBackgroundQuestions } from "../background-mount";
import { TYPED, VOICE, delegatedTurn, exchangeTurn, mergeTurns, newestMatch, oldestId, refreshTurns, sourceOf, threadItems, threadOrder, turnMessageOrder, visibleTurn } from "../conversation";
import { carryTyped } from "../secret-card";
import { carryEditor, lastOwnerTurnId, ownerEditOf, type OwnerEdit } from "../message-edit";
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
import { CHATGPT_USAGE_URL } from "../cli-brains";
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
  turnHTML,
  wantsRefresh,
} from "../timeline";
import type { PageArgument, AgentQuestion, AgentTurn, AppContext, CliBrainId, GroupDraft, MemberDraft, MessageQuote, OwnerQuestion, Page, TurnAttachment, WireAttachment } from "../types";
import { closeAndPress } from "../dismissals";
import { btn, closeMenu, copyButton, esc, ico, iconButton, openMenu, patchHTML, toaster } from "../ui";
import { askInChat } from "../chat-ask";
import { createRoomPane, currentRoomId, openGroupChat, roomExists } from "../group-chats";
import { bindActionMode, bindComposerRow, bindPageComposer, composerHTML, drawTaskSlot } from "../chat-composer";
import { mountRichField, richFieldOf } from "../composer-rich-field";
import { mountComposerBrain } from "../composer-brain";
import { mountComposerFolder } from "../composer-folder";
import { mountComposerPlus } from "../composer-plus";
import { bindComposerHistory } from "../composer-history";
import { bindComposerLearning, learnComposerCorrections } from "../composer-learning";
import type { DictationBaseline } from "../composer-learning";
import { VoiceMode } from "../voice-mode";
import { mountDesktopViewer } from "../desktop-viewer";
import "../agent.css";
import "../members.css";
import { raphaelName } from "../raphael";

/** How many turns one load brings. */
const PAGE_SIZE = 50;
/** Within this many px of the bottom, the conversation counts as read to the end and follows new turns. */
const BOTTOM_SLACK_PX = 80;
/** Within this many px of the top, the earlier turns are loaded. */
/** Events that come together (a task's step and its turn) bring the turns once. */
const REFRESH_DELAY_MS = 150;
/** While the composer offers Stop, the page reads its live turns this often, whatever events came (R-PUMP-03). */
const STOP_RECHECK_MS = 15_000;
/** The most a typed question may hold (the app's own limit is the same). */
export const TYPED_MAX_CHARS = 100_000;
/** A question said aloud whose turn never comes (the core went away) stops waiting after this long. */
const HEARING_MAX_MS = 120_000;
/** The voice button sent the key, and the app did not start listening within this long: the picture comes back down. */
const LISTEN_WAIT_MS = 1500;

/**
 * The question as the card keeps it: what the app sent, with the strictness it really has. A
 * question with the third answer (letting Raphael operate an app) is always T2, never held.
 */
export function openQuestion(q: AgentQuestion): AgentQuestion {
  const always = typeof q.always === "string" && q.always !== "" ? q.always : undefined;
  return { ...q, always, tier: always ? "T2" : q.tier };
}

/**
 * What the card's buttons say: the question's own words for the two plain answers when it brings
 * them, else the page's Allow and Deny; `always`
 * is the third button's label, null when the question has two answers.
 */
export function askLabels(q: AgentQuestion | null): { yes: string; no: string; always: string | null } {
  const always = q?.always ? q.always : null;
  return {
    // A third answer keeps the core's explicit choices; ordinary approvals use the shared permission words.
    yes: (always !== null && q?.yes) || t("local.allow"),
    no: (always !== null && q?.no) || t("perm.deny"),
    always,
  };
}

/**
 * The question's words stay separate from all file types. Null when there is nothing to send or
 * it is too long. With files attached, no words is a question too: "", interpreted by the core.
 */
export function typedQuestion(words: string, withFiles = false): string | null {
  const text = words.trim();
  if ((text === "" && !withFiles) || text.length > TYPED_MAX_CHARS) return null;
  return text;
}

// ---------- attachments ----------
export { ATTACH_MAX, FILE_MAX_BYTES, TOTAL_MAX_BYTES, attachRefusal, base64Of };
export const IMAGE_MAX_BYTES = FILE_MAX_BYTES;
export const PDF_MAX_BYTES = FILE_MAX_BYTES;
export const PDF_TYPE = "application/pdf";
/** An empty accept list leaves the picker open to every file type. */
export const PICKER_ACCEPT = "";
export const attachmentType = fileMime;
export const attachLimit = attachmentLimit;
/** A file attached to the next question, with its tray identity and byte count. */
export interface ComposerFile extends WireAttachment {
  id: number;
  size?: number;
  /** Its chip stands while the bytes are still read or stored (R-ATTACH-03); a send waits for them. */
  pending?: boolean;
  /** A picture's own file as an object URL, its thumbnail while it is pending. */
  preview?: string;
}

/** The files as `agent.ask` takes them: name, type and bytes, nothing of the page's own. */
export const wireAttachments = (files: readonly ComposerFile[]): WireAttachment[] => files.map(({ name, mime, data, stored_id }) => ({ name, mime, data, ...(stored_id ? { stored_id } : {}) }));

/** Whether a key press in the composer sends: Enter alone, never while an input method composes. */
export const sendsOnEnter = (e: Pick<KeyboardEvent, "key" | "shiftKey" | "isComposing" | "keyCode">): boolean =>
  e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229;

/**
 * The words of a draft the page is handed when it opens (`app.go("agent", "draft:" + words)`, from
 * the 「試試看」 of a connected service), cut to what a question may hold; null for none.
 */
export function draftText(arg: PageArgument | undefined): string | null {
  if (typeof arg !== "string" || !arg.startsWith("draft:")) return null;
  return arg.slice("draft:".length).slice(0, TYPED_MAX_CHARS);
}

/** A turn typed here that the history does not have yet. */
interface Outgoing {
  key: string;
  requestId: string;
  /** The member whose thread it was typed in (0: Raphael's). */
  member: number;
  conversationId?: number;
  text: string;
  sentAt: number;
  /** Files it went with, including previews until their stored copies reach history. */
  files: TurnAttachment[];
  quote?: MessageQuote;
  /**
   * The message this one is the edit of, as it stood: it keeps its place in the thread while the edit is on its way
   * (the core writes the edit with the id and the time of the message it replaces), so the message never leaves where
   * it was and never comes back at the end.
   */
  replaces?: AgentTurn;
}

interface ComposerDraft {
  dictation?: DictationBaseline;
  pageId?: string;
  text: string;
  files: ComposerFile[];
  missing: TurnAttachment[];
  replacing?: number;
  quote?: MessageQuote;
}

export function createAgent(app: AppContext, places?: {
  changed(): void;
  resolved(member: number, conversation: number): void;
}): Page & {
  sidebar: HTMLElement; loadSidebar(): Promise<void>; memberFace(id: number, size: number): string; settingsOf(): number | null;
  conversationShown(): boolean;
  keepNavigationPlace(): boolean;
  currentChatPlace(): ChatPlace; chatPlaceExists(place: ChatPlace): boolean; showChatPlace(place: ChatPlace): void;
} {
  const el = document.createElement("div");
  el.className = "page page-agent";
  el.dataset.page = "agent";
  el.hidden = true;
  el.innerHTML =
    `<section class="mb-chat">` +
    `<div class="page-head mb-head" data-window-drag><h1 class="mb-h1">${esc(t("agent.title"))}</h1><span class="mb-head-l">` +
    // The status list at the left and share at the right, symmetric (status-light.ts): an icon; the dots are in its list.
    iconButton("steps", t("status.idle"), ' data-act="status" aria-haspopup="menu" aria-expanded="false" data-level="idle"', "ra-tool status-light") +
    `</span><span class="mb-head-c"></span><div class="ra-tools">${iconButton("share", t("template.export"), ' data-act="share-member" aria-haspopup="menu" aria-expanded="false" hidden', "ra-tool")}` +
    // Raphael is not shared as a template: its share button stays hidden and nothing else stands in its place.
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
  // A panel dragged wider or narrower leaves the reading place where it was (reading-place.ts); a dock that grows or shrinks
  // under a thread that follows its bottom is followed by the thread's one stick to the bottom (message-rich.ts).
  keepReadingPlace(scroller, ".thread > li");
  const none = el.querySelector<HTMLElement>(".ra-none")!;
  const wait = el.querySelector<HTMLElement>(".ra-wait")!;
  const dock = el.querySelector<HTMLElement>(".ra-dock")!;
  /** The open thread's questions from the background, above the composer wherever it is. */
  let waiting: BackgroundQuestions | null = null;
  const backgroundSlot = document.createElement("div");
  backgroundSlot.className = "ra-bgq";
  backgroundSlot.dataset.mount = "background-questions";

  // ---------- the members ----------

  let visible = false;
  let unreadFrom: number | null = null;
  let unreadCaptured = false;
  let openingThread = true;
  let composerBrain: ReturnType<typeof mountComposerBrain> | undefined;
  let composerFolder: ReturnType<typeof mountComposerFolder> | undefined;
  const chosenConversations = new Map<number, number>();
  let unreadStatusVisit: number | undefined;
  const members = createMembers({
    app,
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
      // Another member's thread is switched to before the page is shown, so the page asks for that thread once,
      // before anything else (opening a conversation was slow); show() then joins the read under way.
      if (!sameThread) { switchThread(); app.go("agent"); return; }
      if (openingThread) openedAt = Date.now();
      roomPane.close(); app.go("agent"); void load(false); focusComposer();
    },
    onUpdate: () => {
      statusLight.draw();
      composerBrain?.draw();
      composerFolder?.draw();
      drawComposer();
      drawDock();
      drawFaces();
      drawConversation();
      draftPanel.redraw();
      if (visible && !scroller.hidden) drawThread();
    },
  });
  // A card waiting for the owner, scrolled out of sight, floats at the top of the conversation (card-float.ts).
  const cardFloat = mountCardFloat({ stage, scroller, thread, memberOfCard: () => members.member() });
  el.prepend(members.column);
  el.append(members.details);
  el.append(members.settings.el);
  const desktop = mountDesktopViewer(members.details, () => members.current(), {
    timeline: el.querySelector<HTMLElement>(".thread")!, conversation: () => conversationId(),
    name: () => members.nameOf(members.current()),
    face: () => members.faceOf(members.current(), 22),
    closePanel: () => members.setDetails(false),
    openPanel: () => members.computer(), panelVisible: () => members.detailsOpen() && members.details.dataset.detailsTab === 'computer',
    detailsOpen: () => members.detailsOpen(),
    changed: () => { if (visible && !scroller.hidden) drawThread(); },
    trySkill: text => sendFromPage(text),
    showConversation: () => app.go("agent"),
    chooseComputer: transport => api.core("agent.computer_choice", { member_id: members.current(), transport }),
    stop: turnId => { const turn = turns.find(turn => turn.id === turnId); return turn?.task ? api.workerCancel(turn.task.id) : turn?.session_id ? api.agentStop(turn.session_id, memberId()) : Promise.resolve(); },
  });
  members.settings.attachComputerSettings(desktop.computerSettings, desktop.settingsShown);
  members.details.addEventListener('member-panel-tab', () => { if (visible && !roomPane.active) desktop.show(); desktop.sync(); });
  const detailsScrim = document.createElement("div");
  detailsScrim.className = "mb-det-scrim";
  detailsScrim.innerHTML = '<span class="mb-det-scrim-row" data-window-drag></span>';
  detailsScrim.setAttribute("aria-hidden", "true");
  // The press that closes the panel goes on to what it was over (R-UI-121).
  // The header button opened it, and is not pressed again by the press that closes it (R-UI-124).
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
  el.querySelector(".mb-head-c")!.append(head);
  const statusLight = mountStatusLight(statusButton, {
    roster: () => members.roster(),
    face: member => faceHTML(member, 22, { moving: true }),
    open: (member, conversation) => {
      if (conversation === null) members.select(member);
      else openConversation(member, conversation);
    },
  });
  const conversationCache = new Map<number, ConversationInfo[]>();
  let targetTurn: number | undefined;
  /** The turn opened for a page of the Library is not marked in the thread: the page is what the owner came for. */
  let targetQuiet = false;
  const quotaHost = document.createElement("div"); quotaHost.className = "quota-chips";
  quotaHost.hidden = true;
  /** Raphael's empty conversation with no answer model: the one line above the composer that says so (`drawModelLine`). */
  const modelHost = document.createElement("div"); modelHost.className = "model-chips";
  let quotas: { provider: string; reset_at_ms: number | null }[] = [];
  let quotaTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * The subscription CLIs whose sign-in the core says is lost (`brains.cli` `sign_in_lost`, R-CLI-SIGNIN-06): each is one
   * line above the composer with the button that mends it, whatever turns came after the failure, until the core says
   * the sign-in is back. A routine's failed run has no button of its own, so this line is where it is mended.
   */
  let signinLost: { cli: CliBrainId; name: string; cause: "expired" | "signed_out" }[] = [];
  /** The lines' sign-in phases share the replies' map (`state.signin`) under a key of their own per CLI, never a turn's id. */
  const SIGNIN_KEYS: Record<CliBrainId, number> = { claude: -1, codex: -2, gemini: -3 };
  const conversationId = (): number | undefined => chosenConversations.get(memberId());
  function statusConversationOpened(): void {
    if (!visible || roomPane.active || members.settings.isOpen() || pagesHost.shown()) return;
    const member = members.current();
    if (members.loaded()) statusLight.opened(member, conversationId());
    else unreadStatusVisit = member;
  }
  const belongs = (sent: Outgoing): boolean => sent.member === memberId() && sent.conversationId === conversationId();
  /** Where a typed question goes: the conversation it was written in. The page never asks a quick question: that is the Alt+Space key's. */
  const destinationOf = (_member: number, conversation: number | undefined): { conversationId?: number } =>
    conversation === undefined ? {} : { conversationId: conversation };

  /** The header names the member; the composer and its folder follow the conversation. */
  function drawConversation(): void {
    composerBrain?.draw();
    composerFolder?.draw();
    drawTitleLabel();
  }

  /** The name's label and tooltip; " · 正在使用電腦" only while this member's own slime is at the computer, never because the
   *  one shared computer is running (every member has its screen on it). */
  function drawTitleLabel(): void {
    const name = members.member().name;
    const working = liveStates().get(memberId()) === "computer" ? ` · ${t("desktop.working")}` : "";
    const label = name + working, tip = name + working;
    if (conversationButton.getAttribute("aria-label") !== label) conversationButton.setAttribute("aria-label", label);
    if (conversationButton.title !== tip) conversationButton.title = tip;
  }
  window.addEventListener("slime-activity", () => drawTitleLabel());

  const conversationsDirty = new Set<number>();
  /** The member changed while the page was not on screen: its commands and skills are read when it shows. */
  let slashStale = false;
  async function readConversations(member: number, fromEvent = false): Promise<void> {
    conversationsDirty.delete(member);
    try {
      const fetch = () => api.core<{ conversations: ConversationInfo[] }>("conversations.list", { member_id: member });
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
        const next = newestConversation(result.conversations);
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
          discardComposerDraft(composerKey);
          writeDraftWords(`member:${draftKey()}`, { text: wholeLinks(transient.text), quote: transient.quote });
        }
        input.value = ""; files = []; missingFiles = []; replacing = undefined; composerQuote = undefined;
        loadComposerDraft(); drawQuote(); drawFile(); fit();
      }
      if (same && chosen === chosenConversations.get(member)) return;
      if (member === memberId()) drawConversation();
      window.dispatchEvent(new CustomEvent("conversation-opened", { detail: member }));
    } catch { /* A core that is restarting keeps the last selection until the next refresh. */ }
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
    const names: Record<string, string> = { codex: "Codex", claude: "Claude", gemini: "Antigravity" };
    const time = (ms: number): string => new Intl.DateTimeFormat(getLocale(), { hour: "numeric", minute: "2-digit" })
      .formatToParts(new Date(ms)).map(part => part.type === "dayPeriod" ? `${part.value} ` : part.value).join("").trim();
    // The newest reply's own sign-in button (R-CLI-SIGNIN-02) already mends its CLI: that CLI's line waits until it is gone.
    const newest = turns.find(turn => turn.id === latestAnsweredId()), mended = newest ? signinOf(newest)?.cli : undefined;
    const lost = signinLost.filter(item => item.cli !== mended);
    patchHTML(quotaHost, quotas.map(q => `<span class="quota-chip" role="status">${ico("clock")}<span>${esc(t("chat.quota", { p0: names[q.provider] ?? q.provider }))}${q.reset_at_ms ? esc(t("chat.quotaReset", { p0: time(q.reset_at_ms) })) : ""}</span></span>`).join("") +
      lost.map(signinChipHTML).join(""));
    quotaHost.hidden = quotas.length === 0 && lost.length === 0;
    if (quotaHost.hidden) quotaHost.remove();
    else if (quotaHost.nextElementSibling !== composer) composer.before(quotaHost);
    const next = Math.min(...quotas.map(q => q.reset_at_ms ?? Infinity));
    if (Number.isFinite(next)) quotaTimer = setTimeout(drawQuotas, Math.min(2_147_483_647, Math.max(1, next - now)));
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
    } catch { /* The lines keep what was last known until the core answers again. */ }
  }
  quotaHost.addEventListener("click", event => {
    const act = (event.target as Element).closest<HTMLElement>("[data-act]"), cli = act?.dataset.cli as CliBrainId | undefined;
    if (!act || !cli || !(cli in SIGNIN_KEYS)) return;
    if (act.dataset.act === "notice-signin") void signin.start(SIGNIN_KEYS[cli], cli);
    else if (act.dataset.act === "notice-signin-cancel") void signin.cancel(SIGNIN_KEYS[cli], cli);
  });
  async function readQuotas(): Promise<void> {
    try { const result = await api.core<{ quotas: typeof quotas }>("quota.list"); if (Array.isArray(result?.quotas)) { quotas = result.quotas; drawQuotas(); } } catch { /* Preserve the last known reset until reconnection. */ }
  }
  /** The member whose thread is open: 0 is Raphael. */
  const memberId = (): number => members.current();
  const inRaphael = (): boolean => memberId() === RAPHAEL_ID;
  drawConversation();

  const memberChat = el.querySelector<HTMLElement>(".mb-chat")!;
  /** The conversation between members a centred line opened over the thread (peer-chat.ts). */
  let peer: PeerChatView | null = null;
  const roomPane = createRoomPane(app, () => {
    el.classList.remove("is-room"); memberChat.hidden = false;
    el.querySelector(".mb-head-l")!.append(members.picker);
    if (visible) { members.show(); desktop.show(); }
  }, () => { if (visible) attachmentMedia.sync(); });
  el.append(roomPane.el);
  window.addEventListener("raphael:open-room", event => {
    if (!el.isConnected) return;
    unreadFrom = null;
    unreadCaptured = false;
    openingThread = true;
    // Keep the private draft's words and clear the active formatting before hiding it under the room.
    if (!roomPane.active) input.value = input.value;
    // The room hides the private view and ends a plain preview.
    desktop.hide(true);
    el.classList.add("is-room"); memberChat.hidden = true;
    roomPane.el.querySelector(".room-picker")!.append(members.picker);
    members.show();
    void members.load();
    void roomPane.open((event as CustomEvent<{roomId:number}>).detail.roomId);
  });

  // ---------- the composer and the approval card ----------

  const composer = document.createElement("form");
  composer.className = "composer";
  composer.noValidate = true;
  composer.innerHTML = composerHTML(true);
  const input = mountRichField(composer.querySelector<HTMLElement>(".cmp-input")!);
  const pageDraft = bindPageComposer(input);
  const correctionLearning = bindComposerLearning(input);
  const slashMenu = mountSlashMenu(input, { memberId, scope: app, changed: () => { presentationVersion++; render(); },
    appCommand: command => runAppCommand(command, (page, argument) => app.go(page, argument)) });
  const attachButton = composer.querySelector<HTMLElement>(".cmp-attach")!;
  bindActionMode(composer.querySelector<HTMLElement>(".cmp-mode")!);
  composerFolder = mountComposerFolder(composer.querySelector<HTMLElement>(".cmp-folder")!,
    () => members.member(), { onEvent: handler => app.onEvent(handler) });
  bindComposerRow(composer);
  composerBrain = mountComposerBrain(composer.querySelector<HTMLElement>(".cmp-model")!, () => members.member(), { onEvent: handler => app.onEvent(handler), changed: () => { drawModelLine(); greetIfSilent(); } });
  modelHost.addEventListener("click", event => { if ((event.target as Element).closest("[data-model-missing]")) composer.querySelector<HTMLButtonElement>(".cmp-model .mp-trigger")?.click(); });
  const voiceButton = composer.querySelector<HTMLButtonElement>(".cmp-voice")!;
  const sendButton = composer.querySelector<HTMLButtonElement>(".cmp-send")!;
  const fileChip = composer.querySelector<HTMLElement>(".cmp-file")!;
  const picker = composer.querySelector<HTMLInputElement>(".cmp-picker")!;
  // The + opens the menu of what can be added (composer-plus.ts); its first row, and Ctrl+U (⌘U), open the picker the + opened before.
  mountComposerPlus(attachButton, {
    input, member: () => members.member(), update: (id, patch) => members.update(id, patch),
    pickFiles: () => { picker.value = ""; picker.click(); },
    folder: { shown: () => composerFolder?.shown() ?? false, add: () => composerFolder?.add() },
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

  const askCard = document.createElement("div");
  askCard.className = "ask-card-host";
  askCard.hidden = true;
  askCard.setAttribute("role", "group");
  askCard.innerHTML = cardHTML({ title: t("cards.permission", { p0: raphaelName() }), status: "waiting", statusText: cardPromptText("permission"), cls: "ask-card",
    body: t("perm.title"),
    // A local command is shown itself, never behind a disclosure: the owner allows what they can read.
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

  // ---------- what the page keeps ----------

  /** What is loaded, newest first. */
  let turns: AgentTurn[] = [];
  let pendingQuestions: { member: number; conversation?: number; questions: OwnerQuestion[] } | undefined;
  let canLoadEarlier = false;
  let loadingEarlier = false;
  let failure: (() => string) | null = null;
  let pending = false;
  let loads = 0;
  let loadedThread = false;
  /** The members asked this session to open their own conversation: once each; the core decides the rest. */
  const greetAsked = new Set<number>();
  /** Whether the open conversation showed words since it was opened: the one that becomes empty again is greeted again. */
  let hadTurns = false;
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const pacing = new ReplyPacing(() => { if (visible) render(); }, () => reducedMotion?.matches ?? false);
  reducedMotion?.addEventListener("change", () => { pacing.flush(); if (visible) render(); });
  const details = new Set<number>();
  const state: TimelineState = emptyTimelineState();
  const attachmentMedia = createAttachmentMedia(el, id => api.core("attachments.get", { id }));
  const previews = createLinkPreviews(scroller, url => api.core<LinkPreview | null>("links.preview", { url }));
  const regenerating = new Set<number>();
  // The sign-in button under a failed reply (cli-signin.ts): a finished sign-in sends the question again, once, only while
  // that reply is still the latest and nothing else is under way.
  // The line above the composer does the same for the newest reply that failed on its CLI; a task's run (a routine's) is
  // run again by the core when the sign-in is back, and its failed turn leaves the history (R-CLI-SIGNIN-06).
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
  // While an edge is dragged each frame is measured in the frame itself, before the line read is put back (reading-place.ts followLines).
  scroller.addEventListener("conversation-measure", () => measureMessagePreviews(thread, { all: true }));
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let ticker: ReturnType<typeof setInterval> | null = null;
  /** Questions typed here whose turns have not come yet. */
  let outgoing: Outgoing[] = [];
  let sent = 0;
  /** The pictures of a message on its way, each decoded from its own bytes: its turn's stored copy is drawn from it (`adoptSentPictures`). */
  const sentPictures = new WeakMap<TurnAttachment, HTMLImageElement>();
  /** A message's files as the message on its way shows them: a picture or a video from its own bytes, until its turn comes. */
  const outgoingFiles = (sending: readonly ComposerFile[]): TurnAttachment[] => sending.map(({ name, mime, data, size }) => {
    const file: TurnAttachment = { name, mime, size, preview: fileKind(mime) !== "file" && data ? `data:${mime};base64,${data}` : undefined };
    if (file.preview && fileKind(mime) === "image") {
      const image = new Image();
      image.src = file.preview;
      void image.decode().catch(() => { /* One the browser cannot decode is asked for by its stored id as any other. */ });
      sentPictures.set(file, image);
    }
    return file;
  });
  /** The turns of messages on their way have come: each picture is their stored copy, drawn at once from what is already decoded. */
  function adoptSentPictures(got: readonly AgentTurn[]): void {
    for (const going of outgoing) {
      const turn = got.find(item => item.session_id === going.requestId);
      going.files.forEach((file, at) => {
        const stored = turn?.attachments?.[at], image = sentPictures.get(file);
        if (image && file.preview && stored?.id && stored.name === file.name) adoptPicture(stored.id, file.preview, image);
      });
    }
  }
  /** A spoken question's recipient and history boundary stay fixed across thread changes. */
  let hearing: { since: number; after: number | null; member: number; conversation?: number } | null = null;
  /** Ends `hearing` at `HEARING_MAX_MS` when neither its turn nor any other word of the core comes. */
  let hearingTimer: ReturnType<typeof setTimeout> | undefined;
  /** The read made now and then while Stop shows (`watchStop`). */
  let stopRecheck: ReturnType<typeof setTimeout> | undefined;
  const stoppingComposerTasks = new Set<string>();
  /** The native voice key names the member's one conversation. */
  const voiceConversationId = (member: number): number | undefined =>
    conversationCache.get(member)?.find(c => c.is_default)?.id ?? conversationCache.get(member)?.[0]?.id;
  const hearingBelongs = (): boolean => hearing !== null && hearing.member === memberId() && conversationId() === hearing.conversation;
  /** Draft file bytes, kept in memory until the request is sent. */
  let files: ComposerFile[] = [];
  let fileIds = 0;
  let missingFiles: TurnAttachment[] = [];
  let replacing: number | undefined;
  let composerQuote: MessageQuote | undefined;
  const drafts = new Map<string, ComposerDraft>();
  const restored = new Map<string, ComposerDraft>();
  const draftKey = (member = memberId(), conversation = conversationId()): string => `${member}:${conversation ?? "main"}`;
  let composerKey = draftKey();
  let draftTimer: ReturnType<typeof setTimeout> | undefined;
  function saveComposerDraft(): void {
    clearTimeout(draftTimer);
    if (composerKey === "deleted") return;
    // A pending file is not kept: leaving the conversation ends its reading (`attachmentEpoch`).
    const draft: ComposerDraft = { text: input.value, files: files.filter(file => !file.pending), missing: [...missingFiles], replacing, quote: composerQuote, dictation: correctionLearning.snapshot(), pageId: pageDraft.pageId };
    // A message taken back to be edited is not a draft: leaving its conversation gives the edit up, and its message is as it was.
    // Nothing of it is kept, so it never comes back as a second copy of the words; what the composer held before 編輯 is kept in its place.
    keepDraft(composerKey, draft.replacing === undefined ? draft : editOrigin?.turnId === draft.replacing ? editOrigin.before : undefined);
  }
  /** What a conversation's composer comes back with when it is opened again: the draft, or nothing. */
  function keepDraft(key: string, draft: ComposerDraft | undefined): void {
    if (draft && (draft.text || draft.files.length || draft.missing.length || draft.quote)) restored.set(key, draft);
    else restored.delete(key);
    writeDraftWords(`member:${key}`, draft ? { text: wholeLinks(draft.text), quote: draft.quote, pageId: draft.pageId } : undefined);
  }
  function loadComposerDraft(): void {
    composerKey = draftKey();
    input.dispatchEvent(new Event("composer-draft-restored"));
    const saved = restored.get(composerKey) ?? readDraftWords<MessageQuote>(`member:${composerKey}`);
    if (saved) {
      restoreDraft({ files: [], missing: [], ...saved }, false);
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }
  function discardComposerDraft(key: string): void {
    restored.delete(key); writeDraftWords(`member:${key}`);
  }
  window.addEventListener("pagehide", saveComposerDraft);
  const retracting = new Set<string>();
  const sendingNow = new Set<number>();
  /** What the composer was given when a message was taken back to be edited, to tell an untouched edit from a changed one (Esc). */
  let editOrigin: { turnId: number; draft: ComposerDraft; before?: ComposerDraft } | null = null;
  /**
   * The owner's answered message open as an editor in its own bubble (`state.bubbleEditing` draws it, R-UI-163): the conversation it
   * belongs to and what it carries (its files and quote), as the composer would send them. The composer is not touched.
   */
  let bubbleEdit: { key: string; draft: ComposerDraft } | null = null;
  /**
   * The version of an edited message the owner chose to read in each conversation (‹ and › under its bubble), with how many it had
   * then, by `${conversation}:${turn}`; the newest when none is chosen. It only changes what the owner reads, never what the member does.
   */
  const shownVersions = new Map<string, { version: number; versions: number }>();
  /** Earlier versions read from the core (`agent.history.version`), by `${conversation}:${turn}:${versions}:${version}`. */
  const versionTurns = new Map<string, AgentTurn>();
  const versionKey = (turnId: number): string => `${draftKey()}:${turnId}`;
  const retracted = new Set<string>();
  let attachmentEpoch = 0;
  let attaching = 0;
  let attachQueue: Promise<void> = Promise.resolve();
  const { measure: measureDrop, reset: resetDrop } = mountStageDrop(stage, () => composer.hidden ? (draftPanel.el.hidden ? askCard : draftPanel.el) : composer, list => { void attachAll(list); });
  const dropResize = typeof ResizeObserver === "function" ? new ResizeObserver(measureDrop) : null;
  /** The chip of each of them, made once (an image's picture is not loaded again at each drawing). */
  const fileChips = new Map<number, HTMLElement>();
  /** The YES/NO question that waits for an answer, and whether an answer is on its way. */
  let question: AgentQuestion | null = null;
  const questions = new Map<string, { prompt: AgentQuestion; owner: number }>();
  const answeringQuestions = new Set<string>();
  let answering = false;
  /** The member a typed question is on its way to, while it is: a question it asks is its thread's. */
  let askingMember: number | null = null;
  /** The thread of the question that waits (see `setQuestion`). */
  let questionOwner = RAPHAEL_ID;
  let searching = false;
  /** What each line of the thread was drawn from, so that a line whose HTML is the same stays as it is. */
  const drawnHTML = new WeakMap<Element, string>();
  // An open page takes the whole area, so the details panel folds while it stands and comes back with it (R-PAGE-08).
  const pagesHost = mountPages(thread, { place: pageDraft.place, people: () => ({ nameOf: id => members.nameOf(id), colorOf: id => members.colorOf(id) }),
    shell: { fold: () => members.foldForPage(), unfold: () => members.unfoldAfterPage() } });
  mountOwnerQuestions(thread, () => { void load(false); });
  const floatingQuestions = mountPendingQuestions(thread, scroller, () => load(false), () => pendingQuestions?.member === memberId() && pendingQuestions.conversation === conversationId() ? pendingQuestions.questions : [], revealTurn);
  /** The newest turn drawn: a turn after it comes in from below. */
  let newestDrawn = 0;
  let drewOnce = false;

  /** The thread's own turns: what colleagues asked this member is drawn, never stopped or searched here. */
  const own = (): AgentTurn[] => turns.filter((turn) => !exchangeTurn(turn));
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
    !turns.some(visibleTurn) && !outgoing.some(belongs) && !hearingBelongs();

  /** The newest turn the owner asked and was answered in, by this thread's own member: the one a new answer replaces. */
  const latestAnsweredId = (): number => turns.filter(turn => turn.question.trim() && sourceOf(turn) !== "routine" && sourceOf(turn) !== "member" && turn.route !== "exchange" && !delegatedTurn(turn) && (turn.text.trim() || turn.messages?.some(m => m.kind === "reply"))).reduce((id, turn) => Math.max(id, turn.id), 0);
  const look = (): TurnLook => {
    const latest = latestAnsweredId();
    const busy = pacing.active || regenerating.size > 0 || outgoing.some(belongs) || own().some(turn => turn.status === "running" || isLive(turn.task));
    const shared = { regenerateTurnId: busy ? undefined : latest, revealing: (id: number) => pacing.waiting(id), waitingForOwner: desktop.waitingForOwner, memberName: members.nameOf, memberFace: (id: number, size = 18) => members.faceOf(id, size), mentions: members.mentionTargets(),
      skills: new Map(slashMenu.skills().filter(skill => skill.enabled).map(skill => [(skill.slash_name ?? skill.name).toLowerCase(), skill.id])),
      // A permission card in the thread can be answered while the window holds its question and is not answering it.
      answerable: (cardId: string) => question?.id === cardId && !answering };
    if (inRaphael()) return { ...shared, face: moving => faceHTML(members.member(), 26, { moving }), liveFace: () => faceHTML(members.member(), 28, { moving: true }), activityLabel: members.member().activity_label };
    const member = members.member();
    return { ...shared, face: moving => faceHTML(member, 26, { moving }), liveFace: () => faceHTML(member, 28, { moving: true }), activityLabel: member.activity_label };
  };
  /**
   * The question that waits now (null: none), and whose thread it is in: the member a typed or
   * spoken question was on its way to when it came. The thread is kept with the question, so what is typed later
   * does not move it.
   */
  function setQuestion(next: AgentQuestion | null): void {
    if (next) questions.set(next.id, { prompt: next, owner: next.member_id ?? questions.get(next.id)?.owner ?? askingMember ?? RAPHAEL_ID });
    else if (question) { questions.delete(question.id); answeringQuestions.delete(question.id); }
    selectQuestion();
  }

  /** Keep other conversations' cards while selecting the question this thread can answer. */
  function selectQuestion(): void {
    const selected = [...questions.values()].find(({ prompt, owner }) => owner === memberId() &&
      (prompt.conversation_id !== undefined ? prompt.conversation_id === conversationId() : conversationCache.get(memberId())?.find(c => c.id === conversationId())?.is_default !== 0));
    question = selected?.prompt ?? null;
    answering = question !== null && answeringQuestions.has(question.id);
    questionOwner = selected?.owner ?? RAPHAEL_ID;
  }

  const voice = new VoiceMode({
    stage,
    button: () => (voiceButton.isConnected && !composer.hidden && !voiceButton.hidden ? voiceButton : null),
    composer: () => (composer.isConnected && !composer.hidden ? composer : null),
    face: () => avatarHTML({ size: 132, loop: true }),
    live: () => currentAvatar() === null,
    onClick: () => void endVoice(),
  });

  // ---------- drawing ----------

  /**
   * The face of who the thread is with, where the composer and the card show it:
   * Raphael's or the member's. Every thread's voice button is the gold emblem (拉斐爾大師), never a picture.
   */
  function drawFaces(): void {
    cardFloat.sync();
    drawComposerTask();
    // Each conversation wears its member's colour, Raphael's being the first blue slime's (R-UI-81).
    const member = members.member(), color = memberColor(member);
    const bubble = ownerBubble(color);
    memberChat.dataset.memberBubble = bubble.words;
    memberChat.style.setProperty("--member-bubble", bubble.fill);
    memberChat.style.setProperty("--member-accent", memberAccent(color));
    // The member's own places, its panel and its settings page, wear the same colour on a switch that is on (styles.css `.tg`).
    // Written only when it differs: a refresh that changes nothing touches nothing in the panel (agent-members.test.ts).
    const { track, knob } = memberSwitch(color), tint = { "--member-accent": memberAccent(color), "--member-switch": track, "--member-knob": knob };
    for (const place of [members.details, members.settings.el]) {
      if (place.dataset.memberSwitch === undefined) place.dataset.memberSwitch = "";
      for (const [name, value] of Object.entries(tint)) if (place.style.getPropertyValue(name) !== value) place.style.setProperty(name, value);
    }
    voice.redraw();
  }

  /** A bot whose setup waits for its token in this conversation (the card's platform), newest first; null for none. */
  function waitingSetup(): string | null {
    for (let index = turns.length - 1; index >= 0; index--) for (const card of turns[index]!.secrets ?? []) {
      if (card.platform && card.secret === "bot_token" && (card.state === "pending" || card.state === "failed")) return card.platform;
    }
    return null;
  }

  /** The thread's prompt in the window's language; while a bot's setup waits here it asks about that. */
  function drawComposer(): void {
    const setup = waitingSetup();
    const brand: Record<string, string> = { telegram: "Telegram", slack: "Slack", discord: "Discord" };
    // While a question card waits the field says it takes the answer, or anything else (what is written closes the card, unanswered).
    const asked = questionWaits(turns, pendingQuestions?.member === memberId() && pendingQuestions.conversation === conversationId() ? pendingQuestions.questions : []);
    const words = setup ? t("chat.askAboutSetup", { p0: brand[setup] ?? setup }) : asked ? t("ownerQuestion.type") : memberPlaceholder(members.member().name);
    if (input.placeholder !== words) input.placeholder = words;
    if (input.getAttribute("aria-label") !== words) input.setAttribute("aria-label", words);
  }

  /**
   * Raphael cannot speak without an answer model: while its conversation is empty one quiet line above the composer says so, with
   * the one button that chooses it (the notice the core's own `ModelMissing` toast shows, models-notice.ts). It sits in the dock
   * like the quota and sign-in lines, and its tour waits for the model (`greetIfSilent`).
   */
  function drawModelLine(): void {
    const missing = inRaphael() && composerBrain?.answerChosen() === false && loadedThread && isEmpty();
    if (missing === modelHost.isConnected) return;
    if (!missing) { modelHost.remove(); modelHost.replaceChildren(); return; }
    modelHost.innerHTML = `<div class="quota-chip signin-chip model-chip" role="status">${ico("alert")}${modelMissingHTML("answer")}</div>`;
    dock.prepend(modelHost);
  }

  /** The words of the composer, the card and the search, in the language of the window. */
  function drawWords(): void {
    heading.textContent = t("agent.title");
    sendButton.setAttribute("aria-label", t("chat.send"));
    sendButton.dataset.tooltip = t("chat.send");
    // The voice slot's tooltip is the custom one drawTaskSlot keeps (voice or Stop); a native title would double it.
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

  /** Send is offered only for a message that can go as it is: every file in (none still being read, R-ATTACH-04), none missing, and words or files. */
  const sendable = (): boolean => !files.some(file => file.pending) && missingFiles.length === 0 && typedQuestion(input.value, files.length > 0) !== null;

  /** Keep draft cards mounted while their filenames and remove labels stay current. */
  function drawFile(): void {
    sendButton.disabled = !sendable();
    // Most restored drafts have no files; an unchanged empty tray needs no layout read.
    if (!files.length && !missingFiles.length && fileChip.hidden && !fileChip.childElementCount) return;
    const label = esc(t("agent.unattach"));
    const beforeHeight = scroller.scrollHeight, beforeClient = scroller.clientHeight;
    const follows = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= BOTTOM_SLACK_PX;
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
      fileChip.append(chip); // preserve attachment order
      const x = chip.querySelector<HTMLElement>(".chip-x")!;
      x.setAttribute("aria-label", t("agent.unattach"));
      x.title = t("agent.unattach");
    }
    fileChip.querySelectorAll("[data-missing]").forEach(chip => chip.remove());
    for (const [index, file] of missingFiles.entries()) fileChip.insertAdjacentHTML("beforeend",
      `<span class="cmp-chip" data-missing><span class="cmp-chip-t">${esc(file.name)} · ${esc(t("chat.reattach"))}</span>` +
      `<button type="button" class="chip-x" data-act="drop-missing" data-index="${index}" aria-label="${label}">${ico("x")}</button></span>`);
    fileChip.hidden = files.length === 0 && missingFiles.length === 0;
    if (follows && (beforeHeight !== scroller.scrollHeight || beforeClient !== scroller.clientHeight)) scroller.scrollTop = scroller.scrollHeight;
  }

  function drawQuote(): void {
    quoteCard.hidden = !composerQuote;
    quoteCard.innerHTML = composerQuote ? quoteHTML(composerQuote) +
      iconButton("x", t("chat.removeQuote"), ' data-act="remove-quote"').replace(" title=", " data-tooltip=") : "";
    // A quoted picture shows its own thumbnail, from the copy the thread already loaded (R-UI-156).
    if (quoteCard.querySelector("img[data-attachment]")) attachmentMedia.sync();
  }

  /** A draft card with a thumbnail or type icon, size and a remove button. */
  function fileChipElement(file: ComposerFile): HTMLElement {
    const chip = document.createElement("span");
    chip.className = "cmp-chip";
    chip.dataset.file = String(file.id);
    chip.innerHTML = draftFileHTML(file, `data-act="unattach-file" data-file="${file.id}"`);
    const thumb = chip.querySelector<HTMLImageElement>(".cmp-thumb");
    // A raster thumbnail: the picture's own file while its bytes are read (kept until the chip goes), else the draft's bytes.
    if (thumb) {
      if (file.preview) { thumb.src = file.preview; chip.dataset.preview = file.preview; }
      else if (file.stored_id) void api.attachmentSource(file.stored_id).then(url => { if (thumb.isConnected) thumb.src = url; }).catch(() => {});
      else thumb.src = `data:${file.mime};base64,${file.data}`;
    }
    return chip;
  }

  /** Permission words, or the question's explicit choices when it offers a third answer. */
  function drawAskLabels(): void {
    const labels = askLabels(question);
    noButton.textContent = labels.no;
    askCard.querySelector<HTMLElement>(".ask-yes-t")!.textContent = labels.yes;
    alwaysButton.textContent = labels.always ?? "";
    alwaysButton.hidden = labels.always === null;
  }

  /** The composer or, while Raphael asks, the card in its place; always the dock under the thread, empty or not. */
  function drawDock(): void {
    selectQuestion();
    drawComposerTask();
    drawModelLine();
    const home = dock;
    if (backgroundSlot.parentElement !== home) home.prepend(backgroundSlot);
    if (composer.parentElement !== home) home.append(composer);
    if (!quotaHost.hidden && quotaHost.nextElementSibling !== composer) home.insertBefore(quotaHost, composer);
    const asking = question !== null;
    const waitingTurn = newestMatch(turns, turn => turn.status === "confirm");
    const inline = asking && waitingTurn ? thread.querySelector<HTMLElement>(`[data-question-turn="${waitingTurn.id}"]`) : null;
    const cardHome = inline ?? home;
    if (asking && hasDrafts(question)) {
      if (voice.isUp) voice.drop();
      askCard.hidden = true;
      delete askCard.dataset.id;
      composer.hidden = false;
      if (draftPanel.el.parentElement !== cardHome) cardHome.append(draftPanel.el);
      draftPanel.sync(question, answering);
      return;
    }
    draftPanel.sync(null);
    // The question that a permission card in the thread asks is answered there, once: the gold card stays away.
    if (asking && permissionFor(turns, question!.id)) {
      askCard.hidden = true;
      delete askCard.dataset.id;
      composer.hidden = false;
      if (voice.isUp) voice.drop();
      return;
    }
    // In the dock the card stands above the composer, never under it at the window's lower edge.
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
    if (voice.isUp) voice.drop();
    const q = question!;
    if (askCard.dataset.id !== q.id) askCard.querySelector<HTMLButtonElement>("[data-card-dismiss]")?.click();
    askCard.dataset.id = q.id;
    askCard.dataset.tier = q.tier;
    askText.textContent = q.text;
    const asker = inRaphael() ? members.member().name || raphaelName() : members.nameOf(memberId());
    // The core asks a local command as its word (本機指令) and, on the next lines, the command itself.
    const [lead = "", ...rest] = q.text.split("\n");
    const command = lead.trim() === t("local.title") ? rest.join("\n").trim() : "";
    const copy = command ? { title: t("cards.localCommand", { p0: asker }), body: t("cards.localReview") } : approvalCopy(q.text, asker);
    askCard.querySelector(".card-title")!.textContent = copy.title;
    askCard.querySelector(".card-body.cc-state")!.textContent = copy.body;
    const commandBox = askCard.querySelector<HTMLElement>(".ask-cmd")!;
    commandBox.textContent = command;
    commandBox.hidden = !command;
    const disclosure = askCard.querySelector<HTMLElement>(".card-disclosure")!;
    // What cannot be undone is read before it is agreed to: its lines (what is deleted, by name, one line for each change on
    // a card of several) stand open under the heading instead of behind 顯示.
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

  /**
   * The turn as the owner reads it: the newest version of an edited message, or the earlier one they chose with ‹ (R-UI-163). A
   * choice made before the message was edited again is forgotten: a new version is read first.
   */
  function shownTurn(turn: AgentTurn): AgentTurn {
    const versions = turn.versions ?? 1, key = versionKey(turn.id);
    const pick = versions > 1 ? shownVersions.get(key) : undefined;
    if (!pick) return turn;
    if (pick.versions !== versions || pick.version >= versions) { shownVersions.delete(key); return turn; }
    return versionTurns.get(`${key}:${versions}:${pick.version}`) ?? turn;
  }

  /** The owner's last message in the open conversation (`lastOwnerTurnId`): none while something they sent is still on its way. */
  function lastOwnerId(): number | undefined {
    return lastOwnerTurnId(turns, outgoing.some(sent => belongs(sent) && !sent.replaces));
  }

  /** How 編輯 edits this message now (`ownerEditOf`): asked when its ⋯ opens and again when 編輯 is chosen. */
  const ownerEditFor = (turn: AgentTurn): OwnerEdit | null => ownerEditOf(turn, lastOwnerId() === turn.id);

  /** One line of the thread as HTML, with the key it keeps across draws. */
  const renderedTurns = new ThreadRenderCache();
  let presentationVersion = 0;
  function lines(): { key: string; html: string; turnId?: number }[] {
    const shape = look();
    const active = newestMatch(turns, turn => turn.status === "running" || turn.status === "confirm" || isLive(turn.task) || turn.task?.state === "waiting");
    // An edit stands in the place of its message, not at the end: the old message holds its place while the edit is on its way.
    const placed = new Map(outgoing.filter(sent => belongs(sent) && sent.replaces).map(sent => [sent.replaces!.id, sent]));
    const sentHere = outgoing.filter(sent => belongs(sent) && !placed.has(sent.replaces?.id ?? -1));
    const additions = sentHere.length > 1 || active && (sentHere.length > 0 || turns.some(turn => turn.id > active.id && (turn.route === "owner_input" || turn.status === "queued")));
    // The history may have dropped the old message already (the core removes it before it writes the edit): its place is kept.
    const held = [...placed.values()].map(sent => sent.replaces!).filter(old => !turns.some(turn => turn.id === old.id));
    const chronological = threadOrder([...turns, ...held]);
    // One member shows at most one working slime in its conversation (R-SLIME-03): the tail of the thread (what the owner just sent,
    // or is saying) takes it as the newest thing there is, else the newest turn that is at work, a task line with its words before a
    // face that only waits.
    // The files of this conversation are what a reply's `attachment:<id>` links may open (R-MSG-LINK-01).
    state.files = knownFiles(chronological);
    const hearingHere = hearingBelongs();
    // A first unseen turn inside the newest window leaves that window alone (unreadInTail); a farther one centres it.
    const unseen = openingThread && unreadFrom !== null ? chronological.findIndex(turn => turn.id >= unreadFrom!) : -1;
    const openingTarget = targetTurn ?? (unseen >= 0 && !unreadInTail(unseen, chronological.length) ? chronological[unseen]!.id : undefined);
    if (openingTarget !== undefined && openingTarget !== openingWindowTarget && chronological.some(turn => turn.id === openingTarget)) {
      turnWindow.focus(String(openingTarget), chronological.map(turn => String(turn.id))); openingWindowTarget = openingTarget;
    }
    const mounted = turnWindow.select(chronological, turn => String(turn.id), drawingFollows && !searching);
    const items = threadItems(mounted, state.nowMs);
    const last = newestMatch(items, item => item.kind === "turn");
    const standing = standingPresence(chronological, shape);
    const standingWants = standing ? presenceWant(standing, shape) : null;
    const tailPresence = additions || standing && !sentHere.length && !hearingHere && last?.kind === "turn" && last.turn.id !== standing.id &&
      standingWants === "words" && mounted.some(turn => turn.id === standing.id);
    const tail = tailPresence || sentHere.length > 0 || hearingHere;
    const turnLook = { ...shape, deferPresence: tailPresence, presenceTurnId: tail ? null : standing?.id ?? null };
    // What the slime at the tail says: the words of the turn that stands, or the plain thinking line when none works yet.
    const tailWords = { progress: standing ? latestProgress(standing) : undefined, words: !standing || standingWants === "words" };
    const latestFailedTurnId = newestMatch(chronological, turn => turn.status === "error" || !!turn.task && ["failed", "interrupted", "cancelled", "limit"].includes(turn.task.state))?.id;
    // A sign-in button stands only under the failed reply that is also the newest answered one: older failures are history.
    const signinTurnId = latestAnsweredId();
    windowMount.sync();
    const out = items.map((item) =>
      item.kind === "day"
        ? { key: item.key, html: dayHTML(item.label) }
        // Eligibility belongs to the turn; the menu checks which reply is latest when opened.
        : { key: item.key, html: (() => {
          const turn = item.turn, waiting = placed.get(turn.id);
          // The edit is on its way and the history still has the message as it was, or has it no more: the edit stands in its place.
          if (waiting && turn.session_id !== waiting.requestId) {
            if (item.key !== `turn:${turn.id}`) return "";
            return pendingTurnHTML(waiting.text, TYPED, shape, waiting.files, { id: waiting.requestId, time: waiting.sentAt, quote: waiting.quote }, state.nowMs, state.expandedMessages.has(`pending:${waiting.requestId}:question`), !tail && turnLook.presenceTurnId === null, tailWords);
          }
          // An edited message is drawn as the version the owner chose to read (‹ ›), with what its member answered it with.
          const shown = shownTurn(turn);
          const view = shown === turn ? pacing.view(turn) : shown, task = turn.task?.id;
          const editing = state.bubbleEditing?.turnId === turn.id ? `${state.bubbleEditing.missing.length}:${state.bubbleEditing.sendable}:${state.bubbleEditing.text}` : "";
          const expanded = [...state.expandedMessages].filter(key => key.startsWith(`${turn.id}:`)).join("\0");
          const live = turn.status === "running" || turn.status === "confirm" || isLive(turn.task) || turn.task?.state === "waiting" || pacing.waiting(turn.id);
          return renderedTurns.line(item.key, shown === turn ? historyRevisions.get(turn) ?? turn : shown, [presentationVersion, getLocale(), shape.mentions, turnLook.query ?? "", details.has(turn.id),
            state.open.get(turn.id), state.thinkingOpen.get(turn.id), expanded, task !== undefined && state.stopping.has(task), task !== undefined && state.rerunning.has(task),
            state.workStartedAt.get(turn.id), state.signin.get(turn.id), view.messages?.length, pacing.waiting(turn.id), desktop.waitingForOwner(turn.id),
            turnLook.presenceTurnId === turn.id, fileLinks(turn, state.files), live ? shape.activityLabel : "", live ? members.member().activity ?? "" : "", turn.permissions?.some(card => shape.answerable?.(card.id)), turn.id === latestFailedTurnId, turn.id === signinTurnId,
            item.together?.map(earlier => `${earlier.id}:${earlier.status}:${earlier.messages?.length ?? 0}`).join(",") ?? "",
            state.editingTurnId === turn.id ? "editing" : "", editing, shown.version ?? 0,
            item.part ? `${item.part.from ?? ""}-${item.part.until ?? ""}-${item.part.owner ?? ""}` : "", tailPresence],
            () => turnHTML(view, state, details.has(turn.id), { ...turnLook, regenerateTurnId: turn.id, latestFailedTurnId, signinTurnId, exchangeTogether: item.together, part: item.part }));
        })(), turnId: item.turn.id },
    // A stretch of a turn with nothing in it yet (owner messages or exchanges that joined its work, threadItems) has no line.
    ).filter(line => line.html !== "");
    renderedTurns.retain(new Set(out.map(line => line.key)));
    const boundary = unreadFrom;
    if (boundary !== null) {
      const firstUnread = chronological.find(turn => turn.id >= boundary)?.id;
      const at = out.findIndex(line => line.turnId !== undefined && line.turnId === firstUnread);
      if (at >= 0) out.splice(at, 0, unreadLine(boundary));
    }
    // What is on its way stands under the day its turn will have, so it does not move when the turn comes.
    const pendingAt = sentHere[0]?.sentAt ?? (hearingBelongs() ? hearing!.since : undefined);
    const lastAt = newestMatch(chronological, visibleTurn)?.created_at_ms;
    if (pendingAt !== undefined && (!lastAt || new Date(pendingAt).toDateString() !== new Date(lastAt).toDateString())) out.push({ key: `time:pending:${pendingAt}`, html: dayHTML(dayLabel(pendingAt, state.nowMs)) });
    for (const sent of sentHere) out.push({ key: sent.key, html: pendingTurnHTML(sent.text, TYPED, shape, sent.files, { id: sent.requestId, time: sent.sentAt, quote: sent.quote }, state.nowMs, state.expandedMessages.has(`pending:${sent.requestId}:question`), !additions && !hearingHere, tailWords) });
    if (hearingBelongs()) out.push({ key: "hearing", html: pendingTurnHTML(null, VOICE, shape, [], { time: hearing!.since }, state.nowMs, false, !additions, tailWords) });
    if (tailPresence) out.push({ key: `presence:${memberId()}:${conversationId()}`, html: `<li class="tn tn-presence"><div class="ra"><div class="ra-body">${livePresenceHTML(shape, tailWords.progress, tailWords.words)}</div></div></li>` });
    return out;
  }

  /**
   * Draws the thread again where it changed: a line whose HTML is the same is left alone (its
   * movement is not replayed, its pictures not loaded again), a changed one is replaced where it
   * is, and the lines that are new are put in their places without moving the others.
   */
  function sendFromPage(text: string): void {
    const typed = input.value;
    const sourcePage = pageDraft.pageId;
    input.value = text;
    pageDraft.restore();
    void send().finally(() => { if (typed && !input.value) { input.value = typed; pageDraft.restore(sourcePage); fit(); } });
  }

  let renderedThread: ReturnType<typeof lines> = [];
  function drawThread(wanted = lines()): void {
    hideSelection();
    const droppedPending = [...thread.children].some(node => {
      const key = (node as HTMLElement).dataset.key ?? "";
      return (key.startsWith("out:") || key === "hearing") && !wanted.some(line => line.key === key);
    });
    const changed = patchThread(thread, wanted, drawnHTML, {
      arrives: line => drewOnce && (line.turnId === undefined ? !line.key.startsWith("day:") : line.turnId > newestDrawn && !droppedPending),
      carry(node, made) {
        const restore = carryTyped(node, made), restoreMail = carryMail(node, made), restorePages = pagesHost.carry(node, made), restoreSetup = carryInlineSetup(node, made), restoreEditor = carryEditor(node, made);
        return () => { node.before(made); restorePages(); restoreSetup(); desktop.carry(node); node.remove(); restore(); restoreMail(); restoreEditor(); };
      },
    });
    newestDrawn = Math.max(newestDrawn, ...wanted.map((line) => line.turnId ?? 0));
    drewOnce = true;
    if (!changed) return;
    if (visible) attachmentMedia.sync();
    if (visible) previews.sync();
    else previews.pause();
    desktop.sync();
    pagesHost.sync();
    measureMessages();
    updateLiveTimes(thread);
  }

  /** Re-check wrapped lines when the window or the member details panel changes width. */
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
  const pageStamp = (): string => JSON.stringify([new Date(Date.now()).toDateString(), memberId(), conversationId(), unreadFrom, pending, historyStamp(turns), outgoing, hearing, question, failure !== null, canLoadEarlier, loadingEarlier,
    [...state.stopping], [...state.rerunning], answering, searching]);
  function render(follow = false): void {
    renderedPage = pageStamp();
    // The message the composer holds for editing is not drawn while it is there; it is drawn again as soon as the composer lets it go.
    state.editingTurnId = replacing !== undefined && turns.some(turn => turn.id === replacing) ? replacing : null;
    composer.toggleAttribute("data-replacing", state.editingTurnId !== null);
    // An editor in a bubble stands only where it was opened, while its message is still there and still the owner's last one.
    if (state.bubbleEditing) {
      const edited = turns.find(turn => turn.id === state.bubbleEditing!.turnId);
      if (bubbleEdit?.key !== draftKey() || !edited || ownerEditFor(edited) !== "bubble") { state.bubbleEditing = null; bubbleEdit = null; }
    }
    drawComposer();
    if (signinLost.length) drawQuotas();
    // An open conversation between members follows the turns it is read from, and closes with its conversation.
    if (peer) queueMicrotask(() => peer?.update());
    stage.setAttribute("aria-busy", String(pending));
    // Whose space the page shows: the guided tour knows from it that Raphael's own conversation is open.
    el.toggleAttribute("data-raphael", inRaphael());
    // Only a thread not read yet says it is loading: a refresh of an empty one keeps its ordinary empty layout (R-UI-71, R-UI-183).
    if (pending && isEmpty() && !loadedThread) {
      wait.innerHTML = loadingHTML();
      wait.hidden = false;
      scroller.hidden = dock.hidden = true;
      shareButton.hidden = true;
      return;
    }
    wait.hidden = true;
    const shown = turns;
    // Raphael is the app's own: it is not shared as a template.
    shareButton.hidden = inRaphael();
    if (shown.length === 0 && searching) closeSearch(false);
    // An empty conversation is the ordinary layout with nothing in the thread: the composer stays in the dock at the bottom.
    if (isEmpty()) {
      thread.replaceChildren();
      renderedThread = [];
      scroller.hidden = dock.hidden = false;
      none.textContent = failure ? `${t("agent.loadFailed")} ${failure()}` : "";
      none.hidden = failure === null;
      drawDock();
      stopTicker();
      // A conversation that had words and is empty again (its messages deleted, or its data cleared) is greeted again, as one
      // that was never written in: the owner is never left on a blank page.
      if (hadTurns) { hadTurns = false; greetAsked.delete(memberId()); greetIfSilent(); }
      return;
    }
    hadTurns = true;
    const wasEmpty = scroller.hidden || renderedThread.length === 0;
    scroller.hidden = dock.hidden = false;
    const keepUp = !searching && (follow || wasEmpty || richScrollFollows(scroller));
    if (follow) turnWindow.latest();
    drawingFollows = keepUp && !turnWindow.after;
    drawDock();
    state.nowMs = Date.now();
    noteTaskEnds(shown, state);
    const wanted = lines();
    if (wanted.length !== renderedThread.length || wanted.some((line,index) => line.key !== renderedThread[index]?.key || line.html !== renderedThread[index]?.html)) {
      preserveRichScroll(scroller, () => drawThread(wanted)); renderedThread = wanted;
    }
    drawDock();
    markSeen(shown, state);
    none.hidden = true;
    finder.refresh();
    // Written only when loading starts or stops: a draw that changes nothing touches nothing (R-SLIME-02).
    if (older.hidden === loadingEarlier) {
      older.hidden = !loadingEarlier;
      older.innerHTML = loadingEarlier ? loadingHTML() : "";
    }
    if (keepUp && (follow || wasEmpty)) followRichScroll(scroller);
    if (thread.querySelector(".work-section.is-live")) startTicker();
    else stopTicker();
    holdOpening();
    // A first page that does not fill the window has no scrolling to bring the earlier ones.
    if (wasEmpty && canLoadEarlier && !turnWindow.before && !loadingEarlier && !searching && scroller.scrollHeight <= scroller.clientHeight) void load(true);
  }

  /** The time since a task began, each second, in the lines that show it. */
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

  // Event messages also cover a missed data-change notification from an older core.
  const routineEvents = new Set<string>();

  // ---------- loading ----------

  /** Loads the newest turns, or with `earlier` the ones before what is loaded, keeping the reader's place. */
  let activeRead: { key: string; promise: Promise<void> } | null = null;
  const dirtyTurnIds = new Set<number>();
  const OPEN_HANDOFF = new Set(["queued", "running", "waiting"]);
  // A delta read never names turns a clear or delete removed; after a conversation change the
  // next read is whole. The version keeps a read started before the change from settling it.
  const staleHistory = new Map<number, number>();
  let newestReadId = 0;
  let readAgain = false;
  const needsUnreadHistory = (): boolean => openingThread && unreadFrom !== null && canLoadEarlier && (oldestId(turns) ?? 0) > unreadFrom;
  function finishOpening(): void {
    // The member settings page hides the conversation, so there is no geometry to place by; the way back places it.
    if (!openingThread || !unreadCaptured || pending || needsUnreadHistory() || !visible || scroller.hidden || targetTurn !== undefined || members.settings.isOpen()) return;
    openingThread = false;
    // Opening at the first unread line is navigation: the first draw's follow must not pull it to the bottom.
    releaseRichScroll(scroller);
    if (!openUnread(scroller)) followRichScroll(scroller);
    holdOpening();
  }
  /**
   * The first placement is the final one (the conversation must not open and then jump up). While the
   * unread boundary is not known (a roster still on its way) or its history pages are still coming, the thread is drawn
   * but not shown, so it is never seen at the bottom and then moved to the line. It shows after OPEN_HOLD_MS at the latest.
   */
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
  /** Where the thread stood when the member settings page took its place: at the bottom, or at `top`. */
  let chatPlace: { bottom: boolean; top: number } | null = null;
  function restoreChatPlace(): void {
    const place = chatPlace;
    chatPlace = null;
    if (!place || scroller.hidden) return;
    if (openingThread) { finishOpening(); return; }
    if (place.bottom) { followRichScroll(scroller); scroller.scrollTop = scroller.scrollHeight; }
    else { releaseRichScroll(scroller); scroller.scrollTop = place.top; }
  }
  /** A visit begins: its boundary is the one of the roster already loaded, else of the one on its way (onReadThread). */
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
    if (earlier) loadingEarlier = true;
    else pending = true;
    if (turns.length === 0 && !earlier) render();
    else stage.setAttribute("aria-busy", "true");
    let got: AgentTurn[];
    const staleVersion = staleHistory.get(memberId());
    const deltaRead = fromEvent && loadedThread && turns.length > 0 && targetTurn === undefined && staleVersion === undefined;
    // A turn whose colleagues still work can gain a receipt or change one after the turn itself ended.
    const requestedIds = deltaRead ? [...new Set([...dirtyTurnIds, ...turns.filter(turn => turn.status === "running" || turn.status === "confirm" || isLive(turn.task) || turn.task?.state === "waiting" || turn.handoffs?.some(handoff => OPEN_HANDOFF.has(handoff.state))).map(turn => turn.id)])].slice(0, 50) : [];
    requestedIds.forEach(id => dirtyTurnIds.delete(id));
    let delta = false, more = false, removed: number[] = [];
    try {
      const before = earlier ? oldestId(turns) : undefined;
      const member = memberId();
      // The event's metadata reader will switch the thread if its selection changes;
      // its trailing read must not hold up a reply in the current conversation.
      if (conversationsDirty.has(member) || (!fromEvent && !conversationCache.has(member))) await readConversations(member,fromEvent);
      if (mine !== loads) return;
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
      removed = history.removed_ids ?? [];
      if (mine === loads) {
        // Invalidated rows can be newer than this forward page; only its cursor advances paging.
        newestReadId = delta && history.next_after_id !== undefined ? history.next_after_id : Math.max(newestReadId, ...history.turns.map(turn => turn.id));
        if (!earlier && !delta && staleVersion !== undefined && staleHistory.get(member) === staleVersion) staleHistory.delete(member);
        pendingQuestions = { member, conversation: chosen, questions: history.pending_questions ?? [] };
        floatingQuestions.sync();
        drawComposer();
      }
      got = history.turns.filter(turn => !turn.session_id || !retracted.has(turn.session_id));
    } catch (err) {
      if (mine === loads) requestedIds.forEach(id => dirtyTurnIds.add(id));
      // A newer load of the newest turns took over: what this one shows does not count, but an
      // earlier page that failed must still let the reader page up again.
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
        toaster.info(describeError(err)); // what is on screen stays
      }
      render();
      return;
    }
    if (mine !== loads) {
      if (earlier) loadingEarlier = false;
      return;
    }
    pacing.observe(turns, got, visible && loadedThread && !earlier && !searching, new Set(outgoing.filter(belongs).map(item => item.requestId)));
    loadedThread = true;
    let routinesChanged = false;
    for (const turn of got) {
      for (const message of turn.messages ?? []) {
        if (message.kind !== "event") continue;
        const key = `${turn.id}:${message.seq}`;
        if (routineEvents.has(key)) continue;
        routineEvents.add(key);
        routinesChanged = true;
      }
    }
    if (routinesChanged) members.refreshRoutines(memberId());
    const fromBottom = earlier ? scroller.scrollHeight - scroller.scrollTop : 0;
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
      // The newest page replaces what it covers; what was paged back to beyond it stays while it
      // joins the page, and is dropped when more came meanwhile than a page holds (refreshTurns).
      const next = refreshTurns(turns, got, PAGE_SIZE);
      canLoadEarlier = next.keptOlder ? canLoadEarlier : got.length === PAGE_SIZE;
      turns = next.turns;
    }
    if (!earlier) adoptSentPictures(got);
    if (!earlier) releaseLostEdit(delta ? removed.includes(replacing ?? -1) : got.length < PAGE_SIZE || replacing !== undefined && replacing >= (oldestId(got) ?? Infinity));
    // A task that ended is no longer being stopped.
    for (const turn of turns) if (turn.task && !isLive(turn.task)) state.stopping.delete(turn.task.id);
    forgetReruns(state, turns);
    settlePending();
    failure = null;
    if (earlier || renderedPage !== pageStamp()) render();
    else { stage.setAttribute("aria-busy", "false"); updateLiveTimes(thread); }
    // The earlier turns come in above the reader, who stays where they were.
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

  /**
   * A member's conversation is never left empty: a member made
   * without its greeting (by a way of making members that did not greet yet) is asked once to write it, and again when its
   * messages were all deleted. Raphael's empty conversation begins its guided tour the same way, once an answer model is chosen
   * to speak with (until then a line above the composer says so). The core starts it only while the owner has written nothing there and no greeting runs (members.greet); it
   * refuses otherwise.
   */
  function greetIfSilent(): void {
    const member = memberId();
    if (!loadedThread || greetAsked.has(member) || canLoadEarlier || searching || !isEmpty() || turns.some(turn => turn.route === "greeting")) return;
    if (member === RAPHAEL_ID && composerBrain?.answerChosen() !== true) return;
    greetAsked.add(member);
    void api.membersGreet(member).then(() => { if (visible && memberId() === member) void load(false); }, () => undefined);
  }

  /** The questions in the history now are no longer waited for: a typed one by its words, a spoken one by any new turn of the voice. */
  function settlePending(): void {
    const current = memberId();
    const sinceSent = (sent: Outgoing): AgentTurn | undefined =>
      sent.member === current
        ? turns.find(
            (turn) =>
              (turn.member_id ?? RAPHAEL_ID) === sent.member &&
              sourceOf(turn) === TYPED &&
              // A turn named by this request is its own whenever it was made: an edit is written with the time of the message it replaces.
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

  /**
   * A question said aloud is being answered: its line shows until its turn comes, a last phase of
   * the dictation says it ended, or `HEARING_MAX_MS` has passed. That last one is a timer of its
   * own, because a core that crashed or restarted sends neither a turn nor a phase, and no history
   * load would come to settle it.
   */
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

  // ---------- asking ----------

  /**
   * Sends what the composer holds as a typed question: it shows at once, and Raphael's answer when it lands. A message
   * taken back to be edited (`replacing`) goes the same way and replaces its message.
   */
  async function send(): Promise<void> {
    // A file still being read is not sent: Enter does nothing until it is in, as the button is not offered (R-ATTACH-04).
    if (attaching || files.some(file => file.pending)) return;
    if (missingFiles.length > 0) { toaster.info(t("chat.reattach")); return; }
    // An app command typed whole (`/usage`) is the app's to run: nothing is sent and no model is asked (R-SLASH-APP-01).
    const command = !files.length && !composerQuote && replacing === undefined ? appCommandOf(input.value) : null;
    if (command) {
      clearTimeout(draftTimer); discardComposerDraft(composerKey);
      input.value = "";
      input.dispatchEvent(new Event("composer-draft-restored"));
      fit();
      runAppCommand(command, (page, argument) => app.go(page, argument));
      return;
    }
    const text = typedQuestion(wholeLinks(input.value), files.length > 0);
    if (text === null) {
      if (input.value.trim() !== "") toaster.info(t("agent.tooLong"));
      return;
    }
    if (pageDraft.pageId && !files.length && !composerQuote && replacing === undefined && answerOwnerPage(thread, pageDraft.pageId, text, () => { void load(false); })) {
      clearTimeout(draftTimer); discardComposerDraft(composerKey);
      input.value = "";
      input.dispatchEvent(new Event("composer-draft-restored"));
      fit();
      return;
    }
    composer.querySelector(".composer-failure")?.remove();
    // A page open in the thread's place stays: the member that answers is told which page it is (before the message goes),
    // and what it says shows under the page while it works.
    const pageTold = pagesHost.sent();
    // Something was said about the page opened from the Library: the exchange is in its conversation, which stays when the page is put away.
    if (libraryReturn && pagesHost.shown()) {
      libraryReturn.spoke = true;
      places?.changed();
    }
    const sending = files;
    const dictation = correctionLearning.snapshot();
    const corrections = correctionLearning.take(input.value);
    const member = memberId();
    const sentConversation = conversationId();
    const requestId = crypto.randomUUID();
    // A correction goes as the message goes, not when its answer ends: the page waits for the whole turn, which can take a
    // member minutes, and the learned pill came long after the owner had moved on. A draft given
    // back after a failure then holds no evidence, so a retry never counts the same correction twice.
    void learnComposerCorrections(corrections);
    const draft: ComposerDraft = { text: input.value, files: sending, missing: [], replacing, quote: composerQuote, dictation: corrections.length ? undefined : dictation, pageId: pageDraft.pageId };
    const resume = draft.replacing !== undefined && editOrigin?.turnId === draft.replacing ? editOrigin.before : undefined;
    rememberDraft(requestId, draft);
    // What the composer held before 編輯 stays the conversation's draft while the edit is on its way: leaving meanwhile loses nothing.
    clearTimeout(draftTimer); keepDraft(composerKey, resume);
    const mine: Outgoing = { key: `out:${++sent}`, requestId, member, conversationId: sentConversation, text, sentAt: Date.now(), files: outgoingFiles(sending), quote: draft.quote };
    // The message an edit replaces comes back to its place as the edit's own bubble, and stays there until the edit has taken its place (lines).
    if (draft.replacing !== undefined) mine.replaces = turns.find(turn => turn.id === draft.replacing);
    outgoing.push(mine);
    files = [];
    replacing = undefined;
    composerQuote = undefined;
    // Drawn while the layout is still clean, so reading the thread's scroll position costs nothing. An edit stands where its
    // message stood, so the reader stays where they are; a message at the end brings the reader to it.
    render(!mine.replaces);
    input.value = "";
    input.dispatchEvent(new Event("composer-draft-restored"));
    drawQuote();
    drawFile();
    fit();
    drawDock();
    askingMember = member;
    try {
      if (pageTold) await pageTold;
      await api.agentAskText(text, wireAttachments(sending), member, { requestId, ...destinationOf(member, sentConversation), ...(draft.replacing !== undefined ? { replaceTurnId: draft.replacing } : {}), ...(draft.quote ? { quote: draft.quote } : {}) });
    } catch (err) {
      if (retracted.has(requestId)) return;
      if (askingMember === member) askingMember = null;
      outgoing = outgoing.filter((item) => item !== mine);
      if (memberId() === member && conversationId() === sentConversation && input.value === "" && !files.length) restoreDraft(draft);
      else restored.set(draftKey(member, sentConversation), draft);
      if (memberId() === member && conversationId() === sentConversation) {
        // Said once: the title names the message, its status says it was not sent, and no sentence repeats either; the
        // words themselves are back in the field below.
        const failed = document.createElement("div"); failed.className = "composer-failure"; failed.setAttribute("role", "alert");
        failed.innerHTML = cardHTML({ title: t("cards.yourMessage"), status: "failed", statusText: t("cards.sendFailed") });
        composer.querySelector(".composer-failure")?.remove(); composer.prepend(failed);
        cardFailure(failed.firstElementChild, () => { failed.remove(); void send(); }, () => failed.remove(), null);
      }
      render();
      return;
    }
    if (retracted.has(requestId)) return;
    if (askingMember === member) askingMember = null;
    // The turn is written by now: the history brings it, and the question waits no more.
    if (memberId() === member && conversationId() === sentConversation) await load(false, true);
    else members.changed();
    outgoing = outgoing.filter((item) => item !== mine);
    render();
    // The edit has taken its message's place: what the composer held before 編輯 comes back, unless something newer is in it.
    if (resume && memberId() === member && conversationId() === sentConversation && input.value === "" && !files.length && replacing === undefined) resumeDraft(resume);
  }

  /** Send takes words or files; the field sizes itself to its text (`.cmp-input` in agent.css). */
  function fit(): void {
    const disabled = !sendable();
    if (sendButton.disabled !== disabled) sendButton.disabled = disabled;
  }

  /**
   * A draft handed to the page: its words in the field in place of what was there, to be sent or
   * changed, never sent by itself. The field has the focus, the caret after the words, once the
   * composer is where it stays (`focusComposer`).
   */
  function putDraft(words: string): void {
    correctionLearning.clear();
    input.value = words;
    fit();
    focusComposer();
  }

  /**
   * The focus in the field, the caret at the end, when the composer is on the page: not while
   * Raphael's YES/NO card stands in its place (the draft waits in the field under it).
   */
  function focusComposer(): void {
    if (!visible || composer.hidden || !composer.isConnected) return;
    // The editor restores its document selection as it takes focus after a draft switch.
    richFieldOf(input)!.view.focus();
    const end = input.value.length;
    if (input.selectionStart !== end || input.selectionEnd !== end) input.setSelectionRange(end, end);
  }

  /**
   * 「＋」 or a paste: files of this PC for the next question, one after the other. One that cannot
   * be taken says why and the rest are still taken, but for too many: the first one over the limit
   * says so and ends it.
   */
  async function attachAll(list: readonly File[]): Promise<void> {
    const epoch = attachmentEpoch;
    // Every chip stands at once; the bytes are read and
    // stored after, one file after the other, and send is offered only once they are in (R-ATTACH-03, R-ATTACH-04).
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

  /** The file's chip, pending, or why it cannot be taken: "stop" for too many, which ends the list. */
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

  /** Reads a pending file's bytes (a large one is stored in chunks) into its chip; one taken away meanwhile is dropped. */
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

  // ---------- the voice ----------

  let listenTimer: ReturnType<typeof setTimeout> | undefined;
  /** Whether the app said it is listening since the voice button last sent the key. */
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
  /** The composer's words, files and quote on their way to the recording that ends: the key's edges wait behind it, in order. */
  let voiceHandOver: Promise<void> | undefined;
  let handedRun = 0;
  /** What the composer held when the voice button was pressed to send: put back if that voice message comes to nothing. */
  let voiceDraft: { draft: ComposerDraft; member: number; conversation: number } | null = null;
  const sendVoice = (edge: "down" | "up", member: number): Promise<void> => {
    const send = (): Promise<void> => voiceConversation === undefined ? (member === RAPHAEL_ID ? api.agentVoice(edge) : api.agentVoice(edge, member)) :
      api.agentVoice(edge, member, voiceConversation);
    return voiceHandOver ? voiceHandOver.then(send) : send();
  };

  /**
   * The press that ends a recording sends the composer with it, as a typed send would: the words, the files and the quote go to
   * the recording before its key does, and the composer is emptied like a sent one (`takeBackVoiceDraft` fills it again if the
   * voice message comes to nothing). Nothing happens when the composer holds nothing or is not the thread being recorded.
   */
  function handOverComposer(member: number): void {
    const conversation = voiceConversation;
    if (!listening || voiceMember !== member || conversation === undefined || handedRun === listeningRun) return;
    if (member !== memberId() || conversation !== conversationId() || missingFiles.length > 0 || replacing !== undefined) return;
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

  /** A voice message that ended with nothing sent gives the composer back what it took, unless it holds something new. */
  function takeBackVoiceDraft(): void {
    const back = voiceDraft;
    voiceDraft = null;
    if (!back) return;
    if (memberId() === back.member && conversationId() === back.conversation && input.value === "" && !files.length && !composerQuote) restoreDraft(back.draft, false);
    else restored.set(draftKey(back.member, back.conversation), back.draft);
  }

  /**
   * The voice button went down: the question key went down (a click is a press and a release).
   * The picture flies at once; if the app does not start listening (it is busy with something
   * else, say), it comes back down.
   */
  let taskStopPressed=false;
  function voiceDown(member = memberId(), conversation = conversationId()): void {
    const here = member === memberId() && conversation === conversationId();
    // Recording clicks release/send audio through the native key path; only Escape cancels it.
    if(here && !(listening && voiceMember === memberId()) && composer.dataset.taskState && composer.dataset.taskState!=="idle"){taskStopPressed=true;void stopComposerTask().catch(error=>toaster.info(describeError(error)));return;}
    if (here && question) return;
    pressedMember = member;
    const starting = !listening;
    if (starting) {
      voiceMember = pressedMember;
      rememberVoiceBoundary(pressedMember, conversation);
      voiceRequested = true;
    }
    if (here && voiceMember === memberId()) voice.up();
    if (starting) {
      listening = false;
      clearTimeout(listenTimer);
      listenTimer = setTimeout(() => {
        if (!listening) voice.down();
      }, LISTEN_WAIT_MS);
    }
    // In toggle mode the press made while recording is the one that ends it (in hold mode, the release is: `voiceUp`).
    if (!starting && app.device().dictation_mode !== "hold") handOverComposer(pressedMember);
    void sendVoice("down", pressedMember).catch((err) => {
      voiceRequested = false;
      voice.down();
      toaster.info(describeError(err));
    });
  }
  const voiceUp = (): void => {
    if(taskStopPressed){taskStopPressed=false;return;}
    if (app.device().dictation_mode === "hold") handOverComposer(pressedMember);
    void sendVoice("up", pressedMember).catch(() => {});
  };

  /** A click on the flyer: in toggle mode, a second press of the key ends the recording. */
  async function endVoice(): Promise<void> {
    if (app.device().dictation_mode === "hold") return; // the release of the button ends it
    handOverComposer(voiceMember);
    try {
      await sendVoice("down", voiceMember);
      await sendVoice("up", voiceMember);
    } catch {
      // the hotkeys are not running: Esc or the overlay ends it
    }
  }

  // ---------- the approval card ----------

  /** `always` is the third answer: YES, and keep allowing (only a question that has the button). */
  async function answer(approved: boolean, always = false, editedDrafts?: MemberDraft[], groups?: GroupDraft[]): Promise<void> {
    if (!question || answering) return;
    if (always && !question.always) return;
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
      cardFailure(thread.querySelector(`[data-permission-card="${CSS.escape(id)}"]`) ?? draftPanel.el.querySelector(".conversation-card") ?? askCard.querySelector(".conversation-card"), () => { if (question?.id === id) void answer(approved, always, editedDrafts, groups); });
    }
  }

  /** The permission cards in the thread are drawn again when the question they wait on comes, goes or is being answered. */
  function redrawCards(): void {
    if (visible && turns.some((turn) => turn.permissions?.length)) drawThread();
  }

  const finder = mountConversationFind({ bar: find, thread, scroll: scroller,
    records: () => turnWindow.before || turnWindow.after ? turns.map(turn => ({ key: `turn:${turn.id}`,
      texts: [turn.question, ...(turn.messages?.length ? turn.messages.filter(message => ["reply", "event"].includes(message.kind)).map(message => messagePlainText(message.text, true, composioAction(turn))) : [messagePlainText(turn.text, true, composioAction(turn))])] })) : undefined,
    reveal: key => { if (turnWindow.focus(key.replace(/^turn:/, ""))) render(); },
    revealWork: id => {
      state.thinkingOpen.set(id, true);
      // Search opens this body in place; acknowledge that state without replacing its marks or face. The body is in the
      // turn's last line: owner messages or exchanges that joined its work break it into several (threadItems).
      const shown = lines().filter(line => line.turnId === id), drawn = thread.querySelectorAll(`.tn[data-id="${id}"]`);
      const line = shown[shown.length - 1], node = drawn[drawn.length - 1];
      if (line && node) drawnHTML.set(node, threadLineIdentity(line.html));
    },
    changed: open => { searching = open; if (open) { pacing.flush(); render(); } }, load: async current => {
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

  function closeSearch(_draw = true): void { finder.close(false); searching = false; }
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

  /** The conversation is gone in the core: the page drops every turn it loaded and shows the empty thread. */
  function forgetTurns(): void {
    pacing.flush();
    turns = [];
    state.stopping.clear();
    forgetReruns(state, turns);
    canLoadEarlier = false;
    newestDrawn = 0;
    if (visible) render();
  }

  // Settings › 資料 emptied the conversation while the page had it loaded (under the panel, or
  // before it was left): a load already under way brings nothing back, and nothing waits to be cleared.
  app.cleared.on("conversation", () => {
    if (memberId() !== RAPHAEL_ID) return;
    loads++;
    pending = false;
    loadingEarlier = false;
    failure = null;
    forgetTurns();
  });

  // ---------- what a turn shows ----------

  /** Opens or closes what a turn did, where it is: the box slides, nothing else is drawn again. */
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


  /**
   * The questions from the background that wait in the open thread (background-mount.ts): the gold
   * card is Raphael's own (its emblem, its 《問。》) in its thread and the member's (their face and
   * name, plain words) in theirs. Called when the thread changes, and it reads the questions again.
   */
  function drawBackgroundQuestions(): void {
    waiting = mountBackgroundQuestions(backgroundSlot, {
      memberId: memberId(),
      asker: () => {
        const member = members.member();
        return { face: faceHTML(member, 22, { cls: "bgq-face" }), name: inRaphael() ? null : member.name };
      },
      changed: () => {
        members.changed();
        if (visible && !scroller.hidden && atBottom()) scroller.scrollTop = scroller.scrollHeight;
      },
    });
  }

  /**
   * Another member's thread: what was loaded goes, and that member's turns are read. The search
   * closes, the composer and the card become that thread's, and nothing of the last thread moves in.
   */
  function switchThread(): void {
    stopReplySpeech(el);
    turnWindow.reset(); openingWindowTarget = undefined; renderedTurns.clear(); renderedThread = [];
    unreadFrom = unreadFromIn(members.member(), conversationId());
    unreadCaptured = true;
    openingThread = true;
    openedAt = Date.now();
    if (composerKey !== "deleted") saveComposerDraft();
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
    turns = [];
    hadTurns = false;
    canLoadEarlier = false;
    loadingEarlier = false;
    pending = false;
    failure = null;
    newestDrawn = 0;
    drewOnce = false;
    details.clear();
    if (searching) closeSearch(false);
    thread.replaceChildren();
    if (voice.isUp) voice.drop();
    input.value = "";
    correctionLearning.clear();
    files = [];
    missingFiles = [];
    replacing = undefined;
    composerQuote = undefined;
    drawQuote();
    loadComposerDraft();
    drawFile();
    fit();
    drawComposer();
    drawFaces();
    // the card of another thread's question goes, and this thread's comes
    delete askCard.dataset.id;
    // The thread is asked for first: the core answers in order, and the rest of the page can wait for it. A page that is not on screen reads it, and the rest, as it shows (show()).
    render();
    if (listening && voiceMember === memberId() && !question) drawComposerTask();
    if (visible) {
      const generation = loads + 1;
      const loading = load(false);
      // The first history read can hide the dock. A hidden editor cannot take the browser selection.
      const focusWhileHidden = dock.hidden ? document.activeElement : null;
      if (!dock.hidden) focusComposer();
      void loading.then(() => {
        if (generation !== loads || !visible || scroller.hidden) return;
        if (!thread.querySelector(".is-search-target")) finishOpening();
        if (focusWhileHidden && document.activeElement === focusWhileHidden && !members.settings.isOpen() && !roomPane.active) focusComposer();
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

  /** A line changed in place by the reader is drawn from new data next time, so it is not kept as it was. */
  function rememberLine(control: HTMLElement): void {
    const line = control.closest<HTMLElement>("[data-key]");
    if (line) drawnHTML.delete(line);
  }

  async function rerun(button: HTMLElement): Promise<void> {
    await rerunTask(Number(button.dataset.task));
  }

  async function rerunTask(taskId: number): Promise<void> {
    const asked = requestRerun(state, taskId, api.workerRerun);
    render(); // the button is off
    const outcome = await asked;
    if (outcome.error !== undefined) toaster.info(describeError(outcome.error));
    if (visible) void load(false);
  }

  async function stop(button: HTMLElement): Promise<void> {
    const taskId = Number(button.dataset.task);
    const asked = requestStop(state, taskId, api.workerCancel);
    render(); // the button says it is stopping
    const outcome = await asked;
    if (outcome.error !== undefined) toaster.info(describeError(outcome.error));
    if (visible) void load(false);
  }

  function messageSource(control: HTMLElement): { turn: AgentTurn; key: string; text: string; markdown: boolean; picture?: TurnAttachment; video?: TurnAttachment } | null {
    const id = Number(control.closest<HTMLElement>(".tn[data-id]")?.dataset.id);
    // What the owner reads there: an earlier version of an edited message when they chose one (Copy copies its words).
    const live = turns.find(item => item.id === id), turn = live && shownTurn(live);
    const key = control.closest<HTMLElement>("[data-message]")?.dataset.message;
    if (!turn || !key) return null;
    if (key === "question") return { turn, key, text: turn.question, markdown: false };
    const message = turn.messages?.find(item => String(item.seq) === key);
    if (key !== "reply" && !message) return null;
    if (message?.kind === "media") {
      // A picture the member sent is quoted as a link to its stored file, and copied as the picture itself (R-UI-156).
      const picture = mediaPicture(message.text);
      if (picture) return { turn, key, text: pictureQuote(picture), markdown: false, picture };
      // A video is quoted the same way; it has no Copy (R-MEDIA-02).
      const video = mediaVideo(message.text);
      if (video) return { turn, key, text: pictureQuote(video), markdown: false, video };
      const media = parseMediaPayload(message.text);
      return { turn, key, text: media ? [media.title, media.description, media.url].filter(Boolean).join("\n") : message.text, markdown: false };
    }
    const markdown = key === "reply" || message?.kind === "reply";
    // Copy and quote take the words as the thread shows them, without Raphael's 《prefix。…》.
    const replies = turnMessageOrder(turn).filter(item => item.kind === "reply");
    const text = message?.kind === "reply" ? plainReplies(replies.map(item => item.text))[replies.indexOf(message)] : plainReplies([message?.text ?? turn.text])[0];
    return { turn, key, text, markdown };
  }

  async function copyMessage(control: HTMLElement): Promise<void> {
    const source = messageSource(control);
    const pending = outgoing.find(item => item.requestId === control.closest<HTMLElement>("[data-session]")?.dataset.session);
    if (!source && !pending) return;
    const picture = source?.picture;
    try { await copyButton(control, picture ? () => copyStoredPicture(picture.id ?? "", picture.name) : source ? messagePlainText(source.text, source.markdown) : pending!.text); }
    catch (err) { toaster.info(describeError(err)); }
  }

  function replyMessage(control: HTMLElement): void {
    const source = messageSource(control);
    const pending = outgoing.find(item => item.requestId === control.closest<HTMLElement>("[data-session]")?.dataset.session);
    if (!source && !pending) return;
    composerQuote = { text: source ? messagePlainText(source.text, source.markdown) : pending!.text,
      author: !source || source.key === "question" ? t("chat.you") : members.nameOf(source.turn.member_id ?? memberId()) };
    drawQuote(); focusComposer();
  }

  /**
   * The ⋯ of a message and a right click on it open one menu: beside the bubble only react, reply and ⋯
   * show, so everything else is here. A colleague's message has its reactions above Reply, Copy, its work and Regenerate
   * on the latest answer; the owner's has Reply, Copy and Edit or Cancel; a message still being sent has Copy and Cancel.
   */
  function messageMenu(control: HTMLElement): void {
    const source = messageSource(control);
    const pending = !source && outgoing.some(item => item.requestId === control.closest<HTMLElement>("[data-session]")?.dataset.session);
    if (!source && !pending) return;
    const owner = !source || source.key === "question";
    const message = control.closest<HTMLElement>(".chat-message");
    const items: Parameters<typeof openActions>[1][number][] = [];
    // A right click on a picture or a file in the message copies that one (the picture as an image, the file as a file).
    const pointedFile = contextMenuTarget()?.closest<HTMLElement>(".attachment-picture[data-attachment], .attachment-file[data-act=\"attachment-open\"][data-id]");
    const pointedId = pointedFile && message?.contains(pointedFile) ? (pointedFile.dataset.attachment ?? pointedFile.dataset.id ?? "") : "";
    const pointedPicture = !!pointedId && pointedFile!.classList.contains("attachment-picture");
    // The name it was sent with, as shown: a file's line, a picture's own alt.
    const pointedName = (pointedFile?.querySelector(".me-file-t")?.textContent ?? pointedFile?.querySelector("img")?.getAttribute("alt")) || undefined;
    // A picture the member sent is the message itself: its own Copy below copies it, so it is not offered twice.
    if (pointedId && !(pointedPicture && source?.picture)) items.push({ id: "copy-attachment", label: t(pointedPicture ? "chat.copyImage" : "chat.copyFile"), icon: "copy" });
    if (source) items.push({ id: "reply", label: t("chat.reply"), icon: "reply" });
    if (!source?.video) items.push({ id: "copy", label: t(source?.picture ? "chat.copyImage" : "chat.copy"), icon: "copy" });
    // No 「查看過程」: how a reply was worked out is not shown.
    // A greeting that came through stays: only a failed one is written again (its rerun button), never a second.
    if (source && !owner && control.dataset.regenerate === "true" && look().regenerateTurnId === source.turn.id && source.turn.route !== "greeting") items.push({ id: "regenerate", label: t("chat.regenerate"), icon: "refresh" });
    const ownerAct = pending ? "cancel" : control.dataset.ownerAct;
    // 編輯 only on the owner's last message, decided now by the one rule (`ownerEditOf`, R-UI-163); 取消 while its work goes on.
    if (source && ownerAct && owner && ownerEditFor(source.turn) !== null) items.push({ id: "edit", label: t("chat.edit"), icon: "pencil" });
    if (ownerAct === "cancel") items.push({ id: "cancel", label: t("common.cancel"), icon: "x" });
    const reactions = source && !owner && message?.querySelector('[data-act="react-message"]') ? ownReaction(source.turn.reactions?.[source.key]) : null;
    openActions(control, items, pick => {
      if (pick === "copy-attachment") {
        const copied = pointedPicture ? copyStoredPicture(pointedId, pointedName) : api.copyAttachment(pointedId, pointedName);
        void copied.catch(error => toaster.info(describeError(error)));
      } else if (pick === "regenerate") void regenerate(control);
      else if (pick === "reply") replyMessage(control);
      else if (pick === "edit") void editMessage(control);
      else if (pick === "cancel") void cancelMessage(control);
      else void copyMessage(message?.querySelector<HTMLElement>('[data-act="copy-message"]') ?? control);
    }, reactions && source ? { html: menuReactionsHTML(reactions), onPick: lead => {
      const react = (emoji: string): void => {
        const scope = { member_id: source.turn.member_id ?? 0, conversation_id: source.turn.conversation_id, turn_id: source.turn.id };
        void api.core("agent.react", { ...scope, message_key: source.key, emoji, active: !reactions.includes(emoji) })
          .then(() => { if (visible) void load(false); }).catch(err => toaster.info(describeError(err)));
      };
      if (lead === MORE_EMOJI) openEmojiPicker(control, reactions, react);
      else react(lead);
    } } : undefined);
  }

  async function regenerate(control: HTMLElement): Promise<void> {
    const source = messageSource(control);
    const latest = look().regenerateTurnId;
    if (!source || latest === undefined || latest !== source.turn.id && !(source.turn.status === "error" && control.classList.contains("rerun"))) return;
    await regenerateTurn(source.turn);
  }

  /**
   * Answers a message again where it stands: the reply's own 重新產生, and what a finished sign-in does once (cli-signin.ts). The message
   * takes its own place as an edit does (`replaceTurnId`), so the thread keeps one message, and an answer it had stays as its version
   * (‹ ›). Its files go as the stored copies they are: nothing is read or stored again, and its pictures draw at once.
   */
  async function regenerateTurn(turn: AgentTurn): Promise<void> {
    const member = memberId();
    // A greeting has no question to send again: the core writes it again with the member's own model.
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

  // ---------- input ----------

  function rememberDraft(id: string, draft: ComposerDraft): void {
    drafts.set(id, draft);
    const bytes = (): number => [...drafts.values()].reduce((sum, item) => sum + item.files.reduce((size, file) => size + file.data.length, 0), 0);
    while (drafts.size > 1 && (drafts.size > 20 || bytes() > 64 * 1024 * 1024)) drafts.delete(drafts.keys().next().value!);
  }

  /** A message as it was sent, for the composer or to send again; `asStored` takes every file as its stored copy, by id, without its bytes. */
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
          // Old metadata or a missing stored copy needs an explicit replacement from the owner.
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
    attachmentEpoch++;
    files = [...draft.files];
    missingFiles = draft.missing.map(file => ({ ...file }));
    replacing = draft.replacing;
    if (replacing !== undefined) bindNavLayer(input, () => cancelGesture().pressTarget(composerEditTarget()), {
      active: () => composerEditTarget() !== null,
    });
    composerQuote = draft.quote;
    drawQuote();
    drawFile(); fit(); if (focus) focusComposer();
  }

  /**
   * 編輯 takes the owner's message back into the composer: its words, its files (by their stored copies, as chips) and its
   * quote, the composer marked as replacing that turn. The message's bubble is not drawn while the composer holds it (`render`), and sending
   * replaces the turn (`send`). Giving the edit up (`abandonEdit`) draws the message again, as it was.
   */
  async function editMessage(control: HTMLElement): Promise<void> {
    const source = messageSource(control);
    if (!source || source.key !== "question") return;
    // The rule decides again now, as the ⋯ offered it (R-UI-163): none for a message that is not the owner's last, the message's own
    // bubble for one its member answered, the composer for one it has not answered yet.
    const how = ownerEditFor(source.turn);
    if (how === null) return;
    if (how === "bubble") { await editInBubble(source.turn); return; }
    if (replacing === source.turn.id) { focusComposer(); return; }
    // A file still being read would be dropped when the composer is given the message: it is in the composer first.
    if (attaching) await attachQueue;
    const member = memberId(), epoch = attachmentEpoch, key = draftKey(), typed = input.value, held = files.length;
    const draft = await draftFor(source.turn);
    // Words typed or a file added while the message's files were read are newer than the click: the composer keeps them.
    if (memberId() !== member || attachmentEpoch !== epoch || draftKey() !== key || input.value !== typed || files.length !== held) return;
    // What the composer held before the edit comes back once the edit is sent or given up; it is never lost under it. Another edit
    // taken up in its place keeps what was written in the first one, if it was changed, as one more thing that comes back.
    const before = replacing !== undefined
      ? editUntouched() ? editOrigin?.before : mergeDrafts(editOrigin?.before, heldDraft())
      : heldDraft();
    const taken: ComposerDraft = { ...draft, files: [...draft.files], missing: draft.missing.map(file => ({ ...file })), replacing: source.turn.id };
    editOrigin = { turnId: source.turn.id, draft: taken, before };
    restoreDraft(taken);
    render();
  }

  /** What the composer holds as a draft, or nothing when it holds none: its words, files and quote (never a mark that it replaces a message). */
  function heldDraft(): ComposerDraft | undefined {
    if (!input.value && !files.length && !missingFiles.length && !composerQuote) return undefined;
    return { text: input.value, files: files.filter(file => !file.pending), missing: missingFiles.map(file => ({ ...file })), quote: composerQuote, dictation: correctionLearning.snapshot(), pageId: pageDraft.pageId };
  }

  /** Two drafts as one, the first's words before the second's. */
  function mergeDrafts(first: ComposerDraft | undefined, second: ComposerDraft | undefined): ComposerDraft | undefined {
    if (!first || !second) return first ?? second;
    return {
      text: [first.text, second.text].filter(Boolean).join("\n\n"), files: [...first.files, ...second.files], missing: [...first.missing, ...second.missing],
      quote: first.quote ?? second.quote, dictation: first.dictation, pageId: first.pageId,
    };
  }

  /**
   * Words and files that come back to the owner's composer from elsewhere (a message stopped, cancelled or returned from the queue). The
   * composer that holds an edit keeps it as it is, and they wait with what it held before 編輯, to come back with it; any other
   * composer takes them after what it holds.
   */
  function giveBack(draft: ComposerDraft): void {
    if (replacing !== undefined) {
      if (editOrigin?.turnId === replacing) editOrigin = { ...editOrigin, before: mergeDrafts(editOrigin.before, draft) };
      return;
    }
    restoreDraft(mergeDrafts(heldDraft(), draft)!);
  }

  /**
   * The message the composer holds for editing is no longer in the conversation (`gone` says the read covered it): the core would refuse
   * to replace it, and nothing on the page shows what the composer would replace. The words stay as an ordinary draft after what the
   * composer held before 編輯, and send as a new message.
   */
  function releaseLostEdit(gone: boolean): void {
    if (replacing === undefined || !gone || turns.some(turn => turn.id === replacing)) return;
    const before = editOrigin?.turnId === replacing ? editOrigin.before : undefined;
    const held = heldDraft();
    replacing = undefined; editOrigin = null;
    restoreDraft(mergeDrafts(before, held) ?? { text: "", files: [], missing: [] }, false);
    saveComposerDraft();
  }

  /** Puts back what the composer held before an edit, and keeps it as the conversation's draft again. */
  function resumeDraft(before: ComposerDraft | undefined): void {
    if (!before) return;
    restoreDraft(before);
    saveComposerDraft();
  }

  /** Whether the composer still holds exactly what 編輯 gave it: the words, the files and the quote of the message. */
  function editUntouched(): boolean {
    const origin = editOrigin && editOrigin.turnId === replacing ? editOrigin.draft : null;
    return origin !== null && input.value === origin.text && files.length === origin.files.length && files.every(file => origin.files.includes(file))
      && missingFiles.length === origin.missing.length && JSON.stringify(composerQuote ?? null) === JSON.stringify(origin.quote ?? null);
  }

  /** Gives the edit up: the message is drawn again, unchanged, and the composer holds what it held before 編輯. Nothing was sent. */
  function abandonEdit(): void {
    if (replacing === undefined) return;
    const before = editOrigin?.turnId === replacing ? editOrigin.before : undefined;
    clearTimeout(draftTimer); discardComposerDraft(composerKey);
    correctionLearning.clear();
    attachmentEpoch++;
    input.value = ""; files = []; missingFiles = []; replacing = undefined; composerQuote = undefined; editOrigin = null;
    input.dispatchEvent(new Event("composer-draft-restored"));
    drawQuote(); drawFile(); fit();
    render();
    focusComposer();
    resumeDraft(before);
  }

  /** Whether the editor's 送出 has something to send: the composer's rule, with every file of the original there. */
  const editSendable = (text: string, draft: ComposerDraft): boolean => draft.missing.length === 0 && typedQuestion(text, draft.files.length > 0) !== null;

  /**
   * 編輯 on a message its member already answered (R-UI-163): the message's own bubble becomes the editor, where it stands, with its
   * words, its files and its quote; the composer is not touched. Sending it keeps the first exchange as a version of the message.
   */
  async function editInBubble(turn: AgentTurn): Promise<void> {
    if (state.bubbleEditing?.turnId === turn.id) { focusEditor(); return; }
    const member = memberId(), key = draftKey();
    const draft = await draftFor(turn);
    if (memberId() !== member || draftKey() !== key || !turns.some(item => item.id === turn.id)) return;
    openEditor(turn.id, draft);
  }

  /** The owner's message turns into an editor where it stands; the newest version is the one edited. */
  function openEditor(turnId: number, draft: ComposerDraft): void {
    const carried: ComposerDraft = { ...draft, files: [...draft.files], missing: draft.missing.map(file => ({ ...file })), replacing: turnId };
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

  /** The focus in the editor, the caret at the end of its words, and the editor in view. */
  function focusEditor(): void {
    const field = thread.querySelector<HTMLTextAreaElement>("[data-edit-input]");
    if (!field) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
    field.closest("[data-msg-editor]")?.scrollIntoView({ block: "nearest" });
  }

  /**
   * Sends the words of the editor in the bubble as the message's new version: the same call as the composer's edit (`replaceTurnId`,
   * the same files and quote), and the core keeps the first exchange as version 1. The edit stands in the message's place while it
   * is on its way; a send that fails opens the editor again with the words as they were typed.
   */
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
    const draft: ComposerDraft = { ...held.draft, text: editing.text, missing: [], replacing: editing.turnId };
    rememberDraft(requestId, draft);
    const mine: Outgoing = { key: `out:${++sent}`, requestId, member, conversationId: sentConversation, text, sentAt: Date.now(), quote: draft.quote,
      files: outgoingFiles(sending), replaces: turns.find(turn => turn.id === editing.turnId) };
    outgoing.push(mine);
    closeEditor(false);
    // The edit stands where its message stood: the reader stays where they are.
    render();
    askingMember = member;
    try {
      await api.agentAskText(text, wireAttachments(sending), member, { requestId, ...destinationOf(member, sentConversation), replaceTurnId: editing.turnId, ...(draft.quote ? { quote: draft.quote } : {}) });
    } catch (err) {
      if (retracted.has(requestId)) return;
      if (askingMember === member) askingMember = null;
      outgoing = outgoing.filter(item => item !== mine);
      toaster.info(describeError(err));
      // Its place is back, open again with the words as they were typed.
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

  /**
   * ‹ or › under an edited message's bubble (R-UI-163): the version before or after it, the message and what its member answered it
   * with, for the owner to read. An earlier version is read from the core once; the newest is the history's own turn. What the member
   * reads is never changed by it. The pressed button keeps the focus (the other one when it reached an end).
   */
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

  /** Whether the work the composer's slot stands for is the one of the message the composer holds for editing (its member still thinking). */
  function editHoldsTask(): boolean {
    const edited = replacing !== undefined ? turns.find(turn => turn.id === replacing) : undefined, task = edited && composerTask();
    return !!task && (task.key === `request:${edited.session_id}` || (edited.task !== undefined && edited.task !== null && task.key === `task:${edited.task.id}`));
  }

  /** The displayed slot and its action always refer to the same reply in this conversation. */
  function composerTask() {
    const member = memberId();
    // Speaking: the button ends the recording and sends it, so it is not Stop (that comes once something has been sent); Esc cancels.
    if(listening&&voiceMember===member)return {key:`listening:${listeningRun}`,state:"recording" as const,stop:()=>api.cancelSession()};
    const turn = newestMatch(own(), turn => turn.status === "running" || turn.status === "confirm" || isLive(turn.task) || turn.task?.state === "waiting");
    const task = turn?.task;
    if (task && (isLive(task) || task.state === "waiting")) return { key: `task:${task.id}`, state: "running" as const, stop: async () => {
      const result = turn?.session_id ? await api.agentStop(turn.session_id, member) : undefined;
      await api.workerCancel(task.id);
      return result;
    } };
    if (turn?.session_id) return { key: `request:${turn.session_id}`, state: "running" as const, stop: () => api.agentStop(turn.session_id!, member) };
    const sent = outgoing.find(belongs);
    if (sent) return { key: `request:${sent.requestId}`, state: "ack" as const, stop: () => api.agentStop(sent.requestId, member) };
    // Before agent.turn exists, the native controller alone owns transcription/routing and its session.
    if (hearingBelongs()) return { key: `voice:${hearing!.since}`, state: "ack" as const, stop: () => api.cancelSession() };
    return null;
  }

  function drawComposerTask(): void {
    const task = composerTask();
    if (!task) patchHTML(voiceButton, avatarHTML({ size: 32, avatar: null }));
    voiceButton.setAttribute("aria-label", t("agent.voice"));
    // A conversation still being read only leaves the button unavailable: no line under the composer moves it about.
    voiceButton.disabled = !task && conversationId() === undefined;
    if (task) { if (!listening || voiceMember !== memberId()) voice.drop(); voiceButton.classList.remove("vm-away"); }
    drawTaskSlot(composer, task ? question ? "waiting" : task.state : "idle", task !== null && stoppingComposerTasks.has(task.key));
    watchStop();
  }

  /**
   * Stop is the page's claim that something is in progress, and the page only knows what its last read said. A turn the core
   * ended while no event reached the page (a core that restarted and swept its rows, a window that was hidden, a dropped
   * message) would keep Stop on for ever, since nothing reads again. So while Stop shows, the live turns are read now and then; once it does not, nothing is (R-PUMP-03).
   */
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

  async function stopComposerTask(): Promise<void> {
    const task = composerTask();
    if (!task || stoppingComposerTasks.has(task.key)) return;
    stoppingComposerTasks.add(task.key);
    drawComposerTask();
    const member = memberId(), conversation = conversationId();
    try {
      const result = await task.stop() as { returned?: {session_id: string; text: string; attachments?: TurnAttachment[]; quote?: MessageQuote}[] } | undefined;
      if (result?.returned?.length) {
        const returned: ComposerDraft[] = [];
        for (const item of result.returned) returned.push(await draftFor({session_id: item.session_id, question: item.text, attachments: item.attachments, quote: item.quote}));
        const current = member === memberId() && conversation === conversationId();
        const before = current ? {text: input.value, files, missing: missingFiles, quote: composerQuote} : restored.get(draftKey(member, conversation)) ?? {text: "", files: [], missing: []};
        const combined: ComposerDraft = {text: [before.text, ...returned.map(draft => draft.text)].filter(Boolean).join("\n\n"), files: [...before.files, ...returned.flatMap(draft => draft.files)], missing: [...before.missing, ...returned.flatMap(draft => draft.missing)], quote: before.quote ?? returned.find(draft => draft.quote)?.quote};
        const sessions = new Set(result.returned.map(item => item.session_id));
        outgoing = outgoing.filter(item => !sessions.has(item.requestId));
        turns = turns.filter(item => !sessions.has(item.session_id ?? ""));
        if (!current) restored.set(draftKey(member, conversation), combined);
        else if (replacing !== undefined) giveBack({ text: returned.map(draft => draft.text).filter(Boolean).join("\n\n"), files: returned.flatMap(draft => draft.files), missing: returned.flatMap(draft => draft.missing), quote: returned.find(draft => draft.quote)?.quote });
        else restoreDraft(combined);
      }
    }
    finally { stoppingComposerTasks.delete(task.key); drawComposerTask(); }
    if (visible) void load(false);
  }

  /** 取消 in the ⋯ of a message the owner chose to take back (one on its way or waiting its turn); Stop is `stopComposerTask`. */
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
      await api.agentRetract(session, member, turn?.id);
      const draft = await draftFor(pending ? { session_id: session, question: pending.text, attachments: pending.files, quote: pending.quote } : turn!);
      retracted.add(session);
      outgoing = outgoing.filter(item => item.requestId !== session);
      turns = turns.filter(item => item.session_id !== session && item.id !== turn?.id);
      if (questionOwner === member && (turn?.status === "confirm" || pending)) setQuestion(null);
      if (askingMember === member) askingMember = null;
      if (memberId() === member && conversationId() === sentConversation) { render(); giveBack(draft); }
      else restored.set(draftKey(member, sentConversation), mergeDrafts(restored.get(draftKey(member, sentConversation)), draft)!);
      members.changed();
    } catch (err) { toaster.info(describeError(err)); }
    finally { retracting.delete(session); }
  }

  /** 「立即送出」 on a queued bubble: the core ends the work in progress and starts this message; the thread then follows the turns. */
  async function sendNow(control: HTMLElement): Promise<void> {
    const turn = messageSource(control)?.turn;
    if (!turn?.session_id || turn.status !== "queued" || sendingNow.has(turn.id)) return;
    const member = memberId();
    sendingNow.add(turn.id);
    try {
      await api.agentSendNow(turn.session_id, member, turn.id);
      if (visible && memberId() === member) await load(false); else members.changed();
    } catch (err) { toaster.info(describeError(err)); }
    finally { sendingNow.delete(turn.id); }
  }

  /** Connect or Cancel on a connector card. The core answers at once and tells each new state (`AgentTurn`). */
  async function cardAction(act: HTMLElement): Promise<void> {
    const id = act.dataset.card ?? "";
    (act as HTMLButtonElement).disabled = true;
    try {
      if (act.dataset.act === "card-cancel") await api.cardCancel(id);
      else {
        const result = await api.cardConnect(id);
        // Not started while the card still waits: another card's sign-in holds the browser.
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

  /** Focus the credential form already mounted in its originating conversation card. */
  async function cardSetup(act: HTMLElement): Promise<void> {
    act.closest("[data-connector]")?.querySelector<HTMLInputElement>("[data-setup-field]")?.focus();
  }

  mountInlineConnectionSetup(thread, async (id, fields) => {
    const result = await api.cardConnect(id, fields);
    return { connected: result.started || !["pending", "failed", "cancelled"].includes(result.card.state), error: result.card.error ?? undefined };
  });

  /**
   * Save the key typed into a secret card. It is read from the field here, the field is emptied before the
   * call, and the key goes to the core's vault through `integrations.card_save` and to nothing else. The
   * card's new states come back as `AgentTurn`.
   */
  async function secretSave(act: HTMLElement): Promise<void> {
    const field = act.closest<HTMLElement>(".secret-card")?.querySelector<HTMLInputElement>("input[data-secret-input]");
    if (!field || !field.value.trim()) return;
    const username = act.closest<HTMLElement>(".secret-card")?.querySelector<HTMLInputElement>("[data-login-user]");
    const value = username ? JSON.stringify({ username: username.value, password: field.value }) : field.value;
    if (username) username.value = "";
    field.value = "";
    field.disabled = true;
    (act as HTMLButtonElement).disabled = true;
    try {
      await api.cardSave(act.dataset.card ?? "", value);
    } catch (err) {
      cardFailure(act.closest(".conversation-card"), () => { field.focus(); });
    } finally {
      field.disabled = false;
    }
  }

  /** Try again, 我完成了 or 停止 on a card: the core answers at once and tells each new state (`AgentTurn`). */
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

  /**
   * 拒絕, 一律允許 or 允許一次 on a permission card. The question of an `ask` card is the one the window holds, answered as
   * the gold card answers it (the shell passes the answer on); a `run` card (a task that went on after the computer was
   * given back) has its own door in the core, and gives the digest of the action it shows.
   */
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
  // The words of an editor in a bubble are kept where a redraw can find them; 送出 follows the composer's rule, and Enter sends
  // with the composer's own newline rule (Shift+Enter, never while an input method composes).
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
    const act = (e.target as Element).closest<HTMLElement>("[data-act]");
    if (!act || (act as HTMLButtonElement).disabled) return;
    switch (act.dataset.act) {
      case "open-calendar-event":
        if (/^\d{4}-\d{2}-\d{2}$/.test(act.dataset.date ?? "")) app.go("automations", `calendar:${act.dataset.date}:own%3A${act.dataset.event}` as import("../types").CalendarEventFocus);
        break;
      case "open-routine":
        void Promise.all([api.routinesList(Number(act.dataset.routineMember ?? memberId())), api.membersList()]).then(([routines, team]) => {
          const routine = routines.routines.find(r => r.id === Number(act.dataset.routine));
          // To read: its member changes it in the conversation.
          if (routine) openRoutineView(routine, team.members);
          else toaster.info(t("members.profile.noRoutines"));
        }).catch(error => toaster.info(describeError(error)));
        break;
      case "search":
      case "search-close":
        break;
      // One choice, 建立副本 with a line saying what follows (a file saved, or a publish request prepared on GitHub; never a link), and only that asks the member to package itself.
      case "share-member": {
        const member = memberId();
        // Its mark is the member itself, twice: the copy that is about to be made.
        // A drawing, not the member at work: it takes no presence, so it never moves with what the member does.
        // Each is drawn at a whole size of its own (a scaled slime lands on a fraction of a pixel and blurs, R-UI-63).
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
        // What this member sent colleagues, and what colleagues said to it (its exchange turns), are one conversation.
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
        const src = attachmentMedia.source(act);
        if (src) openLightbox(act, src);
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
        if (!Number.isSafeInteger(turnId) || !["claude", "codex", "gemini"].includes(cli)) break;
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
      case "computer-suggestion-switch":
      case "computer-suggestion-setup":
      case "computer-suggestion-dismiss":
        chatCardAction(act, () => { app.go("agent", "raphael"); askInChat(RAPHAEL_ID, "setup-docker"); });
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

  /** Send pressed while this thread is being recorded (toggle mode) ends the recording with the composer, as the voice button's own press does. */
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
      // Escape twice is the Stop button: the core decides whether anything of the reply was shown (R-CHAT-STOP-02). It never takes the
      // message back on its own, which once removed a message its member had already answered.
      cancel: () => { void (listening ? api.cancelSession() : stopComposerTask()).catch(error => toaster.info(describeError(error))); },
    } : null;
  });
  // Escape in the composer that holds a message taken back for editing gives the edit up: at once while the composer still holds what 編輯
  // gave it, and as the app's other cancels (a task's Stop) once it changed: the first press arms the slot's cancel, the second within 1.5 s
  // gives it up. A task that works (or a recording) keeps its own Escape; this one is for the composer when nothing else is, or when
  // the work is the edited message's own (its member still thinking about it, R-UI-163): the edit is what the owner is doing then.
  const composerEditTarget = () => visible && !roomPane.active && replacing !== undefined && (composerTask() === null || editHoldsTask()) ? {
      key: `edit:${replacing}`, immediate: editUntouched(), button: voiceButton, hint: t("common.cancelAgain"),
      cancel: abandonEdit,
    } : null;
  cancelGesture().register(() => document.activeElement === input ? composerEditTarget() : null);
  // Escape in the editor of a bubble leaves it: at once while its words are the original's, and as the app's other cancels once they
  // changed (the first press arms 取消, the second within 1.5 s leaves). It comes before the composer's while the focus is in it.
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
  bindComposerHistory(input, () => api.agentSent());
  picker.addEventListener("change", () => {
    const chosen = Array.from(picker.files ?? []);
    if (chosen.length > 0) void attachAll(chosen);
  });
  bindFilePaste(input, pasted => { void attachAll(pasted); }, fit, () => files.map(file => file.name));

  // The voice button records while held. Capture the destination on press, before navigation can change it.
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
    // A browser click follows pointerup even after a hold. Keyboard/assistive clicks stay usable.
    if (e.detail > 0 && suppressVoiceClick) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, { capture: true });
  // A key held on the button is let go wherever the focus is by then: the release is heard on the
  // whole page, for the key that pressed it, once; a window that loses the focus lets it go too.
  // (The button stays where it is while the picture is up, but the focus may still move: the
  // approval card can take the composer's place.)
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
  window.addEventListener("blur", () => {
    releasePointer();
    if (heldKey !== null) releaseKey();
  });

  /**
   * A page of the Library opens as the page itself (R-PAGE-08):
   * the details panel folds, the page's view stands at once and the page takes its place when its card is drawn in the
   * thread (its turn is read quietly, in its own conversation if that is another). The card is still the page's one home
   * (its frame, revisions and what the member is told it is called), so what stands behind the view is the thread, hidden.
   * Putting the page away puts back what the press found: the panel on its Library tab, the conversation, and the thread where it was.
   */
  let libraryReturn: { member: number; conversation: number | undefined; bottom: boolean; top: number; window: ReturnType<typeof turnWindow.snapshot>; spoke: boolean } | null = null;
  async function openLibraryPage(page: { id: string; title: string; conversation?: number; turn: number }): Promise<void> {
    const back = { member: memberId(), conversation: conversationId(), bottom: atBottom(), top: scroller.scrollTop, window: turnWindow.snapshot(), spoke: false };
    libraryReturn = back;
    const opened = pagesHost.show(page.id, page.title, () => leaveLibraryPage(back));
    const conversation = page.conversation ?? back.conversation;
    try {
      if (conversation !== undefined && conversation !== back.conversation) openConversation(back.member, conversation, page.turn, true);
      else if (!thread.querySelector(`.tn[data-id="${page.turn}"]`)) await revealTurn(page.turn);
    } catch (error) {
      // The turn could not be read: nothing is left open, and everything the press found is put back.
      pagesHost.close();
      toaster.info(describeError(error));
      return;
    }
    await opened;
  }
  function leaveLibraryPage(back: NonNullable<typeof libraryReturn>): void {
    if (libraryReturn === back) libraryReturn = null;
    // The owner went to another member meanwhile: nothing here is theirs to put back.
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
      [messagePlainText(turn.question), ...plainReplies((turn.messages ?? []).filter(message => message.kind === "reply").map(message => message.text)).map(text => messagePlainText(text, true, composioAction(turn))), messagePlainText(turn.text, true, composioAction(turn)),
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
    // A restarted core ended what the last run left (turns expired, tasks interrupted) and told the page only that it is ready:
    // the live turns are read again (R-PUMP-03).
    if (event.type === "CoreReady") {
      for (const member of conversationCache.keys()) conversationsDirty.add(member);
      staleHistory.set(memberId(), (staleHistory.get(memberId()) ?? 0) + 1);
      scheduleRefresh();
    }
    if (event.type === "ConversationsChanged") { conversationsDirty.add(event.member_id); staleHistory.set(event.member_id, (staleHistory.get(event.member_id) ?? 0) + 1); conversationChange(event.member_id); }
    if (event.type === "AgentTurn") { conversationsDirty.add(event.member_id ?? RAPHAEL_ID); conversationChange(event.member_id ?? RAPHAEL_ID); if (voiceDraft?.member === (event.member_id ?? RAPHAEL_ID)) voiceDraft = null; }
    if (event.type === "QuotaChanged") void readQuotas();
    if (event.type === "BrainsChanged") void readSignin();
    if (event.type === "MembersChanged") slashMenu.invalidate();
    if (wantsRefresh(event)) {
      // a turn of another thread changes only that member's row
      if (event.type === "WorkerChanged") {
        for (const turn of turns) if (turn.task?.id === event.task_id || turn.handoffs?.some(handoff => handoff.task_id === event.task_id)) dirtyTurnIds.add(turn.id);
        const loaded=hasWorkerTask(turns,event.task_id);
        if (!loaded && visible && !roomPane.active && renderedPage!==pageStamp()) render();
        scheduleRefresh(loaded ? 0 : 1000+REFRESH_DELAY_MS);
      }
      else if (event.type === "AgentTurn" && (event.member_id ?? RAPHAEL_ID) === memberId()) { desktop.refreshStatus(); dirtyTurnIds.add(event.turn_id); scheduleRefresh(); }
      // Loaded running work changes history; activity and turn events own the roster's state and preview.
      if (event.type !== "WorkerChanged" || event.state !== "running" || !hasWorkerTask(turns, event.task_id)) members.changed(event.type === "WorkerChanged" ? 1000 : undefined);
    }
    waiting?.follow(event);
    if (event.type === "AgentQuestion") {
      setQuestion(openQuestion(event));
      drawDock();
      redrawCards();
      members.changed();
    } else if (event.type === "AgentQuestionClosed") {
      questions.delete(event.id);
      answeringQuestions.delete(event.id);
      drawDock();
      redrawCards();
      members.changed();
    } else if (event.type === "VoiceLevel") {
      voice.level(event.value);
    } else if (event.type === "Dictation" && event.agent) {
      if (event.phase === "listening") {
        const member = event.member_id ?? RAPHAEL_ID;
        if ((!listening && !voiceRequested) || voiceMember !== member) rememberVoiceBoundary(member);
        voiceMember = member;
        if(!listening)listeningRun++;
        listening = true;
        clearTimeout(listenTimer);
        if (visible && !question && voiceMember === memberId()) drawComposerTask();
      } else {
        if (event.phase === "processing") {
          const member = event.member_id ?? RAPHAEL_ID;
          if ((!listening && !voiceRequested) || voiceMember !== member) rememberVoiceBoundary(member);
          voiceMember = member;
        }
        listening = false;
        voiceRequested = false;
        // The recording is over: the flyer goes back into the composer, over a page as anywhere (held over a
        // page until the words came back, it stayed after the send). The page's own line says the member is at work (R-VC-04).
        voice.down();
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
    // A line that the new picture changes differs in its HTML and is replaced by the next draw. The ones it does not change stay:
    // the start-up reads (the emblem texture, the owner's picture) end after the first draw and must not cost the reader every line.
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
    const { memberId, turnId, draft } = (event as CustomEvent<{ memberId: number; turnId?: number; draft?: string }>).detail;
    void members.load().then(async () => {
      if (jump !== memberJump) return;
      members.select(memberId);
      // Words handed with the member (the calendar's ask for a routine) wait in its composer once it is the open one.
      if (typeof draft === "string" && jump === memberJump && memberId === members.current()) { putDraft(draft.slice(0, TYPED_MAX_CHARS)); focusComposer(); }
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

  // ---------- the way back (nav-history.ts) ----------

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
    if (!heldDraft() && !replacing && !state.bubbleEditing) return false;
    (state.bubbleEditing ? thread.querySelector("textarea") : input)?.focus({ preventScroll: true });
    return true;
  }

  return {
    id: "agent",
    el,
    sidebar: members.column,
    loadSidebar: () => members.load(),
    memberFace: (id, size) => members.faceOf(id, size),
    settingsOf: () => members.settings.isOpen() ? members.current() : null,
    conversationShown: () => !memberChat.hidden && !members.settings.isOpen() && !desktop.expanded() && !pagesHost.shown() && !peer,
    keepNavigationPlace,
    currentChatPlace,
    chatPlaceExists,
    showChatPlace,
    show(arg) {
      const wasVisible = visible;
      // The member settings page (member-settings.ts) is asked for by the gear; any other way here is the conversation.
      const settingsFor = typeof arg === "string" && arg.startsWith("member-settings:") ? Number(arg.slice("member-settings:".length)) : null;
      // The settings page hides the conversation, and a hidden scroller forgets its place: it is remembered as the page
      // opens and put back as the page is left (back from the settings the thread was not at the bottom).
      if (settingsFor !== null && !members.settings.isOpen() && !roomPane.active) chatPlace = wasVisible && !scroller.hidden ? { bottom: atBottom(), top: scroller.scrollTop } : { bottom: true, top: 0 };
      const leavingSettings = settingsFor === null && members.settings.isOpen();
      if (settingsFor === null) members.closeSettings();
      if (leavingSettings) restoreChatPlace();
      if (!wasVisible) beginOpening();
      visible = true;
      if (arg === "computer") { if (roomPane.active) roomPane.close(); members.computer(); }
      // Raphael's own conversation space, from the account menu and where an app handed over from the connections is set up
      // (connections.ts askConnect). Chosen outright, so that a roster still on its way does not take the page to the chief.
      if (arg === "raphael") { if (roomPane.active) roomPane.close(); members.select(RAPHAEL_ID); }
      // The thread is asked for before anything else on the page: the core answers in order.
      const draft = draftText(arg);
      const refocus = (): void => {
        if (!members.settings.isOpen() && (!wasVisible || draft !== null)) focusComposer();
      };
      // The page opens at the newest turn, and with the question that waits, if one does.
      void load(false).then(() => {
        if (visible && !scroller.hidden && (!wasVisible || draft !== null)) {
          // A page just opened is placed once, by finishOpening, when its thread and its boundary are both known.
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
      // The roster is read as the page comes on screen; while it stays there, the core's events keep it current.
      if (!wasVisible) void members.load();
      if (settingsFor === null && (!wasVisible || leavingSettings)) {
        statusConversationOpened();
        if (leavingSettings) members.readCurrent();
      }
      void readQuotas();
      void readSignin();
      // A draft goes into the field at once; the composer may give way to a question, which takes the
      // focus away: it is given back once that is known.
      if (draft !== null) putDraft(draft);
      void api
        .agentQuestionOpen()
        .then((open) => {
          if (open) setQuestion(openQuestion(open));
          drawDock();
          refocus();
        })
        .catch(() => {});
      drawBackgroundQuestions();
      if (settingsFor !== null && settingsFor === members.current()) { if (roomPane.active) roomPane.close(); members.openSettings(); }
    },
    hide() {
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
      clearTimeout(listenTimer);
      clearTimeout(holdTimer);
      scroller.classList.remove("is-opening");
      loads++;
      loadingEarlier = false;
      stopTicker();
      voice.drop();
      if (refreshTimer !== null) clearTimeout(refreshTimer);
      refreshTimer = null;
      clearTimeout(stopRecheck);
      stopRecheck = undefined;
    },
  };
}
