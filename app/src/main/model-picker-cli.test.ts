// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import { mountModelPicker, modelPickerHTML, type ModelPicker, type PickerRole } from "./model-picker";
import type { CatalogModel, CliBrain } from "./types";
import { t } from "./i18n";
const slideTo = (level: string): void => {
  const range = document.querySelector<HTMLInputElement>(".mc-range")!;
  range.value = String(range.dataset.levels!.split(",").indexOf(level));
  range.dispatchEvent(new Event("input", { bubbles: true }));
  range.dispatchEvent(new Event("change", { bubbles: true }));
};
const clis: CliBrain[] = [
  { id: "claude", name: "Claude Code", disconnected: false, installed: true, logged_in: true, available: true, login_command: "claude auth login", models: [
    { id: "cli:claude:sonnet", name: "Claude Sonnet 5.5", is_default: true, reasoning_efforts: ["low", "high"], default_effort: "high" },
    { id: "cli:claude:opus", name: "Claude Opus 5.5", reasoning_efforts: ["low", "high"] },
  ] },
  { id: "codex", name: "Codex", disconnected: false, installed: true, logged_in: true, available: true, login_command: "codex login", models: [{ id: "cli:codex:luna", name: "GPT Luna", is_default: true }] },
  { id: "gemini", name: "Antigravity", disconnected: false, installed: false, logged_in: false, available: false, login_command: "agy", models: [] },
  { id: "cursor", name: "Cursor", disconnected: false, installed: false, logged_in: false, available: false, login_command: "cursor-agent login", models: [] },
  { id: "copilot", name: "GitHub Copilot", disconnected: false, installed: false, logged_in: false, available: false, login_command: "copilot login", models: [] },
];
let picker: ModelPicker;
afterEach(() => { picker?.close(); document.body.innerHTML = ""; vi.restoreAllMocks(); });
function mount(role: PickerRole = "answer", current = "cli:claude") {
  const slot = document.createElement("div"); document.body.append(slot);
  const choose = vi.fn(), sources = vi.fn(), login = vi.fn();
  picker = mountModelPicker(slot, { role, catalog: null, clis, current, label: "Answer", onChoose: choose, onSources: sources, onCliAction: login });
  picker.button.focus(); picker.open(); return { choose, sources, login };
}
const click = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!.click();
test("subscriptions are separate; bare refs show the concrete default and source", () => {
  const html = modelPickerHTML({ role: "answer", current: "cli:claude", catalog: null, clis, label: "Answer" });
  expect(html).toContain("Claude Sonnet 5.5"); expect(html).toContain("Claude Code");
  mount(); expect([...document.querySelectorAll<HTMLElement>('[data-source^="cli:"]')].map((row) => row.dataset.source)).toEqual(["cli:claude", "cli:codex"]);
  expect(document.querySelector('.mc-row[aria-checked="true"]')?.textContent).toContain("Claude Sonnet 5.5");
  expect(document.querySelector('.mc-default')).toBeNull(); expect(document.querySelector(".mc-tools")).toBeNull();
});
test("selection is staged and effort is saved with the concrete model only on confirmation", () => {
  const { choose } = mount(); click('[data-model="cli:claude:opus"]'); slideTo("low");
  expect(choose).not.toHaveBeenCalled(); expect(document.querySelector(".mc-selection")?.textContent).toContain("Claude Opus 5.5");
  click('[data-dlg="use"]'); expect(choose).toHaveBeenCalledWith("cli:claude:opus?effort=low");
  expect(document.querySelector('[role="dialog"]')).toBeNull(); expect(document.activeElement).toBe(picker.button);
});
test("cancel and Escape discard drafts; install and connection buttons perform real actions", () => {
  const { choose, sources } = mount(); click('[data-model="cli:claude:opus"]'); click('[data-dlg="close"]');
  expect(choose).not.toHaveBeenCalled(); picker.open(); expect(document.querySelector('[data-source="cli:gemini"]')).toBeNull();
  click('[data-dlg="sources"]'); expect(sources).toHaveBeenCalledOnce(); picker.open();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); expect(picker.isOpen).toBe(false);
});
test("a subscription model shows the window its CLI reported", () => {
  const reported = clis.map((cli) => cli.id === "codex" ? { ...cli, models: [{ ...cli.models[0]!, context_length: 400_000 }] } : cli);
  const slot = document.createElement("div"); document.body.append(slot);
  picker = mountModelPicker(slot, { role: "answer", catalog: null, clis: reported, current: "cli:codex:luna", label: "Answer", onChoose: vi.fn(), onSources: vi.fn(), onCliAction: vi.fn() });
  picker.open(); click('[data-source="cli:codex"]');
  expect(document.querySelector('[data-model="cli:codex:luna"] .mc-description')?.textContent).toContain("400K");
});
test("the chooser's button to connect another source says so", () => {
  mount();
  expect(document.querySelector('[data-dlg="sources"]')!.textContent).toBe("連接其他來源");
});
test.each(["cleanup", "stt", "vision"] as const)("%s excludes subscription brains", (role) => {
  mount(role); expect(document.querySelector('[data-source^="cli:"]')).toBeNull();
});
test("logout removes rows and disables confirmation without saving", () => {
  const { choose } = mount(); picker.update({ clis: clis.map((c) => ({ ...c, logged_in: false, available: false })) });
  expect(picker.button.textContent).toContain("Claude Sonnet 5.5");
  expect(document.querySelector(".mc-row")).toBeNull(); expect(document.querySelector<HTMLButtonElement>('[data-dlg="use"]')!.disabled).toBe(true);
  expect(choose).not.toHaveBeenCalled();
});

describe("ChatGPT in the chooser", () => {
  const signedOut = { signed_in: false };
  const open = (chatgpt: object | null, extra: object = {}) => {
    const slot = document.createElement("div"); document.body.append(slot);
    const action = vi.fn();
    picker = mountModelPicker(slot, { role: "answer", catalog: null, clis, current: "@chatgpt:gpt-6-sol", label: "Answer", chatgpt: chatgpt as never, onChoose: vi.fn(), onChatgpt: action, ...extra });
    picker.open(); click('[data-source="chatgpt"]');
    return action;
  };
  test("is the first of the API sources, billed by the plan; signing in is right there and is a real action", () => {
    const action = open(signedOut);
    const rail = [...document.querySelectorAll<HTMLElement>("[data-source]")].map((row) => row.dataset.source);
    const row = document.querySelector('[data-source="chatgpt"]')!;
    expect(row.closest("section")!.querySelector("h3")!.textContent).toBe(t("chooser.api"));
    expect(row.closest("section")!.querySelector("[data-source]")).toBe(row);
    expect(rail.slice(0, rail.indexOf("chatgpt")).every(id => id!.startsWith("cli:"))).toBe(true);
    expect(row.textContent).toContain(t("brains.signedOut"));
    const pane = document.querySelector(".mc-pane")!.textContent!;
    expect(pane).not.toContain(t("chooser.apiNote"));
    expect(pane).toContain(t("brains.chatgptPrivate"));
    expect(document.querySelector(".mc-row")).toBeNull();
    click('[data-dlg="chatgpt"]');
    expect(action).toHaveBeenCalledExactlyOnceWith("sign-in");
  });
  test("while the browser is signing in it says so, and can be cancelled", () => {
    const action = open({ signed_in: false, signing_in: true });
    expect(document.querySelector(".mc-pane")!.textContent).toContain(t("brains.chatgptSigning"));
    expect(document.querySelector('[data-dlg="chatgpt"]')).toBeNull();
    click('[data-dlg="chatgpt-cancel"]');
    expect(action).toHaveBeenCalledExactlyOnceWith("cancel");
  });
  test("a sign-in that stopped says why, with the way to try again", () => {
    open(signedOut, { chatgptError: "OpenAI could not be reached." });
    expect(document.querySelector('.mc-pane [role="alert"]')!.textContent).toBe("OpenAI could not be reached.");
    expect(document.querySelector('[data-dlg="chatgpt"]')).not.toBeNull();
  });
  test("an account that did not allow the plan is asked again", () => {
    open({ signed_in: true, plan_scope_granted: false });
    expect(document.querySelector(".mc-pane")!.textContent).toContain(t("brains.chatgptNoPlan"));
    expect(document.querySelector('[data-dlg="chatgpt"]')).not.toBeNull();
  });
  test("signed in, its models are read, then listed", () => {
    open({ signed_in: true, plan_scope_granted: true });
    expect(document.querySelector(".mc-pane")!.textContent).toContain(t("missing.models"));
    expect(document.querySelector('[data-dlg="chatgpt"]')).toBeNull();
  });
  test("a page that cannot sign in shows no ChatGPT when there are no models", () => {
    const slot = document.createElement("div"); document.body.append(slot);
    picker = mountModelPicker(slot, { role: "answer", catalog: null, clis, current: "cli:claude", label: "Answer", onChoose: vi.fn() });
    picker.open();
    expect(document.querySelector('[data-source="chatgpt"]')).toBeNull();
  });
});

test("Antigravity shows mixed makers and saves the full effort-suffixed model ref", () => {
  const slot = document.createElement("div"); document.body.append(slot);
  const choose = vi.fn();
  picker = mountModelPicker(slot, { role: "answer", catalog: null, label: "Answer", current: "cli:gemini:gemini-4-argon-low", onChoose: choose,
    clis: [{ id: "gemini", name: "Antigravity", disconnected: false, installed: true, logged_in: true, available: true, login_command: "agy", models: [
      { id: "cli:gemini:gemini-4-argon", name: "Gemini Argon", provider: "Google", is_default: true, reasoning_efforts: ["low", "high"], default_effort: "high",
        effort_models: { low: "cli:gemini:gemini-4-argon-low", high: "cli:gemini:gemini-4-argon-high" } },
      { id: "cli:gemini:claude-opus-5-5", name: "Claude Opus 5.5", provider: "Anthropic", reasoning_efforts: ["high"], effort_models: { high: "cli:gemini:claude-opus-5-5-high" } },
    ] }] });
  expect(picker.button.textContent).toContain("Gemini Argon"); expect(picker.button.textContent).toContain("Antigravity");
  picker.open(); expect(document.querySelector('[data-effort="low"]')?.getAttribute("data-on")).toBe("true");
  expect(document.querySelectorAll(".mc-row")).toHaveLength(2);
  slideTo("high"); expect(choose).not.toHaveBeenCalled();
  click('[data-dlg="use"]'); expect(choose).toHaveBeenCalledWith("cli:gemini:gemini-4-argon-high");
  picker.open(); click('[data-model="cli:gemini:claude-opus-5-5"]');
  click('[data-dlg="use"]'); expect(choose).toHaveBeenLastCalledWith("cli:gemini:claude-opus-5-5-high");
});

test("Cursor is its own subscription source and saves the plain model ref with no depth", () => {
  const slot = document.createElement("div"); document.body.append(slot);
  const choose = vi.fn();
  picker = mountModelPicker(slot, { role: "answer", catalog: null, label: "Answer", current: "cli:cursor:auto", onChoose: choose,
    clis: clis.map((c) => c.id !== "cursor" ? c : { ...c, installed: true, logged_in: true, available: true, models: [
      { id: "cli:cursor:auto", name: "Auto", provider: "Cursor", is_default: true },
      { id: "cli:cursor:sonnet-4.5", name: "Claude 4.5 Sonnet", provider: "Anthropic" },
    ] }) });
  expect(picker.button.textContent).toContain("Auto"); expect(picker.button.textContent).toContain("Cursor");
  picker.open();
  expect([...document.querySelectorAll<HTMLElement>('[data-source^="cli:"]')].map((row) => row.dataset.source)).toEqual(["cli:claude", "cli:codex", "cli:cursor"]);
  expect(document.querySelector('[data-source="cli:cursor"] img.logo')).not.toBeNull();
  expect(document.querySelectorAll(".mc-row")).toHaveLength(2);
  expect(document.querySelector(".mc-range")).toBeNull();
  click('[data-model="cli:cursor:sonnet-4.5"]');
  click('[data-dlg="use"]'); expect(choose).toHaveBeenCalledWith("cli:cursor:sonnet-4.5");
});

test("switching sources preserves the staged effort and never changes the saved-source dot", () => {
  const { choose } = mount(); click('[data-model="cli:claude:opus"]'); slideTo("low");
  click('[data-source="cli:codex"]'); click('[data-source="cli:claude"]');
  expect(document.querySelector('[data-effort="low"]')?.getAttribute("data-on")).toBe("true");
  expect(document.querySelector(".mc-current")?.closest("[data-source]")?.getAttribute("data-source")).toBe("cli:claude");
  click('[data-dlg="use"]'); expect(choose).toHaveBeenCalledWith("cli:claude:opus?effort=low");
});

test("a dialog handed to a replacement settings row keeps its draft and returns focus to the new trigger", () => {
  const { choose } = mount(); click('[data-model="cli:claude:opus"]'); slideTo("low");
  document.querySelector<HTMLInputElement>(".mc-range")!.focus();
  document.querySelector(".mc-pane")!.scrollTop = 85;
  picker.button.parentElement!.remove();
  const slot = document.createElement("div"); document.body.append(slot);
  picker = mountModelPicker(slot, { role: "answer", catalog: null, clis, current: "cli:claude", label: "Answer", onChoose: choose });
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(document.activeElement).toBe(document.querySelector(".mc-range"));
  expect(document.querySelector(".mc-pane")!.scrollTop).toBe(85);
  click('[data-dlg="use"]'); expect(choose).toHaveBeenCalledWith("cli:claude:opus?effort=low");
  expect(document.activeElement).toBe(picker.button);
});

test("local speech selection waits for confirmation, including downloads; delete asks in the red dialog first", async () => {
  const slot = document.createElement("div"); document.body.append(slot);
  const use = vi.fn(), remove = vi.fn(), cancel = vi.fn();
  picker = mountModelPicker(slot, { role: "stt", current: "cloud/speech", catalog: null, label: "Speech", onChoose: vi.fn(),
    local: { active: null, download: null, models: [
      { name: "qwen3-asr", title: "Qwen3-ASR", ready: false, languages: ["en"], size: 1000, note: "dictionary" },
      { name: "sensevoice", title: "SenseVoice", ready: true, languages: ["en"], size: 1000, note: "fast" },
    ] }, onUseLocal: use, onDeleteLocal: remove, onCancelLocal: cancel });
  picker.open();
  const local = '[data-act="use"][data-name="qwen3-asr"]';
  document.querySelector<HTMLElement>(local)!.focus(); click(local);
  expect(document.activeElement).toBe(document.querySelector(local));
  expect(use).not.toHaveBeenCalled(); expect(document.querySelector('[data-act="download"]')).toBeNull();
  click('[data-dlg="use"]'); expect(use).toHaveBeenCalledWith("qwen3-asr");
  const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve));
  expect(document.querySelector('[data-act="local-delete"][data-name="sensevoice"]')?.classList.contains("danger")).toBe(true);
  click('[data-act="local-delete"][data-name="sensevoice"]'); expect(document.getElementById("app-popover")).toBeNull();
  expect(document.querySelector(".mb-dialog.mb-delete h2")?.textContent).toContain("SenseVoice");
  expect(document.querySelector(".lm-confirm")).toBeNull();
  click('.mb-delete [data-dlg="cancel"]'); await settle();
  expect(remove).not.toHaveBeenCalled(); expect(document.querySelector(".mb-delete")).toBeNull();
  click('[data-act="local-delete"][data-name="sensevoice"]');
  click('.mb-delete [data-dlg="delete"]'); await settle();
  expect(remove).toHaveBeenCalledWith("sensevoice");
});

test("an inherited member model remains selectable even when every subscription is signed out", () => {
  const slot = document.createElement("div"); document.body.append(slot);
  const choose = vi.fn();
  picker = mountModelPicker(slot, { role: "answer", current: "cli:codex:luna", catalog: null,
    clis: clis.map((cli) => ({ ...cli, logged_in: false, available: false })), label: "Member model", lead: { id: "", name: "Shared model" }, onChoose: choose });
  picker.open(); click('.mc-inherit'); expect(choose).not.toHaveBeenCalled();
  click('[data-dlg="use"]'); expect(choose).toHaveBeenCalledWith("");
});

test("an open chooser drops disconnected models and offers reconnect despite a valid CLI login", () => {
  const { choose, login } = mount();
  picker.update({ clis: clis.map(c => ({ ...c, available: false, disconnected: true })) });
  expect(document.querySelectorAll('.mc-row')).toHaveLength(0);
  expect(document.querySelector<HTMLButtonElement>('[data-dlg="use"]')!.disabled).toBe(true);
  click('[data-dlg="login"]'); expect(login).toHaveBeenCalledWith("claude");
  expect(choose).not.toHaveBeenCalled();
});


const apiModel: CatalogModel = {
  id: "openai/test", name: "Test", provider: "OpenAI", input_per_mtok: 1, output_per_mtok: 2,
  per_minute: null, free: false, variable_price: false, context_length: 128000, created_at_ms: null,
  capabilities: { structured_output: true, reasoning: true, max_tokens: true },
  roles: { answer: { usable: true, reason: null }, cleanup: { usable: true, reason: null } },
  reasoning_efforts: ["max", "future-b", "xhigh", "high", "medium", "future-a", "low", "minimal", "none"],
  default_effort: "high",
};
function mountApi(role: PickerRole, current: string) {
  const slot = document.createElement("div"); document.body.append(slot);
  const choose = vi.fn();
  picker = mountModelPicker(slot, { role, current, label: "Model", onChoose: choose,
    catalog: { llm: [apiModel], stt: [], source: "cached", fetched_at_ms: null, replaced: [] } });
  picker.open(); return choose;
}
const displayedEfforts = () => [...document.querySelectorAll<HTMLElement>(".mc-effort [data-effort]")].map(button => button.dataset.effort);

test("a high-first API catalog lays its depths on the ruler shallow-to-deep and keeps the chosen depth", () => {
  const before = [...apiModel.reasoning_efforts!];
  const choose = mountApi("answer", "openai/test?effort=xhigh");
  expect(displayedEfforts()).toEqual(["low", "medium", "high", "xhigh", "max"]);
  expect(document.querySelector('[data-effort="xhigh"]')?.getAttribute("data-on")).toBe("true");
  expect(apiModel.reasoning_efforts).toEqual(before);
  slideTo("medium"); click('[data-dlg="use"]');
  expect(choose).toHaveBeenCalledWith("openai/test?effort=medium");
});

test("display order does not replace a model's default effort", () => {
  mountApi("answer", "openai/test");
  expect(document.querySelector('[data-effort="high"]')?.getAttribute("data-on")).toBe("true");
});

test("a high-first subscription catalog uses the same ruler, dim where it has no depth, and keeps its effort model mapping", () => {
  const slot = document.createElement("div"); document.body.append(slot);
  const choose = vi.fn();
  picker = mountModelPicker(slot, { role: "answer", catalog: null, label: "Answer", current: "cli:gemini:test-high", onChoose: choose,
    clis: [{ ...clis[2], installed: true, logged_in: true, available: true, models: [
      { id: "cli:gemini:test", name: "Test", reasoning_efforts: ["high", "minimal", "low"],
        effort_models: { high: "cli:gemini:test-high", minimal: "cli:gemini:test-minimal", low: "cli:gemini:test-low" } },
    ] }] });
  picker.open(); expect(displayedEfforts()).toEqual(["low", "", "high", "", ""]);
  expect(document.querySelector('[data-effort="high"]')?.getAttribute("data-on")).toBe("true");
  slideTo("low"); click('[data-dlg="use"]');
  expect(choose).toHaveBeenCalledWith("cli:gemini:test-low");
});

test.each(["openai/old", "openai/test?effort=high"])("cleanup omits effort controls and saves a bare model from %s", current => {
  const choose = mountApi("cleanup", current);
  click('[data-model="openai/test"]');
  expect(displayedEfforts()).toEqual([]);
  expect(document.querySelector(".mc-effort")?.textContent).toBe("");
  expect(document.querySelector(".mc-selection")?.textContent).not.toContain(t("chooser.effort"));
  click('[data-dlg="use"]');
  expect(choose).toHaveBeenCalledWith("openai/test");
});

test("a provider that is not connected is never listed, even when it holds the cloud model kept for later", () => {
  const slot = document.createElement("div"); document.body.append(slot);
  const kept: CatalogModel = { ...apiModel, id: "microsoft/mai-transcribe-2", name: "MAI-Transcribe 2", per_minute: 0.0017, roles: { stt: { usable: true, reason: null } } } as CatalogModel;
  picker = mountModelPicker(slot, { role: "stt", current: kept.id, label: "Speech", onChoose: vi.fn(), providers: [],
    catalog: { llm: [], stt: [kept], source: "cached", fetched_at_ms: null, replaced: [] },
    local: { active: "qwen3-asr", download: null, models: [{ name: "qwen3-asr", title: "Qwen3-ASR", ready: true, languages: ["en"], size: 1000, note: "dictionary" }] } });
  picker.open();
  expect([...document.querySelectorAll<HTMLElement>("[data-source]")].map((row) => row.dataset.source)).toEqual(["local-speech"]);
  expect(document.body.textContent).not.toContain("OpenRouter");
});

test("a member in the persistent mode stays in it through the chooser, which shows no slider for it, and another model chosen there takes its own level", () => {
  const slot = document.createElement("div"); document.body.append(slot);
  const choose = vi.fn();
  const codex: CliBrain = { ...clis[1]!, models: [
    { id: "cli:codex:astra", name: "GPT Astra", is_default: true, reasoning_efforts: ["low", "high", "ultra"], default_effort: "low", persistent: true },
    { id: "cli:codex:luna", name: "GPT Luna", reasoning_efforts: ["low", "high"], default_effort: "high" },
  ] };
  picker = mountModelPicker(slot, { role: "answer", catalog: null, clis: [codex], current: "cli:codex:astra?effort=persistent", label: "Answer", onChoose: choose });
  picker.open();
  expect(document.querySelector(".mc-range")).toBeNull();
  click('[data-dlg="use"]'); expect(choose).not.toHaveBeenCalled();
  picker.open(); click('[data-model="cli:codex:luna"]');
  expect(document.querySelector<HTMLInputElement>(".mc-range")!.dataset.levels).toBe("low,,high,,");
  click('[data-dlg="use"]'); expect(choose).toHaveBeenCalledExactlyOnceWith("cli:codex:luna?effort=high");
});

test("the foot names the model on one line and where it comes from on the next, so no dot hangs at a line's end", () => {
  mount(); click('[data-model="cli:claude:opus"]');
  const [first, second] = document.querySelector(".mc-selection")!.textContent!.split("\n");
  expect(first).toBe(`${t("chooser.selection")}Claude Opus 5.5`);
  expect(second).toMatch(/^Claude Code.* ·\u00a0/);
});

const unread = (read: (cli: CliBrain) => boolean, pay_per_use = false) => {
  const slot = document.createElement("div"); document.body.append(slot);
  picker = mountModelPicker(slot, { role: "answer", catalog: null, clis: clis.map((cli) => read(cli) ? { ...cli, pay_per_use, models: [] } : cli), current: "cli:codex", label: "Answer", onChoose: vi.fn(), onSources: vi.fn() });
  picker.open(); click('[data-source="cli:codex"]');
  return document.querySelector(".mc-list")!;
};
test("a subscription whose list could not be read says so on one card that holds Retry", () => {
  const list = unread((cli) => cli.id === "codex");
  expect(list.querySelectorAll(".empty-card")).toHaveLength(1);
  const card = list.querySelector(".empty-card.mc-unread")!;
  expect(card.querySelector("span")!.textContent).toBe(t("missing.models"));
  expect(card.querySelector('button.btn.sm[data-dlg="reload"]')!.textContent).toBe(t("page.retry"));
  expect(readFileSync("src/main/model-picker.css", "utf8")).toMatch(/^\.mc-unread \{ flex-direction: column; gap: var\(--sp-2\); text-align: center; \}/m);
});
test("a connected API key CLI also offers Retry if its model list could not be read", () => {
  expect(unread(cli => cli.id === "codex", true).querySelector('[data-dlg="reload"]')?.textContent).toBe(t("page.retry"));
});
test("that no model is available is said only when no source offers one", () => {
  expect(unread((cli) => cli.id === "codex").textContent).not.toContain(t("missing.noModels"));
  picker.close(); document.body.innerHTML = "";
  expect(unread(() => true).textContent).toContain(t("missing.noModels"));
});
