import { deferRepaint, searchOnCommit } from "./composition";
import { keepView } from "./repaint";
import * as api from "./api";
import { noticeHTML } from "./missing";
import "./model-picker.css";
import { getLocale, t } from "./i18n";
import { spinnerHTML } from "./loading";
import {
  type LocalView,
  deleteWords,
  faceTitle,
  localListHTML,
} from "./local-models";
import { formatPerMinute, formatPerMtok } from "./pricing";
import { modelMark, providerMark } from "./provider-marks";
import { genericMark } from "./service-mark";
import { CLIS, cliBilling, cliModels, cliStatus } from "./cli-brains";
import { knownClis } from "./brain-lists";
import type { CatalogModel, ChatGptStatus, CliBrain, CliBrainId, ModelCatalog, ModelRole, ModelProvider } from "./types";
import { btn, closeMenu, dotted, esc, ico, menuIsOpenFor, openMenu, patchHTML, row, sel, setSelection } from "./ui";
import { confirmDelete, openDialog, type Dialog } from "./member-dialogs";

export type PickerSort = "price" | "name" | "newest";

export interface PickerState {
  query: string;
  sort: PickerSort;
  provider: string;
  connection?: string;
}

export const DEFAULT_PICKER_STATE: PickerState = { query: "", sort: "price", provider: "", connection: "" };

export type PickerRole = ModelRole | "vision" | "image" | "video";

const KIND: Record<PickerRole, "llm" | "stt" | "image" | "video"> = { cleanup: "llm", answer: "llm", stt: "stt", vision: "llm", image: "image", video: "video" };

export const modelsFor = (catalog: ModelCatalog, role: PickerRole): CatalogModel[] => {
  const models = catalog[KIND[role]] ?? [];
  return models.some((m) => modelRef(m) !== m.id) ? models.map((m) => ({ ...m, id: modelRef(m) })) : models;
};

const modelRef = (model: CatalogModel): string => model.id.startsWith("cli:") || model.id.startsWith("@") || !model.provider_id || model.provider_id === "openrouter"
  ? model.id : `@${model.provider_id}:${model.id}`;
const connectionId = (model: CatalogModel): string => model.provider_id ?? (model.id.startsWith("@") ? model.id.slice(1).split(":", 1)[0] : "openrouter");
const connectionName = (model: CatalogModel): string => model.provider_name ?? (connectionId(model) === "openrouter" ? "OpenRouter" : connectionId(model));

export const refsOf = (model: CatalogModel): string[] => [modelRef(model), ...(model.aliases ?? []).map((alias) => `${connectionId(model)}:${alias}`)];

export const acceptsImages = (model: CatalogModel): boolean => model.input_modalities?.includes("image") ?? true;

export function fitFor(model: CatalogModel, role: PickerRole): { usable: boolean; reason: string | null } {
  if (role === "image" || role === "video") return { usable: true, reason: null };
  if (role === "vision") return acceptsImages(model) ? { usable: true, reason: null } : { usable: false, reason: "no_image_input" };
  const fit = model.roles[role];
  return { usable: fit?.usable === true, reason: fit?.reason ?? null };
}

export const planRef = (ref: string): boolean => ref.startsWith("cli:") || ref.startsWith("@chatgpt:");

export const onPlan = (model: CatalogModel): boolean => model.billing_source !== "api_key" && (planRef(model.id) || model.billing_source === "subscription");

export const usableFor = (model: CatalogModel, role: PickerRole): boolean => fitFor(model, role).usable;

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

const perMtok = (n: number | null): string => (n === null ? "?" : formatPerMtok(n));
const tokenPair = (m: CatalogModel): string => `${perMtok(m.input_per_mtok)} / ${perMtok(m.output_per_mtok)}`;
const hasTokenPrice = (m: CatalogModel): boolean => m.input_per_mtok !== null || m.output_per_mtok !== null;

export function priceText(model: CatalogModel, role: PickerRole): string {
  if (model.billing_source === "api_key") return t("providers.apiKey");
  if (onPlan(model)) return t("brains.subscription");
  if (role === "image" || role === "video") return mediaPrice(model);
  if (model.variable_price) return t("picker.varies");
  if (model.free) return t("picker.free");
  if (model.per_minute !== null) return t("pricing.003", { p0: formatPerMinute(model.per_minute) });
  if (!hasTokenPrice(model)) return t("pricing.001");
  return KIND[role] === "llm" ? tokenPair(model) : t("pricing.004", { p0: tokenPair(model) });
}

export function priceDescription(model: CatalogModel, role: PickerRole): string {
  if (onPlan(model)) return t("brains.subscription");
  if (role === "image" || role === "video") return mediaPrice(model);
  if (KIND[role] === "llm" && !model.variable_price && !model.free && hasTokenPrice(model)) {
    return t("pricing.002", { p0: perMtok(model.input_per_mtok), p1: perMtok(model.output_per_mtok) });
  }
  return priceText(model, role);
}

export function priceHTML(text: string, prose = false): string {
  return text.split(" · ").map((part, index) => `<span class="price-part${prose && !/\d/.test(part) ? " price-words" : ""}">${index ? "·\u00a0" : ""}${esc(part)}</span>`).join(" ");
}

function mediaPrice(model: CatalogModel): string {
  return [model.per_image == null ? "" : t("media.perImage", { p0: formatPerMtok(model.per_image) }),
    !model.per_request ? "" : t("media.perRequest", { p0: formatPerMtok(model.per_request) })].filter(Boolean).join(" · ");
}

export function formatContext(tokens: number): string {
  if (tokens >= 1_000_000) return `${Number((tokens / 1_000_000).toPrecision(3))}M`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K`;
  return String(tokens);
}

const REASONS = new Map<string, () => string>([
  ["no_structured_output", () => t("picker.reasonJson")],
  ["reasoning_required", () => t("picker.reasonReasoning")],
  ["no_reasoning_setting", () => t("picker.reasonReasoningSetting")],
  ["no_max_tokens", () => t("picker.reasonMaxTokens")],
  ["no_image_input", () => t("picker.reasonImages")],
]);

export const reasonText = (reason: string | null | undefined): string =>
  (reason ? REASONS.get(reason)?.() : undefined) ?? t("picker.reasonOther");

export interface PickerRow {
  model: CatalogModel;
  usable: boolean;
  favorite: boolean;
  lead?: boolean;
}

export interface PickerLead {
  id: string;
  name: string;
  source?: string;
}

function leadRow(lead: PickerLead): PickerRow {
  const model: CatalogModel = {
    id: lead.id, name: lead.name, provider: "", input_per_mtok: null, output_per_mtok: null, per_minute: null, free: false,
    variable_price: false, context_length: null, created_at_ms: null, capabilities: {}, roles: {},
  };
  return { model, usable: true, favorite: false, lead: true };
}

export const withFavorite = (favorites: readonly string[], id: string, on: boolean): string[] =>
  on ? (favorites.includes(id) ? [...favorites] : [...favorites, id]) : favorites.filter((f) => f !== id);

const squeeze = (text: string): string => text.replace(/[^\p{L}\p{N}]+/gu, "");

function matcher(query: string): (text: string) => boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return (text) => {
    const lower = text.toLowerCase();
    const packed = squeeze(lower);
    return words.every((word) => lower.includes(word) || (squeeze(word) !== "" && packed.includes(squeeze(word))));
  };
}

const searched = (model: CatalogModel): string => `${model.name} ${model.provider} ${model.provider_name ?? ""} ${model.id}`;

function priceKey(m: CatalogModel): [number, number, number] {
  if (m.variable_price) return [2, 0, 0];
  if (m.free) return [0, 0, 0];
  if (m.per_minute !== null) return [0, m.per_minute, 0];
  if (hasTokenPrice(m)) return [1, m.input_per_mtok ?? Infinity, m.output_per_mtok ?? Infinity];
  return [3, 0, 0];
}

const byName = (a: CatalogModel, b: CatalogModel): number =>
  collator.compare(a.name, b.name) || collator.compare(a.provider, b.provider) || collator.compare(a.id, b.id);

function byPrice(a: CatalogModel, b: CatalogModel): number {
  const x = priceKey(a);
  const y = priceKey(b);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || byName(a, b);
}

const byDate = (a: CatalogModel, b: CatalogModel): number =>
  (b.created_at_ms ?? -Infinity) - (a.created_at_ms ?? -Infinity) || byName(a, b);

const ORDERS: Record<PickerSort, (a: CatalogModel, b: CatalogModel) => number> = { price: byPrice, name: byName, newest: byDate };

export function pickerRows(models: CatalogModel[], role: PickerRole, state: PickerState, favorites: readonly string[] = []): PickerRow[] {
  const matches = matcher(state.query);
  const starred = new Set(favorites);
  const subscription = models.length > 0 && models.every((model) => connectionId(model).startsWith("cli:"));
  const rows = models
    .filter((model) => (!state.connection || connectionId(model) === state.connection) && (state.provider === "" || model.provider === state.provider) && matches(searched(model)))
    .sort(subscription ? () => 0 : ORDERS[state.sort])
    .map((model) => ({ model: { ...model, id: modelRef(model) }, usable: usableFor(model, role), favorite: refsOf(model).some((ref) => starred.has(ref)) }));
  const query = squeeze(state.query.trim().toLowerCase());
  const searching = state.query.trim() !== "";
  const rank = (model: CatalogModel): number => {
    const name = squeeze(model.name.toLowerCase());
    return name === query ? 0 : name.startsWith(query) ? 1 : 2;
  };
  return rows.sort((a, b) => {
    if (!state.connection && searching && query) {
      const relevance = rank(a.model) - rank(b.model);
      if (relevance) return relevance;
    }
    const ac = connectionId(a.model), bc = connectionId(b.model);
    if (ac !== bc) return ac === "openrouter" ? 1 : bc === "openrouter" ? -1 :
      collator.compare(connectionName(a.model), connectionName(b.model)) || collator.compare(ac, bc);
    return Number(b.favorite) - Number(a.favorite) || Number(b.usable) - Number(a.usable);
  });
}

export interface PickerChoice {
  value: string;
  label: string;
  detail?: string;
}

export const sortChoices = (): PickerChoice[] => [
  { value: "price", label: t("picker.sortPrice") },
  { value: "name", label: t("picker.sortName") },
  { value: "newest", label: t("picker.sortNewest") },
];

export function providerChoices(models: CatalogModel[]): PickerChoice[] {
  const counts = new Map<string, number>();
  for (const model of models) counts.set(model.provider, (counts.get(model.provider) ?? 0) + 1);
  const makers = [...counts.keys()].sort(collator.compare);
  return [
    { value: "", label: t("picker.allProviders"), detail: String(models.length) },
    ...makers.map((maker) => ({ value: maker, label: maker, detail: String(counts.get(maker)) })),
  ];
}

const PAGE = 10;

export function moveIndex(count: number, index: number, key: string): number | null {
  if (count === 0) return null;
  switch (key) {
    case "ArrowDown":
      return index < 0 ? 0 : (index + 1) % count;
    case "ArrowUp":
      return index < 0 ? count - 1 : (index - 1 + count) % count;
    case "PageDown":
      return Math.min(count - 1, Math.max(index, 0) + PAGE);
    case "PageUp":
      return Math.max(0, index - PAGE);
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

export class PickerList {
  state: PickerState;
  rows: PickerRow[] = [];
  active = -1;

  constructor(
    readonly role: PickerRole,
    private readonly models: CatalogModel[],
    public current: string,
    state: Partial<PickerState> = {},
    public favorites: readonly string[] = [],
    private readonly lead: PickerLead | null = null,
  ) {
    this.state = { ...DEFAULT_PICKER_STATE, ...state };
    this.refresh(current);
  }

  setFavorites(favorites: readonly string[]): void {
    this.favorites = favorites;
    this.refresh(this.activeId());
  }

  setQuery(query: string): void {
    this.state = { ...this.state, query };
    this.refresh(query.trim() === "" ? this.current : null);
  }

  setSort(sort: PickerSort): void {
    this.state = { ...this.state, sort };
    this.refresh(this.activeId());
  }

  setProvider(provider: string): void {
    this.state = { ...this.state, provider };
    this.refresh(this.activeId());
  }

  setConnection(connection: string): void {
    this.state = { ...this.state, connection, provider: "" };
    this.refresh(this.current);
  }

  providers(): PickerChoice[] {
    return providerChoices(this.models.filter((model) => !this.state.connection || connectionId(model) === this.state.connection));
  }

  activeId(): string | null {
    return this.rows[this.active]?.model.id ?? null;
  }

  move(key: string): boolean {
    const next = moveIndex(this.rows.length, this.active, key);
    if (next === null) return false;
    this.active = next;
    return true;
  }

  point(id: string): void {
    const at = this.rows.findIndex((row) => row.model.id === id);
    if (at >= 0) this.active = at;
  }

  chosen(): string | null {
    const row = this.rows[this.active];
    return row?.usable ? row.model.id : null;
  }

  modelCount(): number {
    return this.rows.filter((row) => !row.lead).length;
  }

  private refresh(keep: string | null): void {
    const models = pickerRows(this.models, this.role, this.state, this.favorites);
    const lead = this.lead && matcher(this.state.query)(this.lead.name) ? [leadRow(this.lead)] : [];
    this.rows = [...lead, ...models];
    const kept = keep === null ? -1 : this.rows.findIndex((row) => row.model.id === keep);
    this.active = kept >= 0 ? kept : this.rows.length > 0 ? 0 : -1;
  }
}


export function replacementNotices(catalog: ModelCatalog): string[] {
  const role = { cleanup: "picker.roleCleanup", answer: "picker.roleAnswer", stt: "picker.roleStt" } as const;
  return catalog.replaced.map((r) => {
    const fallback = modelsFor(catalog, r.role).find((m) => m.id === r.default);
    return t("picker.replaced", { p0: r.model, p1: t(role[r.role]), p2: fallback?.name ?? r.default });
  });
}


export interface ModelPickerOptions {
  role: PickerRole;
  current: string;
  catalog: ModelCatalog | null;
  providers?: readonly ModelProvider[];
  clis?: readonly CliBrain[];
  chatgpt?: ChatGptStatus | null;
  chatgptError?: string;
  loading?: boolean;
  label: string;
  key?: string;
  favorites?: readonly string[];
  showPrice?: boolean;
  disabled?: boolean;
  onChoose: (id: string) => void;
  onSources?: () => void;
  onCliAction?: (id: CliBrainId) => void;
  onChatgpt?: (action: "sign-in" | "cancel") => void;
  local?: LocalView;
  onUseLocal?: (name: string) => void;
  onCancelLocal?: () => void;
  onDeleteLocal?: (name: string) => void;
  onFavorite?: (id: string, on: boolean) => void;
  lead?: PickerLead;
  inheritFrom?: string;
  defaultEffort?: string;
  shipped?: string;
}

export type ModelPickerLook = Omit<ModelPickerOptions, "onChoose">;

export interface ModelPicker {
  progress(download: NonNullable<LocalView["download"]>): void;
  update(changes: Partial<ModelPickerLook>): void;
  open(query?: string): void;
  close(): void;
  readonly isOpen: boolean;
  readonly button: HTMLButtonElement;
}

export interface ChooserSource {
  id: string;
  name: string;
  kind: string;
  group: "subscriptions" | "api" | "local";
  models: CatalogModel[];
  cli?: CliBrain;
  account?: ChatGptStatus | null;
}

const baseRef = (ref: string): string => ref.split("?effort=")[0];
export const effortOf = (ref: string, models: readonly CatalogModel[]): string => ref.split("?effort=")[1] ??
  models.flatMap((model) => Object.entries(model.effort_models ?? {})).find(([, value]) => value === ref)?.[0] ?? "";

export function splitEffort(ref: string, models: readonly CatalogModel[]): { model: string; effort: string } {
  const base = baseRef(ref);
  return { model: models.find((m) => Object.values(m.effort_models ?? {}).includes(base))?.id ?? base, effort: effortOf(ref, models) };
}
const groupKeys = { subscriptions: "chooser.subscriptions", api: "chooser.api", local: "chooser.local" } as const;
const isLocal = (kind: string): boolean => ["ollama", "lmstudio", "lm_studio"].includes(kind);
const shortName = (id: string): string => {
  const raw = baseRef(id).replace(/^@[^:]+:/, "").replace(/^cli:[^:]+:/, "");
  return raw.slice(raw.lastIndexOf("/") + 1) || id;
};

export function pickerModelsFor(o: ModelPickerLook): CatalogModel[] { return pickerModels(o); }

function idWords(id: string): string {
  const parts = id.split(/[-_]/).filter(Boolean);
  const words: string[] = [];
  for (let k = 0; k < parts.length; k++) {
    const part = parts[k];
    if (/^\d{8}$/.test(part)) continue;
    if (/^\d{1,2}$/.test(part) && /^\d{1,2}$/.test(parts[k + 1] ?? "") && !/^\d+$/.test(parts[k - 1] ?? "")) {
      words.push(`${part}.${parts[++k]}`);
      continue;
    }
    words.push(/^(gpt|llm|ai|pdf|tts|stt)$/i.test(part) ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1));
  }
  return (/^GPT$/.test(words[0] ?? "") && /^\d/.test(words[1] ?? "") ? [`${words[0]}-${words[1]}`, ...words.slice(2)] : words).join(" ");
}

const modelWords = (name: string, ref: string): string =>
  /^[\w.]+(?:-[\w.]+)+$/.test(name) && (name.toLowerCase() === shortName(ref).toLowerCase() || /^gpt-\d/i.test(name)) ? idWords(name) : name;

export function modelDisplayName(catalog: ModelCatalog | null | undefined, ref: string, clis: readonly CliBrain[] = knownClis()): string {
  if (!ref) return "";
  const base = baseRef(ref);
  const listed = [...cliModels(clis, false), ...(catalog ? (["answer", "stt", "image", "video"] as const).flatMap((role) => modelsFor(catalog, role)) : [])];
  const model = listed.find((m) => refsOf(m).includes(base) || m.id === base);
  return model ? localName(model).name : idWords(shortName(ref));
}

const SUBSCRIPTION_NAME = /^(.+?) \(subscription\)$/i;
const localName = (model: CatalogModel): CatalogModel => {
  const hit = SUBSCRIPTION_NAME.exec(model.name);
  const name = hit ? `${hit[1]} ${t("brains.subscription")}` : modelWords(model.name, model.id);
  return name === model.name ? model : { ...model, name };
};

function pickerModels(o: ModelPickerLook): CatalogModel[] {
  const models = o.catalog ? modelsFor(o.catalog, o.role).filter((m) =>
    !m.id.startsWith("cli:") && (o.role !== "image" || connectionId(m) !== "chatgpt") &&
    o.providers?.find((p) => p.id === connectionId(m))?.enabled !== false).map(localName) : [];
  return [...models, ...(o.role === "answer" ? cliModels(o.clis ?? []).map(localName) : [])];
}

export function chooserSources(o: ModelPickerLook): ChooserSource[] {
  const models = pickerModels(o);
  const sources: ChooserSource[] = o.role === "answer" ? CLIS.map((known): ChooserSource => {
    const cli = o.clis?.find(c => c.id === known.id), id = `cli:${known.id}`;
    return { id, name: known.name, kind: known.mark, group: cli?.pay_per_use ? "api" : "subscriptions", cli,
      models: models.filter(m => connectionId(m) === id) };
  }) : [];
  const planModels = models.filter((m) => connectionId(m) === "chatgpt");
  if (o.role !== "image" && (o.chatgpt !== undefined || planModels.length)) sources.unshift({ id: "chatgpt", name: "ChatGPT", kind: "openai", group: "subscriptions", account: o.chatgpt, models: planModels });
  for (const provider of o.providers ?? []) {
    if (provider.enabled && provider.id !== "chatgpt") sources.push({ id: provider.id, name: provider.name, kind: provider.kind,
      group: isLocal(provider.kind) ? "local" : "api", models: models.filter((m) => connectionId(m) === provider.id) });
  }
  for (const model of models) {
    const id = connectionId(model);
    if (!sources.some((source) => source.id === id)) {
      const name = connectionName(model), kind = id === "openrouter" ? "openrouter" : name.toLowerCase();
      const group = isLocal(kind) ? "local" : models.filter((m) => connectionId(m) === id).every(onPlan) ? "subscriptions" : "api";
      sources.push({ id, name, kind, group, models: models.filter((m) => connectionId(m) === id) });
    }
  }
  if (o.local) sources.push({ id: "local-speech", name: t("chooser.localSpeech"), kind: "", group: "local", models: [] });
  return sources.filter((source) => source.id === "local-speech" || connectedTo(o, source.id) || ((source.group === "subscriptions" || source.cli) && holdsCurrent(o, source)));
}

export const holdsCurrent = (o: ModelPickerLook, source: ChooserSource): boolean => {
  const ref = baseRef(o.current);
  return !!ref && !o.local?.active && (connectionOfRef(ref) === source.id || source.models.some((model) => model.id === concreteCurrent(o, source.models)));
};

export const sourceConnected = (o: ModelPickerLook, source: ChooserSource): boolean => source.id === "local-speech" || connectedTo(o, source.id);

export function chooserPrice(model: CatalogModel, models: readonly CatalogModel[], role: PickerRole): string {
  if (onPlan(model) || model.billing_source === "api_key") return "";
  if (role === "image" || role === "video") return priceText(model, role);
  if (model.free || model.variable_price || model.per_minute !== null || hasTokenPrice(model)) return priceText(model, role);
  const raw = model.id.replace(/^@[^:]+:/, "");
  const maker = model.provider.toLowerCase();
  const priced = models.find((other) => connectionId(other) === "openrouter" &&
    other.provider.toLowerCase() === maker &&
    (other.id === raw || other.id === `${maker}/${raw}`) &&
    (hasTokenPrice(other) || other.per_minute !== null || other.free));
  return priced ? priceText(priced, role) : "";
}

export const concreteModel = (o: ModelPickerLook, models: CatalogModel[]): string => concreteCurrent(o, models);

function concreteCurrent(o: ModelPickerLook, models = pickerModels(o)): string {
  const ref = baseRef(o.current);
  return /^cli:[^:]+$/.test(ref) ? models.find((m) => connectionId(m) === ref && m.is_default)?.id ?? ref :
    models.find((m) => Object.values(m.effort_models ?? {}).includes(ref))?.id ?? models.find((m) => refsOf(m).includes(ref))?.id ?? ref;
}

const connectionOfRef = (ref: string): string =>
  ref.startsWith("@") ? ref.slice(1).split(":", 1)[0] : ref.startsWith("cli:") ? ref.split(":").slice(0, 2).join(":") : "openrouter";

function connectedTo(o: ModelPickerLook, id: string): boolean {
  if (id === "chatgpt") return !o.chatgpt || o.chatgpt.signed_in;
  if (id.startsWith("cli:")) {
    const cli = o.clis?.find((c) => c.id === id.slice(4));
    return !cli || (cli.installed && !cli.disconnected && cli.available);
  }
  const provider = o.providers?.find((p) => p.id === id);
  if (!provider) return !(id === "openrouter" && o.providers !== undefined);
  return (provider.enabled && (provider.has_key || provider.status === "ok" || isLocal(provider.kind)));
}

const unconnectedChoice = (o: ModelPickerLook): boolean => {
  const ref = baseRef(o.current);
  return o.shipped !== undefined && ref !== "" && ref === o.shipped && !o.local?.active && !connectedTo(o, connectionOfRef(ref));
};

export function modelPickerSelection(o: ModelPickerLook): { name: string; source: string; provider: string; model?: CatalogModel; off?: boolean; connection?: string } {
  const chosen = choiceOf(o);
  const ref = baseRef(o.current);
  if (!ref || o.local?.active || unconnectedChoice(o)) return chosen;
  const connection = connectionOfRef(chosen.model?.id ?? ref);
  const told = connection === "chatgpt" ? o.chatgpt !== undefined : connection.startsWith("cli:") ? o.clis !== undefined : o.providers !== undefined;
  if (!told || connectedTo(o, connection)) return chosen;
  return { ...chosen, source: t("chooser.off", { p0: connectionLabel(o, connection) }), off: true, connection };
}

function connectionLabel(o: ModelPickerLook, id: string): string {
  if (id === "chatgpt") return "ChatGPT";
  if (id.startsWith("cli:")) return CLIS.find((cli) => `cli:${cli.id}` === id)?.name ?? id.slice(4);
  return o.providers?.find((provider) => provider.id === id)?.name ?? (id === "openrouter" ? "OpenRouter" : id);
}

export function connectionSource(o: ModelPickerLook, id: string): ChooserSource {
  const kind = id === "chatgpt" ? "openai" : CLIS.find((cli) => `cli:${cli.id}` === id)?.mark ?? o.providers?.find((provider) => provider.id === id)?.kind ?? id;
  return { id, name: connectionLabel(o, id), kind, group: isLocal(kind) ? "local" : "api", models: [] };
}

function choiceOf(o: ModelPickerLook): { name: string; source: string; provider: string; model?: CatalogModel } {
  if (!baseRef(o.current) && !o.lead && !o.local?.active) return { name: t("media.unset"), source: "", provider: "" };
  if (unconnectedChoice(o)) return { name: t("media.unset"), source: "", provider: "" };
  const models = [...(o.catalog ? modelsFor(o.catalog, o.role).filter((m) => !m.id.startsWith("cli:")) : []), ...cliModels(o.clis ?? [], false)].map(localName);
  const inherited = baseRef(o.current) === o.lead?.id && o.inheritFrom;
  const ref = concreteCurrent(inherited ? { ...o, current: inherited } : o, models), model = models.find((m) => m.id === ref);
  const local = o.local?.active ? faceTitle(o.local) : null;
  const name = local ? local.split(" · ").slice(1).join(" · ") : o.lead?.id === ref ? o.lead.name : model?.name ?? shortName(ref);
  const cli = CLIS.find((c) => ref.startsWith(`cli:${c.id}`))?.name;
  const from = local ? t("picker.tabLocal") : model ? connectionName(model) : ref.startsWith("cli:") ?
    `${cli ?? ""} ${cliBilling(ref, o.clis)}` : o.lead?.id === ref ? o.lead.source ?? t("chooser.same") : "";
  const stale = !!ref && !!o.catalog && !o.loading && !model && !local && o.lead?.id !== ref;
  if (stale) return { name, source: t("missing.retired"), provider: cli ?? from, model };
  const source = inherited ? `${from} · ${t("services.sameAsAnswer")}` : from;
  return { name, source, provider: cli ?? (!model && ref.startsWith("@chatgpt:") ? "ChatGPT" : from), model: local ? undefined : model };
}

function buttonFace(o: ModelPickerLook): { inner: string; label: string } {
  const { name, source, model, off } = modelPickerSelection(o);
  return { inner: `${model ? modelMark(model) : ""}<span class="mp-ttext"><strong class="mp-tname">${esc(name)}</strong><span class="mp-source${off ? " is-off" : ""}">${esc(source)}</span></span>${ico("down")}`,
    label: `${o.label}: ${name}${source ? ` · ${source}` : ""}` };
}

export const buttonFaceHTML = buttonFace;

function buttonHTML(o: ModelPickerLook): string {
  const face = buttonFace(o);
  return `<button type="button" class="sel mp-trigger" aria-haspopup="dialog" aria-expanded="false" aria-label="${esc(face.label)}"` +
    `${o.key ? ` data-k="${esc(o.key)}"` : ""}${o.disabled ? " disabled" : ""}>${face.inner}</button>`;
}

export const modelPickerHTML = (o: ModelPickerLook): string => `<span class="mp-slot" data-model-picker="${o.role}">${buttonHTML(o)}</span>`;

function sourceHTML(o: ModelPickerLook): string {
  const { source, off } = modelPickerSelection(o);
  return `<span class="mp-from${off ? " is-off" : ""}">${esc(dotted(source))}</span>`;
}

export const modelRowHTML = (o: ModelPickerLook, price = "", { label = o.label, cls = "row-model", attrs = "" } = {}): string =>
  row(esc(label), `${sourceHTML(o)} ${price}`, modelPickerHTML(o), { cls, attrs });
const mounted = new WeakMap<HTMLElement, MountedPicker>();
let opened: MountedPicker | null = null;
export function mountModelPicker(container: HTMLElement, options: ModelPickerOptions): ModelPicker {
  const button = container.querySelector<HTMLElement>(".mp-trigger");
  const previous = button ? mounted.get(button) : undefined;
  if (previous) { previous.update(options); return previous; }
  return new MountedPicker(container, options);
}

const effortOrder: readonly string[] = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
export const orderedEfforts = (efforts: readonly string[]): string[] => {
  const rank = (effort: string): number => {
    const index = effortOrder.indexOf(effort);
    return index < 0 ? effortOrder.length : index;
  };
  return [...efforts].sort((a, b) => rank(a) - rank(b));
};

export const effortText = (effort: string): string => {
  const keys = { none: "chooser.none", minimal: "chooser.minimal", low: "chooser.low", medium: "chooser.medium", high: "chooser.high", xhigh: "chooser.xhigh", max: "chooser.max", ultra: "chooser.ultra", persistent: "chooser.persistent" } as const;
  return effort in keys ? t(keys[effort as keyof typeof keys]) : effort;
};

export const offersEffort = (model: CatalogModel | undefined, effort: string): boolean =>
  !!model && (effort === "persistent" ? !!model.persistent : !!model.reasoning_efforts?.includes(effort));

export const modelRefWith = (model: CatalogModel, effort: string): string =>
  model.effort_models?.[effort] ?? (effort ? `${model.id}?effort=${effort}` : model.id);

const stopPercent = (at: number, count: number): number => (count > 1 ? (at / (count - 1)) * 100 : 0);

const RULER: readonly string[] = ["low", "medium", "high", "xhigh", "max"];

function rulerOf(levels: readonly string[], value: string): string[] {
  const stops = [...RULER, ...(levels.includes("ultra") ? ["ultra"] : [])].map((stop) => (levels.includes(stop) ? stop : ""));
  const under = [value, "minimal"].find((level) => (level === "minimal" || level === "none") && levels.includes(level));
  if (under && (!stops[0] || under === value)) stops[0] = under;
  return stops;
}

export function effortSliderHTML(levels: readonly string[], value: string, known = true): string {
  const stops = rulerOf(levels, value), offered = stops.filter(Boolean);
  const at = Math.max(0, stops.indexOf(value && stops.includes(value) ? value : offered[0] ?? ""));
  const percent = stopPercent(at, stops.length);
  const note = known && !offered.length ? t("chooser.noDepth") : "";
  return `<div class="mc-depth"><span class="mc-depth-title">${esc(t("chooser.effort"))}</span>` +
    `<div class="mc-track"${offered.length ? "" : " data-empty"} style="--p:${percent / 100}"><span class="mc-spark" aria-hidden="true"><i></i><i></i></span><input type="range" class="mc-range" min="0" max="${stops.length - 1}" step="1" value="${at}"${offered.length < 2 ? " disabled" : ""} aria-label="${esc(t("chooser.effort"))}" aria-valuetext="${esc(note || effortText(stops[at] ?? ""))}" data-levels="${esc(stops.join(","))}" data-at="${at}" style="--at:${percent}%">` +
    `<span class="mc-dots" aria-hidden="true">${stops.map((level, index) => `<i class="mc-dot" data-dot="${esc(level)}" data-on="${!!level && index === at}"></i>`).join("")}</span></div>` +
    `<div class="mc-stops" aria-hidden="true">${offered.length ? stops.map((level, index) => `<span class="mc-stop" data-effort="${esc(level)}" data-on="${!!level && index === at}">${esc(effortText(level || (RULER[index] ?? "")))}</span>`).join("") : note ? `<span class="mc-stop" data-on="true">${esc(note)}</span>` : ""}</div></div>`;
}

function restingStop(levels: readonly string[], to: number, from: number): number {
  const offered = levels.flatMap((level, index) => (level ? [index] : []));
  const up = offered.find((index) => index >= to), down = offered.filter((index) => index <= to).pop();
  return (to >= from ? up ?? down : down ?? up) ?? from;
}

export function moveEffortSlider(range: HTMLInputElement): string {
  const levels = (range.dataset.levels ?? "").split(",");
  const at = restingStop(levels, Number(range.value), Number(range.dataset.at ?? 0)), level = levels[at] ?? "";
  range.value = String(at);
  range.dataset.at = String(at);
  range.style.setProperty("--at", `${stopPercent(at, levels.length)}%`);
  range.parentElement?.style.setProperty("--p", String(stopPercent(at, levels.length) / 100));
  range.setAttribute("aria-valuetext", effortText(level));
  for (const stop of range.closest(".mc-depth")?.querySelectorAll<HTMLElement>("[data-effort], [data-dot]") ?? []) stop.dataset.on = String(!!level && (stop.dataset.effort ?? stop.dataset.dot) === level);
  return level;
}

export const sourceMarkHTML = (source: ChooserSource): string => sourceMark(source);

const sourceMark = (source: ChooserSource): string =>
  providerMark(source.kind, true) || (source.id === "local-speech" || source.group === "local" ? `<span class="mono md" aria-hidden="true">${ico("monitor")}</span>` : genericMark("md"));

const modelCount = (local: boolean, n: number): string => local
  ? t(n === 1 ? "chooser.localCountOne" : "chooser.localCount", { n })
  : t(n === 1 ? "chooser.modelCountOne" : "chooser.modelCount", { n });

export function sourceStatus(source: ChooserSource, o: ModelPickerLook): string {
  if (source.id === "chatgpt" && source.account !== undefined) {
    if (source.account?.signing_in) return t("brains.chatgptWaiting");
    if (!source.account?.signed_in) return t("brains.signedOut");
    if (source.account.plan_scope_granted === false) return t("brains.chatgptNoPlanShort");
    return t("brains.ready");
  }
  return source.id.startsWith("cli:") ? !o.clis ? t("common.loading") : cliStatus(source.cli) :
    modelCount(source.group === "local", source.id === "local-speech" && Array.isArray(o.local?.models) ? o.local.models.length : source.models.length);
}

export function listHTML(list: PickerList, selected = list.current, models: readonly CatalogModel[] = [], stars = false): string {
  return list.rows.map(({ model, usable, lead }) => {
    const chosen = model.id === selected;
    const descriptions = { "cli:claude:sonnet": "chooser.sonnet", "cli:claude:opus": "chooser.opus", "cli:claude:fable": "chooser.fable", "cli:claude:haiku": "chooser.haiku" } as const;
    const key = refsOf(model).map((ref) => descriptions[ref as keyof typeof descriptions]).find(Boolean);
    const starred = refsOf(model).some((ref) => list.favorites.includes(ref));
    const description = key ? t(key) : getLocale() === "en" ? model.description : "";
    const media = list.role === "image" || list.role === "video";
    const sub = [description || [model.provider, model.context_length && !media ? formatContext(model.context_length) : ""].filter(Boolean).join(" · "),
      !usable ? reasonText(fitFor(model, list.role).reason) : ""].filter(Boolean).join(" · ");
    const price = lead ? "" : chooserPrice(model, models, list.role);
    return `<div class="mc-item" data-k="item:${esc(model.id)}"><button type="button" role="radio" class="mc-row mp-opt${lead ? " mp-lead" : ""}" aria-checked="${chosen}" data-model="${esc(model.id)}" data-id="${esc(model.id)}"${chosen ? ' data-current="true"' : ""}${!usable ? ' disabled aria-disabled="true"' : ""}>` +
      `<span class="mc-radio" aria-hidden="true"></span>${lead ? "" : modelMark(model)}<span class="mc-model"><span class="mc-model-line"><strong>${esc(model.name)}</strong></span>` +
      `<span class="mc-description">${esc(dotted(sub))}</span></span>${price ? `<span class="mc-price num">${priceHTML(price)}</span>` : ""}</button>` +
      (stars && !lead ? `<button type="button" class="mp-star" data-star="${esc(model.id)}" aria-pressed="${starred}" aria-label="${esc(t(starred ? "picker.favRemove" : "picker.favAdd", { p0: model.name }))}">${ico("star")}</button>` : "") + `</div>`;
  }).join("");
}

function keepChooser(dialog: HTMLElement) {
  return keepView(dialog, ["data-k", "data-source", "data-model", "data-star", "data-maker", "data-sort", "data-dlg"],
    [".mc-source-list", ".mc-scroll", ".mc-pane", ".mb-dlg-body"]);
}

class MountedPicker implements ModelPicker {
  readonly button: HTMLButtonElement;
  private o: ModelPickerOptions;
  private dialog: Dialog | null = null;
  private source = "";
  private draft = "";
  private effort = "";
  private query = "";
  private sort: PickerSort = "name";
  private maker = "";
  private localDraft: string | null = null;
  private held: { picker: MountedPicker } = { picker: this };

  constructor(container: HTMLElement, options: ModelPickerOptions) {
    this.o = { ...options };
    if (!container.querySelector(".mp-trigger")) container.innerHTML = buttonHTML(options);
    this.button = container.querySelector<HTMLButtonElement>(".mp-trigger")!;
    mounted.set(this.button, this);
    this.paintButton();
    this.button.addEventListener("click", (event) => { event.stopPropagation(); this.open(); });
    this.button.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); this.open(); }
    });
    if (opened && !opened.button.isConnected && opened.o.role === options.role && opened.o.key === options.key) this.takeOver(opened);
  }

  private takeOver(previous: MountedPicker): void {
    this.source = previous.source; this.draft = previous.draft; this.effort = previous.effort;
    this.query = previous.query; this.sort = previous.sort; this.maker = previous.maker; this.localDraft = previous.localDraft;
    this.dialog = previous.dialog; previous.dialog = null;
    this.held = previous.held; this.held.picker = this;
    opened = this;
    if (this.o.disabled) { this.close(); return; }
    this.paint(); this.paintButton();
  }

  get isOpen(): boolean { return this.dialog !== null; }
  progress(download: NonNullable<LocalView["download"]>): void {
    const local = this.o.local;
    if (local?.download?.name !== download.name) return;
    this.o.local = { ...local, download };
    const main = this.dialog?.el.querySelector<HTMLElement>(`.lm-main[data-name="${CSS.escape(download.name)}"]`);
    const model = Array.isArray(local.models) && local.models.find(item => item.name === download.name);
    if (!main || !model) return;
    const template = document.createElement("template");
    template.innerHTML = localListHTML({ ...this.o.local, models: [model] }, true);
    const next = template.content.querySelector(".lm-main")!;
    main.setAttribute("aria-label", next.getAttribute("aria-label")!);
    patchHTML(main, next.innerHTML);
  }
  update(changes: Partial<ModelPickerLook>): void {
    this.o = { ...this.o, ...changes, role: this.o.role }; this.paintButton();
    if (this.o.disabled) this.close(); else if (this.dialog) this.paint();
  }
  open(query = ""): void {
    if (this.o.disabled || this.dialog) return;
    const models = pickerModels(this.o);
    this.draft = unconnectedChoice(this.o) ? "" : concreteCurrent(this.o, models); this.effort = effortOf(this.o.current, models);
    this.localDraft = this.o.local?.active ?? null;
    const shown = this.inherits() ? this.effortModel()?.id ?? this.draft : this.draft;
    this.source = this.localDraft ? "local-speech" : models.find((m) => m.id === shown)?.provider_id ??
      (shown.startsWith("cli:") ? shown.split(":").slice(0, 2).join(":") : shown.startsWith("@") ? shown.slice(1).split(":")[0] : "openrouter");
    if (!this.sources().some((source) => source.id === this.source)) this.source = this.sources()[0]?.id ?? this.source;
    this.query = query; this.maker = ""; this.sort = "name";
    this.show();
  }
  close(): void { this.dialog?.close(); }
  private selectSource(source: string): void {
    this.source = source;
    this.query = ""; this.maker = "";
    this.dialog?.el.querySelectorAll<HTMLElement>(".mc-source").forEach(button => {
      button.setAttribute("aria-pressed", String(button.dataset.source === source));
    });
    this.paintPane();
  }

  private paintButton(): void {
    const face = buttonFace(this.o); this.button.innerHTML = face.inner;
    const source = this.button.closest(".row")?.querySelector(".mp-from");
    if (source) source.outerHTML = sourceHTML(this.o);
    this.button.setAttribute("aria-label", face.label); this.button.disabled = !!this.o.disabled;
    this.button.setAttribute("aria-expanded", String(this.isOpen));
  }
  private act(act: string): void {
    if (act === "use") this.use();
    if (act === "reload") void this.reload();
    if (act === "sources") { this.close(); this.o.onSources?.(); }
    if (act === "chatgpt") this.o.onChatgpt?.("sign-in");
    if (act === "chatgpt-cancel") this.o.onChatgpt?.("cancel");
    if (act === "login") {
      const id = this.source.slice(4) as CliBrainId;
      if (this.o.onCliAction) this.o.onCliAction(id);
    }
  }
  private show(): void {
    opened?.close();
    const held = this.held = { picker: this as MountedPicker };
    this.dialog = openDialog({ title: t("chooser.title"), cls: "model-chooser", body: "",
      actions: { secondary: `<span class="mc-selection"></span>${btn(esc(t("common.cancel")), "", ' data-dlg="close" data-k="model-cancel"')}`,
        primary: { label: esc(t("chooser.use")), attrs: ' data-dlg="use"' } },
      onAct: (act) => held.picker.act(act),
      navigationRestore: () => {
        const owner = held.picker, source = owner.source;
        return () => { if (owner.button.isConnected) { owner.open(); owner.selectSource(source); } };
      },
      onClose: () => {
        const owner = held.picker;
        owner.dialog = null; if (opened === owner) opened = null; owner.paintButton();
        if (owner.button.isConnected) owner.button.focus({ preventScroll: true });
      },
    });
    opened = this;
    this.dialog.el.querySelector(".mb-dlg-head h2")?.insertAdjacentHTML("afterend", `<span class="mc-slot">${esc(t("chooser.slot", { name: this.o.label }))}</span>`);
    this.dialog.el.addEventListener("click", (event) => held.picker.click(event));
    this.dialog.el.addEventListener("scroll", (event) => {
      const box = event.target as HTMLElement;
      box.toggleAttribute("data-under", box.scrollTop > 0);
    }, true);
    this.dialog.el.addEventListener("input", (event) => {
      const input = event.target as HTMLInputElement;
      if (input.matches(".mc-range")) { held.picker.effort = moveEffortSlider(input); held.picker.paintFooter(); }
    });
    const { el } = this.dialog;
    el.addEventListener("keydown", (event) => {
      const row = (event.target as HTMLElement).closest<HTMLButtonElement>(".mc-row, .lm-main");
      if (!row || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const rows = [...el.querySelectorAll<HTMLButtonElement>(".mc-row:not(:disabled), .lm-main:not(:disabled)")];
      const at = rows.indexOf(row), next = moveIndex(rows.length, at, event.key);
      if (next !== null) { rows[next]?.click(); el.querySelector<HTMLButtonElement>('.mc-row[aria-checked="true"], .lm-main[aria-checked="true"]')?.focus(); }
    });
    this.paint(); this.paintButton();
    this.dialog.el.querySelector<HTMLElement>('.mc-source[aria-pressed="true"]')?.scrollIntoView?.({ block: "nearest" });
    const selected = this.dialog.el.querySelector<HTMLElement>('.mc-row[aria-checked="true"], .lm-main[aria-checked="true"]');
    selected?.scrollIntoView?.({ block: "center" }); selected?.focus({ preventScroll: true });
  }
  private sources(): ChooserSource[] { return chooserSources(this.o); }
  private selectedSource(): ChooserSource | undefined { return this.sources().find((source) => source.id === this.source); }
  private paint = (): void => {
    if (!this.dialog || deferRepaint(this.paint, this.dialog.el)) return;
    const restore = keepChooser(this.dialog.el);
    const anchor = [...this.dialog.el.querySelectorAll<HTMLButtonElement>(".mc-tools .sel")].find(menuIsOpenFor);
    const filter = anchor?.hasAttribute("data-sort") ? "[data-sort]" : anchor ? "[data-maker]" : null;
    if (/^cli:[^:]+$/.test(this.draft)) this.draft = concreteCurrent({ ...this.o, current: this.draft });
    const sources = this.sources();
    if (!sources.some((source) => source.id === this.source)) {
      this.source = sources[0]?.id ?? "";
      this.query = ""; this.maker = "";
    }
    const saved = concreteCurrent(this.o), savedModel = pickerModels(this.o).find((m) => m.id === saved);
    const savedSource = savedModel ? connectionId(savedModel) : saved.startsWith("cli:") ? saved.split(":").slice(0, 2).join(":") : "";
    const rail = (["subscriptions", "api", "local"] as const).map((group) => {
      const items = sources.filter((source) => source.group === group);
      const note = group === "subscriptions" && this.o.role === "image" && this.o.chatgpt?.signed_in
        ? `<p class="mc-source-note">${esc(t("chooser.chatgptDrawingUnavailable"))}</p>` : "";
      return !items.length && !note ? "" : `<section><h3>${esc(t(groupKeys[group]))}</h3>` + items.map((source) => {
        const status = sourceStatus(source, this.o);
        return `<button type="button" class="btn mc-source" data-source="${esc(source.id)}" aria-pressed="${this.source === source.id}">${sourceMark(source)}<span><strong>${esc(source.name)}</strong><small>${esc(status)}</small></span>${source.id === (this.o.local?.active ? "local-speech" : savedSource) ? `<i class="mc-current" aria-hidden="true">${ico("check")}</i>` : ""}</button>`;
      }).join("") + note + `</section>`;
    }).join("");
    const inherit = this.o.lead ? `<button type="button" class="btn mc-inherit" data-model="${esc(this.o.lead.id)}" aria-pressed="${this.draft === this.o.lead.id}">${esc(this.o.lead.name)}<span class="mc-radio" aria-hidden="true"></span></button>` : "";
    const body = this.dialog.el.querySelector(".mb-dlg-body")!;
    if (!body.querySelector(".mc-layout")) body.innerHTML = '<div class="mc-layout"><aside class="mc-rail"></aside><div class="mc-pane"></div></div>';
    patchHTML(body.querySelector(".mc-rail")!, `${inherit}<div class="mc-source-list">${rail}</div>${btn(`${ico("plus")}${esc(t("chooser.sources"))}`, "mc-add", ' data-dlg="sources"')}`);
    this.paintPane();
    restore();
    for (const box of this.dialog.el.querySelectorAll(".mc-source-list, .mc-scroll")) box.toggleAttribute("data-under", box.scrollTop > 0);
    if (filter) {
      const button = this.dialog.el.querySelector<HTMLButtonElement>(filter);
      if (button) this.openFilter(button);
      else {
        closeMenu();
        this.dialog.el.querySelector<HTMLElement>('.mc-search, .mc-source[aria-pressed="true"]')?.focus({ preventScroll: true });
      }
    }
  };
  private makers(source: ChooserSource): PickerChoice[] {
    const makers = providerChoices(source.models);
    if (this.maker && !makers.some(item => item.value === this.maker)) makers.push({ value: this.maker, label: this.maker, detail: "0" });
    return makers;
  }
  private showTools(source: ChooserSource): boolean {
    return source.models.length > 12 || !!this.query || !!this.maker;
  }
  private paintPane(): void {
    const source = this.selectedSource(), pane = this.dialog?.el.querySelector(".mc-pane");
    if (!pane) return;
    if (!source) { pane.innerHTML = `<p class="mc-empty">${esc(t("chooser.empty"))}</p>`; this.paintFooter(); return; }
    const media = this.o.role === "image" || this.o.role === "video";
    const note = source.group === "subscriptions" ? "chooser.subscriptionNote" : source.group === "local" ? "chooser.localNote" : media ? "chooser.apiMediaNote" : "chooser.apiNote";
    const head = `<header class="mc-pane-head">${sourceMark(source)}<span><h3>${esc(source.name)}</h3><p>${esc(t(note))}</p></span></header>`;
    if (source.id === "chatgpt" && source.account !== undefined && (!source.account?.signed_in || source.account.plan_scope_granted === false || source.account.signing_in)) {
      const account = source.account;
      pane.innerHTML = head + (account?.signing_in
        ? `<div class="mc-empty" role="status"><p>${esc(t("brains.chatgptSigning"))}</p>${btn(esc(t("common.cancel")), "", ' data-dlg="chatgpt-cancel"')}</div>`
        : `<div class="mc-empty mc-signin"><p>${esc(t(account?.signed_in ? "brains.chatgptNoPlan" : "brains.chatgptNote"))}</p><p>${esc(t("brains.chatgptPrivate"))}</p>` +
          `${this.o.chatgptError ? `<p role="alert">${esc(this.o.chatgptError)}</p>` : ""}${btn(`${providerMark("openai")}${esc(t("brains.chatgptSignIn"))}`, "", ' data-dlg="chatgpt"')}</div>`);
      this.paintFooter(); return;
    }
    if (source.id.startsWith("cli:") && !source.cli?.available) {
      const info = source.cli?.pay_per_use || source.cli?.logged_in === null ? cliStatus(source.cli)
        : t(source.cli?.disconnected ? "brains.disconnected" : source.cli?.installed ? "chooser.loginNote" : "chooser.installNote");
      pane.innerHTML = head + `<div class="mc-empty"><p>${esc(info)}</p>${this.o.clis ? btn(esc(t(source.cli?.installed ? "brains.connect" : "brains.install")), "", ' data-dlg="login"') : esc(t("common.loading"))}</div>`;
      this.paintFooter(); return;
    }
    const previous = pane.querySelector(".mc-search");
    let tools = "";
    const field = `<label class="field search">${ico("search")}<input type="search" class="mc-search" data-k="model-search" autocomplete="off" spellcheck="false" aria-label="${esc(t("chooser.search"))}" placeholder="${esc(t("chooser.search"))}" value="${esc(this.query)}"></label>`;
    if (this.showTools(source)) {
      const makers = this.makers(source);
      const showMaker = makers.filter(choice => choice.value).length > 2 || this.maker;
      tools = `<div class="mc-tools" data-k="model-tools">${field}` +
        (source.group === "subscriptions" ? "" : sel(sortChoices(), this.sort, t("chooser.sort"), " data-sort")) +
        (showMaker ? sel(makers, this.maker, t("chooser.maker"), " data-maker") : "") + `</div>`;
    }
    const rows = pane.querySelector(".mc-list")?.innerHTML ?? "";
    patchHTML(pane, head + tools + `<div class="mc-scroll"><div class="mc-list" role="radiogroup" aria-label="${esc(t("chooser.title"))}">${rows}</div></div><div class="mc-effort"></div>`);
    const search = pane.querySelector<HTMLInputElement>(".mc-search");
    if (search && search.value !== this.query) search.value = this.query;
    const held = this.held;
    if (search && search !== previous) searchOnCommit(search, () => { held.picker.query = search.value; held.picker.paintRows(); });
    this.paintRows();
  }
  private paintRows(): void {
    const source = this.selectedSource(), listEl = this.dialog?.el.querySelector(".mc-list");
    if (!listEl || !source) { this.paintFooter(); return; }
    const restore = keepChooser(this.dialog!.el);
    if (source.id === "local-speech" && this.o.local) {
      listEl.innerHTML = localListHTML(this.o.local, true);
      listEl.querySelectorAll<HTMLElement>("[data-act]").forEach(row => {
        row.dataset.k = `${row.dataset.act}:${row.dataset.name ?? ""}`;
        if (row.dataset.act !== "use") return;
        const selected = row.dataset.name === this.localDraft;
        row.setAttribute("aria-current", String(selected)); row.setAttribute("aria-checked", String(selected));
      });
    } else {
      let html: string;
      const list = new PickerList(this.o.role, source.models, this.draft, { query: this.query, sort: this.sort, provider: this.maker }, this.o.favorites ?? []);
      const favorites = list.rows.filter((row) => row.favorite && !row.lead);
      if (favorites.length && favorites.length < list.rows.length && !this.query) {
        const all = list.rows; list.rows = favorites;
        const first = listHTML(list, this.draft, pickerModels(this.o), !!this.o.onFavorite);
        list.rows = all.filter((row) => !favorites.includes(row));
        html = `<h4>${esc(t("chooser.favorites"))}</h4>${first}<h4>${esc(t("chooser.all"))}</h4>${listHTML(list, this.draft, pickerModels(this.o), !!this.o.onFavorite)}`;
      } else html = listHTML(list, this.draft, pickerModels(this.o), !!this.o.onFavorite);
      const missing = (source.cli?.available || source.account?.signed_in) && !source.models.length;
      const loading = !missing && this.o.loading;
      if (!list.rows.length) html = `<p class="${loading ? "mc-empty" : "empty-card"}">${loading ? spinnerHTML() : esc(t(missing ? "missing.models" : source.models.length ? "conn.noMatch" : "chooser.empty"))}</p>`;
      patchHTML(listEl, html);
    }
    if (!source.models.length && (source.cli?.available || source.account?.signed_in)) {
      patchHTML(listEl, `<div class="empty-card mc-unread" role="status"><span>${esc(t("missing.models"))}</span>${btn(esc(t("page.retry")), "sm", ' data-dlg="reload"')}</div>` +
        (this.sources().some((each) => each.models.length) ? "" : noticeHTML("noModels", "models")));
    }
    const model = this.effortModel();
    const supported = model?.reasoning_efforts ?? [];
    const levels = this.inherits() || source.models.some((m) => m.id === model?.id) ? orderedEfforts(supported) : [];
    if (!offersEffort(model, this.effort)) this.effort = (this.o.defaultEffort && supported.includes(this.o.defaultEffort) ? this.o.defaultEffort : model?.default_effort) ?? supported[0] ?? "";
    const efforts = this.dialog!.el.querySelector(".mc-effort")!;
    efforts.innerHTML = levels.length && this.effort !== "persistent" ? effortSliderHTML(levels, this.effort) : "";
    efforts.querySelector("input")?.setAttribute("data-k", "model-effort");
    this.paintFooter();
    restore();
    const tools = this.dialog!.el.querySelector(".mc-tools");
    if (tools && !this.showTools(source)) {
      const focused = tools.contains(document.activeElement);
      tools.remove();
      if (focused) (listEl.querySelector<HTMLElement>('[aria-checked="true"]:not(:disabled)') ??
        listEl.querySelector<HTMLElement>("button:not(:disabled)") ??
        this.dialog!.el.querySelector<HTMLElement>('.mc-source[aria-pressed="true"]'))?.focus();
    }
  }
  private async reload(): Promise<void> {
    if (this.o.loading) return;
    const held = this.held;
    this.o = { ...this.o, loading: true }; this.paint();
    try {
      const [catalog, clis] = await Promise.all([api.modelsCatalog(), api.brainsCli(!!this.selectedSource()?.cli)]);
      held.picker.o = { ...held.picker.o, catalog, clis: clis.clis };
    } catch { }
    finally { held.picker.o = { ...held.picker.o, loading: false }; held.picker.paint(); }
  }
  private paintFooter(): void {
    if (!this.dialog) return;
    const source = this.selectedSource(), model = pickerModels(this.o).find((m) => m.id === this.draft);
    const local = source?.id === "local-speech";
    const localModel = Array.isArray(this.o.local?.models) ? this.o.local.models.find((m) => m.name === this.localDraft) : null;
    const lead = this.o.lead?.id === this.draft;
    const name = local ? localModel?.title : lead ? this.o.lead?.name : model?.name;
    const modelSource = local ? t("picker.tabLocal") : model ? connectionName(model) : "";
    const efforts = local ? [] : this.effortModel()?.reasoning_efforts ?? [];
    this.dialog.el.querySelector(".mc-selection")!.textContent = name ? [`${t("chooser.selection")}${name}`, dotted([modelSource, efforts.includes(this.effort) ? `${t("chooser.effort")} ${effortText(this.effort)}` : ""].filter(Boolean).join(" · "))].filter(Boolean).join("\n") : "";
    const available = model && usableFor(model, this.o.role);
    const use = this.dialog.el.querySelector<HTMLButtonElement>('[data-dlg="use"]')!;
    use.textContent = t(local && localModel && !localModel.ready ? "chooser.downloadUse" : "chooser.use");
    use.disabled = local ? !localModel || !!this.o.local?.download : !lead && !available;
  }
  private openFilter(dropdown: HTMLButtonElement): void {
    const sorting = dropdown.matches("[data-sort]");
    const source = this.selectedSource();
    const choices = sorting || !source ? sortChoices() : this.makers(source);
    const held = this.held;
    openMenu(dropdown, choices, sorting ? this.sort : this.maker, (value) => {
      if (sorting) held.picker.sort = value as PickerSort; else held.picker.maker = value;
      setSelection(dropdown, choices, value);
      held.picker.paintRows();
    });
  }
  private click(event: MouseEvent): void {
    const dropdown = (event.target as Element).closest<HTMLButtonElement>(".mc-tools .sel");
    if (dropdown) {
      this.openFilter(dropdown);
      return;
    }
    const target = (event.target as Element).closest<HTMLElement>("[data-source], [data-model], [data-act], [data-star]");
    if (!target || (target as HTMLButtonElement).disabled) return;
    if (target.dataset.source !== undefined) {
      this.selectSource(target.dataset.source);
      this.dialog?.el.querySelector<HTMLElement>('.mc-list .mc-row[aria-checked="true"]')?.scrollIntoView?.({ block: "center" });
    }
    if (target.dataset.model !== undefined) {
      this.draft = target.dataset.model; this.effort = "";
      this.dialog?.el.querySelector(".mc-inherit")?.setAttribute("aria-pressed", String(this.draft === this.o.lead?.id));
      this.paintRows();
    }
    if (target.dataset.star) {
      const id = target.dataset.star, held = refsOf(pickerModels(this.o).find((m) => m.id === id) ?? { id } as CatalogModel).filter((ref) => this.o.favorites?.includes(ref));
      for (const ref of held.length ? held : [id]) {
        this.o.favorites = withFavorite(this.o.favorites ?? [], ref, !held.length);
        this.o.onFavorite?.(ref, !held.length);
      }
      const focused = target === document.activeElement;
      this.paintRows();
      if (focused) document.activeElement?.scrollIntoView?.({ block: "nearest" });
    }
    const act = target.dataset.act, name = target.dataset.name;
    if (act === "use" && name) { this.localDraft = name; this.paintRows(); }
    if (act === "cancel") this.o.onCancelLocal?.();
    if (act === "local-delete" && name) {
      const local = this.o.local, model = Array.isArray(local?.models) ? local.models.find(item => item.name === name) : undefined;
      const held = this.held;
      if (local && model) void confirmDelete(model.title, { words: deleteWords(model, local) }).then(yes => { if (yes) held.picker.o.onDeleteLocal?.(name); });
    }
  }
  private use(): void {
    if (this.dialog?.el.querySelector<HTMLButtonElement>('[data-dlg="use"]')?.disabled) return;
    if (this.source === "local-speech" && this.localDraft) {
      const model = Array.isArray(this.o.local?.models) ? this.o.local.models.find((m) => m.name === this.localDraft) : null;
      if (model?.ready) this.close();
      this.o.onUseLocal?.(this.localDraft); return;
    }
    const model = pickerModels(this.o).find((m) => m.id === this.draft);
    const effort = offersEffort(this.effortModel(), this.effort) ? this.effort : "";
    const base = baseRef(this.o.current), alias = !!model && refsOf(model).slice(1).includes(base);
    const kept = alias ? base : this.draft;
    const ref = model?.effort_models?.[effort] ?? (effort ? `${kept}?effort=${effort}` : kept);
    const same = ref === this.o.current || (alias && effort === (effortOf(this.o.current, [model!]) || model?.default_effort || ""));
    this.close(); if (!same || this.o.local?.active) this.o.onChoose(ref);
  }
  private inherits(): boolean { return !!this.o.inheritFrom && this.draft === this.o.lead?.id; }
  private effortModel(): CatalogModel | undefined {
    if (this.o.role === "cleanup") return undefined;
    const id = this.inherits() ? concreteCurrent({ ...this.o, current: this.o.inheritFrom! }) : this.draft;
    return pickerModels(this.o).find((m) => m.id === id);
  }
}
