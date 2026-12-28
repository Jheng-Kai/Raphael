import { agentQuestionAnswer, core } from "./api";
import { createDraftPanel, type DraftPanelHost } from "./member-draft";
import { cardFailure, cardFailureReason, cardPromptText, holdCard } from "./card";
import { carryCardInputs, mountConversationCardActions } from "./conversation-card-actions";
import { mountOwnerQuestions } from "./owner-questions";
import { mountPages } from "./page-card";
import { onReplySpeechChanged } from "./reply-speech";
import { endThread, standingQuestions } from "./standing-question";
import { openMemberConversation } from "./subagent-chat";
import { carryMoved } from "./typed-carry";
import { typedPermission } from "./typed-permission";
import { mountOffers } from "./offer-choices";
import { createBackgroundQuestions } from "./background-questions";
import { mountWaitingCards } from "./waiting-cards";
import { mountStageDrop } from "./attachments";
import { keepFileReads } from "./composer-files";
import { newestMatch } from "./conversation";
import { mountConversationScroll } from "./conversation-scroll";
import { forgetMessagePlace, messagePlace } from "./message-place";
import { createChatComposer } from "./chat-composer";
import { readDraftWords, writeDraftWords } from "./composer-drafts";
import { wholeLinks } from "./composer-links";
import { dayLabel, dayNumber, describeError, formatClock } from "./format";
import { getLocale, onLocaleChange, t } from "./i18n";
import { confirmDelete } from "./member-dialogs";
import { faceHTML } from "./members";
import { followRichScroll, mountRichContent, preserveRichScroll, releaseRichScroll } from "./message-rich";
import { quotedTurn } from "./message-content";
import { mountComposerQuote, selectionQuote, showQuoted } from "./message-quote";
import { bindNavLayer } from "./nav-layers";
import { memberColor, paintOwnerBubble } from "./owner-bubble";
import type { PeopleLook } from "./peer-chat";
import { patchThread } from "./thread-diff";
import { emptyTimelineState, knownFiles, livePresenceHTML, stoppableWork, turnHTML, type TimelineState } from "./timeline";
import type { AgentTurn, HandoffView, Member, MessageQuote, TurnAttachment, WireAttachment } from "./types";
import { backButton, esc, ico, iconButton, patchHTML, toaster } from "./ui";
import "./side-chat.css";

interface SideDraft { quote?: MessageQuote; text: string; files: WireAttachment[]; failed?: boolean; speech?: string; recognizing?: boolean; deliver?: (words: string) => void }
export interface SideActions {
  syncAttachments?(): void;
  jumpQuote?(quote: MessageQuote): void;
  desktop?(): Pick<ReturnType<typeof import("./desktop-viewer").mountDesktopViewer>, "takeover" | "sync" | "carry" | "waitingForOwner">;
}
interface SidePanel extends SideActions {
  groups: DraftPanelHost["groups"];
  people: PeopleLook;
  holdToTalk(): boolean;
  drafts: Map<string, SideDraft>;
  settings(): void;
}
const draftKey = (scope: Scope, chat?: string): string => `${scope.member_id}:${scope.conversation_id}:${chat ?? ""}`;
const writeWords = (key: string, draft?: Pick<SideDraft, "text" | "quote">): void =>
  writeDraftWords("side:" + key, draft && { text: wholeLinks(draft.text), quote: draft.quote });
function readWords(key: string): SideDraft | undefined {
  const words = readDraftWords<MessageQuote>("side:" + key);
  return words && { files: [], text: words.text, quote: words.quote };
}

interface Scope { member_id: number; conversation_id?: number }
interface Saved { waiting?: string; chat_id: string; question: string; at_ms: number }
interface Entry { turn?: AgentTurn; quote?: MessageQuote; id: number; from_main?: boolean; handoffs?: HandoffView[]; question: string; attachments?: TurnAttachment[]; at_ms: number; answer: string; state: "running" | "waiting" | "done" | "failed" | "stopped" }
interface Opened { answered?: boolean; id: number; chat_id: string; at_ms: number; attachments?: TurnAttachment[] }

interface SideThread {
  id(): string | undefined;
  send(text: string, quote?: MessageQuote): Promise<void>;
  stop(turnId: number): Promise<void>;
  turns(): AgentTurn[];
  state: TimelineState;
  setQuote(quote?: MessageQuote): void;
  draw(): void;
  read(): Promise<void>;
}

const threads = new WeakMap<Element, SideThread>();
export const sideChatAt = (control: Element) => threads.get(control.closest(".side-chat") ?? control);

function waitingWords(kind: string): string {
  switch (kind) {
    case "permission": case "key": case "draft": case "computer": case "connect": return cardPromptText(kind)!;
    case "question": return cardPromptText("handover")!;
    default: return t("cards.needsYou");
  }
}

function rows(saved: Saved[]): string {
  const now = Date.now(), today = dayNumber(now);
  const items = saved.map(({ chat_id, question, at_ms, waiting }) => {
    const day = dayLabel(at_ms, now);
    const when = dayNumber(at_ms) !== today ? day :
      now - at_ms < 60_000 ? t("conversations.now") : `${day} ${formatClock(at_ms)}`;
    return `<div class="mb-routine-row side-chat-row"><button type="button" class="btn mb-rt side-chat-link" data-side-open="${esc(chat_id)}">` +
      `${ico("sideChat")}<span class="mb-rt-main"><b>${esc(question)}</b><span>${waiting ? `<span class="side-chat-waiting">${esc(waitingWords(waiting))}</span>` : `<time>${esc(when)}</time>`}</span></span></button>` +
      iconButton("trash", t("rules.delete", { p0: question }), ` data-side-delete="${esc(chat_id)}"`, "side-chat-delete", { danger: true }) + "</div>";
  });
  return `<div class="mb-dh"><span>${esc(t("chat.side"))}</span></div><div class="mb-card">${items.join("")}</div>`;
}

function turnOf(item: Entry, member: Member): AgentTurn {
  if (item.turn) return {
    ...item.turn, scope: "side", source: item.from_main ? "main" : item.turn.source,
    handoffs: [...item.turn.handoffs ?? [], ...item.handoffs ?? []],
  };
  const running = item.state === "running";
  return {
    id: -item.id, source: item.from_main ? "main" : "app", question: item.question, quote: item.quote, attachments: item.attachments, handoffs: item.handoffs, member_id: member.id,
    created_at_ms: item.at_ms, route: "answer", prefix: "", text: "", detail: null, status: running ? "running" : "done",
    messages: item.state === "done" ? [{ seq: 1, kind: "reply", text: item.answer, at_ms: item.at_ms }] : [],
  };
}

function openThread(panel: HTMLElement, member: Member, scope: Scope, host: SidePanel, back: () => void, saved: () => void, chat?: string, question?: string) {
  const pane = document.createElement("section");
  pane.className = "room-side-thread side-chat";
  pane.innerHTML = `<header data-window-drag></header><div class="room-side-scroll"><ol class="thread"></ol></div><div class="room-thread-dock"><div class="ra-bgq"></div></div>`;
  paintOwnerBubble(pane, memberColor(member));
  panel.append(pane);
  const header = pane.querySelector("header")!;
  const scroll = pane.querySelector<HTMLElement>(".room-side-scroll")!;
  const thread = scroll.querySelector("ol")!;
  const drawn = new WeakMap<Element, string>();
  const release = mountRichContent(scroll);
  const latest = mountConversationScroll<Entry>(scroll);
  let openedChat: string | undefined, seen = "";
  let peer: ReturnType<typeof openMemberConversation> = null;
  let alive = true, reading = 0, accepted: Promise<Opened> | undefined;
  let messages: Entry[] = [];
  let commands = 0;
  const state = emptyTimelineState();
  const turns = () => messages.map(item => turnOf(item, member));
  const active = () => newestMatch(messages, item => item.state === "running") ??
    newestMatch(messages, item => item.state === "waiting" && !!item.turn && stoppableWork(item.turn, item.turn.owner_questions));
  const face = (moving = false) => faceHTML(member, 28, { moving });
  const look = { face, waitingForOwner: (id: number) => !!host.desktop?.().waitingForOwner(id), memberName: host.people.nameOf, memberFace: (id: number, size = 18) => host.people.faceOf(id, size),
    memberAccent: host.people.accentOf, cardsStand: true, delegatesStand: true };
  const draftPanel = createDraftPanel({
    groups: host.groups,
    onConfirm: (drafts, groups) => void review(true, drafts, groups),
    onCancel: () => void review(false),
  });
  let reviewing = false;
  async function review(approved: boolean, ...changes: Parameters<DraftPanelHost["onConfirm"]> | []) {
    const card = turns().find(turn => turn.review?.id === draftPanel.el.dataset.id)?.review;
    if (!card || reviewing) return;
    const release = holdCard(thread, draftPanel.el);
    reviewing = true;
    draftPanel.sync(card, true);
    try {
      await agentQuestionAnswer(card.id, approved, false, changes[0], changes[1]);
      if (alive) await read();
    } catch (error) {
      draftPanel.sync(card);
      cardFailure(draftPanel.el.querySelector(".conversation-card"), () => {
        if (draftPanel.el.dataset.id === card.id) void review(approved, ...changes);
      }, undefined, cardFailureReason(error));
    } finally {
      reviewing = false;
      release();
    }
  }
  function project(item: Entry, turn = turnOf(item, member)): string {
    const tail = item.turn || item.state === "done" ? "" : item.state === "running" ? livePresenceHTML({ face }) :
      `<p class="sys" role="status">${esc(item.state === "stopped" ? t("agent.reason.cancelled") : item.answer || t("agent.unfinished.service"))}</p>`;
    return turnHTML(turn, state, false, { ...look, nextStepTurnId: item === messages[messages.length - 1] ? turn.id : undefined, deferPresence: !item.turn, readOnlyTail: tail });
  }
  function draw(): void {
    const all = turns();
    state.files = knownFiles(all);
    state.nowMs = Date.now();
    const opening = chat && openedChat !== chat && messages.length > 0;
    if (opening) latest.locate(messages, item => project(item), messagePlace("side:" + draftKey(scope, chat)));
    const lines = messages.map((item, index) => ({ key: String(item.id), html: project(item, all[index]) })).filter(line => line.html);
    endThread(lines, { turns: all, commands, cards: standingQuestions(all, []), items: [], sent: [], presence: { key: "presence" } });
    preserveRichScroll(scroll, () => {
      patchThread(thread, lines, drawn, { moved: carryMoved, carry: (before, after) => carryCardInputs(before, after, page, () => host.desktop?.().carry(before)) });
      const reviewed = newestMatch(all, turn => !!turn.review);
      draftPanel.sync(reviewed?.review, reviewing);
      const home = reviewed && thread.querySelector(`[data-question-turn="${reviewed.id}"]`);
      if (home && draftPanel.el.parentElement !== home) home.append(draftPanel.el);
      drawOffers();
      page.sync();
    }, true);
    host.desktop?.().sync();
    peer?.update();
    if (messages.some(item => item.attachments?.length || item.quote || item.turn?.messages?.some(m => m.kind === "media"))) host.syncAttachments?.();
    latest.track(messages, item => project(item));
    if (opening) { openedChat = chat; latest.open(); }
  }
  function translate(): void {
    pane.setAttribute("aria-label", t("chat.side"));
    if (!pane.classList.contains("is-page")) patchHTML(header, backButton(t("chooser.back")));
    paintQuote(held.quote);
    draw();
  }
  thread.addEventListener("click", event => {
    const jump = (event.target as Element).closest<HTMLElement>('[data-act="jump-quote"]');
    if (jump) {
      event.stopPropagation();
      const turn = Number(jump.closest<HTMLElement>(".tn")?.dataset.id);
      const { id = 0, quote } = messages.find(item => (item.turn?.id ?? -item.id) === turn) ?? {};
      if (!quote) return;
      const source = quotedTurn(messages.filter(item => item.id < id).map(item => turnOf(item, member)), quote.text);
      if (!source) { host.jumpQuote?.(quote); return; }
      releaseRichScroll(scroll);
      showQuoted(thread.querySelector(`.tn[data-id="${source.turn.id}"]`), quote.text);
      return;
    }
    const count = (event.target as Element).closest<HTMLElement>('[data-act="peer-chat"], [data-act="subagent-chat"]');
    if (!count) return;
    event.stopPropagation();
    peer?.close();
    peer = openMemberConversation(panel, count, turns, host.people.personOf, background, () => state.files, () => { peer = null; });
  });
  header.addEventListener("click", event => { if ((event.target as Element).closest("[data-nav-back]:not([data-page-back])")) back(); });
  bindNavLayer(pane, back);
  const draft = question ? undefined : host.drafts.get(draftKey(scope, chat)) ?? readWords(draftKey(scope, chat));
  const held: SideDraft = draft ?? { text: "", files: [] };
  function keepDraft(text: string, files: WireAttachment[], failed = false): void {
    const key = draftKey(scope, chat);
    held.text = text;
    held.files = files;
    held.failed = failed;
    host.drafts.set(key, held);
    writeWords(key, held);
    keepFileReads(held, () => {
      if (!held.files.length && !held.text && !held.quote && !held.recognizing && host.drafts.get(key) === held) host.drafts.delete(key);
    });
  }
  const background = createBackgroundQuestions({ memberId: () => member.id, chatId: () => chat, asker: () => member.name,
    changed: () => { peer?.update(); saved(); } });
  pane.querySelector(".ra-bgq")!.append(background.element);
  const page = mountPages(thread, { place: (id, text) => composer.placePageText(id, text),
    shell: { fold: () => composer.pageChanged(), unfold: () => composer.pageChanged() },
    people: () => ({ nameOf: host.people.nameOf, colorOf: host.people.accentOf }) });
  let wordsTimer: ReturnType<typeof setTimeout> | undefined;
  function saveWords(): void {
    clearTimeout(wordsTimer);
    if (alive) writeWords(draftKey(scope, chat), { text: composer.snapshot().text, quote: held.quote });
  }
  async function post(text: string, files: WireAttachment[], quote?: MessageQuote) {
    void page.sent();
    accepted = core<Opened>("agent.history.side.ask", { ...scope, chat_id: chat, question: text, quote, ...(files.length ? { attachments: files } : {}) });
    const opened = await accepted;
    saved();
    if (!alive) return;
    chat = opened.chat_id;
    if (!opened.answered) {
      messages.push({ id: opened.id, at_ms: opened.at_ms, question: text, quote, attachments: opened.attachments, state: "running", answer: "" });
      composer.setTaskState("running");
      followRichScroll(scroll);
      draw();
    }
    void read(opened.answered ? undefined : opened.id);
  }
  async function send(text: string, quote?: MessageQuote): Promise<void> {
    if (accepted) return;
    try { await post(text, [], quote); }
    catch (error) { if (alive) toaster.info(describeError(error), composer.el); }
    finally { accepted = undefined; }
  }
  async function stop(turnId?: number) {
    const pending = turnId ? undefined : await accepted;
    const id = turnId ? messages.find(item => item.turn?.id === turnId)?.id : pending?.id ?? active()?.id;
    if (!id) return;
    await core("agent.history.side.stop", { ...scope, chat_id: pending?.chat_id ?? chat, id });
    if (alive) void read();
  }
  const composer = createChatComposer({
    pages: { thread, opened: () => page.shown()?.id, settled: refresh => { if (refresh) void read(); } },
    sideChat: true, quoteId: () => held.quote, voiceScope: () => held, holdToTalk: host.holdToTalk,
    handOver() {
      held.recognizing = true;
      return words => {
        held.recognizing = false;
        if (!words) return;
        if (held.deliver) held.deliver(words);
        else held.speech = words;
      };
    },
    placeholder: () => t("chat.sideAsk", { p0: member.name }),
    history: async () => messages.filter(m => !m.from_main && m.question).map(m => m.question).reverse(),
    async send(text, files) {
      const quote = held.quote;
      clearTimeout(wordsTimer);
      writeWords(draftKey(scope, chat));
      const ordinary = async () => {
        if ([...text].length > 16000) throw new Error(t("agent.tooLong"));
        held.quote = undefined;
        paintQuote();
        await post(text, files, quote);
      };
      try {
        const check = !quote && !files.length && chat ? permission(scope.member_id, scope.conversation_id, turns(),
          () => read(), ordinary, () => {
            if (alive) { composer.giveBack(text, [], undefined, false); saveWords(); }
            else keepDraft([held.text, text].filter(Boolean).join("\n\n"), held.files);
          }) : null;
        if (check) {
          await check;
          if (alive && !accepted) { saved(); await read(); }
        } else await ordinary();
      } catch (error) {
        held.quote ??= quote;
        if (alive) { paintQuote(held.quote); composer.setTaskState("idle"); toaster.info(describeError(error), composer.el); wordsTimer = setTimeout(saveWords, 300); }
        else keepDraft([held.text, text].filter(Boolean).join("\n\n"), [...held.files, ...files], true);
        throw error;
      } finally {
        accepted = undefined;
      }
    },
    stopTask: stop,
  });
  pane.querySelector(".room-thread-dock")!.append(composer.el);
  composer.input.addEventListener("input", () => { clearTimeout(wordsTimer); wordsTimer = setTimeout(saveWords, 300); });
  const permission = typedPermission(pane, scroll, composer.input, () => toaster.info(t("perm.useCard"), composer.el), () => chat);
  const changed = () => { if (alive) { saved(); void read(); } };
  const stopQuestions = mountOwnerQuestions(thread, changed, () => ({ origin: composer.el, giveBack: text => composer.giveBack(text, []) }));
  const waiting = mountWaitingCards({ thread, scroller: scroll, memberOfCard: () => member, questions: () => standingQuestions(turns(), []),
    changed: read, reveal: () => read() });
  mountConversationCardActions(thread, host.settings, {
    takeover: () => host.desktop?.().takeover(),
    refresh: read,
    async answer(button, approved, always) {
      await agentQuestionAnswer(button.dataset.card!, approved, always);
      changed();
    },
  });
  const drawOffers = mountOffers(thread, setQuote, item => send(item.text, item.quote), () => composer.el.inert || !!accepted);
  threads.set(pane, { id: () => chat, state, turns, draw, setQuote, read, send, stop });
  const speechOff = onReplySpeechChanged(draw);
  const drop = mountStageDrop(pane, () => composer.el, files => { if (!composer.el.inert) composer.addFiles(files); });
  const paintQuote = mountComposerQuote(composer.el, () => setQuote());
  function setQuote(quote?: MessageQuote): void {
    page.close();
    peer?.close();
    held.quote = quote;
    paintQuote(quote);
    saveWords();
    composer.input.focus();
  }
  const selection = selectionQuote({ host: pane, thread, active: () => alive && !page.shown() && !peer,
    author: message => message.matches(".bubble") ? t("chat.you") : member.name, onQuote: setQuote });
  const translateOff = onLocaleChange(translate);
  translate();
  held.deliver = composer.say;
  if (draft) {
    host.drafts.delete(draftKey(scope, chat));
    composer.setDraft(draft.text, draft.files, undefined, draft.failed);
    held.text = "";
    held.files = [];
    if (draft.speech) composer.say(draft.speech);
    draft.speech = undefined;
  }
  async function read(wait?: number): Promise<void> {
    const mine = ++reading;
    try {
      const known = seen;
      const answer = await core<{ messages: Entry[]; seen: string; commands?: unknown[] }>("agent.history.side.read", { ...scope, chat_id: chat, wait_id: wait, seen });
      if (!alive || mine !== reading) return;
      messages = answer.messages;
      commands = answer.commands?.length ?? 0;
      seen = answer.seen;
      const last = active();
      if (!wait || last?.state !== "running" || known !== seen) {
        if (messages.some(item => item.state === "waiting") || background.questions().length) void background.load();
        draw();
        composer.el.inert = false;
        composer.setTaskState(last?.state === "running" ? "running" :
          last ? "waiting" : "idle");
      }
      if (last?.state === "running") void read(last.id);
    } catch (error) {
      if (alive && mine === reading) { back(); toaster.info(describeError(error), panel); }
    }
  }
  if (chat) {
    header.querySelector<HTMLButtonElement>("[data-nav-back]")?.focus();
    composer.el.inert = true;
    void read();
  } else {
    composer.input.focus();
    if (question) {
      composer.setDraft(question);
      composer.el.requestSubmit();
    }
  }
  return {
    setQuote,
    refresh(rows: Saved[]) {
      if (!chat || accepted) return;
      if (rows.some(row => row.chat_id === chat)) void read();
      else back();
    },
    dispose() {
      alive = false;
      peer?.close(); background.dispose();
      selection.dispose(); page.dispose(); permission.dispose();
      threads.delete(pane); speechOff(); waiting.dispose(); stopQuestions();
      latest();
      release();
      translateOff();
      held.deliver = undefined;
      const snapshot = composer.snapshot();
      clearTimeout(wordsTimer);
      writeWords(draftKey(scope, chat));
      if (composer.voicing || held.recognizing || held.quote || snapshot.text || snapshot.files.length) keepDraft(snapshot.text, snapshot.files, snapshot.failed);
      drop.dispose();
      composer.dispose();
      pane.remove();
    },
  };
}

export function createSideChats(panel: HTMLElement, member: () => Member, people: PeopleLook, conversation: () => number | undefined, holdToTalk: () => boolean, actions: SideActions, settings: SidePanel["settings"], groups: SidePanel["groups"]) {
  const host: SidePanel = { people, groups, holdToTalk, drafts: new Map(), syncAttachments: actions.syncAttachments, jumpQuote: actions.jumpQuote, desktop: actions.desktop, settings };
  const head = panel.querySelector<HTMLElement>(".mb-det-head")!;
  const scroll = panel.querySelector<HTMLElement>(".mb-det-scroll")!;
  const body = scroll.querySelector<HTMLElement>(".mb-tab-body")!;
  const section = document.createElement("section");
  section.className = "side-chat-list";
  let scope: Scope | undefined, chats: Saved[] = [], revision = 0, locale = "", thread: ReturnType<typeof openThread> | undefined;
  function show(): void {
    if (!chats.length) { section.remove(); return; }
    if (body.lastElementChild !== section) body.append(section);
    locale = getLocale();
    patchHTML(section, rows(chats));
  }
  function forget(here: Scope, chat: string): void {
    const key = draftKey(here, chat);
    host.drafts.delete(key);
    writeWords(key);
    forgetMessagePlace("side:" + key);
  }
  async function load(refresh = false): Promise<void> {
    if (!scope) return;
    const mine = ++revision;
    try {
      const answer = await core<{ chats: Saved[] }>("agent.history.side.list", scope);
      if (mine !== revision) return;
      const previous = chats;
      chats = answer.chats ?? [];
      show();
      if (refresh) {
        thread?.refresh(chats);
        const live = new Set(chats.map(chat => chat.chat_id));
        for (const chat of previous) if (!live.has(chat.chat_id)) forget(scope, chat.chat_id);
      }
    } catch (error) {
      if (mine === revision) toaster.info(describeError(error), panel);
    }
  }
  function leave(): void {
    if (!thread) return;
    thread.dispose();
    thread = undefined;
    head.hidden = scroll.hidden = false;
  }
  function suspend(): void {
    leave();
    revision++;
    scope = undefined;
    chats = [];
    section.remove();
  }
  function sync(): void {
    const member_id = member().id, conversation_id = conversation();
    if (scope?.member_id !== member_id || scope.conversation_id !== conversation_id) {
      suspend();
      scope = { member_id, conversation_id };
      void load();
    } else if (locale !== getLocale() || (chats.length && !section.isConnected)) show();
  }
  function open(question?: string, chat?: string, quote?: MessageQuote): void {
    sync();
    if (quote && thread) { thread.setQuote(quote); return; }
    thread?.dispose();
    head.hidden = scroll.hidden = true;
    thread = openThread(panel, member(), scope!, host, () => {
      leave();
      show();
      (section.querySelector<HTMLElement>(`[data-side-open="${chat ?? chats[0]?.chat_id}"]`) ??
        scroll.querySelector<HTMLElement>('[aria-selected="true"]'))?.focus({ preventScroll: true });
    }, () => void load(), chat, question);
    if (quote) thread.setQuote(quote);
  }
  section.addEventListener("click", async event => {
    const row = (event.target as Element).closest<HTMLButtonElement>("button");
    if (row?.dataset.sideOpen) { open(undefined, row.dataset.sideOpen); return; }
    const item = chats.find(chat => chat.chat_id === row?.dataset.sideDelete);
    const here = scope;
    if (!item || !here || !await confirmDelete(item.question) || scope !== here) return;
    try {
      await core("agent.history.side.delete", { ...here, chat_id: item.chat_id });
      forget(here, item.chat_id);
      if (scope !== here) return;
      revision++;
      chats = chats.filter(chat => chat.chat_id !== item.chat_id);
      show();
      (section.querySelector<HTMLElement>("[data-side-open]") ?? scroll.querySelector<HTMLElement>('[aria-selected="true"]'))?.focus();
    } catch (error) {
      if (scope === here) toaster.info(describeError(error), panel);
    }
  });
  return { open, sync, suspend, leave, load };
}
