import { findTexts } from "./conversation-find-text";
import { cardHTML } from "./card";
import { replySpeechEnabled } from "./reply-speech";
import { missingHTML, missingRepairHTML, missingText, type Missing } from "./missing";
import { fileKind, sentFileHTML } from "./attachments";
import { videoPlayerHTML } from "./media-player";
import { computerCardsHTML } from "./computer-card";
import { connectorCardsHTML, resumedLineHTML } from "./connector-card";
import { COUNT, NAME, eventLineHTML, eventPeopleHTML } from "./event-line";
import { delegateGroupHTML } from "./delegate-line";
import { handoffGroupHTML } from "./handoff-line";
import { reactionRowHTML, withReactions } from "./message-metadata";
import { showsMailCard, mailCardsHTML, mailHandedLinesHTML } from "./mail-card";
import { pageCardsHTML } from "./page-card";
import { showsOwnerQuestion, waitsForYes, ownerQuestionsHTML, permissionCardsHTML, settledByMessage, settledQuestions, standsLast } from "./permission-card";
import { chatCardsHTML } from "./chat-cards";
import { feedCardsHTML, type ProposalOf, type TaskStateOf } from "./proactive-cards";
import { secretCardsHTML, secretResumedLineHTML, secretNeedsInput } from "./secret-card";
import { mcpProposalsHTML } from "./mcp-proposal";
import { liveAction, pastStep, workAction, workActions } from "./work-actions";

import { t } from "./i18n";
import { knownCatalog } from "./brain-lists";
import { modelDisplayName } from "./model-picker";
import { composioAction, composioText, isComposioTool } from "./composio-result";
import type { MessageKey } from "./i18n/zh-TW";

import { plainReplies } from "../shared/anime";
import { messageExpandHTML } from "./message-preview";
import { TYPED, VOICE, delegatedTurn, exchangeTurn, hasDetail, highlightHTML, newestMatch, sourceOf, sentMessages, turnLineArrival, turnMessageOrder, type TurnPart } from "./conversation";
import { receivedLineHTML } from "./exchange-line";
import { isBotRename, isSettledDraftTurn, settledDraftHTML } from "./member-draft";
import { fileLinkStamp, linkedText, messageHTML, ownerMessageHTML, replyContentHTML, type KnownFiles } from "./message-content";
import type { MentionTarget } from "./mention-text";
import { quoteHTML } from "./message-quote";
import { mediaAttachment, mediaPicture, mediaVideo } from "./picture-message";
import { earlierVersion, gaveTurn, ownerEditable, ownerEditorHTML, versionPagerHTML, type OwnerEditing } from "./message-edit";
import { formatNumber, formatUsd, listText } from "./format";
import { formatPerMtok } from "./pricing";
import { SERVICE_ICONS, brandStyle, hasLogo, serviceIconOf, serviceIconSVG, serviceLogoHTML } from "./service-icons";
import { appLogo } from "./app-logos";
import { pluginLogoURL } from "./plugins-data";
import { genericGlyph } from "./service-mark";
import { CLIS } from "./cli-list";
import type { AgentStep, AgentTask, AgentTurn, CliBrainId, MainEvent, MediaPayload, MessageQuote, TurnAttachment } from "./types";
import { btn, esc, ico, iconBtn } from "./ui";
import { raphaelName } from "./raphael";

const SPINNER = `<span class="spin" aria-hidden="true"></span>`;

const plain = (key: MessageKey): string => (t as (key: MessageKey) => string)(key);

const RAPHAEL = "Raphael";

const BUILTIN_TITLES: Record<string, MessageKey> = {
  search_flights: "forms.flights", search_hotels: "forms.hotels", search_products: "forms.products",
  weather: "agent.tool.weather",
  map: "agent.tool.map",
  stock_quote: "forms.stock",
  finance_card: "forms.finance",
  sports_scores: "forms.scores",
  show_items: "forms.showItems",
  show_trip: "forms.showTrip",
  web_search: "agent.tool.webSearch",
  local_time: "agent.tool.time",
  find_tools: "agent.tool.findTools",
  ask_member: "agent.tool.askMember",
};
const COMMAND_TITLES: Record<string, MessageKey> = {
  open: "agent.cmd.open",
  volume_up: "agent.cmd.volumeUp",
  volume_down: "agent.cmd.volumeDown",
  volume_mute: "agent.cmd.volumeMute",
  media_play_pause: "agent.cmd.playPause",
  media_next: "agent.cmd.next",
  media_previous: "agent.cmd.previous",
  lock_screen: "agent.cmd.lock",
  copy_text: "agent.cmd.copy",
};
const COMPUTER_TITLES: Record<string, MessageKey> = {
  apps: "agent.computer.apps",
  look: "agent.computer.look",
  open: "agent.computer.open",
  focus: "agent.computer.focus",
  click: "agent.computer.click",
  type: "agent.computer.type",
  keys: "agent.computer.keys",
  scroll: "agent.computer.scroll",
};
const REASONS: Record<string, MessageKey> = {
  password: "agent.reason.password",
  handoff: "agent.reason.handoff",
  refused_app: "agent.reason.refused_app",
  interrupted: "agent.reason.interrupted",
  forbidden: "agent.reason.forbidden",
  bad_arguments: "agent.reason.bad_arguments",
  auth_expired: "agent.reason.auth",
  permission_denied: "agent.reason.denied",
  tool_broken: "agent.reason.protocol",
  unknown: "agent.reason.error",
  auth: "agent.reason.auth",
  missing_secret: "agent.reason.missing_secret",
  denied: "agent.reason.denied",
  declined: "cards.denied",
  timeout: "agent.reason.timeout",
  network: "agent.reason.network",
  cli_stopped: "agent.reason.cliStopped",
  not_found: "agent.reason.not_found",
  unreadable: "agent.reason.unreadable",
  blocked: "agent.reason.blocked",
  approval_required: "agent.reason.approval_required",
  descriptor_changed: "agent.reason.approval_required",
  memory_refused: "agent.reason.memory_refused",
  secret_store: "agent.reason.secret_store",
  url_not_seen: "agent.reason.url_not_seen",
  gone: "agent.reason.gone",
  tool_error: "agent.reason.tool_error",
  computer_fault: "agent.reason.computer_fault",
  plan_excluded: "agent.reason.plan_excluded",
  allowance_spent: "agent.reason.allowance_spent",
  protocol: "agent.reason.protocol",
  cancelled: "agent.reason.cancelled",
  not_made: "agent.reason.not_made",
  credits: "agent.reason.credits",
  budget: "agent.reason.budget",
  no_key: "agent.reason.no_key",
  error: "agent.reason.error",
};
export const RERUNNABLE: ReadonlySet<string> = new Set(["interrupted", "cancelled", "limit", "failed"]);
const UNFINISHED_CAUSES = {
  closed: "agent.unfinished.closed",
  connection: "agent.unfinished.connection",
  service: "agent.unfinished.service",
} as const satisfies Record<NonNullable<AgentTurn["unfinished_cause"]>, MessageKey>;

const TASK_ENDS: Record<string, MessageKey> = {
  limit: "agent.taskLimit",
  failed: "agent.taskFailed",
  interrupted: "agent.taskInterrupted",
};

export const READ_WORDS: ReadonlySet<string> = new Set([
  "get", "list", "search", "find", "read", "fetch", "query", "lookup", "describe", "show",
  "view", "check", "count", "retrieve", "browse", "inspect", "export", "download", "preview",
  "summarize", "who", "whoami", "status", "info", "history", "resolve", "explain", "analyze",
]);
const WORD = /[A-Z]?[a-z0-9]+|[A-Z]+(?![a-z])/g;

export function toolAccess(name: string, service = ""): "read" | "write" {
  let rest = name;
  const prefix = service.trim().toLowerCase();
  if (prefix) {
    for (const sep of ["-", "_", "."]) if (rest.toLowerCase().startsWith(prefix + sep) && rest.length > prefix.length + 1) rest = rest.slice(prefix.length + 1);
  }
  const first = rest.match(WORD)?.[0]?.toLowerCase();
  return first !== undefined && READ_WORDS.has(first) ? "read" : "write";
}

const BUILTIN_READS: ReadonlySet<string> = new Set([...READ_WORDS, "help", "overview"]);
function builtinAccess(name: string): "read" | "write" {
  if (name === "finance_card" || name === "stock_quote" || name === "sports_scores") return "read";
  const words = (name.match(WORD) ?? []).map((word) => word.toLowerCase());
  return words.length > 0 && (BUILTIN_READS.has(words[0]) || BUILTIN_READS.has(words[words.length - 1])) ? "read" : "write";
}

export function stepTitle(step: AgentStep): string {
  if (step.kind === "model") return t("agent.stepThinking");
  if (!step.tool) return t("agent.stepUnknown");
  if (step.kind === "command") return plain(COMMAND_TITLES[step.tool] ?? "agent.cmd.other");
  if (step.kind === "computer") return plain(COMPUTER_TITLES[step.tool] ?? "agent.computer.other");
  if (step.server === "media" && step.tool === "image_generate") return t("media.image");
  if (step.server === "media" && step.tool === "video_generate") return t("media.video");
  if (step.server === "media" && step.tool === "text_to_speech") return t("speech.output");
  if (!step.server || step.server === RAPHAEL) {
    return plain(BUILTIN_TITLES[step.tool] ?? (builtinAccess(step.tool) === "read" ? "agent.tool.readOnly" : "agent.tool.changeOnly"));
  }
  return t(toolAccess(step.tool, step.server) === "read" ? "agent.tool.read" : "agent.tool.write", { p0: step.server });
}

export function stepToolTip(step: AgentStep): string {
  if (step.kind === "model" || !step.tool) return "";
  if (step.kind === "command") return COMMAND_TITLES[step.tool] ? "" : step.tool;
  if (step.kind === "computer") return step.server ?? "";
  return step.server === RAPHAEL && BUILTIN_TITLES[step.tool] ? "" : step.tool;
}

export function stepPlace(step: AgentStep): string {
  if (step.kind === "command" || step.kind === "computer") return t("agent.thisPc");
  if (step.kind === "model" || step.server === RAPHAEL || !step.server) return "";
  return step.server;
}

export function reasonText(step: AgentStep): string {
  if (step.missing) return missingText(step.missing);
  if (step.outcome === "ok") return "";
  if (["encrypted", "bad_pdf", "no_text"].includes(step.reason ?? "")) return (t as (key: MessageKey) => string)(`missing.${step.reason}` as MessageKey);
  if (["bad_url", "blocked_address", "redirects", "unsupported_type"].includes(step.reason ?? "")) return t("missing.urlRead");
  if (step.kind === "computer" && step.reason === "denied") return t("agent.reason.notAllowed");
  const key = REASONS[step.reason ?? ""] ?? (step.outcome === "timeout" ? REASONS.timeout : step.outcome === "blocked" ? REASONS.blocked : REASONS.error);
  return plain(key);
}

export function formatDuration(ms: number): string {
  const safe = Math.max(0, ms);
  if (safe < 50) return t("agent.seconds", { p0: `<${formatNumber(0.1, 1)}` });
  if (safe < 10_000) return t("agent.seconds", { p0: formatNumber(Math.round(safe / 100) / 10, 1, 1) });
  const seconds = Math.round(safe / 1000);
  if (seconds < 60) return t("agent.seconds", { p0: seconds });
  return t("agent.minutes", { p0: Math.floor(seconds / 60), p1: String(seconds % 60).padStart(2, "0") });
}

export const shortModel = (model: string): string => model.slice(model.lastIndexOf("/") + 1);

export const shownSteps = (turn: AgentTurn): AgentStep[] => (turn.steps ?? []).filter((step) => (step.kind !== "model" || step.outcome !== "ok") && step.outcome !== "cancelled" && !bookkeeping(step));

export const bookkeeping = (step: AgentStep): boolean =>
  (step.server === RAPHAEL && step.tool === "next_step") ||
  step.outcome === "ok" &&
  ((step.server === RAPHAEL && step.tool === "find_tools") ||
    (step.kind === "computer" && (step.tool === "apps" || step.tool === "look")));

export const isLive = (task: AgentTask | null | undefined): boolean => task?.state === "running" || task?.state === "queued";

export function workMs(turn: AgentTurn, nowMs: number): number {
  const task = turn.task;
  if (task?.started_at_ms) return (task.finished_at_ms ?? nowMs) - task.started_at_ms;
  const steps = turn.steps ?? [];
  if (steps.length === 0) return 0;
  const start = Math.min(...steps.map((step) => step.at_ms - step.ms));
  const end = Math.max(...steps.map((step) => step.at_ms));
  return Math.max(end - start, 0);
}

export const stepKey = (turn: AgentTurn, index: number): string => `${turn.id}:${index}`;

const STORED_FILE = /^[a-f0-9]{32}\.[a-z0-9]{1,12}$/;
const filesOfTurn = new WeakMap<AgentTurn, TurnAttachment[]>();
function turnFiles(turn: AgentTurn): TurnAttachment[] {
  let files = filesOfTurn.get(turn);
  if (!files) {
    files = (turn.attachments ?? []).filter(file => typeof file.id === "string" && STORED_FILE.test(file.id) && typeof file.name === "string");
    for (const message of sentMessages(turn)) {
      if (message.kind !== "media") continue;
      try {
        const file = JSON.parse(message.text)?.attachment as TurnAttachment | undefined;
        if (file && typeof file.id === "string" && STORED_FILE.test(file.id) && typeof file.name === "string") files.push(file);
      } catch { }
    }
    filesOfTurn.set(turn, files);
  }
  return files;
}

export function knownFiles(turns: readonly AgentTurn[]): KnownFiles {
  const known = new Map<string, TurnAttachment>();
  for (const turn of turns) for (const file of turnFiles(turn)) known.set(file.id!, file);
  return known;
}

export function fileLinks(turn: AgentTurn, files: KnownFiles | undefined): string {
  if (!files?.size) return "";
  return [turn.text, ...(turn.messages ?? []).filter(message => message.kind === "reply").map(message => message.text)].map(text => fileLinkStamp(text, files)).filter(Boolean).join(";");
}

export interface TimelineState {
  readOnly?: boolean;
  open: Map<number, boolean>;
  thinkingOpen: Map<number, boolean>;
  workStartedAt: Map<number, number>;
  seen: Set<string>;
  stopping: Set<number>;
  sendingNow: Set<number>;
  rerunning: Set<number>;
  signin: Map<number, SigninPhase>;
  live: Set<number>;
  ended: Set<number>;
  nowMs: number;
  expandedMessages: Set<string>;
  cardsShown: Set<string>;
  bubbleEditing?: OwnerEditing | null;
  files?: KnownFiles;
  hasRoutine?: (id: number) => boolean;
}

export const emptyTimelineState = (): TimelineState => ({
  open: new Map(),
  thinkingOpen: new Map(),
  workStartedAt: new Map(),
  seen: new Set(),
  stopping: new Set(),
  sendingNow: new Set(),
  rerunning: new Set(),
  signin: new Map(),
  live: new Set(),
  ended: new Set(),
  nowMs: Date.now(),
  expandedMessages: new Set(),
  cardsShown: new Set(),
  bubbleEditing: null,
});

export const stepsOpen = (turn: AgentTurn, state: TimelineState): boolean => state.open.get(turn.id) ?? isLive(turn.task);

export function noteTaskEnds(turns: readonly AgentTurn[], state: TimelineState): void {
  state.ended.clear();
  for (const turn of turns) {
    const task = turn.task;
    if (!task) continue;
    if (isLive(task)) state.live.add(task.id);
    else if (state.live.delete(task.id)) state.ended.add(task.id);
  }
}

function stepIcon(step: AgentStep): string {
  const place = esc(stepPlace(step));
  const named = place ? `role="img" aria-label="${place}" title="${place}"` : `aria-hidden="true"`;
  if (step.kind === "command" || step.kind === "computer") return `<span class="step-ic" ${named}>${ico("monitor")}</span>`;
  if (step.kind === "model") return `<span class="step-ic" ${named}>${ico("sparkle")}</span>`;
  if (!step.server || step.server === RAPHAEL) {
    const own = step.tool === "weather" ? ico("cloud") : step.tool === "map" ? ico("map") : step.tool === "web_search" ? ico("globe") : step.tool === "local_time" ? ico("clock")
      : step.tool === "ask_member" ? ico("chat") : builtinAccess(step.tool ?? "") === "write" ? ico("pencil") : ico("search");
    return `<span class="step-ic" ${named}>${own}</span>`;
  }
  const mark = serviceIconOf({ name: step.server });
  if (mark && hasLogo(mark)) return `<span class="step-ic logo-art" ${named}>${serviceLogoHTML(mark)}</span>`;
  if (mark) return `<span class="step-ic logo-mono"${brandStyle(mark)} ${named}>${serviceIconSVG(mark)}</span>`;
  const picture = pluginLogoURL(step.server ? appLogo(step.server) : undefined);
  return picture
    ? `<span class="step-ic logo-art" ${named}><img class="logo" src="${esc(picture)}" alt="" referrerpolicy="no-referrer" loading="lazy"></span>`
    : `<span class="step-ic" ${named}>${genericGlyph()}</span>`;
}

export function stepHTML(step: AgentStep, isNew: boolean): string {
  const ok = step.outcome === "ok";
  const why = reasonText(step);
  const tip = stepToolTip(step);
  return (
    `<li class="step ${ok ? "is-ok" : "is-bad"}${isNew ? " is-new" : ""}">` +
    stepIcon(step) +
    `<span class="step-main"><span class="step-t"${tip ? ` title="${esc(tip)}"` : ""}>${esc(stepTitle(step))}</span>` +
    mediaBillHTML(step) +
    (step.detail && isComposioTool(step.server, step.tool) ? `<span class="step-detail">${linkedText(composioText(step.detail, step.tool ?? "Composio", "tool"))}</span>` : "") +
    (step.missing ? missingHTML(step.missing) : ok ? "" : `<span class="step-why">${esc(why)}</span>`) +
    `</span>` +
    `<span class="step-end"><span class="step-ms num">${esc(formatDuration(step.ms))}</span>` +
    `<span class="step-mark" role="img" aria-label="${esc(ok ? t("agent.ok") : why)}">${ok ? ico("check") : ico("x")}</span></span>` +
    `</li>`
  );
}

function mediaBillHTML(step: AgentStep): string {
  if (step.server !== "media" || !step.detail) return "";
  try {
    const bill = JSON.parse(step.detail);
    if (typeof bill.model !== "string" || !bill.model) return "";
    const cost = typeof bill.cost_usd === "number" && Number.isFinite(bill.cost_usd) && bill.cost_usd >= 0 ? formatPerMtok(bill.cost_usd) : t("media.costUnknown");
    return `<span class="step-detail">${esc(t("media.bill", { p0: bill.model, p1: cost }))}</span>`;
  } catch { return ""; }
}

function liveStepHTML(task: AgentTask): string {
  const since = task.started_at_ms;
  const words = task.state === "queued" ? t("agent.queued") : t("agent.thinking");
  return (
    `<li class="step is-live">` +
    `<span class="step-ic">${SPINNER}</span>` +
    `<span class="step-main"><span class="step-t shimmer">${esc(words)}</span></span>` +
    `<span class="step-end">${since ? `<span class="step-ms num" data-since="${since}"></span>` : ""}</span>` +
    `</li>`
  );
}

const actionsText = (count: number): string => (count === 1 ? t("agent.stepsDoneOne") : t("agent.stepsDone", { p0: count }));

const cardPresence = new WeakMap<AgentTurn, boolean>();

export function hasConversationCards(turn: AgentTurn): boolean {
  const known = cardPresence.get(turn);
  if (known !== undefined) return known;
  const shown = !!(turn.connectors?.length || turn.connection_proposals?.length || turn.secrets?.length ||
    turn.pairings?.length || turn.templates?.length || turn.permissions?.some(waitsForYes) ||
    turn.drafts?.some(draft => showsMailCard(turn, draft)) || turn.pages?.length ||
    turn.owner_questions?.some(question => showsOwnerQuestion(turn, question)) ||
    sentMessages(turn).some(message => message.kind === "media" && (mediaMissing(message.text) || mediaAttachment(message.text))));
  cardPresence.set(turn, shown);
  return shown;
}

export function conversationCardsHTML(turn: AgentTurn, memberName?: string, pictureActions?: string): string {
  return connectorCardsHTML(turn) + mcpProposalsHTML(turn) + secretCardsHTML(turn) + chatCardsHTML(turn) + permissionCardsHTML(turn, () => false, memberName) +
    mailCardsHTML(turn) + pageCardsHTML(turn) + ownerQuestionsHTML(turn) +
    sentMessages(turn).filter(message => message.kind === "media").map(message => artifactHTML(message.text, message.seq, replySpeaks(turn), pictureActions === undefined ? undefined : { actions: pictureActions })).join("");
}

const replySpeaks = (turn: AgentTurn): boolean => !!turn.text?.trim() || (turn.messages ?? []).some(message => message.kind === "reply" && message.text.trim());

export function summaryText(turn: AgentTurn, nowMs: number): { lead: string; time: string; failed: number } {
  const steps = shownSteps(turn).filter((step) => step.kind !== "model");
  const failed = shownSteps(turn).filter((step) => step.outcome !== "ok").length;
  const task = turn.task;
  const done = actionsText(steps.length);
  let lead = done;
  if (isLive(task)) lead = task!.state === "queued" ? t("agent.queued") : t("agent.working");
  else if (task?.state === "waiting") lead = task.waiting_owner ? t("ownerQuestion.waiting", { p0: task.waiting_owner }) : t("agent.taskWaiting");
  else if (task && TASK_ENDS[task.state]) lead = `${plain(TASK_ENDS[task.state])} · ${done}`;
  const ms = task?.state === "waiting" ? 0 : workMs(turn, nowMs);
  return { lead, time: ms > 0 || isLive(task) ? formatDuration(ms) : "", failed };
}

function stepsBodyHTML(turn: AgentTurn, state: TimelineState, open: boolean): string {
  const live = isLive(turn.task);
  const rows = shownSteps(turn).map((step, index) => stepHTML(step, !state.seen.has(stepKey(turn, index)))).join("") + (live ? liveStepHTML(turn.task!) : "");
  return (
    `<div class="steps-body" id="steps-${esc(turn.id)}"${open ? "" : " inert"}><div class="steps-clip">` +
    `<ol class="steps-list" aria-label="${esc(t("agent.stepsList"))}">${rows}</ol>` +
    `</div></div>`
  );
}

function stepsLineHTML(turn: AgentTurn, state: TimelineState): string {
  const open = stepsOpen(turn, state);
  const { lead, time, failed } = summaryText(turn, state.nowMs);
  const bad = failed ? t(failed === 1 ? "agent.stepsFailedOne" : "agent.stepsFailed", { p0: failed }) : "";
  const words = [lead, time, bad].filter(Boolean).join(" · ");
  const summary = btn(
    `<span class="steps-chev">${ico("right")}</span><span>${esc(lead)}</span>` +
      (time ? `<span class="num">· ${esc(time)}</span>` : "") +
      (bad ? `<span class="steps-bad">· ${esc(bad)}</span>` : ""),
    "steps-sum",
    ` data-act="steps" aria-expanded="${open}" aria-controls="steps-${esc(turn.id)}" aria-label="${esc(words)}"`,
  );
  return `<div class="steps" data-open="${open}">${summary}${stepsBodyHTML(turn, state, open)}</div>`;
}

function taskCardHTML(turn: AgentTurn, state: TimelineState): string {
  const task = turn.task!;
  const live = isLive(task);
  const open = stepsOpen(turn, state);
  const { lead, time, failed } = summaryText(turn, state.nowMs);
  const bad = failed ? t(failed === 1 ? "agent.stepsFailedOne" : "agent.stepsFailed", { p0: failed }) : "";
  const words = [lead, live ? "" : time, bad].filter(Boolean).join(" · ");
  const ended = state.ended.has(task.id);
  const waiting = task.state === "waiting";
  const mark = live
    ? task.state === "queued" ? ico("clock") : SPINNER
    : waiting ? ico("clock")
    : task.state === "done" ? `<span class="task-check${ended ? " is-pop" : ""}">${ico("check")}</span>` : task.state === "cancelled" ? "" : ico("stop");
  const since = live ? task.started_at_ms ? ` data-since="${task.started_at_ms}"` : ` data-duration="${workMs(turn, 0)}"` : "";
  const summary = btn(
    (mark ? `<span class="task-mark">${mark}</span>` : "") + `<span class="task-lead">${esc(lead)}</span>` +
      (time ? `<span class="task-time num"${since}>${live ? "" : esc(time)}</span>` : "") +
      (bad ? `<span class="steps-bad">${esc(bad)}</span>` : "") +
      `<span class="steps-chev">${ico("down")}</span>`,
    "task-sum",
    ` data-act="steps" aria-expanded="${open}" aria-controls="steps-${esc(turn.id)}" aria-label="${esc(words)}"`,
  );
  const stopping = (live || waiting) && state.stopping.has(task.id);
  const stop = live || waiting
    ? `<button type="button" class="btn sm stop" data-act="stop" data-task="${esc(task.id)}"${stopping ? " disabled" : ""}>${esc(stopping ? t("agent.stopping") : t("agent.stop"))}</button>`
    : "";
  const again = RERUNNABLE.has(task.state)
    ? `<button type="button" class="btn sm rerun" data-act="rerun" data-task="${esc(task.id)}"${state.rerunning.has(task.id) ? " disabled" : ""}>${esc(t("agent.rerun"))}</button>`
    : "";
  return (
    `<div class="steps task${live ? " is-live" : ""}" data-open="${open}">` +
    `<div class="task-head">${summary}${stop}${again}</div>` +
    stepsBodyHTML(turn, state, open) +
    `</div>`
  );
}

export function stepsHTML(turn: AgentTurn, state: TimelineState): string {
  if (turn.task) return taskCardHTML(turn, state);
  return shownSteps(turn).length === 0 ? "" : stepsLineHTML(turn, state);
}

export const wantsRefresh = (event: MainEvent): boolean => event.type === "AgentTurn" || event.type === "WorkerChanged";

export async function requestStop(
  state: TimelineState,
  taskId: number,
  cancel: (taskId: number) => Promise<{ cancelled: boolean }>,
): Promise<{ cancelled: boolean; error?: unknown }> {
  state.stopping.add(taskId);
  try {
    const { cancelled } = await cancel(taskId);
    if (!cancelled) state.stopping.delete(taskId);
    return { cancelled };
  } catch (error) {
    state.stopping.delete(taskId);
    return { cancelled: false, error };
  }
}

export function forgetReruns(state: TimelineState, turns: readonly AgentTurn[]): void {
  const shown = new Set(turns.flatMap((turn) => (turn.task ? [turn.task.id] : [])));
  for (const id of [...state.rerunning]) if (!shown.has(id)) state.rerunning.delete(id);
}

export async function requestRerun(
  state: TimelineState,
  taskId: number,
  rerun: (taskId: number) => Promise<{ task_id: number }>,
): Promise<{ started: boolean; error?: unknown }> {
  state.rerunning.add(taskId);
  try {
    await rerun(taskId);
    return { started: true };
  } catch (error) {
    state.rerunning.delete(taskId);
    return { started: false, error };
  }
}

export function markSeen(turns: readonly AgentTurn[], state: TimelineState): void {
  for (const turn of turns) shownSteps(turn).forEach((_, index) => state.seen.add(stepKey(turn, index)));
}

export const sourceIcon = (source: string): string =>
  source === VOICE
    ? ico("mic")
    : source === "telegram"
      ? `<svg class="i tg-i" viewBox="0 0 24 24" aria-hidden="true"><path d="${SERVICE_ICONS.telegram.path}"/></svg>`
      : source === TYPED
        ? ico("keyboard")
        : ico("send");

export function sourceName(source: string): string {
  if (source === VOICE) return t("agent.sourceVoice");
  if (source === "telegram") return t("agent.sourceTelegram");
  if (source === TYPED) return t("agent.sourceTyped");
  return source.charAt(0).toUpperCase() + source.slice(1);
}

export function answerMeta(turn: AgentTurn): string {
  const parts: string[] = [];
  if (turn.status === "confirm") parts.push(t("agent.waiting"));
  if (turn.model) parts.push(modelDisplayName(knownCatalog(), turn.model));
  if (turn.cost_usd && turn.cost_usd > 0) parts.push(formatUsd(turn.cost_usd));
  return parts.join(" · ");
}

export interface TurnLook {
  exchangeTogether?: readonly AgentTurn[];
  deferPresence?: boolean;
  readOnlyTail?: string;
  presenceTurnId?: number | null;
  revealing?: (turnId: number) => boolean;
  waitingForOwner?: (turnId: number) => boolean;
  regenerateTurnId?: number;
  latestFailedTurnId?: number;
  unfinishedTurnId?: number;
  unfinishedError?: string;
  signinTurnId?: number;
  nextStepTurnId?: number;
  face: (loop: boolean) => string;
  liveFace?: (doer?: number) => string;
  activityLabel?: string;
  query?: string;
  skills?: ReadonlyMap<string, number>;
  memberName?: (id: number) => string;
  memberFace?: (id: number, size?: number) => string;
  memberAccent?: (id: number) => string;
  answerable?: (cardId: string) => boolean;
  taskState?: TaskStateOf;
  proposalOf?: ProposalOf;
  cardTurn?: ReadonlyMap<number, number>;
  mentions?: readonly MentionTarget[];
  part?: TurnPart;
  cardsStand?: boolean;
}

export const turnDoer = (turn: AgentTurn): number => turn.task_step?.member_id ?? turn.member_id ?? 0;

export function routineLineHTML(turn: AgentTurn, hasRoutine?: TimelineState["hasRoutine"], look?: Pick<TurnLook, "memberFace">): string {
  const title = turn.question.trim();
  if (turn.task_step && turn.task_step.conversation_id === turn.conversation_id) {
    const doer = turnDoer(turn), face = doer ? look?.memberFace?.(doer, 20) : "";
    return `<div class="routine-origin">${face ? `${face}<b>${esc(turn.task_step.member_name ?? "")}</b>` : ico("steps")}<span>${esc(title)}</span></div>`;
  }
  if (turn.task_step) {
    const { task_id, conversation_id } = turn.task_step;
    const line = ico("steps") + `<span>${esc(t("proactive.stepLine", { p0: raphaelName() }))}${title ? ` · ${esc(title)}` : ""}</span>`;
    return `<div class="routine-origin">${conversation_id === null ? line : btn(line, "sm routine-run-link", ` data-rz="open-task" data-task="${task_id}" data-conversation="${conversation_id}" data-tooltip="${esc(title)}"`)}</div>`;
  }
  if (turn.routine && hasRoutine?.(turn.routine.id) !== false) return `<div class="routine-origin">${btn(ico("repeat") + `<span>${esc(title || t("members.routineLine"))}</span>`, "sm routine-run-link", ` data-act="open-routine" data-routine="${turn.routine.id}" data-tooltip="${esc(title)}"`)}</div>`;
  return `<div class="routine-origin">${ico("repeat")}<span>${esc(t("members.routineLine"))}${title ? ` · ${esc(title)}` : ""}</span></div>`;
}

export function filesHTML(files: readonly TurnAttachment[] | undefined): string {
  if (!files || files.length === 0) return "";
  const drawn = (file: TurnAttachment): boolean => !!(file.id || file.preview);
  const pictures = files.filter(file => fileKind(file.mime) === "image" && drawn(file));
  const thumbs = pictures.length > 1 ? pictures : [];
  const visual = files.filter(file => !thumbs.includes(file) && ["image", "video"].includes(fileKind(file.mime)) && drawn(file));
  const rest = files.filter(file => !thumbs.includes(file) && !visual.includes(file));
  return `<div class="me-files">${thumbs.length ? `<div class="attachment-thumbs">${thumbs.map(file => sentFileHTML(file)).join("")}</div>` : ""}` +
    `${visual.length ? `<div class="attachment-grid${visual.length > 1 ? " is-multiple" : ""}">${visual.map(file => sentFileHTML(file)).join("")}</div>` : ""}${rest.map(file => sentFileHTML(file)).join("")}</div>`;
}

export const withFilesHTML = (files: readonly TurnAttachment[] | undefined, bubble: string): string =>
  files?.length ? `<div class="owner-content">${filesHTML(files)}${bubble}</div>` : bubble;

export function waitsAtCard(turn: AgentTurn): boolean {
  return !!(turn.permissions?.some(card => card.state === "pending") || turn.secrets?.some(card => card.state === "pending" || card.state === "failed") || turn.connectors?.some(card => !card.suggested && (card.state === "pending" || card.state === "authorizing")) || turn.computers?.some(card => card.state === "control") || turn.owner_questions?.some(question => question.state === "asked"));
}

function bubbleHTML(words: string, files: readonly TurnAttachment[] | undefined, quote?: MessageQuote | null, expand = "", actions = "", jump = true): string {
  const bubble = words ? `<div class="bubble"><div class="message-text">${words}</div>${expand}</div>` : "";
  return (quote ? quoteHTML(quote, jump) : "") + withFilesHTML(files, bubble + actions);
}

export function messageActionsHTML(_time: number, regenerate = false, owner?: "own" | "cancel", actionable = true, extra = "", edit = false): string {
  const copy = action("copy", t("chat.copy"), "copy-message");
  if (!actionable) return `<div class="message-actions">${extra}${copy}</div>`;
  return `<div class="message-actions">${copy}${edit ? action("pencil", t("chat.edit"), "edit-message").replace('data-act="edit-message"', 'data-act="edit-message" hidden') : ""}${extra}` +
    action("more", t("chat.more"), "more-message").replace('data-act="more-message"', `data-act="more-message" data-regenerate="${regenerate}"${owner ? ` data-owner-act="${owner}"` : ""} aria-haspopup="menu"`) + `</div>`;
}

function queuedActionsHTML(): string {
  return `<div class="queued-actions">${btn(esc(t("common.cancel")), "sm", ' data-act="cancel-message"')}${btn(esc(t("chat.sendNow")), "sm queued-send-now", ' data-act="send-now"')}</div>`;
}

function heldActionsHTML(time: number): string {
  return messageActionsHTML(time).replace('class="message-actions"', 'class="message-actions is-held" inert aria-hidden="true"');
}

function action(icon: Parameters<typeof iconBtn>[0], label: string, act: string): string {
  return iconBtn(icon, label, ` data-act="${act}"`).replace(" title=", " data-tooltip=");
}

export const copyActionHTML = (): string => action("copy", t("chat.copy"), "copy-message");
export const partActionsHTML = (finished: boolean): string => `<div class="message-actions part-actions">${copyActionHTML()}${finished ? readAloudActionHTML() : ""}</div>`;

export const readAloudActionHTML = (): string =>
  replySpeechEnabled() ? action("volume2", t("speech.read"), "read-aloud") : "";

export function pictureActionsHTML(actions: string): string {
  return actions.replace(action("copy", t("chat.copy"), "copy-message"), action("copy", t("chat.copyImage"), "copy-picture"));
}

function messageBlockHTML(turn: AgentTurn, key: string, text: string, time: number, query: string, state: TimelineState, reply: boolean, regenerate = false, origin = true, last = true, latestFailure = false, mentions: readonly MentionTarget[] = []): string {
  if (reply) text = plainReplies([text])[0];
  text = composioText(text, composioAction(turn));
  const expanded = state.expandedMessages.has(`${turn.id}:${key}`);
  const earlier = earlierVersion(turn);
  const retry = reply && last && !earlier && !turn.unfinished_cause ? rerunActionHTML(turn, state, regenerate) : "";
  const copy = copyActionHTML();
  const finished = reply && !!text.trim() && turn.status !== "running";
  const actions = state.readOnly ? "" : messageActionsHTML(time, regenerate, undefined, reply && !earlier, retry);
  const firstActions = finished ? actions.replace(copy, copy + readAloudActionHTML()) : actions;
  const content = reply ? replyContentHTML(text, query, undefined, state.files, state.readOnly ? "" : partActionsHTML(finished), firstActions, mentions, !finished && last) : `<div class="ans progress"><div class="message-text">${messageHTML(text, query)}</div></div>`;
  return `<div class="chat-message${expanded ? " is-expanded" : ""}" data-message="${esc(key)}"${reply ? ` data-reply="true"${turn.status === "running" ? "" : ` data-path-member="${turnDoer(turn)}"`}` : ""}>` +
    (reply && origin && sourceOf(turn) === "routine" && !turn.task_step ? routineLineHTML(turn, state.hasRoutine) : "") +
    withReactions(content, turn.reactions?.[key]) +
    (reply && last && !earlier ? usageActionHTML(turn) + signinActionHTML(turn, state, latestFailure) : "") +
    (content.startsWith('<div class="ans-line">') ? "" : content.includes(" data-product-list ") ? firstActions : reply && content ? actions.replace(copy, "") : actions) + `</div>`;
}

const USAGE_PROVIDERS = new Set(["chatgpt", "cli:codex"]);

function usageActionHTML(turn: AgentTurn): string {
  const failure = turn.failure;
  if (turn.status !== "error" || failure?.kind !== "usage_limit" || !USAGE_PROVIDERS.has(failure.provider)) return "";
  return `<div class="turn-usage">${btn(esc(t("brains.manageUsage")), "sm", ` data-act="manage-usage" data-provider="${esc(failure.provider)}"`)}</div>`;
}

export type SigninPhase = "waiting" | "done" | "stopped";

export function signinOf(turn: AgentTurn): { cli: CliBrainId; cause: NonNullable<NonNullable<AgentTurn["failure"]>["cause"]> } | null {
  const failure = turn.failure, cli = CLIS.find((known) => failure?.provider === `cli:${known.id}`)?.id;
  return turn.status === "error" && cli && failure?.cause ? { cli, cause: failure.cause } : null;
}

function signinActionHTML(turn: AgentTurn, state: TimelineState, latest: boolean): string {
  const need = signinOf(turn), phase = state.signin.get(turn.id);
  if (!need || !latest && !phase) return "";
  const act = (name: string, label: string, cause = ""): string => btn(esc(label), "sm", ` data-act="${name}" data-cli="${need.cli}"${cause ? ` data-cause="${cause}"` : ""}`);
  const note = (key: "brains.signinWaiting" | "brains.signinDone" | "brains.signinFailed"): string => `<span class="signin-note" role="status">${esc(t(key))}</span>`;
  if (need.cause === "not_installed") return `<div class="turn-signin">${act("cli-install", t("brains.install"))}</div>`;
  const label = t(need.cause === "expired" ? "conn.relogin" : "brains.signinFirst");
  const body = phase === "waiting" ? note("brains.signinWaiting") + act("cli-signin-cancel", t("common.cancel"))
    : phase === "done" ? note("brains.signinDone")
    : (phase === "stopped" ? note("brains.signinFailed") : "") + act("cli-signin", label, need.cause);
  return `<div class="turn-signin" data-phase="${phase ?? "idle"}">${body}</div>`;
}

function rerunActionHTML(turn: AgentTurn, state: TimelineState, regenerate: boolean): string {
  if (turn.task_step) return "";
  const rerun = (attrs: string): string => iconBtn("refresh", t("agent.rerun"), attrs, "rerun").replace(" title=", " data-tooltip=");
  if (turn.task && RERUNNABLE.has(turn.task.state)) return rerun(` data-act="rerun" data-task="${turn.task.id}"${state.rerunning.has(turn.task.id) ? " disabled" : ""}`);
  return turn.status === "error" && regenerate ? rerun(' data-act="regenerate"') : "";
}


export function livePresenceHTML(look: TurnLook, progress?: string, showAction = true, doer?: number): string {
  const face = look.liveFace?.(doer) ?? look.face(true);
  const current = face.replace(/\sdata-(?:tooltip|presence-member)="[^"]*"/g, "");
  if (!showAction) return `<div class="live-presence" role="status">${face}</div>`;
  const text = progress?.trim() || !doer && look.activityLabel?.trim() || t("work.thinking");
  return `<div class="live-presence" role="status" data-tooltip="${esc(text)}">${current}<span class="live-action shimmer">${esc(text)}</span></div>`;
}

export function safeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.href;
  } catch {
  }
  return null;
}

export function safeMediaSrc(raw: unknown, allowDataImage = false): string | null {
  const http = safeHttpUrl(raw);
  if (http) return http;
  if (allowDataImage && typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml);/i.test(trimmed)) return trimmed;
  }
  return null;
}

let videoBase: string | null = null;
export function setVideoBase(base: string | null): void { videoBase = base; }

export function youtubeFrameUrl(embed: string, base: string | null = videoBase): string {
  if (!base) return embed;
  const url = new URL(embed);
  const id = url.pathname.split("/")[2];
  if (!id || !/^[\w-]{6,20}$/.test(id)) return embed;
  const start = url.searchParams.get("start");
  return base + id + (start && /^\d+$/.test(start) ? `?start=${start}` : "");
}

export function safeYoutubeEmbedUrl(embed: unknown, fallbackUrl?: unknown): string | null {
  for (const candidate of [embed, fallbackUrl]) {
    const valid = safeHttpUrl(candidate);
    if (!valid) continue;
    try {
      const u = new URL(valid);
      const host = u.hostname.toLowerCase();
      if (
        (host === "www.youtube.com" || host === "youtube.com" || host === "www.youtube-nocookie.com" || host === "youtube-nocookie.com") &&
        u.pathname.startsWith("/embed/")
      ) {
        return valid;
      }
      if (host === "youtu.be" && u.pathname.length > 1) {
        const id = u.pathname.slice(1).split("/")[0];
        if (id && /^[\w-]{6,20}$/.test(id)) return `https://www.youtube.com/embed/${id}`;
      }
      if ((host === "www.youtube.com" || host === "youtube.com") && u.pathname === "/watch") {
        const id = u.searchParams.get("v");
        if (id && /^[\w-]{6,20}$/.test(id)) return `https://www.youtube.com/embed/${id}`;
      }
    } catch {
    }
  }
  return null;
}

function mediaMissing(text: string): Missing | null {
  try {
    const prerequisite = JSON.parse(text)?.missing;
    return prerequisite && typeof prerequisite.resource === "string" && typeof prerequisite.requirement === "string" && ["missing", "broken", "unknown", "off"].includes(prerequisite.state) && (prerequisite.repair === null || typeof prerequisite.repair === "string") ? prerequisite as Missing : null;
  } catch { return null; }
}

function artifactHTML(text: string, seq: number, replied = false, picture?: { actions: string; reactions?: readonly string[] }): string {
  const prerequisite = mediaMissing(text);
  if (prerequisite) return `<div class="chat-message" data-message="${seq}">${replied ? missingRepairHTML(prerequisite) : missingHTML(prerequisite)}</div>`;
  const shown = picture && mediaPicture(text);
  if (shown) return `<div class="chat-message" data-message="${seq}" data-picture="true">${sentFileHTML(shown).replace(/<\/div>$/, `${reactionRowHTML(picture.reactions)}</div>`)}${picture.actions.replace(action("copy", t("chat.copy"), "copy-message"), action("copy", t("chat.copyImage"), "copy-message"))}</div>`;
  const video = picture && mediaVideo(text);
  if (video) {
    const actions = picture.actions.replace(action("copy", t("chat.copyImage"), "copy-picture"), "").replace(action("copy", t("chat.copy"), "copy-message"), "");
    return `<div class="chat-message" data-message="${seq}" data-video="true">${sentFileHTML(video, { open: false }).replace(/<\/div>$/, `${reactionRowHTML(picture.reactions)}</div>`)}${actions}</div>`;
  }
  const file = mediaAttachment(text);
  return file ? `<div class="chat-message" data-message="${seq}">${sentFileHTML(file)}${picture?.actions.replace(action("copy", t("chat.copy"), "copy-message"), "") ?? ""}</div>` : "";
}

function missingKey(text: string): string {
  try {
    const missing = JSON.parse(text)?.missing;
    return typeof missing?.resource === "string" && typeof missing?.requirement === "string" ? `${missing.resource}:${missing.requirement}` : "";
  } catch { return ""; }
}

export function parseMediaPayload(raw: string): MediaPayload | null {
  try {
    const parsed = JSON.parse(raw) as Partial<MediaPayload> | null;
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.type !== "link" && parsed.type !== "image" && parsed.type !== "video" && parsed.type !== "pdf") return null;
    if (typeof parsed.url !== "string" || !parsed.url.trim()) return null;
    return {
      type: parsed.type,
      url: parsed.url.trim(),
      title: typeof parsed.title === "string" ? parsed.title.trim() : "",
      site: typeof parsed.site === "string" ? parsed.site.trim() : "",
      description: typeof parsed.description === "string" ? parsed.description.trim() : "",
      thumbnail: typeof parsed.thumbnail === "string" && parsed.thumbnail.trim() ? parsed.thumbnail.trim() : null,
      embed: typeof parsed.embed === "string" && parsed.embed.trim() ? parsed.embed.trim() : null,
    };
  } catch {
    return null;
  }
}

function meetingEvent(text: string): { room_id: number; name: string } | null {
  try {
    const event = JSON.parse(text);
    return event?.type === "meeting" && Number.isSafeInteger(event.room_id) && event.room_id > 0 && typeof event.name === "string" ? event : null;
  } catch { return null; }
}

const plainLine = (text: string): string => plainReplies([text])[0];

export function latestProgress(turn: AgentTurn): string | undefined {
  if (turn.route === "compact") return t("work.compacting");
  const newest = newestMatch(turnMessageOrder(turn), m => m.kind === "progress" || m.kind === "event" && !!workAction(m.text));
  const task = turn.task?.progress && (!newest || (turn.task.progress_at_ms ?? 0) > newest.at_ms) ? plainLine(turn.task.progress) : undefined;
  const words = liveAction(turn) ?? task ?? (newest?.kind === "event" ? workAction(newest.text)?.present : newest && plainLine(newest.text));
  return words && composioText(words, composioAction(turn));
}

function workSectionHTML(turn: AgentTurn, state: TimelineState, query: string, revealing = false, waitingForOwner = false): string {
  const messages = (turn.messages ?? []).filter(m => m.kind !== "reply" && m.kind !== "media" && m.kind !== "event" && m.text.trim())
    .map(m => ({ ...m, text: composioText(plainLine(m.text), composioAction(turn)) }));
  const prerequisites = prerequisitesHTML(turn);
  const live = !waitingForOwner && !waitsAtCard(turn) && turn.task?.state !== "waiting" && (turn.status === "running" || isLive(turn.task));
  if (live && !state.readOnly) return prerequisites;
  const events = [...publicEventsHTML(turn, false, "after", state.hasRoutine).values()].join("");
  if (!messages.length && !events && !hasDetail(turn) && !workActions(turn).length && !(turn.steps?.length) && !turn.model && !revealing) return prerequisites;
  const open = state.thinkingOpen.get(turn.id) ?? false;
  const actions = workActions(turn).filter(action => action.state === "done").map(action => ({ ...action, past: composioText(action.past, composioAction(turn)) }));
  const steps = shownSteps(turn).filter(step => step.kind !== "model");
  const rows = actions.length ? actions.map(action => `<li>${esc(action.past)}${action.outcome && action.outcome !== "ok" ? ` · ${esc(reasonText({kind:"tool", tool:"", server:null, ms:0, at_ms:0, outcome:action.outcome, reason:action.reason ?? null}))}` : ""}</li>`).join("") : steps.length ? steps.map(step => `<li>${esc(pastStep(step))}${!step.missing && step.outcome !== "ok" ? ` · ${esc(reasonText(step))}` : ""}</li>`).join("") : messages.map(message => `<li class="work-progress">${messageHTML(message.text, query)}</li>`).join("");
  const meta = [esc(answerMeta(turn)), ...shownSteps(turn).map(mediaBillHTML)].filter(Boolean).join(" · ");
  const detail = hasDetail(turn) && (!sentMessages(turn).length || turn.status === "error" || turn.task?.state === "failed");
  const body = (rows ? `<ol class="work-sentences">${rows}</ol>` : "") + events + (detail ? `<pre class="failure-detail">${highlightHTML(turn.detail, query)}</pre>` : "") + (meta ? `<p class="work-meta">${meta}</p>` : "");
  if (!body) return prerequisites;
  return prerequisites + (state.readOnly ? `<div class="conversation-event-line timeline-event" data-timeline-event="${turn.id}:steps">${eventPeopleHTML(COUNT, [], "", { words: actionsText(steps.length), attrs: ` data-subagent-steps aria-expanded="${open}"` })}</div>` : "") + `<div class="work-section think-box${open ? " is-open" : ""}" data-thinking-turn="${turn.id}">` +
    `<div class="work-body think-body" id="work-${turn.id}"${open ? "" : " hidden"}>${body}</div></div>`;
}

function prerequisitesHTML(turn: AgentTurn): string {
  const media = sentMessages(turn).filter(m => m.kind === "media");
  const stated = new Set(media.map(m => missingKey(m.text)).filter(Boolean));
  const replied = replySpeaks(turn);
  const note = replied ? missingRepairHTML : missingHTML;
  const said = replied ? media.map(m => mediaMissing(m.text)).filter((value): value is Missing => value !== null).map(missingRepairHTML) : [];
  const notes = said.join("") + shownSteps(turn).map(step => step.missing && !stated.has(`${step.missing.resource}:${step.missing.requirement}`) ? note(step.missing) : "").join("");
  return notes ? `<div class="turn-prerequisites">${notes}</div>` : "";
}

export function mediaCardHTML(payload: MediaPayload, query: string, seq?: number): string {
  const safeUrl = safeHttpUrl(payload.url);
  const thumb = safeMediaSrc(payload.thumbnail, true);
  const title = payload.title ?? "";
  const site = payload.site ?? "";
  const desc = payload.description ?? "";
  const seqAttr = seq !== undefined ? ` data-seq="${esc(seq)}"` : "";
  const openBtn = safeUrl
    ? `<button type="button" class="btn sm media-open" data-act="open-url" data-url="${esc(safeUrl)}">${ico("link")}<span>${esc(t("agent.openInSite"))}</span></button>`
    : "";
  const metaHTML =
    (site ? `<span class="media-site">${highlightHTML(site, query)}</span>` : "") +
    (title ? `<div class="media-title">${highlightHTML(title, query)}</div>` : "") +
    (desc ? `<div class="media-desc">${highlightHTML(desc, query)}</div>` : "");

  if (payload.type === "image") {
    const imgSrc = safeMediaSrc(payload.url, true) ?? thumb;
    const pic = imgSrc
      ? `<button type="button" class="btn media-img-btn" data-act="lightbox" data-src="${esc(imgSrc)}" data-title="${esc(title || site)}" aria-label="${esc(title || t("agent.viewImage"))}">` +
        `<img class="media-img" src="${esc(imgSrc)}" alt="${esc(title)}" loading="lazy"></button>`
      : "";
    return (
      `<div class="media-card media-image" data-media-type="image"${seqAttr}>` +
      pic +
      `<div class="media-bar"><div class="media-meta">${metaHTML}</div><div class="media-foot">${openBtn}</div></div>` +
      `</div>`
    );
  }

  if (payload.type === "video") {
    const ytEmbed = safeYoutubeEmbedUrl(payload.embed, payload.url);
    const player = ytEmbed
      ? `<div class="media-player"><iframe class="media-iframe" src="${esc(youtubeFrameUrl(ytEmbed))}" title="${esc(title || site || "Video")}" loading="lazy" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe></div>`
      : safeUrl
        ? `<div class="media-player">${videoPlayerHTML(` class="media-video" preload="${thumb ? "none" : "metadata"}"${thumb ? ` poster="${esc(thumb)}"` : ""} src="${esc(safeUrl)}"`, title || site || t("chat.video"))}</div>`
        : "";
    return (
      `<div class="media-card media-video-card" data-media-type="video"${seqAttr}>` +
      player +
      `<div class="media-bar"><div class="media-meta">${metaHTML}</div><div class="media-foot">${openBtn}</div></div>` +
      `</div>`
    );
  }

  if (payload.type === "pdf") {
    const frame = safeUrl
      ? `<div class="media-pdf-wrap"><iframe class="media-pdf-frame" src="${esc(safeUrl)}" title="${esc(title || "PDF")}" loading="lazy"></iframe></div>`
      : "";
    const expandBtn = `<button type="button" class="btn sm media-expand" data-act="pdf-expand" aria-expanded="false">${esc(t("agent.expandPdf"))}</button>`;
    return (
      `<div class="media-card media-pdf" data-media-type="pdf"${seqAttr}>` +
      frame +
      `<div class="media-bar"><div class="media-meta">${metaHTML}</div><div class="media-foot">${expandBtn}${openBtn}</div></div>` +
      `</div>`
    );
  }

  return (
    `<div class="media-card media-link" data-media-type="link"${seqAttr}>` +
    `<div class="media-link-main">` +
    (thumb ? `<img class="media-thumb" src="${esc(thumb)}" alt="${esc(title || site)}" loading="lazy">` : "") +
    `<div class="media-meta">${metaHTML}</div>` +
    `<div class="media-foot">${openBtn}</div>` +
    `</div>` +
    `</div>`
  );
}

function cardAsks(turn: AgentTurn, text: string): boolean {
  const line = plainLine(text).trim();
  return !!line && (turn.owner_questions ?? []).some(question =>
    (question.kind === "ask_owner" || question.kind === "show_page") && !settledByMessage(question) && plainLine(question.question).trim() === line);
}

function turnReplies(turn: AgentTurn) {
  const ordered = turnMessageOrder(turn).filter(message => message.kind !== "reply" || !cardAsks(turn, message.text));
  const replies = ordered.filter(m => m.kind === "reply");
  const said = new Map(plainReplies(replies.map(m => m.text)).map((text, index) => [replies[index].seq, text.trim()]));
  const lastReply = newestMatch(replies, m => !!said.get(m.seq))?.seq;
  return { ordered, replies, said, lastReply };
}

function turnMessagesHTML(turn: AgentTurn, state: TimelineState, query: string, regenerate: boolean, revealing: boolean, fallback = "", waitingForOwner = false, latestFailure = false, part?: TurnPart, mentions: readonly MentionTarget[] = [], held = false): string {
  const { ordered, replies, said, lastReply } = turnReplies(turn);
  const until = part?.until, ends = until === undefined;
  const work = ends ? workSectionHTML(turn, state, query, revealing, waitingForOwner) : "";
  const settledDraft = isSettledDraftTurn(turn);
  const inStretch = (line: { after_turn_id?: number }): boolean => {
    const arrival = turnLineArrival(turn, line);
    return (part?.from === undefined || arrival >= part.from) && (until === undefined || arrival < until);
  };
  const asked = settledQuestions(turn, inStretch, replies.filter(reply => inStretch(reply) && said.get(reply.seq)));
  const inline = publicEventsHTML(turn, true, "inline");
  const files: string[] = [];
  const filesHere = (): string => files.splice(0).join("");
  const settled = (seq: number): string => { const cards = asked(seq); return cards && filesHere() + cards; };
  const told = ordered.filter(message => inStretch(message) && ((message.kind === "reply" && !(settledDraft && said.get(message.seq) === turn.text.trim())) || message.kind === "media" || (message.kind === "event" && inline.has(message.seq)))).map(message => {
    const cards = settled(message.seq);
    if (message.kind === "event") return cards + (inline.get(message.seq) ?? "");
    const text = message.kind === "reply" ? said.get(message.seq) ?? "" : message.text.trim();
    if (!text || (turn.unfinished_cause && turn.status === "error" && message.seq === lastReply && text === turn.text.trim())) return cards;
    if (message.kind === "media") {
      if (replySpeaks(turn) && mediaMissing(text)) return cards;
      const artifact = artifactHTML(text, message.seq, false, { actions: messageActionsHTML(message.at_ms, false, undefined, !earlierVersion(turn)), reactions: turn.reactions?.[String(message.seq)] });
      const media = artifact ? null : parseMediaPayload(text);
      files.push(artifact || (media ? `<div class="chat-message" data-message="${message.seq}">${mediaCardHTML(media, query, message.seq)}</div>` : ""));
      return cards;
    }
    return cards + `<div data-seq="${message.seq}">${messageBlockHTML(turn, String(message.seq), text, message.at_ms, query, state, true, regenerate && message.seq === lastReply, message.seq === replies.find(reply => said.get(reply.seq))?.seq, message.seq === lastReply, latestFailure, mentions)}</div>` + filesHere();
  }).join("") + settled(Infinity) + (ends && !replies.length ? fallback : "");
  return told + (ends && held ? "" : filesHere()) + work;
}

function learnedSkillEvent(text: string): string | null {
  try { const event = JSON.parse(text); return event?.type === "skill_learned" && typeof event.name === "string" ? event.name : null; }
  catch { return null; }
}

function jobSetEvent(text: string): string | null {
  try { const event = JSON.parse(text); return event?.type === "job_set" && typeof event.name === "string" && event.name.trim() ? event.name.trim() : null; }
  catch { return null; }
}

function renamedEvent(text: string): { name: string; words: string } | null {
  try { const event = JSON.parse(text); return event?.type === "renamed" && typeof event.name === "string" && typeof event.text === "string" ? { name: event.name, words: event.text.trim() } : null; }
  catch { return null; }
}

function computerWokeEvent(text: string): string | null {
  try { const event = JSON.parse(text); return event?.type === "computer_woke" && typeof event.text === "string" && event.text.trim() ? event.text.trim() : null; }
  catch { return null; }
}

function turnEventsHTML(turn: AgentTurn, look: TurnLook): string {
  return handoffGroupHTML((turn.handoffs ?? []).map(task => ({ task, face: look.memberFace?.(task.member_id) ?? "", accent: look.memberAccent?.(task.member_id),
    name: look.memberName?.(task.member_id) || task.member_name }))) +
    delegateGroupHTML(turn);
}

function nextStepHTML(turn: AgentTurn): string {
  let nextStep: { question: string; options: string[] } | undefined;
  for (const message of turnMessageOrder(turn)) {
    if (message.kind !== "event") continue;
    try {
      const event = JSON.parse(message.text);
      if (event?.type !== "next_step" || typeof event.question !== "string" || !Array.isArray(event.options) ||
          event.options.length < 1 || event.options.length > 2 ||
          !event.options.every((option: unknown) => typeof option === "string")) continue;
      nextStep = event;
    } catch { }
  }
  if (!nextStep) return "";
  const buttons = nextStep.options.map((option, index) =>
    btn(esc(option), index === 0 ? "pri" : "card-quiet", ' data-act="next-step"')).join("");
  return `<div class="conversation-card connector-card next-step"><p>${esc(nextStep.question)}</p><div class="card-actions">${buttons}</div></div>`;
}

function publicEventsHTML(turn: AgentTurn, conversation: boolean, place: "inline" | "after" = "after", hasRoutine?: TimelineState["hasRoutine"]): Map<number, string> {
  const labels = {
    "routine.created": "event.routine.created", "routine.updated": "event.routine.updated", "routine.deleted": "event.routine.deleted",
    "calendar.created": "event.calendar.created", "calendar.updated": "event.calendar.updated", "calendar.deleted": "event.calendar.deleted",
  } as const satisfies Record<string, MessageKey>;
  const groups: { kind: string; lines: string[]; names: Map<string, {name: string; face: string}>; seq: number }[] = [];
  const skillsShown = new Set<string>();
  for (const message of turnMessageOrder(turn)) {
    if (message.kind !== "event") { groups.push({kind: "break", lines: [], names: new Map(), seq: message.seq}); continue; }
    let event: {type?: string; action?: string; id?: number; name?: string; member_id?: number; nothing?: boolean} = {};
    try { event = JSON.parse(message.text); } catch { }
    if (event?.type === "action" || event?.type === "subagent" || event?.type === "skill_unavailable" || event?.type === "next_step" || event?.type === "task_card" || event?.type === "proposal_card" || event?.type === "context_compacted" && turn.route !== "compact") continue;
    const plain = plainLine(message.text);
    if (plain && (plain === plainLine(turn.text) || turn.messages?.some(reply => reply.kind === "reply" && plainLine(reply.text) === plain))) continue;
    const known = ["routine", "calendar"].includes(event?.type ?? "") && ["created", "updated", "deleted"].includes(event?.action ?? "") && typeof event.name === "string" && Number.isSafeInteger(event.id) && event.id! > 0;
    const meeting = meetingEvent(message.text), skill = learnedSkillEvent(message.text), job = jobSetEvent(message.text), renamed = renamedEvent(message.text);
    const woke = computerWokeEvent(message.text), compacted = event?.type === "context_compacted";
    if ((!!meeting || !!skill || !!job || !!renamed || !!woke || compacted) !== conversation) continue;
    if (conversation && (!!job || !!renamed || !!woke || compacted) !== (place === "inline")) continue;
    if (skill) { if (skillsShown.has(skill)) continue; skillsShown.add(skill); }
    if (renamed || woke || compacted) {
      const mark = woke ? " data-computer-woke" : compacted ? " data-context-compacted" : "";
      const line = `<div class="conversation-event-line timeline-event" data-timeline-event="${turn.id}:${message.seq}"><p class="bot-renamed" role="status"${mark}>${esc(compacted ? t(event.nothing === true ? "event.compactNothing" : "event.compacted") : renamed?.words ?? woke ?? "")}</p></div>`;
      groups.push({kind: `${renamed ? "renamed" : woke ? "woke" : "compacted"}:${message.seq}`, lines: [line], names: new Map(), seq: message.seq});
      continue;
    }
    const kind = known ? `${event.type}.${event.action}` : meeting ? "meeting" : skill ? "skill" : job ? "job" : `notice:${plainLine(message.text)}`;
    const words = job ? eventLineHTML(t("members.jobSetNotice", {p0: NAME}), ico("check"), job) : known ? eventLineHTML(t(labels[`${event.type}.${event.action}` as keyof typeof labels], {p0: NAME}), ico(event.type === "routine" ? "clock" : "calendar"), event.name!) : meeting ? eventLineHTML(t("rooms.meetingOpened", {p0: NAME}), ico("chat"), meeting.name) : skill ? eventLineHTML(t(event?.action === "updated" ? "skills.updatedNotice" : "skills.learnedNotice", {p0: NAME}), ico(event?.action === "updated" ? "pencil" : "check"), skill) : `<span class="sys event-line">${esc(plainLine(message.text.trim().startsWith("{") || message.text.trim().startsWith("[") ? t("event.changed") : message.text))}</span>`;
    const attrs = meeting ? `data-meeting-room="${meeting.room_id}"` : event?.type === "routine" ? `data-act="open-routine" data-routine="${event.id}"${Number.isSafeInteger(event.member_id) && event.member_id! >= 0 ? ` data-routine-member="${event.member_id}"` : ""}` : "";
    const openable = meeting || known && event?.action !== "deleted" && event.type === "routine" && hasRoutine?.(event.id!) !== false;
    const line = `<div class="conversation-event-line timeline-event" data-timeline-event="${turn.id}:${message.seq}">${openable ? btn(words, "event-open", ` ${attrs}`) : words}</div>`;
    const target = job ? {key: "job", name: job, face: ico("check")} : known ? {key: `${event.type}:${event.id}`, name: event.name!, face: ico(event.type === "routine" ? "clock" : "calendar")} : meeting ? {key: `meeting:${meeting.room_id}`, name: meeting.name, face: ico("chat")} : {key: kind, name: skill || t("event.changed"), face: ico("check")};
    let group = groups[groups.length - 1];
    if (group?.kind !== kind) { group = {kind, lines: [], names: new Map(), seq: message.seq}; groups.push(group); }
    group.lines.push(line);
    group.names.set(target.key, {name: target.name, face: target.face});
  }
  return new Map(groups.map(group => {
    if (group.lines.length < 2) return [group.seq, group.lines.join("")];
    const people = [...group.names.values()].slice(0, 3);
    const shown = people.map(person => person.name);
    if (group.names.size > 3) shown.push(t(group.names.size === 4 ? "event.groupOthersOne" : "event.groupOthers", {p0: group.names.size - 3}));
    const names = listText(shown, (name, index) => index < people.length ? `\u0000${index}\u0000` : name);
    return [group.seq, `<details class="handoff-event event-group" data-event-group="${turn.id}:${group.seq}"><summary>${eventPeopleHTML(t("event.group", {p0: group.lines.length, p1: names}), people)}</summary><div class="handoff-detail">${group.lines.join("")}</div></details>`];
  }));
}

export function parkedQuestion(turn: AgentTurn, pending: AgentTurn["owner_questions"]): boolean {
  const task = turn.task;
  if (task?.state !== "waiting") return false;
  const question = turn.owner_questions?.find(item => item.task_id === task.id && standsLast(item));
  return !!question || !!pending?.some(item => item.task_id === task.id && standsLast(item) && !turn.owner_questions?.some(local => local.id === item.id));
}

export function stoppableWork(turn: AgentTurn, pending: AgentTurn["owner_questions"]): boolean {
  return !parkedQuestion(turn, pending) && (turn.status === "running" || turn.status === "confirm" || isLive(turn.task) || turn.task?.state === "waiting");
}

export type PresenceWant = "words" | "bare" | null;
export function presenceWant(turn: AgentTurn, look: Pick<TurnLook, "revealing" | "waitingForOwner"> = {}): PresenceWant {
  const waitingForOwner = look.waitingForOwner?.(turn.id) ?? false;
  const live = !waitingForOwner && !waitsAtCard(turn) && turn.task?.state !== "waiting" && (turn.status === "running" || isLive(turn.task));
  if (live || look.revealing?.(turn.id)) return "words";
  return waitingForOwner || waitsAtCard(turn) || turn.task?.state === "waiting" || turn.status === "confirm" ? "bare" : null;
}

export function standingPresence(turns: readonly AgentTurn[], look: Pick<TurnLook, "revealing" | "waitingForOwner"> = {}): AgentTurn | undefined {
  let bare: AgentTurn | undefined;
  for (let i = turns.length - 1; i >= 0; i--) {
    const want = presenceWant(turns[i]!, look);
    if (want === "words") return turns[i];
    if (want === "bare" && !bare) bare = turns[i];
  }
  return bare;
}

function hasOwnerWords(turn: AgentTurn): boolean {
  return !!turn.question.trim() && sourceOf(turn) !== "routine" && sourceOf(turn) !== "connector" && !exchangeTurn(turn) && !delegatedTurn(turn) && !turn.setup;
}

function hasTextAnswer(turn: AgentTurn): boolean {
  return !turn.unfinished_cause && turn.status !== "confirm" && !isSettledDraftTurn(turn) && turn.route !== "draft" && !!turn.text.trim() && !cardAsks(turn, turn.text);
}

export function turnFindTexts(turn: AgentTurn, state: TimelineState, look: TurnLook): string[] {
  if (exchangeTurn(turn) || turn.handoffs?.length || turn.delegates?.length || turn.messages?.some(m => m.kind === "event")) {
    return findTexts(turnHTML(turn, { ...state, cardsShown: new Set() }, false, look));
  }
  const html: string[] = [];
  if (sourceOf(turn) !== "continuation" && hasOwnerWords(turn) && state.bubbleEditing?.turnId !== turn.id) {
    html.push(`<div class="message-text">${ownerMessageHTML(turn.question.trim(), "", look.mentions ?? [], look.skills)}</div>`);
  }
  if (turn.route !== "owner_input" && turn.status !== "queued") {
    const { replies, said, lastReply } = turnReplies(turn);
    const reply = (text: string) => replyContentHTML(composioText(plainReplies([text])[0], composioAction(turn)), "", undefined, state.files, "", "", look.mentions);
    if (!replies.length && hasTextAnswer(turn)) html.push(reply(turn.text));
    for (const [seq, text] of said) {
      if (!text || text === turn.text.trim() && (isSettledDraftTurn(turn) || turn.unfinished_cause && turn.status === "error" && seq === lastReply)) continue;
      html.push(reply(text));
    }
  }
  return findTexts(html.join(""));
}

const UNDER_THE_BUBBLE = /class="(?:[^"]* )?(?:queued-actions|msg-versions|live-presence|routine-origin|conversation-card|turn-question)[ "]|class="work-section[^"]* is-open"|class="chat-message(?! owner-message)/;
const BUBBLE_FIRST = /^<div class="me"><div class="chat-message owner-message[^>]*><div class="bubble"/;

function joinClasses(body: string, mine: string, ra: string, below: string, ownerOnly: boolean): string {
  const last = ownerOnly && !below && mine.includes('<div class="bubble"') && !UNDER_THE_BUBBLE.test(mine + ra);
  return (BUBBLE_FIRST.test(body) ? " bubble-first" : "") + (last ? " bubble-last" : "");
}

export function turnHTML(turn: AgentTurn, state: TimelineState, detailOpen: boolean, look: TurnLook): string {
  const id = esc(turn.id);
  const query = look.query ?? "";
  const hasMsgs = sentMessages(turn).length > 0;
  const settledDraft = isSettledDraftTurn(turn);
  const resumed = sourceOf(turn) === "connector";
  const handed = exchangeTurn(turn);
  const said = hasOwnerWords(turn);
  const asked = sourceOf(turn) !== "continuation" && (said || (turn.attachments?.length ?? 0) > 0);
  const waitingForOwner = look.waitingForOwner?.(turn.id) ?? false;
  const live = !waitingForOwner && !waitsAtCard(turn) && turn.task?.state !== "waiting" && (turn.status === "running" || isLive(turn.task));
  const revealing = look.revealing?.(turn.id) ?? false;
  const want = presenceWant(turn, look);
  const asRun = `${turn.id}:${turn.session_id ?? ""}`;
  if (!live && !revealing && turn.status !== "queued") state.cardsShown.add(asRun);
  const held = !state.cardsShown.has(asRun);
  const carded: AgentTurn = held ? { ...turn, connectors: turn.connectors?.filter(card => !card.suggested), connection_proposals: [], pairings: [], templates: [], drafts: [], pages: [] } : turn;
  if (handed) {
    const name = turnDoer(turn) ? look.memberName?.(turnDoer(turn)) : raphaelName();
    const cards = ownerQuestionsHTML(turn, true, look.cardsStand) + connectorCardsHTML(turn) + secretCardsHTML(turn) + chatCardsHTML(turn) + computerCardsHTML(turn) +
      permissionCardsHTML(turn, look.answerable, name) + ownerQuestionsHTML(turn, false, look.cardsStand);
    return `<li class="tn" data-id="${id}" data-status="${esc(turn.status)}"${live ? ' data-live="true"' : ""}>` + receivedLineHTML(turn, look) +
      (cards ? `<div class="ra"><div class="ra-body">${cards}</div></div>` : "") + `</li>`;
  }
  const regenerate = !turn.unfinished_cause && !live && sourceOf(turn) !== "proactive" && (said || turn.route === "greeting" || sourceOf(turn) === "continuation" && turn.status === "error") && turn.id === look.regenerateTurnId;
  const unfinished = turn.unfinished_cause && turn.id === look.unfinishedTurnId && !earlierVersion(turn)
    ? cardHTML({ title: t(UNFINISHED_CAUSES[turn.unfinished_cause]), status: "failed", hideStatus: true, close: "", body: look.unfinishedError,
        actions: btn(esc(t("cards.retry")), "sm pri", ' data-act="continue-turn"') }) : "";
  const textAnswer = !hasTextAnswer(turn)
    ? "" : messageBlockHTML(turn, "reply", turn.text, turn.created_at_ms, query, state, true, regenerate, true, true, turn.id === look.signinTurnId, look.mentions);
  const name = turnDoer(turn) ? look.memberName?.(turnDoer(turn)) : raphaelName();
  const part = look.part, first = part?.from === undefined && part?.owner !== "answer", ends = part?.until === undefined;
  const queued = (turn.status === "queued" || !!turn.steering) && !earlierVersion(turn) && !state.sendingNow.has(turn.id);
  const cancellable = live || turn.status === "confirm" || turn.task?.state === "waiting";
  const takesBack = cancellable && !gaveTurn(turn);
  const secretCancel = asked && !queued && !earlierVersion(turn) && !!turn.session_id &&
    !!turn.secrets?.some(card => secretNeedsInput(card) && (card.key || cancellable));
  const versioned = (turn.versions ?? 1) > 1 ? ` data-version="${turn.version ?? turn.versions}"${earlierVersion(turn) ? " data-earlier" : ""}` : "";
  const lead = !first ? "" :
    (resumed ? resumedLineHTML(turn) + secretResumedLineHTML(turn) : "") +
    (delegatedTurn(turn) && turn.question.trim() ? receivedLineHTML(turn, look) : "");
  const mine = !first ? "" :
    asked && state.bubbleEditing?.turnId === turn.id && !earlierVersion(turn)
      ? `<div class="me"><div class="chat-message owner-message is-editing" data-message="question" data-msg-editor>${ownerEditorHTML(state.bubbleEditing, filesHTML(turn.attachments), turn.quote ? quoteHTML(turn.quote, true) : "")}${heldActionsHTML(turn.created_at_ms)}</div></div>`
      : asked
      ? `<div class="me">` +
        `<div class="chat-message owner-message${state.expandedMessages.has(`${id}:question`) ? " is-expanded" : ""}" data-message="question" data-expandable="true">` +
        withReactions(bubbleHTML(said ? ownerMessageHTML(turn.question.trim(), query, look.mentions ?? [], look.skills) : "", turn.attachments, turn.quote, state.readOnly ? "" : messageExpandHTML(turn.question, state.expandedMessages.has(`${id}:question`)), queued ? queuedActionsHTML() : "", sourceOf(turn) !== "proactive"), turn.reactions?.owner, turn.member_reactions) +
        (state.readOnly ? "" : earlierVersion(turn) ? messageActionsHTML(turn.created_at_ms, false, undefined, false)
          : messageActionsHTML(turn.created_at_ms, false, !queued && !secretCancel && takesBack ? "cancel" : "own", true, "", ownerEditable(turn, true))) +
        versionPagerHTML(turn) + `</div>` +
        `</div>`
      : "";
  const events = !first ? "" : turnEventsHTML(turn, look) + mailHandedLinesHTML(turn, look);
  const head = lead + mine + events;
  const below = ends && !held ? [...publicEventsHTML(turn, true).values()].join("") : "";
  const line = (classes: string, body: string, ra = ""): string => `<li class="tn${classes}${joinClasses(body, mine, ra, events + below, classes.includes("is-owner-only"))}" data-id="${id}" data-status="${esc(turn.status)}"${versioned}${live && part?.owner !== "question" ? ' data-live="true"' : ""}` +
    `${part?.after !== undefined ? ` data-after="${esc(part.after)}"` : ""}>${body}</li>`;
  if (part?.owner === "question") return head ? line(" is-owner-only", head) : "";
  const stepLine = turn.task_step && part?.from === undefined ? routineLineHTML(turn, undefined, look) : "";
  if (!ends) {
    const stretch = hasMsgs ? turnMessagesHTML(turn, state, query, regenerate, revealing, "", waitingForOwner, turn.id === look.signinTurnId, part, look.mentions) : "";
    if (!stretch && !head) return "";
    return line(stretch ? "" : " is-owner-only", head + (stretch ? `<div class="ra"><div class="ra-body">${stepLine}${stretch}</div></div>` : ""));
  }
  const answered = turn.route === "owner_input" || turn.status === "queued" ? null : [
    stepLine + (hasMsgs
      ? turnMessagesHTML(turn, state, query, regenerate, revealing, textAnswer, waitingForOwner, turn.id === look.signinTurnId, part, look.mentions, held)
      : ownerQuestionsHTML(turn, true, look.cardsStand) + textAnswer + workSectionHTML(turn, state, query, revealing, waitingForOwner)) +
    (turn.id === look.nextStepTurnId && turn.status === "done" && !revealing ? nextStepHTML(turn) : "") +
    (settledDraft ? settledDraftHTML(turn, detailOpen, query) : "") +
    connectorCardsHTML(carded) + mcpProposalsHTML(carded) + secretCardsHTML(turn, secretCancel) + chatCardsHTML(carded) + computerCardsHTML(turn),
    permissionCardsHTML(turn, look.answerable, name) + mailCardsHTML(carded, look) + pageCardsHTML(carded) + (held ? "" : feedCardsHTML(turn, look.taskState, look.proposalOf, look.cardTurn)) +
    ownerQuestionsHTML(turn, false, look.cardsStand) + unfinished +
    (turn.status === "confirm" ? `<div class="turn-question" data-question-turn="${id}"></div>` : "") +
    (want && !look.deferPresence && (look.presenceTurnId === undefined || look.presenceTurnId === turn.id) ? livePresenceHTML(look, latestProgress(turn), want === "words", turn.task_step?.member_id) : "") + (look.readOnlyTail ?? ""),
  ] as const;
  const silent = !answered || !answered.join("");
  if (silent && !head && !below && look.cardsStand && !waitingForOwner && turn.owner_questions?.some(standsLast)) return "";
  return line(`${turn.id === look.latestFailedTurnId ? " is-latest-failure" : ""}${silent || live && !hasMsgs ? " is-owner-only" : ""}`,
    head +
    (answered ? `<div class="ra${isBotRename(turn) ? " is-system-result" : ""}">` +
    `<div class="ra-body">` + answered[0] + `<div data-desktop-slot="${id}"></div>` + answered[1] + `</div></div>` : "") +
    below, answered?.join("") ?? "");
}

export const dayHTML = (label: string): string => `<li class="day"><span>${esc(label)}</span></li>`;

export function pendingTurnHTML(question: string | null, _source: string, look: TurnLook, files: readonly TurnAttachment[] = [], request?: { id?: string; time: number; quote?: MessageQuote }, nowMs = Date.now(), expanded = false, showPresence = true, tail?: { progress?: string; words?: boolean; doer?: number }): string {
  void nowMs;
  const words =
    question === null ? `<span class="shimmer">${esc(t("agent.hearing"))}</span>` : question.trim() === "" ? "" : ownerMessageHTML(question.trim(), "", look.mentions ?? [], look.skills);
  const mine = `<div class="me"><div class="chat-message owner-message${expanded ? " is-expanded" : ""}" data-message="question" data-expandable="true">${bubbleHTML(words, files, request?.quote, messageExpandHTML(question ?? "", expanded))}${request?.id ? messageActionsHTML(request.time, false, "cancel") : ""}</div></div>`;
  const ra = showPresence ? `<div class="ra"><div class="ra-body">${livePresenceHTML(look, tail?.progress, tail?.words ?? true, tail?.doer)}</div></div>` : "";
  return `<li class="tn is-pending is-owner-only${joinClasses(mine, mine, ra, "", true)}"${request?.id ? ` data-session="${esc(request.id)}"` : ""}>${mine}${ra}</li>`;
}

export function updateLiveTimes(root: ParentNode, nowMs = Date.now()): void {
  const write = (label: HTMLElement, text: string): void => { if (label.textContent !== text) label.textContent = text; };
  for (const line of root.querySelectorAll<HTMLElement>(".work-section.is-live[data-work-start]")) {
    const label = line.querySelector<HTMLElement>(".work-time");
    if (label) write(label, t("chat.workingFor", { p0: Math.max(0, Math.round((nowMs - Number(line.dataset.workStart)) / 1000)) }));
  }
  for (const label of root.querySelectorAll<HTMLElement>("[data-since]")) write(label, formatDuration(nowMs - Number(label.dataset.since)));
  for (const label of root.querySelectorAll<HTMLElement>("[data-duration]")) write(label, formatDuration(Number(label.dataset.duration)));
}

export function hasWorkerTask(turns: readonly AgentTurn[], taskId: number): boolean {
  return turns.some(turn => turn.task?.id === taskId || turn.handoffs?.some(task => task.task_id === taskId)
    || turn.delegates?.some(task => task.task_id === taskId));
}
