import { plainReplies } from "../shared/anime";
import { cancelGesture } from "../shared/cancel-gesture";
import * as api from "./api";
import { adoptPicture } from "./media-cache";
import { fileKind } from "./attachments";
import { showDisclosure } from "./card";
import { mergeDrafts, type ComposerDraft, type ComposerFile } from "./composer-drafts";
import { wholeLinks } from "./composer-links";
import { composioAction, composioText } from "./composio-result";
import { contextMenuTarget } from "./context-menu";
import { newestMatch, sourceOf, turnMessageOrder, waitingTurn } from "./conversation";
import { MORE_EMOJI, openEmojiPicker } from "./emoji-picker";
import { describeError } from "./format";
import { t } from "./i18n";
import { openActions } from "./member-column";
import { messageClipboardHTML, messagePlainText, partOfReply, pressedPart } from "./message-content";
import { carryEditor, lastOwnerTurnId, ownerEditable } from "./message-edit";
import { menuReactionsHTML, ownReaction } from "./message-metadata";
import { messageSwipe } from "./message-swipe";
import { holdRichPlace, richScrollFollows } from "./message-rich";
import { earlierMessage, rewindItem, rewindMessage, rewindRefusal, showReadNotice } from "./message-rewind";
import { messageSelection } from "./message-selection";
import { bindNavLayer } from "./nav-layers";
import { copyStoredPicture, mediaAttachment, mediaPicture, mediaVideo, pictureQuote } from "./picture-message";
import { publicEventText } from "./public-event";
import { raphaelName } from "./raphael";
import { playReplySpeech } from "./reply-speech";
import { forgetReruns, isLive, parseMediaPayload, requestRerun, requestStop, stepsOpen, stoppableWork, type TimelineState, type TurnLook } from "./timeline";
import type { AgentTurn, MessageQuote, OwnerQuestion, TurnAttachment, WireAttachment } from "./types";
import { copyButton, copyRich, toaster } from "./ui";

export const TYPED_MAX_CHARS = 100_000;
const OPEN_HANDOFF = new Set(["queued", "running", "waiting"]);

export function typedQuestion(words: string, withFiles = false): string | null {
  const text = words.trim();
  if ((text === "" && !withFiles) || text.length > TYPED_MAX_CHARS) return null;
  return text;
}

export const wireAttachments = (files: readonly ComposerFile[]): WireAttachment[] => files.map(({ name, mime, data, stored_id }) => ({ name, mime, data, ...(stored_id ? { stored_id } : {}) }));

export const sendsOnEnter = (e: Pick<KeyboardEvent, "key" | "shiftKey" | "isComposing" | "keyCode">): boolean =>
  e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229;

export const sentAs = (turn: Pick<AgentTurn, "session_id">, requestId: string): boolean =>
  turn.session_id === requestId || !!turn.session_id?.endsWith(":" + requestId);

export interface Place { member: number; conversationId?: number; chat?: string }

export interface Outgoing extends Place {
  key: string;
  requestId: string;
  text: string;
  sentAt: number;
  files: TurnAttachment[];
  quote?: MessageQuote;
  replaces?: AgentTurn;
  admitted?: Promise<string>;
  row?: number;
}

export interface AskOptions { requestId: string; replaceTurnId?: number; resumeTurnId?: number; quote?: MessageQuote }

export interface ThreadHost {
  thread: HTMLElement;
  scroller: HTMLElement;
  state: TimelineState;
  drawn: WeakMap<Element, string>;
  place(): Place;
  key(): string;
  shows(place: Place): boolean;
  visible(): boolean;
  alive(): boolean;
  turns(): AgentTurn[];
  hasLaterTurns?(): boolean;
  pending(): OwnerQuestion[];
  look(): TurnLook;
  render(follow?: boolean): void;
  settled(place: Place, fromEvent?: boolean): Promise<void>;
  drop(place: Place, gone: (turn: AgentTurn) => boolean): void;
  emptied?(place: Place): Place;
  ask(place: Place, text: string, files: WireAttachment[], options: AskOptions): Promise<unknown>;
  session?(place: Place, requestId: string): string | undefined;
  greet?(member: number): Promise<unknown>;
  giveBack(draft: ComposerDraft, place: Place, focus?: boolean): void;
  nextStep(turnId: number, text: string): Promise<void>;
  reply(quote: MessageQuote): void;
  nameOf(member: number): string;
  busy?(): boolean;
  searchClosed?(): void;
  asked?(): unknown;
  declineAsked?(asked: unknown): void;
  retracted?(place: Place, turn: AgentTurn | undefined, pending: boolean): void;
  asking?(member: number, on: boolean): void;
  sending?(): void;
  nextFileId(): number;
}

export interface ComposerTask { key: string; state: "running" | "ack"; stop(): Promise<unknown> }

interface MessageSource { turn: AgentTurn; key: string; text: string; markdown: boolean; picture?: TurnAttachment; video?: TurnAttachment; file?: TurnAttachment }

type StopAnswer = Awaited<ReturnType<typeof api.agentStop>> | undefined;

export function outgoingFiles(sending: readonly (WireAttachment & { size?: number })[], pictures: WeakMap<TurnAttachment, HTMLImageElement>): TurnAttachment[] {
  return sending.map(({ name, mime, data, size }) => {
    const file: TurnAttachment = { name, mime, size, preview: fileKind(mime) !== "file" && data ? `data:${mime};base64,${data}` : undefined };
    if (file.preview && fileKind(mime) === "image") {
      const image = new Image();
      image.src = file.preview;
      void image.decode().catch(() => { });
      pictures.set(file, image);
    }
    return file;
  });
}

export function mountThreadActions(host: ThreadHost) {
  const { thread, scroller, state } = host;
  let outgoing: Outgoing[] = [];
  let count = 0;
  const drafts = new Map<string, ComposerDraft>();
  const sentPictures = new WeakMap<TurnAttachment, HTMLImageElement>();
  const details = new Set<number>();
  const shownVersions = new Map<string, { version: number; versions: number }>();
  const versionTurns = new Map<string, AgentTurn>();
  const retracting = new Set<string>();
  const retracted = new Set<string>();
  const regenerating = new Set<number>();
  let unfinishedError: { id: number; text: string } | null = null;
  let bubbleEdit: { key: string; draft: ComposerDraft; followingFrom?: number } | null = null, rewinding = false, rewinds = 0, working = 0;

  const versionKey = (turnId: number): string => `${host.key()}:${turnId}`;
  const belongs = (sent: Outgoing): boolean => host.shows(sent);
  const sessionOf = (sent: Outgoing): string | Promise<string> => sent.admitted ?? host.session?.(sent, sent.requestId) ?? sent.requestId;
  const pendingAt = (control: HTMLElement): Outgoing | undefined => {
    const session = control.closest<HTMLElement>("[data-session]")?.dataset.session;
    return session ? outgoing.find(item => item.requestId === session) : undefined;
  };
  const wasRetracted = (requestId: string): boolean => [...retracted].some(session => session === requestId || session.endsWith(":" + requestId));

  function queue(sent: Omit<Outgoing, "key">): Outgoing {
    const mine = { ...sent, key: `out:${++count}` };
    outgoing.push(mine);
    return mine;
  }
  const remove = (sent: Outgoing): void => { outgoing = outgoing.filter(item => item !== sent); };

  function adoptSentPictures(got: readonly AgentTurn[]): void {
    for (const going of outgoing) {
      const turn = got.find(item => sentAs(item, going.requestId));
      going.files.forEach((file, at) => {
        const stored = turn?.attachments?.[at], image = sentPictures.get(file);
        if (image && file.preview && stored?.id && stored.name === file.name) adoptPicture(stored.id, file.preview, image);
      });
    }
  }

  function settle(turns: readonly AgentTurn[]): void {
    for (const turn of turns) if (turn.task && !isLive(turn.task)) state.stopping.delete(turn.task.id);
    for (const id of state.sendingNow) if (!turns.some(turn => turn.id === id && (turn.status === "queued" || turn.steering))) state.sendingNow.delete(id);
    forgetReruns(state, turns);
  }

  function shownTurn(turn: AgentTurn): AgentTurn {
    const versions = turn.versions ?? 1, key = versionKey(turn.id);
    const pick = versions > 1 ? shownVersions.get(key) : undefined;
    if (!pick) return turn;
    if (pick.versions !== versions || pick.version >= versions) { shownVersions.delete(key); return turn; }
    return versionTurns.get(`${key}:${versions}:${pick.version}`) ?? turn;
  }

  const lastOwnerId = (): number | undefined => lastOwnerTurnId(host.turns(), host.hasLaterTurns?.() || outgoing.some(sent => belongs(sent) && !sent.replaces));
  const editable = (turn: AgentTurn): boolean => ownerEditable(turn, lastOwnerId() === turn.id);

  function showLastEdit(): void {
    const last = String(lastOwnerId() ?? "");
    for (const edit of thread.querySelectorAll<HTMLElement>('.owner-message [data-act="edit-message"]')) edit.hidden = edit.closest<HTMLElement>(".tn")?.dataset.id !== last;
  }

  function unfinished(last: AgentTurn | undefined): { unfinishedTurnId?: number; unfinishedError?: string } {
    const id = last?.unfinished_cause && !regenerating.has(last.id) && !outgoing.some(belongs) ? last.id : undefined;
    return { unfinishedTurnId: id, unfinishedError: unfinishedError && unfinishedError.id === id ? unfinishedError.text : undefined };
  }

  function carry(node: Element, made: Element): () => void {
    const bubble = node.querySelector(".owner-message:not([data-msg-editor]) .bubble");
    const next = made.querySelector(".owner-message:not([data-msg-editor]) .bubble");
    if (bubble && next) {
      if (!bubble.isEqualNode(next)) bubble.replaceChildren(...next.childNodes);
      next.replaceWith(bubble);
    }
    return carryEditor(node, made);
  }

  function rememberLine(control: HTMLElement): void {
    const line = control.closest<HTMLElement>("[data-key]");
    if (line) host.drawn.delete(line);
  }

  function toggleSteps(button: HTMLElement): void {
    const id = Number(button.closest<HTMLElement>(".tn")?.dataset.id);
    const turn = host.turns().find(candidate => candidate.id === id);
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

  function toggleDraftDone(button: HTMLElement): void {
    const box = button.closest<HTMLElement>(".draft-done");
    const list = box?.querySelector<HTMLElement>(".draft-done-list");
    if (!box || !list) return;
    const id = Number(box.dataset.draftDone ?? button.closest<HTMLElement>(".tn")?.dataset.id);
    const next = Boolean(list.hidden);
    list.hidden = !next;
    box.classList.toggle("is-open", next);
    showDisclosure(button, next);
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

  function messageSource(control: HTMLElement): MessageSource | null {
    const id = Number(control.closest<HTMLElement>(".tn[data-id]")?.dataset.id);
    const live = host.turns().find(item => item.id === id), turn = live && shownTurn(live);
    const key = control.closest<HTMLElement>("[data-message]")?.dataset.message;
    if (!turn || !key) return null;
    if (key === "question") return { turn, key, text: turn.question, markdown: false };
    const message = turnMessageOrder(turn).find(item => String(item.seq) === key);
    if (key !== "reply" && !message) return null;
    if (message?.kind === "event") return { turn, key, text: publicEventText(message), markdown: false };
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
    const pending = pendingAt(control);
    if (!source && !pending) return;
    const picture = source?.picture, scope = control.closest(whole ? ".chat-message" : ".ans-line");
    const part = whole || !source?.markdown ? undefined : pressedPart(control, composioText(source.text, composioAction(source.turn)));
    const rich = part ?? (source?.markdown ? source.text : undefined);
    const words = !source ? pending!.text : source.key === "question" ? source.text : messagePlainText(rich ?? source.text, source.markdown, undefined, false, scope);
    try { await copyButton(control, picture ? () => copyStoredPicture(picture.id ?? "", picture.name) : rich === undefined ? words : () => copyRich(words, messageClipboardHTML(rich, scope))); }
    catch (err) { toaster.info(describeError(err)); }
  }

  function replyMessage(control: HTMLElement): void {
    const source = messageSource(control);
    const pending = pendingAt(control);
    if (!source && !pending) return;
    host.reply({ text: source ? messagePlainText(source.text, source.markdown) : pending!.text,
      author: !source || source.key === "question" ? t("chat.you") : host.nameOf(source.turn.task_step?.member_id ?? source.turn.member_id ?? host.place().member) });
  }
  messageSwipe(scroller, { can: message => { const source = messageSource(message); return !!source && !source.file; }, to: replyMessage });

  const workingNow = (): boolean => outgoing.some(belongs) || !!host.busy?.() || host.turns().some(item => item.status === "running"
    || item.status === "confirm" || isLive(item.task) || item.task?.state === "waiting" || waitingTurn(item) || !!item.handoffs?.some(handoff => OPEN_HANDOFF.has(handoff.state)));

  function rewind(source: MessageSource, last: AgentTurn): void {
    const place = host.place();
    rewinding = true; rewinds++; working++;
    const from = source.turn.read_id ?? source.turn.id, here = (): boolean => host.visible() && host.shows(place);
    void rewindMessage(source.turn, last).then(async returned => {
      if (here()) host.searchClosed?.();
      host.drop(place, item => item.id > 0 && (item.read_id ?? item.id) >= from);
      host.giveBack(await draftFor(returned, true), host.emptied?.(place) ?? place);
    }).catch(error => toaster.info(rewindRefusal(error) ?? describeError(error)))
      .then(() => here() ? host.settled(place) : undefined).finally(() => { rewinding = false; working--; });
  }

  function messageMenu(control: HTMLElement): void {
    const source = messageSource(control);
    const pending = !source && !!pendingAt(control);
    if (!source && !pending) return;
    const owner = !source || source.key === "question";
    const message = control.closest<HTMLElement>(".chat-message");
    const items: Parameters<typeof openActions>[1][number][] = [];
    const pointed = contextMenuTarget(), inside = !!pointed && !!message?.contains(pointed);
    const selected = messageSelection(message);
    const near = inside ? pointed! : control;
    const form = near.closest<HTMLElement>(".rich-form");
    const piece = form ?? near.closest(".rich-block")?.querySelector<HTMLElement>(':scope > .rich-head [data-rich-act="copy-table"], :scope > .rich-head [data-rich-act="copy-source"]')
      ?? near.closest(".ans-line")?.querySelector<HTMLElement>(':scope > .message-actions [data-act="copy-message"]') ?? null;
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
    if (owner ? selected || piece : source?.markdown && (selected ? selected.partial : partOfReply(piece, message))) items.push({ id: "copy-whole", label: t("chat.copyWhole"), icon: "copy" });
    if (source && !owner && control.dataset.regenerate === "true" && host.look().regenerateTurnId === source.turn.id && source.turn.route !== "greeting") items.push({ id: "regenerate", label: t("chat.regenerate"), icon: "refresh" });
    const ownerAct = pending ? "cancel" : control.dataset.ownerAct;
    if (source && ownerAct && owner && editable(source.turn)) items.push({ id: "edit", label: t("chat.edit"), icon: "pencil" });
    const turns = host.turns(), last = newestMatch(turns, turn => turn.id > 0);
    if (owner && source && last && !state.bubbleEditing && !rewinding && earlierMessage(source.turn, turns)) items.push(rewindItem(workingNow()));
    if (ownerAct === "cancel") items.push({ id: "cancel", label: t("common.cancel"), icon: "x" });
    const reactionKey = owner ? "owner" : source?.key ?? "";
    const reactions = source && !source.file && source.turn.id > 0 ? ownReaction(source.turn.reactions?.[reactionKey]) : null;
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
      else if (pick === "rewind" && workingNow()) toaster.info(t("chat.rewindBusy"));
      else if (pick === "rewind" && source && last && !state.bubbleEditing && !rewinding) rewind(source, last);
      else if (pick === "cancel") void cancelMessage(control);
      else if (pick === "copy" && selected) void copyButton(whole, owner ? selected.text : () => copyRich(selected.text, selected.html));
      else if (pick === "copy" && form) void copyButton(whole, form.dataset.source ?? "").catch(error => toaster.info(describeError(error)));
      else if (pick === "copy" && piece) piece.click();
      else void copyMessage(whole, true);
    }, reactions && source ? { html: menuReactionsHTML(reactions), onPick: lead => {
      const react = (emoji: string): void => {
        void reactToMessage(source.turn, reactionKey, emoji, !reactions.includes(emoji))
          .then(() => host.settled(host.place())).catch(err => toaster.info(describeError(err)));
      };
      if (lead === MORE_EMOJI) openEmojiPicker(control, reactions, react);
      else react(lead);
    } } : undefined, "below");
  }

  function reactToMessage(turn: AgentTurn, message_key: string, emoji: string, active: boolean) {
    const chat = host.place().chat;
    return api.core("agent.react", { member_id: turn.member_id ?? 0, conversation_id: turn.conversation_id, turn_id: turn.id,
      ...(chat ? { chat_id: chat } : {}), message_key, emoji, active });
  }

  function reactionSource(control: HTMLElement) {
    const source = messageSource(control);
    if (!source) return null;
    const { turn, key } = source, messageKey = key === "question" ? "owner" : key;
    return { reactions: turn.reactions?.[messageKey] ?? [], react: (emoji: string, active: boolean) => reactToMessage(turn, messageKey, emoji, active) };
  }

  async function continueTurn(id: number): Promise<void> {
    if (regenerating.has(id)) return;
    const place = host.place();
    unfinishedError = null;
    regenerating.add(id);
    host.render(true);
    try {
      await host.ask(place, "", [], { requestId: crypto.randomUUID(), resumeTurnId: id });
    } catch (error) {
      unfinishedError = { id, text: describeError(error) };
    } finally {
      if (host.visible() && host.shows(place)) await host.settled(place);
      regenerating.delete(id);
      if (host.visible()) host.render();
    }
  }

  async function regenerate(control: HTMLElement): Promise<void> {
    const source = messageSource(control);
    const latest = host.look().regenerateTurnId;
    if (!source || latest === undefined || latest !== source.turn.id && !(source.turn.status === "error" && control.classList.contains("rerun"))) return;
    await regenerateTurn(source.turn);
  }

  async function regenerateTurn(turn: AgentTurn): Promise<void> {
    if (sourceOf(turn) === "continuation" && turn.status === "error") {
      if (host.look().regenerateTurnId === turn.id) await continueTurn(turn.id);
      return;
    }
    const place = host.place(), member = place.member;
    if (turn.route === "greeting") {
      if (turn.status !== "error" || !host.greet) return;
      regenerating.add(turn.id); host.render(true);
      try {
        await host.greet(member);
        if (host.visible() && host.place().member === member) await host.settled(place);
      } catch (err) { toaster.info(describeError(err)); }
      finally { regenerating.delete(turn.id); host.render(true); }
      return;
    }
    const requestId = crypto.randomUUID();
    const draft = await draftFor(turn, true);
    if (!host.alive() || !host.shows(place)) return;
    if (draft.missing.length) { host.giveBack(draft, place); toaster.info(t("chat.reattach")); return; }
    host.sending?.();
    regenerating.add(turn.id);
    rememberDraft(requestId, draft);
    const mine = queue({ ...place, requestId, text: turn.question, sentAt: Date.now(),
      files: draft.files.map(({ name, mime, size, stored_id }) => ({ id: stored_id, name, mime, size })), quote: draft.quote, replaces: turn });
    host.render(true);
    host.asking?.(member, true);
    try {
      await host.ask(place, turn.question, wireAttachments(draft.files), { requestId, replaceTurnId: turn.id, ...(draft.quote ? { quote: draft.quote } : {}) });
      await host.settled(place);
    } catch (err) { toaster.info(describeError(err)); }
    finally {
      host.asking?.(member, false);
      regenerating.delete(turn.id);
      remove(mine);
      if (host.visible()) host.render();
    }
  }

  function rememberDraft(id: string, draft: ComposerDraft): void {
    drafts.set(id, draft);
    const bytes = (): number => [...drafts.values()].reduce((sum, item) => sum + item.files.reduce((size, file) => size + file.data.length, 0), 0);
    while (drafts.size > 1 && (drafts.size > 20 || bytes() > 64 * 1024 * 1024)) drafts.delete(drafts.keys().next().value!);
  }

  const storedDraft = (session: string): ComposerDraft | undefined => drafts.get(session) ?? drafts.get(session.slice(session.lastIndexOf(":") + 1));

  async function draftFor(turn: Pick<AgentTurn, "session_id" | "question" | "attachments" | "quote">, asStored = false): Promise<ComposerDraft> {
    const cached = asStored ? undefined : storedDraft(turn.session_id ?? "");
    if (cached) return cached;
    const draft: ComposerDraft = { text: turn.question, files: [], missing: [], quote: turn.quote ?? undefined };
    for (const file of turn.attachments ?? []) {
      if (file.id) {
        try {
          if (asStored || (file.size ?? 0) > 4 * 1024 * 1024) {
            const stored = await api.core<{ mime: string; size: number }>("attachments.info", { id: file.id });
            draft.files.push({ id: host.nextFileId(), name: file.name, mime: stored.mime, data: "", stored_id: file.id, size: stored.size });
            continue;
          }
          const stored = await api.core<{ mime: string; data: string }>("attachments.get", { id: file.id });
          if (typeof stored.data !== "string" || typeof stored.mime !== "string") throw new Error("unavailable");
          const size = file.size ?? Math.floor(stored.data.length * 3 / 4) - (stored.data.endsWith("==") ? 2 : stored.data.endsWith("=") ? 1 : 0);
          draft.files.push({ id: host.nextFileId(), name: file.name, mime: stored.mime, data: stored.data, size });
          continue;
        } catch {
        }
      }
      draft.missing.push({ ...file });
    }
    return draft;
  }

  const editSendable = (text: string, draft: ComposerDraft): boolean => draft.missing.length === 0 && typedQuestion(text, draft.files.length > 0) !== null;
  const holdBubble = (turnId?: number): void => holdRichPlace(scroller, () => thread.querySelector(`.tn[data-id="${turnId}"] .owner-message :is(.owner-content, .bubble)`), () => host.render());

  async function editMessage(control: HTMLElement): Promise<void> {
    const source = messageSource(control);
    if (!source || source.key !== "question" || !editable(source.turn)) return;
    await editInBubble(source.turn);
  }

  async function editInBubble(turn: AgentTurn): Promise<void> {
    if (state.bubbleEditing?.turnId === turn.id) { focusEditor(); return; }
    const place = host.place(), key = host.key(), started = rewinds;
    const draft = rewinding ? undefined : await draftFor(turn);
    if (!draft || rewinding || rewinds !== started || !host.shows(place) || host.key() !== key || !host.turns().some(item => item.id === turn.id)) return;
    openEditor(turn.id, draft);
  }

  const bubbleEditTarget = (focused: boolean) => {
    const field = thread.querySelector<HTMLTextAreaElement>("[data-edit-input]");
    const cancel = field?.closest("[data-msg-editor]")?.querySelector<HTMLElement>('[data-act="edit-cancel"]');
    return host.visible() && state.bubbleEditing && bubbleEdit && field && cancel && (!focused || document.activeElement === field) ? {
      key: `bubble-edit:${state.bubbleEditing.turnId}`, immediate: field.value === bubbleEdit.draft.text, button: cancel, hint: t("common.cancelAgain"),
      cancel: () => closeEditor(),
    } : null;
  };

  function openEditor(turnId: number, draft: ComposerDraft): void {
    const carried: ComposerDraft = { ...draft, files: [...draft.files], missing: draft.missing.map(file => ({ ...file })) };
    bubbleEdit = { key: host.key(), draft: carried, followingFrom: richScrollFollows(scroller) ? scroller.scrollTop : undefined };
    bindNavLayer(thread, () => cancelGesture().pressTarget(bubbleEditTarget(false)), {
      active: () => bubbleEdit !== null && state.bubbleEditing != null && host.visible(),
    });
    shownVersions.delete(versionKey(turnId));
    state.bubbleEditing = { turnId, text: carried.text, missing: carried.missing, sendable: editSendable(carried.text, carried) };
    holdBubble(turnId);
    focusEditor();
  }

  function closeEditor(redraw = true): void {
    if (!state.bubbleEditing && !bubbleEdit) return;
    const turnId = state.bubbleEditing?.turnId; state.bubbleEditing = null; bubbleEdit = null;
    if (redraw) holdBubble(turnId);
  }

  function checkEditor(): void {
    if (!state.bubbleEditing) return;
    const edited = host.turns().find(turn => turn.id === state.bubbleEditing!.turnId);
    if (bubbleEdit?.key !== host.key() || !edited || !editable(edited)) { state.bubbleEditing = null; bubbleEdit = null; }
  }

  function focusEditor(): void {
    const field = thread.querySelector<HTMLTextAreaElement>("[data-edit-input]");
    if (!field) return;
    field.focus({ preventScroll: true }); field.setSelectionRange(field.value.length, field.value.length);
    field.closest("[data-msg-editor]")?.scrollIntoView({ block: "nearest" });
  }

  async function sendBubbleEdit(): Promise<void> {
    const editing = state.bubbleEditing, held = bubbleEdit;
    if (!editing || !held || held.key !== host.key()) return;
    if (held.draft.missing.length > 0) { toaster.info(t("chat.reattach")); return; }
    const text = typedQuestion(wholeLinks(editing.text), held.draft.files.length > 0);
    if (text === null) {
      if (editing.text.trim() !== "") toaster.info(t("agent.tooLong"));
      return;
    }
    const place = host.place(), member = place.member, requestId = crypto.randomUUID(), sending = held.draft.files;
    host.sending?.();
    const draft: ComposerDraft = { ...held.draft, text: editing.text, missing: [] };
    rememberDraft(requestId, draft);
    const mine = queue({ ...place, requestId, text, sentAt: Date.now(), quote: draft.quote,
      files: outgoingFiles(sending, sentPictures), replaces: host.turns().find(turn => turn.id === editing.turnId) });
    closeEditor(false);
    host.render(held.followingFrom !== undefined && scroller.scrollTop >= held.followingFrom - 1);
    host.asking?.(member, true);
    try {
      await host.ask(place, text, wireAttachments(sending), { requestId, replaceTurnId: editing.turnId, ...(draft.quote ? { quote: draft.quote } : {}) });
    } catch (err) {
      if (wasRetracted(requestId)) return;
      host.asking?.(member, false);
      remove(mine);
      toaster.info(describeError(err));
      if (host.alive() && host.shows(place) && host.turns().some(turn => turn.id === editing.turnId)) openEditor(editing.turnId, draft);
      else host.render();
      return;
    }
    if (wasRetracted(requestId)) return;
    host.asking?.(member, false);
    await host.settled(place, true);
    remove(mine);
    host.render();
  }

  async function showVersion(control: HTMLElement, step: -1 | 1): Promise<void> {
    const id = Number(control.closest<HTMLElement>(".tn[data-id]")?.dataset.id);
    const live = host.turns().find(turn => turn.id === id), versions = live?.versions ?? 1;
    if (!live || versions < 2) return;
    const key = versionKey(id), place = host.place();
    const target = (shownTurn(live).version ?? versions) + step;
    if (target < 1 || target > versions) return;
    if (target < versions && !versionTurns.has(`${key}:${versions}:${target}`)) {
      try {
        const got = await api.core<{ turn: AgentTurn }>("agent.history.version", { member_id: place.member, conversation_id: place.conversationId, turn_id: id, version: target });
        versionTurns.set(`${key}:${versions}:${target}`, place.chat ? { ...got.turn, scope: "side" } : got.turn);
      } catch (err) { toaster.info(describeError(err)); return; }
      if (!host.shows(place) || host.turns().find(turn => turn.id === id)?.versions !== versions) return;
    }
    if (target === versions) shownVersions.delete(key); else shownVersions.set(key, { version: target, versions });
    host.render();
    const pager = thread.querySelector<HTMLElement>(`.tn[data-id="${id}"] .msg-versions`);
    const wanted = pager?.querySelector<HTMLButtonElement>(`[data-act="${step < 0 ? "version-previous" : "version-next"}"]:not(:disabled)`)
      ?? pager?.querySelector<HTMLButtonElement>("button:not(:disabled)");
    wanted?.focus({ preventScroll: true });
  }

  function composerTask(own: readonly AgentTurn[], out = false): ComposerTask | null {
    const member = host.place().member;
    const turn = newestMatch(own, turn => stoppableWork(turn, host.pending()) && (turn.status === "running" || turn.status === "confirm" || turn.task?.state === "running" || !out));
    const task = turn?.task;
    if (task && (isLive(task) || task.state === "waiting")) return { key: `task:${task.id}`, state: "running" as const, stop: async () => {
      try { return turn?.session_id ? await api.agentStop(turn.session_id, member, turn.id) : undefined; }
      finally { await api.workerCancel(task.id).catch(error => toaster.info(describeError(error))); }
    } };
    if (turn?.session_id) return { key: `request:${turn.session_id}`, state: "running" as const, stop: () => api.agentStop(turn.session_id!, member, turn.id) };
    const sent = outgoing.find(belongs);
    if (sent) return { key: `request:${sent.requestId}`, state: "ack" as const, stop: async () => api.agentStop(await sessionOf(sent), member) };
    return null;
  }

  async function stopTask(task: ComposerTask): Promise<void> {
    const place = host.place(), asked = host.asked?.();
    working++;
    try {
      const result = await task.stop() as StopAnswer;
      host.declineAsked?.(asked);
      if (result?.returned?.length) {
        let returned: ComposerDraft | undefined;
        for (const item of result.returned) returned = mergeDrafts(returned, await draftFor({session_id: item.session_id, question: item.text, attachments: item.attachments, quote: item.quote}));
        const sessions = result.returned.map(item => item.session_id);
        outgoing = outgoing.filter(item => item.member !== place.member || item.conversationId !== place.conversationId
          || !sessions.some(session => session === item.requestId || session.endsWith(":" + item.requestId)));
        const ids = new Set(result.returned.map(item => item.turn_id));
        host.drop(place, item => ids.has(item.id));
        const now = host.emptied?.(place) ?? place;
        if (host.shows(now)) host.render();
        host.giveBack(returned!, now);
      }
    } finally { working--; }
  }

  async function stopTurn(turnId: number): Promise<unknown> {
    const turn = host.turns().find(turn => turn.id === turnId);
    return turn?.task ? api.workerCancel(turn.task.id) : turn?.session_id ? api.agentStop(turn.session_id, host.place().member) : undefined;
  }

  async function cancelMessage(control: HTMLElement): Promise<void> {
    const source = messageSource(control);
    const cardTurnId = control.dataset.act === "cancel-secret-turn" ? Number(control.closest<HTMLElement>(".tn[data-id]")?.dataset.id) : undefined;
    const cardTurn = cardTurnId === undefined ? undefined : host.turns().find(item => item.id === cardTurnId);
    const pending = pendingAt(control);
    const turn = pending ? host.turns().find(turn => sentAs(turn, pending.requestId)) : source?.turn ?? cardTurn;
    const known = pending ? undefined : turn?.session_id;
    const lock = pending?.requestId ?? known;
    if (!lock || retracting.has(lock)) return;
    const place = host.place(), member = place.member;
    retracting.add(lock);
    working++;
    try {
      const session = pending ? turn?.session_id ?? await sessionOf(pending) : known!;
      const answer = await api.agentRetract(session, member, turn?.id);
      if (answer?.deleted === 0) {
        await host.settled(place);
        if (answer.read) showReadNotice(host.nameOf(member) || raphaelName());
        return;
      }
      const draft = await draftFor(pending ? { session_id: session, question: pending.text, attachments: pending.files, quote: pending.quote } : turn!);
      const shared = turn?.id !== undefined && host.turns().some(item => item.session_id === session && item.id !== turn.id);
      if (!shared) retracted.add(session);
      if (pending) remove(pending);
      else outgoing = outgoing.filter(item => !sentAs({ session_id: session }, item.requestId));
      host.drop(place, item => item.id === turn?.id || (!shared && item.session_id === session));
      host.retracted?.(place, turn, !!pending);
      const now = host.emptied?.(place) ?? place;
      if (host.shows(now)) host.render();
      host.giveBack(draft, now);
      await host.settled(now);
    } catch (err) { toaster.info(describeError(err)); }
    finally { retracting.delete(lock); working--; }
  }

  async function sendNow(control: HTMLElement): Promise<void> {
    const turn = messageSource(control)?.turn;
    if (!turn?.session_id || (turn.status !== "queued" && !turn.steering) || state.sendingNow.has(turn.id)) return;
    const place = host.place(), asked = host.asked?.();
    state.sendingNow.add(turn.id);
    host.render();
    try {
      if ((await api.agentSendNow(turn.session_id, place.member, turn.id))?.sent) host.declineAsked?.(asked);
      else state.sendingNow.delete(turn.id);
      await host.settled(place);
    } catch (err) {
      state.sendingNow.delete(turn.id);
      host.render();
      toaster.info(describeError(err));
    }
  }

  async function runTask(button: HTMLElement, request: typeof requestStop | typeof requestRerun, call: (id: number) => Promise<unknown>): Promise<void> {
    const asked = request(state, Number(button.dataset.task), call as never);
    host.render();
    const outcome = await asked;
    if (outcome.error !== undefined) toaster.info(describeError(outcome.error));
    if (host.visible()) void host.settled(host.place());
  }

  function click(act: HTMLElement): boolean {
    switch (act.dataset.act) {
      case "next-step": {
        const card = act.closest(".next-step");
        const buttons = card?.querySelectorAll("button");
        const turnId = Number(card?.closest<HTMLElement>(".tn")?.dataset.id);
        if (!thread.contains(act) || !buttons || !act.textContent || !Number.isSafeInteger(turnId)) return true;
        buttons.forEach(button => { button.disabled = true; });
        void host.nextStep(turnId, act.textContent).finally(() => buttons.forEach(button => { button.disabled = false; }));
        return true;
      }
      case "steps": toggleSteps(act); return true;
      case "draft-done": toggleDraftDone(act); return true;
      case "detail": toggleDetail(act); return true;
      case "copy-message": void copyMessage(act); return true;
      case "read-aloud": {
        const source = messageSource(act);
        if (source?.markdown) void playReplySpeech(act, messagePlainText(source.text, true, composioAction(source.turn), true));
        return true;
      }
      case "reply-message": replyMessage(act); return true;
      case "more-message": messageMenu(act); return true;
      case "edit-message": void editMessage(act); return true;
      case "edit-send": void sendBubbleEdit(); return true;
      case "edit-cancel": closeEditor(); return true;
      case "drop-edit-missing":
        if (state.bubbleEditing && bubbleEdit) {
          bubbleEdit.draft.missing.splice(Number(act.dataset.index), 1);
          state.bubbleEditing.missing = [...bubbleEdit.draft.missing];
          state.bubbleEditing.sendable = editSendable(state.bubbleEditing.text, bubbleEdit.draft);
          holdBubble(state.bubbleEditing.turnId); focusEditor();
        }
        return true;
      case "version-previous": void showVersion(act, -1); return true;
      case "version-next": void showVersion(act, 1); return true;
      case "cancel-message":
      case "cancel-secret-turn": void cancelMessage(act); return true;
      case "send-now": void sendNow(act); return true;
      case "continue-turn": {
        const id = Number(act.closest<HTMLElement>(".tn[data-id]")?.dataset.id);
        if (host.look().unfinishedTurnId === id) void continueTurn(id);
        return true;
      }
      case "regenerate": void regenerate(act); return true;
      case "expand-message": {
        const source = messageSource(act);
        const session = act.closest<HTMLElement>('.tn[data-session]')?.dataset.session;
        if (!source && !session) return true;
        const key = source ? `${source.turn.id}:${source.key}` : `pending:${session}:question`;
        if (state.expandedMessages.has(key)) state.expandedMessages.delete(key);
        else state.expandedMessages.add(key);
        host.render();
        return true;
      }
      case "stop": void runTask(act, requestStop, api.workerCancel); return true;
      case "rerun": void runTask(act, requestRerun, api.workerRerun); return true;
      default: return false;
    }
  }

  const onInput = (e: Event): void => {
    const field = (e.target as Element).closest<HTMLTextAreaElement>("[data-edit-input]");
    if (!field || !state.bubbleEditing || !bubbleEdit) return;
    state.bubbleEditing.text = field.value;
    state.bubbleEditing.sendable = editSendable(field.value, bubbleEdit.draft);
    const button = field.closest("[data-msg-editor]")?.querySelector<HTMLButtonElement>('[data-act="edit-send"]');
    if (button) button.disabled = !state.bubbleEditing.sendable;
  };
  const onKey = (e: KeyboardEvent): void => {
    const editor = (e.target as Element).closest<HTMLTextAreaElement>("[data-edit-input]");
    if (!editor || !sendsOnEnter(e)) return;
    e.preventDefault();
    void sendBubbleEdit();
  };
  thread.addEventListener("input", onInput);
  thread.addEventListener("keydown", onKey);
  let stopCancel: (() => void) | undefined;
  const registerCancel = (): void => { stopCancel?.(); stopCancel = cancelGesture().register(() => bubbleEditTarget(true)); };

  return {
    details, queue, remove, click, settle, shownTurn, editable, lastOwnerId, showLastEdit, unfinished, checkEditor, closeEditor, carry,
    rememberLine, registerCancel, rememberDraft, draftFor, adoptSentPictures, reactionSource, composerTask, stopTask, stopTurn, regenerateTurn,
    files: (sending: readonly (WireAttachment & { size?: number })[]) => outgoingFiles(sending, sentPictures),
    sent: (): readonly Outgoing[] => outgoing,
    here: (): Outgoing[] => outgoing.filter(belongs),
    filter(keep: (sent: Outgoing) => boolean): void { outgoing = outgoing.filter(keep); },
    wasRetracted,
    retracted: (turn: Pick<AgentTurn, "session_id">): boolean => !!turn.session_id && retracted.has(turn.session_id),
    get regenerating() { return regenerating.size > 0; },
    isRegenerating: (id: number): boolean => regenerating.has(id),
    get rewinding() { return rewinding; },
    get working() { return working > 0; },
    dispose(): void {
      thread.removeEventListener("input", onInput);
      thread.removeEventListener("keydown", onKey);
      stopCancel?.();
    },
  };
}

export type ThreadActions = ReturnType<typeof mountThreadActions>;
