import { handOverSpeech, withSpeech } from "./spoken-draft";
import { keepFileReads } from "./composer-files";
import * as api from "./api";
import { keepPageAnswer, type SentAnswer } from "./page-answers";
import { createChatComposer } from "./chat-composer";
import { rememberLayerBack } from "./nav-history";
import { bindNavLayer } from "./nav-layers";
import { describeError } from "./format";
import { messageSwipe } from "./message-swipe";
import { timeMark } from "./message-times";
import { onLocaleChange, t } from "./i18n";
import { messageClipboardHTML, messagePlainText, ownerMessageHTML, pressedPart } from "./message-content";
import { mountConversationScroll } from "./conversation-scroll";
import { messagePlace } from "./message-place";
import { mountRichContent, preserveRichScroll, releaseRichScroll } from "./message-rich";
import { mountStageDrop } from "./attachments";
import { createAttachmentMedia } from "./attachment-media";
import { openMediaLightbox } from "./media-lightbox";
import { patchThread } from "./thread-diff";
import { conversationCardsHTML, messageActionsHTML, filesHTML, pictureActionsHTML, ownerBubbleHTML } from "./timeline";
import { onReplySpeechChanged, playReplySpeech, stopReplySpeech } from "./reply-speech";
import { copyPicture, pictureIdAt } from "./picture-message";
import { mountConversationCardActions } from "./conversation-card-actions";
import { mentionTargets } from "./team-mentions";
import { mountOwnerQuestions, questionWaits } from "./owner-questions";
import { createBackgroundQuestions } from "./background-questions";
import { carryTyped } from "./secret-card";
import { carryMoved } from "./typed-carry";
import { carryMail } from "./mail-card";
import { carryInlineSetup } from "./connection-setup";
import { faceHTML } from "./members";
import { memberColor, nameAccent } from "./owner-bubble";
import { mountPages } from "./page-card";
import { mountMessageMetadata, reactionControlHTML, withReactions } from "./message-metadata";
import type { AppContext, MembersList, RoomMessage, RoomPassage, WireAttachment } from "./types";
import { mountComposerQuote } from "./message-quote";
import { continuesRoomMessage, roomBubbles, roomDay, roomMessageParts, roomQuote, roomReplyHTML, roomSelection } from "./room-message";
import { coverRoomOpening, roomOrder } from "./room-order";
import { sendToRoom } from "./room-outbox";
import { copyButton, copyRich, esc, headerCloseButton, toaster } from "./ui";

interface SideDraft { quote?: RoomPassage; answer?: SentAnswer; pageId?: string; text: string; files: WireAttachment[]; failed?: boolean }
const waiting = new Map<number, SideDraft>(), openThreads = new Map<number, ReturnType<typeof createChatComposer>>();

function giveBack(thread: number, back: SideDraft): void {
  const here = openThreads.get(thread), held = waiting.get(thread);
  if (here) here.giveBack(back.text, back.files, back.pageId, !!back.failed);
  else if (back.text || back.files.length || back.answer || back.quote) {
    const draft = { ...held, ...back, pageId: held?.pageId ?? back.pageId, text: [held?.text, back.text].filter(Boolean).join("\n\n"), files: [...held?.files ?? [], ...back.files], failed: back.failed || held?.failed };
    waiting.set(thread, draft);
    const dropEmpty = () => {
      if (!draft.text && !draft.files.length && !draft.answer && !draft.quote && waiting.get(thread) === draft) waiting.delete(thread);
    };
    keepPageAnswer(draft, dropEmpty);
    keepFileReads(draft, dropEmpty);
  }
}

export async function openRoomThread(host: HTMLElement, app: AppContext, roomId: number, messageId: number, people: MembersList, changed: () => void, reopen?: () => void, signal?: AbortSignal, onRender?: () => void): Promise<() => void> {
  const opener = document.activeElement;
  const { thread_id: side } = await api.core<{ thread_id: number }>("rooms.thread_open", { room_id: roomId, message_id: messageId });
  if (signal?.aborted) return () => {};
  const pane = document.createElement("aside"); pane.className = "room-side-thread"; pane.setAttribute("aria-label", t("rooms.thread"));
  pane.innerHTML = `<header data-window-drag><b role="heading" aria-level="2">${esc(t("rooms.thread"))}</b>${headerCloseButton(t("common.close"), ' data-thread-close')}</header><div class="room-side-scroll"><div class="room-thread-origin"></div><ol class="thread"></ol></div><div class="room-thread-dock"></div>`;
  host.append(pane); host.classList.add("has-side-thread");
  let alive = true, generation = 0, messages: RoomMessage[] = [], onTheWay = 0;
  const scroll = pane.querySelector<HTMLElement>(".room-side-scroll")!;
  const thread = scroll.querySelector<HTMLElement>("ol")!, origin = scroll.querySelector<HTMLElement>(".room-thread-origin")!;
  messageSwipe(scroll, { can: () => true, to(line) {
    const message = messages.find(item => item.id === Number(line.dataset.sideMessage));
    if (message) setQuote({ ...roomQuote(message, people.members.find(person => person.id === message.member_id)?.name ?? t("members.title")), message_id: message.id });
  } });
  const drawn = new WeakMap<Element, string>();
  const carryTranscript = (before: Element, after: HTMLElement): (() => void) => {
    const restorePages = pagesHost.carry(before, after), restoreTyped = carryTyped(before, after), restoreMail = carryMail(before, after), restoreSetup = carryInlineSetup(before, after);
    return () => { before.before(after); restorePages(); restoreSetup(); before.remove(); restoreTyped(); restoreMail(); };
  };
  const media = createAttachmentMedia(pane, id => api.core("attachments.get", { id }));
  const render = (message: RoomMessage, before?: RoomMessage): string => {
    const continued = continuesRoomMessage(before, message);
    const member = people.members.find(person => person.id === message.member_id);
    const actions = messageActionsHTML(message.created, false, undefined, false, reactionControlHTML());
    const reply = roomReplyHTML(message.reply_reference, messages, id => people.members.find(person => person.id === id)?.name);
    const body = message.member_id === null
      ? `<div class="me"><div class="chat-message owner-message">${withReactions(ownerBubbleHTML(message.text.trim() ? ownerMessageHTML(message.text, "", mentionTargets(people)) : "", message.attachments, reply), message.reactions, message.member_reactions)}${actions}</div></div>`
      : `<div class="ra"${message.id !== parent?.id && message.status !== "running" && message.status !== "queued" ? ' data-reply="true"' : ""}${member ? ` style="--member-accent:${nameAccent(member)}"` : ""}><span class="ra-face"${member ? ` data-tooltip="${esc(member.name)}"` : ""}>${member ? faceHTML(member, 28) : ""}</span><div class="ra-body"><b class="au-room-author">${esc(member?.name ?? t("rooms.owner"))}</b>${roomBubbles(message, actions, mentionTargets(people), reply, "", "", filesHTML(message.attachments))}${message.turn ? conversationCardsHTML(message.turn, member?.name, pictureActionsHTML(actions)) : ""}</div></div>`;
    return `<li class="tn${message.member_id === null ? " is-owner-only" : ""}${continued ? " is-continued" : ""}" data-side-message="${message.id}"${timeMark(message.created)}>${body}</li>`;
  };
  let parent: RoomMessage | undefined;
  let replies: RoomMessage[] = [];
  const stopRich = mountRichContent(scroll);
  const latest = mountConversationScroll<RoomMessage>(scroll);
  const place = messagePlace<RoomMessage>(`room-thread:${roomId}:${side}`);
  const drawMessages = (opening = false): void => {
    if (opening) latest.locate(replies, render, place);
    preserveRichScroll(scroll, () => {
      if (!origin.firstElementChild) origin.innerHTML = '<ol class="thread"></ol>';
      const line = (message: RoomMessage, index: number, all: readonly RoomMessage[]) =>
        [...roomDay(message, all[index - 1] ?? (message === parent ? undefined : parent)), { key: String(message.id), html: render(message, all[index - 1]) }];
      patchThread(origin.firstElementChild as HTMLElement, parent ? line(parent, 0, [parent]) : [], drawn, { carry: carryTranscript, moved: carryMoved });
      patchThread(thread, replies.flatMap(line), drawn, { carry: carryTranscript, moved: carryMoved });
      media.sync();
      onRender?.();
      pagesHost.sync();
    }, true);
    latest.track(replies, render, m => m.member_id === null ? undefined :
      memberColor(people.members.find(p => p.id === m.member_id) ?? { id: m.member_id }));
    if (opening) latest.open();
  };
  let first = true;
  const refresh = async (): Promise<void> => {
    const mine = ++generation;
    const history = await api.roomMessages(roomId, undefined, side);
    if (!alive || mine !== generation) return;
    const page = roomOrder(history.messages);
    if (first) {
      await coverRoomOpening(page, row => place.from != null && row.id > place.from,
        before => api.roomMessages(roomId, before, side), () => alive && mine === generation);
      if (!alive || mine !== generation) return;
    }
    parent = history.parent ?? undefined;
    replies = [...replies.filter(row => page.length >= 100 && row.id < page[0]!.id), ...page];
    messages = parent ? [parent, ...replies] : replies;
    drawMessages(first);
    first = false;
    composer.setTaskState(history.messages.some(message => message.status === "running") || ["queued", "running"].includes(history.exchange?.state ?? "") ? "running" : "idle");
    await questions.load();
  };
  const dock = pane.querySelector<HTMLElement>(".room-thread-dock")!;
  const pagesHost = mountPages(scroll, { place: (id, text) => composer.placePageText(id, text),
    shell: { fold: () => composer.pageChanged(), unfold: () => composer.pageChanged() },
    people: () => ({ nameOf: id => people.members.find(person => person.id === id)?.name ?? "", colorOf: id => memberColor(people.members.find(person => person.id === id) ?? { id }) }) });
  let quote = waiting.get(side)?.quote;
  const composer = createChatComposer({
    quoteId: () => quote,
    holdToTalk: () => app.device().dictation_mode === "hold",
    pages: {
      thread: pane, opened: () => pagesHost.shown()?.id,
      settled(refreshThread) {
        if (refreshThread) void refresh().catch(error => toaster.info(describeError(error), composer.el));
      },
    },
    history: () => api.agentSent({ room_id: roomId }),
    placeholder: () => t("rooms.threadReply"),
    voiceScope: () => `thread:${roomId}:${side}`,
    handOver: keep => {
      const typed = { ...composer.snapshot(), quote };
      if (keep || typed.pageId) return speech => {
        if (!speech) return;
        const here = openThreads.get(side);
        if (here) here.say(speech);
        else {
          const held = waiting.get(side);
          if (held) held.text = withSpeech(held, speech).text;
          else giveBack(side, { text: speech, files: [] });
        }
      };
      quote = undefined;
      composer.setDraft("");
      return handOverSpeech(typed, words => { void deliver(words).then(changed, () => {}); }, words => giveBack(side, words));
    },
    send: async (text, files) => {
      if (!text.trim() && !files.length) return;
      void pagesHost.sent();
      composer.setTaskState("running");
      const sent = quote;
      quote = undefined;
      paintQuote();
      await deliver({ text, files, quote: sent });
      if (alive) { await refresh().catch(error => toaster.info(describeError(error), composer.el)); changed(); }
    },
    stopTask: async () => { await api.roomStop(roomId, side); if (alive) await refresh(); },
  });
  async function deliver({ text, files, quote: sent }: SideDraft): Promise<void> {
    onTheWay++;
    try { await sendToRoom({ room: roomId, thread: side, text, files, quote: sent }); }
    catch (error) {
      toaster.info(describeError(error), composer.el);
      if (alive) { quote ??= sent; paintQuote(quote); composer.setTaskState("idle"); }
      else giveBack(side, { text, files, quote: sent, failed: true });
      throw error;
    } finally { onTheWay--; }
  }
  const held = waiting.get(side);
  waiting.delete(side);
  if (held) composer.setDraft(held.text, held.files, held.pageId, held.failed, held.answer);
  openThreads.set(side, composer);
  dock.append(composer.el);
  function setQuote(next?: RoomPassage): void {
    quote = next;
    paintQuote(quote);
    composer.input.focus();
  }
  const paintQuote = mountComposerQuote(composer.el, () => setQuote(), true);
  paintQuote(quote);
  const selection = roomSelection(pane, scroll, () => alive && !pagesHost.shown(), () => messages,
    id => people.members.find(person => person.id === id)?.name, (_, passage) => setQuote(passage));
  const drop = mountStageDrop(pane, () => composer.el, files => { if (alive) composer.addFiles(files); });
  const questions = createBackgroundQuestions({
    memberId: () => 0, roomId: () => roomId, threadId: () => side, changed,
    asker: question => people.members.find(person => person.id === question.member_id)?.name ?? null,
  });
  const questionSlot = document.createElement("div");
  questionSlot.className = "ra-bgq";
  questionSlot.append(questions.element);
  dock.prepend(questionSlot);
  mountConversationCardActions(pane, () => app.go("settings", "connections"));
  const stopOwner = mountOwnerQuestions(pane, () => { void refresh().catch(error => toaster.info(describeError(error), composer.el)); }, () => ({ origin: composer.el, giveBack: text => giveBack(side, { text, files: [] }) }));
  const unmount = mountMessageMetadata(pane, button => {
    const message = messages.find(item => item.id === Number(button.closest<HTMLElement>("[data-side-message]")?.dataset.sideMessage));
    return message ? { reactions: message.reactions ?? [], react: (emoji, active) => api.core("rooms.react", { room_id: roomId, message_id: message.id, emoji, active }) } : null;
  }, () => { void refresh().catch(error => toaster.info(describeError(error), composer.el)); }, error => toaster.info(describeError(error), composer.el));
  async function jump(id: number) {
    if (parent?.id !== id && !replies.some(row => row.id === id)) {
      const mine = generation, page = replies.slice(0, 100);
      await coverRoomOpening(page, first => first.id > id,
        before => api.roomMessages(roomId, before, side), () => alive && generation === mine);
      if (!alive || generation !== mine) return;
      replies = [...page, ...replies.slice(100)];
      messages = parent ? [parent, ...replies] : replies;
      drawMessages();
    }
    releaseRichScroll(scroll);
    scroll.querySelector(`[data-side-message="${id}"]`)?.scrollIntoView({ block: "center" });
  }
  pane.addEventListener("click", event => {
    const source = (event.target as Element).closest<HTMLElement>('[data-room-act="jump-reply"]');
    if (source && source.closest("[data-side-message]")?.parentElement === thread) {
      event.stopPropagation();
      void jump(Number(source.dataset.message)).catch(error => toaster.info(describeError(error), pane));
      return;
    }
    const button = (event.target as Element).closest<HTMLElement>('[data-act="copy-message"], [data-act="copy-picture"], [data-act="attachment-image"], [data-act="read-aloud"]');
    if (!button) return;
    event.stopPropagation();
    if (button.dataset.act === "attachment-image") { media.show(button, src => openMediaLightbox(button, src, media.picture)); return; }
    if (button.dataset.act === "copy-picture") {
      const picture = pictureIdAt(button);
      if (picture) void copyButton(button, () => copyPicture(() => api.core<{ mime: string; data: string }>("attachments.get", { id: picture }))).catch(error => toaster.info(describeError(error), composer.el));
      return;
    }
    const message = messages.find(message => message.id === Number(button.closest<HTMLElement>('[data-side-message]')?.dataset.sideMessage));
    const part = message && roomMessageParts(message)[Number(button.closest<HTMLElement>("[data-room-part]")?.dataset.roomPart ?? 0)];
    if (button.dataset.act === "read-aloud") {
      if (part) void playReplySpeech(button, messagePlainText(part, true, undefined, true));
      return;
    }
    const said = part && message?.member_id !== null ? pressedPart(button, part) ?? part : part;
    const scope = button.closest(".ans-line") ?? button.closest(".chat-message");
    if (message && said !== undefined) void copyButton(button, message.member_id === null ? said : () => copyRich(messagePlainText(said, true, undefined, false, scope), messageClipboardHTML(said, scope))).catch(error => toaster.info(describeError(error), composer.el));
  });
  const stopSpeechChanges = onReplySpeechChanged(drawMessages);
  const stopLocale = onLocaleChange(() => {
    pane.setAttribute("aria-label", t("rooms.thread"));
    pane.querySelector("header > b")!.textContent = t("rooms.thread");
    const close = pane.querySelector<HTMLElement>("[data-thread-close]")!;
    close.title = t("common.close");
    close.setAttribute("aria-label", close.title);
    drawMessages();
    paintQuote(quote);
  });
  const unsubscribe = app.onEvent(event => { if (event.type === "WorkerChanged" || (event.type === "RoomsChanged" && event.room_id === roomId) || (event.type === "AgentTurn" && messages.some(message => message.turn_id === event.turn_id))) void refresh().catch(error => toaster.info(describeError(error), composer.el)); });
  const close = (): void => {
    if (!alive) return;
    alive = false; generation++;
    signal?.removeEventListener("abort", close);
    drop.dispose();
    unsubscribe(); stopLocale(); stopSpeechChanges(); unmount(); stopOwner(); latest(); stopRich();
    questions.dispose(); pagesHost.dispose();
    selection.dispose(); composer.stopVoice(); openThreads.delete(side); giveBack(side, { ...composer.snapshot(), quote });
    composer.dispose(); media.reset(); stopReplySpeech(pane);
    pane.remove(); host.classList.remove("has-side-thread"); changed();
  };
  signal?.addEventListener("abort", close, { once: true });
  bindNavLayer(pane, () => {
    if (questions.questions().length || questionWaits(messages.flatMap(message => message.turn ? [message.turn] : []))) return;
    const draft = composer.snapshot();
    if (onTheWay || quote || draft.text || draft.pageId || composer.el.querySelector(".cmp-chip")) {
      composer.input.focus();
      return;
    }
    const leave = (): void => {
      close();
      if (opener instanceof HTMLElement && host.contains(opener)) opener.focus({ preventScroll: true });
    };
    if (reopen) rememberLayerBack(leave, reopen); else leave();
  });
  pane.querySelector("[data-thread-close]")!.addEventListener("click", close);
  try { await refresh(); if (alive && !document.activeElement?.closest(".ra-find")) composer.input.focus(); } catch (error) { close(); throw error; }
  return close;
}
