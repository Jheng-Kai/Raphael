import type { FolderInfo } from "./types";
// The main window's way to the rest of the app: calls to the core through `core_call`, and the
// commands of commands.rs. Every function rejects with the reason as a string (`describeError`
// makes it fit to show).

import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { withWindowHotkeyPause } from "./window-hotkeys";
import { IS_MAC } from "../shared/platform";
import { crownPrimary } from "./crown";
import { fillPictures, fillPicturesFromStore } from "./member-pictures";
import { optionalReadsOpen, trackCoreCall } from "./startup-reads";
import { coreAnswered, recall, remember, startupSnapshotsServed } from "./startup-snapshot";
import type { DesktopState, DesktopSession } from "./desktop-viewer";
import type { LanguageGroup } from "./languages";
import type { TelegramStatus } from "./messaging";
import type { AvatarCrop } from "./avatar";
import type { HomeOverview } from "./home-types";
import type { CliAllowances, UsageAnalytics, UsageRange } from "./usage-analytics-types";
import type {
  AgentQuestion,
  AgentTurn,
  OwnerQuestion,
  AppsInventory,
  AuditEntry,
  ConnectResult,
  ConnectionGroup,
  NewConnection,
  StoreService,
  AudioDevices,
  BrainSettings,
  CliBrain,
  CliBrainId,
  Member,
  MemberDraft,
  GroupDraft,
  MemberGroup,
  MemberPatch,
  MembersList,
  NewMember,
  Routine,
  RoutineOffer,
  RoutineRun,
  Room,
  RoomMessage,
  DeviceSettings,
  DictionaryEntry,
  HistoryItem,
  KeyCheck,
  LocalModels,
  MainEvent,
  MicAccess,
  MicrophonePermission,
  ModelCatalog,
  ChatGptStatus,
  ModelProvider,
  ProviderKind,
  ProviderModel,
  ProviderPatch,
  ProviderTest,
  ModelsStatus,
  ServicesStatus,
  Status,
  StatsSummary,
  WireAttachment,
  PageOpened,
  ReportOpened,
  ReportSaved,
} from "./types";

/** Calls `method` of the core. Only the methods of the main window go through (commands.rs). */
/**
 * Reads that only look, and that several parts of the window ask for at once (start-up asked for the roster five
 * times, which made opening the app slow). The same read asked for again while it is under way shares its answer
 * (each caller gets its own copy), unless the core was asked to change something since: it answers in order, so a
 * read asked after a change must see it. A conversation's turns and questions are never shared.
 */
const SHARED_READS = new Set(["members.list", "settings.get", "rooms.list", "home.overview", "status.get", "secrets.status",
  "integrations.inventory", "integrations.catalog", "integrations.audit", "connectors.catalog", "connectors.status",
  "models.catalog", "brains.cli", "languages.list", "toolsets.list", "background.waiting.list", "audio.devices",
  // Settings reads the allowances at every opening and the page asks again after a turn: a reading under way is joined, and
  // asking is not a change that makes the reads of the start-up ask the core again.
  "usage.allowances", "chatgpt.status", "usage.analytics"]);
/** Shared only while under way: an answer a moment old is never the answer (R-UI-109: every opening of Settings reads the allowances, however soon after the account menu did). */
const ASKED_AGAIN = new Set(["usage.allowances", "usage.analytics"]);
let changes = 0;
const reading = new Map<string, { answer: Promise<unknown>; changes: number }>();
/** Events that say something may have changed; the microphone's loudness and the like do not. */
const NOISE = new Set<string>(["Level", "VoiceLevel", "ModelProgress", "SkillImportProgress", "Dictation", "Hotkey"]);
let heard = 0;
/** While the window starts up, a read answered a moment ago is the answer to the same read now. */
const RECENT_MS = 1500;
const recent = new Map<string, { value: unknown; at: number; changes: number; heard: number }>();

export const READY_GRACE_MS = 1500;
let readyHeard = false;
let servedEarly = false;
let deliver: ((event: MainEvent) => void) | null = null;

function answered(): void {
  if (servedEarly && !readyHeard && startupSnapshotsServed())
    setTimeout(() => { if (!readyHeard) deliver?.({ type: "CoreReady" }); }, READY_GRACE_MS);
  coreAnswered();
}

/** A call to the core; a member comes back with its picture put in (member-pictures.ts), not carried by the core. */
function ask<T>(method: string, params: object): Promise<T> {
  const asked = invoke<T>("core_call", { method, params });
  trackCoreCall(asked);
  const call = asked.then(answer => {
    answered();
    remember(method, params, answer);
    return answer;
  });
  if (!method.startsWith("members.") || method === "members.picture") return call;
  return call.then(async answer => {
    await fillPictures((name, args) => invoke("core_call", { method: name, params: args }), answer);
    return answer;
  });
}

export function core<T>(method: string, params: object = {}): Promise<T> {
  const kept = recall<T>(method, params);
  if (kept !== undefined) {
    servedEarly = true;
    return fillPicturesFromStore(kept).then(() => kept);
  }
  if (!SHARED_READS.has(method)) {
    changes++;
    return ask<T>(method, params);
  }
  const key = `${method} ${JSON.stringify(params)}`;
  const under = reading.get(key);
  if (under && under.changes === changes) return under.answer.then(answer => structuredClone(answer) as T);
  const before = ASKED_AGAIN.has(method) ? undefined : recent.get(key);
  if (before && !optionalReadsOpen() && before.changes === changes && before.heard === heard && performance.now() - before.at < RECENT_MS)
    return Promise.resolve(structuredClone(before.value) as T);
  const answer = ask<T>(method, params);
  const entry = { answer, changes }, askedAt = heard;
  reading.set(key, entry);
  const done = (): void => { if (reading.get(key) === entry) reading.delete(key); };
  answer.then(value => { if (reading.get(key) === entry && !optionalReadsOpen() && !ASKED_AGAIN.has(method)) recent.set(key, { value, at: performance.now(), changes: entry.changes, heard: askedAt }); done(); }, done);
  return answer;
}

/** The answer of a card: the chosen or typed words, the chosen rows of a several-choice card, `null` to close it, or `{ skip: true }` for its skip row (an answer of its own, not a cancel). */
export const ownerQuestionAnswer = (id: string, answer: string | string[] | null | { skip: true }): Promise<{ status: string }> =>
  core("owner_questions.answer", answer !== null && typeof answer === "object" && !Array.isArray(answer) ? { id, skip: true } : { id, answer });
export const ownerQuestionBring = (id: string): Promise<{ turn_id: number }> =>
  core("owner_questions.bring", { id });

// ---------- status ----------

export const statusGet = (): Promise<Status> => core("status.get");
export const homeOverview = (refresh = false, month?: string): Promise<HomeOverview> => core("home.overview", {
  ...(month ? { month } : {}),
  refresh,
  tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  ui_language: document.documentElement.lang || "zh-TW",
});

/** Asks OpenRouter again; answers with the `openrouter` part of the status. */
export const statusCheckOpenrouter = (): Promise<Status["openrouter"]> => core("status.check_openrouter");
/** After the owner refused the macOS Keychain: the next read that needs a key asks once more (R-PRIV-KEYCHAIN-01). */
export const keychainAskAgain = (): Promise<{ refused: boolean }> => core("keychain.ask_again");

export const desktopStatus = (member_id: number, conversation_id?: number, transport?: "host" | "docker"): Promise<DesktopState> => core("computer.viewer_status", { member_id, conversation_id, transport });
export const desktopWallpaper = (): Promise<{ image?: string }> => core("computer.wallpaper");
export const desktopOpen = (member_id: number, options?: { conversation_id?: number; preview?: boolean; transport?: "host"; target_id?: string }): Promise<DesktopSession> => core("computer.viewer_open", { member_id, ...options });
export const desktopRenew = (session: string): Promise<DesktopState> => core("computer.viewer_renew", { session });
export const desktopControl = (session: string, held: boolean, takeover?: string): Promise<DesktopState> => core("computer.viewer_control", { session, held, takeover });
export const desktopClose = (session: string): Promise<unknown> => core("computer.viewer_close", { session });
/** The owner's paste into the computer they hold (`put`, its text) and their copy out of it (`take`, to their PC's clipboard). */
export const desktopClipboard = (session: string, action: "put" | "take", text?: string): Promise<{ put?: boolean; copied?: boolean }> =>
  core("computer.viewer_clipboard", { session, action, ...(text === undefined ? {} : { text }) });
/** A copy of an uploaded file into the computer's team folder: the name it got there. */
export const desktopPutFile = (session: string, stored_id: string, name: string): Promise<{ name: string; path: string }> =>
  core("computer.viewer_put_file", { session, stored_id, name });
export const desktopMaintain = (member_id: number, action: import('./computer-lifecycle').ComputerMaintenance, captured: DesktopState, confirmed = false): Promise<DesktopState> =>
  core('computer.lifecycle', { member_id, action, host: captured.host, target: captured.target, confirmed });
export interface TeachingDraft { id: string; state: string; text: string; conversation_id?: number }
export const desktopTeach = (params: { action: string; session?: string; member_id?: number; id?: string; text?: string }): Promise<TeachingDraft & { skill?: import("./types").MemberSkill }> => core("computer.teach", params);

// ---------- usage and prices ----------

/** The numbers of the home page: words, time, speed, the last 14 days. */
export const statsSummary = (days?: number): Promise<StatsSummary> =>
  core("stats.summary", days === undefined ? {} : { days });
/** Every OpenRouter model Raphael could use, with its price and what each role can make of it. */
export const modelsCatalog = (): Promise<ModelCatalog> => core("models.catalog");
export const brainsCli = (): Promise<{ clis: CliBrain[] }> => core("brains.cli");
export const chatgptStatus = (): Promise<ChatGptStatus> => core("chatgpt.status");
export const chatgptSignIn = (language: string): Promise<ChatGptStatus> => core("chatgpt.sign_in", { enable_plan: true, language });
export const chatgptCancel = (): Promise<{ cancelled: boolean }> => core("chatgpt.cancel");
export const chatgptSignOut = (): Promise<{ signed_out: boolean }> => core("chatgpt.sign_out");
export const chatgptModels = (): Promise<{ models: unknown[] }> => core("chatgpt.models");
/** `again` starts the CLI's sign-in even where its credentials exist (a session that ran out); `cancel` ends the one this app started. */
export const brainsCliLogin = (id: CliBrainId, options: { again?: boolean; cancel?: boolean } = {}): Promise<{ started: boolean; reconnected?: boolean; running?: boolean }> => core("brains.cli_login", { id, ...options });
export const brainsCliDisconnect = (id: CliBrainId): Promise<{ disconnected: true }> => core("brains.cli_disconnect", { id });

// Model provider connections. Keys are write-only and are kept by the core's vault.
export const providersKinds = (): Promise<{ kinds: ProviderKind[] }> => core("providers.kinds");
export const providersList = (): Promise<{ providers: ModelProvider[] }> => core("providers.list");
export const providersAdd = (patch: ProviderPatch & { kind: string }): Promise<{ provider: ModelProvider }> => core("providers.add", patch);
export const providersUpdate = (patch: ProviderPatch & { id: string }): Promise<{ provider: ModelProvider }> => core("providers.update", patch);
export const providersRemove = (id: string): Promise<{ removed: boolean }> => core("providers.remove", { id });
/** A saved provider by its id, or the form as it stands (saved or not; the core keeps nothing of a draft). */
export const providersTest = (target: { id: string } | (ProviderPatch & { id?: string; kind?: string })): Promise<ProviderTest> => core("providers.test", target);
export const providersModels = (id: string): Promise<{ models: ProviderModel[] }> => core("providers.models", { id });

// ---------- history ----------

export interface HistoryQuery {
  /** Only items whose text contains this. */
  query?: string;
  limit?: number;
  /** Only items older than this: the cursor of the next page. */
  before_ms?: number;
  before_id?: number;
  /** Only items from this time on (with `before_ms`, one day: from its midnight to the next). */
  after_ms?: number;
}

export const historyList = (q: HistoryQuery): Promise<{ items: HistoryItem[]; total?: number }> => core("history.list", q);
export const historyDelete = (id: number): Promise<{ deleted: boolean }> => core("history.delete", { id });
/** Deletes the whole dictation history (Settings › 資料); says how many items went. */
export const historyClear = (): Promise<{ deleted: number }> => core("history.clear");

// ---------- conversations with Raphael ----------

export interface AgentHistoryQuery {
  /** Bounded new arrivals and only the loaded records invalidated by events. */
  after_id?: number;
  turn_ids?: number[];
  conversation_id?: number;
  around_id?: number;
  limit?: number;
  /** Only turns older than this id: the cursor of the next page. */
  before_id?: number;
  /** Whose thread: a member's id; absent is Raphael's (0), the core's default. */
  member_id?: number;
}

/** The turns of the conversations, newest first. */
export const agentHistoryList = (q: AgentHistoryQuery = {}): Promise<{ turns: AgentTurn[]; pending_questions?: OwnerQuestion[]; delta?: boolean; removed_ids?: number[]; has_more?: boolean; next_after_id?: number }> => core("agent.history.list", q);
/** What the owner typed into a composer, newest first, whichever conversation or room it went to (the arrow keys of a composer walk it). */
export const agentSent = async (limit = 50): Promise<string[]> => (await core<{ texts: string[] }>("agent.history.sent", { limit })).texts;
/** Forgets Raphael conversation turns; says how many there were. */
export const agentHistoryClear = (): Promise<{ deleted: number }> => core("agent.history.clear", { member_id: 0 });
/** Stops the background task `taskId` (the one that runs, or one that waits); says whether there was one to stop. */
export const workerCancel = (taskId: number): Promise<{ cancelled: boolean }> => core("worker.cancel", { task_id: taskId });
/** Runs a task that did not finish again, as a new task; its id. */
export const workerRerun = (taskId: number): Promise<{ task_id: number }> => core("worker.rerun", { task_id: taskId });
/** The answered turns whose words hold `query`, best first, over the whole history, in the shape of `agentHistoryList`. */
export const agentHistorySearch = (query: string, memberId = 0, conversationId?: number): Promise<{ turns: AgentTurn[] }> =>
  core("agent.history.search", { query, member_id: memberId, ...(conversationId !== undefined ? { conversation_id: conversationId } : {}) });

/**
 * Asks Raphael in writing (the composer of the 拉斐爾 page). The question goes the way a spoken one
 * goes once its words are heard, with the source `app`; this settles when its turn is over (its
 * answer is in the history, or it failed), and rejects when Raphael is busy with another. The
 * images and PDFs of the composer go with it as `attachments` (`agent.ask`'s, in base64), and only
 * when there are some: a question with files may have no words. `memberId` asks a member in its
 * own thread instead of Raphael (`agent.ask`'s `member_id`); it goes only when it is not 0.
 * The page never names a destination: Raphael keeps one conversation, and the quick questions of Alt+Space are the key's own.
 */
/** What a button pressed on a panel asks of the member, beside the words it sends (core agent/intents.py). */
/** A press done in the conversation; `connect-app:<slug>` hands Raphael an app that is not one click (connections.ts). */
export type AskIntent = "setup-telegram" | "setup-slack" | "setup-discord" | "setup-docker" | "share-template" | "settings" | "import-skill" | `connect-app:${string}`;
export const agentAskText = (text: string, attachments: WireAttachment[] = [], memberId = 0, options: { requestId?: string; replaceTurnId?: number; quote?: import("./types").MessageQuote; conversationId?: number; intent?: AskIntent } = {}): Promise<void> =>
  invoke("agent_ask_text", {
    text,
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(memberId ? { memberId } : {}),
    ...options,
  });
/**
 * The composer's words, files and quote, handed to the recording its voice button is ending: they go out with the words
 * said, as a typed send carries them. True when that recording took them, false when none is being made there.
 */
export const agentVoiceComposed = (text: string, attachments: WireAttachment[], memberId: number, conversationId: number, quote?: import("./types").MessageQuote): Promise<boolean> =>
  invoke("agent_voice_composed", {
    text,
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(memberId ? { memberId } : {}),
    conversationId,
    ...(quote ? { quote } : {}),
  });
/** Stops and removes exactly one owner's request, including a request still on its way. */
export const agentRetract = (sessionId: string, memberId: number, turnId?: number): Promise<void> =>
  invoke("agent_retract", { sessionId, memberId, ...(turnId !== undefined ? { turnId } : {}) });
/** Stop one typed task tree while retaining completed actions and history. */
export const agentStop = (sessionId: string, memberId: number): Promise<{stopped: boolean; returned?: {session_id: string; text: string; attachments?: import("./types").TurnAttachment[]; quote?: import("./types").MessageQuote}[]}> => core("agent.history.stop", {session_id:sessionId,member_id:memberId});
/**
 * 「立即送出」: a queued message of this private conversation is read now. The core puts it first and ends the work that is
 * running (as Stop does, its words kept), and the message starts as its own turn. `sent` is false when the message was
 * already read or already started.
 */
export const agentSendNow = (sessionId: string, memberId: number, turnId: number): Promise<{sent: boolean; stopped?: boolean}> =>
  core("agent.history.send_now", {session_id: sessionId, member_id: memberId, turn_id: turnId});
/** The YES/NO question that waits for an answer now, if one does. */
export const agentQuestionOpen = (): Promise<AgentQuestion | null> => invoke("agent_question_open");
/**
 * Answers the question `id` from the page, as the overlay's buttons do; the window must have the
 * focus. `always` (with `approved`) is the third answer, 「一律允許」, and is sent only when true.
 */
export const agentQuestionAnswer = (id: string, approved: boolean, always = false, drafts?: MemberDraft[], groups?: GroupDraft[]): Promise<void> =>
  invoke("agent_question_answer", {
    id,
    approved,
    ...(always ? { always: true } : {}),
    ...(drafts !== undefined ? { drafts } : {}),
    ...(groups !== undefined ? { groups } : {}),
  });

/**
 * Tells the app whether the 拉斐爾 page is what the window shows (no settings over it, no guide in
 * its place). While it is and the window is in front, a question to Raphael is shown on the page
 * alone: its voice mode, the conversation and the card, and nothing at the bottom right.
 */
export const agentPageShown = (shown: boolean): Promise<void> => invoke("agent_page_shown", { shown });
/** A thread's voice button uses the key's recording flow, with its recipient fixed at the press. */
export const agentVoice = (edge: "down" | "up", memberId = 0, conversationId?: number): Promise<void> =>
  invoke("window_hotkey", { kind: edge === "down" ? "agent_down" : "agent_up", memberId,
    ...(conversationId === undefined ? {} : { conversationId }) });

// ---------- members, their groups and their routines (the 拉斐爾 page) ----------

/** Raphael (member 0, its name in `uiLanguage`), the slimes and the groups. */
export const membersList = async (uiLanguage?: string): Promise<MembersList> => {
  const list = await core<MembersList>("members.list", uiLanguage ? { ui_language: uiLanguage } : {});
  crownPrimary(list);
  return list;
};
/**
 * Adds a member; the core answers with it and, for a member of a group with places to look, the
 * routine it offers (「每天早上的進度」, in `ui_language`), which only `routinesCreate` makes: the
 * page offers it to the owner.
 */
export const membersCreate = (member: NewMember): Promise<{ member: Member; routine_offer: RoutineOffer | null }> =>
  member.template ? core("members.template", { action: "import", ...member }) : core("members.create", member);
/** Restarts a greeting before the owner has written to this member. */
export const membersGreet = (id: number): Promise<{ turn_id: number }> => core("members.greet", { id });
/** Changes a member; Raphael (id 0) takes only its personality, instructions, tools, notifications, drafting and cover, and the core refuses the rest with the kind `raphael`. */
export const membersUpdate = (id: number, patch: MemberPatch): Promise<{ member: Member }> => core("members.update", { id, ...patch });
/** Deletes a member with its conversation, its memory and its routines. The page asks the owner first. */
export const membersDelete = (id: number): Promise<{ deleted: boolean }> => core("members.delete", { id });

export interface ComputerHostHealth { host: string; ok: boolean; checks: { kind: string; ok: boolean; architecture?: string; user?: string; command?: string }[] }
export const desktopHostCheck = (alias: string): Promise<ComputerHostHealth> => core("computer.viewer_status", { check_host: true, alias });

/** Makes slime `id` the owner's chief of staff (never Raphael, whom the core refuses). Only that choice changes; the roster of `membersList` says who it is. */
export const membersSetPrimary = (id: number): Promise<{ primary_id: number | null }> => core("members.set_primary", { id });
/** A picture of this PC for a member: name, type and bytes in base64, checked by the core as the composer's images are. */
export const membersSetAvatar = (id: number, file: WireAttachment): Promise<{ member: Member }> => core("members.set_avatar", { id, ...file });
/** The owner's picture as the cover of the member's settings page, checked as an avatar is. */
export const membersSetCover = (id: number, file: WireAttachment): Promise<{ member: Member }> => core("members.set_cover", { id, ...file });
/** One picture of the member from the owner's image model, not applied: the window saves it with `membersSetAvatar`. */
export const membersAvatarGenerate = (member_id: number, prompt: string): Promise<{ candidate: WireAttachment; model: string }> =>
  core("members.avatar_generate", { member_id, prompt });
/** The owner read the thread of member `id`: it is no longer unread. */
export const membersRead = (id: number, conversation?: number | null): Promise<unknown> =>
  core("members.read", { id, ...(conversation !== undefined ? { conversation_id: conversation } : {}) });
/** The thread on screen now (null for none): what arrives there is no news. */
export const membersViewing = (id: number | null, conversation?: number | null): Promise<unknown> =>
  core("members.viewing", { id, ...(conversation !== undefined ? { conversation_id: conversation } : {}), tz: Intl.DateTimeFormat().resolvedOptions().timeZone });
/** Raphael's own tools a member may be given, by id, and the connections. */
export const membersToolChoices = (): Promise<{ tools: string[]; connections: { id: string; name: string; enabled: boolean; logo?: string }[] }> =>
  core("members.tool_choices");

export const groupsCreate = (name: string): Promise<{ group: MemberGroup }> => core("groups.create", { name });
export const groupsUpdate = (id: number, patch: Partial<Pick<MemberGroup, "name" | "position" | "sources">>): Promise<{ group: MemberGroup }> =>
  core("groups.update", { id, ...patch });
/** Deletes a group; its members are 未分組 from then on. */
export const groupsDelete = (id: number): Promise<{ deleted: boolean }> => core("groups.delete", { id });

export interface RoutineEventChoice {
  id: string; toolkit: string; slug: string; input: "" | "repository" | "channel"; label: string; app: string; app_name: string;
}
export const routinesList = (memberId?: number, pick?: {event:string;value:string;contains?:string}): Promise<{ routines: Routine[]; events?: RoutineEventChoice[]; event_apps?: string[]; when?: Routine["when"]; event_error?: string }> => core("routines.list", { ...(memberId === undefined ? {} : {member_id:memberId}), ...pick });
export const routinesCreate = (
  routine: Pick<Routine, "member_id" | "title" | "prompt" | "schedule" | "when"> & { enabled?: boolean },
): Promise<{ routine: Routine }> => core("routines.create", routine);
export const routinesUpdate = (
  id: number,
  patch: Partial<Pick<Routine, "title" | "prompt" | "schedule" | "when" | "enabled">>,
): Promise<{ routine: Routine }> => core("routines.update", { id, ...patch });
export const routineWebhook = (id: number, reveal = false): Promise<{address:string;secret?:string;address_changed?:boolean}> => core("routines.webhook", {id,reveal});
export const routinesRun = (id: number): Promise<{run_id?:number;turn_id?:number;status?:string;reason?:string}> => core("routines.run", {id});
export const routinesDelete = (id: number): Promise<{ deleted: boolean }> => core("routines.delete", { id });
/** The routine the core would offer member `memberId` now (its group's places), in `uiLanguage`; null for none. */
export const routinesTemplate = (memberId: number, uiLanguage?: string): Promise<{ offer: RoutineOffer | null }> =>
  core("routines.template", uiLanguage ? { member_id: memberId, ui_language: uiLanguage } : { member_id: memberId });

// ---------- the app's own calendar ----------

/** What the window sends: a time as an instant, or a date for all day. What is left out of a change stays. */
export interface CalendarFields { title?: string; start?: string; end?: string; all_day?: boolean; notes?: string }
export interface CalendarEventView { id: number; title: string; start: string; end: string; all_day: boolean; notes: string; added_by: number | null }
export const calendarAdd = (fields: CalendarFields): Promise<{ event: CalendarEventView }> => core("calendar.add", fields);
export const calendarUpdate = (id: number, fields: CalendarFields): Promise<{ event: CalendarEventView }> => core("calendar.update", { id, ...fields });
export const calendarDelete = (id: number): Promise<{ deleted: boolean }> => core("calendar.delete", { id });

// ---------- Raphael's picture ----------

/** The person's picture for Raphael, as a data URL and its crop; null while it is its emblem. */
export const avatarGet = (): Promise<unknown> => invoke("avatar_get");
/** Opens the file dialog of Windows; the picture chosen, as a data URL for the crop dialog, or null when none was. */
export const avatarPick = (): Promise<string | null> => invoke("avatar_pick");
/** Keeps the picture last picked, cut as `crop` says, as Raphael's picture. */
export const avatarSave = (crop: AvatarCrop): Promise<void> => invoke("avatar_save", { crop });
/** Raphael is its emblem again: the picture is deleted. */
export const avatarClear = (): Promise<void> => invoke("avatar_clear");

// ---------- dictionary ----------

export const dictionaryList = (): Promise<{ entries: DictionaryEntry[] }> => core("dictionary.list");
export const dictionaryAdd = (word: string): Promise<{ entry: DictionaryEntry }> => core("dictionary.add", { word });
export const dictionaryDelete = (id: number): Promise<{ deleted: boolean }> => core("dictionary.delete", { id });
/** Adds the words as typed entries; says how many were new, already there, or blank. */
export const dictionaryImport = (words: string[]): Promise<{ added: number; skipped: number; invalid: number }> =>
  core("dictionary.import", { words });

// ---------- the brain's settings and the key ----------

export const folderInfo = (path: string): Promise<FolderInfo> => core("folders.info", { path });
export const switchBranch = (path: string, branch: string): Promise<FolderInfo> => core("folders.switch_branch", { path, branch });
export const memberFolder = (member_id: number): Promise<{ path: string }> => core("folders.member", { member_id });
export const openMemberFolder = (member: number): Promise<void> => openTeamFile(`member-folder:${member}`);

export const settingsGet = (): Promise<{ settings: BrainSettings }> => core("settings.get");
export const settingsSet = (key: keyof BrainSettings, value: string | number | boolean | string[] | Record<string, string | string[] | undefined> | null): Promise<{ settings: BrainSettings }> =>
  core("settings.set", { key, value });
/** The languages the speech recognition can listen for, in groups (中文: 台灣、香港、…). */
export const languagesList = (): Promise<{ groups: LanguageGroup[] }> => core("languages.list");
export const secretsStatus = (): Promise<{ has_key: boolean }> => core("secrets.status");
/** Checks the key with OpenRouter and, if it works, stores it. */
export const secretsSetOpenrouterKey = (key: string): Promise<KeyCheck> => core("secrets.set_openrouter_key", { key });
/** Removes the stored key. Nothing comes back: the key never reaches the page. */
export const secretsClearOpenrouterKey = (): Promise<Record<string, never>> => core("secrets.clear_openrouter_key");

// ---------- the services of Raphael's tools (Settings › 拉斐爾 › 服務) ----------

/** Who searches the web, reads pages and PDFs, and looks at images; whether each keyed service has its key. Never a key. */
export const servicesStatus = (): Promise<ServicesStatus> => core("services.status");
export const speechVoices = (provider: string): Promise<{ voices?: import("./types").SpeechVoice[]; error?: string }> =>
  core("speech.voices", { provider });
export const speechModels = (provider: string): Promise<{ models?: import("./types").SpeechVoice[]; error?: string }> =>
  core("speech.models", { provider });
export const speechTest = (provider: string): Promise<{ ok?: boolean; error?: string }> =>
  core("speech.test", { provider });
/** Keeps `key` for `service` in the vault (Windows Credential Manager). The key never comes back. */
export const servicesSetKey = (service: string, key: string): Promise<{ ok: boolean }> => core("services.set_key", { service, key });
/** Deletes the key of `service` from the vault. */
export const servicesClearKey = (service: string): Promise<{ ok: boolean }> => core("services.clear_key", { service });

// ---------- connections (the plugins and the store) ----------

type ConnectorReply<T> = T | { ok: false; error: string };
/** Connector RPCs return typed failures; never surface provider payloads or keys. */
async function connectorCall<T>(method: string, params: object = {}): Promise<T> {
  const result = await core<ConnectorReply<T>>(method, params);
  if (result && typeof result === "object" && "ok" in result && result.ok === false) throw new Error(result.error);
  return result as T;
}
/** What the core stores; with `accounts` it first reads the accounts from Composio (once in half a minute), so that one removed elsewhere is gone. */
export const connectorsStatus = (accounts = false): Promise<import("./plugins-data").ConnectorStatus> => connectorCall("connectors.status", { refresh: false, ...(accounts ? { accounts: true } : {}) });
export const connectorsCatalog = (): Promise<{ items: import("./plugins-data").Toolkit[]; categories: Array<{ id: string; name: string }> }> => connectorCall("connectors.catalog");
export const connectorsCategories = (): Promise<{ items: Array<{ id: string; name: string }> }> => connectorCall("connectors.categories");
export const connectorsTools = (id: string): Promise<{ items: import("./plugins-data").ConnectorTool[] }> => connectorCall("connectors.tools", { id });
export const connectorsSetTools = (id: string, changes: { disabled_tools?: string[]; enabled?: boolean }): Promise<unknown> => connectorCall("connectors.set_tools", { id, ...changes });
/** What adding the toolkit asks of the owner and where they find it: the fields, never a value. */
export const connectorsToolkit = (toolkit: string): Promise<import("./plugins-data").ToolkitPlan> => connectorCall("connectors.toolkit", { toolkit });
/**
 * Adds an app of the store. `fields` are what its form asked for (the owner's own key, or a developer app's id and secret):
 * they go to the core in this call, which hands them to Composio, and to nothing else.
 */
/** Adds a Composio app, or signs in to it `again`: the core then takes the place of the accounts in `replace` (a row's own
 *  重新登入), or with none named of the ones it holds as stopped, and of the app's only other account. */
export const connectorsConnect = (toolkit: string, fields?: Record<string, string>, replace: string[] = [], again = false): Promise<{ connected: boolean; error?: string; connector?: import("./plugins-data").ManagedConnector }> =>
  connectorCall("connectors.connect", { toolkit, ...(fields ? { fields } : {}), ...(replace.length ? { replace } : {}), ...(again ? { again } : {}) });
export const connectorsGoogleConnect = (): Promise<{ connected: boolean; error?: string; connector?: import("./plugins-data").ManagedConnector }> => connectorCall("connectors.google.connect");
export const connectorsDisconnect = (id: string): Promise<unknown> => connectorCall("connectors.disconnect", { id });
/** Removes one account of an app: a waiting, expired or failed one at once, a connected one after the owner's yes (the last connected one is a disconnect). */
export const connectorsRemoveAccount = (id: string, accountId: string): Promise<unknown> => connectorCall("connectors.remove_account", { id, account_id: accountId });
export const connectorsSetKey = (key: string): Promise<{ configured: boolean }> => connectorCall("connectors.set_key", { key });

export const toolsetsList = (): Promise<{ groups: ConnectionGroup[] }> => core("toolsets.list");
export const integrationsCatalog = (): Promise<{ services: StoreService[] }> => core("integrations.catalog");
/** Adds a service of the store, or signs in to a connected one again (`id`). Waits for the login in the browser: minutes. */
export const integrationsConnect = (target: { catalog_id: string } | { id: string }): Promise<ConnectResult> =>
  core("integrations.connect", target);
/** Ends the wait for a login; the call that waits then answers `cancelled`. */
export const integrationsConnectCancel = (): Promise<{ cancelled: boolean }> => core("integrations.connect_cancel");
/** Starts the sign-in of a chat's connector card; the card's new states arrive as `AgentTurn`. */
export const cardConnect = (id: string, fields?: Record<string, string>): Promise<{ card: import("./types").ConnectorCard; started: boolean }> =>
  core("integrations.card_connect", fields ? { id, fields } : { id });
/** Ends a card's sign-in that is under way. */
export const cardCancel = (id: string): Promise<{ cancelled: boolean }> => core("integrations.card_cancel", { id });
/** The key typed into a secret card goes to the core's vault and nowhere else: not to `agent.ask`, a history or a log. */
export const cardSave = (id: string, value: string): Promise<{ card: import("./types").SecretCard; saved: boolean }> =>
  core("integrations.card_save", { id, value });
/** Carries a saved card's task on again after a resume that failed, without asking for the key again. */
export const cardResume = (id: string): Promise<{ card: import("./types").SecretCard; resumed: boolean }> =>
  core("integrations.card_resume", { id });
/** 我完成了: the owner gives the computer back to the task that handed it over. */
export const cardDone = (id: string): Promise<{ card: import("./types").ComputerCard; done: boolean }> =>
  core("integrations.card_done", { id });
/** 停止 on the card of the owner's turn at the computer: the task ends and never resumes. */
export const cardStop = (id: string): Promise<{ card: import("./types").ComputerCard; stopped: boolean }> =>
  core("integrations.card_stop", { id });

/** The owner's answer on the permission card of a task that went on after the computer was given back. Bound to the card's digest. */
export const permissionAnswer = (answer: "allow" | "always" | "deny", id: string, digest: string): Promise<{ card: import("./types").PermissionCard; answered: boolean }> =>
  core(`integrations.card_${answer}`, { id, digest });

/** The owner's edit of an email draft: a new version, on top of the version whose digest the card holds. */
export const mailSave = (id: string, digest: string, fields: { to: string; cc: string; subject: string; body: string; via: string }): Promise<{ draft: import("./types").MailDraftCard | null; saved: boolean }> =>
  core("integrations.draft_save", { id, digest, ...fields });

/** 傳送: the version whose digest the card holds, once. */
export const mailSend = (id: string, digest: string, retryVersion?: number): Promise<{ draft: import("./types").MailDraftCard | null; sent: boolean }> =>
  core("integrations.draft_send", { id, digest, ...(retryVersion === undefined ? {} : { retry_version: retryVersion }) });

/** 捨棄: nothing outside changes. */
export const mailDiscard = (id: string): Promise<{ draft: import("./types").MailDraftCard | null; discarded: boolean }> =>
  core("integrations.draft_discard", { id });

/** The owner's answer to 「這封回信可以交給…寄嗎？」. Yes moves the same version to the colleague's chat; it never sends. */
export const mailHandover = (id: string, choice: "yes" | "no"): Promise<{ draft: import("./types").MailDraftCard | null; handed: boolean }> =>
  core("integrations.draft_handover", { id, choice });
/** Connects a server of the user's own. The values of its variables and headers go to the vault and never come back. */
export const integrationsAdd = (server: NewConnection): Promise<{ server: { id: string } }> => core("integrations.add", server);
export const integrationsUpdate = (id: string, server: NewConnection): Promise<{ server: { id: string } }> => core("integrations.update", { ...server, id });
export const integrationsTest = (server: (NewConnection & { id?: string }) | { id: string }): Promise<import("./types").McpTest> => core("integrations.test", server);
export const integrationsPreview = (text: string): Promise<import("./types").McpPreview> => core("integrations.preview", { text });
export const integrationsDiscover = (): Promise<import("./types").McpPreview> => core("integrations.discover");
export const integrationsImport = (ids: string[]): Promise<unknown> => core("integrations.import", { ids });
export const integrationsRefresh = (id: string): Promise<Record<string, unknown>> => core("integrations.refresh", { id });
export const integrationsSetEnabled = (id: string, enabled: boolean): Promise<Record<string, unknown>> =>
  core("integrations.set_enabled", { id, enabled });
/** Revokes the login where the server allows it, forgets the secrets and removes the service. */
export const integrationsDisconnect = (id: string): Promise<{ removed: boolean; revoked: boolean }> =>
  core("integrations.disconnect", { id });
export const integrationsSetToolEnabled = (id: string, tool: string, enabled: boolean): Promise<Record<string, unknown>> =>
  core("integrations.set_tool_enabled", { id, tool, enabled });
export const integrationsSetToolsEnabled = (id: string, tools: string[], enabled: boolean): Promise<Record<string, unknown>> =>
  core("integrations.set_tools_enabled", { id, tools, enabled });
export const integrationsApproveTool = (id: string, tool: string, fingerprint: string): Promise<Record<string, unknown>> =>
  core("integrations.approve_tool", { id, tool, fingerprint });
export const integrationsAudit = (limit = 8): Promise<{ entries: AuditEntry[] }> => core("integrations.audit", { limit });
export const connectionProposal = (params: Record<string, unknown>): Promise<{ proposal: import("./types").ConnectionProposal }> => core("integrations.proposal", params);
/** The owner's apps and how many are connected: the one count the sidebar, the 連接 tab and every model's roster share. */
export const integrationsInventory = (): Promise<AppsInventory> => core("integrations.inventory");

// ---------- messaging apps ----------
export const messagingCall = <T>(kind: "telegram" | "slack" | "discord", method: string, params?: object): Promise<T> => core(`messaging.${kind}.${method}`, params);
/** One changed file. `added` and `removed` are lines, and are missing where the core could not compare text (a picture, a large file, past the twentieth file). */

export const telegramStatus = (): Promise<TelegramStatus> => core("messaging.telegram.status");
/** Checks the bot token with Telegram and, if it works, keeps it in the vault. The token never comes back. */
export const telegramConnect = (
  token: string,
): Promise<{ ok: true; status: TelegramStatus } | { ok: false; reason: "invalid_token" | "network" | "bot_in_use" }> =>
  core("messaging.telegram.connect", { token });
export const telegramSetEnabled = (enabled: boolean): Promise<TelegramStatus> => core("messaging.telegram.set_enabled", { enabled });
/** Allows the person who was given this code. */
export const telegramApprove = (code: string): Promise<{ approved: boolean; status: TelegramStatus }> =>
  core("messaging.telegram.approve", { code });
export const telegramReject = (code: string): Promise<TelegramStatus> => core("messaging.telegram.reject", { code });
export const telegramRemoveUser = (user_id: string): Promise<TelegramStatus> => core("messaging.telegram.remove_user", { user_id });
/** Deletes the token from the vault and forgets who was allowed. */
export const telegramDisconnect = (): Promise<TelegramStatus> => core("messaging.telegram.disconnect");

export interface MemberMessagingStatus extends TelegramStatus {
  member_id: number;
  kind: "telegram";
  paired: boolean;
}
export interface MemberMessagingAccount extends MemberMessagingStatus { member_name: string }
export type MemberMessagingConnectResult = { ok: true; status: MemberMessagingStatus } |
  { ok: false; reason: "invalid_token" | "network" | "bot_in_use" };
/** A member's bot on one platform; Telegram is the default the core assumed before Slack and Discord. */
export type MessagingPlatform = "telegram" | "slack" | "discord";
const onPlatform = (member_id: number, platform: MessagingPlatform = "telegram"): { member_id: number; platform?: MessagingPlatform } => (platform === "telegram" ? { member_id } : { member_id, platform });
export const memberMessagingStatus = (member_id: number, platform?: MessagingPlatform): Promise<MemberMessagingStatus> => core("messaging.member.status", onPlatform(member_id, platform));
/** Validates the member's bot token and keeps it only in the existing vault. */
export const memberMessagingConnect = (member_id: number, token: string, platform?: MessagingPlatform): Promise<MemberMessagingConnectResult> => core("messaging.member.connect", { ...onPlatform(member_id, platform), token });
export const memberMessagingDisconnect = (member_id: number, platform?: MessagingPlatform): Promise<MemberMessagingStatus> => core("messaging.member.disconnect", onPlatform(member_id, platform));
export const memberMessagingSetEnabled = (member_id: number, enabled: boolean, platform?: MessagingPlatform): Promise<MemberMessagingStatus> => core("messaging.member.set_enabled", { ...onPlatform(member_id, platform), enabled });
export const memberMessagingApprove = (member_id: number, code: string, platform?: MessagingPlatform): Promise<{ approved: boolean; status: MemberMessagingStatus }> => core("messaging.member.approve", { ...onPlatform(member_id, platform), code });
export const memberMessagingReject = (member_id: number, code: string, platform?: MessagingPlatform): Promise<MemberMessagingStatus> => core("messaging.member.reject", { ...onPlatform(member_id, platform), code });
export const memberMessagingRemoveUser = (member_id: number, user_id: string, platform?: MessagingPlatform): Promise<MemberMessagingStatus> => core("messaging.member.remove_user", { ...onPlatform(member_id, platform), user_id });
export const messagingAccounts = (): Promise<{ accounts: MemberMessagingAccount[] }> => core("messaging.accounts");

// ---------- the device side of the core ----------

/** Passive reads keep the settings meter running while automatic detection settles. */
export const audioDevices = (refresh = true): Promise<AudioDevices> => core("audio.devices", { refresh });
/** Turns the loudness readings on or off (they arrive as `Level` events). */
export const audioMonitor = (on: boolean): Promise<Record<string, never>> => core("audio.monitor", { on });
export const modelsStatus = (): Promise<ModelsStatus> => core("models.status");
/** The catalogue of speech models for this computer: which are on disk, which is the engine, which is being fetched. */
export const modelsLocal = (): Promise<LocalModels> => core("models.local");
/**
 * Makes a model of the catalogue the local engine, downloading it first if it is not on disk
 * (progress arrives as `ModelProgress` events). Settles when it is the engine, or has been cancelled.
 */
export const modelsLocalUse = (name: string): Promise<{ ok: true; settings: BrainSettings } | { ok: false; cancelled: true }> =>
  core("models.local_use", { name });
export const modelsLocalCancel = (): Promise<{ cancelled: boolean }> => core("models.local_cancel");
export const modelsLocalDelete = (name: string): Promise<{ deleted: boolean; fallback?: string | null }> => core("models.local_delete", { name });
/** Downloads the models that are missing; progress arrives as `ModelProgress` events. */
export const modelsEnsure = (names: string[]): Promise<{ ok: boolean }> => core("models.ensure", { names });

// ---------- commands of the app ----------

/** Opens a fixed settings/login link or registered provider documentation. */
export const openLink = (url: string): Promise<void> => invoke("open_link", { url });
/** Opens a chat http(s) address through the shell's scheme and credential checks. */
export const openExternalUrl = (url: string): Promise<void> => invoke("open_external_url", { url });
/** What the clipboard holds, for a paste button: WKWebView (macOS) does not let the page read it, so the shell does there. */
export const clipboardText = (): Promise<string> => IS_MAC ? invoke<string>("clipboard_text") : navigator.clipboard.readText();
/** A sign-in in the browser has finished: the owner's way back is this window coming to the front. */
export const mainWindowForward = (): Promise<void> => invoke("main_window_forward");
export const pagesOpen = (id: string, theme: "dark" | "light"): Promise<PageOpened> => core("pages.open", { id, theme });
/** Where a YouTube video plays inside the window on a Mac: a page of the core's own host (`/v/<id>`). */
export const pagesVideoBase = (): Promise<{ base: string }> => core("pages.video_base", {});
/**
 * Which page stands open beside the composer (null: none), told to the core just before a message is sent, so the member
 * that answers knows what "here" and "this" mean and changes that page in place (core agent/pages.py `viewing`).
 */
export const pagesViewing = (id: string | null): Promise<{ viewing: string | null }> => core("pages.viewing", { id });
/** What the owner left on a page (its fields, its storage, its script's value), kept with the page and served back (R-PAGE-14). */
export const pagesState = (id: string, state: unknown): Promise<{ kept: boolean }> => core("pages.state", { id, state });
/** A report page's checked content: the app draws it (report-page.ts), in whichever theme, with no frame. */
export const reportOpen = (id: string): Promise<ReportOpened> => core("pages.open", { id, theme: "light" });
/**
 * Saves a report as the file the window drew of it (report-page.ts `reportFile`) and shows it selected in its folder.
 * The shell and the core choose the folder and the name (`report_save`, `pages.export`): no path goes from here.
 */
export const reportSave = (id: string, html: string): Promise<ReportSaved> => invoke("report_save", { id, html });
/**
 * Saves an HTML page as a file (Share, R-PAGE-08). The core builds the file from the page it keeps (`pages.export`) and
 * ignores any `html`, so the window gives none: the shell takes the same command a report's file does.
 */
export const pageSave = (id: string): Promise<ReportSaved> => invoke("report_save", { id, html: "" });
export const pagesToolCall = (id: string, tool: string, args: object): Promise<{ status: string; ok?: boolean; tool_result?: object | null; error?: string | null }> => core("pages.tool_call", { id, tool, arguments: args });


export const deviceSettingsGet = (): Promise<DeviceSettings> => invoke("device_settings_get");
export const deviceSettingsSet = (patch: Partial<DeviceSettings>): Promise<DeviceSettings> =>
  invoke("device_settings_set", { patch });
/** Takes one app off the always-allowed list of 電腦操作, under the app's lock on the settings. */
export const deviceComputerAppRemove = (exe: string): Promise<DeviceSettings> =>
  invoke("device_computer_app_remove", { exe });
/** Whether the keyboard layout has an AltGr key (Right Alt types characters). */
export const keyboardHasAltgr = (): Promise<boolean> => invoke("keyboard_has_altgr");
/** macOS: whether the app may use Accessibility (the global keys, pasting, tidying), read without asking; null on Windows. */
export const accessibilityAccess = (): Promise<boolean | null> => invoke("accessibility_access");
/**
 * macOS: opens a privacy pane of System Settings with the card under it that drags this app into the pane's list
 * (R-PRIV-AX-02). Whether the card is there: a run outside an app bundle opens the pane alone.
 */
export const permissionGuideOpen = (pane: "accessibility", language: string): Promise<boolean> =>
  invoke("permission_guide_open", { pane, language });
/** The text on the owner's clipboard, read once for the desktop viewer's paste while the owner holds the screen; null when there is none. */
export const ownerClipboardText = (): Promise<string | null> => invoke("owner_clipboard_text");
/** A number that changes whenever the owner's clipboard does; null where the system has none. */
export const ownerClipboardSequence = (): Promise<number | null> => invoke("owner_clipboard_sequence");
/** Pauses the global hotkeys while the page records a new one. */
export const hotkeysPause = (paused: boolean): Promise<void> =>
  withWindowHotkeyPause(paused, () => invoke("hotkeys_pause", { paused }));

/**
 * Practises the keys: while on, they are reported as `Hotkey` events and start no dictation and no
 * question (a lesson that shows the key being pressed). Always switch it off again.
 */
export const hotkeysPractice = (on: boolean): Promise<void> => invoke("hotkeys_practice", { on });
/** The practice's answer: Raphael's emblem appears in its corner with 《`prefix`。`text`》 and vanishes, as a real answer does. */
export const overlayRehearse = (prefix: string, text: string): Promise<void> => invoke("overlay_rehearse", { prefix, text });
/** Esc for a dictation or question that is under way (the app ignores it when none is). */
export const cancelSession = (): Promise<void> => invoke("window_hotkey", { kind: "cancel" });
/** Whether the privacy settings of Windows let desktop apps use the microphone. */
export const micAccess = (): Promise<MicAccess> => invoke("mic_access");
/** macOS: the owner's answer for the microphone, read without asking; null on Windows. */
export const microphonePermission = (): Promise<MicrophonePermission | null> => invoke("microphone_permission");
/** macOS: asks for the microphone (macOS's own question) and waits for the answer; whether it may be used now. */
export const microphoneAsk = (): Promise<boolean> => invoke("microphone_ask");

/** Starts hearing the events of the core. Call once; a page that calls again replaces the first. */
export async function subscribeMainEvents(handler: (event: MainEvent) => void): Promise<void> {
  const receive = (event: MainEvent): void => {
    if (!NOISE.has(event.type)) heard++;
    if (event.type === "CoreReady") { readyHeard = true; coreAnswered(); }
    handler(event);
  };
  deliver = receive;
  const channel = new Channel<MainEvent>(receive);
  await invoke("main_events", { channel });
}

/** Open only an opaque stored attachment, never a path supplied by a page. */
export const openAttachment = (id: string): Promise<void> => invoke("open_attachment", { id });
/** The stored file of `id` on the clipboard as a file, for a paste in Explorer, Finder or a chat. */
/** Puts a stored attachment on the clipboard as a file, under the name it was sent with (`name`: the one shown). */
export const copyAttachment = (id: string, name?: string): Promise<void> => invoke("copy_attachment", { id, name: name ?? null });
/**
 * A stored picture's, video's or sound's URL in the shell's own media protocol (media_protocol.rs): the shell grants that one
 * id after the core resolves it, and serves it under this stable URL with a year-long immutable cache lifetime. Ask through
 * media-cache.ts (`mediaUrl`), which asks once a session.
 */
export const attachmentSource = async (id: string): Promise<string> => convertFileSrc(await invoke<string>("attachment_source", { id }), "raphael-media");
export const speechSay = (text: string, language: string): Promise<{ id?: string; error?: string }> =>
  core("speech.say", { text, language });

export interface UpdateView { state: "idle" | "checking" | "found" | "downloading" | "ready" | "waiting" | "installing" | "error"; version: string; notes: string; error: string; installed?: string; }
export const updateControl = (action: "status" | "receipt" | "check" | "install" | "cancel"): Promise<UpdateView> => invoke("update_control", { action });
export const openTeamFile = (path: string): Promise<void> => invoke("open_team_file", { path });
export const checkMessagePaths = (member_id: number, paths: string[]): Promise<{ allowed: string[] }> =>
  core("computer.message_paths", { member_id, paths });
export const openMessagePath = (memberId: number, path: string): Promise<void> =>
  invoke("open_team_file", { memberId, path });
/** Opens a file a member delivered, by the handle its Library gave (`members.library_file`, checked by the core). */
export const openLibraryFile = (memberId: number, id: string): Promise<void> => invoke("open_library_file", { memberId, id });

export const usageAllowances = (): Promise<CliAllowances> => core("usage.allowances");
/** Settings › 用量 › 分析: a period's spending, replies, tool calls and messages by local day (read-only; the export stays closed). */
export const usageAnalytics = (range: UsageRange): Promise<UsageAnalytics> => core("usage.analytics", { range });
export const pickOutputFolder = (): Promise<string | null> => invoke("pick_output_folder");
/** The file or folder chosen in one open panel (macOS only: elsewhere the system's panel takes files or folders, never both). */
export const pickImportSource = (): Promise<string | null> => invoke("pick_import_source");
export const memberTemplateFile = (action: "open" | "save", text = ""): Promise<string | null> => invoke("member_template_file", { action, text });
/** The text of the template file the app was opened with (double-clicked in the file manager), once; null when there is none. */
export const memberTemplatePending = (): Promise<string | null> => invoke("member_template_pending");
// Group threads reuse the same worker and safety gate as individual conversations.
export const routineRuns = (routineId: number): Promise<{ runs: RoutineRun[]; total?: number }> => core("routines.runs", { routine_id: routineId });
export const roomsList = (): Promise<{ rooms: Room[] }> => core("rooms.list");
export const roomsCreate = (room: { name?: string; member_ids: number[]; group_id?: number | null; default_responder?: string; request_id?: string }): Promise<{ room: Room }> => core("rooms.create", room);
export const roomsDelete = (roomId: number): Promise<{ deleted: boolean }> => core("rooms.delete", { room_id: roomId });
export const roomsUpdate = (roomId: number, patch: { name?: string; member_ids?: number[]; default_responder?: string; roles?: Record<string, string>; pinned?: boolean; hidden?: boolean; read?: boolean; read_through?: number }): Promise<{ room: Room }> => core("rooms.update", { room_id: roomId, ...patch });
export const roomTranscribe = (data: string, uiLanguage: string): Promise<{ text: string }> => core("rooms.transcribe", { data, ui_language: uiLanguage });
export const roomMessages = (roomId: number, before?: number, threadId?: number): Promise<{ parent?: RoomMessage | null; messages: RoomMessage[]; decisions?: import("./types").RoomDecision[]; pending_questions?: OwnerQuestion[]; exchange?: import("./types").RoomExchange | null; handoffs?: import("./types").HandoffView[] }> => core("rooms.messages", { room_id: roomId, before, ...(threadId === undefined ? {} : { thread_id: threadId }) });
export const roomSend = (roomId: number, text: string, requestId: string, uiLanguage: string, attachments: WireAttachment[] = [], replyTo?: number, threadId?: number): Promise<{ message_id: number; duplicate: boolean }> => core("rooms.send", { ...(threadId === undefined ? {} : { thread_id: threadId }), room_id: roomId, text, request_id: requestId, ui_language: uiLanguage, ...(attachments.length ? { attachments } : {}), ...(replyTo !== undefined ? { reply_to: replyTo } : {}) });
export const roomStop = (roomId: number, threadId?: number): Promise<{ stopped: boolean }> => core("rooms.stop", { room_id: roomId, ...(threadId === undefined ? {} : { thread_id: threadId }) });
export const keepAwakeGet = (): Promise<boolean> => invoke("schedule_keep_awake_get");
export const keepAwakeSet = (enabled: boolean): Promise<boolean> => invoke("schedule_keep_awake_set", { enabled });
// Member profile resources use the same member boundary as conversations.
const skillScope = (memberId: number): { member_id: number; shared?: boolean } => memberId === -1 ? { member_id: 0, shared: true } : { member_id: memberId };
export const membersSkillsList = (memberId: number): Promise<{ skills: import("./types").MemberSkill[]; library?: import("./types").LibraryRef[] }> => core("members.skills.list", { ...skillScope(memberId) });
export const membersSkillsImport = (memberId: number, source: string): Promise<{ skill: import("./types").MemberSkill; skills?: import("./types").MemberSkill[] }> => core("members.skills.import", { ...skillScope(memberId), source });
export const membersSkillsUpdate = (memberId: number, id: number, enabled: boolean): Promise<unknown> => core("members.skills.update", { ...skillScope(memberId), id, enabled });
/** A skill and its whole Markdown document, for its page (one that is switched off too). */
export const membersSkillsRead = (memberId: number, id: number): Promise<{ skill: import("./types").MemberSkill; text: string }> => core("members.skills.read", { ...skillScope(memberId), id });
/** Replaces the document of a skill; its name and description (when the model should use it) are read from the new one. */
export const membersSkillsEdit = (memberId: number, id: number, text: string): Promise<{ skill: import("./types").MemberSkill }> => core("members.skills.update", { ...skillScope(memberId), id, text });
export const membersSkillsDelete = (memberId: number, id: number): Promise<unknown> => core("members.skills.delete", { ...skillScope(memberId), id });
export const membersCommandsList = (memberId: number): Promise<{ commands: import("./types").MemberCommand[] }> => core("members.commands.list", { member_id: memberId });
export const membersCommandsSave = (memberId: number, command: Omit<import("./types").MemberCommand, "id"> & { id?: number }): Promise<unknown> => core("members.commands.save", { member_id: memberId, ...command });
export const membersCommandsDelete = (memberId: number, id: number): Promise<unknown> => core("members.commands.delete", { member_id: memberId, id });
