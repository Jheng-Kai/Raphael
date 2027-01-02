import { startComposition } from "./test-support/composition";
import { t } from "./i18n";
// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
const state = vi.hoisted(() => ({
  agent_model: "@p:global",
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
  brainsCli: vi.fn(async () => ({ clis: state.clis })),
  core: vi.fn(async (method: string) => method === "providers.list" ? (state.providers ? { providers: state.providers } : undefined) : method === "chatgpt.status" ? undefined : method === "settings.get" ? { settings: { agent_model: state.agent_model, model_favorites: { answer: state.favorites }, fast_members: state.fast_members } } : method === "brains.cli" ? { clis: state.clis } : {
    llm: state.empty ? [] : [
      state.model("global", "Global", { reasoning_efforts: ["low", "high"], default_effort: "low" }),
      state.model("mine", "Mine"),
      state.model("wide", "Wide", { reasoning_efforts: ["low", "medium", "high", "xhigh", "max"], default_effort: "medium" }),
      ...state.extra,
    ], stt: [], replaced: [],
  }),
  settingsSet: vi.fn(async (key: string, value: string | number[]) => {
    Object.assign(state, { [key]: value });
    return { settings: { agent_model: state.agent_model, fast_members: state.fast_members } };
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

const browse = (): void => { q(".cb-pick")!.click(); q(".cb-switch")!.click(); };
const press = (act: string): void => { q(`[data-cb-act="${act}"]`)!.click(); };
const switcher = (): string | null => q(".cb-switch")!.getAttribute("aria-label");
const showing = (): string => q<HTMLElement>(".cb-now")!.hidden ? q(".cb-body")!.dataset.view! : "now";
const head = (): string[] => [...q(".cb-now-top")!.children].map(child => child.className.replace("menu-action ", ""));
const toModels = (source = "p"): void => { browse(); q(`[data-cb-source="${source}"]`)!.click(); };
const listed = (): string[] => [...document.querySelectorAll<HTMLElement>(".cb-list [data-model]")].map(row => row.dataset.model!);
const choose = (model: string): void => { q(`[data-model="${model}"]`)!.click(); };
const crowd = (count: number): void => { state.extra = Array.from({ length: count - 3 }, (_, i) => state.model(`n${i}`, `Newer ${i}`, { created_at_ms: 1_000 + i })); };

const slide = (index: number): void => { const range = q<HTMLInputElement>(".mc-range")!; range.value = String(index); range.dispatchEvent(new Event("input", { bubbles: true })); };
const release = (): void => { q(".mc-range")!.dispatchEvent(new Event("change", { bubbles: true })); };
const slideTo = (level: string): void => { slide(q<HTMLInputElement>(".mc-range")!.dataset.levels!.split(",").indexOf(level)); release(); };
const BOLT = ["cb-zap", "true", true];
const bolt = (slot: HTMLElement) => {
  const mark = slot.querySelector(".cb-zap");
  return mark && [mark.className, mark.getAttribute("aria-hidden"), !!mark.nextElementSibling?.matches(".mp-ttext")];
};
const named = (slot: HTMLElement): string => slot.querySelector(".mp-trigger")!.getAttribute("aria-label")!;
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
  state.agent_model = "@p:global"; state.clis = []; state.favorites = []; state.fast_members = []; state.extra = []; state.empty = false; state.providers = undefined;
});

test.each([
  ["a provider's model", "@p:global", "P", "Global"],
  ["a CLI's model", "cli:codex:gpt-6.1", "Codex", "GPT-6.1"],
  ["a ChatGPT model", "@chatgpt:gpt", "ChatGPT", "GPT"],
])("the small card of %s has its provider's mark beside the model's name, and the way to another provider at the head of the model list", async (_kind, ref, source, model) => {
  state.clis = [CODEX([RUNNABLE])];
  state.extra = [CHATGPT()];
  state.agent_model = ref;
  await opened();
  expect([q(".cb-src"), q(".cb-pick-model")!.textContent]).toEqual([null, model]);
  expect([...q(".cb-pick-name")!.children].map(child => child.matches(".mono") ? "mark" : child.matches(".i") ? "chevron" : "name")).toEqual(["mark", "name", "chevron"]);
  press("models");
  expect(switcher()).toBe(`更換供應商：${source}`);
  expect(q(".cb-switch .i")).not.toBeNull();
});

test("a ChatGPT model's card has no plan line and no usage button", async () => {
  state.extra = [CHATGPT()];
  state.agent_model = "@chatgpt:gpt";
  await opened();
  expect(q(".cb-pick-model")!.textContent).toBe("GPT");
  expect(q(".cb-now")!.querySelectorAll("button")).toHaveLength(1);
  expect(q(".cb-menu")!.textContent).not.toContain("使用 ChatGPT 方案");
  expect(q(".cb-menu")!.textContent).not.toContain("管理用量");
});

test("ChatGPT stands after the agent programs, first of the API sources, as using its plan, its models in the plan's order", async () => {
  state.clis = [CODEX([RUNNABLE])];
  state.extra = [state.model("old", "Old", { provider_id: "chatgpt", provider_name: "ChatGPT", provider: "OpenAI", created_at_ms: 1, billing_source: "subscription" }),
    state.model("new", "New", { provider_id: "chatgpt", provider_name: "ChatGPT", provider: "OpenAI", created_at_ms: 2, billing_source: "subscription" })];
  await opened();
  browse();
  const sources = [...document.querySelectorAll<HTMLElement>("[data-cb-source]")];
  expect(sources.map(source => source.dataset.cbSource).slice(0, 3)).toEqual(["cli:codex", "chatgpt", "p"]);
  expect(sources[1]!.querySelector("small")!.textContent).toBe("使用 ChatGPT 方案");
  q('[data-cb-source="chatgpt"]')!.click();
  expect(listed()).toEqual(["old", "new"].map(id => expect.stringContaining(id)));
});

test("the provider at the head of the model list lists the connected providers, the one holding the chosen model checked, 新增供應商 under them, and a provider pressed shows its models", async () => {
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
  expect(q(".cb-switch")!.textContent).toBe("Codex");
  expect(listed()).toEqual(["cli:codex:gpt-6.1"]);
  expect(api.settingsSet).not.toHaveBeenCalled();
});

test("back from the providers leads to the list they were opened from with the way to them focused, and Escape's way back never grows with each provider looked at", async () => {
  state.clis = [CODEX([RUNNABLE])];
  await opened();
  browse();
  press("back");
  expect([showing(), switcher(), document.activeElement === q(".cb-switch")]).toEqual(["models", "更換供應商：P", true]);
  press("sources");
  q('[data-cb-source="cli:codex"]')!.click();
  press("sources");
  q('[data-cb-source="p"]')!.click();
  press("sources");
  press("back");
  expect([showing(), switcher()]).toEqual(["models", "更換供應商：P"]);
  press("back");
  expect([showing(), document.activeElement === q(".cb-pick")]).toEqual(["now", true]);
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
  expect(q(".cb-pick-model")!.textContent).toBe("GPT-6 Luna");
  expect(q(".cb-pick small.is-off")!.textContent).toBe("OpenRouter 未連上");
  expect(q(".cb-src")!.getAttribute("aria-label")).toBe("供應商");
  expect(q(".cb-now .cb-effort")).toBeNull();
  expect(q(".cb-now .mc-depth")).toBeNull();
  expect(q(".cb-src .mono .logo-generic")).toBeNull();
  const connect = q<HTMLElement>(".cb-now .cb-connect")!;
  expect([connect.textContent, connect.dataset.missingRepair, connect.dataset.missingResource]).toEqual(["連線", "models", "openrouter"]);
  expect(head()).toEqual(["cb-src", "cb-pick"]);
  press("sources");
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

test("a model without depths shows the name line alone, without a level, a ruler or words about depth", async () => {
  state.agent_model = "@p:mine";
  await opened();
  expect([q(".cb-now .mc-range"), q(".cb-now .cb-effort"), q(".cb-now .cb-ruler")]).toEqual([null, null, null]);
  expect(q(".cb-pick-model")!.textContent).toBe("Mine");
  expect(q(".cb-now")!.textContent).toBe("Mine");
});

test("a model that is not read yet shows no ruler and does not say it has no depths", async () => {
  state.agent_model = "@p:unread";
  await opened();
  expect(q(".cb-now .mc-range")).toBeNull();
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

test.each([false, true])("Retry checks the current CLI sign-in and reads the models again with pay per use %s", async pay_per_use => {
  vi.useFakeTimers();
  try {
    state.clis = [{ ...CODEX([]), pay_per_use }];
    const { open } = mount();
    await vi.advanceTimersByTimeAsync(0);
    open();
    await vi.advanceTimersByTimeAsync(0);
    toModels("cli:codex");
    await vi.advanceTimersByTimeAsync(41_000);
    expect(q(".cb-body")!.textContent).toContain("讀不到模型");
    state.clis = [{ ...CODEX([RUNNABLE]), pay_per_use }];
    expect(api.brainsCli).not.toHaveBeenCalled();
    q('[data-cb-act="retry"]')!.click();
    expect(api.brainsCli).toHaveBeenCalledWith(true);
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
  expect(q(".cb-pick-model")!.textContent).toBe("Mine");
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

test("Raphael's one conversation shows and writes the answer model", async () => {
  const { name } = await opened();
  expect(name()).toBe("Global");
  toModels();
  choose("@p:mine");
  await flush();
  expect(api.settingsSet.mock.calls).toEqual([["agent_model", "@p:mine"]]);
  expect(name()).toBe("Mine");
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
  expect([showing(), q(".cb-source")]).toEqual(["now", null]);
  expect(q(".cb-now .mc-range")).not.toBeNull();
  press("models");
  expect([showing(), switcher()]).toEqual(["models", "更換供應商：P"]);
  expect(q(".cb-head .cb-back")).not.toBeNull();
  expect(listed()).toEqual(["@p:global", "@p:mine", "@p:wide"]);
  press("back");
  expect(showing()).toBe("now");
  browse();
  expect(showing()).toBe("sources");
  q('[data-cb-source="cli:codex"]')!.click();
  expect(listed()).toEqual(["cli:codex:gpt-6.1"]);
  press("back");
  expect(showing()).toBe("sources");
  press("back");
  expect([showing(), switcher()]).toEqual(["models", "更換供應商：P"]);
  press("back");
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

test("only a model whose CLI says it runs fast has the fast switch, at the card's top left and off", async () => {
  state.clis = [CODEX([RUNNABLE, FAST_CODEX])];
  state.agent_model = "cli:codex:gpt-6.1";
  await opened();
  expect(q(".cb-fast")).toBeNull();
  expect(head()).toEqual(["cb-pick"]);
  closeMenu();
  state.agent_model = "cli:codex:gpt-6.3";
  await opened();
  const fast = q<HTMLButtonElement>(".cb-fast")!;
  expect(head()).toEqual(["cb-fast", "cb-pick"]);
  expect([fast.getAttribute("aria-pressed"), fast.getAttribute("aria-label"), fast.title]).toEqual(["false", "快速模式", `快速模式\n${t("chooser.fastPlan")}`]);
});

test("the fast switch is the member's own: it is kept with the member, says how its source bills it and sets the level slider flowing, the model button shows a bolt before the model's name, and a second press takes it all back", async () => {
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
  expect([level(slot), bolt(slot)]).toEqual(["高", BOLT]);
  expect(named(slot)).toMatch(/ · 高 · 快速模式$/);
  expect(q(".cb-now")!.hasAttribute("data-fast")).toBe(true);
  expect(q(".cb-now .mc-track")).not.toBeNull();
  q(".cb-fast")!.click();
  await flush();
  expect(api.settingsSet).toHaveBeenLastCalledWith("fast_members", [7]);
  expect([q(".cb-fast")!.getAttribute("aria-pressed"), slot.querySelector(".cb-zap"), q(".cb-now")!.hasAttribute("data-fast")]).toEqual(["false", null, false]);
  expect(named(slot)).toMatch(/ · 高$/);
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
  expect(q(".cb-pick-model")!.textContent).toBe("GPT-6.3");
  expect(q(".cb-fast")).toBeNull();
  api.core.mockImplementation(core);
});

const sheet = (file: string): string => readFileSync(join(__dirname, file), "utf8").replace(/\r\n/g, "\n");
const said = (file: string, selector: string): string => sheet(file).split("\n").filter(line => line.startsWith(`${selector} {`)).map(line => line.slice(selector.length)).join(" ");

test("the card's head is the bolt, the level over the model, and the way back to the default level: both buttons take a ground only under the pointer or switched on, the middle takes none, and a bolt that is switched on is filled in the ruler's blue", () => {
  const card = (selector: string): string => said("composer-brain.css", selector);
  expect(card(".cb-now-top")).toMatch(/display: grid; grid-template-columns: 32px minmax\(0, 1fr\) 32px; align-items: start;/);
  expect(card(".cb-now-top > .cb-pick")).toBe(" { grid-column: 2; }");
  expect(card(".cb-now-top > .cb-reset")).toBe(" { grid-column: 3; }");
  expect(card(".menu.cb-menu .cb-src, .menu.cb-menu .cb-fast, .menu.cb-menu .cb-reset, .menu.cb-menu .cb-persist")).toMatch(/width: 32px;.*height: 32px;.*border-radius: var\(--r-item\); background: transparent; color: var\(--text-2\);/);
  expect(card('.menu.cb-menu .cb-fast:hover, .menu.cb-menu .cb-reset:hover, .menu.cb-menu .cb-fast[aria-pressed="true"]')).toBe(" { background: var(--hover); }");
  expect(card(".menu.cb-menu .cb-fast:hover, .menu.cb-menu .cb-reset:hover")).toBe(" { color: var(--text); }");
  expect(card('.menu.cb-menu .cb-fast[aria-pressed="true"] .i')).toMatch(/fill: currentColor;/);
  expect(card('.menu.cb-menu .cb-fast[aria-pressed="true"]:not(.is-off)')).toBe(" { color: var(--effort-ink); }");
  expect(card(".menu .cb-pick:hover, .menu .cb-pick:focus-visible")).toBe(" { background: transparent; }");
  expect(card(".menu .cb-pick")).toMatch(/align-content: center;.*min-height: var\(--h-menu\);/);
  expect(card(".cb-effort")).toMatch(/min-height: 1lh; color: var\(--effort-ink\); font-size: var\(--fs-md\); font-weight: var\(--weight-medium\);/);
  expect(card(".cb-pick-name")).toMatch(/justify-content: center;.*color: var\(--text-2\); font-size: var\(--fs-xs\);/);
  expect(card(".cb-ruler")).toMatch(/min-height: 32px;/);
});

test("the ruler is one blue without any member's colour, its 32 px thumb standing over a 28 px track with the dots under its centre", async () => {
  const ruler = sheet("model-picker.css");
  expect(said("model-picker.css", ".mc-track::before")).toMatch(/background: var\(--effort\);/);
  expect(ruler).not.toMatch(/member-switch|member-knob|--tg-on/);
  expect(said("model-picker.css", ".mc-track")).toContain("--thumb-room: 32px;");
  expect(said("model-picker.css", ".mc-range")).toMatch(/height: 28px; padding-inline: 0;/);
  expect(said("model-picker.css", ".mc-range::-webkit-slider-thumb")).toContain("width: 32px; height: 32px; margin-top: -2px;");
  expect(said("model-picker.css", ".mc-dots")).toContain("inset: 0 6px;");
  expect(said("model-picker.css", ".mc-dot")).toContain("width: 20px;");
  const styles = sheet("styles.css");
  expect([...styles.matchAll(/--effort: (#[0-9a-f]{6}); --effort-ink: (#[0-9a-f]{6});/g)].map(match => [match[1], match[2]])).toEqual([["#167bf9", "#1f63d1"], ["#167bf9", "#6cb1ff"]]);
  await opened({ id: 3, name: "Ada", model: "@p:wide" } as Member);
  expect(q(".cb-menu")!.getAttribute("data-member-switch")).toBeNull();
  expect(q(".cb-menu")!.style.getPropertyValue("--member-switch")).toBe("");
  expect(q(".mc-track")!.firstElementChild!.matches('.mc-spark[aria-hidden="true"]')).toBe(true);
  expect(q(".mc-spark")!.children).toHaveLength(2);
});

test("while fast mode or the persistent mode runs, two strips of points drift toward the thumb inside the filled part, moved by the compositor alone, absent for reduced motion and forced colours", () => {
  const css = sheet("composer-brain.css");
  const filled = /^\.mc-track::before \{[^}]*width: (calc\([^;]*\));/m.exec(sheet("model-picker.css"))![1];
  const box = said("model-picker.css", ".mc-spark");
  expect(box).toContain(`width: ${filled};`);
  expect(box).toMatch(/overflow: hidden; border-radius: var\(--r-pill\); opacity: 0; visibility: hidden; pointer-events: none; mask-image: linear-gradient\(90deg, transparent,/);
  expect(box).toContain("transition: opacity 0.3s, visibility 0.3s;");
  expect(said("composer-brain.css", ".cb-now[data-fast] .mc-track:not([data-empty]) .mc-spark, .cb-now[data-persistent] .mc-track .mc-spark")).toBe(" { opacity: 1; visibility: visible; }");
  expect(said("composer-brain.css", ".cb-now[data-persistent] .mc-track[data-empty] .mc-spark")).toBe(" { width: 100%; }");
  for (const [strip, tile, name, time] of [["first", 96, "mc-drift-near", "4.5s"], ["last", 132, "mc-drift-far", "7.5s"]] as const) {
    const drawn = said("composer-brain.css", `.mc-spark i:${strip}-child`);
    expect(drawn).toContain(`width: calc(100% + ${tile}px);`);
    expect(drawn).toContain(`background-size: ${tile}px 100%;`);
    expect(drawn.match(/radial-gradient/g)).toHaveLength(5);
    expect(said("composer-brain.css", `.cb-now:is([data-fast], [data-persistent]) .mc-spark i:${strip}-child`)).toContain(`${name} ${time} linear infinite`);
    expect(css).toContain(`@keyframes ${name} { from { transform: translateX(0); } to { transform: translateX(${tile}px); } }`);
  }
  expect(said("composer-brain.css", ".cb-now:is([data-fast], [data-persistent]) .mc-spark i:last-child")).toContain("mc-breathe 3s ease-in-out infinite alternate");
  expect(css).toContain("@media (prefers-reduced-motion: reduce) { .mc-track .mc-spark { display: none; } }");
  expect(css).toContain("@media (forced-colors: active) { .mc-track .mc-spark { display: none; } }");
  expect(css).not.toMatch(/cb-fast-flow|--raphael|\.mc-track[^{]*::after|box-shadow: [^;]*;[^}]*animation|filter:|blur\(/);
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

test("only a model whose CLI lists the persistent mode has its switch, beside the slider and off, and a stored persistent mode the model lacks is the model's own level", async () => {
  state.clis = [CODEX([RUNNABLE, ASTRA])];
  state.agent_model = "cli:codex:gpt-6.1?effort=persistent";
  const { slot } = await opened();
  expect([q(".cb-persist"), slot.querySelector(".cb-inf")]).toEqual([null, null]);
  expect(q(".cb-effort")!.textContent).toBe("低");
  closeMenu();
  document.body.innerHTML = "";
  state.agent_model = "cli:codex:gpt-6.3-astra";
  await opened();
  const button = q<HTMLButtonElement>(".cb-persist")!;
  expect([...q(".cb-ruler")!.children].map(child => child.className)).toEqual(["mc-depth", "menu-action cb-persist"]);
  expect(q(".cb-now-who")!.textContent).not.toContain(t("chooser.effort"));
  expect(q<HTMLInputElement>(".mc-range")!.getAttribute("aria-label")).toBe(t("chooser.effort"));
  expect([button.getAttribute("aria-pressed"), button.getAttribute("aria-label"), button.title]).toEqual(["false", "持續模式", `持續模式\n${t("chooser.persistentNote")}`]);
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

test("a member in the persistent mode with fast mode on has both marks on the card, so the glint drifts along the violet slider, and the model button says the mode with the bolt before the model's name", async () => {
  state.clis = [CODEX([RUNNABLE, { ...ASTRA, fast: true }])];
  state.fast_members = [3];
  const { slot } = await opened({ id: 3, name: "Ada", model: "cli:codex:gpt-6.3-astra?effort=persistent" } as Member);
  expect([q(".cb-now")!.hasAttribute("data-persistent"), q(".cb-now")!.hasAttribute("data-fast"), q(".mc-track")!.hasAttribute("data-empty")]).toEqual([true, true, true]);
  expect([level(slot), bolt(slot)]).toEqual(["持續模式", BOLT]);
  expect(named(slot)).toMatch(/ · 持續模式 · 快速模式$/);
});

test("the persistent switch is the thumb's white face at the track's end, and switched on turns the track violet under it, the level's name and a running bolt", () => {
  const card = (selector: string): string => said("composer-brain.css", selector);
  expect(card(".menu.cb-menu .cb-persist")).toContain("border-radius: var(--r-pill); background: var(--on-tint-light);");
  expect(card(".menu.cb-menu .cb-persist")).toContain("color: var(--on-tint-dark);");
  expect(card(".menu.cb-menu .cb-persist:hover")).toBe(" { background: color-mix(in srgb, var(--on-tint-light) 92%, var(--on-tint-dark)); }");
  expect(card('.menu.cb-menu .cb-persist[aria-pressed="true"]')).toBe(" { color: var(--persist-mark); }");
  expect(card(".cb-ruler:has(> .cb-persist)")).toBe(" { grid-template-columns: minmax(0, 1fr) 32px; column-gap: var(--sp-2); }");
  expect(card(".cb-now[data-persistent] .cb-ruler > .mc-depth")).toBe(" { grid-column: 1 / -1; }");
  expect(card(".cb-now[data-persistent] .cb-effort")).toBe(" { color: var(--persistent); }");
  expect(card('.cb-now[data-persistent] .cb-fast[aria-pressed="true"]:not(.is-off)')).toBe(" { color: var(--persistent); }");
  expect(card(".cb-now[data-persistent] .mc-track[data-empty]::before")).toContain("display: block; width: 100%; background: linear-gradient(90deg, var(--persist-deep), var(--persist-full));");
  expect(card(".cb-now[data-persistent] .mc-dots")).toBe(" { visibility: hidden; }");
  const styles = sheet("styles.css");
  expect([...styles.matchAll(/^\s*--persistent: (#[0-9a-f]{6});$/gm)].map(match => match[1])).toEqual(["#6a3ad6", "#a98bff"]);
  expect(styles).toContain("--persist-mark: #6a3ad6; --persist-deep: color-mix(in srgb, var(--persist-mark) 65%, #000000); --persist-full: #7d4be8;");
  expect(said("agent.css", ".cmp-model .sel.mp-trigger .mp-ttext + .mp-tlevel[data-persistent]")).toBe(" { color: var(--persistent); }");
  expect(sheet("composer-brain.css")).not.toMatch(/\.cmp-model \.cb-/);
});

const weight = (selector: string): number => {
  const bare = selector.replace(/:(?:is|not|has)\(([^()]*)\)/g, (_, inner: string) => inner.split(",")[0]!);
  const classes = bare.match(/\.[\w-]+|\[[^\]]*\]|(?<!:):[\w-]+/g)?.length ?? 0;
  const elements = bare.replace(/\[[^\]]*\]|::?[\w-]+|\.[\w-]+/g, " ").match(/(?<![\w-])[a-z][\w-]*/g)?.length ?? 0;
  return classes * 100 + elements;
};

test("the card's buttons keep their own ink: every colour rule of theirs outweighs the menu row's, which comes later", () => {
  const row = ".menu .menu-action";
  expect(sheet("styles.css")).toContain(`\n${row} { color: var(--text); }`);
  const inked = [...sheet("composer-brain.css").matchAll(/^([^@{\n]+)\{([^}]*)\}/gm)]
    .filter(([, , body]) => /(?<![\w-])color:/.test(body!))
    .flatMap(([, selectors]) => selectors!.split(/,(?![^()]*\))/).map(selector => selector.trim()))
    .filter(selector => /\.cb-(?:src|fast|reset|persist)(?![\w-])[^\s>]*$/.test(selector));
  expect(inked.length).toBeGreaterThan(6);
  expect(inked.filter(selector => weight(selector) <= weight(row))).toEqual([]);
  expect(said("composer-brain.css", ".menu.cb-menu .cb-src, .menu.cb-menu .cb-fast, .menu.cb-menu .cb-reset, .menu.cb-menu .cb-persist")).toContain("color: var(--text-2);");
});

test("the persistent level's words on the composer's model button are violet at rest, under the pointer and while the card is open", async () => {
  state.clis = [CODEX([ASTRA])];
  state.agent_model = "cli:codex:gpt-6.3-astra?effort=persistent";
  const { slot } = await opened();
  slot.className = "cmp-model";
  const word = slot.querySelector(".mp-tlevel")!;
  expect(slot.querySelector(".mp-trigger")!.getAttribute("aria-expanded")).toBe("true");
  const violet = ".cmp-model .sel.mp-trigger .mp-ttext + .mp-tlevel[data-persistent]";
  const open = '.cmp-model .sel.mp-trigger:is(:hover, [aria-expanded="true"]):not(:disabled) .mp-tlevel';
  expect([word.matches(violet), word.matches(open.replace(":is(:hover, [aria-expanded=\"true\"])", "[aria-expanded]"))]).toEqual([true, true]);
  const rules = sheet("agent.css");
  expect(weight(violet)).toBeGreaterThanOrEqual(weight(open));
  expect(rules.indexOf(`\n${violet} {`)).toBeGreaterThan(rules.indexOf(`\n${open} {`));
});

test("the head of the model list draws its mark at 16 px with the same room either side", () => {
  expect(said("composer-brain.css", ".menu.cb-menu .cb-switch .mono")).toMatch(/width: 16px; height: 16px; margin: 0;/);
  expect(sheet("styles.css")).toContain("\n.menu .md { flex: none; margin-left: var(--sp-4);");
  for (const mark of [".menu.cb-menu .cb-switch .mono", ".menu.cb-menu .cb-pick-name .mono"]) expect(weight(mark)).toBeGreaterThan(weight(".menu .md"));
  expect(said("composer-brain.css", ".menu.cb-menu .cb-switch")).toMatch(/gap: 6px;.*padding: 0 3px 0 var\(--sp-2\);/);
  expect(said("composer-brain.css", ".cb-pick-name .i")).toMatch(/width: 14px; height: 14px; margin-inline-start: 2px;/);
  expect(said("composer-brain.css", ".menu.cb-menu .cb-pick-name .mono")).toContain("margin: 0 6px 0 0;");
});

test("the provider button stands in the middle of the model list's head and wears the select's edge", () => {
  expect(said("composer-brain.css", ".cb-body > .cb-head")).toContain("display: grid; grid-template-columns: var(--h-ctl-lg) minmax(0, 1fr) var(--h-ctl-lg);");
  expect(said("composer-brain.css", ".cb-body > .cb-head h3")).toContain("justify-content: center;");
  const button = said("composer-brain.css", ".menu.cb-menu .cb-switch");
  for (const part of ["max-width: 100%;", "height: var(--h-field);", "border: 1px solid light-dark(var(--field-edge), var(--chip-edge));", "border-radius: var(--r-sm);", "font-size: var(--fs-xs);"]) expect(button).toContain(part);
  expect(button).not.toContain("background");
  expect(said("composer-brain.css", ".cb-switch .i")).toContain("color: var(--text-2);");
});

test("a provider's mark in the list of providers stands at its row's own padding", () => {
  const mark = ".menu.cb-menu .cb-source .mono";
  expect(said("composer-brain.css", mark)).toContain("margin: 0;");
  expect(weight(mark)).toBeGreaterThan(weight(".menu .md"));
});

test("the way back to the default level is there only when the level differs, gives the model's own level back out of any other, and leaves the fast switch alone", async () => {
  state.clis = [CODEX([{ ...ASTRA, fast: true }])];
  state.fast_members = [3];
  const { slot, member } = await opened({ id: 3, name: "Ada", model: "cli:codex:gpt-6.3-astra" } as Member);
  expect(q(".cb-reset")).toBeNull();
  slideTo("high");
  await flush();
  const reset = q<HTMLButtonElement>(".cb-reset")!;
  expect([reset.getAttribute("aria-label"), reset.title, head()]).toEqual([t("chooser.reset"), t("chooser.reset"), ["cb-fast", "cb-pick", "cb-reset"]]);
  reset.focus();
  reset.click();
  await flush();
  expect(member.model).toBe("cli:codex:gpt-6.3-astra?effort=medium");
  expect([q(".cb-reset"), rested(), level(slot), document.activeElement === q(".cb-pick")]).toEqual([null, "medium", "中", true]);
  press("persistent");
  await flush();
  expect(slot.querySelector(".mp-tlevel")!.hasAttribute("data-persistent")).toBe(true);
  press("reset");
  await flush();
  expect([member.model, q(".cb-now")!.hasAttribute("data-persistent"), q(".cb-reset")]).toEqual(["cli:codex:gpt-6.3-astra?effort=medium", false, null]);
  expect(slot.querySelector(".mp-tlevel")!.hasAttribute("data-persistent")).toBe(false);
  expect(api.settingsSet).not.toHaveBeenCalled();
  expect(q(".cb-fast")!.getAttribute("aria-pressed")).toBe("true");
});

test("a new level patches the slider it stands on, so the thumb, the points and the persistent switch are the same elements", async () => {
  state.clis = [CODEX([ASTRA])];
  state.agent_model = "cli:codex:gpt-6.3-astra";
  await opened();
  const kept = () => [q(".mc-range"), q(".mc-spark"), q(".cb-persist")];
  const before = kept();
  slideTo("high"); await flush();
  press("persistent"); await flush();
  expect(kept()).toEqual(before);
  before.forEach((node, at) => expect(kept()[at]).toBe(node));
  press("persistent"); await flush();
  expect(rested()).toBe("medium");
});

test("an effort slider's dot is drawn inside a box that is whole device pixels at every page zoom, so all come out alike", () => {
  const css = readFileSync(join(__dirname, "model-picker.css"), "utf8");
  expect(css).toContain(".mc-dot { display: block; width: 20px; height: 20px; background: radial-gradient(circle, var(--mc-dot-ink, color-mix(in srgb, var(--on-tint-light) 55%, transparent)) 0 1.6px, transparent 2.4px); }");
  expect(css).toContain(".mc-dots { position: absolute; inset: 0 6px;");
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

test("the bolt before the model's name is filled in the name's own ink, keeps its 14 px while the name shortens, and widens the button's narrowest size", () => {
  const rule = (selector: string): string => said("agent.css", selector);
  expect(rule(".cmp-model .mp-trigger .cb-zap")).toBe(" { display: inline-flex; flex: none; }");
  expect(rule(".cmp-model .mp-trigger .cb-zap .i")).toBe(" { width: 14px; height: 14px; color: inherit; fill: currentColor; }");
  expect(rule(".cmp-model:has(.cb-zap)")).toBe(" { min-width: calc(2 * var(--sp-2) + 2 * var(--sp-1) + 32px); }");
  expect(rule(".cmp-model .sel.mp-trigger")).toContain("gap: var(--sp-1);");
});

test("the composer's bolt follows the member, its model and a late answer of the settings", async () => {
  state.clis = [CODEX([RUNNABLE, FAST_CODEX])];
  state.fast_members = [3];
  const who = { id: 3, name: "Ada", model: "cli:codex:gpt-6.3" } as Member;
  const { slot, brain } = await opened(who);
  expect(bolt(slot)).toEqual(BOLT);
  Object.assign(who, { id: 4, name: "Bo" });
  brain.reload();
  await flush();
  expect(bolt(slot)).toBeNull();
  state.fast_members = [3, 4];
  brain.reload();
  await flush();
  expect(bolt(slot)).toEqual(BOLT);
  Object.assign(who, { model: "cli:codex:gpt-6.1" });
  brain.reload();
  await flush();
  expect([bolt(slot), named(slot).includes("快速模式")]).toEqual([null, false]);
});


test("drawing the model button looks through a long model list a few times, never once per model", async () => {
  let looks = 0;
  const aliases = { map: () => { looks++; return []; } };
  state.extra = Array.from({ length: 400 }, (_, i) => state.model(`n${i}`, `Newer ${i}`, { aliases }));
  const { brain, name } = mount({ id: 7, name: "Clerk", model: "@p:n399" } as Member);
  await flush();
  expect(name()).toBe("Newer 399");
  looks = 0;
  brain.draw();
  brain.fastOff();
  expect(looks).toBeLessThan(400 * 20);
});
