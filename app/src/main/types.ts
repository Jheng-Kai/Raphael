// What the core and the Rust side send to the main window. Type-only: this file has no code.

import type { Undoable } from "./undo";
import type { Cleared } from "./cleared";
import type { UiLocale } from "./i18n";

/** `status.get` */
export interface Status {
  openrouter: {
    /** How the latest contact went. `no_key` is told from the key store. */
    state: "ok" | "error" | "unknown" | "no_key";
    latency_ms: number | null;
    checked_at_ms: number | null;
    /** The kind of the OpenRouter error when `state` is `error`: auth, network, timeout, ... */
    error: string | null;
    key: KeyInfo | null;
    /** Last successful key usage reading; missing API fields stay unknown. Amounts are USD. */
    usage: {
      daily: number | null;
      weekly: number | null;
      monthly: number | null;
      total: number | null;
      limit: number | null;
      limit_remaining: number | null;
    } | null;
  };
  /** Whether the model that tidies dictation has its provider ready, whichever provider that is. A core too old to say leaves it out. */
  cleanup_ready?: boolean;
  spend: {
    month_usd: number;
    today_usd: number;
    /** The monthly limit, or null for none (不設上限). */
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

/** What a model is chosen for: the dictation cleanup, Raphael's answers, speech to text (the core's brain/catalog.py). */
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
  /** What the kind can do: text always, and speech to text, drawing or video where it can (presets.py). */
  features?: ("text" | "stt" | "image" | "video")[];
}
/** Public provider metadata. Secrets never come back from the core. */
/** The owner's ChatGPT sign-in; tokens never reach the window. */
export interface ChatGptStatus {
  signed_in: boolean;
  email?: string | null;
  plan_scope_granted?: boolean;
  signing_in?: boolean;
  /** This sign-in made the account's registration: nobody has told them what it means yet. */
  first_sign_in?: boolean;
}

export interface ModelProvider {
  id: string;
  kind: string;
  name: string;
  base_url: string;
  has_key: boolean;
  enabled: boolean;
  status: "ok" | "auth" | "offline" | "unknown";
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
  kind?: "auth" | "offline" | "error";
  models: number;
  /** What a test of an unsaved form found: kept by nothing, shown under the fields. */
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

/** Whether a role can use a model, and if not why: a word of the core such as `no_structured_output`. */
export interface RoleFit {
  usable: boolean;
  reason: string | null;
}

/** Public local CLI detection; credentials never cross this interface. */
export type CliBrainId = "claude" | "codex" | "gemini";
export interface CliBrain {
  id: CliBrainId;
  name: string;
  installed: boolean;
  logged_in: boolean | null;
  disconnected: boolean;
  available: boolean;
  version?: string;
  login_command: string;
  models: CliModel[];
  notes?: string;
  /** The CLI's own sign-in is open in its console now, and how the last one ended (`done`, or `stopped` when the console closed first). */
  signing_in?: boolean;
  login_result?: "done" | "stopped" | null;
  /** The core's word that this CLI's last run was refused for its sign-in and nothing since says it is back (R-CLI-SIGNIN-06). */
  sign_in_lost?: "expired" | "signed_out" | null;
}

export interface CliModel {
  id: string;
  name: string;
  provider?: string;
  /** What the CLI also takes for this model and a member may have been saved with: Claude Code's `opus` is its newest Opus. */
  aliases?: string[];
  effort_models?: Record<string, string>;
  description?: string;
  is_default?: boolean;
  reasoning_efforts?: string[];
  default_effort?: string | null;
}

/** A model of `models.catalog`. Prices are US$; null is unknown or does not apply. */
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
  id: string;
  /** Connection that serves the model; absent on legacy OpenRouter catalogs. */
  provider_id?: string;
  provider_name?: string;
  /** Without its maker: "GPT-6 Luna". */
  name: string;
  /** Its maker: "OpenAI". */
  provider: string;
  /** Per million tokens: language models, and speech models priced by the token. */
  input_per_mtok: number | null;
  output_per_mtok: number | null;
  /** Per minute of audio: speech models priced by the second. */
  per_minute: number | null;
  free: boolean;
  /** No price of its own: a router, which picks a model for each request. */
  variable_price: boolean;
  /** In tokens, for a language model. */
  context_length: number | null;
  /** When OpenRouter added it. */
  created_at_ms: number | null;
  /** What it can do: `structured_output`, `reasoning`, `reasoning_off`, `max_tokens`, `tool_calling` (no role needs it: the plugins do); `dictionary_hints` for speech. */
  capabilities: Record<string, boolean>;
  /**
   * What it reads, as OpenRouter's list says (`text`, `image`, `file`, `audio`...). The 看圖片
   * picker of Settings › 拉斐爾 offers the models whose list holds `image`. A catalog from before
   * the core sent it has none: see `acceptsImages` (model-picker.ts).
   */
  input_modalities?: string[];
  /** The roles of its kind. */
  roles: Partial<Record<ModelRole, RoleFit>>;
  /** `subscription`: the owner's own plan serves it (Codex's drawing model), so it has no price per token. */
  billing_source?: string;
}

/** A chosen model that OpenRouter no longer lists, whose setting went back to its default. */
export interface ReplacedModel {
  key: "cleanup_model" | "agent_model" | "stt_cloud_model";
  role: ModelRole;
  model: string;
  default: string;
}

/** `models.catalog`: models from enabled providers, by kind; legacy catalogs contain OpenRouter alone. */
export interface ModelCatalog {
  image?: CatalogModel[];
  video?: CatalogModel[];
  /** Text in, text out: the cleanup and the answers. */
  llm: CatalogModel[];
  /** Speech to text. */
  stt: CatalogModel[];
  /** When the list was read from OpenRouter; null for the built-in one. */
  fetched_at_ms: number | null;
  /** `live`: read just now; `cached`: read earlier and kept; `builtin`: Raphael's own models only. */
  source: "live" | "cached" | "builtin";
  /** The settings this answer set back to their defaults: tell the user. */
  replaced: ReplacedModel[];
}

/** What was dictated in a stretch of time (`stats.summary`). */
export interface Period {
  dictations: number;
  words: number;
  audio_seconds: number;
  cost_usd: number;
}

/** `stats.summary`: lasting local totals, independent of retained history. */
export interface StatsSummary {
  today: Period;
  week: Period;
  month: Period;
  all: Period;
  /** Days in a row, up to today, with at least one dictation. */
  streak_days: number;
  /** The last 14 days (or as many as asked for), oldest first, today last. */
  by_day: { date: string; dictations: number; words: number }[];
  /** Days with at least one dictation, ever. */
  active_days: number;
  /** The most days in a row with a dictation, ever. */
  longest_streak_days: number;
  /** Words per minute of speech; null before there is enough to tell. */
  speed_wpm: number | null;
  /** How much longer typing the same words would have taken. */
  time_saved_seconds: number;
  /** Recovery estimates included in the totals; absent in older cores. */
  estimated_words?: number;
  estimated_dictations?: number;
}

/** A row of `history.list` */
export interface HistoryItem {
  id: number;
  created_at_ms: number;
  kind: string;
  /** The speech-to-text result, before cleanup. */
  raw_text: string;
  /** The final text. */
  text: string;
  cleaned: boolean;
  fallback_reason: string | null;
  target_app: string | null;
  audio_seconds: number;
  stt_ms: number;
  llm_ms: number;
  model: string | null;
  cost_usd: number;
  /** The speech-to-text that heard it: a cloud model's slug or the local engine's name ("a+b" when the cloud fell back midway); null when it is not known. */
  stt: string | null;
}

export type TurnMessageKind = "thinking" | "progress" | "reply" | "event" | "media";

export interface TurnMessage {
  /** The newest turn already admitted when this line was stored. */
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

/** A turn of the conversation with Raphael (`agent.history.list`, newest first). */
export interface AgentTurn {
  /** Whether this turn entered the conversation through its durable owner queue. */
  admitted?: boolean;
  /** What kind of failure ended the turn and which brain it came from; null for a turn that did not fail. */
  failure?: { kind: string; provider: string; resets_at: number | null; cause?: "expired" | "signed_out" | "not_installed" } | null;
  reactions?: Record<string, string[]>;
  routine?: Pick<Routine, "id" | "schedule" | "when" | "app_name">;
  handoffs?: HandoffView[];
  /** The sub-workers the member started in this turn with `delegate_task` (R-DELEGATE-03), in the order it asked for them. */
  delegates?: DelegateView[];
  conversation_id?: number;
  quote?: MessageQuote | null;
  /**
   * An owner's message edited after its member answered it (R-UI-163): which version this is and how many there are. The
   * history's turn is always the newest; an earlier one comes from `agent.history.version`, for the owner to read again.
   */
  version?: number;
  versions?: number;
  /** Ordered public lines; older cores and turns may have none. Text includes Raphael's framing. */
  messages?: TurnMessage[];
  id: number;
  created_at_ms: number;
  /** What the person said, as the speech recognition heard it. */
  question: string;
  /** The turn that goes on from the answer to a new member's first card: that answer is the card's, not a message. */
  setup?: boolean;
  /** How the question was routed: a command, a question, a chat... (the core's word). */
  route: string;
  /** The word before Raphael's reply: 答, 告, 否, 了 or 問 (Answer, Notice, ... in English). */
  prefix: string;
  /** Raphael's reply, the line of the overlay. */
  text: string;
  /** The longer version of the reply, when there is one. */
  detail: string | null;
  status: string;
  /** The request the turn answered: one press of the key, or one chat of a chat app. */
  session_id?: string;
  /** Where the request came from: `voice` (the key and the overlay) or a chat app such as `telegram`. */
  source?: string;
  /** What the turn cost in US dollars, the background task's work included. */
  cost_usd?: number;
  /** The model that worded the answer, when one did. */
  model?: string | null;
  /** What Raphael did between the question and the answer, in order; a background task's steps last. */
  steps?: AgentStep[];
  /** The background task the turn handed over, if it handed one over. */
  task?: AgentTask | null;
  /** The images and PDFs the request came with, by their names and types only: never their bytes. */
  attachments?: TurnAttachment[];
  /** Whose thread the turn is in: 0 (or none, in a history from before the members) is Raphael's. */
  member_id?: number;
  /** Explicit provenance; legacy fixtures may omit it. Private queries return only private turns. */
  scope?: "private" | "room" | "exchange" | "quarantine";
  room_id?: number | null;
  thread_id?: number | null;
  /**
   * For an exchange (`scope` "exchange": a colleague asked this member something or handed it work,
   * `question` what was asked and `text` the answer), the colleague: 0 is Raphael. The member's main
   * conversation lists its exchanges where they came, each drawn as one centred line.
   */
  peer_id?: number | null;
  /** The cards of the apps this turn's task waits for (`connectors.cards`). */
  connectors?: ConnectorCard[];
  /** For a turn that resumed a task once its cards were connected (`source` "connector"): those apps. */
  resumed_apps?: string[];
  /** Persisted catalog display names, aligned with resumed_apps. */
  resumed_app_names?: string[];
  resumed_app_logos?: string[];
  /** The cards of the keys this turn's task waits for (`connectors.secret_cards`). */
  secrets?: SecretCard[];
  /** Pairing requests to a bot this turn set up, each answered in place. */
  pairings?: PairingCard[];
  /** The template this turn's member made of itself. */
  templates?: TemplateCard[];
  connection_proposals?: ConnectionProposal[];
  /** The cards of the owner's turn at the computer this turn's task is paused on (`computer.handback`). */
  computers?: ComputerCard[];
  computer_suggestion?: { reason: string; installed: boolean; state: "pending" | "switched"; target: "host" | "docker" };
  /** For a turn that resumed a task once its keys were saved: the connections they are for. */
  resumed_secrets?: string[];
  /** For a turn that resumed a task once the owner gave the computer back: the apps they used. */
  resumed_computers?: string[];
  /** The permission cards of the actions this turn asked the owner to allow (`agent.permissions`). */
  permissions?: PermissionCard[];
  /** The email drafts this turn shows: the editable card, or for a draft handed on, its centred line (`agent.drafts`). */
  drafts?: MailDraft[];
  /** The pages this turn shows in the conversation (`agent.pages`). */
  pages?: PageCard[];
  owner_questions?: OwnerQuestion[];
}

export interface OwnerQuestion {
  after_turn_id?: number;
  after_message_seq?: number;
  id: string; task_id: number; turn_id: number; member_id: number; kind: string; card_id: string;
  question: string; options: string[]; free_text: boolean; state: "asked" | "answered" | "cancelled";
  /** The card's grey line under the title, a grey line per option (parallel to `options`, "" for none), several rows may be chosen, a skip row. */
  subtitle?: string; descriptions?: string[]; multiple?: boolean; skip?: boolean;
  /** How it ended: the chosen words (a list on a several-choice card), a skip, or a card closed by the owner writing something else (`by`). */
  result: { state: string; answer?: string | string[]; skipped?: boolean; by?: string; said?: string } | null;
  /** Display time of the question. Its placement comes from the stored sequence. */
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

/** A page a member made or a plugin brought, as a turn carries it; `pages.open` gives its address. */
export interface PageCard {
  id: string;
  title: string;
  rev: number;
  height: number;
  source: "html" | "mcp";
  server: string | null;
  fallback: string;
  /** A report is drawn by the app from checked content (report-page.ts) and shows as a link card; a page runs in a frame. */
  kind?: "page" | "report";
}

/** A report page's content as the core keeps it (core agent/report_page.py): every value is plain text. */
export type ReportStatus = "running" | "done" | "pending" | "waiting" | "blocked" | "paused" | "failed";
export interface ReportItem { title: string; text?: string; status?: ReportStatus; label?: string }
/** A table cell: its words, or a link (an https address the owner's browser opens). */
export type ReportCell = string | { text: string; url: string };
export interface ReportRow { cells: ReportCell[]; group?: string; member_id?: number; status?: ReportStatus; label?: string }
export interface ReportNode { id: string; member_id?: number; owner?: true; name?: string; note?: string }
export interface ReportEdge { from: string; to: string; label?: string }
/** A figure on a tile: what it is, its value as written, its unit, its change ("+1.35%"), a few words, its recent values. */
export interface ReportTile { name: string; value: string; unit?: string; delta?: string; note?: string; trend?: number[]; status?: ReportStatus; label?: string }
/** One line or set of bars: a value for each label (null: a gap in a line), its name and the member whose colour it takes. */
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
/** `summary`: the member's one line under the title, in place of the date and the promise of recorded facts. */
export interface Report { as_of: string; summary?: string; sections: ReportSection[] }
export interface ReportOpened { kind: "report"; title: string; rev: number; report: Report }
/** Where a report's file went (`report_save`): the member's work folder, by its name, or Downloads. */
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

/**
 * A permission card: one action that needs the owner's yes, said in plain words, with where the question stands. Never
 * the arguments of the call. An `ask` card is answered through the question the window already holds (the shell keeps
 * it); a `run` card (a task that went on after the computer was given back) is answered through `integrations.card_*`.
 */
export interface PermissionCard {
  id: string;
  source: "ask" | "run" | "background";
  /** A connection's tool, the first use of an app on the computer, or a step on the computer that sends, deletes or buys. */
  kind: "tool" | "tool_descriptor" | "app" | "step" | "local_access" | "local_command";
  /** The connection's name (empty for the computer). */
  service: string;
  tool: string;
  /** The action in plain words, as the question asks it. */
  summary: string;
  /** Which of the owner's rules had it asked, in words; null when the switch or the tier asked. */
  reason: string | null;
  /** Declared delivery fields of a connected app's message, never its other tool arguments. */
  message?: { workspace?: string; to?: string; cc?: string; subject?: string; thread?: string; body: string };
  /** The digest of the action: a yes is for this one only. */
  digest: string;
  /** Whether 一律允許 can take effect (never where a rule of the owner's asks first). */
  always: boolean;
  state: "pending" | "allowed" | "always" | "denied" | "expired" | "cancelled";
  expires_at_ms: number;
}

/** An app that can send an email: its key and the name the owner knows it by. */
export interface MailSender {
  key: string;
  name: string;
}

/** An email draft as the owner's chat shows it: editable while it is a draft, and sent only by 傳送, once. */
export interface MailDraftCard {
  kind?: "email" | "slack";
  id: string;
  mode: "card";
  state: "draft" | "sending" | "sent" | "failed" | "discarded";
  /** Each edit makes a new version with a new digest; 傳送 sends the version whose digest the card holds. */
  version: number;
  digest: string;
  from: MailSender;
  senders: MailSender[];
  to: string;
  cc: string;
  subject: string;
  body: string;
  /** A colleague the member asked whether they may send it (the choice card), while the owner has not answered. */
  offer: { member_id: number; name: string } | null;
  /** Why it was not sent, as the core words it (a kind, never the mail's text). */
  error: string | null;
  holder_id: number;
  /** For a draft handed on: whose draft it is (empty otherwise). */
  author_name: string;
}

/** The first chat of a draft that was handed to a colleague keeps one centred line; the card is in theirs. */
export interface MailDraftHanded {
  id: string;
  mode: "handed";
  state: MailDraftCard["state"];
  holder_id: number;
  holder_name: string;
}

export type MailDraft = MailDraftCard | MailDraftHanded;

/** A connector card: an app a task needs, and where its sign-in stands. Never a URL or a token. */
export interface ConnectorCard {
  missing?: import("./missing").Missing | null;
  id: string;
  app: string;
  name: string;
  logo?: string;
  state: "pending" | "authorizing" | "connected" | "failed" | "cancelled" | "expired";
  error: string | null;
  /** The app was connected and its sign-in ran out: the card reconnects it. */
  reconnect: boolean;
  /** How many of the app's tools can be used, once connected. */
  tool_count: number | null;
  expires_at_ms: number;
  resumed: boolean;
  /**
   * What connecting it asks of the owner: a sign-in only (the default), their own key, a developer app of their own, or
   * (`own_server`) the address and token of a server of their own, such as n8n.
   */
  needs?: AppNeeds | "own_server" | "own_google";
  /** The Composio toolkit the form for `needs` is read from. */
  toolkit?: string;
  /** An own server's or the owner's own Google's fields, given by the card itself (`connectors/cards.py`): never their values. */
  fields?: { name: string; label: string; required: boolean; secret: boolean; description?: string }[];
  /** A short reason the named cause (`error`, a cause of the core's `CAUSES`) carries: the service's own words when it refused, the technical reason when nothing could be named. */
  detail?: string | null;
  /** Whether pressing again can help. */
  retry?: boolean;
  /** What the owner puts right first: the Composio key in Connections (`settings`), or what the card asks for (`form`). */
  fix?: "settings" | "form" | null;
  /** The owner's own Google: what to copy into Google Cloud, and whether a Client ID is kept so that the card asks only for the sign-in. */
  google?: { redirect: string; scopes: string[]; configured: boolean };
  /** The Google account that signed in, once connected. */
  account?: string;
}

/** A secret card: a key a connection needs and has none of, and where saving it stands. Never the key itself. */
export interface SecretCard {
  login?: boolean;
  /** A key for a program in a member's computer (`request_secret` with `key`): `name` and `secret` are its variable's name. */
  key?: boolean;
  /** What that key is for, in a few words the member wrote. */
  purpose?: string;
  /** The Composio API key Raphael asked for in the conversation (`request_secret` with `connection: "composio"`). */
  composio?: boolean;
  id: string;
  /** The connection's name. */
  name: string;
  /** The secret the connection declares (a variable or a header), by its own name. */
  secret: string;
  state: "pending" | "failed" | "saved" | "resuming" | "resumed" | "cancelled" | "expired";
  /** Why a key was not kept (`invalid`, `too_long`, `vault`, `gone`), or why a saved key's task did not continue. */
  error: string | null;
  expires_at_ms: number;
  resumed: boolean;
  /** A bot token a member asked for in its conversation (`connect_messaging`): its platform and where the bot is made. */
  platform?: "telegram" | "slack" | "discord";
  link?: string;
}

/** Someone asked a bot set up in this conversation to pair (`messaging.pairing.answer`). */
export interface PairingCard {
  id: string;
  platform: "telegram" | "slack" | "discord";
  member_id: number;
  code: string;
  who: string;
  expires_at_ms: number;
  state: "pending" | "approved" | "rejected" | "expired";
}

/** A member packaged as a template in its conversation (`share_template`): the snapshot is kept by the core. */
export interface TemplateCard {
  id: string;
  state: "draft" | "saved" | "published";
  name: string;
  avatar: string;
  description: string;
  counts: { skills: number; routines: number };
  connections: string[];
  findings: { kind: "secret" | "injection"; path: string }[];
  url?: string;
  /** Where the files of a prepared publish request are (a published card only), and the 16 characters that name that folder. */
  folder?: string;
  folder_id?: string;
  /** True when the owner's share service is set, so the card offers a link (R-SHARE-01); the link once it is made. */
  shareable?: boolean;
  share_url?: string;
}

/** A computer card: the owner's turn at the computer for a sign-in, a password or a payment. Never what was on screen. */
export interface ComputerCard {
  browser?: boolean;
  id: string;
  seq: number;
  /** Why it is the owner's: sign_in, password, payment, captcha or other. */
  reason: string;
  /** The app of the window to use (never a title); empty when there was none. */
  app: string;
  /** `cancelled`: closed by the owner's ×, or left behind when they wrote again (`error: "skipped"`). */
  state: "control" | "returning" | "done" | "stopped" | "expired" | "failed" | "cancelled";
  error: string | null;
  /** "still" when the owner gave the computer back and what they took over was not done. */
  note: string | null;
  expires_at_ms: number;
}

/** File metadata and a stored-copy ID; preview data belongs only to an unsaved outgoing turn. */
export interface TurnAttachment {
  name: string;
  mime: string;
  id?: string;
  size?: number;
  preview?: string;
}

/** A selected passage, separate from the owner's instructions. */
export interface MessageQuote {
  text: string;
  author: string;
}

/**
 * A file handed with a typed question, as `agent.ask` takes it (`attachments`, the core's
 * services/attachments.py `from_wire`): its name, its type and its bytes in base64.
 */
export interface WireAttachment {
  name: string;
  mime: string;
  data: string;
  stored_id?: string;
  size?: number;
}

/** One thing Raphael did for a turn. Never what a tool was given or what it returned. */
export interface AgentStep {
  missing?: import("./missing").Missing | null;
  detail?: string | null;
  /**
   * `tool` (a lookup or a connected service's tool), `command` (something done to this PC), `computer`
   * (Raphael operating an app: `tool` is `apps`, `look`, `open`, `focus`, `click`, `type`, `keys` or
   * `scroll`, `server` the app's name) or `model` (a model call of a background task).
   */
  kind: string;
  /** The tool's name on its server; null for a call the task was not given. */
  tool: string | null;
  /** The connected service the tool belongs to, `Raphael` for Raphael's own lookups, null for a command. */
  server: string | null;
  /** `ok`, `error`, `timeout`, `blocked` or `cancelled`. */
  outcome: string;
  ms: number;
  /** Why it failed, one word (`auth`, `timeout`, `not_found`...); null when it went well. */
  reason: string | null;
  /** When it ended. */
  at_ms: number;
}

/** A background task as the conversations show it: how it stands, without what was said. */
export interface AgentTask {
  /** Ephemeral public narration, retained only while the task runs. */
  progress?: string;
  waiting_owner?: number;
  id: number;
  /** `queued`, `running`, `done`, `failed`, `limit`, `cancelled` or `interrupted`. */
  state: string;
  created_at_ms?: number;
  started_at_ms: number | null;
  finished_at_ms: number | null;
  reason?: string | null;
  model_calls?: number;
  tool_calls?: number;
  cost_usd?: number;
}

/** An entry of `dictionary.list` */
export interface DictionaryEntry {
  id: number;
  word: string;
  misheard: string[];
  /** Forms learned from the user's corrections that are hints for the models so far, not replacement rules. */
  heard?: string[];
  /** "manual" for a word the user typed or imported, "suggested" for one taken from a suggestion of an earlier version, "learned" for one Raphael added by itself after the user corrected it in a pasted dictation. */
  source: "manual" | "suggested" | "learned";
}

/** `settings.get`: the settings of the brain. */
export interface BrainSettings {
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
  local_commands_mode?: "ask" | "always" | "never";
  agent_fallbacks?: string[];
  cleanup_fallbacks?: string[];
  router_fallbacks?: string[];
  vision_fallbacks?: string[];
  pdf_fallbacks?: string[];
  stt_fallbacks?: string[];
  memory_fallbacks?: string[];
  /** What the app may spend a month on paid calls; null for no limit (Settings › 用量). */
  monthly_limit_usd: number | null;
  cleanup_model: string;
  /** The languages the speech recognition listens for: locale ids such as "zh-TW", one to five. */
  languages: string[];
  history_retention_days: number;
  /** "cloud" (OpenRouter, the local engine as fallback when there is one) or "local". */
  stt_engine: string;
  /** Which model of the catalogue the local engine is. */
  stt_local_model?: string | null;
  stt_cloud_model: string;
  /** The model that writes Raphael's answers. */
  agent_model?: string;
  quick_model?: string;
  quick_effort?: string;
  /** The city Raphael looks the weather up for. */
  agent_city?: string;
  /** The most one background task may spend, in US$: 0.1, 0.2, 0.5 or 1. */
  worker_cost_cap_usd?: number;
  /** The places the sub-workers members start may fill at once: one for an API model, two for a subscription CLI. */
  delegate_parallel?: number;
  /** The models starred in the pickers, per role, in the order they were added. */
  model_favorites?: Partial<Record<ModelRole, string[]>>;
  /** Who looks the web up: `openrouter` (its `web` plugin, today's way), `brave`, `tavily`, `exa` or `searxng`. */
  web_search_service?: string;
  /** Who reads a web page: `builtin` (this computer, at no cost), `jina`, `firecrawl` or `tavily`. */
  web_read_service?: string;
  /** The model that looks at images; "" is the model that answers (`agent_model`). */
  vision_model?: string;
  /** Who reads a PDF: `builtin` (its text, on this computer) or `openrouter`. */
  pdf_service?: string;
  /** The address of the owner's own SearXNG, `http(s)`; "" while there is none. */
  searxng_url?: string;
  /** Whether each capability of the tools is used at all (the switch of its row in 服務): all are on until turned off. */
  web_search_enabled?: boolean;
  web_read_enabled?: boolean;
  vision_enabled?: boolean;
  pdf_enabled?: boolean;
}

/** One service a capability can use, as `services.status` lists it. Never a key, only whether there is one. */
export interface ServiceOption {
  id: string;
  /** It works only with a key of the owner's. */
  needs_key: boolean;
  /** A key of the owner's is in the vault (Windows Credential Manager). */
  has_key: boolean;
  /** A key is taken but not needed (Jina, which has lower limits without one). */
  key_optional: boolean;
  /** SearXNG only: whether its address is set (`searxng_url`). */
  url_set?: boolean;
}

/** A capability's services: the one chosen and the ones it could use. */
export interface ServiceChoice {
  /** The owner has the capability on (a capability that is off is not used at all). */
  enabled: boolean;
  service: string;
  options: ServiceOption[];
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
  /** The documented models; a provider that lists its own (`lists_models`) offers its list once a key is in. */
  models: string[];
  lists_models?: boolean;
}

export interface SpeechStatus extends ServiceChoice {
  service: SpeechProvider;
  options: SpeechOption[];
}

/** `services.status`: who searches, reads pages, reads PDFs, looks at images and speaks. */
export interface ServicesStatus {
  speech: SpeechStatus;
  search: ServiceChoice;
  read: ServiceChoice;
  pdf: ServiceChoice;
  vision: {
    /** The owner has reading images on. */
    enabled: boolean;
    /** The `vision_model` setting: "" is the model that answers. */
    model: string;
    /** The model that will look: `model`, or the answer model when it is "". */
    resolved_model: string;
    /** Whether the catalog says `resolved_model` reads images. */
    supports_images: boolean;
  };
}

/** `secrets.set_openrouter_key` */
export type KeyCheck =
  | { valid: true; label: string; limit: number | null; limit_remaining: number | null; limit_reset: string | null }
  | { valid: false; reason: string };

/** `audio.devices` */
export interface AudioDevices {
  devices: { index: number; name: string; is_default: boolean }[];
  selected: string | null;
  /** Actual automatic device after signal detection, or the default before detection. */
  automatic_device?: string | null;
}

/** `models.status` */
export interface ModelsStatus {
  models: { name: string; ready: boolean }[];
}

/** A speech model of the catalogue for this computer (`models.local`). */
export interface LocalModel {
  /** The id: the name in the core's registry, and the value of the `stt_local_model` setting. */
  name: string;
  title: string;
  /** Codes: `zh`, `en`, `ja`, `ko`, `yue`, and `multi` for many more. */
  languages: string[];
  /** What it is for, as a key the window puts in words. */
  note: string;
  /** Bytes to download. */
  size: number;
  /** On disk. */
  ready: boolean;
}

/** `models.local` */
export interface LocalModels {
  models: LocalModel[];
  /** The model that is the local engine (it is in use only when `stt_engine` is "local"). */
  active: string;
  /** The model that backs up the cloud (null when the engine is local, or when there is none). */
  fallback?: string | null;
  /** The model being downloaded, if one is. */
  downloading: string | null;
}

/** The settings in `device.json` (device_settings.rs). */
export interface DeviceSettings {
  dictation_keys: string[];
  /**
   * How the dictation key works: `toggle` (press to start, press again to stop and transcribe)
   * or `hold` (hold while talking, release to stop and transcribe).
   */
  dictation_mode: "toggle" | "hold";
  paste_last_keys: string[];
  /** The shortcut that asks Raphael (Right Alt+Space by default); never the same as another one. */
  agent_keys: string[];
  /**
   * The shortcut that tidies the text selected in the focused window (Right Alt+T by default); never the
   * same as another one. May be empty (no such key), and is missing from the settings of an app that does
   * not know it yet.
   */
  tidy_keys?: string[];
  /** The name of the microphone; null is the system's default one. */
  microphone: string | null;
  emblem_size: 120 | 150 | 194;
  /** Reports beside the emblem, on or off. (Files from before had "both", "zh" and "ja": they mean on.) */
  subtitles: "on" | "off";
  appearance: "system" | "light" | "dark";
  ui_language: UiLocale;
  autostart: boolean;
  auto_update?: boolean;
  /** Learn the words the owner corrects in pasted dictations; asks the cleanup model, off by default. */
  auto_learn?: boolean;
  onboarded: boolean;
  /** The person answered Raphael's guided tour offer. Older settings may omit this. */
  tour_offered?: boolean;
  /**
   * The apps Raphael may always operate on this PC (the 一律允許 answer of a question), by the
   * executable's file name in lower case (`excel.exe`) and the name to show (`Microsoft Excel`).
   * Settings written before the feature lack it: read it with `computerApps`. An app is taken off
   * it one at a time, with `device_computer_app_remove`, never with a whole list computed here.
   */
  computer_apps: { exe: string; name: string }[];
}

/** What commands.rs sends on the `main_events` channel (`MainEvent`). */
export type MainEvent =
  | { type: "CoreReady" }
  | { type: "SetupMissing"; missing: import("./missing").Missing }
  | { type: "DictationPasted"; text: string }
  | { type: "ConversationsChanged"; member_id: number }
  | { type: "QuotaChanged" }
  /** A subscription window is nine-tenths used: said once per window (quota-warning.ts); `resets_at` is unix seconds. */
  | { type: "QuotaWarning"; provider: "codex" | "claude" | "gemini"; period: import("./usage-analytics-types").CliAllowanceWindow["period"]; remaining_percent: number; resets_at?: number }
  | { type: "ActionModeChanged" }
  /** The owner refused Raphael the macOS Keychain: the window says so and offers to be asked again (keychain-refused.ts). */
  | { type: "KeychainRefused" }
  | { type: "Level"; value: number }
  | { type: "ModelProgress"; name: string; done: number; total: number }
  /** What an import of Team skills is doing, by the id the window gave it (skill-library.ts): `read` says skill `done` of `total`. */
  | { type: "SkillImportProgress"; import_id: string; step: "fetch" | "read" | "install"; done: number | null; total: number | null }
  /** An editor hides its text from UI Automation, so corrections in it cannot be learned. */
  | { type: "LearnLimited"; app: string; reason: string }
  /** A tray menu item asks for a page, and perhaps one thing to do there (tray-open.ts). */
  | { type: "TrayOpen"; page: TrayPage; action?: TrayAction }
  /** A turn of the conversations was written or completed, in the thread of `member_id` (0: Raphael's; none from an older shell). */
  | { type: "AgentTurn"; turn_id: number; member_id?: number }
  /** What a member is doing now, whichever conversation is open (`member.activity`). */
  | { type: "MemberActivity"; member_id: number; state: "idle" | "thinking" | "working" | "searching" | "computer" | "waiting" | "blocked" | "done" | "error"; label?: string }
  | { type: "RoomsChanged"; room_id: number }
  | { type: "RoutinesChanged"; member_id: number }
  | { type: "CalendarChanged" }
  | { type: "MembersChanged" }
  | { type: "ProvidersChanged" }
  | { type: "SettingsChanged" }
  | { type: "ConnectionsChanged" }
  | { type: "BrainsChanged" }
  | { type: "MemoryChanged"; member_id: number; space?: "own" | "shared" }
  /** A background task moved on: a step, a start or an end. */
  | { type: "WorkerChanged"; task_id: number; state: string; running: boolean }
  /** A service is signed in to with a code typed at its own page: show the code, open the address. */
  | { type: "DeviceCode"; catalog_id: string; name: string; user_code: string; verification_uri: string; expires_in: number }
  | { type: "DeviceDone"; catalog_id: string }
  /** A connected app's account stopped working at Composio: said once, with a way to sign in again. */
  | { type: "ConnectionLost"; id: string; name: string }
  | { type: "ModelsFilled"; source: string; roles: string[] }
  | { type: "ModelMissing"; role: string }
  /** A key of Raphael went down or up (from the hook or from the window itself), whether or not the guide practises. */
  | { type: "Hotkey"; kind: HotkeyKind }
  /** A dictation (`agent` false) or a question to Raphael (`agent` true) moved on. */
  | { type: "Dictation"; phase: DictationPhase; agent: boolean; member_id?: number }
  /** Raphael asks a YES/NO question (the overlay shows it too): the 拉斐爾 page's card answers it as well. */
  | ({ type: "AgentQuestion" } & AgentQuestion)
  /** The question `id` was answered (here or on the overlay), ran out or was dropped. */
  | { type: "AgentQuestionClosed"; id: string }
  /** The microphone's loudness, 0 to 1, while a question to Raphael is recorded (never a dictation's). */
  | { type: "VoiceLevel"; value: number }
  /** A member template file was opened from the file manager: the window takes its text (`memberTemplatePending`) and shows the import review. */
  | { type: "TemplateFile" };

/** A YES/NO question of Raphael's that waits for its answer (`AgentQuestion`, `agent_question_open`). */
export interface AgentQuestion {
  conversation_id?: number;
  /** The thread that owns this confirmation, including when the page reopens mid-turn. */
  member_id?: number;
  id: string;
  /** 問, or its word in the language of the window. */
  prefix: string;
  text: string;
  /** `T2` is answered by a click; `T3`, which cannot be undone, by a YES that is held first. */
  tier: "T2" | "T3";
  /** How long the question waits for an answer in all, in ms. */
  timeout_ms: number;
  /** The words of the two plain answers, in the language of the window; the page has its own 是 and 否 when they are absent. */
  yes?: string;
  no?: string;
  /**
   * The label of a third answer, 「一律允許」 (YES, and keep allowing): only the question about letting
   * Raphael operate an app has it. Such a question is always T2.
   */
  always?: string;
  /** Structured member drafts for `team_admin_batch` confirmations. */
  drafts?: MemberDraft[];
  /** Proposed group drafts for `team_admin_batch` confirmations. */
  groups?: GroupDraft[];
}

// ---------- members (members.*, groups.*, routines.*) ----------

/** One proposed member create/update in an inline team-admin confirmation. */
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
}

/** One proposed group create/rename in an inline team-admin confirmation. */
export interface GroupDraft {
  id: string;
  name: string;
  group_id?: number | null;
}

/**
 * A member as `members.list` lists it: Raphael first as member 0 (`raphael: true`, the app's guide and keeper, no slime
 * of the owner's list), then the slimes. `avatar_url` is a picture the page may show as it is (a `data:image/...` URL),
 * absent for a member with none; Raphael never has one, its look is the first blue slime. `unread`: a turn arrived while the owner was not reading its thread (until
 * `members.read`); `waiting`: a question waits for the owner there. `preview` is the last line of
 * its thread (the core cuts it to one line), `last_at` when it was said.
 */
export interface Member {
  /** Set on member 0 only: Raphael, who is not one of the owner's slimes. */
  raphael?: true;
  id: number;
  name: string;
  role: string;
  instructions: string;
  /** Character and speaking style; absent in older cached member lists. */
  personality?: string;
  blurb?: string;
  reply_style?: "full" | "conversational";
  notify?: boolean;
  ask_before_members?: boolean;
  /** Writes an email as a draft in the owner's chat for them to send, instead of sending it (on unless turned off). */
  draft_first?: boolean;
  pinned?: boolean;
  hidden?: boolean;
  /** `""`, `"preset:<stem>"` or `"file:<stored name>"`. */
  avatar: string;
  avatar_url?: string;
  /** What the picture is named by; the roster carries no picture, and `api.ts` fills `avatar_url` from `members.picture` (member-pictures.ts). Never on Raphael. */
  avatar_rev?: string;
  /** The cover of the member settings page: one of the window's patterns or the owner's picture; none is the dotted band. */
  /** A picture's `position` is how far down it is shown, in percent (50 when the owner never moved it). */
  cover?: { kind: "pattern"; id: string } | { kind: "image"; url: string; rev?: string; position?: number };
  /** Null: 未分組. */
  group_id: number | null;
  /** The chief capability is independent of the member's identity. */
  chief?: boolean;
  /** "" inherits the global answer brain. */
  model: string;
  /** The tool and plugin ids it may use; null is every one that is on (the core's default). */
  tools: string[] | null;
  position: number;
  /** When it was made, in ms. */
  created: number;
  unread: boolean;
  unread_from?: number | null;
  /** What the unseen news is: a message, a task or routine that ended well, or work that went wrong (null: none). */
  unread_kind?: "message" | "done" | "failed" | null;
  unread_threads?: { conversation_id: number | null; from: number | null; kind: NonNullable<Member["unread_kind"]> }[];
  main_conversation_id?: number | null;
  waiting: boolean;
  waiting_cards?: { id: string; conversation_id: number | null }[];
  activity?: string;
  activity_label?: string;
  preview: string;
  last_at: number | null;
}

/** A place a group's members look at for progress: a GitHub `owner/repo`, or a Notion page id or URL. */
export interface MemberSource {
  kind: "github" | "notion";
  ref: string;
}

/** A group of `members.list`. */
export interface MemberGroup {
  mention?: string;
  id: number;
  name: string;
  position: number;
  sources: MemberSource[];
}

/** `members.list` */
export interface MembersList {
  members: Member[];
  groups: MemberGroup[];
  team_context?: TeamContextSnapshot;
}

export interface TeamContextSnapshot {
  schema_version: number; revision: string; self_id: number; count: number;
  /** The chief slime's id, or null when there is no slime (never 0, Raphael). */
  primary_id: number | null; chief_id: number | null; inventory_state: string; room_member_ids: number[] | null;
  members: { id: number; name: string; role: string; blurb: string }[];
  /** The apps of the owner, as `integrations.inventory` lists them: the roster, the sidebar and the connections page read one inventory. */
  apps: InventoryApp[];
  /** The apps whose tools can be called now; null while the inventory is not complete. */
  connected: number | null;
}

/** Why an app is, or is not, one of the connected ones (`core/integrations/inventory.py`). */
export type AppState = "ready" | "duplicate" | "disabled" | "no_tools" | "needs_sign_in" | "needs_secret" | "error" | "unchecked" | "unknown";

/** One app of the owner's inventory: only its name, its state and how many of its tools can be called now. */
export interface InventoryApp { id: string; name: string; enabled: boolean; state: AppState; tools: number; connected: boolean; aliases?: string[]; plugin?: string; last_used_at?: number; logo?: string }

/** `integrations.inventory`: the owner's apps and how many are connected (`count` is null unless `state` is `complete`). */
export interface AppsInventory { state: "complete" | "partial" | "unknown"; count: number | null; apps: InventoryApp[] }

/** What `members.create` takes (`ui_language` names the language of the routine it may offer). */
export interface NewMember {
  template?: import("./member-templates").MemberTemplate;
  catalog_id?: string;
  name: string;
  /** It speaks first in its own conversation, asking what it is for. */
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
  ask_before_members?: boolean;
  draft_first?: boolean;
}

/**
 * What `members.update` may change, beside its `id`: the avatar only as `""` or `"preset:<stem>"`
 * (a picture of the PC goes by `members.set_avatar`).
 */
export type MemberPatch = Partial<Pick<Member, "name" | "role" | "personality" | "instructions" | "group_id" | "model" | "tools" | "avatar" | "position" | "blurb" | "reply_style" | "notify" | "ask_before_members" | "draft_first" | "pinned" | "hidden">> & {
  /** `pattern:<id>` chooses a pattern; null puts the dotted band back and forgets a picture. */
  cover?: string | null;
  /** Where a cover picture is shown, 0 (its top) to 100 (its bottom). */
  cover_position?: number;
};

/** The routine the core offers with a new member of a group with places to look (`members.create`, `routines.template`). */
export interface RoutineOffer {
  title: string;
  prompt: string;
  schedule: RoutineSchedule;
}

/** When a routine runs: at a time each day, on days of the week (0 is Sunday) at a time, or every 1 to 24 hours. */
export type RoutineSchedule = (
  | { kind: "once"; time: string }
  | { kind: "daily"; time: string }
  | { kind: "weekdays"; time: string }
  | { kind: "weekly"; days: number[]; time: string }
  | { kind: "monthly"; day: number; time: string }
  | { kind: "every"; hours?: number; minutes?: number; time?: string; from?: string; to?: string }
) & { start_date?: string; max_runs?: number; until?: string; timezone?: string };

export interface RoutineRun {
  id: number; routine_id: number; scheduled?: number | null; started: number | null; finished: number | null;
  status: string; turn_id: number | null; cost: number;
  reason?: string | null;
}
export interface Room {
  preview?: string; preview_member_id?: number | null; last_at?: number | null; unread?: boolean; unread_kind?: "message" | "done" | null; waiting?: boolean; pinned?: boolean; hidden?: boolean;
  id: number; name: string; group_id: number | null; created: number;
  is_team: number; member_ids: number[]; default_responder?: string;
  membership_state?: "ready" | "needs_adjustment";
  roles?: Record<string, string>;
}
export interface RoomMessage {
  /** Publication order. A reply takes its position when it replaces live progress. */
  arrival_id?: number;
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
  reply_reference?: { message_id: number; author_kind?: "owner" | "member"; author_member_id?: number | null; unavailable?: boolean } | null;
}

/** One sub-worker a member started: what it was asked, how it stands, the model it runs on and what it has used. */
export interface DelegateView {
  task_id: number; source_turn_id: number; member_id: number;
  /** The first words of its goal, and the goal up to 300 characters. The context the member wrote for it is never sent. */
  title: string; goal: string;
  state: "queued" | "running" | "waiting" | "done" | "failed" | "limit" | "cancelled" | "interrupted";
  reason: string | null;
  /** The model it runs on (a reference), and what the owner calls it: "Codex CLI", "gpt-6-sol". */
  model: string; model_name: string;
  model_calls: number; tool_calls: number; cost_usd: number;
  created_at_ms: number; started_at_ms: number | null; finished_at_ms: number | null;
  /** 1 while it waits for the owner's yes at the member's own card. */
  waiting_owner: number;
  /** What it says it did, once it is done (600 characters at most). */
  result: string;
}

export interface HandoffView {
  /** The last room message already stored when this hand-off was queued. */
  after_room_message_id?: number;
  started_at_ms?: number | null;
  finished_at_ms?: number | null;
  conversation_id?: number | null;
  waiting_owner?: number;
  /** Null for a quick question (`ask_member`), which has no task: `work_turn_id` is its record. */
  task_id: number | null; source_turn_id: number; work_turn_id: number; member_id: number;
  member_name: string; from_member_id: number; stage_id: string; mode: "work" | "consult";
  /** What the work is called: the first words of its request. `stage_id` is the member's key for the system and is never shown. */
  title?: string;
  state: string; reason: string | null; created_at_ms: number; ready_at_ms: number;
  dispatch_policy: "immediate"; result: string;
  /** What was sent to the colleague: a consultation's question. */
  request?: string;
  /** An artifact's `uri` is its path inside the task's workspace. */
  evidence: { id?: number; kind: string; digest: string; verdict: string; uri?: string; mime?: string }[];
}

export interface RoomExchange {
  active_turns?: { turn_id: number; member_id: number; round: number; seen_through: number; state: string }[];
  origin_message_id: number; room_id: number; state: "queued" | "running" | "done" | "stopped";
  turns_taken: number; hops: number; chime_ins: number; cost: number; stop_requested: number;
  routing?: { fallback?: string; model?: string };
  /** The latest exchange's intents and every blocked one of the room; `origin_message_id` names its exchange. */
  reply_intents?: { id: number; origin_message_id: number; source_message_id: number; recipient_id: number; recipient_name: string; state: string; reason: string }[];
}

export interface RoomDecision { id: number; member_id: number; text: string }

/** A routine of `routines.list`. Times are ms; null for never. */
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
  /** The latest run that ended did not work: `last_error` says why (the core writes it in the owner's words). */
  last_failed?: boolean;
  enabled: boolean;
  last_run: number | null;
  next_run: number | null;
}

export type HotkeyKind = "dictation_down" | "dictation_up" | "agent_down" | "agent_up" | "paste_last" | "tidy" | "cancel" | "cancel_key" | "cancel_reset";
export type DictationPhase = "listening" | "processing" | "pasted" | "cancelled" | "failed";

/** What `mic_access` answers: whether the privacy settings of Windows let desktop apps use the microphone. */
export interface MicAccess {
  allowed: boolean;
  /** The first switch that is off: the device, the person, or the one for desktop apps. */
  blocked_by: "system" | "user" | "desktop_apps" | null;
}

/** macOS's answer for this app's microphone (`microphone_permission`), read without asking. */
export type MicrophonePermission = "allowed" | "undecided" | "denied" | "restricted";

/** The pages the tray's menu can open. */
export type TrayPage = "agent" | "history" | "dictionary" | "settings";

/** What the tray asks the page to do once it is open: start adding a word to the dictionary. */
export type TrayAction = "add-word";

// ---------- what the pages share with main.ts ----------

export type PageId = "agent" | "dictation" | "history" | "dictionary" | "settings" | "automations";
export type MainPageId = Exclude<PageId, "settings" | "history" | "dictionary">;
export type DictationTab = "overview" | "history" | "dictionary";

/** The tabs of the settings panel. "memory" is no tab (R-MEM-10): it stays a name only so an old saved or linked pane opens 一般. */
export type SettingsPane = "general" | "memory" | "appearance" | "dictation" | "agent" | "tools" | "skills" | "safety" | "connections" | "messaging" | "models" | "usage" | "data" | "about";

/**
 * What the 拉斐爾 page is to put in its composer when it opens, ready to be sent or changed: the
 * 「試試看」 of a connected service (Settings › 連接) goes there with one of its example questions.
 */
export type AgentDraft = `draft:${string}`;
export type CalendarDate = `${number}-${number}-${number}`;
export type CalendarEventFocus = `calendar:${CalendarDate}:${string}`;
/** Calendar on that day, with the form of a new event open. */
export type CalendarCreate = `calendar-new:${CalendarDate}`;
/** Calendar on the week of that day, its usual view. */
export type CalendarWeek = `calendar-week:${CalendarDate}`;
export type PageArgument = "computer" | "raphael" | SettingsPane | AgentDraft | CalendarDate | CalendarEventFocus | CalendarCreate | CalendarWeek | `repair:${string}:${string}` | `member-settings:${number}` | `skill:${number}`;

/** One of the five pages of the main window. */
export interface Page {
  readonly id: PageId;
  readonly el: HTMLElement;
  /**
   * The page comes on screen (or the window comes back): load what it shows. The settings open at
   * the tab given; the 拉斐爾 page may be given a draft for its composer.
   */
  show(arg?: PageArgument): void | Promise<void>;
  /** The page goes off screen (or the window goes away): stop what runs for it. */
  hide(): void;
}

/** What main.ts gives the pages. */
export interface AppContext {
  /**
   * Goes to a page. The settings panel opens at `arg` if a tab is given (the key and the limit are in
   * "usage"); the 拉斐爾 page takes a draft for its composer (the settings close on the way).
   */
  go(page: PageId, arg?: PageArgument): void;
  /** Opens the history at one day, `YYYY-MM-DD`: its dictations only, with a way back to all of them. */
  showDay(date: string): void;
  /** The device settings as they are now. */
  device(): DeviceSettings;
  /** Reads the device settings from the app again; rejects if they cannot be read. */
  refreshDevice(): Promise<DeviceSettings>;
  /** Changes some device settings; rejects with the reason. */
  setDevice(patch: Partial<DeviceSettings>): Promise<DeviceSettings>;
  /** Hears the events of the core (microphone level, model download). Returns how to stop hearing. */
  onEvent(handler: (event: MainEvent) => void): () => void;
  /** Things that happen only after 10 seconds, with 「復原」. */
  undo: Undoable;
  /**
   * The dictation history or the conversation was emptied from Settings › 資料: the pages that
   * show it listen here and drop what they loaded.
   */
  cleared: Cleared;
  /** Closes the settings panel (it opens with `go("settings")`). */
  closeSettings(): void;
}

// ---------- connections (the plugins of the core and the store) ----------

/** A tool of a connected service. Every tool is on until the user turns it off; `kind` only groups it. */
export interface ConnectionTool {
  name: string;
  description: string;
  enabled: boolean;
  /** `write` changes something, `read` only looks; from the server's own word about it, else from its name. */
  kind: "write" | "read";
  /** The human name the server gives the tool, if it does. */
  title?: string | null;
  held?: boolean;
  card?: string;
  fingerprint?: string;
}

/** One connected service, as `toolsets.list` has it. Never a secret, only the names of them. */
export interface ConnectionGroup {
  /** Managed services share the installed list, but mutate through connectors.*. */
  source?: "composio" | "google";
  description?: string;
  logo?: string;
  /** The accounts a managed service is signed in with, by their status (`ACTIVE`, `EXPIRED`, ...): never an account's name or id. */
  accounts?: { id?: string; status: string; label?: string; display_name?: string; alias?: string; created_at?: number; newest?: boolean }[];
  disabled_tools?: string[];
  tools_state?: "loading" | "failed" | "ready";
  result_size_limit?: number;
  id: string;
  name: string;
  enabled: boolean;
  status: "disabled" | "error" | "unchecked" | "ready";
  /** The kind of the latest failure, one word; `auth` is a login that ran out. */
  error: string | null;
  /** `oauth` is signed in to with a login in the browser, `device` with a code typed at the service. */
  auth: "none" | "oauth" | "device";
  /** The entry of the store it was added from. */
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

/** The words of the window, in each language the user can choose. */
export type Words = Record<"zh-TW" | "en" | "ja", string> & Partial<Record<UiLocale, string>>;

/** What an app of the store asks of the owner before it can be added (`connectors/toolkits.py`). */
export type AppNeeds = "sign_in" | "key" | "own_app";

/** A service of the store (`integrations.catalog`). */
export interface StoreService {
  source?: "composio";
  logo?: string;
  /** What adding it asks of the owner: only a sign-in (the default), their own API key, or a developer app of their own. */
  needs?: AppNeeds;
  id: string;
  name: string;
  publisher: string;
  url: string;
  category: string;
  /** The mark in `service-icons.ts`, or null for a neutral plug. */
  icon: string | null;
  popular: boolean;
  summary: Words;
  about: Words;
  examples: Record<"zh-TW" | "en" | "ja", string[]> & Partial<Record<UiLocale, string[]>>;
  /** "none": a public server, added with no login. */
  auth?: "oauth" | "none" | "device";
  /** The id of the connected service it was added as; null when it is not added. */
  server_id: string | null;
}

/** What a login came to: the service, or the kind of what went wrong (`denied`, `cancelled`, `timeout`, ...). */
export type ConnectResult = { connected: true; server: { id: string } } | { connected: false; error: string };

/** One line of the record of calls: metadata only, never an argument or a result. */
export interface AuditEntry {
  id: number;
  at_ms: number;
  server: string;
  tool: string;
  approver: "auto" | "user" | "none";
  outcome: "ok" | "error" | "timeout" | "denied" | "expired" | "blocked" | "descriptor_accepted";
}

/** What the user typed to connect a server. The values of `env` and `headers` go to the vault of the core and nowhere else. */
export interface NewConnection {
  result_size_limit?: number;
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
/** Member-owned resources; command templates expand only in the core. */
export interface MemberSkill { set_id?: number; set_kind?: "skill" | "command"; plugin_version?: string; shared?: boolean; source_changed?: boolean | null; id: number; name: string; description: string; enabled: boolean; source: string; plugin?: string; slash_name?: string; provenance?: "learned" | "imported" | "owner"; revision?: string; learned_at?: string | null; updated_at?: string | null }
/** A Team skills package assigned to a member (members.skills.list `library`): its key, name and skill count. */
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
