import { startComposition } from "./test-support/composition";
import { t } from "./i18n";
// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
const state = vi.hoisted(() => ({
  agent_model: "@p:global",
  quick_model: "",
  quick_effort: "low",
  clis: [] as object[],
  favorites: [] as string[],
  fast_members: [] as number[],
  extra: [] as object[],
  empty: false,
  providers: undefined as object[] | undefined,
  model: (id: string, name: string, over: object = {}): object => ({
    input_per_mtok: null, output_per_mtok: null, per_minute: null, free: false, variable_price: false, context_length: null, created_at_ms: null,
    id, provider_id: "p", provider_name: "P", provider: "P", name, roles: { answer: { usable: true, reason: null } }, capabilities: {}, ...over,
  }),
}));
const api = vi.hoisted(() => ({
  core: vi.fn(async (method: string) => method === "providers.list" ? (state.providers ? { providers: state.providers } : undefined) : method === "chatgpt.status" ? undefined : method === "settings.get" ? { settings: { agent_model: state.agent_model, quick_model: state.quick_model, quick_effort: state.quick_effort, model_favorites: { answer: state.favorites }, fast_members: state.fast_members } } : method === "brains.cli" ? { clis: state.clis } : {
    llm: state.empty ? [] : [
      state.model("global", "Global", { reasoning_efforts: ["low", "high"], default_effort: "low" }),
      state.model("mine", "Mine"),
      state.model("wide", "Wide", { reasoning_efforts: ["low", "medium", "high", "xhigh", "max"], default_effort: "medium" }),
      ...state.extra,
    ], stt: [], replaced: [],
  }),
  settingsSet: vi.fn(async (key: string, value: string | number[]) => {
    Object.assign(state, { [key]: value });
    return { settings: { agent_model: state.agent_model, quick_model: state.quick_model, quick_effort: state.quick_effort, fast_members: state.fast_members } };
  }),
  membersUpdate: vi.fn(async () => ({})),
}));
vi.mock("./api", () => api);
import { createCliBrains } from "./cli-brains";
import { mountComposerBrain, type ComposerBrainHost } from "./composer-brain";
import { closeMenu } from "./ui";
import type { MainEvent, Member } from "./types";

const flush = async (): Promise<void> => { for (let i = 0; i < 12; i++) await Promise.resolve(); await new Promise(resolve => setTimeout(resolve, 0)); };
const CODEX = (models: object[]) => ({ id: "codex", name: "Codex", installed: true, logged_in: true, disconnected: false, available: true, login_command: [], models });
const RUNNABLE = { id: "cli:codex:gpt-6.1", name: "GPT-6.1", is_default: true, reasoning_efforts: ["low", "high"], default_effort: "low" };
const CHATGPT = () => state.model("gpt", "GPT", { provider_id: "chatgpt", provider_name: "ChatGPT", provider: "OpenAI" });
const q = <T extends HTMLElement>(selector: string): T | null => document.querySelector<T>(selector);

function mount(member: Member = { id: 0, name: "Raphael", model: "" } as Member, host: ComposerBrainHost = {}) {
  const slot = document.createElement("span"); document.body.append(slot);
  const events: ((event: MainEvent) => void)[] = [];
  const brain = mountComposerBrain(slot, () => member, { onEvent: handler => events.push(handler), ...host });
  const emit = (type: MainEvent["type"]): void => { for (const handler of events) handler({ type } as MainEvent); };
  return { slot, brain, emit, member, name: () => slot.querySelector(".mp-tname")!.textContent, open: () => slot.querySelector<HTMLElement>(".mp-trigger")!.click() };
}

const browse = (): void => { q(".cb-src")!.click(); };
const toModels = (source = "p"): void => { browse(); q(`[data-cb-source="${source}"]`)!.click(); };
const listed = (): string[] => [...document.querySelectorAll<HTMLElement>(".cb-list [data-model]")].map(row => row.dataset.model!);
const choose = (model: string): void => { q(`[data-model="${model}"]`)!.click(); };
const crowd = (count: number): void => { state.extra = Array.from({ length: count - 3 }, (_, i) => state.model(`n${i}`, `Newer ${i}`, { created_at_ms: 1_000 + i })); };

const slide = (index: number): void => { const range = q<HTMLInputElement>(".mc-range")!; range.value = String(index); range.dispatchEvent(new Event("input", { bubbles: true })); };
const release = (): void => { q(".mc-range")!.dispatchEvent(new Event("change", { bubbles: true })); };
const slideTo = (level: string): void => { slide(q<HTMLInputElement>(".mc-range")!.dataset.levels!.split(",").indexOf(level)); release(); };
const level = (slot: HTMLElement): string | null => slot.querySelector(".mp-ttext + .mp-tlevel")?.textContent ?? null;
const rested = (): string | undefined => q<HTMLInputElement>(".mc-range")!.dataset.levels!.split(",")[Number(q<HTMLInputElement>(".mc-range")!.value)];

async function opened(member?: Member, host?: ComposerBrainHost) {
  const view = mount(member, host);
  await flush();
  view.open();
  await flush();
  return view;
}

beforeEach(() => {
  closeMenu(); document.body.innerHTML = ""; vi.resetAllMocks();
  state.agent_model = "@p:global"; state.quick_model = ""; state.quick_effort = "low"; state.clis = []; state.favorites = []; state.fast_members = []; state.extra = []; state.empty = false; state.providers = undefined;
});

test.each([
  ["a provider's model", "@p:global", "P", "Global"],
  ["a CLI's model", "cli:codex:gpt-6.1", "Codex", "GPT-6.1"],
  ["a ChatGPT model", "@chatgpt:gpt", "ChatGPT", "GPT"],
])("the small card of %s has its provider's mark at the top left and the model in the middle", async (_kind, ref, source, model) => {
  state.clis = [CODEX([RUNNABLE])];
  state.extra = [CHATGPT()];
  state.agent_model = ref;
  await opened();
  expect(q(".cb-src")!.getAttribute("aria-label")).toBe(`更換供應商：${source}`);
  expect(q(".cb-pick-name span")!.textContent).toBe(model);
});

test("a ChatGPT model's card has no plan line and no usage button", async () => {
  state.extra = [CHATGPT()];
  state.agent_model = "@chatgpt:gpt";
  await opened();
  expect(q(".cb-src")!.getAttribute("aria-label")).toBe("更換供應商：ChatGPT");
  expect(q(".cb-pick-name span")!.textContent).toBe("GPT");
  expect(q(".cb-now")!.querySelectorAll("button")).toHaveLength(2);
  expect(q(".cb-menu")!.textContent).not.toContain("使用 ChatGPT 方案");
  expect(q(".cb-menu")!.textContent).not.toContain("管理用量");
});

test("the mark lists the connected providers, the one holding the chosen model checked, 新增供應商 under them, and a provider pressed shows its models", async () => {
  state.clis = [CODEX([RUNNABLE]), { ...CODEX([]), id: "gemini", name: "Gemini", available: false, installed: false }];
  await opened();
  browse();
  expect(q(".cb-head h3")!.textContent).toBe("供應商");
  expect([...document.querySelectorAll<HTMLElement>(".cb-source")].map(row => row.dataset.cbSource)).toEqual(["cli:codex", "p"]);
  expect(q('[data-cb-source="p"]')!.getAttribute("aria-pressed")).toBe("true");
  const add = q<HTMLElement>(".cb-add")!;
  expect(add.textContent).toBe("新增供應商");
  expect([add.dataset.missingRepair, add.dataset.missingResource]).toEqual(["models", "connect"]);
  q('[data-cb-source="cli:codex"]')!.click();
  expect(q(".cb-head h3 > span:last-child")!.textContent).toBe("Codex");
  expect(listed()).toEqual(["cli:codex:gpt-6.1"]);
  expect(api.settingsSet).not.toHaveBeenCalled();
});

test("with nothing connected the card says so and its one button leads to 新增供應商", async () => {
  state.empty = true;
  state.agent_model = "";
  await opened();
  expect(q(".cb-none")!.textContent).toContain("還沒有能回答的模型");
  const add = q<HTMLElement>(".cb-none .cb-add-first")!;
  expect([add.dataset.missingRepair, add.dataset.missingResource]).toEqual(["models", "connect"]);
  expect(q(".cb-now .mc-range")).toBeNull();
});

test("a provider that is not connected is never offered, and a choice whose provider is off stays shown and says so", async () => {
  state.extra = [state.model("openai/gpt-6-luna", "GPT-6 Luna", { provider_id: undefined, provider_name: undefined, provider: "OpenAI" })];
  state.providers = [{ id: "p", name: "P", kind: "openai", enabled: true, has_key: true, status: "ok", models: 3 }];
  await opened();
  browse();
  expect([...document.querySelectorAll<HTMLElement>(".cb-source")].map(row => row.dataset.cbSource)).toEqual(["p"]);
  closeMenu();
  state.agent_model = "openai/gpt-6-luna";
  const { open } = mount();
  await flush();
  open();
  await flush();
  expect(q(".cb-pick-name span")!.textContent).toBe("GPT-6 Luna");
  expect(q(".cb-pick small.is-off")!.textContent).toBe("OpenRouter 未連上");
  expect(q(".cb-src")!.getAttribute("aria-label")).toBe("供應商");
  expect(q(".cb-now .cb-effort")).toBeNull();
  expect(q(".cb-now .mc-depth")).toBeNull();
  expect(q(".cb-src .mono .logo-generic")).toBeNull();
  const connect = q<HTMLElement>(".cb-now .cb-connect")!;
  expect([connect.textContent, connect.dataset.missingRepair, connect.dataset.missingResource]).toEqual(["連線", "models", "openrouter"]);
  browse();
  expect([...document.querySelectorAll<HTMLElement>(".cb-source")].map(row => row.dataset.cbSource)).toEqual(["p"]);
  expect(q(".cb-source[aria-pressed=\"true\"]")).toBeNull();
});

test("in a source's own list the starred models come first, then the chosen one, then the rest, with no headings", async () => {
  state.favorites = ["@p:wide"];
  await opened();
  toModels();
  expect(listed()).toEqual(["@p:wide", "@p:global", "@p:mine"]);
  expect([...q(".cb-list")!.children].every(row => row.matches("[data-model]"))).toBe(true);
  expect(q(".cb-body")!.textContent).not.toContain("我的最愛");
  expect(q(".cb-body")!.textContent).not.toContain("所有模型");
});

test("nothing starred, no favourites row", async () => {
  await opened();
  browse();
  expect(q('[data-cb-source="favorites"]')).toBeNull();
  expect(q(".cb-menu")!.textContent).not.toContain("我的最愛");
});

test("the fill follows the thumb to every stop of the ruler", async () => {
  state.agent_model = "@p:wide";
  await opened();
  const track = q<HTMLElement>(".cb-now .mc-track")!;
  expect(track.getAttribute("style")).toContain("--p:0.25");
  for (const [index, fill] of [[0, "0"], [2, "0.5"], [3, "0.75"], [4, "1"]] as const) {
    slide(index);
    expect(track.style.getPropertyValue("--p")).toBe(fill);
  }
});

test("every model lays its depths on one ruler of five stops, dim where it has none", async () => {
  const { emit } = await opened();
  const ruler = () => ({ stops: q(".mc-stops")!.children.length, dots: q(".mc-dots")!.children.length, max: q(".mc-range")!.getAttribute("max") });
  const short = ruler();
  expect(q<HTMLInputElement>(".mc-range")!.dataset.levels).toBe("low,,high,,");
  expect(document.querySelectorAll('.mc-stops [data-effort=""]')).toHaveLength(3);
  state.agent_model = "@p:wide";
  emit("SettingsChanged");
  await flush();
  expect(q<HTMLInputElement>(".mc-range")!.dataset.levels).toBe("low,medium,high,xhigh,max");
  expect(document.querySelectorAll('.mc-stops [data-effort=""]')).toHaveLength(0);
  expect(ruler()).toEqual(short);
  expect(short).toEqual({ stops: 5, dots: 5, max: "4" });
});

test("the thumb never rests on a stop the model lacks, and the depth saved is where it rests", async () => {
  await opened();
  slide(1);
  expect(rested()).toBe("high");
  expect(q<HTMLElement>(".cb-now .mc-track")!.style.getPropertyValue("--p")).toBe("0.5");
  expect(q('[data-effort="high"]')!.getAttribute("data-on")).toBe("true");
  expect(q('[data-effort="low"]')!.getAttribute("data-on")).toBe("false");
  expect([...document.querySelectorAll('[data-effort=""]')].map(stop => stop.getAttribute("data-on"))).toEqual(["false", "false", "false"]);
  expect(api.settingsSet).not.toHaveBeenCalled();
  release();
  await flush();
  expect(api.settingsSet).toHaveBeenCalledExactlyOnceWith("agent_model", "@p:global?effort=high");
  slide(1);
  expect(rested()).toBe("low");
  release();
  await flush();
  expect(api.settingsSet).toHaveBeenLastCalledWith("agent_model", "@p:global?effort=low");
  slide(4);
  expect(rested()).toBe("high");
  expect(q<HTMLInputElement>(".mc-range")!.getAttribute("aria-valuetext")).toBe("高");
});

test("a model without depths shows the same ruler, still, and says it has none", async () => {
  state.agent_model = "@p:mine";
  await opened();
  const range = q<HTMLInputElement>(".mc-range")!;
  expect(range.disabled).toBe(true);
  expect(range.getAttribute("max")).toBe("4");
  expect(q(".cb-now")!.textContent).toContain("這個模型不分思考程度");
});

test("a model that is not read yet shows the ruler and does not say it has no depths", async () => {
  state.agent_model = "@p:unread";
  await opened();
  expect(q<HTMLInputElement>(".mc-range")!.disabled).toBe(true);
  expect(q(".cb-now .mc-range")).not.toBeNull();
  expect(q(".cb-now")!.textContent).not.toContain("這個模型不分思考程度");
});

test("the picker sits in its slot and follows the open conversation's member", async () => {
  const slot = document.createElement("span"); document.body.append(slot);
  let member = { id: 0, name: "Raphael", model: "" } as Member;
  const brain = mountComposerBrain(slot, () => member);
  await flush();
  expect(slot.querySelectorAll(".mp-trigger")).toHaveLength(1);
  expect(slot.querySelector(".mp-trigger")!.textContent).toContain("Global");
  member = { id: 3, name: "Ada", model: "@p:mine" } as Member;
  brain.draw();
  expect(slot.querySelectorAll(".mp-trigger")).toHaveLength(1);
  expect(slot.querySelector(".mp-trigger")!.textContent).toContain("Mine");
});

test("Settings know what the composer was told before their own first read, so they never show a bare model id", async () => {
  state.clis = [CODEX([RUNNABLE])];
  mount();
  await flush();
  const settings = createCliBrains({ visible: () => false, redraw: () => {} });
  expect(settings.view().clis).toEqual(state.clis);
});

test("a choice made in Settings reaches the button without a reopen", async () => {
  const { emit, name } = mount();
  await flush();
  expect(name()).toBe("Global");
  state.agent_model = "@p:mine";
  emit("SettingsChanged");
  await flush();
  expect(name()).toBe("Mine");
});

test("a CLI's models that arrive after the first read reach a menu already open, which never calls them absent", async () => {
  state.clis = [CODEX([])];
  const { emit } = await opened();
  toModels("cli:codex");
  expect(q(".cb-body")!.textContent).toContain("正在讀取模型");
  expect(q(".cb-body")!.textContent).not.toContain("尚無可用模型");
  state.clis = [CODEX([RUNNABLE])];
  emit("BrainsChanged");
  await flush();
  expect(q('[data-model="cli:codex:gpt-6.1"]')).not.toBeNull();
});

test("a CLI that stays silent is said to be so, with a way to try again", async () => {
  vi.useFakeTimers();
  try {
    state.clis = [CODEX([])];
    const { open } = mount();
    await vi.advanceTimersByTimeAsync(0);
    open();
    await vi.advanceTimersByTimeAsync(0);
    toModels("cli:codex");
    await vi.advanceTimersByTimeAsync(41_000);
    expect(q(".cb-body")!.textContent).toContain("讀不到模型");
    state.clis = [CODEX([RUNNABLE])];
    q('[data-cb-act="retry"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(q('[data-model="cli:codex:gpt-6.1"]')).not.toBeNull();
  } finally { vi.useRealTimers(); }
});

test("Raphael's choice is the global setting", async () => {
  const { name } = await opened();
  toModels();
  choose("@p:mine");
  await flush();
  expect(api.settingsSet).toHaveBeenCalledExactlyOnceWith("agent_model", "@p:mine");
  expect(api.membersUpdate).not.toHaveBeenCalled();
  expect(name()).toBe("Mine");
  expect(q(".cb-pick-name span")!.textContent).toBe("Mine");
});

test("a member's choice is its own: Raphael's model and Settings stay as they were", async () => {
  const { name, member } = await opened({ id: 3, name: "Ada", model: "@p:wide" } as Member);
  expect(name()).toBe("Wide");
  toModels();
  choose("@p:mine");
  await flush();
  expect(api.membersUpdate).toHaveBeenCalledExactlyOnceWith(3, { model: "@p:mine" });
  expect(api.settingsSet).not.toHaveBeenCalled();
  expect(member.model).toBe("@p:mine");
  expect(name()).toBe("Mine");
});

test("a member with no model yet shows what it answers on, and choosing gives it one", async () => {
  const { name, member } = await opened({ id: 3, name: "Ada", model: "" } as Member);
  expect(name()).toBe("Global");
  expect(q(".cb-menu")!.textContent).not.toContain("跟隨");
  toModels();
  choose("@p:mine");
  await flush();
  expect(api.membersUpdate).toHaveBeenCalledExactlyOnceWith(3, { model: "@p:mine" });
  expect(api.settingsSet).not.toHaveBeenCalled();
  expect(member.model).toBe("@p:mine");
  expect(name()).toBe("Mine");
});

test("Raphael's one conversation shows and writes the answer model; the quick model is Settings' alone", async () => {
  state.quick_model = "@p:wide";
  state.quick_effort = "high";
  const { name } = await opened();
  expect(name()).toBe("Global");
  toModels();
  choose("@p:mine");
  await flush();
  expect(api.settingsSet.mock.calls).toEqual([["agent_model", "@p:mine"]]);
  expect(name()).toBe("Mine");
  expect(state.quick_model).toBe("@p:wide");
});

test("whether an answer model is chosen is unknown until the settings are read, and tells the page when they are", async () => {
  state.agent_model = "";
  const changed = vi.fn();
  const view = mount(undefined, { changed });
  expect(view.brain.answerChosen()).toBeUndefined();
  await flush();
  expect(view.brain.answerChosen()).toBe(false);
  expect(changed).toHaveBeenCalled();
  state.agent_model = "@p:mine";
  view.emit("SettingsChanged"); await flush();
  expect(view.brain.answerChosen()).toBe(true);
});

test("a depth chosen in a member's conversation is written the way a model is", async () => {
  const { member, slot } = await opened({ id: 3, name: "Ada", model: "@p:wide" } as Member);
  slideTo("xhigh");
  await flush();
  expect(api.membersUpdate).toHaveBeenCalledExactlyOnceWith(3, { model: "@p:wide?effort=xhigh" });
  expect(api.settingsSet).not.toHaveBeenCalled();
  expect(member.model).toBe("@p:wide?effort=xhigh");
  expect(level(slot)).toBe("極高");
});

test("a depth is saved with its model, and the composer's model button says it at once after the model's name, before the chevron", async () => {
  const { slot } = await opened();
  expect(level(slot)).toBe("低");
  slide(2);
  expect(api.settingsSet).not.toHaveBeenCalled();
  release();
  await flush();
  expect(api.settingsSet).toHaveBeenCalledExactlyOnceWith("agent_model", "@p:global?effort=high");
  expect(level(slot)).toBe("高");
  expect([...slot.querySelector(".mp-ttext")!.children].map(child => child.className)).toEqual(["mp-tname", "mp-source"]);
  expect(slot.querySelector(".mp-tlevel")!.nextElementSibling!.matches(".i")).toBe(true);
  expect(slot.querySelector(".mp-trigger")!.getAttribute("aria-label")).toMatch(/Global.* · 高$/);
  expect(q('[data-effort="high"]')!.getAttribute("data-on")).toBe("true");
});

test.each([
  ["a provider's model", "@p:wide?effort=high", "高"],
  ["a CLI's model", "cli:codex:gpt-6.1", "低"],
  ["a ChatGPT model", "@chatgpt:gpt", "中"],
  ["a model with no levels", "@p:mine", null],
])("the composer's model button for %s is its name, then its level or nothing", async (_kind, ref, word) => {
  state.clis = [CODEX([RUNNABLE])];
  state.extra = [state.model("gpt", "GPT", { provider_id: "chatgpt", provider_name: "ChatGPT", provider: "OpenAI", reasoning_efforts: ["low", "medium", "high"], default_effort: "medium" })];
  state.agent_model = ref;
  const { slot } = mount();
  await flush();
  expect(level(slot)).toBe(word);
});

test("choosing a model with levels in place of one without them puts its level on the composer's model button at once", async () => {
  state.agent_model = "@p:mine";
  const { slot, name } = await opened();
  expect([name(), slot.querySelector(".mp-tlevel")]).toEqual(["Mine", null]);
  toModels();
  choose("@p:wide");
  await flush();
  expect([name(), level(slot)]).toEqual(["Wide", "中"]);
});

test("the level on the composer's model button is in the dimmer secondary colour and never shortens: only the model's name takes the ellipsis", () => {
  const css = readFileSync(join(__dirname, "agent.css"), "utf8");
  const said = (selector: string): string => css.split(/\r?\n/).filter(line => line.startsWith(`${selector} {`)).map(line => line.slice(selector.length)).join(" ");
  expect(said(".cmp-model .mp-tlevel")).toBe(" { flex: none; color: var(--text-3); white-space: nowrap; }");
  expect(said(".cmp-model .mp-ttext")).toMatch(/min-width: 0;.*overflow: hidden;/);
  expect(said(".cmp-model .mp-tname")).toMatch(/overflow: hidden;.*text-overflow: ellipsis;/);
  expect(said(".cmp-model .sel.mp-trigger")).toMatch(/color: var\(--text-2\);/);
  expect(said('.cmp-model .sel.mp-trigger[aria-expanded="true"]:not(:disabled)')).toBe(" { color: var(--text); }");
  expect(said('.cmp-model .sel.mp-trigger:is(:hover, [aria-expanded="true"]):not(:disabled) .mp-tlevel')).toBe(" { color: var(--text); }");
});

test("choosing a model keeps the depth when the new model offers it", async () => {
  state.agent_model = "@p:global?effort=high";
  await opened();
  toModels();
  choose("@p:wide");
  await flush();
  expect(api.settingsSet).toHaveBeenCalledExactlyOnceWith("agent_model", "@p:wide?effort=high");
  expect(q('[data-effort="high"]')!.getAttribute("data-on")).toBe("true");
});

test("choosing a model that lacks the depth takes the model's own default", async () => {
  state.agent_model = "@p:wide?effort=max";
  await opened();
  toModels();
  choose("@p:global");
  await flush();
  expect(api.settingsSet).toHaveBeenCalledExactlyOnceWith("agent_model", "@p:global?effort=low");
  expect(q('[data-effort="low"]')!.getAttribute("data-on")).toBe("true");
});

test("one view at a time: what is chosen, then a provider's models or the providers, each with a title and a way back", async () => {
  state.clis = [CODEX([RUNNABLE])];
  await opened();
  const showing = (): string => (q<HTMLElement>(".cb-now")!.hidden ? "" : "now") + (q<HTMLElement>(".cb-body")!.hidden ? "" : "list");
  expect(showing()).toBe("now");
  expect(q(".cb-source")).toBeNull();
  expect(q(".cb-now .mc-range")).not.toBeNull();
  q(".cb-pick")!.click();
  expect(showing()).toBe("list");
  expect(q(".cb-head h3 > span:last-child")!.textContent).toBe("P");
  expect(q(".cb-head .cb-back")).not.toBeNull();
  expect(listed()).toEqual(["@p:global", "@p:mine", "@p:wide"]);
  q(".cb-back")!.click();
  expect(showing()).toBe("now");
  browse();
  expect(showing()).toBe("list");
  q('[data-cb-source="cli:codex"]')!.click();
  expect(listed()).toEqual(["cli:codex:gpt-6.1"]);
  q(".cb-back")!.click();
  expect(q(".cb-source")).not.toBeNull();
  q(".cb-back")!.click();
  expect(showing()).toBe("now");
});

test("pressing the model lists the provider holding it, and that provider is the one checked", async () => {
  state.clis = [CODEX([RUNNABLE])];
  state.agent_model = "cli:codex:gpt-6.1";
  await opened();
  q(".cb-pick")!.click();
  expect(listed()).toEqual(["cli:codex:gpt-6.1"]);
  expect(q('[data-model="cli:codex:gpt-6.1"]')!.getAttribute("aria-checked")).toBe("true");
  q(".cb-back")!.click();
  browse();
  expect(q('[data-cb-source="cli:codex"]')!.getAttribute("aria-pressed")).toBe("true");
  expect(q('[data-cb-source="p"]')!.getAttribute("aria-pressed")).toBe("false");
});

test("choosing a model turns back to it, with its depth right there, and the menu stays", async () => {
  await opened();
  expect(q(".cb-now")!.textContent).toContain("Global");
  expect(q("[data-model]")).toBeNull();
  toModels();
  expect(q('[data-model="@p:global"]')!.getAttribute("aria-checked")).toBe("true");
  choose("@p:global");
  await flush();
  expect(q(".cb-menu")).not.toBeNull();
  expect(q<HTMLElement>(".cb-now")!.hidden).toBe(false);
  expect(q<HTMLElement>(".cb-body")!.hidden).toBe(true);
  expect(q(".cb-now .mc-range")).not.toBeNull();
});

test("a provider's models are all in one list that scrolls, with no fold", async () => {
  crowd(8);
  await opened();
  toModels();
  expect(listed()).toHaveLength(8);
  expect(q(".cb-all")).toBeNull();
});

test.each([3, 6])("a source of %i models never folds", async count => {
  crowd(count);
  await opened();
  toModels();
  expect(listed()).toHaveLength(count);
  expect(q(".cb-all")).toBeNull();
});

test.each<[number, boolean]>([[12, false], [13, true]])("a provider of %i models has a search box: %s", async (count, found) => {
  crowd(count);
  await opened();
  toModels();
  expect(q(".cb-search") !== null).toBe(found);
});

test("a search looks through all the models of the source", async () => {
  crowd(13);
  await opened();
  toModels();
  const search = q<HTMLInputElement>(".cb-search")!;
  search.value = "newer 0";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  expect(listed()).toEqual(["@p:n0"]);
});

test("the starred models and the chosen one come first, before the newest", async () => {
  crowd(10);
  state.favorites = ["@p:mine", "@p:wide"];
  await opened();
  toModels();
  expect(listed().slice(0, 5)).toEqual(["@p:mine", "@p:wide", "@p:global", "@p:n6", "@p:n5"]);
  expect(listed()).toHaveLength(10);
});

test("every starred model comes first however many there are", async () => {
  crowd(10);
  state.favorites = ["@p:n0", "@p:n1", "@p:n2", "@p:n3", "@p:n4", "@p:n5"];
  await opened();
  toModels();
  expect(listed().slice(0, 7)).toEqual(["@p:n0", "@p:n1", "@p:n2", "@p:n3", "@p:n4", "@p:n5", "@p:global"]);
  expect(q(".cb-all")).toBeNull();
});

test("another provider starts with no search", async () => {
  crowd(13);
  state.clis = [CODEX([RUNNABLE])];
  await opened();
  toModels();
  const search = q<HTMLInputElement>(".cb-search")!;
  search.value = "newer 0";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  expect(listed()).toEqual(["@p:n0"]);
  q(".cb-back")!.click();
  q('[data-cb-source="cli:codex"]')!.click();
  expect(listed()).toEqual(["cli:codex:gpt-6.1"]);
  expect(q(".cb-search")).toBeNull();
  q(".cb-back")!.click();
  q('[data-cb-source="p"]')!.click();
  expect(q<HTMLInputElement>(".cb-search")!.value).toBe("");
  expect(listed()).toHaveLength(13);
});

test("the model depth keeps the native range keys and focus", async () => {
  await opened();
  const range = q<HTMLInputElement>(".mc-range")!;
  range.focus();
  for (const key of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    range.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(range);
  }
});

test("a list that arrives while the owner drags the depth leaves the slider where it is", async () => {
  const { emit } = await opened();
  const range = q<HTMLInputElement>(".mc-range")!;
  emit("BrainsChanged");
  await flush();
  expect(q(".mc-range")).toBe(range);
});

const refusedAndClosed = (slot: HTMLElement): void => {
  expect(q("#app-popover")).toBeNull();
  expect(document.activeElement).toBe(slot.querySelector(".mp-trigger"));
  const toast = q(".toast:not([hidden])")!;
  expect(toast.textContent).toContain(t("missing.unknown"));
};

test("a save the core refuses closes the chooser, leaves what the core holds, and says so above the message box", async () => {
  api.settingsSet.mockRejectedValueOnce(new Error("refused"));
  const { slot, name, open } = await opened();
  toModels();
  choose("@p:mine");
  await flush();
  refusedAndClosed(slot);
  expect(name()).toBe("Global");
  open();
  await flush();
  toModels();
  expect(q('[data-model="@p:global"]')!.getAttribute("aria-checked")).toBe("true");
});

test.each([
  ["a member's model", () => api.membersUpdate.mockRejectedValueOnce(new Error("refused")), { id: 3, name: "M", model: "" } as Member, () => { toModels(); choose("@p:mine"); }],
  ["the fast switch", () => api.settingsSet.mockRejectedValueOnce(new Error("refused")), undefined, () => { q('[data-cb-act="fast"]')!.click(); }],
])("a refused change of %s closes the chooser too", async (_what, refuse, member, press) => {
  state.extra = [state.model("swift", "Swift", { fast: true })];
  state.agent_model = "@p:swift";
  const { slot } = await opened(member);
  refuse();
  press();
  await flush();
  refusedAndClosed(slot);
});

test("a refused depth restores the saved thumb, label and button", async () => {
  const { slot } = await opened();
  api.settingsSet.mockRejectedValueOnce(new Error("refused"));
  slideTo("high");
  expect(rested()).toBe("high");
  await flush();
  refusedAndClosed(slot);
  expect(level(slot)).toBe("低");
  slot.querySelector<HTMLElement>(".mp-trigger")!.click();
  await flush();
  expect(rested()).toBe("low");
  expect(q(".cb-effort")!.textContent).toBe("低");
  expect(level(slot)).toBe("低");
  expect(q(".mc-range")!.getAttribute("aria-valuetext")).toBe("低");
});

test("a second model choice waits for the first and keeps its result on refusal", async () => {
  const { name } = await opened();
  let finish!: () => void;
  api.settingsSet.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => { state.agent_model = "@p:mine"; resolve({ settings: state } as never); };
  })).mockRejectedValueOnce(new Error("refused"));
  toModels(); choose("@p:mine"); choose("@p:wide"); await flush();
  expect(api.settingsSet).toHaveBeenCalledOnce();
  finish(); await flush();
  expect(api.settingsSet).toHaveBeenCalledTimes(2);
  expect(name()).toBe("Mine");
  expect(q("#app-popover")).toBeNull();
});

test("a choice made before the one before it is saved builds on it", async () => {
  state.clis = [CODEX([RUNNABLE])];
  const { slot } = await opened();
  let finish!: () => void;
  api.settingsSet.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => { state.agent_model = "@p:global?effort=high"; resolve({ settings: state } as never); };
  }));
  slideTo("high");
  expect(level(slot)).toBe("高");
  toModels("cli:codex"); choose("cli:codex:gpt-6.1"); await flush();
  finish(); await flush();
  expect(api.settingsSet.mock.calls.map(call => call[1])).toEqual(["@p:global?effort=high", "cli:codex:gpt-6.1?effort=high"]);
});

test("a refused choice takes back what was built on it and the menu shows what is stored", async () => {
  state.clis = [CODEX([RUNNABLE])];
  const { slot, name, open } = await opened();
  let refuse!: () => void;
  api.settingsSet.mockImplementationOnce(() => new Promise((_resolve, reject) => { refuse = () => reject(new Error("refused")); }));
  slideTo("high");
  toModels("cli:codex"); choose("cli:codex:gpt-6.1"); await flush();
  refuse(); await flush();
  expect(api.settingsSet).toHaveBeenCalledOnce();
  expect([name(), level(slot)]).toEqual(["Global", "低"]);
  open(); await flush();
  slideTo("high"); await flush();
  expect(api.settingsSet).toHaveBeenLastCalledWith("agent_model", "@p:global?effort=high");
});

test("the persistent switch pressed twice before the first answer switches off again", async () => {
  state.clis = [CODEX([{ ...RUNNABLE, persistent: true }])];
  state.agent_model = "cli:codex:gpt-6.1";
  await opened();
  api.settingsSet.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve({ settings: state } as never), 5)));
  q(".cb-persist")!.click();
  expect(q(".cb-persist")!.getAttribute("aria-pressed")).toBe("true");
  q(".cb-persist")!.click();
  await new Promise(resolve => setTimeout(resolve, 10)); await flush();
  expect(api.settingsSet.mock.calls.map(call => call[1])).toEqual(["cli:codex:gpt-6.1?effort=persistent", "cli:codex:gpt-6.1?effort=low"]);
});

test("a read that began before a choice cannot put the old choice back", async () => {
  const { open, name } = mount();
  await flush();
  let finish: (value: never) => void = () => {};
  api.core.mockImplementationOnce(() => new Promise(resolve => { finish = resolve as (value: never) => void; }));
  open();
  await flush();
  toModels();
  q('[data-model="@p:mine"]')?.click();
  await flush();
  finish({ settings: { agent_model: "@p:global" } } as never);
  await flush();
  expect(name()).toBe("Mine");
});

test("the menu survives another window taking the focus for a moment, and closes when the owner has really left", async () => {
  vi.useFakeTimers();
  try {
    const { open } = mount();
    await vi.advanceTimersByTimeAsync(0);
    open();
    await vi.advanceTimersByTimeAsync(0);
    const focused = vi.spyOn(document, "hasFocus");
    focused.mockReturnValue(false);
    window.dispatchEvent(new Event("blur"));
    await vi.advanceTimersByTimeAsync(400);
    focused.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(400);
    expect(q(".cb-menu")).not.toBeNull();
    focused.mockReturnValue(false);
    window.dispatchEvent(new Event("blur"));
    await vi.advanceTimersByTimeAsync(800);
    expect(q(".cb-menu")).toBeNull();
    focused.mockRestore();
  } finally { vi.useRealTimers(); }
});

const FAST_CODEX = { id: "cli:codex:gpt-6.3", name: "GPT-6.3", reasoning_efforts: ["low", "high"], default_effort: "low", fast: true };
const FAST_CLAUDE = { id: "cli:claude:claude-opus-5-5", name: "Claude Opus 5.5", is_default: true, reasoning_efforts: ["low", "high"], default_effort: "high", fast: true };
const CLAUDE = (over: object = {}) => ({ id: "claude", name: "Claude Code", installed: true, logged_in: true, disconnected: false, available: true, login_command: [], models: [FAST_CLAUDE], ...over });

test("only a model whose CLI says it runs fast has the fast switch, at the card's top right and off", async () => {
  state.clis = [CODEX([RUNNABLE, FAST_CODEX])];
  state.agent_model = "cli:codex:gpt-6.1";
  await opened();
  expect(q(".cb-fast")).toBeNull();
  expect(q(".cb-now-top")!.lastElementChild!.matches(".cb-top-end")).toBe(true);
  closeMenu();
  state.agent_model = "cli:codex:gpt-6.3";
  await opened();
  const fast = q<HTMLButtonElement>(".cb-fast")!;
  expect(q(".cb-now-top")!.lastElementChild).toBe(fast);
  expect([fast.getAttribute("aria-pressed"), fast.getAttribute("aria-label"), fast.title]).toEqual(["false", "快速模式", `快速模式\n${t("chooser.fastPlan")}`]);
});

test("the fast switch is the member's own: it is kept with the member, says how its source bills it and sets the level slider flowing, the model button shows the model and its level but never the bolt, and a second press takes it all back", async () => {
  state.clis = [CODEX([RUNNABLE, FAST_CODEX])];
  state.fast_members = [7];
  const { slot } = await opened({ id: 3, name: "Ada", model: "cli:codex:gpt-6.3?effort=high" } as Member);
  expect(q(".cb-fast")!.getAttribute("aria-pressed")).toBe("false");
  expect([slot.querySelector(".cb-zap"), q(".cb-now")!.hasAttribute("data-fast")]).toEqual([null, false]);
  q(".cb-fast")!.click();
  await flush();
  expect(api.settingsSet).toHaveBeenCalledExactlyOnceWith("fast_members", [7, 3]);
  expect(api.membersUpdate).not.toHaveBeenCalled();
  expect(q(".cb-fast")!.getAttribute("aria-pressed")).toBe("true");
  expect(q<HTMLElement>(".cb-fast")!.title).toBe(`快速模式\n${t("chooser.fastPlan")}`);
  expect(q(".cb-now")!.textContent).not.toContain(t("chooser.fastPlan"));
  expect([level(slot), slot.querySelector(".cb-zap")]).toEqual(["高", null]);
  expect(q(".cb-now")!.hasAttribute("data-fast")).toBe(true);
  expect(q(".cb-now .mc-track")).not.toBeNull();
  q(".cb-fast")!.click();
  await flush();
  expect(api.settingsSet).toHaveBeenLastCalledWith("fast_members", [7]);
  expect([q(".cb-fast")!.getAttribute("aria-pressed"), slot.querySelector(".cb-zap"), q(".cb-now")!.hasAttribute("data-fast")]).toEqual(["false", null, false]);
});

test("a Claude Code model in fast mode says it is billed apart from the plan, and Raphael's own switch is kept the same way", async () => {
  state.clis = [CLAUDE()];
  state.agent_model = "cli:claude:claude-opus-5-5?effort=high";
  await opened();
  q(".cb-fast")!.click();
  await flush();
  expect(api.settingsSet).toHaveBeenCalledExactlyOnceWith("fast_members", [0]);
  expect(q<HTMLElement>(".cb-fast")!.title).toBe(`快速模式\n${t("chooser.fastBilled")}`);
  expect(q(".cb-now")!.textContent).not.toContain(t("chooser.fastBilled"));
});

test.each(["extra_usage_disabled", "unavailable"])("when the CLI reports that fast mode is off (%s), the switch stays on but dim with only its name, the card carries no notice of it, the conversation page is told why, and switching it off tells the page at once", async reason => {
  state.clis = [CLAUDE({ fast_off: reason })];
  state.agent_model = "cli:claude:claude-opus-5-5?effort=high";
  state.fast_members = [0];
  const changed = vi.fn();
  const { slot, brain } = await opened(undefined, { changed });
  const fast = q<HTMLElement>(".cb-fast")!;
  expect([fast.getAttribute("aria-pressed"), fast.matches(".is-off"), fast.title]).toEqual(["true", true, "快速模式"]);
  expect(q(".cb-now")!.textContent).not.toMatch(/usage credits|快速模式/);
  expect([slot.querySelector(".cb-zap"), q(".cb-now")!.hasAttribute("data-fast"), brain.fastOff()]).toEqual([null, false, reason]);
  changed.mockClear();
  fast.click();
  expect([brain.fastOff(), changed.mock.calls.length]).toEqual(["", 1]);
});

test("choosing another model tells the conversation page, so a notice about the old model's fast mode goes at once", async () => {
  state.clis = [CLAUDE({ fast_off: "extra_usage_disabled", models: [FAST_CLAUDE, { id: "cli:claude:claude-sonnet-5-5", name: "Claude Sonnet 5.5", reasoning_efforts: ["low"], default_effort: "low" }] })];
  state.agent_model = "cli:claude:claude-opus-5-5?effort=high";
  state.fast_members = [0];
  const changed = vi.fn();
  const { brain } = await opened(undefined, { changed });
  expect(brain.fastOff()).toBe("extra_usage_disabled");
  changed.mockClear();
  toModels("cli:claude"); choose("cli:claude:claude-sonnet-5-5"); await flush();
  expect([brain.fastOff(), changed.mock.calls.length > 0]).toEqual(["", true]);
});

test("a member whose model cannot run fast shows nothing of fast mode, even when it was switched on for another model", async () => {
  state.clis = [CODEX([RUNNABLE, FAST_CODEX])];
  state.fast_members = [3];
  const { slot } = await opened({ id: 3, name: "Ada", model: "cli:codex:gpt-6.1" } as Member);
  expect([q(".cb-fast"), slot.querySelector(".cb-zap"), q(".cb-now")!.hasAttribute("data-fast")]).toEqual([null, null, false]);
});

test("a late answer to an earlier press never switches a member back on", async () => {
  state.clis = [CODEX([RUNNABLE, FAST_CODEX])];
  const answers: ((value: { settings: object }) => void)[] = [];
  api.settingsSet.mockImplementation(() => new Promise(resolve => { answers.push(resolve as (value: { settings: object }) => void); }));
  await opened({ id: 3, name: "Ada", model: "cli:codex:gpt-6.3" } as Member);
  q(".cb-fast")!.click();
  q(".cb-fast")!.click();
  expect(api.settingsSet.mock.calls.map(call => call[1])).toEqual([[3], []]);
  answers[1]!({ settings: { fast_members: [] } });
  answers[0]!({ settings: { fast_members: [3] } });
  await flush();
  expect([q(".cb-fast")!.getAttribute("aria-pressed"), q(".cb-now")!.hasAttribute("data-fast")]).toEqual(["false", false]);
  q(".cb-fast")!.click();
  expect(api.settingsSet).toHaveBeenLastCalledWith("fast_members", [3]);
});

test("until the settings are read the card has no fast switch, so a press can never drop another member's", async () => {
  state.clis = [CODEX([RUNNABLE, FAST_CODEX])];
  state.fast_members = [7];
  const core = api.core.getMockImplementation()!;
  api.core.mockImplementation(async (method: string) => { if (method === "settings.get") throw new Error("not yet"); return core(method); });
  await opened({ id: 3, name: "Ada", model: "cli:codex:gpt-6.3" } as Member);
  expect(q(".cb-pick-name span")!.textContent).toBe("GPT-6.3");
  expect(q(".cb-fast")).toBeNull();
  api.core.mockImplementation(core);
});

test("the provider's mark, the bolt and the button that opens the model list take no shape under the pointer, the button's model name brightens under it, and a bolt that is switched on is filled in Raphael's colour", () => {
  const css = readFileSync(join(__dirname, "composer-brain.css"), "utf8");
  const said = (selector: string): string => css.split(/\r?\n/).filter(line => line.startsWith(`${selector} {`)).map(line => line.slice(selector.length)).join(" ");
  expect(said(".menu .cb-src, .menu .cb-fast, .menu .cb-persist")).toMatch(/background: transparent;/);
  expect(said(".menu .cb-src:hover, .menu .cb-fast:hover, .menu .cb-persist:hover")).toBe(" { background: transparent; }");
  expect(css).not.toMatch(/\.cb-(?:src|fast|persist)[^{]*\{[^}]*background: var\(/);
  expect(said('.menu .cb-fast[aria-pressed="true"] .i')).toMatch(/fill: currentColor;/);
  expect(said('.menu .cb-fast[aria-pressed="true"]:not(.is-off)')).toBe(" { color: var(--raphael-icon); }");
  expect(readFileSync(join(__dirname, "styles.css"), "utf8")).toMatch(/^\.sel \.i \{ color: var\(--text-2\); \}/m);
  expect(said(".menu .cb-pick:hover, .menu .cb-pick:focus-visible")).toBe(" { background: transparent; }");
  expect(said(".menu .cb-pick:hover .cb-pick-name")).toBe(" { color: var(--text); }");
  expect(css).not.toMatch(/\.cb-pick:focus-visible \.cb-pick-name/);
  expect(said(".cb-pick-name")).toMatch(/color: var\(--text-2\);/);
  expect(css).not.toMatch(/\.cmp-model \.cb-/);
});

test("while fast mode runs the slider's filled part wears Raphael's colour and a soft light drifts along it, never past the chosen level and absent for reduced motion", () => {
  const css = readFileSync(join(__dirname, "composer-brain.css"), "utf8");
  const filled = /^\.mc-track::before \{[^}]*width: calc\(([^;]*)\);/m.exec(readFileSync(join(__dirname, "model-picker.css"), "utf8"))![1]!;
  const fill = /^\.cb-now\[data-fast\] \.mc-track::before \{([^}]*)\}/m.exec(css)![1]!;
  expect(fill).toMatch(/z-index: -2;/);
  expect(fill).toMatch(/background: linear-gradient\(90deg, color-mix\(in srgb, var\(--raphael-color\) 30%, transparent\), color-mix\(in srgb, var\(--raphael-color\) 80%, transparent\)\);/);
  const flow = /^\.cb-now\[data-fast\] \.mc-track::after \{([^}]*)\}/m.exec(css)![1]!;
  expect(flow).toMatch(/z-index: -1;/);
  expect(flow).not.toMatch(/--raphael|border-radius/);
  expect(flow).toMatch(/background: radial-gradient\(closest-side, color-mix\(in srgb, var\(--on-tint-light\) 32%, transparent\), transparent\);/);
  expect(flow).toMatch(/animation: cb-fast-flow 1\.6s linear infinite;/);
  const share = Number(/width: calc\(\((.*)\) \* ([\d.]+)\);/.exec(flow)![2]);
  expect(/width: calc\(\((.*)\) \* [\d.]+\);/.exec(flow)![1]).toBe(`${filled} / 2`);
  const travel = Number(/@keyframes cb-fast-flow \{ 0% \{ transform: translateX\(0\); opacity: 0; \} 25%, 75% \{ opacity: 1; \} 100% \{ transform: translateX\((\d+)%\); opacity: 0; \} \}/.exec(css)![1]);
  expect(share * (1 + travel / 100)).toBeCloseTo(1);
  expect(css).toMatch(/^\.cb-now\[data-fast\] \.mc-track \{ isolation: isolate; \}/m);
  expect(css).toMatch(/^\.cb-now\[data-fast\] \.mc-track\[data-empty\]::after \{ display: none; \}/m);
  expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{ \.cb-now\[data-fast\] \.mc-track::after \{ display: none; \} \}/);
  expect(css).not.toMatch(/\.cb-now(?!\[data-fast\])[^{]*\.mc-track::after/);
});

const ASTRA = { id: "cli:codex:gpt-6.3-astra", name: "GPT-6.3 Astra", reasoning_efforts: ["low", "medium", "high", "xhigh", "max", "ultra"], default_effort: "medium", persistent: true };

test("a model whose CLI lists Ultra has it as the slider's last stop, above the highest level, and it is saved like any level, and other models keep the five stops", async () => {
  state.clis = [CODEX([RUNNABLE, ASTRA])];
  state.agent_model = "cli:codex:gpt-6.3-astra";
  const { slot } = await opened();
  expect(q<HTMLInputElement>(".mc-range")!.dataset.levels).toBe("low,medium,high,xhigh,max,ultra");
  slideTo("ultra");
  await flush();
  expect(api.settingsSet).toHaveBeenCalledExactlyOnceWith("agent_model", "cli:codex:gpt-6.3-astra?effort=ultra");
  expect([q(".cb-effort")!.textContent, level(slot), rested()]).toEqual(["Ultra", "Ultra", "ultra"]);
  closeMenu();
  document.body.innerHTML = "";
  state.agent_model = "cli:codex:gpt-6.1";
  await opened();
  expect(q<HTMLInputElement>(".mc-range")!.dataset.levels).toBe("low,,high,,");
});

test("only a model whose CLI lists the persistent mode has its switch, beside the level slider and off, and a stored persistent mode the model lacks is the model's own level", async () => {
  state.clis = [CODEX([RUNNABLE, ASTRA])];
  state.agent_model = "cli:codex:gpt-6.1?effort=persistent";
  const { slot } = await opened();
  expect([q(".cb-persist"), q(".cb-depth-row"), slot.querySelector(".cb-inf")]).toEqual([null, null, null]);
  expect(q(".cb-effort")!.textContent).toBe("低");
  closeMenu();
  document.body.innerHTML = "";
  state.agent_model = "cli:codex:gpt-6.3-astra";
  await opened();
  const press = q<HTMLButtonElement>(".cb-persist")!;
  expect(q(".cb-depth-row")!.lastElementChild).toBe(press);
  expect(q(".cb-depth-row .mc-track")).not.toBeNull();
  expect([press.getAttribute("aria-pressed"), press.getAttribute("aria-label"), press.title]).toEqual(["false", "持續模式", `持續模式\n${t("chooser.persistentNote")}`]);
  expect(q(".cb-now")!.textContent).not.toContain(t("chooser.persistentNote"));
});

test("the persistent switch is the member's level: switched on, the slider stands fixed with no thumb and the model button says the mode after the model's name, and a second press gives the model's own level back", async () => {
  state.clis = [CODEX([RUNNABLE, ASTRA])];
  const { slot, member } = await opened({ id: 3, name: "Ada", model: "cli:codex:gpt-6.3-astra?effort=high" } as Member);
  q(".cb-persist")!.click();
  await flush();
  expect(api.membersUpdate).toHaveBeenCalledExactlyOnceWith(3, { model: "cli:codex:gpt-6.3-astra?effort=persistent" });
  expect(api.settingsSet).not.toHaveBeenCalled();
  expect(member.model).toBe("cli:codex:gpt-6.3-astra?effort=persistent");
  expect([q(".cb-persist")!.getAttribute("aria-pressed"), q(".cb-effort")!.textContent, q(".cb-now")!.hasAttribute("data-persistent")]).toEqual(["true", "持續模式", true]);
  expect([q<HTMLInputElement>(".mc-range")!.disabled, q(".mc-track")!.hasAttribute("data-empty")]).toEqual([true, true]);
  expect(level(slot)).toBe("持續模式");
  q(".cb-persist")!.click();
  await flush();
  expect(api.membersUpdate).toHaveBeenLastCalledWith(3, { model: "cli:codex:gpt-6.3-astra?effort=medium" });
  expect([q(".cb-persist")!.getAttribute("aria-pressed"), slot.querySelector(".cb-inf"), q<HTMLInputElement>(".mc-range")!.disabled, rested(), q(".cb-now")!.hasAttribute("data-persistent"), level(slot)]).toEqual(["false", null, false, "medium", false, "中"]);
});

test("a member in the persistent mode with fast mode on has both marks on the card, so the glint drifts along the violet slider, and the model button says the mode but never the bolt", async () => {
  state.clis = [CODEX([RUNNABLE, { ...ASTRA, fast: true }])];
  state.fast_members = [3];
  const { slot } = await opened({ id: 3, name: "Ada", model: "cli:codex:gpt-6.3-astra?effort=persistent" } as Member);
  expect([q(".cb-now")!.hasAttribute("data-persistent"), q(".cb-now")!.hasAttribute("data-fast"), q(".mc-track")!.hasAttribute("data-empty")]).toEqual([true, true, true]);
  expect([level(slot), slot.querySelector(".cb-zap")]).toEqual(["持續模式", null]);
});

test("the persistent mode takes no shape under the pointer and turns violet when it is on: the switch, the card's title and a slider held full, along which the fast-mode glint drifts when fast mode is on too", () => {
  const css = readFileSync(join(__dirname, "composer-brain.css"), "utf8");
  const said = (selector: string): string => css.split(/\r?\n/).filter(line => line.startsWith(`${selector} {`)).map(line => line.slice(selector.length)).join(" ");
  expect(said(".menu .cb-src:hover, .menu .cb-fast:hover, .menu .cb-persist:hover")).toBe(" { background: transparent; }");
  expect(said('.menu .cb-persist[aria-pressed="true"]')).toBe(" { color: var(--persistent); }");
  expect(said(".cb-now[data-persistent] .cb-effort")).toBe(" { color: var(--persistent); }");
  expect(said(".cb-now[data-persistent] .mc-track[data-empty]::before")).toMatch(/display: block; width: 100%; background: linear-gradient\(90deg, color-mix\(in srgb, var\(--persistent\) 30%, transparent\), color-mix\(in srgb, var\(--persistent\) 85%, transparent\)\);/);
  expect(said(".cb-now[data-persistent] .mc-dots")).toBe(" { visibility: hidden; }");
  expect(said(".cb-now[data-persistent][data-fast] .mc-track[data-empty]::after")).toBe(" { display: block; width: calc((100% - var(--thumb-room) / 2) * 0.4); }");
  expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{ \.cb-now\[data-persistent\]\[data-fast\] \.mc-track\[data-empty\]::after \{ display: none; \} \}/);
  expect(css).not.toMatch(/\.cmp-model \.cb-/);
  const styles = readFileSync(join(__dirname, "styles.css"), "utf8");
  expect([...styles.matchAll(/^\s*--persistent: (#[0-9a-f]{6});$/gm)].map(match => match[1])).toEqual(["#6a3ad6", "#a98bff"]);
  expect(said(".cb-depth-row")).toMatch(/grid-template-columns: 32px minmax\(0, 1fr\) 32px;/);
});

test("an effort slider's dot is drawn inside a box that is whole device pixels at every page zoom, so all come out alike", () => {
  const css = readFileSync(join(__dirname, "model-picker.css"), "utf8");
  expect(css).toContain(".mc-dot { display: block; width: 20px; height: 20px; background: radial-gradient(circle, var(--mc-dot-ink, var(--on-tint-light)) 0 1.6px, transparent 2.4px); }");
  expect(css).toContain(".mc-dots { position: absolute; inset: 0 4px;");
});

test("the composer keeps an active model search when a refresh shrinks the list", async () => {
  crowd(13);
  const view = await opened();
  toModels();
  const search = q<HTMLInputElement>(".cb-search")!;
  const commit = startComposition(search, "newer 0");
  search.setSelectionRange(1, 4);
  crowd(12); view.emit("ProvidersChanged"); await flush();
  expect(q(".cb-search")).toBe(search);
  commit(); await flush();
  const again = q<HTMLInputElement>(".cb-search")!;
  expect(document.activeElement).toBe(again);
  expect([again.selectionStart, again.selectionEnd]).toEqual([1, 4]);
  expect(listed()).toEqual(["@p:n0"]);
});
