import { agentQuestionAnswer, core } from "./api";
import { createDraftPanel, type DraftPanelHost } from "./member-draft";
import { cardFailure, cardFailureReason, cardPromptText, holdCard } from "./card";
import { carryCardInputs, mountConversationCardActions } from "./conversation-card-actions";
import { mountOwnerQuestions } from "./owner-questions";
import { mountPages } from "./page-card";
import { onReplySpeechChanged } from "./reply-speech";
import { drawSkillReport } from "./skill-report";
import { skillLinks } from "./slash-menu";
import { standingQuestions } from "./standing-question";
import { createNextMessage } from "./next-message";
import { mountThreadActions, sentAs, typedQuestion, type AskOptions, type Place, type ThreadActions } from "./thread-actions";
import { arrangeThread, latestAnsweredId, stillWorking, threadLines } from "./thread-lines";
import { openMemberConversation } from "./subagent-chat";
import { carryMoved } from "./typed-carry";
import { returnUnjudged, typedPermission } from "./typed-permission";
import { mountOffers } from "./offer-choices";
import { createBackgroundQuestions } from "./background-questions";
import { mountWaitingCards } from "./waiting-cards";
import { mountStageDrop } from "./attachments";
import { keepFileReads } from "./composer-files";
import { newestMatch, sourceOf, threadItems, TYPED, VOICE } from "./conversation";
import { mountConversationScroll } from "./conversation-scroll";
import { forgetMessagePlace, messagePlace } from "./message-place";
import { bindComposerPrediction, createChatComposer } from "./chat-composer";
import type { MemberToolsHost } from "./composer-member";
import { mergeDrafts, readDraftWords, writeDraftWords, type ComposerDraft, type ComposerFile } from "./composer-drafts";
import { wholeLinks } from "./composer-links";
import { dayLabel, dayNumber, describeError, formatClock } from "./format";
import { getLocale, onLocaleChange, t } from "./i18n";
import { confirmDelete } from "./member-dialogs";
import { faceHTML } from "./members";
import { measureMessagePreviews } from "./message-preview";
import { followRichScroll, mountRichContent, preserveRichScroll, releaseRichScroll } from "./message-rich";
import { quotedTurn } from "./message-content";
import { mountComposerQuote, selectionQuote, showQuoted } from "./message-quote";
import { bindNavLayer } from "./nav-layers";
import { memberColor, paintOwnerBubble } from "./owner-bubble";
import type { PeopleLook } from "./peer-chat";
import { patchThread } from "./thread-diff";
import { emptyTimelineState, knownFiles, livePresenceHTML, turnHTML, updateLiveTimes, type TimelineState, type TurnLook } from "./timeline";
import type { MentionTarget } from "./mention-text";
import type { AgentTurn, HandoffView, Member, MessageQuote, PageArgument, TurnAttachment, WireAttachment } from "./types";
import { backButton, esc, ico, iconButton, patchHTML, toaster } from "./ui";
import "./side-chat.css";

interface SideDraft { quote?: MessageQuote; text: string; files: WireAttachment[]; missing?: TurnAttachment[]; failed?: boolean; speech?: string; recognizing?: boolean; deliver?: (words: string) => void }
export interface SideActions {
  syncAttachments?(): void;
  jumpQuote?(quote: MessageQuote): void;
  desktop?(): Pick<ReturnType<typeof import("./desktop-viewer").mountDesktopViewer>, "takeover" | "sync" | "carry" | "waitingForOwner">;
  member?(): Member;
  app?: MemberToolsHost["app"];
  update?: MemberToolsHost["update"];
  manage?(tab: "tools" | "skills"): void;
  mentions?(input: HTMLTextAreaElement): void | (() => void);
  mentionTargets?(): MentionTarget[];
  cards?(): Pick<TurnLook, "taskState" | "proposalOf"> & Pick<TimelineState, "signin">;
}
interface SidePanel extends SideActions {
  groups: DraftPanelHost["groups"];
  people: PeopleLook;
  holdToTalk(): boolean;
  drafts: Map<string, SideDraft>;
  settings(): void;
  actions: SideActions;
  current?: { take(draft: ComposerDraft, place: Place): boolean };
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
interface Opened { answered?: boolean; id: number; chat_id: string; at_ms: number; session_id?: string; turn_id?: number; attachments?: TurnAttachment[] }

interface SideThread {
  id(): string | undefined;
  actions: ThreadActions;
  send(text: string, quote?: MessageQuote): Promise<void>;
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

const entryTurnId = (item: Entry): number => item.turn?.id ?? item.id - 2 ** 40;

function turnOf(item: Entry, member: Member): AgentTurn {
  if (item.turn) return {
    ...item.turn, scope: "side", source: item.from_main ? "main" : item.turn.source,
    handoffs: [...item.turn.handoffs ?? [], ...item.handoffs ?? []],
  };
  const running = item.state === "running";
  return {
    id: entryTurnId(item), source: item.from_main ? "main" : "app", question: item.question, quote: item.quote, attachments: item.attachments, handoffs: item.handoffs, member_id: member.id,
    created_at_ms: item.at_ms, route: "answer", prefix: "", text: "", detail: null, status: running ? "running" : "done",
    messages: item.state === "done" ? [{ seq: 1, kind: "reply", text: item.answer, at_ms: item.at_ms }] : [],
  };
}

function openThread(panel: HTMLElement, member: Member, scope: Scope, host: SidePanel, back: () => void, saved: () => void, chat?: string, question?: string, quote?: MessageQuote) {
  const pane = document.createElement("section");
  pane.className = "room-side-thread side-chat";
  pane.innerHTML = `<header data-window-drag></header><div class="room-side-scroll"><ol class="thread"></ol><div class="sr-slot" aria-live="polite"></div></div><div class="room-thread-dock"><div class="ra-bgq"></div></div>`;
  paintOwnerBubble(pane, memberColor(member));
  panel.append(pane);
  const header = pane.querySelector("header")!;
  const scroll = pane.querySelector<HTMLElement>(".room-side-scroll")!;
  const thread = scroll.querySelector("ol")!;
  const report = scroll.querySelector<HTMLElement>(".sr-slot")!;
  let reportFrom = 0, fileIds = 0, posting = 0;
  let opening: Promise<unknown> | undefined;
  let emptiedChat: string | undefined;
  let newest: Promise<void> = Promise.resolve();
  const drawn = new WeakMap<Element, string>();
  const release = mountRichContent(scroll);
  const latest = mountConversationScroll<Entry>(scroll);
  let openedChat: string | undefined, seen = "";
  let peer: ReturnType<typeof openMemberConversation> = null;
  let alive = true, reading = 0;
  let messages: Entry[] = [];
  let commands = 0;
  const state = { ...emptyTimelineState(), ...(host.actions.cards && { signin: host.actions.cards().signin }) };
  const turns = (): AgentTurn[] => messages.map(item => turnOf(item, member));
  const face = (moving = false) => faceHTML(member, 28, { moving });
  const here = (): Place => ({ member: member.id, conversationId: scope.conversation_id, chat });
  const same = (place: Place): boolean => place.member === member.id && place.conversationId === scope.conversation_id && (place.chat === chat || !!emptiedChat && place.chat === emptiedChat);
  const memberNow = (): Member => {
    const now = host.actions.member?.();
    return now?.id === member.id ? now : member;
  };
  function look(): TurnLook {
    const all = turns();
    const busy = actions.regenerating || actions.here().length > 0 || all.some(stillWorking);
    const last = newestMatch(all, turn => turn.route !== "owner_input" || !!turn.steering);
    return { ...actions.unfinished(last), regenerateTurnId: busy ? undefined : latestAnsweredId(all.filter(turn => turn.source !== "main")),
      taskState: host.actions.cards?.().taskState, proposalOf: host.actions.cards?.().proposalOf,
      face, liveFace: () => face(true), waitingForOwner: (id: number) => !!host.actions.desktop?.().waitingForOwner(id), memberName: host.people.nameOf,
      memberFace: (id: number, size = 18) => host.people.faceOf(id, size), memberAccent: host.people.accentOf, mentions: host.actions.mentionTargets?.(),
      skills: composer.tools && skillLinks(composer.tools.slash.skills()), cardsStand: true, delegatesStand: true };
  }
  const actions = mountThreadActions({
    thread, scroller: scroll, state, drawn,
    place: here,
    key: () => draftKey(scope, chat),
    shows: place => alive && same(place),
    visible: () => alive,
    alive: () => alive,
    turns,
    pending: () => [],
    look,
    render(follow) {
      if (!alive) return;
      if (follow) followRichScroll(scroll);
      draw();
    },
    async settled() {
      saved();
      if (alive) await read();
    },
    drop(place, gone) {
      if (same(place)) messages = messages.filter(item => !gone(turnOf(item, member)));
    },
    emptied(place) {
      if (!same(place) || messages.length || actions.here().length) return place;
      if (alive) restart();
      else host.drafts.delete(draftKey(scope, chat));
      return { ...place, chat: undefined };
    },
    ask,
    session: (place, requestId) => place.chat ? `panel:${place.chat}:${requestId}` : undefined,
    giveBack(draft, place) {
      if (take(draft, place) || host.current?.take(draft, place)) return;
      const key = draftKey({ member_id: place.member, conversation_id: place.conversationId }, place.chat);
      const kept = host.drafts.get(key) ?? readWords(key) ?? { text: "", files: [] };
      const merged = mergeDrafts({ text: kept.text, files: kept.files as ComposerFile[], missing: kept.missing ?? [], quote: kept.quote }, draft)!;
      const next = { ...kept, text: merged.text, files: merged.files, missing: merged.missing, quote: merged.quote };
      host.drafts.set(key, next);
      writeWords(key, next);
    },
    nextStep: (_turnId, text) => send(text),
    reply: quote => setQuote(quote),
    nameOf: host.people.nameOf,
    sending: () => composer.prediction?.clear(),
    nextFileId: () => ++fileIds,
  });
  function take(draft: ComposerDraft, place: Place): boolean {
    if (!alive || !same(place)) return false;
    const apart = held.quote && draft.quote && held.quote.text !== draft.quote.text ? draft.quote.text.replace(/^/gm, "> ") : "";
    composer.giveBack([apart, draft.text].filter(Boolean).join("\n\n"), draft.files, undefined, false, draft.missing);
    held.quote ??= draft.quote;
    paintQuote(held.quote);
    saveWords();
    return true;
  }
  async function ask(place: Place, text: string, files: WireAttachment[], options: AskOptions): Promise<Opened> {
    while (!place.chat && opening) {
      await opening;
      place = { ...place, chat };
    }
    const call = core<Opened>("agent.history.side.ask", { ...scope, chat_id: place.chat, question: text, quote: options.quote, ...(files.length ? { attachments: files } : {}),
      request_id: options.requestId, ...(options.replaceTurnId ? { replace_turn_id: options.replaceTurnId } : {}), ...(options.resumeTurnId ? { resume_turn_id: options.resumeTurnId } : {}) });
    const adopted = call.then(opened => {
      if (!alive || chat !== place.chat) return;
      chat = opened.chat_id;
      for (const sent of actions.sent()) if (sent.member === member.id && sent.chat === undefined) sent.chat = chat;
    }, () => {});
    if (!place.chat) opening = adopted.finally(() => { opening = undefined; });
    const opened = await call;
    saved();
    return opened;
  }
  function restart(): void {
    const key = draftKey(scope, chat);
    host.drafts.delete(key);
    writeWords(key);
    emptiedChat = chat ?? emptiedChat;
    chat = undefined;
    openedChat = undefined;
    seen = "";
    messages = [];
    commands = 0;
    reading++;
    next.reset();
    composer.el.inert = false;
    saveWords();
    draw();
    saved();
  }
  function updateTask(): void {
    composer.setTaskState(actions.composerTask(turns())?.state ?? "idle");
  }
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
  function project(item: Entry, turn = turnOf(item, member), shown: TurnLook = look()): string {
    const tail = item.turn || item.state === "done" ? "" : item.state === "running" ? livePresenceHTML({ face }) :
      `<p class="sys" role="status">${esc(item.state === "stopped" ? t("agent.reason.cancelled") : item.answer || t("agent.unfinished.service"))}</p>`;
    return turnHTML(turn, state, actions.details.has(turn.id), item.turn ? shown : { ...shown, deferPresence: true, readOnlyTail: tail });
  }
  function draw(): void {
    actions.checkEditor();
    const all = turns();
    state.files = knownFiles(all);
    state.nowMs = Date.now();
    const opens = chat && openedChat !== chat && messages.length > 0;
    if (opens) latest.locate(messages, item => project(item), messagePlace("side:" + draftKey(scope, chat)));
    const arranged = arrangeThread(actions, all, []);
    const mounted = arranged.chronological;
    const lines = threadLines({ actions, state, shape: look(), turns: all, arranged, mounted, items: threadItems(mounted, state.nowMs), pending: [],
      nextStepTurnId: actions.here().length ? undefined : all[all.length - 1]?.id, presenceKey: "presence", commands, compacts: false,
      proposalOf: host.actions.cards?.().proposalOf, signinTurnId: latestAnsweredId(all),
      line: ({ item, view, look: shown }) => project(messages.find(message => entryTurnId(message) === item.turn.id) ?? messages[0]!, view, shown) });
    preserveRichScroll(scroll, () => {
      patchThread(thread, lines, drawn, { moved: carryMoved, carry: (before, after) => {
        const restoreEditor = actions.carry(before, after);
        const restoreCards = carryCardInputs(before, after, page, () => host.actions.desktop?.().carry(before));
        return () => { restoreCards(); restoreEditor(); };
      } });
      actions.showLastEdit();
      const reviewed = newestMatch(all, turn => !!turn.review);
      draftPanel.sync(reviewed?.review, reviewing);
      const home = reviewed && thread.querySelector(`[data-question-turn="${reviewed.id}"]`);
      if (home && draftPanel.el.parentElement !== home) home.append(draftPanel.el);
      drawOffers();
      page.sync();
    }, true);
    measureMessagePreviews(thread);
    updateLiveTimes(thread);
    if (all.some(turn => turn.id > reportFrom)) report.replaceChildren();
    host.actions.desktop?.().sync();
    peer?.update();
    if (messages.some(item => item.attachments?.length || item.quote || item.turn?.messages?.some(m => m.kind === "media"))) host.actions.syncAttachments?.();
    latest.track(messages, item => project(item));
    if (opens) { openedChat = chat; latest.open(); }
    updateTask();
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
      const { id = 0, quote } = messages.find(item => entryTurnId(item) === turn) ?? {};
      if (!quote) return;
      const source = quotedTurn(messages.filter(item => item.id < id).map(item => turnOf(item, member)), quote.text);
      if (!source) { host.actions.jumpQuote?.(quote); return; }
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
  if (!question) returnUnjudged("side:", draftKey(scope, chat));
  const draft = question ? undefined : host.drafts.get(draftKey(scope, chat)) ?? readWords(draftKey(scope, chat));
  const held: SideDraft = draft ?? { text: "", files: [] };
  function keepDraft(text: string, files: WireAttachment[], failed = false, missing = held.missing): void {
    const key = draftKey(scope, chat);
    held.text = text;
    held.files = files;
    held.missing = missing;
    held.failed = failed;
    host.drafts.set(key, held);
    writeWords(key, held);
    keepFileReads(held, () => {
      if (!held.files.length && !held.missing?.length && !held.text && !held.quote && !held.recognizing && host.drafts.get(key) === held) host.drafts.delete(key);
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
    if (alive) writeWords(draftKey(scope, chat), { text: composer.unsent().text, quote: held.quote });
  }
  async function post(text: string, files: WireAttachment[], quote?: MessageQuote) {
    void page.sent();
    composer.prediction?.clear();
    report.replaceChildren();
    const requestId = crypto.randomUUID();
    const mine = actions.queue({ ...here(), requestId, text, sentAt: Date.now(), files: actions.files(files), quote });
    actions.rememberDraft(requestId, { text, files: files.map(file => ({ ...file, id: ++fileIds })), missing: [], quote });
    followRichScroll(scroll);
    posting++;
    const call = ask(mine, text, files, { requestId, quote });
    mine.admitted = call.then(opened => opened.session_id ?? requestId, () => requestId);
    draw();
    let opened: Opened;
    try { opened = await call; }
    catch (error) {
      if (actions.wasRetracted(requestId)) return;
      actions.remove(mine);
      if (alive) draw();
      throw error;
    } finally { posting--; }
    if (!alive || actions.wasRetracted(requestId)) return;
    mine.row = opened.id;
    if (opened.answered) actions.remove(mine);
    draw();
    void read();
  }
  async function send(text: string, quote?: MessageQuote): Promise<void> {
    try { await post(text, [], quote); }
    catch (error) { if (alive) toaster.info(describeError(error), composer.el); }
  }
  async function showSkillReport(): Promise<void> {
    if (await drawSkillReport(report, scroll, member.id, () => alive)) reportFrom = Math.max(0, ...turns().map(turn => turn.id));
  }
  const tools = host.actions.app && host.actions.update && {
    member: memberNow, update: host.actions.update, app: host.actions.app,
    manage: (tab: "tools" | "skills") => host.actions.manage?.(tab),
    commands: { sideChat: () => {}, go: (page: "settings", argument: PageArgument) => host.actions.app!.go(page, argument), send: (text: string) => void send(text), skillReport: () => void showSkillReport() },
    appCommands: ["usage", "skill-doctor"] as const,
    skillsRead: () => draw(),
    mentions: host.actions.mentions,
  };
  const composer = createChatComposer({
    pages: { thread, opened: () => page.shown()?.id, settled: refresh => { if (refresh) void read(); } },
    sideChat: true, member: tools, quoteId: () => held.quote, voiceScope: () => held, holdToTalk: host.holdToTalk,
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
        if (typedQuestion(text, files.length > 0) === null) throw new Error(t("agent.tooLong"));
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
          if (alive && !posting) { saved(); await read(); }
        } else await ordinary();
      } catch (error) {
        held.quote ??= quote;
        if (alive) { paintQuote(held.quote); composer.setTaskState("idle"); toaster.info(describeError(error), composer.el); wordsTimer = setTimeout(saveWords, 300); }
        else keepDraft([held.text, text].filter(Boolean).join("\n\n"), [...held.files, ...files], true);
        throw error;
      }
    },
    async stopTask() {
      const task = actions.composerTask(turns());
      if (!task) return;
      await actions.stopTask(task);
      if (alive) void read();
    },
  });
  pane.querySelector(".room-thread-dock")!.append(composer.el);
  composer.input.addEventListener("input", () => { clearTimeout(wordsTimer); wordsTimer = setTimeout(saveWords, 300); });
  const next = createNextMessage(composer.prediction ?? bindComposerPrediction(composer.input), {
    scope: () => String(member.id), conversation: () => chat, turns, own: () => true,
    typed: turn => turn.source !== "main" && (turn.source === "panel" || sourceOf(turn) === TYPED || sourceOf(turn) === VOICE),
    allowed: () => alive && !page.shown() && !peer && !composer.voicing && !composer.snapshot().files.length && !held.quote && !actions.here().length,
  });
  const settingsOff = host.actions.app?.onEvent?.(event => { if (event.type === "SettingsChanged") next.readSetting(); });
  actions.registerCancel();
  next.readSetting();
  const permission = typedPermission(pane, scroll, composer.input, () => toaster.info(t("perm.useCard"), composer.el), () => chat);
  const changed = () => { if (alive) { saved(); void read(); } };
  const stopQuestions = mountOwnerQuestions(thread, changed, () => ({ origin: composer.el, giveBack: text => composer.giveBack(text, []) }));
  const waiting = mountWaitingCards({ thread, scroller: scroll, memberOfCard: () => member, questions: () => standingQuestions(turns(), []),
    changed: read, reveal: () => read() });
  mountConversationCardActions(thread, host.settings, {
    takeover: () => host.actions.desktop?.().takeover(),
    refresh: read,
    async answer(button, approved, always) {
      await agentQuestionAnswer(button.dataset.card!, approved, always);
      changed();
    },
  });
  const drawOffers = mountOffers(thread, setQuote, item => send(item.text, item.quote), () => composer.el.inert || posting > 0);
  threads.set(pane, { id: () => chat, actions, state, turns, draw, setQuote, read, send });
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
    composer.setDraft(draft.text, draft.files, undefined, draft.failed, undefined, draft.missing);
    held.text = "";
    held.files = [];
    held.missing = undefined;
    if (draft.speech) composer.say(draft.speech);
    draft.speech = undefined;
  }
  function read(wait?: number): Promise<void> {
    const run: Promise<void> = fetch(wait, () => newest === run ? undefined : newest);
    if (!wait) newest = run;
    return run;
  }
  async function fetch(wait: number | undefined, superseding: () => Promise<void> | undefined): Promise<void> {
    if (!chat) return;
    const mine = ++reading, asked = chat;
    try {
      const known = seen, revision = composer.prediction?.revision ?? 0;
      const answer = await core<{ messages: Entry[]; seen: string; commands?: unknown[] }>("agent.history.side.read", { ...scope, chat_id: asked, wait_id: wait, seen });
      if (mine !== reading) return wait ? undefined : superseding();
      if (!alive || asked !== chat) return;
      const working = new Set(messages.filter(item => item.state === "running").map(item => item.id)), first = !messages.length;
      messages = answer.messages.filter(item => !item.turn || !actions.retracted(item.turn));
      commands = answer.commands?.length ?? 0;
      seen = answer.seen;
      const all = turns();
      actions.adoptSentPictures(all);
      actions.settle(all);
      actions.filter(sent => !sent.replaces && !messages.some(item => item.id === sent.row || item.turn && sentAs(item.turn, sent.requestId)) || !!sent.replaces && sent.row === undefined);
      const last = messages.find(item => item.state === "running" && item.turn?.status !== "queued") ?? messages.find(item => item.state === "running");
      if (!wait || last?.state !== "running" || known !== seen) {
        if (messages.some(item => item.state === "waiting") || background.questions().length) void background.load();
        composer.el.inert = false;
        draw();
      }
      if (first) next.opened(all, new Map());
      next.after(new Map(messages.filter(item => working.has(item.id) && item.state === "done").map(item => [turnOf(item, member).id, { revision }])));
      if (last) void read(last.id);
    } catch (error) {
      if (!alive || mine !== reading || actions.working || actions.rewinding) return;
      back();
      toaster.info(describeError(error), panel);
    }
  }
  if (chat) {
    header.querySelector<HTMLButtonElement>("[data-nav-back]")?.focus();
    composer.el.inert = true;
    void read();
  } else {
    composer.input.focus();
    if (quote) setQuote(quote);
    if (question) {
      composer.setDraft(question);
      composer.el.requestSubmit();
    }
  }
  return {
    setQuote, take,
    refresh(rows: Saved[]) {
      if (!chat || posting) return;
      if (rows.some(row => row.chat_id === chat)) void read();
      else if (actions.working || actions.here().length || composer.snapshot().text) restart();
      else back();
    },
    dispose() {
      alive = false;
      actions.dispose(); settingsOff?.();
      peer?.close(); background.dispose();
      selection.dispose(); page.dispose(); permission.dispose();
      threads.delete(pane); speechOff(); waiting.dispose(); stopQuestions();
      latest();
      release();
      translateOff();
      held.deliver = undefined;
      const snapshot = composer.unsent();
      clearTimeout(wordsTimer);
      writeWords(draftKey(scope, chat));
      if (composer.voicing || held.recognizing || held.quote || snapshot.text || snapshot.files.length || snapshot.missing?.length) keepDraft(snapshot.text, snapshot.files, snapshot.failed, snapshot.missing);
      drop.dispose();
      composer.dispose();
      pane.remove();
    },
  };
}

export function createSideChats(panel: HTMLElement, member: () => Member, people: PeopleLook, conversation: () => number | undefined, holdToTalk: () => boolean, actions: SideActions, settings: SidePanel["settings"], groups: SidePanel["groups"]) {
  const host: SidePanel = { people, groups, holdToTalk, drafts: new Map(), actions, settings };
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
    thread = host.current = undefined;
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
    if (quote && !question && thread) { thread.setQuote(quote); return; }
    thread?.dispose();
    head.hidden = scroll.hidden = true;
    thread = openThread(panel, member(), scope!, host, () => {
      leave();
      show();
      (section.querySelector<HTMLElement>(`[data-side-open="${chat ?? chats[0]?.chat_id}"]`) ??
        scroll.querySelector<HTMLElement>('[aria-selected="true"]'))?.focus({ preventScroll: true });
    }, () => void load(), chat, question, quote);
    host.current = thread;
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
