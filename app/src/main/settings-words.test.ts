// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AppContext, MainEvent, SettingsPane } from "./types";
import { setLocale } from "./i18n";
import { clearLayerForward } from "./nav-history";
import { Cleared } from "./cleared";

const api = vi.hoisted(() => ({
  settingsGet: vi.fn(), settingsSet: vi.fn(), secretsStatus: vi.fn(), statusGet: vi.fn(), audioDevices: vi.fn(),
  core: vi.fn(), keyboardHasAltgr: vi.fn(), microphonePermission: vi.fn(), microphoneAsk: vi.fn(), accessibilityAccess: vi.fn(),
  languagesList: vi.fn(), modelsCatalog: vi.fn(), modelsLocal: vi.fn(), hotkeysPause: vi.fn(), audioMonitor: vi.fn(),
  providersKinds: vi.fn(), providersList: vi.fn(), providersModels: vi.fn(), servicesStatus: vi.fn(), speechVoices: vi.fn(),
  brainsCli: vi.fn(), openExternalUrl: vi.fn(), chatgptStatus: vi.fn(), chatgptModels: vi.fn(),
  usageAllowances: vi.fn(), usageAnalytics: vi.fn(), usageByTool: vi.fn(), membersList: vi.fn(),
  toolsetsList: vi.fn(), connectorsStatus: vi.fn(), integrationsAudit: vi.fn(), integrationsInventory: vi.fn(), integrationsCatalog: vi.fn(), integrationsTest: vi.fn(),
  keepAwakeGet: vi.fn(), keepAwakeSet: vi.fn(), agentAskText: vi.fn(),
}));
vi.mock("./api", () => api);
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "test" }));
import { createSettings } from "./pages/settings";

const flush = async (): Promise<void> => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
const offline = async (): Promise<never> => { throw new Error("offline"); };
const listeners = new Set<(event: MainEvent) => void>();
const send = (event: MainEvent): void => { for (const listener of listeners) listener(event); };
let stored: Record<string, unknown>;
let page: ReturnType<typeof createSettings>;
const closeSettings = vi.fn();

function create(): void {
  page = createSettings({
    device: () => ({ dictation_keys: ["AltRight"], agent_keys: ["AltRight+Space"], ui_language: "en", dictation_mode: "hold", microphone: null }),
    onEvent: (handler: (event: MainEvent) => void) => { listeners.add(handler); return () => { listeners.delete(handler); }; },
    refreshDevice: async () => {}, setDevice: vi.fn(), undo: { begin: vi.fn() }, go: vi.fn(), closeSettings, cleared: new Cleared(),
  } as unknown as AppContext);
  document.body.append(page.el);
  page.el.hidden = false;
}
const one = <T extends Element = HTMLElement>(selector: string): T => {
  const found = document.querySelector<T>(selector);
  expect(found, selector).not.toBeNull();
  return found!;
};
const click = (selector: string): void => { one<HTMLElement>(selector).click(); };
const open = async (pane: SettingsPane): Promise<void> => { await page.show(pane); await flush(); };
function pressDimmedArea(): void {
  page.el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerId: 1, isPrimary: true }));
  page.el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 1, isPrimary: true }));
  page.el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
}

beforeEach(() => {
  vi.resetAllMocks(); listeners.clear(); setLocale("en");
  stored = { stt_engine: "cloud", next_message_prediction: true, monthly_limit_usd: null };
  closeSettings.mockImplementation(() => { page.hide(); page.el.hidden = true; });
  api.settingsGet.mockImplementation(async () => ({ settings: { ...stored } }));
  api.settingsSet.mockImplementation(async (key: string, value: unknown) => {
    stored = { ...stored, [key]: value };
    const settings = { ...stored };
    queueMicrotask(() => send({ type: "SettingsChanged" } as MainEvent));
    return { settings };
  });
  api.secretsStatus.mockResolvedValue({ has_key: true });
  api.statusGet.mockImplementation(async () => ({ openrouter: null, spend: { month_usd: 3, today_usd: 0, limit_usd: stored.monthly_limit_usd, forecast_usd: 6, daily: [] } }));
  api.audioDevices.mockResolvedValue({ devices: [], selected: null });
  api.core.mockImplementation(async (method: string) => method === "safety.rules.list" ? { rules: [] } : method === "vault.list" ? { entries: [] } : {});
  api.keyboardHasAltgr.mockResolvedValue(false);
  api.microphonePermission.mockResolvedValue(null);
  api.accessibilityAccess.mockResolvedValue(null);
  api.languagesList.mockResolvedValue({ groups: [] });
  api.modelsLocal.mockResolvedValue({ models: [] });
  api.modelsCatalog.mockResolvedValue({ llm: [], stt: [], source: "builtin", fetched_at_ms: null, replaced: [] });
  api.providersKinds.mockResolvedValue({ kinds: [] });
  api.providersList.mockResolvedValue({ providers: [] });
  api.brainsCli.mockResolvedValue({ clis: [] });
  api.chatgptStatus.mockResolvedValue({ signed_in: false });
  api.chatgptModels.mockResolvedValue({ models: [] });
  api.usageAllowances.mockResolvedValue({ brains: [] });
  api.keepAwakeGet.mockResolvedValue(false);
  for (const read of [api.usageAnalytics, api.usageByTool, api.membersList, api.toolsetsList, api.connectorsStatus, api.integrationsAudit, api.integrationsInventory, api.integrationsCatalog, api.servicesStatus])
    read.mockImplementation(offline);
});
afterEach(() => { clearLayerForward(); page?.hide(); document.body.innerHTML = ""; setLocale("zh-TW"); });

const PREDICTION = '.tg[data-k="next-message-prediction"]';

test("a switch pressed while the microphones are still being read keeps its new state", async () => {
  create();
  await page.preload();
  let microphonesRead = (): void => {};
  api.audioDevices.mockImplementationOnce(() => new Promise(resolve => { microphonesRead = () => resolve({ devices: [], selected: null }); }));
  const opening = page.show("general");
  await flush();
  expect(one(PREDICTION).hasAttribute("disabled")).toBe(false);
  expect(one(PREDICTION).getAttribute("aria-checked")).toBe("true");
  click(PREDICTION); await flush();
  expect(stored.next_message_prediction).toBe(false);
  expect(one(PREDICTION).getAttribute("aria-checked")).toBe("false");
  microphonesRead(); await opening; await flush();
  expect(stored.next_message_prediction).toBe(false);
  expect(one(PREDICTION).getAttribute("aria-checked")).toBe("false");
});

test("a press beside Settings asks before it leaves a vault entry being written", async () => {
  create();
  await open("safety");
  click('[data-vault="new"]');
  click('#app-popover [data-value="contact"]');
  one<HTMLInputElement>("#vault-value-address").value = "1 Example Road";
  pressDimmedArea(); await flush();
  expect(closeSettings).not.toHaveBeenCalled();
  click('.vault-unsaved [data-dlg="discard"]'); await flush();
  expect(closeSettings).toHaveBeenCalledOnce();
});

async function writeConnector(): Promise<void> {
  await open("connections");
  click('[data-k="conn-add"]');
  click('#app-popover [data-value="custom"]'); await flush();
  for (const [id, words] of [["#conn-name", "Notes"], ["#conn-command", "npx"], ["#conn-args", "-y\nnotes-server"]] as const) {
    const field = one<HTMLInputElement | HTMLTextAreaElement>(id);
    field.value = words;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }
}
async function writtenConnector(): Promise<string[]> {
  if (page.el.hidden) { page.el.hidden = false; await open("connections"); }
  return ["#conn-name", "#conn-command", "#conn-args"].map(id => document.querySelector<HTMLInputElement | HTMLTextAreaElement>(id)?.value ?? "gone");
}
const WRITTEN = ["Notes", "npx", "-y\nnotes-server"];

test("a press beside Settings keeps a connector being set up, and closes Settings when nothing was written", async () => {
  create();
  await writeConnector();
  pressDimmedArea(); await flush();
  expect(closeSettings).not.toHaveBeenCalled();
  expect(await writtenConnector()).toEqual(WRITTEN);
  click('[data-conn="form-cancel"]'); await flush();
  pressDimmedArea(); await flush();
  expect(closeSettings).toHaveBeenCalledOnce();
});

test("the close button keeps a connector being set up after it was tested too", async () => {
  api.integrationsTest.mockResolvedValue({ ok: false, tools: [], error: "not found" });
  create();
  await writeConnector();
  click('[data-conn="test-draft"]'); await flush();
  expect(await writtenConnector()).toEqual(WRITTEN);
  click('.modal > [data-act="close"]'); await flush();
  expect(await writtenConnector()).toEqual(WRITTEN);
});

const PACK = { key: "pack:2", name: "Research", kind: "pack", source: "example/research", description: "", version: "", enabled: true, access: "all", updatable: true,
  skills: [{ id: 4, name: "check-sources", description: "", enabled: true }, { id: 5, name: "weekly-notes", description: "", enabled: true }] };
async function renameWhileUpdatesAreChecked(checked: Promise<unknown>): Promise<HTMLInputElement> {
  const core = api.core.getMockImplementation()!;
  api.core.mockImplementation(async (method: string, params: Record<string, unknown> = {}) => {
    if (method === "skills.library.list") { if (params.check) await checked; return { packages: [structuredClone(PACK)], members: [] }; }
    if (method === "members.skills.read") return { text: "Check every source." };
    return core(method, params);
  });
  await open("skills");
  click('[data-skl="open"][data-key="pack:2"]');
  click('[data-skl="open-skill"][data-id="4"]'); await flush();
  click('[data-skl="skill-rename"][data-id="4"]');
  return one<HTMLInputElement>("#skl-rename");
}

test("a skill's new name stays while it is typed when the check for updates comes back, and is saved on leaving the field", async () => {
  let updatesChecked = (_: unknown): void => {};
  create();
  const field = await renameWhileUpdatesAreChecked(new Promise(resolve => { updatesChecked = resolve; }));
  field.value = "verify-every-source";
  field.dispatchEvent(new InputEvent("input", { bubbles: true }));
  updatesChecked(null); await flush();
  expect(one<HTMLInputElement>("#skl-rename").value).toBe("verify-every-source");
  one("#skl-rename").dispatchEvent(new FocusEvent("focusout", { bubbles: true })); await flush();
  expect(api.core).toHaveBeenCalledWith("skills.library.update", { key: "pack:2", rename: { id: 4, name: "verify-every-source" } });
});

const LIMIT = "#app-popover #limit-input";
const type = (words: string): void => {
  const field = one<HTMLInputElement>(LIMIT);
  field.focus(); field.value = words; field.dispatchEvent(new Event("input", { bubbles: true }));
};

test("an amount the app cannot read is said when the limit is closed, and one with a decimal comma is stored", async () => {
  create();
  await open("usage");
  click('[data-act="usage-cap"]');
  click('#app-popover [data-cap-mode="set"]');
  type("1,000");
  one(LIMIT).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); await flush();
  expect(document.querySelector("#app-popover")).toBeNull();
  expect([stored.monthly_limit_usd, document.querySelector(".toast")?.textContent]).toEqual([null, expect.stringContaining("Enter a number")]);
  click('[data-act="usage-cap"]');
  click('#app-popover [data-cap-mode="set"]');
  type("7,50");
  one(LIMIT).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); await flush();
  expect(stored.monthly_limit_usd).toBe(7.5);
});
