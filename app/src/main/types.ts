import type { Undoable } from "./undo";
import type { Cleared } from "./cleared";
import type { UiLocale } from "./i18n";

export interface Status {
  openrouter: {
    state: "ok" | "error" | "unknown" | "no_key";
    latency_ms: number | null;
    checked_at_ms: number | null;
    error: string | null;
    key: KeyInfo | null;
    usage: {
      daily: number | null;
      weekly: number | null;
      monthly: number | null;
      total: number | null;
      limit: number | null;
      limit_remaining: number | null;
    } | null;
  };
  cleanup_ready?: boolean;
  spend: {
    month_usd: number;
    today_usd: number;
    limit_usd: number | null;
    forecast_usd: number;
    daily: number[];
  };
  last: {
    text: string;
    created_at_ms: number;
    target_app: string | null;
    stt_ms: number;
    llm_ms: number;
  } | null;
}

export interface KeyInfo {
  label: string;
  limit: number | null;
  limit_remaining: number | null;
  limit_reset: string | null;
  usage_daily: number | null;
  usage_monthly: number | null;
  usage_weekly: number | null;
  usage_total: number | null;
}

export type ModelRole = "cleanup" | "answer" | "stt";
export type ModelPurpose = "agent" | "cleanup" | "router" | "vision" | "pdf" | "stt" | "memory";

export type ProviderField = "key" | "base_url" | "api_version" | "region" | "key_id" | "secret" | "service_account" | "project" | "location";
export interface ProviderKind {
  kind: string;
  name: string;
  group: "official" | "gateway" | "local";
  fields: ProviderField[];
  default_base_url: string | null;
  available: boolean;
  docs_url?: string | null;
  verified?: boolean;
  local_context_hint?: boolean;
  features?: ("text" | "stt" | "image" | "video")[];
}
export interface ChatGptStatus {
  signed_in: boolean;
  email?: string | null;
  plan_scope_granted?: boolean;
  signing_in?: boolean;
  first_sign_in?: boolean;
}

export interface ModelProvider {
  id: string;
  kind: string;
  name: string;
  base_url: string;
  has_key: boolean;
  enabled: boolean;
  status: "ok" | "auth" | "offline" | "keychain" | "unknown";
  models: number;
}
export interface ProviderPatch {
  name?: string;
  base_url?: string;
  key?: string;
  key_id?: string;
  region?: string;
  api_version?: string;
  secret?: string;
  service_account?: string;
  project?: string;
  location?: string;
  enabled?: boolean;
}
export interface ProviderTest {
  ok: boolean;
  kind?: "auth" | "offline" | "keychain" | "error";
  models: number;
  found?: ProviderModel[];
}
export interface ProviderModel {
  id: string;
  name: string;
  context: number | null;
  context_warning?: boolean;
  vision: boolean;
  tools: boolean;
  audio_in: boolean;
  price_in: number | null;
  price_out: number | null;
}

export interface RoleFit {
  usable: boolean;
  reason: string | null;
}

export type CliBrainId = (typeof import("./cli-list").CLIS)[number]["id"];
export interface CliBrain {
  id: CliBrainId;
  name: string;
  installed: boolean;
  logged_in: boolean | null;
  pay_per_use?: boolean;
  disconnected: boolean;
  available: boolean;
  version?: string;
  login_command: string;
  models: CliModel[];
  notes?: string;
  signing_in?: boolean;
  login_result?: "done" | "stopped" | null;
  sign_in_lost?: "expired" | "signed_out" | null;
  fast_off?: string | null;
}

export interface CliModel {
  id: string;
  name: string;
  provider?: string;
  aliases?: string[];
  effort_models?: Record<string, string>;
  description?: string;
  is_default?: boolean;
  reasoning_efforts?: string[];
  default_effort?: string | null;
  fast?: boolean;
  persistent?: boolean;
  context_length?: number | null;
}

export interface CatalogModel {
  per_image?: number | null;
  per_request?: number | null;
  image_output_per_mtok?: number | null;
  aliases?: string[];
  effort_models?: Record<string, string>;
  description?: string;
  is_default?: boolean;
  reasoning_efforts?: string[];
  default_effort?: string | null;
  fast?: boolean;
  persistent?: boolean;
  id: string;
  provider_id?: string;
  provider_name?: string;
  name: string;
  provider: string;
  input_per_mtok: number | null;
  output_per_mtok: number | null;
  per_minute: number | null;
  free: boolean;
  variable_price: boolean;
  context_length: number | null;
  created_at_ms: number | null;
  capabilities: Record<string, boolean>;
  input_modalities?: string[];
  roles: Partial<Record<ModelRole, RoleFit>>;
  billing_source?: string;
}

export interface ReplacedModel {
  key: "cleanup_model" | "agent_model" | "stt_cloud_model";
  role: ModelRole;
  model: string;
  default: string;
}

export interface ModelCatalog {
  image?: CatalogModel[];
  video?: CatalogModel[];
  llm: CatalogModel[];
  stt: CatalogModel[];
  fetched_at_ms: number | null;
  source: "live" | "cached" | "builtin";
  replaced: ReplacedModel[];
}

export interface Period {
  dictations: number;
  words: number;
  audio_seconds: number;
  cost_usd: number;
}

export interface StatsSummary {
  today: Period;
  week: Period;
  month: Period;
  all: Period;
  streak_days: number;
  by_day: { date: string; dictations: number; words: number }[];
  active_days: number;
  longest_streak_days: number;
  speed_wpm: number | null;
  time_saved_seconds: number;
  estimated_words?: number;
  estimated_dictations?: number;
}

export interface HistoryItem {
  id: number;
  created_at_ms: number;
  kind: string;
  raw_text: string;
  text: string;
  cleaned: boolean;
  fallback_reason: string | null;
  target_app: string | null;
  audio_seconds: number;
  stt_ms: number;
  llm_ms: number;
  model: string | null;
  cost_usd: number;
  stt: string | null;
}

export type TurnMessageKind = "thinking" | "progress" | "reply" | "event" | "media";

export interface TurnMessage {
  after_turn_id?: number;
  seq: number;
  kind: TurnMessageKind;
  text: string;
  at_ms: number;
}

export interface MediaPayload {
  type: "link" | "image" | "video" | "pdf";
  url: string;
  title?: string;
  site?: string;
  description?: string;
  thumbnail?: string | null;
  embed?: string | null;
}

export interface AgentTurn {
  rewind_candidate?: boolean;
  unfinished_cause?: "closed" | "connection" | "service";
  steering?: boolean;
  queue_seq?: number;
  read_id?: number;
  failure?: { kind: string; provider: string; resets_at: number | null; cause?: "expired" | "signed_out" | "not_installed" } | null;
  member_reactions?: MemberReaction[];
  reactions?: Record<string, string[]>;
  routine?: Pick<Routine, "id" | "schedule" | "when" | "app_name">;
  handoffs?: HandoffView[];
  delegates?: DelegateView[];
  conversation_id?: number;
  quote?: MessageQuote | null;
  version?: number;
  versions?: number;
  messages?: TurnMessage[];
  held_media?: boolean;
  id: number;
  created_at_ms: number;
  question: string;
  setup?: boolean;
  route: string;
  prefix: string;
  text: string;
  detail: string | null;
  status: string;
  session_id?: string;
  source?: string;
  cost_usd?: number;
  model?: string | null;
  steps?: AgentStep[];
  task?: AgentTask | null;
  attachments?: TurnAttachment[];
  member_id?: number;
  scope?: "private" | "room" | "exchange" | "quarantine" | "side";
  room_id?: number | null;
  thread_id?: number | null;
  peer_id?: number | null;
  connectors?: ConnectorCard[];
  resumed_apps?: string[];
  resumed_app_names?: string[];
  resumed_app_logos?: string[];
  secrets?: SecretCard[];
  pairings?: PairingCard[];
  templates?: TemplateCard[];
  connection_proposals?: ConnectionProposal[];
  computers?: ComputerCard[];
  resumed_secrets?: string[];
  resumed_computers?: string[];
  permissions?: PermissionCard[];
  review?: Pick<AgentQuestion, "id" | "drafts" | "groups">;
  drafts?: MailDraft[];
  pages?: PageCard[];
  owner_questions?: OwnerQuestion[];
  task_step?: { task_id: number; conversation_id: number | null; member_id?: number; member_name?: string };
}

export type ProactiveStepState = "todo" | "running" | "wait" | "done" | "fail";
export interface ProactiveStep {
  id: number; position: number; goal: string; note: string; kind: "work" | "create_member";
  state: ProactiveStepState; result: string; member_id: number | null; member_name: string; attempts: number;
}
export interface ProactiveQuestion {
  facts?: ApprovalFacts;
  id: string; task_id: number; member_id: number; prefix: string; text: string; tier: string | null;
  created_at_ms: number; expires_at_ms: number; permission?: PermissionCard;
}
export type ProactiveWaiting =
  | { kind: "create_member"; step_id: number; text: string; fields: Record<string, string | string[]> }
  | { kind: "question"; step_id: number; member_id: number; member_name: string; question: ProactiveQuestion }
  | { kind: "elsewhere"; step_id: number; member_id: number; member_name: string }
  | { kind: "card"; step_id: number; member_id: number; member_name: string }
  | { kind: "stuck"; step_id: number; step_kind: "work" | "create_member"; text: string; candidates: { id: number; name: string; tried: boolean }[] };
export type ProactiveTaskState = "running" | "needs" | "review" | "done";
export interface ProactiveTask {
  id: number; title: string; goal: string; state: ProactiveTaskState; conversation_id: number; proposal_id: number | null;
  plan_turn_id: number | null; run_turn_id: number | null;
  created_at_ms: number; started_at_ms: number | null; finished_at_ms: number | null;
  done: number; total: number; members: { id: number; name: string }[]; status?: string;
  steps?: ProactiveStep[]; waiting?: ProactiveWaiting; out?: number | null;
}
export interface ProactiveProposal {
  id: number; kind: "task" | "routine"; title: string; reason: string; source: "chat" | "patrol" | "brief"; created_at_ms: number; liked: boolean;
  steps?: { goal: string; note: string; kind: "work" | "create_member"; member_id: number | null; member_name: string }[];
  routine?: { member_id: number; member_name: string; title: string; prompt: string; schedule: RoutineSchedule };
}
export interface ProactiveBuiltin { key: "brief" | "patrol"; title: string; schedule: RoutineSchedule; prompt: string; enabled: boolean; routine_id: number | null }
export interface ProactiveOverview {
  proposals: ProactiveProposal[]; active: ProactiveTask[]; ended: ProactiveTask[];
  counts: { proposals: number; active: number; waiting: number };
  builtin: ProactiveBuiltin[];
}

export interface OwnerQuestion {
  after_turn_id?: number;
  after_message_seq?: number;
  id: string; task_id: number; turn_id: number; member_id: number; kind: string; card_id: string;
  question: string; options: string[]; free_text: boolean; state: "asked" | "answered" | "cancelled";
  subtitle?: string; descriptions?: string[]; multiple?: boolean; skip?: boolean;
  result: { state: string; answer?: string | string[]; skipped?: boolean; by?: string; by_member?: number; said?: string } | null;
  created_at_ms?: number;
}

export interface ConnectionProposal {
  id: string;
  state: "draft" | "approval" | "testing" | "tested" | "enabled" | "cancelled";
  revision: number;
  fields: { name: string; transport: "http" | "stdio"; command: string; args: string[]; url: string; env: string[]; headers: string[] };
  groups: { kind: "read" | "write"; tools: string[] }[];
  error: string | null;
  first_local: boolean;
}

export interface PageCard {
  id: string;
  title: string;
  rev: number;
  height: number;
  source: "html" | "mcp";
  server: string | null;
  fallback: string;
  kind?: "page" | "report";
}

export type ReportStatus = "running" | "done" | "pending" | "waiting" | "blocked" | "paused" | "failed";
export interface ReportItem { title: string; text?: string; status?: ReportStatus; label?: string }
export type ReportCell = string | { text: string; url: string };
export interface ReportRow { cells: ReportCell[]; group?: string; member_id?: number; status?: ReportStatus; label?: string }
export interface ReportNode { id: string; member_id?: number; owner?: true; name?: string; note?: string }
export interface ReportEdge { from: string; to: string; label?: string }
export interface ReportTile { name: string; value: string; unit?: string; delta?: string; note?: string; trend?: number[]; status?: ReportStatus; label?: string }
export interface ReportSeries { values: (number | null)[]; name?: string; member_id?: number }
export type ReportChartType = "line" | "area" | "bar" | "stacked" | "hbar" | "pie" | "donut";
export type ReportChart = { kind: "chart"; title?: string; span?: "half"; type: ReportChartType; labels: string[]; series: ReportSeries[]; unit?: string; note?: string };
export type ReportStats = { kind: "stats"; title?: string; span?: "half"; tiles: ReportTile[] };
export type ReportSection = (
  | { kind: "findings"; title?: string; callout?: string; items: ReportItem[] }
  | { kind: "table"; title?: string; columns: string[]; rows: ReportRow[]; status_title?: string; filter?: string }
  | { kind: "team"; title?: string; nodes: ReportNode[]; edges: ReportEdge[]; notes?: { label: string; text: string }[] }
  | { kind: "text"; title?: string; text: string }
  | { kind: "callout"; title?: string; tone: ReportTone; heading?: string; text: string }
  | ReportStats
  | ReportChart
) & { span?: "half" };
export type ReportTone = "info" | "warn" | "ok";
export interface Report { as_of: string; summary?: string; sections: ReportSection[] }
export interface ReportOpened { kind: "report"; title: string; rev: number; report: Report }
export interface ReportSaved { place: "work" | "downloads"; folder: string }

export interface PageOpened {
  url: string;
  title: string;
  rev: number;
  height: number;
  source: "html" | "mcp";
  server: string | null;
  tool_input?: object;
  tool_result?: object;
}

export interface ApprovalField {
  action?: string;
  group?: string;
  label?: string;
  name?: string;
  value?: string;
  value_key?: string;
}

export interface ApprovalFacts {
  setting?: string;
  area: string;
  action: string;
  verb?: string;
  target?: string;
  count?: number;
  service?: string;
  description?: string;
  machine?: "local" | "member";
  home_relative?: readonly string[];
  place?: string;
  command?: string;
  fields?: readonly ApprovalField[];
  more?: readonly ApprovalField[];
  warnings?: readonly string[];
}

export interface PermissionCard {
  facts?: ApprovalFacts;
  after_seq?: number;
  id: string;
  source: "ask" | "run" | "background" | "routine";
  kind: "tool" | "tool_descriptor" | "app" | "step" | "local_access" | "local_command";
  service: string;
  tool: string;
  summary: string;
  reason: string | null;
  explain?: string;
  message?: { workspace?: string; to?: string; cc?: string; subject?: string; thread?: string; body: string };
  digest: string;
  always: boolean;
  save_failed?: boolean;
  state: "pending" | "allowed" | "always" | "denied" | "expired" | "cancelled";
  expires_at_ms: number;
  task_id?: number;
}

export interface MailSender {
  key: string;
  name: string;
}

export interface MailDraftCard {
  kind?: "email" | "slack";
  id: string;
  mode: "card";
  state: "draft" | "sending" | "sent" | "failed" | "discarded";
  version: number;
  digest: string;
  from: MailSender;
  senders: MailSender[];
  to: string;
  cc: string;
  subject: string;
  body: string;
  offer: { member_id: number; name: string } | null;
  error: string | null;
  holder_id: number;
  author_name: string;
}

export interface MailDraftHanded {
  id: string;
  mode: "handed";
  state: MailDraftCard["state"];
  holder_id: number;
  holder_name: string;
}

export type MailDraft = MailDraftCard | MailDraftHanded;

export interface ConnectorCard {
  missing?: import("./missing").Missing | null;
  id: string;
  app: string;
  name: string;
  logo?: string;
  state: "pending" | "authorizing" | "connected" | "failed" | "cancelled" | "expired";
  error: string | null;
  reconnect: boolean;
  tool_count: number | null;
  expires_at_ms: number;
  resumed: boolean;
  needs?: AppNeeds | "own_server" | "own_google";
  toolkit?: string;
  fields?: { name: string; label: string; required: boolean; secret: boolean; description?: string }[];
  detail?: string | null;
  retry?: boolean;
  fix?: "settings" | "form" | null;
  google?: { redirect: string; scopes: string[]; configured: boolean };
  account?: string;
  guide?: ConnectGuide;
  suggested?: boolean;
}

export interface ConnectGuide {
  steps: string[];
  source: string;
}

export interface SecretCard {
  login?: boolean;
  key?: boolean;
  purpose?: string;
  composio?: boolean;
  id: string;
  name: string;
  secret: string;
  state: "pending" | "failed" | "saved" | "resuming" | "resumed" | "cancelled" | "expired";
  error: string | null;
  expires_at_ms: number;
  resumed: boolean;
  platform?: "telegram" | "slack" | "discord";
  link?: string;
}

export interface PairingCard {
  id: string;
  platform: "telegram" | "slack" | "discord";
  member_id: number;
  code: string;
  who: string;
  expires_at_ms: number;
  state: "pending" | "approved" | "rejected" | "expired";
}

export interface TemplateCard {
  id: string;
  state: "draft" | "saved" | "published";
  name: string;
  avatar: string;
  description: string;
  skills: number;
  routines: Pick<Routine, "title" | "schedule" | "when">[];
  connections: string[];
  findings: { kind: "secret" | "injection"; path: string }[];
  left_out: { kind: "local" | "private"; name: string }[];
  url?: string;
  folder?: string;
  folder_id?: string;
  shareable?: boolean;
  share_url?: string;
}

export interface ComputerCard {
  browser?: boolean;
  id: string;
  seq: number;
  reason: string;
  app: string;
  state: "control" | "returning" | "done" | "stopped" | "expired" | "failed" | "cancelled";
  error: string | null;
  note: string | null;
  expires_at_ms: number;
}

export interface TurnAttachment {
  name: string;
  mime: string;
  id?: string;
  size?: number;
  preview?: string;
  original?: boolean;
}

export interface MessageQuote {
  text: string;
  author: string;
}

export interface WireAttachment {
  name: string;
  mime: string;
  data: string;
  stored_id?: string;
  size?: number;
}

export interface AgentStep {
  missing?: import("./missing").Missing | null;
  detail?: string | null;
  kind: string;
  tool: string | null;
  server: string | null;
  outcome: string;
  ms: number;
  reason: string | null;
  at_ms: number;
}

export interface AgentTask {
  routine_permissions?: PermissionCard[];
  progress?: string;
  progress_at_ms?: number;
  waiting_owner?: number;
  id: number;
  state: string;
  created_at_ms?: number;
  started_at_ms: number | null;
  finished_at_ms: number | null;
  reason?: string | null;
  model_calls?: number;
  tool_calls?: number;
  cost_usd?: number;
}

export interface DictionaryEntry {
  id: number;
  word: string;
  misheard: string[];
  heard?: string[];
  source: "manual" | "suggested" | "learned";
}

export interface BrainSettings {
  next_message_prediction?: boolean;
  memory_background?: boolean;
  speech_enabled?: boolean;
  speech_provider?: SpeechProvider;
  speech_edge_voice?: string;
  speech_openai_voice?: string;
  speech_openai_model?: string;
  speech_elevenlabs_model?: string;
  speech_fish_audio_model?: string;
  speech_gemini_model?: string;
  speech_elevenlabs_voice?: string;
  speech_fish_audio_voice?: string;
  speech_gemini_voice?: string;
  image_model?: string;
  video_model?: string;
  computer_ssh_alias?: string;
  computer_vm_idle_minutes?: number;
  owner_name?: string;
  owner_about?: string;
  project_folders?: string[];
  member_work_folder?: Record<string, string>;
  routine_timezone?: string;
  routine_detected_timezone?: string;
  owner_photo?: string;
  action_mode?: "ask" | "direct" | "plan" | "bypass";
  local_commands_mode?: "ask" | "never";
  monthly_limit_usd: number | null;
  cleanup_model: string;
  languages: string[];
  history_retention_days: number;
  stt_engine: string;
  stt_local_model?: string | null;
  stt_cloud_model: string;
  agent_model?: string;
  agent_city?: string;
  worker_cost_cap_usd?: number;
  delegate_parallel?: number;
  model_favorites?: Partial<Record<ModelRole, string[]>>;
  fast_members?: number[];
  web_search_service?: string;
  web_read_service?: string;
  vision_model?: string;
  pdf_service?: string;
  searxng_url?: string;
  web_search_enabled?: boolean;
  web_read_enabled?: boolean;
  vision_enabled?: boolean;
  pdf_enabled?: boolean;
}

export interface ServiceOption {
  id: string;
  needs_key: boolean;
  has_key: boolean;
  key_optional: boolean;
  url_set?: boolean;
}

export interface ServiceChoice {
  enabled: boolean;
  service: string;
  options: ServiceOption[];
}

export interface SearchStatus extends ServiceChoice {
  choice?: string;
}

export type SpeechProvider = "edge" | "openai" | "elevenlabs" | "fish_audio" | "gemini";

export interface SpeechVoice {
  id: string;
  name: string;
}

export interface SpeechOption extends ServiceOption {
  id: SpeechProvider;
  name: string;
  has_service_key?: boolean;
  voices: SpeechVoice[];
  default_voice: string;
  models: string[];
  lists_models?: boolean;
}

export interface SpeechStatus extends ServiceChoice {
  service: SpeechProvider;
  options: SpeechOption[];
}

export interface ServicesStatus {
  speech: SpeechStatus;
  search: SearchStatus;
  read: ServiceChoice;
  pdf: ServiceChoice;
  vision: {
    enabled: boolean;
    model: string;
    resolved_model: string;
    supports_images: boolean;
  };
}

export type KeyCheck =
  | { valid: true; label: string; limit: number | null; limit_remaining: number | null; limit_reset: string | null }
  | { valid: false; reason: string };

export interface AudioDevices {
  devices: { index: number; name: string; is_default: boolean }[];
  selected: string | null;
  automatic_device?: string | null;
}

export interface ModelsStatus {
  models: { name: string; ready: boolean }[];
}

export interface LocalModel {
  name: string;
  title: string;
  languages: string[];
  note: string;
  size: number;
  ready: boolean;
}

export interface LocalModels {
  models: LocalModel[];
  active: string;
  fallback?: string | null;
  downloading: string | null;
}

export interface DeviceSettings {
  dictation?: boolean;
  dictation_keys: string[];
  dictation_mode: "toggle" | "hold";
  paste_last_keys: string[];
  agent_keys: string[];
  tidy_keys?: string[];
  microphone: string | null;
  emblem_size: 120 | 150 | 194;
  subtitles: "on" | "off";
  appearance: "system" | "light" | "dark";
  ui_language: UiLocale;
  autostart: boolean;
  auto_learn?: boolean;
  detailed_analysis?: boolean;
  onboarded: boolean;
  tour_offered?: boolean;
}

export type MainEvent =
  | { type: "CoreReady" }
  | { type: "SetupMissing"; missing: import("./missing").Missing }
  | { type: "DictationPasted"; text: string }
  | { type: "ConversationsChanged"; member_id: number }
  | { type: "ProactiveChanged"; task_id: number; conversation_id: number }
  | { type: "QuotaChanged" }
  | { type: "QuotaWarning"; provider: "codex" | "claude" | "gemini"; period: import("./usage-analytics-types").CliAllowanceWindow["period"]; remaining_percent: number; resets_at?: number }
  | { type: "ActionModeChanged" }
  | { type: "KeychainRefused" }
  | { type: "KeychainKeyMissing"; path: string }
  | { type: "Level"; value: number }
  | { type: "ModelProgress"; name: string; done: number; total: number }
  | { type: "SkillImportProgress"; import_id: string; step: "fetch" | "read" | "install"; done: number | null; total: number | null }
  | { type: "LearnLimited"; app: string; reason: string }
  | { type: "TrayOpen"; page: TrayPage; action?: TrayAction }
  | { type: "OpenSideChat" | "SideChatChanged"; member_id: number; conversation_id: number; chat_id: string }
  | { type: "AgentTurn"; turn_id: number; member_id?: number }
  | { type: "MemberActivity"; member_id: number; state: "idle" | "thinking" | "working" | "searching" | "computer" | "waiting" | "blocked" | "done" | "error"; label?: string }
  | { type: "RoomsChanged"; room_id: number }
  | { type: "RoutinesChanged"; member_id: number }
  | { type: "MembersChanged" }
  | { type: "ProvidersChanged" }
  | { type: "SettingsChanged" }
  | { type: "ConnectionsChanged" }
  | { type: "BrainsChanged" }
  | { type: "MemoryChanged"; member_id: number; space?: "own" | "shared" }
  | { type: "WorkerChanged"; task_id: number; state: string; running: boolean }
  | { type: "DeviceCode"; catalog_id: string; name: string; user_code: string; verification_uri: string; expires_in: number }
  | { type: "DeviceDone"; catalog_id: string }
  | { type: "ConnectionLost"; id: string; name: string }
  | { type: "ModelsFilled"; source: string; roles: string[] }
  | { type: "Hotkey"; kind: HotkeyKind }
  | { type: "Trackpad"; down: boolean }
  | { type: "Dictation"; phase: DictationPhase; agent: boolean; member_id?: number }
  | ({ type: "AgentQuestion" } & AgentQuestion)
  | { type: "AgentQuestionClosed"; id: string }
  | { type: "TemplateFile" };

export interface AgentQuestion {
  facts?: ApprovalFacts;
  chat_id?: string;
  conversation_id?: number;
  member_id?: number;
  id: string;
  prefix: string;
  text: string;
  tier: "T2" | "T3";
  timeout_ms: number;
  yes?: string;
  no?: string;
  always?: string;
  drafts?: MemberDraft[];
  groups?: GroupDraft[];
}

export interface MemberDraft {
  id: string;
  name: string;
  role: string;
  blurb: string;
  personality: string;
  instructions: string;
  group: string;
  avatar_preset: string;
  member_id?: number | null;
  model_changes?: string[];
}

export interface GroupDraft {
  id: string;
  name: string;
  group_id?: number | null;
}

export interface Member {
  raphael?: true;
  id: number;
  name: string;
  role: string;
  instructions: string;
  personality?: string;
  blurb?: string;
  reply_style?: "full" | "conversational";
  notify?: boolean;
  draft_first?: boolean;
  pinned?: boolean;
  hidden?: boolean;
  avatar: string;
  avatar_url?: string;
  avatar_rev?: string;
  cover?: { kind: "pattern"; id: string } | { kind: "image"; url: string; rev?: string; position?: number };
  group_id: number | null;
  chief?: boolean;
  model: string;
  tools: string[] | null;
  position: number;
  created: number;
  unread: boolean;
  unread_from?: number | null;
  unread_kind?: "message" | "done" | "failed" | null;
  unread_threads?: { conversation_id: number | null; from: number | null; kind: NonNullable<Member["unread_kind"]> }[];
  main_conversation_id?: number | null;
  waiting: boolean;
  waiting_cards?: { id: string; conversation_id: number | null; chat_id?: string }[];
  unfinished?: { turn_id: number; conversation_id: number | null }[];
  activity?: string;
  activity_label?: string;
  preview: string;
  last_at: number | null;
}

export interface MemberSource {
  kind: "github" | "notion";
  ref: string;
}

export interface MemberGroup {
  mention?: string;
  id: number;
  name: string;
  position: number;
  sources: MemberSource[];
}

export interface MembersList {
  members: Member[];
  groups: MemberGroup[];
  team_context?: TeamContextSnapshot;
}

export interface TeamContextSnapshot {
  schema_version: number; revision: string; self_id: number; count: number;
  primary_id: number | null; chief_id: number | null; inventory_state: string; room_member_ids: number[] | null;
  members: { id: number; name: string; role: string; blurb: string }[];
  apps: InventoryApp[];
  connected: number | null;
}

export type AppState = "ready" | "duplicate" | "disabled" | "no_tools" | "needs_sign_in" | "needs_secret" | "error" | "unchecked" | "unknown";

export interface InventoryApp { id: string; name: string; enabled: boolean; state: AppState; tools: number; connected: boolean; aliases?: string[]; plugin?: string; last_used_at?: number; logo?: string; icon_image?: string; error?: string | null }

export interface AppsInventory { state: "complete" | "partial" | "unknown"; count: number | null; apps: InventoryApp[] }

export interface NewMember {
  template?: import("./member-templates").MemberTemplate;
  catalog_id?: string;
  name: string;
  greet?: boolean;
  role?: string;
  instructions?: string;
  personality?: string;
  group_id?: number | null;
  avatar?: string;
  tools?: string[];
  model?: string;
  ui_language?: string;
  blurb?: string;
  reply_style?: "full" | "conversational";
  notify?: boolean;
  draft_first?: boolean;
}

export type MemberPatch = Partial<Pick<Member, "name" | "role" | "personality" | "instructions" | "group_id" | "model" | "tools" | "avatar" | "position" | "blurb" | "reply_style" | "notify" | "draft_first" | "pinned" | "hidden">> & {
  cover?: string | null;
  cover_position?: number;
  expected?: Partial<Pick<Member, "personality" | "instructions">>;
};

export interface RoutineOffer {
  title: string;
  prompt: string;
  schedule: RoutineSchedule;
}

export type RoutineSchedule = (
  | { kind: "once"; time: string }
  | { kind: "daily"; time: string }
  | { kind: "weekdays"; time: string }
  | { kind: "weekly"; days: number[]; time: string }
  | { kind: "monthly"; day: number; time: string }
  | { kind: "every"; hours?: number; minutes?: number; days?: number[]; time?: string; from?: string; to?: string }
) & { start_date?: string; max_runs?: number; until?: string; timezone?: string };

export interface Room {
  read_message_id?: number;
  preview?: string; preview_member_id?: number | null; last_at?: number | null; unread?: boolean; unread_kind?: "message" | "done" | null; waiting?: boolean; pinned?: boolean; hidden?: boolean;
  id: number; name: string; group_id: number | null; created: number;
  is_team: number; member_ids: number[]; default_responder?: string;
  membership_state?: "ready" | "needs_adjustment";
  roles?: Record<string, string>;
}
export interface RoomPassage extends MessageQuote { message_id: number }

export interface RoomMessage {
  arrival_id?: number;
  member_reactions?: MemberReaction[];
  reactions?: string[];
  reply_thread_id?: number;
  reply_count?: number;
  turn?: AgentTurn;
  id: number; room_id: number; member_id: number | null; text: string; created: number;
  request_id: string | null; reply_to: number | null; turn_id: number | null;
  reply_to_member?: number | null; origin_message_id?: number | null; kind?: "message" | "wrapup" | "report" | "decision";
  seen_through?: number | null;
  report?: HandoffView | null;
  status: string; cost?: number; attachments?: TurnAttachment[];
  scope?: "room"; thread_id?: number;
  reply_reference?: { message_id: number; passage?: MessageQuote; author_kind?: "owner" | "member"; author_member_id?: number | null; unavailable?: boolean } | null;
}

export interface DelegateView {
  task_id: number; source_turn_id: number; member_id: number;
  state: "queued" | "running" | "waiting" | "done" | "failed" | "limit" | "cancelled" | "interrupted";
  reason: string | null;
  model: string; model_name: string;
  created_at_ms: number;
  waiting_owner: number;
}

export interface SubagentConversation extends Omit<DelegateView, "task_id"> {
  task_id?: number;
  key?: string;
  goal: string;
  context: string;
  steps: ((AgentStep & { present?: string }) | { kind: "progress" | "reply"; text: string })[];
  report: string;
  files: { id: string; name: string }[];
}

export interface HandoffView {
  inform_only?: boolean;
  after_room_message_id?: number;
  started_at_ms?: number | null;
  finished_at_ms?: number | null;
  conversation_id?: number | null;
  waiting_owner?: number;
  task_id: number | null; source_turn_id: number; work_turn_id: number; member_id: number;
  member_name: string; from_member_id: number; stage_id: string; mode: "work" | "consult";
  title?: string;
  state: string; reason: string | null; created_at_ms: number; ready_at_ms: number;
  dispatch_policy: "immediate"; result: string;
  request?: string;
  evidence: { id?: number; kind: string; digest: string; verdict: string; uri?: string; mime?: string }[];
}

export interface RoomExchange {
  active_turns?: { turn_id: number; member_id: number; round: number; seen_through: number; state: string }[];
  origin_message_id: number; room_id: number; state: "queued" | "running" | "done" | "stopped";
  turns_taken: number; hops: number; chime_ins: number; cost: number; stop_requested: number;
  routing?: { fallback?: string; model?: string };
  reply_intents?: { id: number; origin_message_id: number; source_message_id: number; recipient_id: number; recipient_name: string; state: string; reason: string }[];
}

export interface RoomDecision { id: number; member_id: number; text: string }

export type RoutineWhen = RoutineEventWhen | { webhook: true; app?: never; event?: never; filter?: never };
export interface RoutineEventWhen {
  webhook?: never;
  app: string;
  event: { tool: string; arguments: Record<string, unknown>; items: string; id: string; since?: { arg: string; format: "iso" } };
  filter: { field: string; equals: string; operator?: "equals" | "contains" };
}

export interface Routine {
  id: number;
  member_id: number;
  title: string;
  prompt: string;
  schedule: RoutineSchedule | null;
  when?: RoutineWhen | null;
  app_name?: string;
  last_checked?: number | null;
  last_error?: string;
  last_failed?: boolean;
  enabled: boolean;
  last_run: number | null;
  last_found_nothing?: boolean;
  next_run: number | null;
}

export type HotkeyKind = "dictation_down" | "dictation_up" | "agent_down" | "agent_up" | "paste_last" | "tidy" | "cancel" | "cancel_key" | "cancel_reset";
export type DictationPhase = "listening" | "processing" | "pasted" | "cancelled" | "failed";

export interface MicAccess {
  allowed: boolean;
  blocked_by: "system" | "user" | "desktop_apps" | null;
}

export type MicrophonePermission = "allowed" | "undecided" | "denied" | "restricted";

export type TrayPage = "agent" | "settings";

export type TrayAction = "search" | "new";

export type PageId = "agent" | "dictation" | "history" | "dictionary" | "settings";
export type MainPageId = Exclude<PageId, "settings" | "history" | "dictionary">;
export type DictationTab = "overview" | "history" | "dictionary";

export type SettingsPane = "general" | "memory" | "appearance" | "dictation" | "agent" | "tools" | "skills" | "safety" | "connections" | "messaging" | "models" | "usage" | "data" | "about";

export type AgentDraft = `draft:${string}`;
export type PageArgument = "computer" | "raphael" | TrayAction | SettingsPane | AgentDraft | `repair:${string}:${string}` | `member-settings:${number}` | `skill:${number}`;

export interface Page {
  readonly id: PageId;
  readonly el: HTMLElement;
  show(arg?: PageArgument): void | Promise<void>;
  hide(): void;
}

export interface AppContext {
  go(page: PageId, arg?: PageArgument): void;
  showDay(date: string): void;
  device(): DeviceSettings;
  refreshDevice(): Promise<DeviceSettings>;
  setDevice(patch: Partial<DeviceSettings>): Promise<DeviceSettings>;
  onEvent(handler: (event: MainEvent) => void): () => void;
  undo: Undoable;
  cleared: Cleared;
  closeSettings(): void;
}

export interface ConnectionTool {
  name: string;
  description: string;
  enabled: boolean;
  kind: "write" | "read";
  title?: string | null;
  held?: boolean;
  card?: string;
  fingerprint?: string;
}

export interface ConnectionGroup {
  source?: "composio" | "google";
  description?: string;
  logo?: string;
  accounts?: { id?: string; status: string; label?: string; display_name?: string; alias?: string; created_at?: number; newest?: boolean }[];
  disabled_tools?: string[];
  tools_state?: "loading" | "failed" | "ready";
  icon_image?: string;
  id: string;
  name: string;
  enabled: boolean;
  status: "disabled" | "error" | "unchecked" | "ready";
  error: string | null;
  auth: "none" | "oauth" | "device";
  catalog_id: string | null;
  tools: ConnectionTool[];
  transport: "stdio" | "http";
  command: string;
  url: string;
  env: string[];
  headers: string[];
  args: string[];
  tool_count: number;
  enabled_count: number;
  write_count: number;
  read_count: number;
  held_count?: number;
  checked_at_ms: number | null;
}

export type Words = Record<"zh-TW" | "en" | "ja", string> & Partial<Record<UiLocale, string>>;

export type AppNeeds = "sign_in" | "key" | "own_app";

export interface StoreService {
  source?: "composio";
  logo?: string;
  needs?: AppNeeds;
  id: string;
  name: string;
  publisher: string;
  url: string;
  category: string;
  icon: string | null;
  popular: boolean;
  summary: Words;
  about: Words;
  examples: Record<"zh-TW" | "en" | "ja", string[]> & Partial<Record<UiLocale, string[]>>;
  auth?: "oauth" | "none" | "device";
  server_id: string | null;
}

export type ConnectResult = { connected: true; server: { id: string } } | { connected: false; error: string };

export interface AuditEntry {
  id: number;
  at_ms: number;
  server: string;
  tool: string;
  approver: "auto" | "user" | "none";
  outcome: "ok" | "error" | "timeout" | "denied" | "expired" | "blocked" | "descriptor_accepted";
}

export interface NewConnection {
  name: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  env?: { name: string; value: string }[];
  headers?: { name: string; value: string }[];
}

export interface McpCandidate {
  id: string; source: string; name: string; transport: "stdio" | "http";
  command: string; args: string[]; url: string; env: string[]; headers: string[];
}
export interface McpPreview { candidates: McpCandidate[]; rejected: number }
export interface McpTest { ok: boolean; tools: string[]; error?: string }
export interface MemberSkill { user_invocable?: boolean; set_id?: number; set_kind?: "skill" | "command"; plugin_version?: string; shared?: boolean; source_changed?: boolean | null; id: number; name: string; description: string; enabled: boolean; source: string; plugin?: string; slash_name?: string; provenance?: "learned" | "imported" | "owner"; revision?: string; learned_at?: string | null; updated_at?: string | null }
export interface LibraryRef { key: string; name: string; skills: number }
export interface MemberCommand { id: number; name: string; description: string; template: string }

export interface FolderInfo {
  name: string;
  path: string;
  exists: boolean;
  git: boolean;
  branch: string;
  branches: string[];
}

export type MemberReaction = { member_id: number; name: string; emoji: string };
