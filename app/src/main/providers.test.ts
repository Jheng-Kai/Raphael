// @vitest-environment happy-dom
import { startComposition } from "./test-support/composition";
import { navInputs, pressLayer } from "./test-support/nav-layer-input";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { setLocale, t } from "./i18n";

const api = vi.hoisted(() => ({
  providersKinds: vi.fn(), providersList: vi.fn(), providersAdd: vi.fn(), providersUpdate: vi.fn(),
  providersRemove: vi.fn(), providersTest: vi.fn(), providersModels: vi.fn(),
  openLink: vi.fn(), keychainAskAgain: vi.fn(), chatgptStatus: vi.fn(),
}));
vi.mock("./api", () => api);

import { createProviders, providersHTML, providersAddHTML } from "./providers";

const connected = { id: "p3", kind: "openai", name: "OpenAI", base_url: "https://api.openai.com/v1", has_key: true, enabled: true, status: "ok", models: 42 };
const kinds = [
  { kind: "openai", name: "OpenAI", group: "official", fields: ["key"], default_base_url: "https://api.openai.com/v1", available: true },
  { kind: "bedrock", name: "Amazon Bedrock", group: "official", fields: ["key", "key_id", "region"], default_base_url: "", available: false },
  { kind: "openai_compatible", name: "Custom", group: "gateway", fields: ["base_url", "key"], default_base_url: "", available: true },
  { kind: "ollama", name: "Ollama", group: "local", fields: ["base_url"], default_base_url: "http://localhost:11434/v1", available: true },
];
let root: HTMLDivElement;
function mount() {
  const panel = createProviders({ root, visible: () => true, redraw: () => { root.innerHTML = providersHTML(panel.view()) + providersAddHTML(panel.view()); } });
  root.addEventListener("click", (e) => panel.click(e.target as Element));
  root.addEventListener("input", (e) => panel.input(e.target as Element));
  root.addEventListener("keydown", (e) => panel.key(e));
  root.addEventListener("change", (e) => void panel.change(e.target as Element));
  return panel;
}
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
function click(selector: string) { const el = root.querySelector<HTMLButtonElement>(selector); expect(el, selector).not.toBeNull(); el!.click(); }

test.each(navInputs)("%s retraces provider setup and restores the same kind", async input => {
  const panel = mount();
  await panel.load();
  click('[data-pv="directory"]');
  click('[data-pv="add"][data-id="openai_compatible"]');
  expect(panel.navView()).toBe("pv:openai_compatible:new");
  pressLayer(input);
  expect(panel.navView()).toBe("pv:dir");
  pressLayer(input, "forward");
  expect(panel.navView()).toBe("pv:openai_compatible:new");
  pressLayer(input);
  pressLayer(input);
  expect(root.querySelector("#pv-dialog")).toBeNull();
});

function connect(selector: string) {
  if (!root.querySelector(selector)) click('[data-pv="directory"]');
  click(selector);
}

beforeEach(() => {
  vi.resetAllMocks();
  setLocale("en");
  root = document.createElement("div"); document.body.append(root);
  api.providersKinds.mockResolvedValue({ kinds });
  api.providersList.mockResolvedValue({ providers: [connected] });
  api.providersModels.mockResolvedValue({ models: [] });
  api.providersTest.mockResolvedValue({ ok: true, models: 0, found: [] });
  api.openLink.mockResolvedValue(undefined);
  api.chatgptStatus.mockResolvedValue({ signed_in: false });
});

test.each(["zh-TW", "en", "ja"] as const)("%s: the add button is the last provider card and closes back to that card", async (locale) => {
  setLocale(locale);
  const panel = mount(); await panel.load();
  const list = root.querySelector(".pv > .slist")!;
  const add = root.querySelector<HTMLButtonElement>('button.row.row-open[data-pv="directory"]');
  expect(add).not.toBeNull();
  expect(list.lastElementChild).toBe(add);
  expect(list.children).toHaveLength(2);
  expect(add?.querySelector(".t")?.textContent).toBe(t("providers.add"));
  expect(add?.querySelector(".ic .i")).not.toBeNull();
  expect(add?.querySelector(".d")?.textContent).toContain("OpenAI");
  if (locale === "zh-TW") expect(add?.querySelector(".d")?.textContent).toBe("OpenAI、Claude、Ollama…等 60 家");
  expect(providersAddHTML(panel.view())).toBe("");
  click('[data-pv="directory"]');
  expect(root.querySelector('[role="dialog"]')).not.toBeNull();
  root.querySelector<HTMLElement>("#pv-kind-search")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(document.activeElement).toBe(root.querySelector('button[data-pv="directory"]'));
});

test("with no connected providers the card contains only the add row", async () => {
  api.providersList.mockResolvedValue({ providers: [] });
  const panel = mount(); await panel.load();
  const list = root.querySelector(".pv > .slist")!;
  expect(list).not.toBeNull();
  expect(list.children).toHaveLength(1);
  expect(list.firstElementChild).toBe(root.querySelector('button[data-pv="directory"]'));
  click('[data-pv="directory"]');
  expect(root.querySelectorAll(".pv-add")).toHaveLength(kinds.length);
});

test.each(["zh-TW", "en", "ja"] as const)("%s: connected kinds show a badge and Manage opens the saved connection", async (locale) => {
  setLocale(locale);
  const panel = mount(); await panel.load(); click('[data-pv="directory"]');
  const card = root.querySelector('[data-pv="add"][data-id="openai"]')!.closest(".pv-card")!;
  expect(card.querySelector(".pv-connected")?.textContent).toBe(t("providers.connected"));
  expect(card.querySelector("button")?.textContent).toBe(t("providers.manage"));
  click('[data-pv="add"][data-id="openai"]');
  expect(root.querySelector('input[type="password"]')).toBeNull();
  expect(root.querySelector('[data-pv="remove"]')).not.toBeNull();
  expect(root.querySelector(".pv-way")).not.toBeNull();
  click('[data-pv="back"]');
  expect(root.querySelector('[data-pv="settings"]')).not.toBeNull();
  expect(root.querySelector('[data-pv="another"]')).toBeNull();
});

test("multi-connection kinds offer another connection inside the saved dialog", async () => {
  api.providersList.mockResolvedValue({ providers: [{ ...connected, kind: "ollama", name: "My Ollama" }] });
  const panel = mount(); await panel.load(); click('[data-pv="directory"]'); click('[data-pv="add"][data-id="ollama"]');
  expect(root.querySelector('[data-pv="another"]')).not.toBeNull();
  click('[data-pv="another"]');
  expect(root.querySelector('[data-pv="remove"]')).toBeNull();
  expect(root.querySelector('[data-pv="back"]')).not.toBeNull();
});

function fill(selector: string, value: string) {
  const input = root.querySelector<HTMLInputElement>(selector)!;
  input.value = value; input.dispatchEvent(new Event("input", { bubbles: true }));
}

test("setup has one Connect button and offers the key page only before a key is set", async () => {
  setLocale("zh-TW");
  api.providersList.mockResolvedValue({ providers: [] });
  api.providersKinds.mockResolvedValue({ kinds: [{ ...kinds[0], docs_url: "https://platform.openai.com/keys" }] });
  const panel = mount(); await panel.load(); connect('[data-pv="add"][data-id="openai"]');
  const dialog = root.querySelector("#pv-dialog")!;
  const footer = dialog.querySelector(".pv-footer")!;
  const key = dialog.querySelector<HTMLInputElement>('input[type="password"]')!;
  const docs = dialog.querySelector('[data-pv="docs"]')!;
  expect(footer.closest(".pv-body")).toBeNull();
  expect([...footer.querySelectorAll("button")].map(button => button.textContent)).toEqual(["連線"]);
  expect(dialog.querySelector(".cs-dlg-head .back-button")).not.toBeNull();
  expect(dialog.querySelector(".cs-dlg-head .close-button")).not.toBeNull();
  expect(docs.textContent).toBe("取得金鑰");
  expect(docs.classList.contains("pv-link")).toBe(true);
  expect(docs.closest(".pv-label-row")?.querySelector("label")?.htmlFor).toBe(key.id);
  expect(dialog.querySelector('[id$="-name"]')).toBeNull();
  expect(footer.querySelector("button")?.disabled).toBe(true);
  fill('input[type="password"]', "new-secret");
  expect(footer.querySelector("button")?.disabled).toBe(false);
  api.providersAdd.mockResolvedValue({ provider: connected });
  click('[data-pv="connect"]'); await flush();
  expect(root.querySelector("#pv-dialog")?.textContent).not.toContain("取得金鑰");
  click('[data-pv="settings"]');
  expect(root.querySelector("#pv-dialog")?.textContent).not.toContain("取得金鑰");
  expect(root.querySelector('[id$="-name"]')).toBeNull();
});

test("a saved provider tests once on open and shows searchable models with no footer", async () => {
  setLocale("zh-TW");
  let finish!: (value: unknown) => void;
  api.providersTest.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  api.providersModels.mockResolvedValue({ models: [{ id: "gpt-x", name: "GPT X" }, { id: "gpt-y", name: "GPT Y" }] });
  const panel = mount(); await panel.load(); click('[data-pv="open"]');
  expect(api.providersTest).toHaveBeenCalledExactlyOnceWith({ id: "p3" });
  expect(root.querySelector(".pv-test-status")?.textContent).toBe("正在連線…");
  expect(root.querySelector(".pv-test-status .i")).toBeNull();
  expect(document.activeElement?.id).toBe("pv-model-search");
  expect(root.querySelector(".pv-footer")).toBeNull();
  expect(root.querySelector('[data-pv="settings"]')?.getAttribute("aria-label")).toBe("OpenAI 設定");
  finish({ ok: true, models: 2 }); await flush();
  expect(root.querySelector(".pv-test-status")?.textContent).toBe("已連線，2 個模型");
  expect(document.activeElement?.id).toBe("pv-model-search");
  expect(root.querySelectorAll(".pv-model-list li")).toHaveLength(2);
  const search = root.querySelector<HTMLInputElement>("#pv-model-search")!;
  const commit = startComposition(search, "gpt-y");
  await panel.load();
  expect(root.querySelector("#pv-model-search")).toBe(search);
  commit(); await flush();
  expect(root.querySelectorAll(".pv-model-list li")).toHaveLength(1);
  expect(root.querySelector(".pv-model-list li")?.textContent).toContain("GPT Y");
  fill("#pv-model-search", "zzzz");
  expect([...root.querySelectorAll(".pv-model-list > *")].map((node) => [node.className, node.textContent])).toEqual([["empty-card", "沒有符合的項目"]]);
  fill("#pv-model-search", "gpt-y");
  expect(root.querySelector(".pv-models h2, .pv-models h3")).toBeNull();
  panel.followEvent({ type: "ProvidersChanged" }); await flush();
  expect(api.providersTest).toHaveBeenCalledTimes(1);
});

test.each(["arrow", "Escape", ...navInputs] as const)("the gear opens settings and %s returns to the same models without testing again", async (back) => {
  const panel = mount(); await panel.load(); click('[data-pv="open"]'); await flush();
  fill("#pv-model-search", "previous search");
  click('[data-pv="settings"]');
  const replace = root.querySelector('.pv-field .svc-line > .val + button.btn.sm[data-pv="replace"]');
  expect(replace?.textContent).toBe(t("providers.replace"));
  expect(replace?.previousElementSibling?.textContent).toBe(t("providers.set"));
  expect(root.querySelector(".pv-dialog .pv-link")).toBeNull();
  expect(root.querySelector("#pv-model-search")).toBeNull();
  expect(root.querySelector('[data-pv="save"]')).toBeNull();
  if (back === "arrow") click('[data-pv="back"]');
  else if (back === "Escape") document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  else pressLayer(back);
  expect(root.querySelector("#pv-dialog")).not.toBeNull();
  expect(root.querySelector<HTMLInputElement>("#pv-model-search")?.value).toBe("previous search");
  expect(api.providersTest).toHaveBeenCalledTimes(1);
});

test("typing updates footer validity without replacing the active field or interrupting composition", async () => {
  api.providersList.mockResolvedValue({ providers: [{ ...connected, kind: "openai_compatible", name: "Custom" }] });
  const panel = mount(); await panel.load(); click('[data-pv="open"]'); await flush(); click('[data-pv="settings"]');
  const name = root.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
  name.focus();
  name.value = "My server";
  name.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
  expect(root.querySelector('input[aria-label="Name"]')).toBe(name);
  expect(document.activeElement).toBe(name);
  expect(root.querySelector<HTMLButtonElement>('[data-pv="save"]')?.disabled).toBe(false);
  fill('input[aria-label="Name"]', "Custom");
  expect(root.querySelector('[data-pv="save"]')).toBeNull();
});

test("Connect on a saved provider without a credential tests and updates the existing id", async () => {
  api.providersList.mockResolvedValue({ providers: [{ ...connected, has_key: false, status: "unknown" }] });
  api.providersUpdate.mockResolvedValue({ provider: connected });
  const panel = mount(); await panel.load(); click('[data-pv="open"]');
  expect(api.providersTest).not.toHaveBeenCalled();
  fill('input[type="password"]', "replacement");
  click('[data-pv="connect"]'); await flush();
  expect(api.providersTest).toHaveBeenCalledExactlyOnceWith({ id: "p3", key: "replacement" });
  expect(api.providersUpdate).toHaveBeenCalledExactlyOnceWith({ id: "p3", key: "replacement" });
  expect(api.providersAdd).not.toHaveBeenCalled();
  expect(root.querySelector("#pv-model-search")).not.toBeNull();
});

afterEach(() => { root.remove(); setLocale("zh-TW"); vi.useRealTimers(); });

test("the provider directory orders popular gateways first and searches names across three groups", async () => {
  api.providersKinds.mockResolvedValue({ kinds: [
    ...kinds,
    ...["Zulu", "Vercel", "Alpha", "Portkey", "OpenRouter", "LiteLLM"].map((name) => ({ kind: name.toLowerCase(), name, group: "gateway", fields: ["key"], available: true })),
  ] });
  const panel = mount(); await panel.load();
  click('[data-pv="directory"]');
  const names = () => [...root.querySelectorAll('.pv-add .nm')].map((node) => node.textContent);
  expect(names()).toEqual(["OpenAI", "Amazon Bedrock", "OpenRouter", "LiteLLM", "Portkey", "Vercel", "Alpha", "Custom", "Zulu", "Ollama"]);
  const search = root.querySelector<HTMLInputElement>("#pv-kind-search")!;
  expect(search).not.toBeNull();
  const commit = startComposition(search, "oPeN");
  expect(root.querySelector("#pv-kind-search")).toBe(search);
  commit();
  expect(root.querySelector("#pv-kind-search")).toBe(search);
  expect(names()).toEqual(["OpenAI", "OpenRouter"]);
  expect(root.querySelectorAll(".pv-add .ds")).toHaveLength(2);
});

test.each(["zh-TW", "en", "ja"] as const)("%s renders every kind as a marked card with a description and a real connect button", async (locale) => {
  setLocale(locale);
  const panel = mount(); await panel.load(); click('[data-pv="directory"]');
  const dialog = root.querySelector('[role="dialog"]')!;
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  expect(dialog.querySelectorAll(".pv-grid")).toHaveLength(3);
  const cards = [...dialog.querySelectorAll(".pv-card")];
  expect(cards).toHaveLength(kinds.length);
  expect(cards.map((card) => card.querySelector<HTMLElement>('[data-pv="add"]')?.dataset.id).sort()).toEqual(kinds.map((kind) => kind.kind).sort());
  for (const card of cards) {
    expect(card.querySelector('.ic .mono :is(img.logo, svg.logo)')).not.toBeNull();
    expect(card.querySelector('.ic .mono svg.i')).toBeNull();
    expect(card.querySelector(".ds")?.textContent?.length).toBeGreaterThan(8);
    expect(card.querySelector('button[type="button"][data-pv="add"]')).not.toBeNull();
  }
  expect(cards[0].textContent).toContain(t("providers.openaiWays"));
  expect(cards[2].textContent).toContain(t("providers.compatibleNote"));
});

test("the add dialog protects credentials on back, restores search, and returns focus on close", async () => {
  api.providersList.mockResolvedValue({ providers: [] });
  const panel = mount(); await panel.load(); click('[data-pv="directory"]');
  expect(document.activeElement?.id).toBe("pv-kind-search");
  const search = root.querySelector<HTMLInputElement>("#pv-kind-search")!;
  search.value = "OpenAI"; search.dispatchEvent(new Event("input", { bubbles: true }));
  click('[data-pv="add"][data-id="openai"]');
  expect(root.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(root.querySelector('[data-dialog="provider:add"] .pv-editor')).not.toBeNull();
  fill('input[type="password"]', "draft-credential");
  click('[data-pv="back"]');
  expect(root.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe("draft-credential");
  expect(document.activeElement).toBe(root.querySelector('input[type="password"]'));
  fill('input[type="password"]', "");
  click('[data-pv="back"]');
  expect(root.querySelector<HTMLInputElement>("#pv-kind-search")?.value).toBe("OpenAI");
  expect(root.querySelectorAll(".pv-add")).toHaveLength(1);
  expect((document.activeElement as HTMLElement).dataset.id).toBe("openai");
  click('[data-pv="add"][data-id="openai"]');
  expect(root.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe("");
  expect(api.providersAdd).not.toHaveBeenCalled();
  click('[data-pv="close"]');
  expect(root.querySelector('[role="dialog"]')).toBeNull();
  expect((document.activeElement as HTMLElement).dataset.pv).toBe("directory");
});

test("the Add provider dialog shows search feedback only for no matches (R-UI-188)", async () => {
  const panel = mount(); await panel.load(); click('[data-pv="directory"]');
  const dialog = () => root.querySelector("#pv-dialog")!;
  const search = () => dialog().querySelector<HTMLInputElement>("#pv-kind-search")!;
  expect(dialog().querySelectorAll(".pv-add")).toHaveLength(kinds.length);
  expect([...dialog().querySelector(".pv-scroll")!.children]).toEqual([
    search().closest(".field"), dialog().querySelector(".pv-directory"),
  ]);
  expect(dialog().textContent).not.toMatch(/\b\d+\s+providers?\b/i);
  expect(dialog().querySelector('[role="status"]')).toBeNull();

  search().value = "openai"; search().dispatchEvent(new Event("input", { bubbles: true }));
  expect(dialog().querySelectorAll(".pv-add")).toHaveLength(1);
  expect(dialog().textContent).not.toMatch(/\b\d+\s+providers?\b/i);
  expect(dialog().querySelector('[role="status"]')).toBeNull();

  search().value = "unmatched"; search().dispatchEvent(new Event("input", { bubbles: true }));
  expect([...dialog().querySelectorAll('[role="status"]')].map(status => status.textContent))
    .toEqual([t("providers.noMatches")]);
});

test("a search with no matches remains editable and Escape closes the add dialog", async () => {
  const panel = mount(); await panel.load(); click('[data-pv="directory"]');
  const search = root.querySelector<HTMLInputElement>("#pv-kind-search")!;
  search.value = "unmatched"; search.dispatchEvent(new Event("input", { bubbles: true }));
  expect(root.querySelectorAll(".pv-add")).toHaveLength(0);
  expect(root.querySelector('[role="dialog"]')?.textContent).toContain("No providers match");
  expect(document.activeElement?.id).toBe("pv-kind-search");
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(root.querySelector('[role="dialog"]')).toBeNull();
  click('[data-pv="directory"]');
  expect(root.querySelector<HTMLInputElement>("#pv-kind-search")?.value).toBe("");
  expect(root.querySelectorAll(".pv-add")).toHaveLength(kinds.length);
});

test("Bedrock credentials are passwords and region is a working dropdown; docs open from metadata", async () => {
  api.providersKinds.mockResolvedValue({ kinds: [{ ...kinds[1], available: true, fields: ["region", "key_id", "secret", "api_version"], docs_url: "https://console.aws.amazon.com/bedrock/" }] });
  const panel = mount(); await panel.load(); connect('[data-pv="add"]');
  expect(root.querySelectorAll('input[type="password"]')).toHaveLength(2);
  click('[data-pv-field="region"]');
  const choice = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((node) => node.textContent?.includes("ap-northeast-1"));
  expect(choice).toBeDefined(); choice!.click();
  fill('[id$="-key_id"]', "access");
  fill('[id$="-secret"]', "private");
  fill('[id$="-api_version"]', "2024-01-01");
  click('[data-pv="docs"]');
  expect(api.openLink).toHaveBeenCalledWith("https://console.aws.amazon.com/bedrock/");
  api.providersAdd.mockRejectedValue(new Error("private"));
  click('[data-pv="connect"]'); await flush();
  expect(api.providersAdd).toHaveBeenCalledWith({ kind: "bedrock", region: "ap-northeast-1", key_id: "access", secret: "private", api_version: "2024-01-01" });
  expect(root.innerHTML).not.toContain("private");
});

test("Vertex accepts pasted or locally picked JSON without rendering credentials and rejects malformed accounts", async () => {
  const vertex = { kind: "vertex", name: "Vertex AI", group: "official", available: true, fields: ["service_account", "project", "location"] };
  api.providersKinds.mockResolvedValue({ kinds: [vertex] });
  const panel = mount(); await panel.load(); connect('[data-pv="add"]');
  const area = root.querySelector<HTMLTextAreaElement>("textarea")!;
  expect(area).not.toBeNull();
  area.value = JSON.stringify({ client_email: "user@example.com", private_key: "private-account-key" });
  area.dispatchEvent(new Event("input", { bubbles: true }));
  expect(area.value).toBe("");
  expect(root.querySelector('[role="dialog"]')?.textContent).toContain("Configured");
  expect(root.innerHTML).not.toContain("private-account-key");
  expect(JSON.stringify(panel.view())).not.toContain("private-account-key");
  fill('[id$="-project"]', "my-project");
  api.providersAdd.mockRejectedValue(new Error("private-account-key"));
  click('[data-pv="connect"]'); await flush();
  expect(api.providersAdd).toHaveBeenCalledWith({ kind: "vertex", service_account: JSON.stringify({ client_email: "user@example.com", private_key: "private-account-key" }), project: "my-project", location: "us-central1" });
  expect(root.querySelector('textarea')).not.toBeNull();
  const fileInput = root.querySelector<HTMLInputElement>('input[type="file"]')!;
  const choose = vi.spyOn(fileInput, "click"); click('[data-pv="file"]'); expect(choose).toHaveBeenCalledOnce();
  Object.defineProperty(fileInput, "files", { configurable: true, value: [new File(['{"client_email":"missing-key"}'], "account.json", { type: "application/json" })] });
  fileInput.dispatchEvent(new Event("change", { bubbles: true })); await flush();
  expect(root.querySelector('[role="alert"]')?.textContent).toContain("client_email and private_key");
  expect(root.innerHTML).not.toContain("missing-key");
  const next = root.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(next, "files", { configurable: true, value: [new File(['{"client_email":"ok@example.com","private_key":"file-private-key"}'], "account.json")] });
  next.dispatchEvent(new Event("change", { bubbles: true })); await flush();
  expect(root.querySelector('[role="alert"]')).toBeNull();
  expect(root.innerHTML).not.toContain("file-private-key");
  expect(root.querySelector('[role="dialog"]')?.textContent).toContain("Configured");
  click('[data-pv="connect"]'); await flush();
  expect(api.providersAdd).toHaveBeenLastCalledWith(expect.objectContaining({ service_account: '{"client_email":"ok@example.com","private_key":"file-private-key"}' }));
});

test("local kinds say nothing of a 64K context and only flagged models carry a warning chip", async () => {
  api.providersList.mockResolvedValue({ providers: [{ ...connected, kind: "ollama", name: "Ollama" }] });
  api.providersKinds.mockResolvedValue({ kinds: [{ ...kinds[3], local_context_hint: true }] });
  api.providersModels.mockResolvedValue({ models: [
    { id: "small", name: "Small", context: 8192, context_warning: true },
    { id: "large", name: "Large", context: 131072, context_warning: false },
  ] });
  const panel = mount(); await panel.load(); click('[data-pv="open"]'); await flush();
  expect(root.querySelector('[role="dialog"]')?.textContent).not.toMatch(/at least 64K|至少要 64K/);
  expect(root.querySelectorAll('.pv-context-warning')).toHaveLength(1);
  expect(root.querySelector('.pv-context-warning')?.closest('li')?.textContent).toContain("Small");
});

test("editing a saved regional provider preserves unknown public configuration until explicitly changed", async () => {
  api.providersKinds.mockResolvedValue({ kinds: [{ ...kinds[1], available: true, fields: ["region", "key_id", "secret"] }] });
  api.providersList.mockResolvedValue({ providers: [{ ...connected, kind: "bedrock" }] });
  api.providersUpdate.mockRejectedValue(new Error("failed"));
  const panel = mount(); await panel.load(); click('[data-pv="open"]'); await flush();
  click('[data-pv="settings"]');
  click('[data-pv="replace"]');
  fill('[id$="-key_id"]', "new-access");
  fill('[id$="-secret"]', "new-secret");
  click('[data-pv="save"]'); await flush();
  expect(api.providersUpdate).toHaveBeenCalledWith({ id: "p3", key_id: "new-access", secret: "new-secret" });
});

test("connected cards show status and open their editor, with no switch; the add dialog groups all kinds", async () => {
  const panel = mount(); await panel.load();
  expect(root.textContent).toContain("42 models");
  expect(root.querySelector('[role="switch"], [data-pv="toggle"], [data-pv="enable"]')).toBeNull();
  expect(root.querySelector('.pv > .slist > .row.row-open [data-pv="open"]')).not.toBeNull();
  expect(root.querySelector('[role="dialog"]')).toBeNull();
  click('[data-pv="directory"]');
  for (const title of ["Providers", "Add a provider", "Official", "Gateways and cloud", "Local"]) expect(root.textContent).toContain(title);
  expect(root.querySelector<HTMLButtonElement>('[data-pv="add"][data-id="bedrock"]')?.disabled).toBe(true);
  expect(root.querySelector('[data-pv="open"] .ic')?.textContent).toBe("");
});

test("a provider turned off in an earlier version says so, and 啟用 turns it on again", async () => {
  api.providersList.mockResolvedValueOnce({ providers: [{ ...(await api.providersList()).providers[0], enabled: false }] });
  const panel = mount(); await panel.load();
  expect(root.querySelector(".pv > .slist .pv-item .d")?.textContent).toBe("Off");
  const enable = root.querySelector<HTMLButtonElement>('.pv > .slist .pv-item [data-pv="enable"]')!;
  expect(enable.textContent).toBe("Turn on");
  enable.click(); await flush();
  expect(api.providersUpdate).toHaveBeenCalledWith({ id: "p3", enabled: true });
});

test.each(["auth", "offline", "error"] as const)("a failed automatic test shows a plain line and opens credential settings: %s", async (kind) => {
  setLocale("zh-TW");
  api.providersTest.mockResolvedValue({ ok: false, kind, models: 0 });
  const panel = mount(); await panel.load(); click('[data-pv="open"]'); await flush();
  const status = root.querySelector(".pv-test-status")!;
  expect(status.firstChild?.textContent?.trim()).toBe(t(`providers.${kind}`));
  expect(status.querySelector(".i")).toBeNull();
  expect(root.querySelector("#pv-model-search")).not.toBeNull();
  const repair = status.querySelector<HTMLButtonElement>(':scope > button.btn.sm[data-pv="settings"][data-k="pv-repair"]')!;
  expect(repair.textContent).toBe("換金鑰");
  expect(repair.previousSibling).toBe(status.firstChild);
  expect(root.querySelector(".pv-dialog .pv-link")).toBeNull();
  repair.click();
  expect(root.querySelector('[data-pv="replace"]')).not.toBeNull();
});

test("removing a provider asks in the red dialog before removing the connection", async () => {
  setLocale("zh-TW");
  const panel = mount(); await panel.load();
  click('[data-pv="open"]'); await flush();
  click('[data-pv="settings"]');
  click('[data-pv="remove"]');
  expect(api.providersRemove).not.toHaveBeenCalled();
  const trash = root.querySelector('[data-pv="remove"]')!;
  expect(trash.closest(".cs-dlg-head")).not.toBeNull();
  expect(trash.querySelector("svg")).not.toBeNull();
  expect(trash.getAttribute("aria-label")).toContain("OpenAI");
  expect(root.querySelector("#pv-dialog")?.textContent).not.toContain("移除");
  expect(document.querySelector(".mb-delete")?.textContent).not.toContain("移除");
  expect(document.querySelector(".mb-delete h2")?.textContent).toContain("刪除");
  expect(document.querySelector('.mb-delete [data-dlg="delete"]')?.textContent).toBe("刪除");
  expect(document.querySelector(".mb-delete .mb-dlg-body")?.textContent).toBe(t("providers.removeHint"));
  document.querySelector<HTMLElement>('.mb-delete [data-dlg="cancel"]')!.click(); await flush();
  expect(api.providersRemove).not.toHaveBeenCalled();
  expect(root.querySelector('[role="dialog"]')).not.toBeNull();
  api.providersRemove.mockResolvedValue({ removed: true });
  api.providersList.mockResolvedValue({ providers: [] });
  click('[data-pv="remove"]');
  document.querySelector<HTMLElement>('.mb-delete [data-dlg="delete"]')!.click(); await flush();
  expect(api.providersRemove).toHaveBeenCalledWith("p3");
  expect(root.querySelector('[role="dialog"]')).toBeNull();
  expect(root.querySelectorAll(".pv > .slist > .row")).toHaveLength(1);
  expect(root.querySelector(".pv > .slist > .row")?.getAttribute("data-pv")).toBe("directory");
});

test("provider changes refresh the connected rows and discovered models without exposing a typed replacement key", async () => {
  const panel = mount(); await panel.load();
  click('[data-pv="open"]'); await flush();
  click('[data-pv="settings"]');
  click('[data-pv="replace"]');
  root.querySelector<HTMLInputElement>('input[type="password"]')!.value = "draft-stays-private";
  api.providersList.mockResolvedValue({ providers: [{ ...connected, status: "auth" }] });
  api.providersModels.mockResolvedValue({ models: Array.from({ length: 12 }, (_, n) => ({ id: `model-${n}`, name: `Model ${n}`, context: 8192, tools: true, vision: false, audio_in: false, price_in: null, price_out: null })) });
  panel.followEvent({ type: "ProvidersChanged" }); await flush();
  expect(root.querySelector('[data-pv="open"]')?.textContent).toContain("Invalid key");
  expect(root.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe("draft-stays-private");
  expect(root.innerHTML).not.toContain("draft-stays-private");
  click('[data-pv="back"]');
  const search = root.querySelector<HTMLInputElement>("#pv-model-search")!;
  search.value = "model-11"; search.dispatchEvent(new Event("input", { bubbles: true }));
  expect(root.querySelectorAll(".pv-model-list li")).toHaveLength(1);
  expect(root.querySelector(".pv-model-list")?.textContent).toContain("Model 11");
  expect(root.querySelector(".pv-model-list button")).toBeNull();
});

test("async model discovery keeps focus in the dialog and Escape returns to its row button", async () => {
  const panel = mount(); await panel.load();
  click('[data-pv="open"]'); await flush();
  expect(document.activeElement).toBe(root.querySelector("#pv-model-search"));
  root.querySelector<HTMLElement>("#pv-dialog")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(root.querySelector("#pv-dialog")).toBeNull();
  expect(document.activeElement).toBe(root.querySelector('button[data-pv="open"]'));
});

test("an externally removed provider closes its stale dialog", async () => {
  const panel = mount(); await panel.load();
  click('[data-pv="open"]'); await flush();
  api.providersList.mockResolvedValue({ providers: [] });
  panel.followEvent({ type: "ProvidersChanged" }); await flush();
  expect(root.querySelector('[role="dialog"]')).toBeNull();
});

test("Save appears only for a changed value, tests the draft, then saves and shows its models", async () => {
  const panel = mount(); await panel.load();
  click('[data-pv="open"]'); await flush(); click('[data-pv="settings"]');
  expect(root.querySelector('[data-pv="save"]')).toBeNull();
  click('[data-pv="replace"]');
  expect(root.querySelector('[data-pv="save"]')).toBeNull();
  const key = root.querySelector<HTMLInputElement>('input[type="password"]')!;
  expect(key.value).toBe("");
  fill('input[type="password"]', "new-secret");
  let finish!: (value: unknown) => void;
  api.providersTest.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  api.providersUpdate.mockResolvedValue({ provider: connected });
  click('[data-pv="save"]');
  expect(api.providersTest).toHaveBeenLastCalledWith({ id: "p3", key: "new-secret" });
  expect(api.providersUpdate).not.toHaveBeenCalled();
  expect(root.innerHTML).not.toContain("new-secret");
  finish({ ok: true, models: 1, found: [{ id: "gpt-x", name: "GPT X", context: 8192 }] }); await flush();
  expect(api.providersUpdate).toHaveBeenCalledExactlyOnceWith({ id: "p3", key: "new-secret" });
  expect(api.providersTest).toHaveBeenCalledTimes(2);
  expect(root.querySelector(".pv-model-list")?.textContent).toContain("GPT X");
  expect(root.querySelector(".pv-footer")).toBeNull();
});

test.each(["setup", "settings"] as const)("a refused draft stays in %s and saves nothing", async (view) => {
  const panel = mount();
  if (view === "setup") api.providersList.mockResolvedValue({ providers: [] });
  await panel.load();
  if (view === "setup") connect('[data-pv="add"][data-id="openai"]');
  else { click('[data-pv="open"]'); await flush(); click('[data-pv="settings"]'); click('[data-pv="replace"]'); }
  fill('input[type="password"]', "refused-secret");
  api.providersTest.mockResolvedValue({ ok: false, kind: "auth", models: 0 });
  click(view === "setup" ? '[data-pv="connect"]' : '[data-pv="save"]'); await flush();
  expect(api.providersAdd).not.toHaveBeenCalled();
  expect(api.providersUpdate).not.toHaveBeenCalled();
  const feedback = root.querySelector(".pv-setup .pv-feedback")!;
  expect(feedback.querySelector(".pv-test-status.is-error")?.textContent).toBe(t("providers.auth"));
  expect(feedback.querySelector("button, a")).toBeNull();
  expect(feedback.previousElementSibling?.querySelector('input[type="password"]')).not.toBeNull();
  expect(root.querySelector("#pv-model-search")).toBeNull();
  expect(root.innerHTML).not.toContain("refused-secret");
});

test("a local server connects with no key field or link and shows the draft models", async () => {
  const lmstudio = { kind: "lmstudio", name: "LM Studio", group: "local", fields: ["base_url", "key"], default_base_url: "http://localhost:1234/v1", docs_url: "https://lmstudio.ai/docs", available: true };
  api.providersKinds.mockResolvedValue({ kinds: [lmstudio] });
  api.providersList.mockResolvedValue({ providers: [] });
  api.providersTest.mockResolvedValue({ ok: true, models: 1, found: [{ id: "qwen3", name: "Qwen3" }] });
  api.providersAdd.mockResolvedValue({ provider: { ...connected, kind: "lmstudio", name: "LM Studio", has_key: false } });
  const panel = mount(); await panel.load(); connect('[data-pv="add"][data-id="lmstudio"]');
  expect(root.querySelector('input[type="password"], [data-pv="docs"]')).toBeNull();
  click('[data-pv="connect"]'); await flush();
  expect(api.providersTest).toHaveBeenCalledExactlyOnceWith({ kind: "lmstudio", name: "LM Studio", base_url: "http://localhost:1234/v1" });
  expect(api.providersAdd).toHaveBeenCalledExactlyOnceWith({ kind: "lmstudio", name: "LM Studio", base_url: "http://localhost:1234/v1" });
  expect(root.querySelector(".pv-model-list")?.textContent).toContain("Qwen3");
  expect(root.querySelector(".pv-models h2, .pv-models h3")).toBeNull();
});

test.each(["zh-TW", "en", "ja"] as const)("%s: the dialog never tells the user to save first, nor says no models were found", async (locale) => {
  setLocale(locale);
  api.providersList.mockResolvedValue({ providers: [] });
  const panel = mount(); await panel.load(); connect('[data-pv="add"][data-id="openai"]');
  fill('input[type="password"]', "typed");
  const words = root.querySelector('[role="dialog"]')!.textContent!;
  for (const old of ["請先按「儲存」", "儲存後可測試連線", "尚未找到模型", "Save this provider", "Save to test", "No models found", "64K"]) expect(words).not.toContain(old);
  expect(root.querySelector(".pv-models")).toBeNull();
  expect(root.querySelector(".pv-feedback")?.textContent).toBe("");
});

test.each(["zh-TW", "en", "ja"] as const)("%s: no field repeats its label as its placeholder", async (locale) => {
  setLocale(locale);
  const panel = mount(); await panel.load(); connect('[data-pv="add"][data-id="ollama"]');
  const inputs = [...root.querySelectorAll<HTMLInputElement>("#pv-dialog .pv-field input")];
  expect(inputs).toHaveLength(2);
  for (const input of inputs) {
    const label = root.querySelector('label[for="' + input.id + '"]')!.textContent!.trim();
    expect(input.placeholder, label).toBe("");
    expect(input.getAttribute("aria-label"), label).toBe(label);
  }
});

test("a custom endpoint can connect without a key while invalid addresses stay in the dialog", async () => {
  const panel = mount(); await panel.load();
  connect('[data-pv="add"][data-id="openai_compatible"]');
  fill('input[aria-label="API address"]', "file:///tmp/model");
  click('[data-pv="connect"]'); await flush();
  expect(api.providersAdd).not.toHaveBeenCalled();
  expect(root.querySelector<HTMLButtonElement>('[data-pv="connect"]')?.disabled).toBe(true);
  fill('input[aria-label="API address"]', "http://localhost:8080/v1");
  const custom = { ...connected, id: "p5", kind: "openai_compatible", name: "Custom", base_url: "http://localhost:8080/v1", has_key: false };
  api.providersAdd.mockResolvedValue({ provider: custom });
  api.providersList.mockResolvedValue({ providers: [connected, custom] });
  click('[data-pv="connect"]'); await flush();
  expect(api.providersAdd).toHaveBeenCalledWith({ kind: "openai_compatible", name: "Custom", base_url: "http://localhost:8080/v1" });
  expect(root.querySelector('[role="dialog"]')?.textContent).toContain("Custom");
});

test("failed saves show a safe error and preserve public drafts without retaining the secret", async () => {
  api.providersList.mockResolvedValue({ providers: [] });
  const panel = mount(); await panel.load();
  connect('[data-pv="add"][data-id="openai_compatible"]');
  fill('input[aria-label="API address"]', "http://localhost:8080/v1");
  fill('input[aria-label="Name"]', "My account");
  fill('input[type="password"]', "write-only-secret");
  api.providersAdd.mockRejectedValue(new Error("write-only-secret"));
  click('[data-pv="connect"]'); await flush();
  expect(root.querySelector('[role="alert"]')?.textContent).toBe(t("providers.error"));
  expect(root.querySelector<HTMLInputElement>('input[aria-label="Name"]')?.value).toBe("My account");
  expect(root.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe("");
  expect(root.innerHTML).not.toContain("write-only-secret");
});

test("Escape on the remove question removes nothing and leaves the provider open", async () => {
  const panel = mount(); await panel.load();
  click('[data-pv="open"]'); await flush();
  click('[data-pv="settings"]');
  click('[data-pv="remove"]');
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await flush();
  expect(document.querySelector(".mb-delete")).toBeNull();
  expect(api.providersRemove).not.toHaveBeenCalled();
  expect(root.querySelector('[role="dialog"]')).not.toBeNull();
  panel.reset();
});


test("provider repair focuses the credential action through asynchronous discovery", async () => {
  const panel = mount(); await panel.load();
  panel.openRepair(connected.id);
  expect(document.activeElement).toBe(root.querySelector('[data-pv="replace"]'));
  await flush();
  expect(document.activeElement).toBe(root.querySelector('[data-pv="replace"]'));
});

test("a provider moved to another server asks for a key again and shows the saved one when it is moved back", async () => {
  const own = { ...connected, id: "p4", kind: "openai_compatible", name: "Mine", base_url: "https://a.example/v1" };
  api.providersList.mockResolvedValue({ providers: [own] });
  api.providersTest.mockResolvedValue({ ok: true, models: 1, found: [] });
  api.providersUpdate.mockImplementation(async (patch: object) => ({ provider: { ...own, ...patch } }));
  const panel = mount();
  await panel.load();
  click('[data-pv="open"]');
  await flush();
  click('[data-pv="settings"]');
  const address = () => root.querySelector<HTMLInputElement>("#pv-p4-base_url")!;
  const type = (value: string) => {
    address().focus();
    address().value = value;
    address().dispatchEvent(new Event("input", { bubbles: true }));
  };
  const keyField = () => root.querySelector<HTMLInputElement>("#pv-p4-key");
  type("https://a.example/v2");
  expect([keyField(), !!root.querySelector('[data-pv="replace"]')]).toEqual([null, true]);
  type("https://b.example/v1");
  expect([keyField()!.value, !!root.querySelector('[data-pv="replace"]'), document.activeElement]).toEqual(["", false, address()]);
  type("https://a.example/v1");
  expect(keyField()).toBeNull();
  type("https://b.example/v1");
  keyField()!.value = "sk-new";
  keyField()!.dispatchEvent(new Event("input", { bubbles: true }));
  click('[data-pv="save"]');
  await flush();
  expect(api.providersUpdate).toHaveBeenCalledWith({ id: "p4", name: "Mine", base_url: "https://b.example/v1", key: "sk-new" });
});

test("provider refresh preserves a backward selection in model search and replacement fields", async () => {
  const panel = mount();
  await panel.load();
  click('[data-pv="open"]');
  await flush();
  const refresh = async (selector: string) => {
    const field = root.querySelector<HTMLInputElement>(selector)!;
    field.value = "example";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.focus();
    field.setSelectionRange(1, 5, "backward");
    await panel.load();
    const next = root.querySelector<HTMLInputElement>(selector)!;
    expect(document.activeElement).toBe(next);
    expect([next.value, next.selectionStart, next.selectionEnd, next.selectionDirection]).toEqual(["example", 1, 5, "backward"]);
  };
  await refresh("#pv-model-search");
  click('[data-pv="settings"]');
  click('[data-pv="replace"]');
  await refresh('.pv-field input[type="password"]');
});

test("the directory's cards are as high as their own words, the last group's like the others", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync("src/main/providers.css", "utf8").replace(/\r\n/g, "\n");
  expect(css).toMatch(/^\.pv-grid \{[^}]*grid-auto-rows: max-content;/m);
});

test("repairing a provider that is turned off goes to its button that turns it on", async () => {
  api.providersList.mockResolvedValue({ providers: [{ ...connected, enabled: false }] });
  const panel = mount(); await panel.load();
  panel.openRepair(connected.id);
  expect(document.activeElement).toBe(root.querySelector(`[data-pv="enable"][data-id="${connected.id}"]`));
  expect(root.querySelector('[role="dialog"]')).toBeNull();
});

test("providers that cannot be read are one card with one line and Retry, and no card that cannot be used", async () => {
  document.body.append(root);
  api.providersList.mockRejectedValueOnce(new Error("fixture"));
  const panel = mount(); await panel.load();
  const section = root.querySelector(".pv")!;
  expect(section.textContent).toBe(t("models.providers") + t("providers.unread") + t("providers.retry"));
  expect([...section.querySelectorAll("button")].map(button => button.disabled)).toEqual([false]);
  const retry = section.querySelector<HTMLButtonElement>('.unread-card [data-pv="retry"]')!;
  retry.focus(); retry.click(); await flush();
  expect(root.querySelector(".unread-card")).toBeNull();
  expect(document.activeElement?.closest(".pv")).not.toBeNull();
});

test("a save that failed leaves no message on the page once its dialog is closed", async () => {
  api.providersList.mockResolvedValue({ providers: [] });
  const panel = mount(); await panel.load();
  connect('[data-pv="add"][data-id="openai"]');
  fill('input[type="password"]', "write-only-secret");
  api.providersAdd.mockRejectedValue(new Error("fixture"));
  click('[data-pv="connect"]'); await flush();
  expect(root.querySelector('#pv-dialog [role="alert"]')).not.toBeNull();
  click('[data-pv="close"]');
  expect(root.querySelector('[role="alert"]')).toBeNull();
  expect(root.textContent).not.toContain(t("providers.error"));
  expect(panel.view().error).toBeNull();
});

test("an enable that failed is said on that provider's row and cleared by the next press", async () => {
  api.providersList.mockResolvedValue({ providers: [{ ...connected, enabled: false }] });
  api.providersUpdate.mockRejectedValueOnce(new Error("fixture"));
  const panel = mount(); await panel.load();
  click('[data-pv="enable"]'); await flush();
  const line = root.querySelector('.pv-item .d[role="alert"]')!;
  expect(line.textContent).toBe(t("providers.enableFailed"));
  expect(line.classList.contains("is-failed")).toBe(true);
  expect(root.querySelectorAll('[role="alert"]')).toHaveLength(1);
  click('[data-pv="directory"]');
  expect(root.querySelector(".pv-item .d")!.textContent).toBe(t("providers.off"));
  expect(root.querySelector(".pv-item [role=\"alert\"]")).toBeNull();
});

test("a Keychain refusal on save asks again and saves the same typed key, which the page never holds as text", async () => {
  api.providersList.mockResolvedValue({ providers: [] });
  api.keychainAskAgain.mockResolvedValue({ refused: false });
  api.providersAdd.mockRejectedValueOnce(new Error("[-32603] keychain_refused"))
    .mockResolvedValueOnce({ provider: { ...connected, id: "p9" } });
  const panel = mount(); await panel.load();
  connect('[data-pv="add"][data-id="openai"]');
  fill('input[type="password"]', "write-only-secret");
  click('[data-pv="connect"]'); await flush();
  const said = root.querySelector('#pv-dialog .pv-test-status[role="alert"]')!;
  expect(said.querySelector("span")!.textContent).toBe(t("providers.keychainSave"));
  expect(said.querySelector('[data-pv="keychain"]')!.textContent).toBe(t("keychain.askAgain"));
  expect(root.querySelector<HTMLInputElement>('input[type="password"]')!.value).toBe("write-only-secret");
  expect(root.innerHTML).not.toContain("write-only-secret");
  click('[data-pv="keychain"]'); await flush();
  expect(api.keychainAskAgain).toHaveBeenCalledOnce();
  expect(api.providersAdd).toHaveBeenCalledTimes(2);
  expect(api.providersAdd).toHaveBeenLastCalledWith({ kind: "openai", key: "write-only-secret" });
  expect(root.querySelector('[data-pv="keychain"]')).toBeNull();
  expect(root.innerHTML).not.toContain("write-only-secret");
});

test("the words and the button stay when asking the Keychain again fails", async () => {
  api.providersTest.mockResolvedValue({ ok: false, kind: "keychain", models: 0 });
  api.keychainAskAgain.mockRejectedValue(new Error("fixture"));
  const panel = mount(); await panel.load(); click('[data-pv="open"]'); await flush();
  click('[data-pv="keychain"]'); await flush();
  expect(api.providersTest).toHaveBeenCalledTimes(1);
  expect(root.querySelector<HTMLButtonElement>('[data-pv="keychain"]')!.disabled).toBe(false);
  expect(root.querySelector(".pv-test-status span")!.textContent).toBe(t("providers.keychain"));
});

test("a saved provider the Keychain kept back says so on its row and asks again in its dialog, then tests again", async () => {
  api.providersList.mockResolvedValue({ providers: [{ ...connected, status: "keychain" }] });
  api.providersTest.mockResolvedValueOnce({ ok: false, kind: "keychain", models: 0 });
  api.keychainAskAgain.mockResolvedValue({ refused: false });
  const panel = mount(); await panel.load();
  expect(root.querySelector(".pv-item .d")!.textContent).toBe(t("providers.keychain"));
  click('[data-pv="open"]'); await flush();
  expect(root.querySelector("#pv-dialog")!.getAttribute("data-pv-view")).toBe("models");
  expect(root.querySelector(".pv-test-status span")!.textContent).toBe(t("providers.keychain"));
  expect(root.querySelector('[data-pv="repair"], [data-k="pv-repair"]')).toBeNull();
  click('[data-pv="keychain"]'); await flush();
  expect(api.providersTest).toHaveBeenCalledTimes(2);
  expect(root.querySelector('[data-pv="keychain"]')).toBeNull();
});
