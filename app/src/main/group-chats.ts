import { handOverSpeech, withSpeech } from "./spoken-draft";
import { keepFileReads } from "./composer-files";
import { keepPageAnswer, type SentAnswer } from "./page-answers";
import { continuesRoomMessage, roomMessageParts } from "./room-message";
import { openRoomThread } from "./room-thread";
import { mountMessageMetadata, mountRowMenu, reactionControlHTML, withReactions } from "./message-metadata";
import { roomBoardHTML, roomReportHTML } from "./room-meeting";
import { openMemberThread } from "./team-navigation";
import { wholeLinks } from "./composer-links";
import { DRAFT_EVENT, readDraftWords, unsentWords, writeDraftWords } from "./composer-drafts";
import { carryInlineSetup } from "./connection-setup";
import { patchThread } from "./thread-diff";
import { sameWire, ThreadRenderCache } from "./thread-render";
import { mountTranscriptWindow, TranscriptWindow } from "./transcript-window";
import { FindRecords } from "./find-records";
import { mountConversationFind } from "./conversation-find";
import { mountCardFloat } from "./card-float";
import * as api from "./api";
import { eventRead } from './event-read';
import { visibilityGate } from "./window-visibility";
import { onAvatarChange } from "./avatar";
import { ownerFaceHTML } from "./owner-avatar";
import { describeError } from "./format";
import { getLocale, onLocaleChange, t } from "./i18n";
import { holdForSave, revealInvalid } from "./member-save";
import { askGroupName, confirmDelete, openDialog } from "./member-dialogs";
import { openActions, SEP } from "./member-column";
import { lightHTML, lightOf } from "./sidebar-light";
import { createChatComposer } from "./chat-composer";
import { sendToRoom } from "./room-outbox";
import { messageClipboardHTML, messagePlainText, ownerMessageHTML, pressedPart, replyContentHTML, withSharedActions } from "./message-content";
import { followRichScroll, mountRichContent, preserveRichScroll, richScrollFollows, releaseRichScroll } from "./message-rich";
import { mountConversationScroll, passWheelUnder } from "./conversation-scroll";
import { messageExpandHTML, measureMessagePreviews, messagePreviewMeasure } from "./message-preview";
import { plainReplies, replyBody, replyMessages } from "../shared/anime";
import { bindComposerMentions, mentionTargets } from "./team-mentions";
import { createAttachmentMedia } from "./attachment-media";
import { mountStageDrop } from "./attachments";
import { openMediaLightbox } from "./media-lightbox";
import { keepReadingPlace } from "./reading-place";
import { createBackgroundQuestions } from "./background-questions";
import { conversationCardsHTML, copyActionHTML, latestProgress, livePresenceHTML, messageActionsHTML, partActionsHTML, pictureActionsHTML, updateLiveTimes, waitsAtCard, withFilesHTML } from "./timeline";
import { onReplySpeechChanged, playReplySpeech, replySpeechEnabled, stopReplySpeech } from "./reply-speech";
import { copyPicture, pictureIdAt } from "./picture-message";
import { mountConversationCardActions } from "./conversation-card-actions";
import { mountOwnerQuestions, questionWaits } from "./owner-questions";
import { mountPendingQuestions } from "./pending-questions";
import { composioAction, composioText } from "./composio-result";
import { mountPages } from "./page-card";
import { carryTyped } from "./secret-card";
import { carryMoved } from "./typed-carry";
import { carryMail } from "./mail-card";
import { GROUP_NAME_MAX, plainLine, chiefFirst, primaryIdOf, memberRole, faceHTML, groupFacesHTML, liveWords, memberOf, RAPHAEL_ID } from "./members";
import { NAME, eventLineHTML } from "./event-line";
import { handoffRun, roomHandoffHTML } from "./handoff-line";
import { memberColor, nameAccent } from "./owner-bubble";
import { openPeerChat, type PeerChatView } from "./peer-chat";
import type { WireAttachment, HandoffView } from "./types";
import { roomArrival, roomOrder } from "./room-order";
import type { AppContext, MembersList, Room, RoomMessage, RoomExchange, MainEvent } from "./types";
import { btn, closeMenu, copyButton, copyRich, esc, ico, iconButton, openMenu, openPopover, patchHTML, sel, setSelection, toaster } from "./ui";
import "./automations.css";
import { raphaelName } from "./raphael";

const BLOCKED = {
  owner: "rooms.blockedOwner", cost: "rooms.blockedCost", revoked: "rooms.blockedRevoked", restart: "rooms.blockedRestart",
  worker: "rooms.blockedWorker", source_unavailable: "rooms.blockedSource", cli_rate_limited: "rooms.blockedRateLimited",
  cli_quota: "rooms.blockedQuota", cli_login: "rooms.blockedLogin", cli_missing: "rooms.blockedLogin", cli_busy: "rooms.blockedBusy",
  cli_error: "rooms.blockedWorker",
  no_reply: "rooms.blockedNoReply", stalled: "rooms.blockedStalled",
  rate_limit: "rooms.blockedRateLimited", usage_limit: "rooms.blockedQuota",
  cli_context_overflow: "rooms.blockedTooLong", context_overflow: "rooms.blockedTooLong", cli_safety_filter: "rooms.blockedSafetyFilter", safety_filter: "rooms.blockedSafetyFilter",
} as const;

let context: AppContext | undefined;
const listeners = new Set<(event?: MainEvent) => void>();
export function configureRooms(app: AppContext): void {
  context = app;
  document.addEventListener("click", event => {
    const link = (event.target as Element).closest<HTMLElement>("[data-meeting-room]");
    if (link) void openGroupChat(Number(link.dataset.meetingRoom));
  });
  app.onEvent(event => { if (["RoomsChanged", "MembersChanged", "ConnectionsChanged", "WorkerChanged", "AgentTurn", "CoreReady"].includes(event.type)) for (const listener of listeners) listener(event); });
}
let selectedRoom: number | null = null;
export const currentRoomId = (): number | null => selectedRoom;
let knownRooms: Set<number> | undefined;
export const roomExists = (id: number): boolean => knownRooms?.has(id) ?? true;
export function clearRoomSelection(): void { selectedRoom = null; changed(); }
const changed = (): void => { for (const listener of listeners) listener(); };
const responderChoices = (list: MembersList, selected: Set<number>) => [
  { value: "auto", label: t("rooms.autoResponder") },
  ...chiefFirst(list.members, primaryIdOf(list)).filter(m => selected.has(m.id)).map(m => ({ value: `member:${m.id}`, label: m.name })),
  { value: "everyone", label: t("rooms.everyoneResponds") },
];
const memberRowsHTML = (list: MembersList, selected: Set<number>): string =>
  `<div class="room-list" role="group" aria-label="${esc(t("rooms.members"))}">${chiefFirst(list.members, primaryIdOf(list)).map(m =>
    btn(faceHTML(m, 28) + `<span class="room-row-name">${esc(m.name)}</span><span class="room-row-mark" data-check aria-hidden="true">${selected.has(m.id) ? ico("check") : ""}</span>`,
      "room-row", ` data-dlg="member" data-member="${m.id}" aria-pressed="${selected.has(m.id)}"${m.id === primaryIdOf(list) ? " disabled" : ""}`)).join("")}</div>`;
const responderField = (list: MembersList, selected: Set<number>, value: string) =>
  `<div class="room-list"><div class="room-row is-static"><span class="room-row-name">${esc(t("rooms.responder"))}</span><span data-responder>${sel(responderChoices(list,selected),value,t("rooms.responder"),' data-dlg="responder"')}</span></div></div>`;

export async function openRoomsMenu(anchor: HTMLElement): Promise<void> {
  try {
    const { rooms } = await api.roomsList();
    openMenu(anchor, rooms.map(room => ({ value: String(room.id), label: room.name })), "", value => void openGroupChat(Number(value)), undefined, [
      { label: t("rooms.new"), icon: "plus", run: () => { closeMenu(); void openNewGroupChat(); } },
    ]);
  } catch (error) { toaster.info(describeError(error)); }
}

function generatedRoomName(list: MembersList, selected: Set<number>): string {
  const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  let name = "";
  for (const member of list.members) {
    if (!selected.has(member.id)) continue;
    let join = name ? " · " : "";
    for (const { segment } of characters.segment(member.name)) {
      if (name.length + join.length + segment.length > GROUP_NAME_MAX) return name;
      name += join + segment;
      join = "";
    }
  }
  return name;
}

export async function openNewGroupChat(opts: { onCreated?(room: Room): void } = {}): Promise<void> {
  try {
    const list = await api.membersList(getLocale());
    const chief = primaryIdOf(list);
    if (chief === null) return;
    let group = "none", saving = false, responder = "auto";
    const creationRequestId = crypto.randomUUID();
    const selected = new Set<number>([chief]);
    const choices = [{ value: "none", label: t("members.ungrouped") }, ...list.groups.map(g => ({ value: String(g.id), label: g.name }))];
    const dialog = openDialog({ title: t("rooms.new"), cls: "au-group-dialog", body:
      `<label class="au-field"><span>${esc(t("rooms.name"))}</span><input id="room-name" class="mb-fin" maxlength="${GROUP_NAME_MAX}" autocomplete="off" value="${esc(generatedRoomName(list, selected))}" placeholder="${esc(t("rooms.namePlaceholder"))}" aria-label="${esc(t("rooms.name"))}"></label>` +
      `<div class="au-field"><span>${esc(t("rooms.group"))}</span>${sel(choices, group, t("rooms.group"), ' data-dlg="group"')}</div>` +
      `<section class="au-field"><span>${esc(t("rooms.members"))}</span>${memberRowsHTML(list, selected)}</section>` + responderField(list,selected,responder),
      actions: { secondary: btn(esc(t("common.cancel")), "", ' data-dlg="cancel"'), primary: { label: esc(t("rooms.create")), attrs: ' data-dlg="create"' } }, canClose: () => !saving,
      onEnter: () => void save(), onAct(act, target) {
        if (saving) return;
        if (act === "cancel") dialog.close();
        else if (act === "member") { const id=Number(target.dataset.member);if(id===primaryIdOf(list))return;if(selected.has(id))selected.delete(id);else selected.add(id);target.setAttribute("aria-pressed",String(selected.has(id)));target.querySelector("[data-check]")!.innerHTML=selected.has(id)?ico("check"):"";if(responder===`member:${id}`&&!selected.has(id))responder="auto";dialog.el.querySelector('[data-responder]')!.innerHTML=sel(responderChoices(list,selected),responder,t("rooms.responder"),' data-dlg="responder"');if(!nameEdited)nameInput.value=generatedRoomName(list, selected); }
        else if (act === "create") void save();
        else if (act === "group") openMenu(target, choices, group, value => { group = value; setSelection(target, choices, value); });
        else if (act === "responder") { const choices=responderChoices(list,selected);openMenu(target,choices,responder,value=>{responder=value;setSelection(target, choices, value);}); }
      },
    });
    const nameInput=dialog.el.querySelector<HTMLInputElement>("#room-name")!;
    let nameEdited=false;
    nameInput.addEventListener("input",()=>{nameEdited=true;});
    async function save(): Promise<void> {
      if (saving) return;
      const name = dialog.el.querySelector<HTMLInputElement>("#room-name")!.value.trim();
      const member_ids = [...selected];
      if (!name || member_ids.length < 2) {
        toaster.info(t("rooms.memberCount"));
        revealInvalid(name ? dialog.el.querySelector<HTMLElement>('[data-dlg="member"]:not(:disabled)') ?? nameInput : nameInput);
        return;
      }
      saving = true;
      const release = holdForSave(dialog.el);
      try { const { room } = await api.roomsCreate({ name, member_ids, group_id: group === "none" ? null : Number(group), default_responder:responder, request_id:creationRequestId }); knownRooms?.add(room.id); dialog.close(); changed(); opts.onCreated?.(room); void openGroupChat(room.id); }
      catch (error) { toaster.info(describeError(error)); }
      finally { saving = false; release(); }
    }
  } catch (error) { toaster.info(describeError(error)); }
}

export function roomAvatarHTML(room: Pick<Room, "member_ids">, list: MembersList, size = 40): string {
  return groupFacesHTML(room.member_ids.map(id => list.members.find(m => m.id === id)).filter((m): m is NonNullable<typeof m> => !!m), size);
}

export async function openGroupChat(roomId: number): Promise<void> {
  selectedRoom = roomId; changed();
  context?.go("agent");
  window.dispatchEvent(new CustomEvent("raphael:open-room", { detail: { roomId } }));
}

async function editRoomMembers(room: Room, saved: () => void): Promise<void> {
  try {
    const list = await api.membersList(getLocale()), chief = primaryIdOf(list), selected = new Set([...(chief === null ? [] : [chief]), ...room.member_ids.filter(id => id !== RAPHAEL_ID)]);
    let saving = false, responder = room.default_responder ?? "auto";
    const dialog = openDialog({ title: t("rooms.members"), cls: "au-group-dialog",
      body: memberRowsHTML(list, selected) + responderField(list,selected,responder),
      actions: { secondary: btn(esc(t("common.cancel")), "", ' data-dlg="cancel"'), primary: { label: esc(t("members.save")), attrs: ' data-dlg="save"' } },
      canClose: () => !saving,
      onAct(act, target) {
        if (saving) return;
        if (act === "cancel") dialog.close();
        else if (act === "member") {
          const id = Number(target.dataset.member);
          if(id===primaryIdOf(list))return;
          if (selected.has(id)) selected.delete(id); else selected.add(id);
          target.setAttribute("aria-pressed", String(selected.has(id)));
          target.querySelector('[data-check]')!.innerHTML = selected.has(id) ? ico("check") : "";
          if(responder===`member:${id}`&&!selected.has(id))responder="auto";
          dialog.el.querySelector('[data-responder]')!.innerHTML=sel(responderChoices(list,selected),responder,t("rooms.responder"),' data-dlg="responder"');
        } else if (act === "responder") {
          const choices=responderChoices(list,selected);openMenu(target,choices,responder,value=>{responder=value;setSelection(target, choices, value);});
        } else if (act === "save") {
          if (selected.size < 2) {
            toaster.info(t("rooms.memberCount"));
            revealInvalid(dialog.el.querySelector<HTMLElement>('[data-dlg="member"]:not(:disabled)') ?? dialog.el);
            return;
          }
          saving = true;
          const release = holdForSave(dialog.el);
          void api.roomsUpdate(room.id, { member_ids: [...selected], default_responder:responder }).then(() => {
            dialog.close(); changed(); saved();
          }).catch(error => toaster.info(describeError(error))).finally(() => { saving = false; release(); });
        }
      },
    });
  } catch (error) { toaster.info(describeError(error)); }
}

async function editRoomRoles(room: Room, saved: () => void): Promise<void> {
  try {
    const list = await api.membersList(getLocale()), roles = { ...room.roles };
    const choices = [{ value: "participant", label: t("rooms.participant") }, { value: "moderator", label: t("rooms.moderator") },
      { value: "pro", label: t("rooms.pro") }, { value: "con", label: t("rooms.con") }];
    let saving = false;
    const dialog = openDialog({ title: t("rooms.roles"), cls: "au-group-dialog",
      body: `<div class="room-list">${chiefFirst(room.member_ids.map(id => ({ id })), primaryIdOf(list)).map(({ id }) => {
        const member = list.members.find(m => m.id === id);
        return `<div class="room-row is-static">${member ? faceHTML(member, 28) : ""}<span class="room-row-name">${esc(member?.name ?? "")}</span>${sel(choices, roles[id] ?? "participant", `${t("rooms.roles")} ${member?.name ?? ""}`, ` data-dlg="role" data-member="${id}"`)}</div>`;
      }).join("")}</div>`,
      actions: { secondary: btn(esc(t("common.cancel")), "", ' data-dlg="cancel"'), primary: { label: esc(t("members.save")), attrs: ' data-dlg="save"' } },
      canClose: () => !saving,
      onAct(action, target) {
        if (saving) return;
        if (action === "cancel") dialog.close();
        else if (action === "role") openMenu(target, choices, roles[target.dataset.member!] ?? "participant", value => {
          if (value === "moderator") {
            for (const id of Object.keys(roles)) if (roles[id] === "moderator") {
              roles[id] = "participant";
              const field = dialog.el.querySelector<HTMLElement>(`[data-dlg="role"][data-member="${id}"]`);
              if (field) setSelection(field, choices, "participant");
            }
          }
          roles[target.dataset.member!] = value;
          setSelection(target, choices, value);
        });
        else if (action === "save") {
          saving = true;
          const release = holdForSave(dialog.el);
          void api.roomsUpdate(room.id, { roles }).then(() => { dialog.close(); changed(); saved(); })
            .catch(error => toaster.info(describeError(error))).finally(() => { saving = false; release(); });
        }
      },
    });
  } catch (error) { toaster.info(describeError(error)); }
}

function roomActions(anchor: HTMLElement, room: Room, saved: () => void = () => {}, deleted: () => void = () => {}): void {
  openActions(anchor, [
    { id: "pin", label: t(room.pinned ? "members.sideUnpin" : "members.sidePin"), icon: room.pinned ? "pinOff" : "pin" },
    SEP, { id: "rename", label: t("members.rename"), icon: "pencil" },
    ...(!room.is_team ? [{ id: "members", label: t("rooms.members"), icon: "grid" as const }] : []),
    { id: "roles", label: t("rooms.roles"), icon: "person" },
    SEP, { id: "hide", label: room.hidden ? t("sidebar.show") : t("members.sideHide"), icon: "eyeOff" },
    { id: "delete", label: t("members.delete"), icon: "trash", danger: true },
  ], action => {
    if (action === "pin" || action === "hide") { void api.roomsUpdate(room.id, action === "pin" ? { pinned: !room.pinned } : { hidden: !room.hidden }).then(() => { changed(); saved(); }).catch(error => toaster.info(describeError(error))); }
    else if (action === "roles") void editRoomRoles(room, saved);
    else if (action === "members") void editRoomMembers(room, saved);
    else if (action === "rename") void askGroupName(t("members.rename"), room.name, t("members.name")).then(async name => {
      if (name) { await api.roomsUpdate(room.id, { name }); changed(); saved(); }
    }).catch(error => toaster.info(describeError(error)));
    else void confirmDelete(room.name).then(async yes => {
      if (yes) { await api.roomsDelete(room.id); knownRooms?.delete(room.id); window.dispatchEvent(new CustomEvent("room-deleted",{detail:room.id})); deleted(); changed(); }
    }).catch(error => toaster.info(describeError(error)));
  });
}

export function createRoomPane(_app: AppContext, onClose: () => void, onRender: () => void = () => {}) {
  const el=document.createElement("section");el.className="mb-chat au-room-pane";el.hidden=true;
  el.innerHTML=`<header class="page-head mb-head" data-window-drag><span class="room-picker"></span><div class="au-room-heading"></div><div class="ra-tools">${iconButton("more",t("members.more",{p0:t("rooms.title")}), ' data-room-menu')}</div></header><div class="ra-find" hidden></div><div class="ra-stage"><div class="ra-scroll"><div class="ra-col"><div class="ra-older"></div><ol class="thread au-room-thread"></ol></div></div><div class="ra-dock"></div></div>`;
  const thread=el.querySelector<HTMLElement>(".thread")!,scroll=el.querySelector<HTMLElement>(".ra-scroll")!,older=el.querySelector<HTMLElement>(".ra-older")!;
  const reading = keepReadingPlace(scroll, ".thread > *");
  let room:Room|undefined,list:MembersList={members:[],groups:[]},messages:RoomMessage[]=[],generation=0,opened=false,canOlder=false,loadingOlder=false;
  const cardFloat = mountCardFloat({ stage: el.querySelector<HTMLElement>(".ra-stage")!, scroller: scroll, thread, memberOfCard(card) {
    const messageId = Number(card.closest<HTMLElement>("[data-room-message]")?.dataset.roomMessage);
    const message = messages.find(item => item.id === messageId);
    const turn = message?.turn;
    const { ownerQuestion, connector, secretCard, pairingCard, permissionCard, computerCard, mailCard, mailOffer, mcpProposal } = card.dataset;
    const cardId = connector ?? secretCard ?? permissionCard ?? computerCard ?? pairingCard ?? mailCard ?? mailOffer ?? mcpProposal;
    const speaker = turn?.owner_questions?.find(question =>
      ownerQuestion ? question.id === ownerQuestion : !!cardId && question.card_id === cardId && question.state === "asked");
    const pairing = pairingCard ? turn?.pairings?.find(item => item.id === pairingCard) : undefined;
    const draftId = mailCard ?? mailOffer;
    const draft = draftId ? turn?.drafts?.find(item => item.id === draftId) : undefined;
    const id = speaker?.member_id ?? pairing?.member_id ?? draft?.holder_id ?? message?.member_id ?? turn?.member_id ?? RAPHAEL_ID;
    return memberOf(list, id) ?? { id };
  } });
  let roomId: number | undefined;
  let side: AbortController | undefined;
  const uncoverRoom = (): void => { if (!el.closest(".main.can-split-thread")) side?.abort(); };
  let sideOpening = false;
  let pendingQuestions: { room: number; questions: import("./types").OwnerQuestion[] } | undefined;
  const deliveries = new Map<number, Promise<void>>();
  let exchange:RoomExchange|null|undefined,replyTo:RoomMessage|undefined,stopping=false;
  let handoffs: HandoffView[] = [];
  let decisions: import("./types").RoomDecision[] = [];
  const drawn = new WeakMap<Element, string>();
  let newestMessage = 0, drewOnce = false, refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let rosterDirty = true;
  let snapshot: unknown;
  interface RoomDraft { answer?: SentAnswer; text: string; files: WireAttachment[]; quote?: RoomMessage; pageId?: string; failed?: boolean }
  const drafts = new Map<number, RoomDraft>();
  let draftTimer: ReturnType<typeof setTimeout> | undefined;
  function keepRoomDraft(id: number, draft?: RoomDraft): void {
    if (draft && (draft.text || draft.files.length || draft.quote || draft.answer)) drafts.set(id, draft); else drafts.delete(id);
    if (draft) {
      const save = () => { if (drafts.get(id) === draft) keepRoomDraft(id, draft); };
      keepPageAnswer(draft, save);
      keepFileReads(draft, save);
    }
    const quote = draft?.quote;
    writeDraftWords(`room:${id}`, draft && {text:wholeLinks(draft.text), pageId:draft.pageId, quote:quote ? {id:quote.id,member_id:quote.member_id,text:quote.text} : undefined});
  }
  const waitingDraft = (id: number): RoomDraft | undefined => { const words = readDraftWords<RoomMessage>(`room:${id}`); return drafts.get(id) ?? (words && { files: [], ...words }); };
  function saveRoomDraft(): void {
    clearTimeout(draftTimer);
    if (roomId !== undefined) keepRoomDraft(roomId, {...composer.snapshot(), quote: replyTo});
  }
  function giveBack(id: number, back: RoomDraft, failed = false): void {
    if (roomId === id) { replyTo ??= back.quote; composer.giveBack(back.text, back.files, back.pageId, failed); draw(); return; }
    const held = waitingDraft(id);
    keepRoomDraft(id, { ...back, ...held, text: [held?.text, back.text].filter(Boolean).join("\n\n"), files: [...held?.files ?? [], ...back.files], quote: held?.quote ?? back.quote, failed: failed || held?.failed });
  }
  function deliveredDraft(id: number, text: string, files: WireAttachment[], quoteId?: number): void {
    const draft = drafts.get(id);
    if (draft) {
      if (wholeLinks(draft.text).trim() === text) draft.text = "";
      draft.files = draft.files.filter(file => !files.includes(file));
      if (draft.quote?.id === quoteId) draft.quote = undefined;
      if (!draft.text && !draft.files.length && !draft.quote) drafts.delete(id);
    }
    const remaining = drafts.get(id);
    writeDraftWords(`room:${id}`, remaining && {text:wholeLinks(remaining.text),quote:remaining.quote,pageId:remaining.pageId});
  }
  function forgetRoomDraft(id: number): void {
    if (roomId === id) { roomId = undefined; close(); }
    drafts.delete(id); writeDraftWords(`room:${id}`);
  }
  window.addEventListener("pagehide", saveRoomDraft);
  const expandedMessages = new Set<number>();
  const renderedMessages = new ThreadRenderCache(), findRecords = new FindRecords();
  const roomWindow = new TranscriptWindow();
  const windowMount = mountTranscriptWindow(scroll, thread, roomWindow, { draw, older: loadRoomEarlier, canOlder: () => canOlder && !loadingOlder });
  const latestMessages = mountConversationScroll<RoomMessage>(scroll);
  passWheelUnder(el.querySelector<HTMLElement>(":scope > .mb-head")!, scroll.parentElement!);
  mountRichContent(scroll);
  mountRowMenu(el);
  mountMessageMetadata(thread, control => {
    const message = messages.find(item => item.id === Number(control.closest<HTMLElement>("[data-room-message]")?.dataset.roomMessage));
    return message && roomId ? { reactions: message.reactions ?? [], react: (emoji, active) => api.core("rooms.react", { room_id: roomId, message_id: message.id, emoji, active }) } : null;
  }, () => { void refresh(); }, error => toaster.info(describeError(error)));
  mountOwnerQuestions(thread, () => { void refresh(); }, () => { const id = roomId!; return { origin: composer.el, giveBack: text => giveBack(id, { text, files: [] }) }; });
  const floatingQuestions = mountPendingQuestions(thread, scroll, () => refresh(), () => pendingQuestions && pendingQuestions.room === roomId ? pendingQuestions.questions : [], async turn => {
    let message = messages.find(message => message.turn_id === turn || message.turn?.id === turn);
    const current = roomId;
    while (!message && canOlder && !loadingOlder) {
      const before = messages[0]?.id; await loadRoomEarlier();
      if (roomId !== current) return;
      message = messages.find(message => message.turn_id === turn || message.turn?.id === turn);
      if (messages[0]?.id === before) break;
    }
    if (message) {
      releaseRichScroll(scroll);
      if (roomWindow.focus(`message:${message.id}`)) draw();
    }
  });
  const meetingRow = document.createElement("div"); meetingRow.className = "pending-questions room-meeting-row"; meetingRow.hidden = true;
  scroll.parentElement!.prepend(meetingRow);
  meetingRow.innerHTML = btn(`${ico("chat")}<span class="pending-question-title"></span>${ico("down")}`, "sm pending-question", ' aria-haspopup="dialog" aria-expanded="false" data-room-board-toggle');
  let meetingPanel: HTMLElement | undefined;
  meetingRow.addEventListener("click", () => {
    if (meetingPanel?.isConnected) { closeMenu(); return; }
    const toggle = meetingRow.querySelector("button")!, under = toggle.getBoundingClientRect();
    meetingPanel = openPopover(toggle, boardHTML(), {
      anchorRect: () => under, placement: "center", className: "menu room-meeting-board", role: "dialog", label: t("rooms.board"), onClose: () => { meetingPanel = undefined; },
    });
    meetingPanel.focus();
  });
  mountConversationCardActions(thread, () => _app.go("settings", "connections"));
  const pagesHost = mountPages(thread, { place: (id, text) => composer.placePageText(id, text),
    shell: { fold: () => composer.pageChanged(), unfold: () => composer.pageChanged() },
    people: () => ({ nameOf: id => memberOf(list, id)?.name ?? "", colorOf: id => memberColor(memberOf(list, id) ?? { id }) }) });
  const measureAllMessages = messagePreviewMeasure(thread, scroll);
  const messageResize = typeof ResizeObserver === "function" ? new ResizeObserver(measureAllMessages.resize) : null;
  messageResize?.observe(thread);
  const finder = mountConversationFind({bar:el.querySelector('.ra-find')!,thread,scroll,
    changed: open => { if (open) uncoverRoom(); },
    records: () => {
      if (!roomWindow.before && !roomWindow.after) return;
      return findRecords.room(messages, mentionTargets(list));
    },
    reveal: key => { releaseRichScroll(scroll); if (roomWindow.focus(key)) draw(); }, load:async current=>{
    const id=roomId;if(!id)return;
    let before:number|undefined;
    const all:RoomMessage[]=[];
    for(;;){
      const result=await api.roomMessages(id,before);
      if(!current()||!opened||roomId!==id)return;
      const page=roomOrder(result.messages);
      all.push(...page);
      const next=page[0]?.id;
      if(result.messages.length<100||next===before)break;
      before=next;
    }
    const height=scroll.scrollHeight,top=scroll.scrollTop;
    messages=roomOrder([...new Map([...all,...messages].map(message=>[message.id,message])).values()]);canOlder=false;draw();
    scroll.scrollTop=top+scroll.scrollHeight-height;
  }});
  const sendingRooms=new Set<number>(),pendingStops=new Set<number>();
  const composer=createChatComposer({quoteId:()=>replyTo?.id,history:()=>roomId===undefined?Promise.resolve([]):api.agentSent({room_id:roomId}),stopTask:stopRoom,placeholder:()=>questionWaits([], pendingQuestions && pendingQuestions.room===roomId ? pendingQuestions.questions : []) ? t("ownerQuestion.type") : t("rooms.message"),pages: {
    thread, opened: () => pagesHost.shown()?.id,
    settled(refreshThread) {
      saveRoomDraft();
      if (refreshThread) void refresh();
    },
  }, handOver(){
    const id = roomId!, typed = drafts.get(id) ?? { text: "", files: [] };
    if (typed.pageId) return speech => {
      if (!speech) return;
      if (roomId === id) { composer.say(speech); saveRoomDraft(); }
      else keepRoomDraft(id, withSpeech(waitingDraft(id) ?? { text: "", files: [] }, speech));
    };
    keepRoomDraft(id);
    return handOverSpeech(typed, words => {
      void deliver(id, words).catch(error => { giveBack(id, words, true); toaster.info(describeError(error)); });
    }, words => giveBack(id, words));
  },async send(text,files){
    if (!roomId) return;
    void pagesHost.sent();
    const id = roomId, quote = replyTo, visit = composer.visit;
    const delivery = deliver(id, { text, files, quote });
    replyTo = undefined;
    draw();
    try { await delivery; }
    catch (error) {
      if (composer.visit === visit && roomId === id) { replyTo ??= quote; draw(); }
      else { giveBack(id, { text, files, quote }, true); toaster.info(describeError(error)); }
      throw error;
    }
  }});
  async function deliver(id: number, { text, files, quote }: RoomDraft): Promise<void> {
    const delivery = sendToRoom({ room: id, text, files, quote: quote?.id }, async () => { if (pendingStops.delete(id)) await api.roomStop(id); });
    deliveries.set(id, delivery); sendingRooms.add(id);
    try { await delivery; }
    finally {
      if (deliveries.get(id) === delivery) { deliveries.delete(id); sendingRooms.delete(id); pendingStops.delete(id); }
      if (roomId === id) draw();
    }
    deliveredDraft(id,text,files,quote?.id);
    if (roomId === id) await refresh();
    changed();
  }
  const mentions = bindComposerMentions(composer.input, () => ({ list, allowed: room?.member_ids, connect: () => _app.go("settings", "connections") }));
  composer.input.addEventListener("input", () => { clearTimeout(draftTimer); draftTimer=setTimeout(saveRoomDraft,300); });
  composer.input.id="room-message";el.querySelector('.ra-dock')!.append(composer.el);
  let drop: ReturnType<typeof mountStageDrop> | undefined;
  const attachmentMedia = createAttachmentMedia(el, id => api.core("attachments.get", { id }));
  composer.el.querySelector('.cmp-quote')!.addEventListener('click',e=>{if((e.target as Element).closest('[data-room-act="cancel-reply"]')){replyTo=undefined;draw();composer.input.focus();}});
  const status=document.createElement('div');status.className="au-room-controls";el.querySelector('.ra-dock')!.prepend(status);
  const questions = createBackgroundQuestions({
    memberId: () => 0, roomId: () => roomId,
    asker: q => person(q.member_id)?.name ?? null,
    changed,
  });
  const questionSlot = document.createElement("div"); questionSlot.className = "ra-bgq"; questionSlot.append(questions.element); status.after(questionSlot);
  const person=(id:number|null)=>list.members.find(m=>m.id===id);
  let peer: PeerChatView | null = null;
  const boardHTML =(): string => roomBoardHTML(handoffs, decisions, (id, name) => faceHTML(person(id) ?? {id, name}, 28));
  const roomStamp = (): unknown => [list, room, exchange, messages.slice(), handoffs.slice(), decisions.slice(), replyTo, sendingRooms.has(roomId!), stopping, loadingOlder];
  function draw():void {
    if (peer) queueMicrotask(() => peer?.update());
    if(!room)return;
    const follows =!drewOnce || (!roomWindow.after && richScrollFollows(scroll));
    snapshot = roomStamp();
    const members = chiefFirst(room.member_ids.map(id => ({ id })), primaryIdOf(list)).flatMap(({ id }) => person(id) ?? []), rest = members.slice(4);
    patchHTML(el.querySelector('.au-room-heading')!,`<div class="au-room-faces">${members.slice(0,4).map(m=>`<span class="au-room-participant" data-tooltip="${esc(memberRole(m)?`${m.name} · ${memberRole(m)}`:m.name)}">${faceHTML(m,24)}${m.id===primaryIdOf(list)?`<span class="au-room-crown" role="img" aria-label="${esc(t("rooms.chief"))}"></span>`:""}</span>`).join("")}${rest.length?`<span class="au-room-rest" data-tooltip="${esc(rest.map(m=>m.name).join(" · "))}">+${rest.length}</span>`:""}</div><b>${esc(room.is_team ? t("rooms.team") : room.name)}</b>`);
    heading.setAttribute("aria-label", room.is_team ? t("rooms.team") : room.name);
    const active=exchange&&["queued","running"].includes(exchange.state);
    composer.setTaskState(active || handoffs.some(task=>["queued","running","waiting"].includes(task.state)) ? "running" : sendingRooms.has(room.id) ? "ack" : "idle");
    let statusHTML=room.membership_state==="needs_adjustment"?btn(esc(t("rooms.adjustMembers")),"sm",' data-room-act="members"'):"";
    const quote=composer.el.querySelector<HTMLElement>('.cmp-quote')!;quote.hidden=!replyTo;
    patchHTML(quote, replyTo?`<span>${esc(t("rooms.replyTo",{p0:person(replyTo.member_id)?.name??t("members.title")}))}</span>${iconButton("x",t("common.cancel"),' data-room-act="cancel-reply"')}`:"");
    patchHTML(status, statusHTML);
    patchHTML(older, canOlder?btn(esc(t("rooms.older")),"sm",` data-room-act="older"${loadingOlder?" disabled":""}`):"");
    meetingRow.hidden = !handoffs.length && !decisions.length;
    meetingRow.querySelector('.pending-question-title')!.textContent = t("rooms.boardCount", {p0:handoffs.length,p1:decisions.length});
    if (meetingPanel?.isConnected) {
      if (meetingRow.hidden) closeMenu(); else patchHTML(meetingPanel, boardHTML());
    }
    const faceOf=(id:number,name:string)=>faceHTML(person(id)??{id,name},20);
    const spoke=(origin:number)=>messages.some(m=>(m.origin_message_id??m.id)===origin&&m.member_id!==null&&m.kind!=="wrapup"&&m.text.trim()!=="");
    const blocked=(exchange?.reply_intents??[]).filter(intent=>intent.state==="blocked"&&!(intent.reason==="owner"&&spoke(intent.origin_message_id))).flatMap(intent=>{
      const anchor=messages.filter(m=>(m.origin_message_id??m.id)===intent.origin_message_id&&m.kind!=="wrapup").pop();
      return anchor?[{id:intent.id,afterMessage:roomArrival(anchor),phase:2,intent}]:[];
    });
    const roomTail=Math.max(0,...messages.map(roomArrival),...handoffs.map(task=>task.after_room_message_id??0));
    const thinking=(message:RoomMessage)=>message.member_id!==null&&message.status==="running"&&!message.text.trim()&&(!message.turn||!waitsAtCard(message.turn));
    const entries=roomOrder([
      ...messages.map(message=>({id:message.id,arrival_id:message.arrival_id,message,...(thinking(message)?{afterMessage:roomTail,phase:3}:{})})),
      ...handoffs.filter(task=>!messages.some(message=>message.report?.task_id===task.task_id))
        .map(task=>({id:task.task_id??task.work_turn_id,afterMessage:task.after_room_message_id??0,phase:1,task})),
      ...blocked,
    ]);
    const addressable=mentionTargets(list);
    const quoteWords = (message: RoomMessage): string => {
      const text = roomMessageParts(message).join("\n");
      return text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`#>~|]+/g, "").replace(/\s+/g, " ").trim().slice(0, 200);
    };
    const replyQuoteHTML = (source: RoomMessage["reply_reference"]): string => {
      if (!source) return "";
      if (source.unavailable) return `<span class="message-quote room-quote is-missing"><span class="quote-text">${esc(t("rooms.sourceMissing"))}</span></span>`;
      const author = source.author_kind === "owner" ? t("rooms.owner") : person(source.author_member_id ?? null)?.name ?? t("rooms.sourceMissing");
      const original = messages.find(item => item.id === source.message_id);
      const words = original ? quoteWords(original) : t("rooms.sourceEarlier");
      return `<button type="button" class="message-quote room-quote" data-room-act="jump-reply" data-message="${source.message_id}" aria-label="${esc(t("rooms.replyTo", { p0: author }) + (words ? `: ${words}` : ""))}">` +
        `<span class="quote-author">${esc(author)}</span>${words ? `<span class="quote-text">${esc(words)}</span>` : ""}</button>`;
    };
    const presentation = JSON.stringify([getLocale(), list.members.map(member => [member.id, member.name, member.avatar])]);
    const entryKey = (entry: typeof entries[number]): string => "message" in entry ? `message:${entry.message.id}` : "task" in entry ? `task:${entry.task.task_id ?? entry.task.work_turn_id}` : `intent:${entry.intent.id}`;
    const mounted = roomWindow.select(entries, entryKey, follows && !finder.isOpen());
    windowMount.sync();
    const runOf = (item: typeof mounted[number] | undefined): string | undefined => item && "task" in item ? handoffRun(item.task) : undefined;
    const grouped = mounted.flatMap<{ entry: typeof entries[number]; tasks: HandoffView[] }>((entry, index) => {
      if (!("task" in entry)) return [{ entry, tasks: [] as HandoffView[] }];
      const run = handoffRun(entry.task);
      if (runOf(mounted[index - 1]) === run) return [];
      const tasks: HandoffView[] = [];
      for (let i = index; runOf(mounted[i]) === run; i++) tasks.push((mounted[i] as { task: HandoffView }).task);
      return [{ entry, tasks }];
    });
    const spoken = (item: typeof grouped[number] | undefined): RoomMessage | undefined => item && "message" in item.entry && !item.entry.message.report && !thinking(item.entry.message) ? item.entry.message : undefined;
    const messageLine = (m: RoomMessage, joins: boolean, reply: string) => {
      if (m.kind === "report" && m.report) return `<li class="tn" data-room-message="${m.id}">${roomReportHTML(m)}</li>`;
      if(thinking(m)) {
        const member=person(m.member_id);
        return `<li class="tn au-room-thinking" data-room-message="${m.id}" role="status"><div class="ra-body"><b class="au-room-author">${esc(member?.name??t("members.title"))}</b>${livePresenceHTML({face:()=>member?faceHTML(member,28,{moving:true}):"",activityLabel:liveWords(member)},m.turn?latestProgress(m.turn):undefined)}</div></li>`;
      }
      const member=person(m.member_id),owner=m.member_id===null,parts=roomMessageParts(m),words=parts.join("\n\n")||(owner?"":t(m.status==="error"?"auto.error":"auto.running"));
      const actions= messageActionsHTML(m.created, false, undefined, false).replace('</div>',reactionControlHTML() + iconButton("chat", t("rooms.thread"), ` data-room-act="thread" data-message="${m.id}"`).replace(" title=", " data-tooltip=") + (!owner?iconButton("reply",t("rooms.reply"),` data-room-act="reply" data-message="${m.id}"`).replace(" title="," data-tooltip="):"")+"</div>");
      const drawn=!owner&&parts.some(part=>part.trim()),bubbleActions=drawn?partActionsHTML(m.status!=="running"):"",rowActions=drawn?actions.replace(copyActionHTML(),""):actions;
      const metadata = (m.reply_count ? `<button type="button" class="btn sm room-thread-chip" data-room-act="thread" data-message="${m.id}">${esc(t(m.reply_count === 1 ? "rooms.threadCountOne" : "rooms.threadCount", { p0: m.reply_count }))}</button>` : "");
      const preview = ` data-expandable="true"`, expanded = expandedMessages.has(m.id) ? " is-expanded" : "";
      return `<li class="tn au-room-message${owner?" is-owner-only":""}${m.kind==="wrapup"?" au-room-wrapup":""}${joins?" is-continued":""}" data-room-message="${m.id}">${owner?`<div class="me">${ownerFaceHTML()}<div class="chat-message owner-message${expanded}"${preview}>${withReactions(`${reply}${withFilesHTML(m.attachments,words?`<div class="bubble"><div class="message-text">${ownerMessageHTML(words, "", addressable)}</div>${messageExpandHTML(words, expandedMessages.has(m.id))}</div>`:"")}`, m.reactions, m.member_reactions)}${actions}${metadata}</div></div>`:`<div class="ra"${member?` style="--member-accent:${nameAccent(member)}"`:""}><span class="ra-face"${member?` data-tooltip="${esc(member.name)}"`:""}>${member?faceHTML(member,30):""}</span><div class="ra-body"><b class="au-room-author">${esc(member?.name??t("members.title"))}</b>${(drawn?parts:[words]).map((part,index)=>{const said=replyContentHTML(part,"",undefined,undefined,bubbleActions,bubbleActions,addressable,m.status==="running"&&index===parts.length-1),last=index===parts.length-1,content=last?withSharedActions(said,bubbleActions,rowActions):said;return `<div class="chat-message" data-room-part="${index}"${drawn?"":" data-room-placeholder"}${m.status!=="running"&&m.member_id!==null?` data-path-member="${m.member_id}"`:""}>${index===0?withReactions(reply+content,m.reactions):content}${last?metadata:""}</div>`;}).join("")}${m.turn ? conversationCardsHTML(m.turn, m.member_id ? member?.name : t("agent.title"), pictureActionsHTML(actions)) : ""}</div></div>`}</li>`;
    };
    preserveRichScroll(scroll, () => { const wanted = entries.length ? grouped.map(({ entry, tasks }, index) => {
      const joins = "message" in entry && continuesRoomMessage(spoken(grouped[index - 1]), spoken(grouped[index]));
      const reply = "message" in entry ? replyQuoteHTML(entry.message.reply_reference) : "";
      return {
      key: "message" in entry ? `message:${entry.message.id}` : "task" in entry ? `task:${entry.task.task_id ?? entry.task.work_turn_id}` : `intent:${entry.intent.id}`,
      turnId: "message" in entry ? entry.message.id : undefined,
      html: renderedMessages.line("message" in entry ? `message:${entry.message.id}` : "task" in entry ? `task:${entry.task.task_id ?? entry.task.work_turn_id}` : `intent:${entry.intent.id}`,
        "task" in entry ? tasks : entry, [presentation, addressable, "message" in entry && replySpeechEnabled(), "message" in entry && expandedMessages.has(entry.message.id),
          "message" in entry && entry.message.status === "running" ? liveWords(person(entry.message.member_id)) : "",
          reply, joins], () => {
      if("intent" in entry){
        const intent=entry.intent,name=person(intent.recipient_id)?.name??intent.recipient_name;
        return `<li class="tn room-intent-blocked" role="status">${eventLineHTML(t("rooms.intentBlocked",{p0:NAME,p1:t(BLOCKED[intent.reason as keyof typeof BLOCKED]??"rooms.blockedWorker")}),faceOf(intent.recipient_id,name),name)}</li>`;
      }
      if("task" in entry){
        return `<li class="tn handoff-row">${roomHandoffHTML(tasks, (id, fallback) => { const member = person(id) ?? { id, name: id === 0 ? raphaelName() : fallback }; return { name: member.name || fallback, face: faceHTML(member, 20), accent: nameAccent(member) }; })}</li>`;
      }
      return messageLine(entry.message, joins, reply);
    }) }; }).filter(line => line.html) : [{ key: "empty", html: `<li class="au-empty">${esc(t("rooms.empty"))}</li>`, turnId: undefined }];
    renderedMessages.retain(new Set(grouped.map(({entry}) => entryKey(entry))));
    const changed = patchThread(thread, wanted, drawn, {
      arrives: line => drewOnce && line.turnId !== undefined && line.turnId > newestMessage, moved: carryMoved,
      carry(node, made) {
        const restorePages = pagesHost.carry(node, made), restoreTyped = carryTyped(node, made), restoreMail = carryMail(node, made), restoreSetup = carryInlineSetup(node, made);
        return () => { node.before(made); restorePages(); restoreSetup(); node.remove(); restoreTyped(); restoreMail(); };
      },
    });
    cardFloat.sync();
    newestMessage = Math.max(newestMessage, ...messages.map(message => message.id)); drewOnce = true;
    if (changed) {
    updateLiveTimes(thread);
    pagesHost.sync();
    measureMessagePreviews(thread);
    attachmentMedia.sync();
    }
    composer.draw(); mentions.refresh(); });
    latestMessages.track(messages, m => messageLine(m, false, ""), m => m.member_id === null ? undefined : memberColor(person(m.member_id) ?? { id: m.member_id }));
    finder.refresh();
    onRender();
  }
  async function refresh(fromEvent=false, readRoom=true):Promise<void>{
    const mine=++generation,id=roomId;if(!opened||!id)return;
    const missing=():void=>{knownRooms?.delete(id);forgetRoomDraft(id);toaster.info(t("rooms.deleted"));};
    try{
      const peopleRead=()=>api.membersList(getLocale()), roomsRead=()=>api.roomsList();
      const [people,rooms]=await Promise.all([rosterDirty ? (fromEvent ? eventRead(`members.list:${getLocale()}`,peopleRead,context) : peopleRead()) : Promise.resolve(list),readRoom || !room ? (fromEvent ? eventRead('rooms.list',roomsRead,context) : roomsRead()) : Promise.resolve({rooms:[room]})]);
      if(mine!==generation||!opened)return;
      const found=rooms.rooms.find(r=>r.id===id);if(!found){missing();return;}
      knownRooms?.add(id);
      const history=await (fromEvent ? eventRead(`rooms.messages:${id}`,()=>api.roomMessages(id),context) : api.roomMessages(id));if(mine!==generation||!opened)return;
      list=people;rosterDirty=false;room=found;exchange=history.exchange;
      pendingQuestions={room:id,questions:history.pending_questions??[]};floatingQuestions.sync();
      const page=roomOrder(history.messages);
      if (found.unread && !el.closest("[hidden]")) {
        const read = page.filter(message => message.status !== "running").pop();
        if (read) await api.roomsUpdate(id, { read: true, read_through: read.id });
      }
      if (mine!==generation||!opened) return;
      handoffs=history.handoffs??[]; decisions=history.decisions??[];
      const first=page[0] ? roomArrival(page[0]) : Infinity;
      const refreshed=new Set(page.map(message=>message.id));
      messages=[...messages.filter(message=>roomArrival(message)<first&&!refreshed.has(message.id)),...page];
      findRecords.retain(new Set(messages.map(message => message.id)));
      const next = roomStamp();
      if (!sameWire(next, snapshot)) { snapshot = next; draw(); }
    }catch(error){
      if(!opened||mine!==generation)return;
      try{const rooms=await api.roomsList();if(!opened||mine!==generation)return;if(!rooms.rooms.some(r=>r.id===id)){missing();return;}}catch{}
      if(opened&&mine===generation)toaster.info(describeError(error));
    }
  }
  async function stopRoom():Promise<void>{if(!room||stopping)return;stopping=true;const id=room.id;if(sendingRooms.has(id))pendingStops.add(id);try{await api.roomStop(id);await refresh();}finally{stopping=false;}}
  async function loadRoomEarlier(): Promise<void> {
    if (loadingOlder || !room || !messages.length) return;
    loadingOlder = true; draw(); const id = room.id, mine = generation;
    try {
      const result = await api.roomMessages(id, messages[0]!.id);
      if (mine !== generation || !opened) return;
      canOlder = result.messages.length === 100;
      messages = roomOrder([...new Map([...result.messages, ...messages].map(message => [message.id, message])).values()]);
    } catch (error) { toaster.info(describeError(error)); }
    finally { loadingOlder = false; if (opened) draw(); }
  }
  function close():void{if(!opened)return;reading.cancel();findRecords.clear();stopReplySpeech(el);side?.abort();if(meetingPanel?.isConnected)closeMenu();finder.close(false);saveRoomDraft();composer.leave();drop?.dispose();drop=undefined;attachmentMedia.reset();questions.reset();opened=false;roomId=undefined;generation++;clearTimeout(refreshTimer);refreshTimer=undefined;el.hidden=true;composer.setTaskState("idle");clearRoomSelection();onClose();}
  const heading = el.querySelector<HTMLElement>(".au-room-heading")!;
  heading.tabIndex = 0;
  heading.setAttribute("role", "group");
  heading.setAttribute("aria-haspopup", "menu");
  heading.setAttribute("aria-expanded", "false");
  heading.setAttribute("aria-keyshortcuts", "ContextMenu Shift+F10");
  el.querySelector('[data-room-menu]')!.addEventListener('click',e=>{if(room)roomActions(e.currentTarget as HTMLElement,room,()=>void refresh(),close);});
  el.addEventListener('click',e=>{const target=(e.target as Element).closest<HTMLElement>('[data-room-act],[data-act]');if(!target)return;const act=target.dataset.roomAct??target.dataset.act;if(["turn","copy-message","read-aloud","copy-picture","copy-code","attachment-open","attachment-image","older"].includes(act??""))e.stopPropagation();
    if(act==="private-work") openMemberThread(_app,Number(target.dataset.member),Number(target.dataset.turn));
    else if(act==="peer-chat"){peer?.close();peer=openPeerChat(el,target,()=>handoffs,(id,fallback)=>{const member=person(id)??{id,name:id===0?raphaelName():fallback};return{name:member.name||fallback,face:faceHTML(member,28),accent:nameAccent(member)};},()=>{peer=null;});}
    else if(act==="members"&&room)void editRoomMembers(room,()=>void refresh());
    else if(act==="expand-message") {
      e.stopPropagation();
      const id = Number(target.closest<HTMLElement>('[data-room-message]')?.dataset.roomMessage), expanded = !expandedMessages.has(id);
      if (expanded) expandedMessages.add(id); else expandedMessages.delete(id);
      target.closest('.chat-message')?.classList.toggle('is-expanded', expanded);
      target.setAttribute('aria-expanded', String(expanded));
      target.textContent = t(expanded ? "chat.showLess" : "chat.showAll");
      measureAllMessages();
    }
    else if(act==="stop"&&room&&!stopping){stopping=true;const id=room.id;draw();void api.roomStop(id).then(()=>refresh()).catch(error=>toaster.info(describeError(error))).finally(()=>{stopping=false;if(opened)draw();});}
    else if (act === "thread") {
      target.focus({ preventScroll: true });
      openSideThread(Number(target.dataset.message));
    }
    else if(act==="reply"){uncoverRoom();replyTo=messages.find(m=>m.id===Number(target.dataset.message));draw();composer.input.focus();}
    else if(act==="jump-reply") void (async () => {
      const id = Number(target.dataset.message), current = roomId;
      while (!messages.some(message => message.id === id) && canOlder && !loadingOlder) {
        const before = messages[0]?.id; await loadRoomEarlier();
        if (roomId !== current) return;
        if (messages[0]?.id === before) break;
      }
      releaseRichScroll(scroll);
      if (roomWindow.focus(`message:${id}`)) { draw(); thread.querySelector<HTMLElement>(`[data-room-message="${id}"]`)?.scrollIntoView({block:"center"}); }
    })();
    else if(act==="cancel-reply"){replyTo=undefined;draw();composer.input.focus();}
    else if (act === "copy-message") {
      const id = Number(target.closest<HTMLElement>("[data-room-message]")?.dataset.roomMessage);
      const m = messages.find(message => message.id === id);
      if (!m) return;
      const parts = roomMessageParts(m);
      const part = parts[Number(target.closest<HTMLElement>("[data-room-part]")?.dataset.roomPart)];
      const said = m.member_id === null ? m.text : (part === undefined ? undefined : pressedPart(target, part)) ?? parts.join("\n\n");
      const scope = target.closest(".ans-line") ?? target.closest(".chat-message");
      const words = m.member_id === null ? said : messagePlainText(said, true, undefined, false, scope);
      void copyButton(target, m.member_id === null ? words : () => copyRich(words, messageClipboardHTML(said, scope))).catch(error => toaster.info(describeError(error)));
    }
    else if (act === "read-aloud") {
      const message = messages.find(item => item.id === Number(target.closest<HTMLElement>("[data-room-message]")?.dataset.roomMessage));
      if (message) {
        const text = plainReplies(replyMessages(message.text)).join("\n\n");
        void playReplySpeech(target, messagePlainText(text, true, composioAction(message.turn), true));
      }
    }
    else if(act==="copy-picture"){const id=pictureIdAt(target);if(id)void copyButton(target, () => copyPicture(() => api.core<{mime:string;data:string}>("attachments.get", {id}))).catch(error=>toaster.info(describeError(error)));}
    else if(act==="copy-code")void copyButton(target, target.closest('.message-code')?.querySelector('code')?.textContent??"").catch(error=>toaster.info(describeError(error)));
    else if(act==="attachment-image")attachmentMedia.show(target,src=>openMediaLightbox(target,src,attachmentMedia.picture));
    else if(act==="attachment-open")void api.openAttachment(target.dataset.id??"").catch(()=>toaster.info(t("agent.fileUnavailable")));
    else if(act==="artifact-open")void api.openTeamFile(`task-artifact:${target.dataset.task}:${target.dataset.evidence}`).catch(()=>toaster.info(t("agent.fileUnavailable")));
    else if(act==="team-file-open")void api.openTeamFile(target.dataset.path??"").catch(()=>toaster.info(t("agent.fileUnavailable")));
    else if(act==="older") void loadRoomEarlier().then(() => { if (messages[0] && roomWindow.focus(`message:${messages[0].id}`)) draw(); });
  });
  function openSideThread(message: number): void {
    if (!roomId || (sideOpening && !side?.signal.aborted)) return;
    sideOpening = true;
    const current = roomId;
    side?.abort();
    const currentSide = side = new AbortController();
    void openRoomThread(el, _app, current, message, list, () => { if (opened) void refresh(); }, () => {
      if (opened && current === roomId) openSideThread(message);
    }, currentSide.signal, onRender).catch(error => {
      if (!currentSide.signal.aborted) toaster.info(describeError(error));
    }).finally(() => { if (side === currentSide) sideOpening = false; });
  }
  window.addEventListener("room-deleted",event=>{forgetRoomDraft((event as CustomEvent<number>).detail);});
  const listener=(event?: MainEvent):void=>{
    if (!opened || !el.isConnected) return;
    if (!event || event.type === "MembersChanged" || ["CoreReady"].includes(event.type)) rosterDirty = true;
    if (event?.type === "RoomsChanged" && event.room_id !== undefined && event.room_id !== roomId) return;
    if (event?.type === "WorkerChanged" && !handoffs.some(task => task.task_id === event.task_id) && !messages.some(message => message.turn?.task?.id === event.task_id)) return;
    if (event?.type === "AgentTurn" && !messages.some(message => message.turn_id === event.turn_id) && !room?.member_ids.includes(event.member_id ?? 0)) return;
    if (event?.type !== "WorkerChanged") { void refresh(true,!event || event.type==='RoomsChanged' || ['CoreReady'].includes(event.type)); void questions.load(); return; }
    if (refreshTimer !== undefined) return;
    refreshTimer = setTimeout(() => { refreshTimer = undefined; void refresh(true,false); if (!event || event.type !== "WorkerChanged" || event.state === "waiting") void questions.load(); }, 300);
  };listeners.add(listener);onLocaleChange(()=>{if(opened)draw();});
  onReplySpeechChanged(() => { if (opened) draw(); });
  onAvatarChange(()=>{if(opened && el.isConnected)draw();});
  return {el,close,refresh,cancelReading:reading.cancel,
    keepNavigationPlace(): boolean {
      if (questionWaits(messages.flatMap(message => message.turn ? [message.turn] : []),
        pendingQuestions?.room === roomId ? pendingQuestions?.questions ?? [] : [])) return true;
      if (!replyTo && !composer.input.value && !composer.el.querySelector(".cmp-chip")) return false;
      composer.input.focus({ preventScroll: true });
      return true;
    },
    find:()=>finder.open(),
    async open(id:number){
    reading.cancel();
    drop?.dispose();
    drop = mountStageDrop(el.querySelector<HTMLElement>(".ra-stage")!, () => composer.el, list => composer.addFiles(list));
    side?.abort();
    if (meetingPanel?.isConnected) closeMenu();
    meetingRow.hidden = true;
    decisions = [];
    stopReplySpeech(el);
    finder.close(false);
    saveRoomDraft(); composer.leave();
    attachmentMedia.reset();questions.reset();
    latestMessages.reset(); roomWindow.reset(); renderedMessages.clear(); findRecords.clear();
    opened=true;generation++;rosterDirty=true;snapshot="";newestMessage=0;drewOnce=false;roomId=id;room=undefined;messages=[];handoffs=[];exchange=undefined;replyTo=undefined;stopping=false;canOlder=false;
    el.querySelector('.au-room-heading')!.replaceChildren();thread.replaceChildren();older.replaceChildren();status.replaceChildren();
    composer.setTaskState("idle");const draft=waitingDraft(id);replyTo=draft?.quote;composer.setDraft(draft?.text??"",draft?.files??[],draft?.pageId,draft?.failed,draft?.answer);el.hidden=false;
    await refresh();void questions.load();
    if(opened&&roomId===id&&room){canOlder=messages.length===100;draw();followRichScroll(scroll);scroll.scrollTop=scroll.scrollHeight;composer.input.focus();}
  },get active(){return opened;}};
}

export function createRoomsSection(
  active: () => boolean = () => true,
  hidden?: { host: HTMLElement; draw(rows: string[]): void },
): HTMLElement {
  const el = document.createElement("section"); el.className = "au-rooms-section";
  let rooms: Room[] = [], list: MembersList = { members: [], groups: [] }, generation = 0;
  let drawnSelection: number | null = null, drawnRows = "", drawnHidden = "";
  let rosterDirty = true, timer: ReturnType<typeof setTimeout> | undefined;
  let loaded = false, retry = 0;
  const retryDelays = [100, 250, 500, 1000, 2000];
  const draw = (): void => {
    drawnSelection = active() ? selectedRoom : null;
    const shown = rooms.filter(room => (!room.is_team || room.last_at));
    const html = shown.filter(room => !room.hidden).map(rowOf).join("");
    if (hidden) {
      const rows = shown.filter(room => room.hidden).map(rowOf);
      const next = rows.join("");
      if (next !== drawnHidden) { drawnHidden = next; hidden.draw(rows); }
    }
    const rows = html.replace(/--slime-(?:delay|since):-?[\d.]+ms;?| data-slime-mounted="[\d.]+"/g, "");
    if (rows === drawnRows) return;
    drawnRows = rows;
    patchHTML(el, html);
  };
  window.addEventListener(DRAFT_EVENT, event => { if (/^room:/.test(String((event as CustomEvent).detail)) && el.isConnected) draw(); });
  function previewWords(room: Room): string {
    const words = replyBody(room.preview ?? "");
    return room.preview_member_id == null ? words : composioText(words);
  }
  function rowOf(room: Room): string {
        const name = room.is_team ? t("rooms.team") : room.name;
        const unsent = plainLine(unsentWords("room", room.id));
        const words = unsent ? t("members.draft", { p0: unsent }) : room.waiting ? t("members.waitingShort") : ((room.preview && room.preview_member_id !== undefined ? `${room.preview_member_id === null ? t("rooms.owner") : list?.members.find(m => m.id === room.preview_member_id)?.name ?? t("members.title")}：` : "") + plainLine(previewWords(room)));
        return `<div class="au-room-row" data-k="room:${room.id}"><button type="button" class="nav mb-row" data-k="room-open:${room.id}" data-room="${room.id}" aria-current="${active() && selectedRoom === room.id}">${roomAvatarHTML(room,list,40)}<span class="mb-row-main"><span class="mb-row-t"><b>${esc(name)}</b>${room.pinned ? ico("pin") : ""}</span>${words && `<span class="mb-row-p${unsent ? " is-draft" : room.waiting ? " is-wait" : ""}">${esc(words)}</span>`}</span>${lightHTML(lightOf(room, active() && selectedRoom === room.id), !!room.waiting && !unsent)}</button>${room.id ? iconButton("more", t("members.more",{p0:name}), ` data-room-more="${room.id}" data-k="room-more:${room.id}" aria-haspopup="menu" aria-expanded="false"`, "au-room-more") : ""}</div>`;
  }
  const load = async (fromEvent=false, readRooms=true): Promise<void> => {
    clearTimeout(timer); timer = undefined;
    readRooms ||= !loaded;
    const mine = ++generation;
    try {
      const roomRead=()=>api.roomsList(), peopleRead=()=>api.membersList(getLocale());
      const [result, people] = await Promise.all([readRooms ? (fromEvent ? eventRead('rooms.list',roomRead,context) : roomRead()) : Promise.resolve({rooms}), rosterDirty ? (fromEvent ? eventRead(`members.list:${getLocale()}`,peopleRead,context) : peopleRead()) : Promise.resolve(list)]);
      if (mine !== generation) return;
      rooms = result.rooms; list = people; rosterDirty = false; loaded = true;
      if (readRooms) knownRooms = new Set(rooms.map(room => room.id));
      draw();
    }
    catch {
      if (mine !== generation || loaded || !el.isConnected) return;
      const delay = retryDelays[Math.min(retry++, retryDelays.length - 1)];
      timer = setTimeout(() => { timer = undefined; if (el.isConnected) void load(); }, delay);
    }
  };
  visibilityGate(() => { rosterDirty = true; void load(); }, () => el.isConnected);
  listeners.add(event => {
    if(!el.isConnected)return;
    if(event?.type==='WorkerChanged' || event?.type==='AgentTurn')return;
    if (!event || event.type === "MembersChanged" || ["CoreReady"].includes(event.type)) rosterDirty = true;
    clearTimeout(timer); timer = undefined; void load(true,!event || event.type==='RoomsChanged' || ['CoreReady'].includes(event.type));
  }); onLocaleChange(() => { draw(); void load(); });
  el.addEventListener("sidebar-draw", () => { if (drawnSelection !== (active() ? selectedRoom : null)) draw(); });
  onAvatarChange(()=>{if(el.isConnected)draw();});
  function onRoomClick(e: MouseEvent): void {
    const target = (e.target as Element).closest<HTMLElement>("[data-room], [data-room-new], [data-room-more]");
    if (!target) return;
    if (target.hasAttribute("data-room-new")) void openNewGroupChat();
    else if (target.dataset.room) void openGroupChat(Number(target.dataset.room));
    else { const room = rooms.find(r => r.id === Number(target.dataset.roomMore)); if (room) roomActions(target,room); }
  }
  el.addEventListener("click", onRoomClick);
  hidden?.host.addEventListener("click", onRoomClick);
  draw(); void load(); return el;
}
