// @vitest-environment happy-dom
import { startComposition } from "../test-support/composition";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { navInputs, pressLayer } from "../test-support/nav-layer-input";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({
  secretsStatus: vi.fn(),
  secretsSetOpenrouterKey: vi.fn(),
  integrationsCatalog: vi.fn(),
  integrationsInventory: vi.fn(),
  integrationsConnect: vi.fn(),
  integrationsConnectCancel: vi.fn(),
  connectorsStatus: vi.fn(),
  connectorsCatalog: vi.fn(),
  connectorsConnect: vi.fn(),
  connectorsSetKey: vi.fn(),
  integrationsAdd: vi.fn(),
  servicesStatus: vi.fn(),
  settingsGet: vi.fn(),
  settingsSet: vi.fn(),
  brainsCli: vi.fn(),
  providersKinds: vi.fn(),
  providersList: vi.fn(),
  providersTest: vi.fn(),
  providersAdd: vi.fn(),
  chatgptStatus: vi.fn(),
  chatgptSignIn: vi.fn(),
  chatgptCancel: vi.fn(),
  chatgptModels: vi.fn(),
  mainWindowForward: vi.fn(),
  brainsCliLogin: vi.fn(),
  openExternalUrl: vi.fn(),
  membersList: vi.fn(),
  membersUpdate: vi.fn(),
  membersCreate: vi.fn(),
  membersGreet: vi.fn(),
}));
vi.mock("../api", () => api);
const chosen = vi.hoisted(() => ({ language: "fr" }));
vi.mock("../language-picker", async (original) => ({
  ...(await original<typeof import("../language-picker")>()),
  openLanguagePicker: (_button: unknown, _choices: unknown, _current: unknown, pick: (value: string) => void) => pick(chosen.language),
}));

import { setLocale } from "../i18n";
import type { AppContext } from "../types";
import { mountOnboarding } from "./mount";

const WORDS = { "zh-TW": "", en: "", ja: "" };
const entry = (id: string, name: string, over = {}) => ({
  id, name, publisher: "", url: "", category: "", icon: null, popular: true, summary: WORDS, about: WORDS,
  examples: { "zh-TW": [], en: [], ja: [] }, server_id: null as string | null, ...over,
});
const cli = (id: string, over = {}) => ({ id, name: id, installed: true, logged_in: true, disconnected: false, available: true, version: "1.0.0", login_command: "", models: [], ...over });
const option = { id: "builtin", needs_key: false, has_key: false, key_optional: false };
const serviceStatus = () => ({
  search: { enabled: true, service: "builtin", options: [option] },
  read: { enabled: true, service: "builtin", options: [option] },
  pdf: { enabled: true, service: "builtin", options: [option] },
  vision: { enabled: true, model: "", resolved_model: "x", supports_images: true },
});

let root: HTMLElement;
let setDevice: ReturnType<typeof vi.fn>;
let done: ReturnType<typeof vi.fn>;
const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const press = async (selector: string): Promise<void> => {
  const target = root.querySelector<HTMLElement>(selector);
  if (!target) throw new Error(`nothing to press: ${selector}`);
  target.click();
  await flush();
};
let connectionsChanged: () => void;
const open = async (): Promise<void> => {
  const app = {
    device: () => ({ ui_language: "en", onboarded: false }),
    setDevice,
    onEvent: (receive: (event: { type: "ConnectionsChanged" }) => void) => {
      connectionsChanged = () => receive({ type: "ConnectionsChanged" });
      return () => {};
    },
  } as unknown as AppContext;
  mountOnboarding(root, { onDone: done as never }, app);
  await flush();
};
const text = (selector: string): string => root.querySelector(selector)?.textContent ?? "";
const nameFirst = (name: string): void => {
  const field = root.querySelector<HTMLInputElement>("#ob-first-name")!;
  field.value = name;
  field.dispatchEvent(new Event("input", { bubbles: true }));
};
const toTools = async (): Promise<void> => {
  await press('[data-ob="next"]');
  nameFirst("Mochi");
  await press('[data-ob="next"]');
};

test.each(navInputs)("%s can retrace guide steps, and back at the first step leaves the guide where it is", async input => {
  await open();
  pressLayer(input, "forward");
  expect(root.dataset.step).toBe("welcome");
  await press('[data-ob="next"]');
  pressLayer(input);
  expect(root.dataset.step).toBe("welcome");
  pressLayer(input, "forward");
  expect(root.dataset.step).toBe("slime");
  pressLayer(input);
  pressLayer(input);
  expect(root.dataset.step).toBe("welcome");
  expect(done).not.toHaveBeenCalled();
  expect(setDevice).not.toHaveBeenCalledWith({ onboarded: true });
});

beforeEach(() => {
  setLocale("en");
  document.body.innerHTML = '<div id="ob" class="ob"></div>';
  root = document.getElementById("ob")!;
  setDevice = vi.fn().mockResolvedValue(undefined);
  done = vi.fn();
  for (const fn of Object.values(api)) fn.mockReset();
  api.secretsStatus.mockResolvedValue({ has_key: false });
  api.brainsCli.mockResolvedValue({ clis: [cli("claude"), cli("codex", { available: false }), cli("gemini", { installed: false, available: false })] });
  api.providersKinds.mockResolvedValue({ kinds: [] });
  api.providersList.mockResolvedValue({ providers: [] });
  api.chatgptStatus.mockResolvedValue({ signed_in: false });
  api.integrationsCatalog.mockResolvedValue({ services: [entry("notion", "Notion"), entry("github", "GitHub")] });
  api.integrationsInventory.mockResolvedValue({ state: "complete", count: 2, apps: ["composio:gmail", "srv-notion"].map(id => ({ id, name: id, state: "ready", enabled: true, tools: 1, connected: true })) });
  api.connectorsStatus.mockResolvedValue({ composio_configured: true, connectors: [] });
  api.connectorsCatalog.mockResolvedValue({ items: [{ slug: "gmail", name: "Gmail", description: "", logo: "", categories: ["communication"], needs: "sign_in", no_auth: false }], categories: [] });
  api.connectorsConnect.mockResolvedValue({ connected: true, connector: { id: "composio:gmail" } });
  api.integrationsConnect.mockResolvedValue({ connected: true, server: { id: "srv-notion" } });
  api.servicesStatus.mockResolvedValue(serviceStatus());
  api.settingsGet.mockResolvedValue({ settings: {} });
  api.settingsSet.mockResolvedValue({ settings: { web_read_enabled: false } });
  api.mainWindowForward.mockResolvedValue(undefined);
  api.membersList.mockResolvedValue({ members: [{ id: 0, name: "Raphael", avatar: "" }], groups: [] });
  api.membersUpdate.mockResolvedValue({ member: { id: 0 } });
  api.membersCreate.mockResolvedValue({ member: { id: 7, chief: true }, routine_offer: null });
});
afterEach(() => {
  root.replaceChildren();
  setLocale("zh-TW");
});

test("the guide connects a provider by testing its form before saving and updates the tool tile", async () => {
  const kind = { kind: "openai", name: "OpenAI", group: "official", fields: ["key"], available: true };
  const provider = { id: "p1", kind: "openai", name: "OpenAI", has_key: true, enabled: true, status: "ok", models: 1 };
  api.providersKinds.mockResolvedValue({ kinds: [kind] });
  api.providersTest.mockResolvedValue({ ok: true, models: 1, found: [{ id: "gpt-x", name: "GPT X" }] });
  api.providersAdd.mockResolvedValue({ provider });
  await open(); await toTools();
  await press('[data-pv="add"][data-id="openai"]');
  const key = root.querySelector<HTMLInputElement>('input[type="password"]')!;
  key.value = "guide-key";
  key.dispatchEvent(new Event("input", { bubbles: true }));
  await press('[data-pv="connect"]');
  expect(api.providersTest).toHaveBeenCalledExactlyOnceWith({ kind: "openai", key: "guide-key" });
  expect(api.providersAdd).toHaveBeenCalledExactlyOnceWith({ kind: "openai", key: "guide-key" });
  expect(api.providersTest.mock.invocationCallOrder[0]).toBeLessThan(api.providersAdd.mock.invocationCallOrder[0]);
  expect(text(".pv-model-list")).toContain("GPT X");
  await press('[data-pv="close"]');
  expect(root.querySelector('[data-item="provider:openai"].on [data-pv="add"]')).not.toBeNull();
});

test.each(["paste", "file"])("the guide accepts a service account by %s in the provider dialog", async (method) => {
  const kind = { kind: "vertex", name: "Vertex AI", group: "official", fields: ["service_account", "project", "location"], available: true };
  const provider = { id: "p2", kind: "vertex", name: "Vertex AI", has_key: true, enabled: true, status: "ok", models: 0 };
  const account = '{"client_email":"test@example.com","private_key":"guide-account"}';
  api.providersKinds.mockResolvedValue({ kinds: [kind] });
  api.providersTest.mockResolvedValue({ ok: true, models: 0, found: [] });
  api.providersAdd.mockResolvedValue({ provider });
  await open(); await toTools();
  await press('[data-pv="add"][data-id="vertex"]');
  const project = root.querySelector<HTMLInputElement>('[id$="-project"]')!;
  project.value = "guide-project";
  project.dispatchEvent(new Event("input", { bubbles: true }));
  if (method === "paste") {
    const field = root.querySelector<HTMLTextAreaElement>(".pv-account textarea")!;
    field.value = account;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  } else {
    const field = root.querySelector<HTMLInputElement>(".pv-file")!;
    Object.defineProperty(field, "files", { value: [new File([account], "service.json")] });
    field.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
  }
  expect(text(".pv-setup")).toContain("Configured");
  await press('[data-pv="connect"]');
  expect(api.providersTest).toHaveBeenCalledExactlyOnceWith({ kind: "vertex", service_account: account, project: "guide-project", location: "us-central1" });
  expect(root.querySelector("#pv-model-search")).not.toBeNull();
});

describe("the guide", () => {
  test("the language chosen on the welcome is the language dictation listens for, not a fixed 繁體中文 (R-DEFAULT-03)", async () => {
    await open();
    for (const [language, spoken] of [["fr", "fr-FR"], ["ja", "ja-JP"], ["en", "en-US"], ["zh-TW", "zh-TW"]] as const) {
      chosen.language = language;
      api.settingsSet.mockClear();
      await press('[data-ob="lang"]');
      expect(setDevice).toHaveBeenLastCalledWith({ ui_language: language });
      expect(api.settingsSet).toHaveBeenCalledWith("languages", [spoken]);
    }
    chosen.language = "de";
    api.settingsSet.mockRejectedValueOnce(new Error("the core is not running"));
    await press('[data-ob="lang"]');
    expect(setDevice).toHaveBeenLastCalledWith({ ui_language: "de" });
  });

  test("opens on the welcome, with nothing to go back to on a first run", async () => {
    await open();
    expect(root.dataset.step).toBe("welcome");
    expect(root.querySelector('[data-ob="back"]')).toBeNull();
    expect(text('[data-ob="next"]')).toBe("Start");
    expect(root.querySelector(".ob-card .ob-brand .slime-surface")).not.toBeNull();
    expect(root.querySelector(".ob-foot")).toBeNull();
    expect(document.activeElement).toBe(root.querySelector("h2"));
    expect(root.querySelector(".ob-aside, .ob-top")).toBeNull();
  });

  test("walks the three choices in order in one card, with no progress bar and no side", async () => {
    await open();
    await toTools();
    expect(root.dataset.step).toBe("tools");
    expect(root.querySelectorAll(".ob-card")).toHaveLength(1);
    expect(root.querySelector(".ob-card .ob-brand")).toBeNull();
    expect(root.querySelector(".ob-card .ob-floaters .slime-surface")).not.toBeNull();
    expect(root.querySelector(".ob-aside, .ob-bar-steps")).toBeNull();
    await press('[data-ob="next"]');
    expect(root.dataset.step).toBe("services");
    await press('[data-ob="next"]');
    expect(root.dataset.step).toBe("abilities");
    await press('[data-ob="back"]');
    expect(root.dataset.step).toBe("services");
  });

  test("the welcome has its start button and no foot, and every later step a pair of round buttons, the way back before the way on", async () => {
    await open();
    const foot = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>(".ob-foot .btn")];
    expect(foot()).toHaveLength(0);
    expect(root.querySelector(".ob-foot")).toBeNull();
    expect(text('[data-ob="next"]')).toBe("Start");
    for (const step of ["slime", "tools", "services", "abilities"]) {
      if (step === "tools") nameFirst("Mochi");
      await press('[data-ob="next"]');
      expect(root.dataset.step).toBe(step);
      const [back, primary, ...more] = foot();
      expect(more).toHaveLength(0);
      expect(root.querySelector(".ob-foot .ob-actions")!.classList.contains("ob-pair")).toBe(true);
      expect(back!.dataset.ob).toBe("back");
      expect(primary!.dataset.ob).toBe("next");
      expect(primary!.classList.contains("pri")).toBe(true);
      for (const control of [back!, primary!]) {
        expect(control.classList.contains("icon")).toBe(true);
        expect(control.textContent).toBe("");
        expect(control.querySelectorAll("svg.i")).toHaveLength(1);
        expect(control.getAttribute("title")).toBe(control.getAttribute("aria-label"));
      }
      expect(back!.getAttribute("aria-label")).toBe("Back");
      expect(primary!.getAttribute("aria-label")).toBe(step === "abilities" ? "Start using Raphael" : "Next");
      expect(back!.classList.contains("back-button")).toBe(true);
      expect(primary!.classList.contains("ob-tri")).toBe(step !== "abilities");
      expect(back!.querySelector("svg.i")!.innerHTML).not.toBe(primary!.querySelector("svg.i")!.innerHTML);
    }
  });

  test("the back button goes back one step, and the way on keeps its name", async () => {
    await open();
    await toTools();
    await press('[data-ob="next"]');
    expect(root.dataset.step).toBe("services");
    expect(root.querySelector('[data-ob="next"]')!.getAttribute("aria-label")).toBe("Next");
    await press('.ob-foot [data-ob="back"]');
    expect(root.dataset.step).toBe("tools");
    await press('.ob-foot [data-ob="back"]');
    expect(root.dataset.step).toBe("slime");
    expect(root.querySelector<HTMLInputElement>("#ob-first-name")!.value).toBe("Mochi");
    await press('.ob-foot [data-ob="back"]');
    expect(root.dataset.step).toBe("welcome");
    expect(root.querySelector('[data-ob="back"]')).toBeNull();
  });

  test("finishing the guide stops the service input listener on its reusable root", async () => {
    await open();
    await toTools();
    for (let i = 0; i < 3; i++) await press('[data-ob="next"]');
    expect(done).toHaveBeenCalledOnce();
    root.innerHTML = '<div data-svc-line><input value="test"><button data-svc="save" disabled></button></div>';
    root.querySelector("input")!.dispatchEvent(new Event("input", { bubbles: true }));
    expect(root.querySelector("button")!.disabled).toBe(true);
  });

  test("a first run saves onboarded once, on the last step, and tells who opened it", async () => {
    await open();
    await toTools();
    for (let i = 0; i < 2; i++) await press('[data-ob="next"]');
    expect(setDevice).not.toHaveBeenCalled();
    expect(root.querySelector('[data-ob="next"]')!.getAttribute("aria-label")).toBe("Start using Raphael");
    await press('[data-ob="next"]');
    expect(setDevice).toHaveBeenCalledTimes(1);
    expect(setDevice).toHaveBeenCalledWith({ onboarded: true });
    expect(done).toHaveBeenCalledWith({ finished: true });
    expect(root.children).toHaveLength(0);
  });

  test.each([["openai/gpt-6-luna?effort=low", [[0]]], ["?effort=low", []], [undefined, []]])(
    "at its end Raphael begins its own welcome when an answer model is chosen (%s)", async (agent_model, greeted) => {
      api.settingsGet.mockResolvedValue({ settings: { agent_model } });
      api.membersGreet.mockRejectedValue(new Error("a greeting is running"));
      await open();
      await toTools();
      for (let i = 0; i < 2; i++) await press('[data-ob="next"]');
      expect(api.membersGreet).not.toHaveBeenCalled();
      await press('[data-ob="next"]');
      expect(api.membersGreet.mock.calls).toEqual(greeted);
      expect(done).toHaveBeenCalledWith({ finished: true });
    });

  test("a failed save keeps the guide open and says why", async () => {
    api.settingsGet.mockResolvedValue({ settings: { agent_model: "openai/gpt-6-luna" } });
    setDevice.mockRejectedValue(new Error("disk full"));
    await open();
    await toTools();
    for (let i = 0; i < 3; i++) await press('[data-ob="next"]');
    expect(done).not.toHaveBeenCalled();
    expect(api.membersGreet).not.toHaveBeenCalled();
    expect(root.querySelector('[data-ob="next"]')!.hasAttribute("disabled")).toBe(false);
  });
});

describe("the first slime", () => {
  test("its name is the owner's to give: the built-in one is never in the field, and the way on waits for one", async () => {
    await open();
    await press('[data-ob="next"]');
    expect(root.dataset.step).toBe("slime");
    expect(root.querySelector("h2")!.textContent).toBe("Name your first slime");
    const field = root.querySelector<HTMLInputElement>("#ob-first-name")!;
    expect(field.value).toBe("");
    expect(field.maxLength).toBe(16);
    const next = (): HTMLButtonElement => root.querySelector<HTMLButtonElement>('[data-ob="next"]')!;
    expect(next().disabled).toBe(true);
    nameFirst("   ");
    expect(next().disabled).toBe(true);
    nameFirst("Mochi");
    expect(next().disabled).toBe(false);
    expect(root.querySelector(".ob-first-face .slime-surface")).not.toBeNull();
  });

  test("its look starts as the first blue slime, and a press in the members' picker dresses it at once", async () => {
    await open();
    await press('[data-ob="next"]');
    expect(root.querySelector('.ob-first-picker [aria-pressed="true"]')!.getAttribute("data-slime-character")).toBe("blue-plain");
    const before = root.querySelector(".ob-first-face")!.innerHTML;
    await press('.ob-first-picker [data-slime-character="horns-red"]');
    expect(root.querySelector(".ob-first-face")!.innerHTML).not.toBe(before);
    expect(root.querySelector('.ob-first-picker [data-slime-character="horns-red"]')!.getAttribute("aria-pressed")).toBe("true");
  });

  test("Enter does the same as the way on: the first slime is made with the name and the slime chosen", async () => {
    await open();
    await press('[data-ob="next"]');
    await press('.ob-first-picker [data-slime-character="horns-red"]');
    nameFirst("  Mochi  ");
    root.querySelector<HTMLInputElement>("#ob-first-name")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
    expect(api.membersCreate).toHaveBeenCalledExactlyOnceWith({ name: "Mochi", avatar: "slime:horns-red" });
    expect(root.dataset.step).toBe("tools");
    await press('.ob-foot [data-ob="back"]');
    await press('[data-ob="next"]');
    expect(api.membersCreate).toHaveBeenCalledTimes(1);
    expect(api.membersUpdate).not.toHaveBeenCalled();
  });

  test("a save that ends after the owner went back, and came here again, does not move the new visit on", async () => {
    let saved!: (value: unknown) => void;
    api.membersCreate.mockReturnValue(new Promise(resolve => { saved = resolve; }));
    await open();
    await press('[data-ob="next"]');
    nameFirst("Mochi");
    await press('[data-ob="next"]');
    await press('.ob-foot [data-ob="back"]');
    expect(root.dataset.step).toBe("welcome");
    await press('[data-ob="next"]');
    expect(root.dataset.step).toBe("slime");
    saved({ member: { id: 7 }, routine_offer: null });
    await flush();
    expect(root.dataset.step).toBe("slime");
    expect(root.querySelector<HTMLInputElement>("#ob-first-name")!.disabled).toBe(false);
  });

  test("forward by the mouse past the first slime keeps a changed name first, as the way on does", async () => {
    await open();
    await toTools();
    pressLayer("mouse");
    expect(root.dataset.step).toBe("slime");
    nameFirst("Kiri");
    pressLayer("mouse", "forward");
    await flush();
    expect(api.membersUpdate).toHaveBeenLastCalledWith(7, { name: "Kiri", avatar: "slime:blue-plain" });
    expect(root.dataset.step).toBe("tools");
  });

  test("a refused name keeps the step and says why", async () => {
    api.membersCreate.mockRejectedValue(new Error("the core is not running"));
    await open();
    await toTools();
    expect(root.dataset.step).toBe("slime");
    expect(root.querySelector<HTMLButtonElement>('[data-ob="next"]')!.disabled).toBe(false);
  });

  test("a name the owner already gave stands in the field, and its slime in the picker", async () => {
    api.membersList.mockResolvedValue({ members: [{ id: 0, name: "Raphael", avatar: "", raphael: true }, { id: 4, name: "Mochi", avatar: "slime:horns-red", chief: true }], groups: [], team_context: { primary_id: 4 } });
    await open();
    await press('[data-ob="next"]');
    expect(root.querySelector<HTMLInputElement>("#ob-first-name")!.value).toBe("Mochi");
    expect(root.querySelector('.ob-first-picker [aria-pressed="true"]')!.getAttribute("data-slime-character")).toBe("horns-red");
    await press('[data-ob="next"]');
    expect(api.membersUpdate).not.toHaveBeenCalled();
    expect(api.membersCreate).not.toHaveBeenCalled();
    expect(root.dataset.step).toBe("tools");
  });
});

describe("step 1: the AI tools", () => {
  test("shows the accounts as the settings do, and asks for no OpenRouter key of its own", async () => {
    await open();
    await toTools();
    expect([...root.querySelectorAll(".ob-tile")].map((el) => (el as HTMLElement).dataset.item)).toEqual(["claude", "codex", "gemini", "cursor", "copilot"]);
    expect(root.querySelector('[data-item="claude"].on .ob-tick')).not.toBeNull();
    expect(root.querySelector('#ob-key-input, [data-ob="key-replace"]')).toBeNull();
    expect(api.secretsSetOpenrouterKey).not.toHaveBeenCalled();
  });

  test("the search narrows the tools in place and keeps its caret", async () => {
    await open();
    await toTools();
    const find = root.querySelector<HTMLInputElement>("#ob-tools-find")!;
    const commit = startComposition(find, "clau");
    expect(root.querySelector("#ob-tools-find")).toBe(find);
    commit();
    expect([...root.querySelectorAll(".ob-tile")].map((el) => (el as HTMLElement).dataset.item)).toEqual(["claude"]);
    expect(root.querySelector("#ob-tools-find")).toBe(find);
  });

  test("the guide waits for composition before translating the tool search and keeps its selection", async () => {
    await open();
    await toTools();
    const field = () => root.querySelector<HTMLInputElement>("#ob-tools-find")!;
    const before = field();
    const commit = startComposition(before, "clau");
    before.setSelectionRange(1, 3);
    setLocale("ja");
    expect(field()).toBe(before);
    commit(); await flush();
    expect(field()).not.toBe(before);
    expect(document.activeElement).toBe(field());
    expect([field().value, field().selectionStart, field().selectionEnd]).toEqual(["clau", 1, 3]);
  });

  test("a command-line tool that is installed but signed out connects through the account controller", async () => {
    api.brainsCliLogin.mockResolvedValue({ started: true });
    await open();
    await toTools();
    await press('[data-cli="codex"]');
    expect(api.brainsCliLogin).toHaveBeenCalledWith("codex");
  });

  test("a tool that is not installed opens its install page", async () => {
    api.openExternalUrl.mockResolvedValue(undefined);
    await open();
    await toTools();
    await press('[data-cli="gemini"]');
    expect(api.openExternalUrl).toHaveBeenCalledWith(expect.stringContaining("antigravity"));
  });
});

test("the first name stays locked until the save ends and is editable again on failure", async () => {
  let fail!: (reason: Error) => void;
  api.membersCreate.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
  await open();
  await press('[data-ob="next"]');
  nameFirst("Mochi");
  const field = root.querySelector<HTMLInputElement>("#ob-first-name")!;
  await press('[data-ob="next"]');
  expect(field.disabled).toBe(true);
  expect(root.querySelector("#ob-first-name")).toBe(field);
  fail(new Error("unavailable"));
  await flush();
  expect(root.dataset.step).toBe("slime");
  expect(field.disabled).toBe(false);
  expect(field.value).toBe("Mochi");
  nameFirst("Bean");
  await press('[data-ob="next"]');
  expect(api.membersCreate).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Bean" }));
  expect(root.dataset.step).toBe("tools");
});

describe("step 2: the services", () => {
  const toServices = async (): Promise<void> => {
    await open();
    await toTools();
    await press('[data-ob="next"]');
  };

  test("inventory changes wait for sign-in success, failure or cancellation and follow a return to services", async () => {
    api.integrationsCatalog.mockResolvedValueOnce({ services: [entry("notion", "Notion", { server_id: "srv-notion" })] });
    api.integrationsConnectCancel.mockResolvedValue({ cancelled: true });
    await toServices();
    const tick = () => root.querySelector('[data-item="notion"] .ob-tick');
    for (const end of ["cancel", "fail", "done"]) {
      expect(tick()).toBeTruthy();
      let finish!: (value: unknown) => void;
      api.connectorsConnect.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      await press('[data-item="gmail"][data-ob="conn-login"]');
      api.integrationsInventory.mockClear().mockResolvedValueOnce({ state: "complete", count: 0, apps: [] });
      connectionsChanged();
      connectionsChanged();
      expect(api.integrationsInventory).not.toHaveBeenCalled();
      if (end === "cancel") await press('[data-ob="conn-cancel"]');
      else finish({ connected: end === "done", error: "denied" });
      await flush();
      expect(api.integrationsInventory).toHaveBeenCalledOnce();
      expect(tick()).toBeNull();
      await press('[data-ob="back"]');
      connectionsChanged();
      expect(api.integrationsInventory).toHaveBeenCalledOnce();
      await press('[data-ob="next"]');
      expect(tick()).toBeTruthy();
    }
  });

  test("a failed server save releases a deferred inventory read", async () => {
    let fail!: (error: Error) => void;
    api.integrationsAdd.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    await toServices();
    const find = root.querySelector<HTMLInputElement>("#ob-find")!;
    find.value = "n8n";
    find.dispatchEvent(new Event("input", { bubbles: true }));
    await press('[data-ob="server-open"]');
    root.querySelector<HTMLInputElement>("#ob-server-url")!.value = "https://example.com";
    await press('[data-ob="server-add"]');
    api.integrationsInventory.mockClear();
    connectionsChanged();
    expect(api.integrationsInventory).not.toHaveBeenCalled();
    fail(new Error("unavailable"));
    await flush();
    expect(api.integrationsInventory).toHaveBeenCalledOnce();
  });

  test("offers the popular apps of the store, managed ones first among the popular", async () => {
    await toServices();
    expect([...root.querySelectorAll("[data-ob-services] .ob-tile")].map((el) => (el as HTMLElement).dataset.item)).toEqual(["gmail", "notion", "github"]);
  });

  test("a managed app signs in through the managed connector and says connected", async () => {
    await toServices();
    await press('[data-item="gmail"][data-ob="conn-login"]');
    expect(api.connectorsConnect).toHaveBeenCalledWith("gmail");
    expect(root.querySelector('[data-item="gmail"].on .ob-tick')).not.toBeNull();
    expect(root.querySelector('[data-item="notion"][data-ob="conn-login"]')).not.toBeNull();
  });

  test("a new sign-in says Saved only until its first inventory answer", async () => {
    await toServices();
    let answer!: (inventory: unknown) => void;
    api.integrationsInventory.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    await press('[data-item="notion"][data-ob="conn-login"]');
    expect(text('[data-item="notion"] [role="status"]')).toBe("Saved");
    answer({ state: "complete", count: 0, apps: [{ id: "srv-notion", state: "needs_sign_in", connected: false }] });
    await flush();
    expect(text('[data-item="notion"]')).toContain("Sign-in needed");
    api.integrationsInventory.mockReturnValueOnce(new Promise(() => {}));
    await press('[data-item="notion"] [data-ob="conn-login"]');
    expect(root.querySelector('[data-item="notion"] .spin[role="status"]')).toBeTruthy();
    expect(text('[data-item="notion"]')).not.toContain("Saved");
  });

  test("a built-in app signs in through the store's own call", async () => {
    await toServices();
    await press('[data-item="notion"][data-ob="conn-login"]');
    expect(api.integrationsConnect).toHaveBeenCalledWith({ catalog_id: "notion" });
    expect(root.querySelector('[data-item="notion"].on .ob-tick')).not.toBeNull();
  });

  test("renewing a built-in sign-in uses the existing server and shows the wait", async () => {
    api.integrationsCatalog.mockResolvedValueOnce({ services: [entry("notion", "Notion", { server_id: "srv-notion" })] });
    api.integrationsInventory.mockResolvedValueOnce({ state: "complete", count: 0, apps: [
      { id: "srv-notion", state: "needs_sign_in", connected: false },
    ] });
    await toServices();
    api.integrationsConnect.mockReturnValueOnce(new Promise(() => {}));
    await press('[data-item="notion"] [data-ob="conn-login"]');
    expect(api.integrationsConnect).toHaveBeenCalledWith({ id: "srv-notion" });
    expect(root.querySelector('[data-ob="conn-cancel"]')).toBeTruthy();
  });

  test("an existing service waits for inventory in its tile before showing a check", async () => {
    let answer!: (inventory: unknown) => void;
    api.integrationsCatalog.mockResolvedValueOnce({ services: [entry("notion", "Notion", { server_id: "srv-notion" })] });
    api.integrationsInventory.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    await toServices();
    expect(root.querySelector('[data-item="notion"] .spin[role="status"][aria-label]')).not.toBeNull();
    expect(root.querySelector('[data-item="notion"].on, [data-item="notion"] .ob-tick')).toBeNull();
    answer({ state: "complete", count: 1, apps: [{ id: "srv-notion", name: "Notion", state: "ready", tools: 1, connected: true }] });
    await flush();
    expect(root.querySelector('[data-item="notion"].on .ob-tick')).not.toBeNull();
  });

  test("a sign-in only earns a check from the current inventory and an unreadable app offers Retry", async () => {
    let earlier!: (inventory: unknown) => void;
    api.integrationsInventory.mockReturnValueOnce(new Promise(resolve => { earlier = resolve; }));
    await toServices();
    api.integrationsInventory.mockResolvedValueOnce({ state: "complete", count: 0, apps: [
      { id: "composio:gmail", name: "Gmail", state: "no_tools", enabled: true, tools: 0, connected: false },
    ] });
    await press('[data-item="gmail"][data-ob="conn-login"]');
    earlier({ state: "complete", count: 1, apps: [{ id: "composio:gmail", name: "Gmail", state: "ready", connected: true }] });
    await flush();
    expect(text('[data-item="gmail"] [role="status"]')).toBe("Every tool is off");
    expect(root.querySelector('[data-item="gmail"] .ob-tick')).toBeNull();
    api.integrationsInventory.mockRejectedValueOnce(new Error("unavailable"));
    await press('[data-item="notion"][data-ob="conn-login"]');
    expect(text('[data-item="notion"]')).toContain("Cannot be read");
    expect(root.querySelector('[data-item="notion"] .ob-tick, [data-item="notion"][data-ob="conn-login"]')).toBeNull();
    await press('[data-item="notion"] [data-ob="retry-inventory"]');
    expect(root.querySelector('[data-item="notion"].on .ob-tick')).not.toBeNull();
    expect(api.integrationsConnect).toHaveBeenCalledOnce();
  });

  test("a sign-in that did not come through is told, a cancelled one is not", async () => {
    api.integrationsConnect.mockResolvedValueOnce({ connected: false, error: "denied" });
    await toServices();
    await press('[data-item="notion"][data-ob="conn-login"]');
    expect(root.querySelector('[role="alert"]')).not.toBeNull();
    api.integrationsConnect.mockResolvedValueOnce({ connected: false, error: "cancelled" });
    await press('[data-item="github"][data-ob="conn-login"]');
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  test("the search narrows the tiles in place and keeps what was typed through a sign-in", async () => {
    await toServices();
    const find = root.querySelector<HTMLInputElement>("#ob-find")!;
    const commit = startComposition(find, "git");
    expect(root.querySelector("#ob-find")).toBe(find);
    commit();
    expect([...root.querySelectorAll("[data-ob-services] .ob-tile")].map((el) => (el as HTMLElement).dataset.item)).toEqual(["github"]);
    expect(root.querySelector("#ob-find")).toBe(find);
    await press('[data-item="github"][data-ob="conn-login"]');
    expect(root.querySelector<HTMLInputElement>("#ob-find")!.value).toBe("git");
    expect(root.querySelector('[data-item="github"].on .ob-tick')).not.toBeNull();
    expect(root.querySelector('[data-item="notion"]')).toBeNull();
    const again = root.querySelector<HTMLInputElement>("#ob-find")!;
    again.value = "zzz";
    again.dispatchEvent(new Event("input", { bubbles: true }));
    expect(root.querySelector("[data-ob-services] .ob-tile")).toBeNull();
    expect(text("[data-ob-services] .ob-state")).toBe("No service matches");
  });

  test("a catalog that cannot be read offers another try", async () => {
    api.integrationsCatalog.mockRejectedValueOnce(new Error("down")).mockRejectedValueOnce(new Error("down"));
    await toServices();
    expect(root.querySelector('[data-ob="conn-reload"]')).not.toBeNull();
    await press('[data-ob="conn-reload"]');
    expect(root.querySelector(".ob-tile")).not.toBeNull();
  });

  test("the store is read from the guide's first page, so the step opens on its apps and never on a lone spinner", async () => {
    await open();
    expect(root.dataset.step).toBe("welcome");
    expect(api.integrationsCatalog).toHaveBeenCalledTimes(1);
    expect(api.connectorsStatus).toHaveBeenCalledTimes(1);
    expect(api.connectorsCatalog).toHaveBeenCalledTimes(1);
    await press('[data-ob="next"]');
    nameFirst("Mochi");
    await press('[data-ob="next"]');
    await press('[data-ob="next"]');
    expect(root.dataset.step).toBe("services");
    expect(root.querySelector(".spin")).toBeNull();
    expect([...root.querySelectorAll("[data-ob-services] .ob-tile")].map((el) => (el as HTMLElement).dataset.item)).toEqual(["gmail", "notion", "github"]);
    expect(api.integrationsCatalog).toHaveBeenCalledTimes(1);
  });

  test("a step opened before the read has answered shows the spinner as a fallback, and the same read fills it", async () => {
    let answer!: (value: unknown) => void;
    api.integrationsCatalog.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await toServices();
    expect(root.querySelector("#ob-conn .spin")).not.toBeNull();
    expect(api.integrationsCatalog).toHaveBeenCalledTimes(1);
    answer({ services: [entry("notion", "Notion")] });
    await flush();
    expect(root.querySelector(".spin")).toBeNull();
    expect([...root.querySelectorAll("[data-ob-services] .ob-tile")].map((el) => (el as HTMLElement).dataset.item)).toEqual(["gmail", "notion"]);
    expect(api.integrationsCatalog).toHaveBeenCalledTimes(1);
  });

  test("a read that failed before the step is tried again when the step opens", async () => {
    api.integrationsCatalog.mockRejectedValueOnce(new Error("down"));
    await toServices();
    expect(api.integrationsCatalog).toHaveBeenCalledTimes(2);
    expect(root.querySelector(".ob-tile")).not.toBeNull();
  });

  test("saving Composio's key reads the store again behind the apps already shown, with no spinner between", async () => {
    api.connectorsStatus.mockResolvedValueOnce({ composio_configured: false, connectors: [] });
    api.connectorsSetKey.mockResolvedValue({ configured: true });
    await toServices();
    let answer!: (value: unknown) => void;
    api.integrationsCatalog.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await press('[data-ob="composio-open"]');
    const field = root.querySelector<HTMLInputElement>("#ob-composio-input")!;
    field.value = "ak_synthetic";
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
    expect(root.querySelector(".spin")).toBeNull();
    expect(root.querySelector('[data-item="notion"]')).not.toBeNull();
    answer({ services: [entry("notion", "Notion"), entry("github", "GitHub")] });
    await flush();
    expect([...root.querySelectorAll("[data-ob-services] .ob-tile")].map((el) => (el as HTMLElement).dataset.item)).toEqual(["gmail", "notion", "github"]);
  });

  test("a store that never answers offers another try instead of spinning on", async () => {
    vi.useFakeTimers();
    try {
      api.integrationsCatalog.mockReturnValueOnce(new Promise(() => {}));
      const opened = toServices();
      await vi.advanceTimersByTimeAsync(100);
      await opened;
      expect(root.querySelector("#ob-conn .spin")).not.toBeNull();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(root.querySelector('[data-ob="conn-reload"]')).not.toBeNull();
      root.querySelector<HTMLElement>('[data-ob="conn-reload"]')!.click();
      await vi.advanceTimersByTimeAsync(100);
      expect(root.querySelector(".ob-tile")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test("取消 stops the wait at once, even when the login never answers", async () => {
    api.integrationsConnect.mockReturnValueOnce(new Promise(() => {}));
    api.integrationsConnectCancel.mockResolvedValue({ cancelled: false });
    await toServices();
    await press('[data-item="notion"][data-ob="conn-login"]');
    expect(root.querySelector('[data-item="notion"] [data-ob="conn-cancel"]')).not.toBeNull();
    await press('[data-ob="conn-cancel"]');
    expect(api.integrationsConnectCancel).toHaveBeenCalled();
    expect(root.querySelector('[data-ob="conn-cancel"]')).toBeNull();
    expect(root.querySelector('button.ob-tile[data-item="github"]')!.hasAttribute("disabled")).toBe(false);
  });

  test("cancelling either sign-in stops it at the core and an old answer cannot finish a retry", async () => {
    api.integrationsConnectCancel.mockResolvedValue({ cancelled: true });
    await toServices();
    for (const [id, connect] of [["gmail", api.connectorsConnect], ["notion", api.integrationsConnect]] as const) {
      let answer!: (value: unknown) => void, reject!: (error: Error) => void;
      connect.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }))
        .mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
      const login = `[data-item="${id}"][data-ob="conn-login"]`;
      await press(login);
      await press('[data-ob="conn-cancel"]');
      expect(api.integrationsConnectCancel).toHaveBeenCalledOnce();
      api.integrationsConnectCancel.mockClear();
      await press(login);
      answer({ connected: true, server: { id: "earlier" } });
      await flush();
      expect(root.querySelector(`[data-item="${id}"] [data-ob="conn-cancel"]`)).not.toBeNull();
      reject(new Error("unavailable"));
      await flush();
      expect(root.querySelector(login)).not.toBeNull();
      expect(root.querySelector('[role="alert"]')).not.toBeNull();
    }
  });

  test("without Composio its card comes first, then the built-in apps that need none", async () => {
    api.connectorsStatus.mockResolvedValue({ composio_configured: false, connectors: [] });
    await toServices();
    expect([...root.querySelectorAll(".ob-tile")].map((el) => (el as HTMLElement).dataset.item)).toEqual(["composio", "notion", "github"]);
    expect(text("[data-ob-services-title]")).toBe("Works without Composio");
    expect(api.connectorsCatalog).not.toHaveBeenCalled();
  });

  test("Composio's key is typed in its card; once saved its apps join the list and the card keeps a check", async () => {
    api.connectorsStatus.mockResolvedValueOnce({ composio_configured: false, connectors: [] });
    api.connectorsSetKey.mockResolvedValue({ configured: true });
    await toServices();
    await press('[data-ob="composio-open"]');
    const field = root.querySelector<HTMLInputElement>('#ob-composio-input[type="password"]')!;
    expect(document.activeElement).toBe(field);
    field.value = "ak_synthetic";
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
    expect(api.connectorsSetKey).toHaveBeenCalledWith("ak_synthetic");
    expect(root.querySelector(".ob-composio .ob-tick")).not.toBeNull();
    expect(root.querySelector("#ob-composio-input")).toBeNull();
    expect([...root.querySelectorAll("[data-ob-services] .ob-tile")].map((el) => (el as HTMLElement).dataset.item)).toEqual(["gmail", "notion", "github"]);
  });

  test("a refused Composio key is told beside its field, which stays open", async () => {
    api.connectorsStatus.mockResolvedValue({ composio_configured: false, connectors: [] });
    api.connectorsSetKey.mockRejectedValue(new Error("consumer_key"));
    await toServices();
    await press('[data-ob="composio-open"]');
    root.querySelector<HTMLInputElement>("#ob-composio-input")!.value = "ck_synthetic";
    await press('[data-ob="composio-paste"]');
    expect(root.querySelector('.ob-composio [role="alert"]')!.textContent).toContain("ck_");
    expect(root.querySelector("#ob-composio-input")!.getAttribute("aria-invalid")).toBe("true");
    await press('[data-ob="composio-cancel"]');
    expect(root.querySelector("#ob-composio-input")).toBeNull();
    expect(root.querySelector('[data-ob="composio-open"]')).not.toBeNull();
  });

  test("service search keeps an open server draft, focus and selection across filtering", async () => {
    await toServices();
    const find = root.querySelector<HTMLInputElement>("#ob-find")!;
    const search = (value: string) => {
      find.value = value;
      find.dispatchEvent(new Event("input", { bubbles: true }));
    };
    search("n8n");
    await press('[data-ob="server-open"]');
    const input = (key: string) => root.querySelector<HTMLInputElement>("#ob-server-" + key)!;
    input("url").value = "https://example.com";
    input("token").value = "sample";
    const current = root.querySelector<HTMLInputElement>("#ob-find")!;
    current.focus();
    current.value = "github";
    current.setSelectionRange(2, 2);
    current.dispatchEvent(new Event("input", { bubbles: true }));
    expect(document.activeElement).toBe(current);
    expect(current.selectionStart).toBe(2);
    expect(root.querySelector('[data-item="github"]')).toBeTruthy();
    expect(input("url").value).toBe("https://example.com");
    input("token").focus();
    input("token").setSelectionRange(1, 4, "backward");
    current.value = "n8n";
    current.dispatchEvent(new Event("input", { bubbles: true }));
    expect(input("token").value).toBe("sample");
    expect(document.activeElement).toBe(input("token"));
    expect([input("token").selectionStart, input("token").selectionEnd, input("token").selectionDirection]).toEqual([1, 4, "backward"]);
    expect(root.querySelectorAll("#ob-server-token")).toHaveLength(1);
  });

  test("the failure under the own server's form goes away when the token is typed again, not only the address", async () => {
    api.integrationsAdd.mockRejectedValueOnce(new Error("refused"));
    await toServices();
    const find = root.querySelector<HTMLInputElement>("#ob-find")!;
    find.value = "n8n";
    find.dispatchEvent(new Event("input", { bubbles: true }));
    await press('[data-ob="server-open"][data-service="n8n"]');
    const input = (key: string) => root.querySelector<HTMLInputElement>("#ob-server-" + key)!;
    input("url").value = "https://flows.example.test/mcp";
    await press('[data-ob="server-add"]');
    expect(root.querySelector('[data-item="n8n"] .ob-err')).not.toBeNull();
    input("token").value = "new-token";
    input("token").dispatchEvent(new Event("input", { bubbles: true }));
    expect(root.querySelector('[data-item="n8n"] .ob-err')).toBeNull();
    expect(input("url").getAttribute("aria-invalid")).toBeNull();
  });

  test("a search finds n8n, its address and key, typed in its tile, add it as the owner's own server", async () => {
    api.integrationsAdd.mockResolvedValue({ server: { id: "srv-n8n" } });
    await toServices();
    expect(root.querySelector('[data-item="n8n"]')).toBeNull();
    const find = root.querySelector<HTMLInputElement>("#ob-find")!;
    find.value = "n8n";
    find.dispatchEvent(new Event("input", { bubbles: true }));
    expect([...root.querySelectorAll("[data-ob-services] .ob-tile")].map((el) => (el as HTMLElement).dataset.item)).toEqual(["n8n"]);
    await press('[data-ob="server-open"][data-service="n8n"]');
    await press('[data-ob="server-add"]');
    expect(api.integrationsAdd).not.toHaveBeenCalled();
    expect(text('[role="alert"]')).toBe("Enter an address");
    root.querySelector<HTMLInputElement>("#ob-server-url")!.value = "https://flows.example.test/mcp-server/http";
    root.querySelector<HTMLInputElement>("#ob-server-token")!.value = "synthetic-token";
    api.integrationsInventory.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce({ state: "complete", count: 0, apps: [
      { id: "srv-n8n", name: "n8n", state: "disabled", enabled: false, tools: 0, connected: false },
    ] });
    await press('[data-ob="server-add"]');
    expect(api.integrationsAdd).toHaveBeenCalledWith({
      name: "n8n", transport: "http", url: "https://flows.example.test/mcp-server/http",
      headers: [{ name: "Authorization", value: "Bearer synthetic-token" }],
    });
    expect(text('[data-item="n8n"] [role="status"]')).toBe("Cannot be read");
    expect(root.querySelector('[data-item="n8n"] .ob-tick')).toBeNull();
    await press('[data-item="n8n"] [data-ob="retry-inventory"]');
    expect(api.integrationsAdd).toHaveBeenCalledOnce();
    expect(text('[data-item="n8n"] [role="status"]')).toBe("Saved");
    const again = root.querySelector<HTMLInputElement>("#ob-find")!;
    again.dispatchEvent(new Event("input", { bubbles: true }));
    expect(text('[data-item="n8n"] [role="status"]')).toBe("Saved");
    expect(root.querySelector('[data-item="n8n"].on, [data-item="n8n"] .ob-tick, [data-ob="server-open"]')).toBeNull();
    expect(root.querySelector("#ob-server-token")).toBeNull();
  });
});

describe("step 3: the abilities", () => {
  const toAbilities = async (): Promise<void> => {
    await open();
    await toTools();
    for (let i = 0; i < 2; i++) await press('[data-ob="next"]');
  };

  test("speech model and voice menus open and save from the abilities step", async () => {
    api.servicesStatus.mockResolvedValue({ ...serviceStatus(), speech: { enabled: true, service: "openai", options: [
      { ...option, id: "openai", name: "OpenAI", has_key: true, voices: [{ id: "nova", name: "Nova" }], models: ["tts-1", "tts-2"] },
    ] } });
    await toAbilities();
    await press('[data-svc="open"][data-id="speech"]');
    await press('[data-svc="service"][data-service="openai"]');
    for (const [kind, label] of [["model", "tts-2"], ["voice", "Nova"]]) {
      await press(`[data-svc="speech-${kind}"]`);
      const choice = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(item => item.textContent === label);
      expect(choice).toBeTruthy();
      choice!.click();
      await flush();
      expect(api.settingsSet).toHaveBeenCalledWith("speech_openai_" + kind, label.toLowerCase());
    }
  });

  test("each ability is Settings › Tools' own row: what it uses now and its switch, which changes the same setting", async () => {
    await toAbilities();
    expect(root.querySelector('.svc-item[data-id="read"] .svc-now')).not.toBeNull();
    expect(root.querySelector('[data-svc="toggle"][data-id="read"]')!.getAttribute("aria-checked")).toBe("true");
    await press('[data-svc="toggle"][data-id="read"]');
    expect(api.settingsSet).toHaveBeenCalledWith("web_read_enabled", false);
  });

  test("an ability opens the choice of its service in the card, as in Settings", async () => {
    await toAbilities();
    await press('[data-svc="open"][data-id="search"]');
    expect(root.querySelector(".ob-card #svc-dialog")).not.toBeNull();
  });

  test("an ability's page opens in place of the list and goes back to it, on a page that stays as it is: its title, slimes and the list are the same elements, the list not coming in again", async () => {
    await toAbilities();
    const page = ["h2", ".ob-floaters", "[data-ob-abilities]", ".ob-col", ".ob-foot"].map((selector) => [selector, root.querySelector(selector)] as const);
    expect(page.every(([, node]) => node)).toBe(true);
    const same = (): void => { for (const [selector, node] of page) expect(root.querySelector(selector), selector).toBe(node); };
    await press('[data-svc="open"][data-id="vision"]');
    expect(root.querySelector(".ob-card #svc-dialog[data-tab-page]")).not.toBeNull();
    expect(root.querySelector(".cs-scrim")).toBeNull();
    same();
    vi.useFakeTimers();
    try {
      root.querySelector<HTMLElement>('#svc-dialog [data-svc="close"]')!.click();
      await vi.advanceTimersByTimeAsync(400);
    } finally {
      vi.useRealTimers();
    }
    expect(root.querySelector(".cs-scrim")).toBeNull();
    same();
    expect(root.querySelector(".cs-list[data-stagger]")!.classList.contains("again")).toBe(true);
    expect(root.querySelector<HTMLElement>('[data-svc="open"][data-id="vision"]')).not.toBeNull();
  });

  test("the guide can be finished even when the abilities could not be read", async () => {
    api.servicesStatus.mockRejectedValue(new Error("down"));
    await toAbilities();
    expect(root.querySelector('[data-svc-section] [role="alert"]')).not.toBeNull();
    await press('[data-ob="next"]');
    expect(done).toHaveBeenCalledWith({ finished: true });
  });
});

describe("the first slime is a real member, and the chief of staff", () => {
  test("the way on creates it with the name and the slime chosen, and saves nothing as Raphael's", async () => {
    await open();
    await press('[data-ob="next"]');
    await press('.ob-first-picker [data-slime-character="horns-red"]');
    nameFirst("  Mochi  ");
    await press('[data-ob="next"]');
    expect(api.membersCreate).toHaveBeenCalledExactlyOnceWith({ name: "Mochi", avatar: "slime:horns-red" });
    expect(api.membersUpdate).not.toHaveBeenCalled();
    expect(root.dataset.step).toBe("tools");
  });

  test("back and on again with nothing changed sends nothing, and a changed name updates the slime it made instead of making another", async () => {
    await open();
    await press('[data-ob="next"]');
    nameFirst("Mochi");
    await press('[data-ob="next"]');
    await press('.ob-foot [data-ob="back"]');
    await press('[data-ob="next"]');
    expect(api.membersCreate).toHaveBeenCalledTimes(1);
    expect(api.membersUpdate).not.toHaveBeenCalled();
    await press('.ob-foot [data-ob="back"]');
    nameFirst("Kiri");
    await press('.ob-first-picker [data-slime-character="horns-red"]');
    await press('[data-ob="next"]');
    expect(api.membersCreate).toHaveBeenCalledTimes(1);
    expect(api.membersUpdate).toHaveBeenCalledExactlyOnceWith(7, { name: "Kiri", avatar: "slime:horns-red" });
  });

  test("a chief slime the owner already has stands in the step and is the one updated, and Raphael's own name never is", async () => {
    api.membersList.mockResolvedValue({ members: [{ id: 0, name: "Raphael", avatar: "", raphael: true }, { id: 4, name: "Mochi", avatar: "slime:horns-red", chief: true }], groups: [], team_context: { primary_id: 4 } });
    await open();
    await press('[data-ob="next"]');
    expect(root.querySelector<HTMLInputElement>("#ob-first-name")!.value).toBe("Mochi");
    expect(root.querySelector('.ob-first-picker [aria-pressed="true"]')!.getAttribute("data-slime-character")).toBe("horns-red");
    await press('[data-ob="next"]');
    expect(api.membersCreate).not.toHaveBeenCalled();
    expect(api.membersUpdate).not.toHaveBeenCalled();
    await press('.ob-foot [data-ob="back"]');
    nameFirst("Kiri");
    await press('[data-ob="next"]');
    expect(api.membersCreate).not.toHaveBeenCalled();
    expect(api.membersUpdate).toHaveBeenCalledExactlyOnceWith(4, { name: "Kiri", avatar: "slime:horns-red" });
  });

  test("with no slime yet the field starts empty, though Raphael is in the roster, and the words call it a slime", async () => {
    api.membersList.mockResolvedValue({ members: [{ id: 0, name: "Raphael", avatar: "", raphael: true }], groups: [], team_context: { primary_id: null } });
    await open();
    await press('[data-ob="next"]');
    expect(root.querySelector<HTMLInputElement>("#ob-first-name")!.value).toBe("");
    expect(root.querySelector('.ob-first-picker [aria-pressed="true"]')!.getAttribute("data-slime-character")).toBe("blue-plain");
    expect(text("h2")).toBe("Name your first slime");
    expect(text(".ob-first").toLowerCase()).not.toContain("raphael");
  });

  test("a name Raphael bears is refused before the core is asked, and the step stays", async () => {
    await open();
    await press('[data-ob="next"]');
    nameFirst("Raphael");
    await press('[data-ob="next"]');
    expect(api.membersCreate).not.toHaveBeenCalled();
    expect(root.dataset.step).toBe("slime");
  });
});

describe("every slime of the guide answers a press", () => {
  const pressDown = (selector: string): MouseEvent => {
    const target = root.querySelector<HTMLElement>(selector);
    if (!target) throw new Error(`nothing to press: ${selector}`);
    const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  };

  test("the one being made and the ones floating by a title are pressed for the squish alone: the focus stays and nothing else happens", async () => {
    await open();
    await press('[data-ob="next"]');
    nameFirst("Mochi");
    const field = root.querySelector<HTMLInputElement>("#ob-first-name")!;
    field.focus();
    expect(pressDown(".ob-first-face .slime-surface").defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(field);
    await press(".ob-first-face .slime-surface");
    expect(root.dataset.step).toBe("slime");
    expect(api.membersCreate).not.toHaveBeenCalled();
    await press('[data-ob="next"]');
    expect(root.dataset.step).toBe("tools");
    for (const step of ["tools", "services", "abilities"]) {
      expect(root.dataset.step).toBe(step);
      const floaters = root.querySelectorAll(".ob-fl .slime-surface");
      expect(floaters, step).toHaveLength(3);
      for (const floater of floaters) {
        const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
        floater.dispatchEvent(down);
        expect(down.defaultPrevented, step).toBe(true);
        floater.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      }
      await flush();
      expect(root.dataset.step, step).toBe(step);
      if (step !== "abilities") await press('[data-ob="next"]');
    }
    expect(done).not.toHaveBeenCalled();
  });

  test("a press on the welcome's slime is for the squish alone", async () => {
    await open();
    expect(pressDown(".ob-brand .slime-surface").defaultPrevented).toBe(true);
    await press(".ob-brand .slime-surface");
    expect(root.dataset.step).toBe("welcome");
  });

  test("a press on a picker slime still chooses it, and is not held back", async () => {
    await open();
    await press('[data-ob="next"]');
    expect(pressDown('.ob-first-picker [data-slime-character="horns-red"]').defaultPrevented).toBe(false);
    await press('.ob-first-picker [data-slime-character="horns-red"]');
    expect(root.querySelector('.ob-first-picker [data-slime-character="horns-red"]')!.getAttribute("aria-pressed")).toBe("true");
  });

  test("the stylesheet lets a press reach a floating slime, though its decoration takes no pointer", () => {
    const css = readFileSync(resolve(__dirname, "../styles.css"), "utf8");
    expect(css).toMatch(/\.ob-floaters \{[^}]*pointer-events: none;/);
    expect(css).toMatch(/\.ob-fl \{[^}]*pointer-events: auto;/);
  });
});
