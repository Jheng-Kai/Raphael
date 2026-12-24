// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import { connectorCardHTML } from "./connector-card";
import { mountInlineConnectionSetup } from "./connection-setup";
import { setLocale, t } from "./i18n";
const api = vi.hoisted(() => ({ connectorsToolkit: vi.fn(), openExternalUrl: vi.fn() }));
vi.mock("./api", () => api);
afterEach(() => { document.body.replaceChildren(); vi.clearAllMocks(); setLocale("zh-TW"); });

const sampleCard = (guide?: { steps: string[]; source: string }) => connectorCardHTML({ id: "sample", app: "sample", name: "Sample", state: "pending", needs: "key", error: null,
  reconnect: false, tool_count: null, expires_at_ms: 0, resumed: false, ...(guide ? { guide } : {}) });

test("a card whose catalog gives no guide and whose member confirmed no steps shows no instructions of its own", async () => {
  for (const needs of ["key", "own_app"] as const) {
    api.connectorsToolkit.mockResolvedValue({ slug: "sample", name: "Sample", needs, fields: [{ name: "key", label: "Key", secret: true, required: true }], guide_url: null, app_url: "https://sample.example", redirect_url: null });
    const thread = document.createElement("div"); document.body.append(thread);
    thread.innerHTML = sampleCard();
    const controller = mountInlineConnectionSetup(thread, vi.fn());
    await vi.waitFor(() => expect(thread.querySelector("[data-setup-field]")).not.toBeNull());
    expect(thread.querySelector(".card-disclosure"), needs).toBeNull();
    expect(thread.querySelector(".cn-steps, .cn-where, [data-dlg]"), needs).toBeNull();
    controller.disconnect(); thread.remove();
  }
});

test("the card shows the catalog's guide link and, word for word, the steps its member confirmed with their source", async () => {
  setLocale("en");
  api.connectorsToolkit.mockResolvedValue({ slug: "sample", name: "Sample", needs: "key", fields: [{ name: "key", label: "Key", secret: true, required: true }], guide_url: "https://docs.sample.example/keys", app_url: null, redirect_url: null });
  const thread = document.createElement("div"); document.body.append(thread);
  thread.innerHTML = sampleCard({ steps: ["Open Settings > API on sample.example.", "Press Create key and copy it."], source: "https://help.sample.example/api-keys" });
  const controller = mountInlineConnectionSetup(thread, vi.fn());
  await vi.waitFor(() => expect(thread.querySelector(".cn-where")).not.toBeNull());
  expect([...thread.querySelectorAll(".cn-steps li")].map(item => item.textContent)).toEqual(["Open Settings > API on sample.example.", "Press Create key and copy it."]);
  expect(thread.querySelector('[data-dlg="source"]')?.textContent).toBe("help.sample.example");
  const toggle = thread.querySelector<HTMLButtonElement>("[data-card-disclosure]")!;
  expect(toggle.textContent).toBe(t("setup.where")); expect(toggle.dataset.openLabel).toBe(t("setup.where"));
  thread.querySelector<HTMLButtonElement>('[data-dlg="source"]')!.click();
  thread.querySelector<HTMLButtonElement>('[data-dlg="guide"]')!.click();
  await vi.waitFor(() => expect(api.openExternalUrl.mock.calls).toEqual([["https://help.sample.example/api-keys"], ["https://docs.sample.example/keys"]]));
  controller.disconnect();
});

test("a card that asks for one value puts its field and button in one row with a lock only on the note", async () => {
  api.connectorsToolkit.mockResolvedValue({ slug: "sample", name: "Sample", needs: "key", fields: [{ name: "key", label: "API Key", secret: true, required: true }], guide_url: null, app_url: null, redirect_url: null });
  const thread = document.createElement("div"); document.body.append(thread);
  thread.innerHTML = sampleCard();
  const controller = mountInlineConnectionSetup(thread, vi.fn());
  await vi.waitFor(() => expect(thread.querySelector("[data-setup-field]")).not.toBeNull());
  const slot = thread.querySelector("[data-inline-setup]")!;
  expect(slot.classList.contains("is-row")).toBe(true);
  expect(slot.querySelector("[data-setup-field]")!.getAttribute("placeholder")).toBe("API Key");
  expect(slot.querySelector(".cn-label")!.textContent).toBe("API Key");
  expect(slot.querySelectorAll(".field > svg")).toHaveLength(0);
  const {readFileSync}=await import("node:fs"), {resolve}=await import("node:path");
  const css=readFileSync(resolve(import.meta.dirname,"card.css"),"utf8");
  expect(css).toMatch(/\.conversation-card \.inline-connection-setup\.is-row \{ display: flex; flex-wrap: wrap; align-items: flex-end;/);
  expect(css).toMatch(/\.inline-connection-setup\.is-row > \.card-actions \{ flex: 0 0 auto; margin-inline-start: auto; \}/);
  controller.disconnect();
});

test("steps without an https source are not shown", async () => {
  api.connectorsToolkit.mockResolvedValue({ slug: "sample", name: "Sample", needs: "key", fields: [{ name: "key", label: "Key", secret: true, required: true }], guide_url: null, app_url: null, redirect_url: null });
  const thread = document.createElement("div"); document.body.append(thread);
  thread.innerHTML = sampleCard({ steps: ["Guess a page."], source: "javascript:alert(1)" });
  const controller = mountInlineConnectionSetup(thread, vi.fn());
  await vi.waitFor(() => expect(thread.querySelector("[data-setup-field]")).not.toBeNull());
  expect(thread.querySelector(".card-disclosure")).toBeNull();
  controller.disconnect();
});

test("inline field hints stay on one line and the guide heading is not repeated inside its disclosure", async () => {
  setLocale("en");
  const {readFileSync}=await import("node:fs");
  api.connectorsToolkit.mockResolvedValue({slug:"sample",name:"Sample",needs:"key",guide_url:"https://docs.sample.example/keys",fields:[{name:"key",label:"API Key",description:"A long catalog hint for this field",secret:true,required:true}]});
  const thread=document.createElement("div");document.body.append(thread);
  thread.innerHTML=connectorCardHTML({id:"sample",app:"sample",name:"Sample",needs:"key",state:"pending",error:null,reconnect:false,tool_count:null,expires_at_ms:0,resumed:false});
  const controller=mountInlineConnectionSetup(thread,vi.fn());
  await vi.waitFor(()=>expect(thread.querySelector(".cn-hint")).not.toBeNull());
  expect(thread.querySelector(".cn-hint")?.getAttribute("title")).toBe("A long catalog hint for this field");
  expect(thread.querySelector(".card-detail")?.hasAttribute("hidden")).toBe(true);
  expect(thread.querySelector(".cn-where h3")).toBeNull();
  const {resolve}=await import("node:path");
  const css=readFileSync(resolve(import.meta.dirname,"card.css"),"utf8");
  expect(css).toMatch(/\.inline-connection-setup \.cn-hint\s*\{[^}]*white-space:\s*nowrap/);
  controller.disconnect();
});
test("the card's form arriving moves no scroll of its own: the thread's one stick keeps a reader at the bottom, and one reading earlier lines stays put", async () => {
  api.connectorsToolkit.mockResolvedValue({ slug: "sample", name: "Sample", needs: "key", fields: [{ name: "key", label: "Key", secret: true, required: true }] });
  for (const from of [900, 200]) {
    const scroller = document.createElement("div"); scroller.className = "ra-scroll"; document.body.append(scroller);
    const thread = document.createElement("div"); scroller.append(thread);
    thread.innerHTML = connectorCardHTML({ id: "sample", app: "sample", name: "Sample", state: "pending", needs: "key", error: null, reconnect: false, tool_count: null, expires_at_ms: 0, resumed: false });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => 100 });
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => thread.querySelector("[data-setup-field]") ? 1300 : 1000 });
    scroller.scrollTop = from;
    const controller = mountInlineConnectionSetup(thread, vi.fn());
    await vi.waitFor(() => expect(thread.querySelector("[data-setup-field]")).not.toBeNull());
    expect(scroller.scrollTop, `from ${from}`).toBe(from);
    controller.disconnect(); scroller.remove();
  }
});

test("conversation key setup stays inline and sends secrets only to its own connection call", async () => {
  api.connectorsToolkit.mockResolvedValue({ slug: "sample", name: "Sample", needs: "key", fields: [{ name: "key", label: "Key", secret: true, required: true }], guide_url: "https://example.invalid/keys" });
  const thread = document.createElement("div"); document.body.append(thread);
  thread.innerHTML = connectorCardHTML({ id: "sample", app: "sample", name: "Sample", state: "pending", needs: "key", error: null, reconnect: false, tool_count: null, expires_at_ms: 0, resumed: false });
  const connect = vi.fn(async (_id: string, _fields: Record<string, string>) => ({ connected: true }));
  const controller = mountInlineConnectionSetup(thread, connect);
  await vi.waitFor(() => expect(thread.querySelector('input[type="password"]')).not.toBeNull());
  const input = thread.querySelector<HTMLInputElement>("input")!; input.value = "synthetic-secret-value";
  thread.querySelector<HTMLButtonElement>("[data-inline-submit]")!.click();
  await vi.waitFor(() => expect(connect).toHaveBeenCalledExactlyOnceWith("sample", { key: "synthetic-secret-value" }));
  expect(input.value).toBe("synthetic-secret-value"); expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(JSON.stringify(api.connectorsToolkit.mock.calls)).not.toContain("synthetic-secret-value");
  expect(document.body.innerHTML).not.toContain("synthetic-secret-value");
  expect(thread.querySelector(".card-detail")?.hasAttribute("hidden")).toBe(true);
  controller.disconnect();
});

test("Enter in a setup field sends again what the card's own Save sends", async () => {
  api.connectorsToolkit.mockResolvedValue({ slug: "sample", name: "Sample", needs: "key", fields: [{ name: "key", label: "Key", secret: true, required: true }] });
  const thread = document.createElement("div"); document.body.append(thread);
  thread.innerHTML = connectorCardHTML({ id: "enter", app: "sample", name: "Sample", state: "pending", needs: "key", error: null, reconnect: false, tool_count: null, expires_at_ms: 0, resumed: false });
  const connect = vi.fn(async () => ({ connected: false, error: "key_rejected" }));
  const controller = mountInlineConnectionSetup(thread, connect);
  await vi.waitFor(() => expect(thread.querySelector("[data-setup-field]")).not.toBeNull());
  const field = thread.querySelector<HTMLInputElement>("[data-setup-field]")!; field.value = "synthetic-entered-key";
  const enter = () => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  enter();
  await vi.waitFor(() => expect(thread.querySelector(".card-failure-note")).not.toBeNull());
  expect(thread.querySelector("[data-card-retry]")).toBeNull();
  enter();
  await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(2));
  controller.disconnect();
});

test("an own server's card asks for its address and token from the card itself and sends them only to its connection", async () => {
  const thread = document.createElement("div"); document.body.append(thread);
  thread.innerHTML = connectorCardHTML({ id: "n8n-card", app: "n8n", name: "n8n", state: "pending", needs: "own_server", error: null, reconnect: false, tool_count: null, expires_at_ms: 0, resumed: false,
    fields: [{ name: "url", label: "MCP server address", required: true, secret: false }, { name: "token", label: "Access token", required: true, secret: true }] });
  const connect = vi.fn(async (_id: string, _fields: Record<string, string>) => ({ connected: true }));
  const controller = mountInlineConnectionSetup(thread, connect);
  await vi.waitFor(() => expect(thread.querySelectorAll("[data-setup-field]")).toHaveLength(2));
  expect(api.connectorsToolkit).not.toHaveBeenCalled();
  const [url, token] = [...thread.querySelectorAll<HTMLInputElement>("[data-setup-field]")];
  expect([url!.type, token!.type]).toEqual(["text", "password"]);
  thread.querySelector<HTMLButtonElement>("[data-inline-submit]")!.click();
  expect(connect).not.toHaveBeenCalled();
  url!.value = "https://n8n.example.invalid/mcp-server/http"; token!.value = "synthetic-token";
  thread.querySelector<HTMLButtonElement>("[data-inline-submit]")!.click();
  await vi.waitFor(() => expect(connect).toHaveBeenCalledExactlyOnceWith("n8n-card", { url: "https://n8n.example.invalid/mcp-server/http", token: "synthetic-token" }));
  expect([url!.value, token!.value]).toEqual(["https://n8n.example.invalid/mcp-server/http", "synthetic-token"]);
  expect(document.body.innerHTML).not.toContain("synthetic-token");
  controller.disconnect();
});

test("a rejected setup retains the inline form node, values and folded guide", async () => {
 const setup = await import("./connection-setup");
 api.connectorsToolkit.mockResolvedValue({ slug: "sample", name: "Sample", needs: "key", fields: [{ name: "key", label: "Key", secret: true, required: true }] });
 const thread = document.createElement("div"); document.body.append(thread);
 const html = connectorCardHTML({ id: "sample", app: "sample", name: "Sample", state: "pending", needs: "key", error: null, reconnect: false, tool_count: null, expires_at_ms: 0, resumed: false });
 const before = document.createElement("div"); before.innerHTML = html; thread.append(before);
 const controller = mountInlineConnectionSetup(thread, vi.fn());
 await vi.waitFor(() => expect(before.querySelector("input")).not.toBeNull());
 const field = before.querySelector<HTMLInputElement>("input")!; field.value = "synthetic-kept-key";
 const after = document.createElement("div"); after.innerHTML = html.replace('data-card-state="pending"', 'data-card-state="failed"');
 const restore = setup.carryInlineSetup(before, after); before.before(after); restore(); before.remove();
 await Promise.resolve();
 expect(after.querySelector("input")).toBe(field); expect(field.value).toBe("synthetic-kept-key");
 expect(api.connectorsToolkit).toHaveBeenCalledTimes(1); controller.disconnect();
});


test("a secret card folds its catalog guide link and never reads the typed key for metadata", async () => {
 const { secretCardHTML } = await import("./secret-card");
 api.connectorsToolkit.mockResolvedValue({slug:"sample",name:"Sample",needs:"key",fields:[],guide_url:"https://example.invalid/keys"});
 const thread=document.createElement("div");document.body.append(thread);
 thread.innerHTML=secretCardHTML({id:"secret-guide",name:"Sample",secret:"API_KEY",state:"pending",error:null,expires_at_ms:0,resumed:false});
 const controller=mountInlineConnectionSetup(thread,vi.fn());
 await vi.waitFor(()=>expect(thread.querySelector('[data-secret-guide-open]')).not.toBeNull());
 expect(thread.querySelector('.card-detail')?.hasAttribute('hidden')).toBe(true);
 thread.querySelector<HTMLButtonElement>('[data-secret-guide-open]')!.click();
 expect(api.openExternalUrl).toHaveBeenCalledWith('https://example.invalid/keys');
 expect(api.connectorsToolkit).toHaveBeenCalledWith('sample'); controller.disconnect();
});

test("a failed guide is retried by its own button without submitting the typed secret", async () => {
  const { secretCardHTML, carryTyped } = await import("./secret-card");
  const { patchThread } = await import("./thread-diff");
  api.connectorsToolkit.mockResolvedValue({slug:"sample", name:"Sample", needs:"key", fields:[], guide_url:"https://example.invalid/keys"});
  api.openExternalUrl.mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValue(undefined);
  const thread = document.createElement("div"); document.body.append(thread);
  const html = secretCardHTML({id:"guide", name:"Sample", secret:"API_KEY", state:"pending", error:null, expires_at_ms:0, resumed:false});
  const drawn = new WeakMap<Element, string>();
  const redraw = (n: number) => patchThread(thread, [{ key: "key", html: `<div>${n}${html}</div>` }], drawn, {
    carry(old, fresh) {
      const restore = carryTyped(old, fresh);
      return () => { old.replaceWith(fresh); restore(); };
    },
  });
  redraw(1);
  const connect = vi.fn(), controller = mountInlineConnectionSetup(thread, connect);
  await vi.waitFor(() => expect(thread.querySelector("[data-secret-guide-open]")).not.toBeNull());
  const field = thread.querySelector<HTMLInputElement>("[data-secret-input]")!; field.value = "synthetic-unsent-key";
  thread.querySelector<HTMLButtonElement>("[data-card-disclosure]")!.click();
  thread.querySelector<HTMLButtonElement>("[data-secret-guide-open]")!.click();
  redraw(2);
  await vi.waitFor(() => expect(thread.querySelector(".card-failure-note")).not.toBeNull());
  expect(thread.querySelector("[data-card-retry]")).toBeNull();
  redraw(3);
  expect(thread.querySelector(".card-detail")?.hasAttribute("hidden")).toBe(false);
  expect(thread.querySelector<HTMLInputElement>("[data-secret-input]")?.value).toBe(field.value);
  thread.querySelector<HTMLButtonElement>("[data-secret-guide-open]")!.click();
  await vi.waitFor(() => expect(api.openExternalUrl).toHaveBeenCalledTimes(2));
  expect(field.value).toBe("synthetic-unsent-key"); expect(connect).not.toHaveBeenCalled();
  expect(JSON.stringify(api.openExternalUrl.mock.calls)).not.toContain("synthetic-unsent-key");
  controller.disconnect();
});

test("the footer takes no space after setup loads or moves and returns for a visible action", async () => {
  const css = readFileSync(`${import.meta.dirname}/card.css`, "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain(".conversation-card > footer.card-actions:not(:has(> :not([hidden]))) { display: none; }");
  api.connectorsToolkit.mockResolvedValue({ slug: "sample", name: "Sample", needs: "key", fields: [{ name: "key", label: "Key", secret: true, required: true }] });
  const thread = document.body.appendChild(document.createElement("div"));
  const before = thread.appendChild(document.createElement("div"));
  before.innerHTML = sampleCard();
  const { carryInlineSetup } = await import("./connection-setup");
  const actions = () => thread.querySelectorAll(".conversation-card > footer.card-actions > :not([hidden])");
  expect(actions()).toHaveLength(1);
  const controller = mountInlineConnectionSetup(thread, vi.fn());
  try {
    await vi.waitFor(() => expect(before.querySelector("input")).not.toBeNull());
    expect(actions()).toHaveLength(0);
    const after = document.createElement("div");
    after.innerHTML = sampleCard();
    const restore = carryInlineSetup(before, after);
    before.before(after); restore(); before.remove();
    expect(actions()).toHaveLength(0);
    after.querySelector("footer")!.append(document.createElement("button"));
    expect(actions()).toHaveLength(1);
  } finally { controller.disconnect(); }
});

test("the blocks inside a card's setup disclosure stand apart", () => {
  const css = readFileSync(`${import.meta.dirname}/connection-setup.css`, "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain(".inline-connection-setup .card-detail > * + * { margin-top: var(--sp-3); }");
});
