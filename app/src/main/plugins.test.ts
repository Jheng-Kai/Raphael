// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ManagedConnector, Toolkit } from "./plugins-data";
import { managedGroup, pluginLogoURL, storePlugin } from "./plugins-data";
import { setLocale, t } from "./i18n";

const api = vi.hoisted(() => ({
  integrationsCatalog: vi.fn(), integrationsConnect: vi.fn(), integrationsConnectCancel: vi.fn(),
  toolsetsList: vi.fn(), integrationsAudit: vi.fn(), integrationsDisconnect: vi.fn(),
  connectorsStatus: vi.fn(), connectorsCatalog: vi.fn(), connectorsCategories: vi.fn(),
  connectorsTools: vi.fn(), connectorsSetTools: vi.fn(), connectorsConnect: vi.fn(),
  connectorsGoogleConnect: vi.fn(), connectorsDisconnect: vi.fn(), connectorsSetKey: vi.fn(),
  integrationsInventory: vi.fn(), membersList: vi.fn(), membersSkillsList: vi.fn(),
  connectorsToolkit: vi.fn(), openExternalUrl: vi.fn(), core: vi.fn(),
}));
vi.mock("./api", () => api);
vi.mock("./ui", async original => ({ ...(await original<typeof import("./ui")>()), toaster: { info: vi.fn() } }));
import { connectionsHTML, createConnections, emptyConnectionsView } from "./connections";
import { closeMenu, toaster } from "./ui";

let connectors: ManagedConnector[];
const toolkit: Toolkit = { slug: "notion", name: "Notion", description: "Workspace notes", logo: "https://logos.composio.dev/notion.svg", categories: ["docs", "other"], needs: "sign_in", no_auth: false };
const tools = [
  { slug: "NOTION_SEARCH", name: "Search", description: "Find notes", kind: "read", enabled: true },
  { slug: "NOTION_CREATE", name: "Create", description: "Add a note", kind: "write", enabled: true },
  { slug: "NOTION_DELETE", name: "Delete", description: "Remove a note", kind: "write", enabled: false },
];
beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  vi.mocked(toaster.info).mockReset();
  setLocale("en");
  document.body.innerHTML = '<main id="root"></main>';
  connectors = [{ id: "composio:notion", kind: "composio", name: "Notion", description: "Workspace notes", status: "ACTIVE", enabled: true, enabled_tools: ["NOTION_SEARCH", "NOTION_CREATE"], disabled_tools: ["NOTION_DELETE"] },
    { id: "google", kind: "google", status: "ACTIVE", enabled: true, enabled_tools: [], disabled_tools: [] }];
  api.toolsetsList.mockResolvedValue({ groups: [{ ...managedGroup(connectors[0]!), id: "custom", source: undefined, catalog_id: null, auth: "none", name: "Local MCP" },
    { ...managedGroup(connectors[0]!), id: "connectors_composio" }, { ...managedGroup(connectors[1]!), id: "connectors_google" }] });
  api.integrationsCatalog.mockResolvedValue({ services: [] });
  api.integrationsAudit.mockResolvedValue({ entries: [] });
  api.integrationsInventory.mockImplementation(async () => {
    const apps = connectors.map(c => ({ id: c.id, name: c.name, enabled: c.enabled, state: c.enabled ? "ready" : "disabled", connected: c.enabled, tools: Number(c.enabled) }));
    return { state: "complete", count: apps.filter(app => app.connected).length, apps };
  });
  api.membersList.mockResolvedValue({ members: [], groups: [] });
  api.membersSkillsList.mockResolvedValue({ skills: [] });
  api.connectorsStatus.mockImplementation(async () => ({ connectors: structuredClone(connectors), composio_configured: true, google_configured: true }));
  api.connectorsCatalog.mockResolvedValue({ items: [toolkit, { ...toolkit, slug: "github", name: "GitHub" }], categories: [{ id: "docs", name: "Documents" }, { id: "other", name: "Other" }] });
  api.connectorsCategories.mockResolvedValue({ items: [{ id: "docs", name: "Documents" }] });
  api.connectorsTools.mockImplementation(async id => ({ items: tools.map(t => ({ ...t, enabled: !connectors.find(c => c.id === id)!.disabled_tools.includes(t.slug) })) }));
  api.connectorsSetTools.mockImplementation(async (id, changes) => { Object.assign(connectors.find(c => c.id === id)!, changes); return {}; });
});
afterEach(() => { closeMenu(); setLocale("zh-TW"); document.body.innerHTML = ""; vi.useRealTimers(); });

function setup() {
  const root = document.querySelector<HTMLElement>("#root")!;
  const c = createConnections({ root, visible: () => true, redraw: () => { root.innerHTML = connectionsHTML(c.view()); }, tryPrompt: vi.fn() });
  const click = (action: string, id?: string) => {
    const button = document.createElement("button"); button.dataset.conn = action;
    if (id) button.dataset.id = id;
    c.click(button);
  };
  return { c, root, click };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const apps = (root: ParentNode): Element[] => [...root.querySelectorAll(".cs-card")].filter(card => !card.querySelector('[data-id="n8n"], [data-id="google"]'));

test("unifies managed, private Google and custom MCP without bridge duplicates", async () => {
  const { c, root, click } = setup(); await c.load();
  expect(c.view().groups).toHaveLength(3);
  expect(root.querySelector(".cs-linked")).toBeNull();
  expect(root.querySelector('[data-conn="connected"]')).not.toBeNull();
  click("connected");
  expect(root.querySelectorAll(".cs-body > .cs-grid")).toHaveLength(1);
  expect(root.querySelectorAll(".cs-linked")).toHaveLength(3);
  for (const row of root.querySelectorAll(".cs-linked")) {
    expect(row.querySelector('[data-conn="enable"]')).not.toBeNull();
    expect(row.querySelector("button.cs-main")).not.toBeNull();
    expect(row.querySelector('[data-conn="server-menu"]')).toBeNull();
  }
  expect(root.textContent).toContain("Google (private)");
  c.reset();
});

test("managed detail folds its tools into one line that unfolds into a switch each, and contains disconnect only in overflow", async () => {
  const { c, root, click } = setup(); await c.load(); click("open", "composio:notion"); await settle();
  expect(root.querySelectorAll('[data-conn="tool"]')).toHaveLength(0);
  click("tool-list");
  expect(root.querySelectorAll(".cs-plugin-tools section")).toHaveLength(2);
  expect(root.querySelectorAll('[data-conn="tool"]')).toHaveLength(3);
  expect(root.querySelector('[data-tool="NOTION_DELETE"]')?.getAttribute("aria-checked")).toBe("false");
  expect(root.querySelector('[data-conn="disconnect"]')).toBeNull();
  c.click(root.querySelector('[data-conn="server-menu"]')!);
  expect(document.querySelector('.menu [data-conn="disconnect"]')).not.toBeNull();
  expect(document.querySelector('.menu [data-conn="edit-server"]')).toBeNull(); c.reset();
});

test("a failed managed status read leaves the apps listed, and a retry restores the complete list of the connected", async () => {
  api.connectorsStatus.mockRejectedValueOnce(new Error("offline"));
  const { c, root, click } = setup(); await c.load();
  expect(c.view().groups).toBe("failed");
  expect(root.querySelectorAll(".cs-card").length).toBeGreaterThan(0);
  click("retry-connections"); await settle();
  expect(c.view().groups).toHaveLength(3);
  click("connected");
  expect(root.querySelectorAll(".cs-linked")).toHaveLength(3); c.reset();
});

test("individual tool toggles preserve all other exclusions and refresh immediately", async () => {
  const { c, root, click } = setup(); await c.load(); click("open", "composio:notion"); await settle(); click("tool-list");
  c.click(root.querySelector('[data-tool="NOTION_SEARCH"]')!); await settle();
  expect(api.connectorsSetTools).toHaveBeenCalledWith("composio:notion", { disabled_tools: ["NOTION_DELETE", "NOTION_SEARCH"] });
  expect(root.querySelector('[data-tool="NOTION_SEARCH"]')?.getAttribute("aria-checked")).toBe("false"); c.reset();
});

test("managed app switches preserve exclusions when disabling and enabling the app", async () => {
  const { c, root, click } = setup(); await c.load(); click("connected");
  expect(root.querySelector('[data-conn="enable"][data-id="composio:notion"]')?.getAttribute("aria-checked")).toBe("true");
  click("enable", "composio:notion"); await settle();
  expect(api.connectorsSetTools).toHaveBeenLastCalledWith("composio:notion", { enabled: false });
  click("enable", "composio:notion"); await settle();
  expect(api.connectorsSetTools).toHaveBeenLastCalledWith("composio:notion", { enabled: true });
  expect(connectors[0]!.disabled_tools).toEqual(["NOTION_DELETE"]); c.reset();
});

test("turning on the last app keeps every heading and row in place and updates its connection line", async () => {
  connectors[0]!.enabled = false;
  connectors.push({ ...connectors[0]!, id: "composio:notes", name: "Notes", enabled: true, enabled_tools: [] });
  api.toolsetsList.mockResolvedValue({ groups: [] });
  api.integrationsInventory.mockImplementation(async () => {
    const apps = connectors.map(({ id, enabled }) => {
      const connected = enabled && id !== "composio:notes";
      return { id, enabled, connected, state: connected ? "ready" : enabled ? "no_tools" : "disabled", tools: Number(connected) };
    });
    return { state: "complete", count: apps.filter(app => app.connected).length, apps };
  });
  const { c, root, click } = setup();
  await c.load();
  click("connected");
  const order = () => [...root.querySelectorAll<HTMLElement>(".cs-body h3, .cs-linked")].map(el => el.dataset.id ?? el.textContent);
  const initial = order();
  expect(initial).toEqual(["Apps", "google", "Not connected", "composio:notes", "Turned off", "composio:notion"]);
  const row = () => root.querySelector<HTMLElement>('.cs-linked[data-id="composio:notion"]')!;
  const toggle = () => row().querySelector('[role="switch"]')!;
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  c.click(toggle());
  await settle();
  expect(order()).toEqual(initial);
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(row().querySelector(".ds")?.textContent).toBe("Connected");
  click("back");
  click("connected");
  expect(order()).toEqual(["Apps", "composio:notion", "google", "Not connected", "composio:notes"]);
  expect(row().querySelector(".ds")?.textContent).toBe("Workspace notes");
  c.reset();
});

test("managed kind switches preserve other and unknown exclusions, leave the app off, and turn a partial kind fully on", async () => {
  connectors[0]!.disabled_tools = ["NOTION_SEARCH", "NOTION_DELETE", "UNLISTED_TOOL"];
  connectors[0]!.enabled = false;
  const { c, root, click } = setup(); await c.load(); click("open", "composio:notion"); await settle();
  const press = async (kind: string) => { c.click(root.querySelector(`[data-conn="kind"][data-kind="${kind}"]`)!); await settle(); };
  await press("write");
  expect(api.connectorsSetTools).toHaveBeenLastCalledWith("composio:notion", { disabled_tools: ["NOTION_SEARCH", "UNLISTED_TOOL"] });
  await press("write");
  expect(new Set(connectors[0]!.disabled_tools)).toEqual(new Set(["NOTION_SEARCH", "UNLISTED_TOOL", "NOTION_CREATE", "NOTION_DELETE"]));
  await press("read");
  expect(connectors[0]!.disabled_tools).not.toContain("NOTION_SEARCH");
  expect(connectors[0]!.disabled_tools).toContain("NOTION_CREATE");
  expect(connectors[0]!.enabled).toBe(false);
  expect(root.querySelector('[aria-checked="mixed"]')).toBeNull(); c.reset();
});

test.each(["zh-TW", "en", "ja"] as const)("toolkit refusal has its own localized value-free login error in %s", async locale => {
  setLocale(locale);
  api.connectorsConnect.mockRejectedValue(new Error("toolkit_not_allowed"));
  const { c, root, click } = setup(); await c.load(); click("open-store", "github"); click("join", "github"); await settle();
  const error = root.querySelector('[role="alert"]')?.textContent;
  expect(error).toBe({ "zh-TW": "Composio 尚未允許這個應用程式登入，請重試連結。", en: "Composio has not allowed this app to sign in. Try connecting again.", ja: "Composio がこのアプリのログインを許可していません。もう一度接続してください。" }[locale]);
  expect(root.innerHTML).not.toContain("ToolRouterV2_ToolkitNotAllowed"); c.reset();
});

test("failed tool reads remain visible and can be retried", async () => {
  api.connectorsTools.mockRejectedValueOnce(new Error("network"));
  const { c, root, click } = setup(); await c.load(); click("open", "composio:notion"); await settle();
  expect(root.querySelector('[role="alert"]')).not.toBeNull();
  click("refresh", "composio:notion"); await settle(); click("tool-list");
  expect(root.querySelectorAll('[data-conn="tool"]')).toHaveLength(3); c.reset();
});

test("the apps are deduplicated, connected ones stay listed with a check, and the categories and the search filter locally", async () => {
  api.connectorsCatalog.mockResolvedValue({ items: [toolkit, toolkit,
    { ...toolkit, slug: "github", name: "GitHub", categories: [{ id: "other", name: "Other" }, "docs"] },
    { ...toolkit, slug: "uncategorized", name: "Uncategorized", categories: [] }],
    categories: [{ id: "other", name: "Other" }, { id: "docs", name: "Documents" }] });
  const { c, root, click } = setup(); await c.load(); await settle();
  expect(root.querySelectorAll('[data-conn="store-group"]')).toHaveLength(10);
  expect(apps(root)).toHaveLength(3);
  expect(root.querySelectorAll('[data-conn="open-store"][data-id="notion"]')).toHaveLength(1);
  const notion = root.querySelector('[data-conn="open-store"][data-id="notion"]')!.closest(".cs-card")!;
  expect(notion.querySelector(".cs-state")).not.toBeNull();
  expect(notion.querySelector('[data-conn="join"]')).toBeNull();
  expect(root.querySelector('[data-conn="load-more"]')).toBeNull();
  expect(root.querySelector(".cs-sec h2")?.textContent).toBe("Recommended for you");
  expect(root.querySelectorAll('[data-conn="join"][data-id="github"]')).toHaveLength(1);
  const requests = api.connectorsCatalog.mock.calls.length;
  click("store-group", "other");
  expect(apps(root)).toHaveLength(2);
  expect(root.querySelector('[data-id="github"]')).not.toBeNull();
  expect(root.querySelector('[data-id="uncategorized"]')).not.toBeNull();
  c.input({ id: "conn-search", value: "GitHub" } as HTMLInputElement);
  expect(apps(root)).toHaveLength(1);
  click("store-group", "");
  expect((root.querySelector("#conn-search") as HTMLInputElement | null)?.value ?? "").toBe("");
  c.input({ id: "conn-search", value: "Workspace" } as HTMLInputElement);
  expect(apps(root)).toHaveLength(3);
  expect(api.connectorsCatalog).toHaveBeenCalledTimes(requests);
  expect(api.connectorsCategories).not.toHaveBeenCalled(); c.reset();
});

test("local filters apply to an in-flight full catalog, and reset ignores a late reply", async () => {
  let finish!: (value: unknown) => void;
  api.connectorsCatalog.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const { c, root, click } = setup(); const loaded = c.load(); await settle();
  click("retry-store"); await settle();
  click("store-group", "other");
  c.input({ id: "conn-search", value: "GitHub" } as HTMLInputElement);
  expect(apps(root)).toHaveLength(1);
  finish({ items: [], categories: [] }); await loaded;
  expect(apps(root)).toHaveLength(1);
  expect(c.view().composioCatalog).toHaveLength(2);
  let late!: (value: unknown) => void;
  api.connectorsCatalog.mockReturnValueOnce(new Promise(resolve => { late = resolve; }));
  click("retry-store"); c.reset(); late({ items: [], categories: [] }); await settle();
  expect(c.view().composioCatalog).toHaveLength(2);
});

test("a failed refresh preserves the last full list of apps", async () => {
  const { c, root, click } = setup(); await c.load(); await settle();
  const before = root.querySelectorAll(".cs-card").length;
  expect(before).toBeGreaterThan(0);
  api.connectorsCatalog.mockRejectedValueOnce(new Error("offline"));
  click("retry-store"); await settle();
  expect(root.querySelectorAll(".cs-card")).toHaveLength(before);
  expect(c.view().composioCatalog).toHaveLength(2); c.reset();
});

test("missing key offers an optional dialog without requesting managed apps", async () => {
  api.connectorsStatus.mockResolvedValue({ connectors: [], composio_configured: false });
  const { c, root, click } = setup(); await c.load();
  expect(root.querySelector("#conn-key")).toBeNull();
  expect(root.querySelector(".cs-composio-setup")).not.toBeNull();
  expect(root.querySelectorAll(".cs-card").length).toBeGreaterThan(0);
  click("configure-composio");
  expect(root.querySelector<HTMLInputElement>("#conn-key")?.type).toBe("password");
  expect(root.querySelector(".cs-key-form > .dlg-sub:first-child")?.textContent).toContain("Settings > Project Settings > API Keys");
  expect(root.querySelector(".cs-key-form > .dlg-sub + .fld > label.flabel")?.getAttribute("for")).toBe("conn-key");
  expect(root.querySelector(".cs-composio-section")).toBeNull();
  expect(api.connectorsCatalog).not.toHaveBeenCalled();
});

test.each([false, true])("saving a key never retains or echoes its value (failure %s)", async failed => {
  api.connectorsStatus.mockResolvedValue({ connectors: [], composio_configured: false });
  if (failed) api.connectorsSetKey.mockRejectedValue(new Error("ak_secret-provider-error"));
  else api.connectorsSetKey.mockResolvedValue({ configured: true });
  const { c, root, click } = setup(); await c.load(); click("configure-composio");
  root.querySelector<HTMLInputElement>("#conn-key")!.value = "ak_secret";
  click("save-key");
  expect(root.innerHTML).not.toContain("ak_secret"); await settle();
  expect(api.connectorsSetKey).toHaveBeenCalledWith("ak_secret");
  expect(JSON.stringify(c.view())).not.toContain("ak_secret");
  expect(root.innerHTML).not.toContain("ak_secret");
  expect(vi.mocked(toaster.info)).not.toHaveBeenCalled();
  expect(!!root.querySelector('[role="alert"]')).toBe(failed);
  expect(apps(root).length > 0).toBe(!failed); c.reset();
});

test("one login at a time, connecting state, notification refresh and installed result", async () => {
  let finish!: (value: unknown) => void;
  api.connectorsConnect.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  api.integrationsConnectCancel.mockResolvedValue({ cancelled: true });
  const { c, root, click } = setup(); await c.load(); await settle();
  click("join", "github"); click("join", "github");
  expect(api.connectorsConnect).toHaveBeenCalledTimes(1);
  expect(api.connectorsConnect).toHaveBeenCalledWith("github", undefined, [], false);
  expect(root.querySelector(".cs-card .sub.wait")).not.toBeNull();
  expect(root.querySelector<HTMLButtonElement>('[data-conn="cancel-login"]')?.disabled).toBe(false);
  click("cancel-login"); expect(api.integrationsConnectCancel).toHaveBeenCalledTimes(1);
  connectors.push({ ...connectors[0]!, id: "composio:github", name: "GitHub", disabled_tools: [] });
  c.followEvent({ type: "ConnectionsChanged" }); await settle();
  expect(c.view().groups).toHaveLength(4);
  finish({ connected: true }); await settle();
  expect(c.view().screen).toBe("apps"); expect(c.view().login).toBeNull();
  const github = root.querySelector('[data-conn="open-store"][data-id="github"]')!.closest(".cs-card")!;
  expect(github.querySelector(".cs-state")).not.toBeNull();
  expect(github.querySelector('[data-conn="join"], [data-conn="cancel-login"]')).toBeNull();
  expect(toaster.info).not.toHaveBeenCalled();
});

test("failed login restores actions without echoing provider text", async () => {
  api.connectorsConnect.mockRejectedValue(new Error("private provider payload"));
  const { c, click } = setup(); await c.load(); click("join", "github"); await settle();
  expect(c.view().login).toBeNull(); expect(c.view().loginError?.target).toBe("github");
  expect(vi.mocked(toaster.info).mock.calls.flat().join(" ")).not.toContain("private provider");
});

test("managed disconnect asks in the red dialog and private Google reconnect uses its own RPC", async () => {
  api.connectorsDisconnect.mockResolvedValue({ disconnected: true });
  api.connectorsGoogleConnect.mockResolvedValue({ connected: true });
  const { c, click } = setup(); await c.load();
  click("disconnect", "composio:notion"); await settle();
  expect(api.connectorsDisconnect).not.toHaveBeenCalled();
  document.querySelector<HTMLElement>('.mb-delete [data-dlg="delete"]')!.click(); await settle();
  expect(api.connectorsDisconnect).toHaveBeenCalledWith("composio:notion");
  expect(api.integrationsDisconnect).not.toHaveBeenCalled();
  click("relogin", "google"); await settle(); expect(api.connectorsGoogleConnect).toHaveBeenCalled(); c.reset();
});

test("only trusted remote logos are rendered and they never send a referrer", () => {
  for (const url of ["http://logos.composio.dev/a.svg", "https://composio.dev.evil/a.svg", "https://user@composio.dev/a", "javascript:alert(1)", "https://logos.composio.dev:8443/a.svg"])
    expect(pluginLogoURL(url)).toBeNull();
  const unknown: Toolkit = { ...toolkit, slug: "acmecrm", name: "Acmecrm", logo: "https://logos.composio.dev/acmecrm.svg" };
  const html = connectionsHTML({ ...emptyConnectionsView(), configured: true, catalog: [storePlugin(unknown, []), storePlugin(toolkit, [])] });
  expect(html).toContain('src="https://logos.composio.dev/acmecrm.svg"');
  expect(html).toContain('referrerpolicy="no-referrer"');
  expect(html).not.toContain('src="https://logos.composio.dev/notion.svg"');
});


test.each(["zh-TW", "en", "ja"] as const)("key failure copy is specific and private in %s", async locale => {
  const messages = {
    "zh-TW": ["這是 OpenRouter 的金鑰，請到「設定 → 模型」輸入。", "Composio 不接受這把金鑰。請使用 Composio「Settings → Project Settings → API Keys」中的專案金鑰。", "連不上 Composio，請稍後再試。", "無法儲存金鑰，請檢查金鑰後重試。", "這是 Composio 的消費者金鑰（ck_ 開頭）。請改用專案金鑰：Composio「Settings → Project Settings → API Keys」。"],
    en: ["This is an OpenRouter key. Enter it in Settings → Models.", "Composio did not accept this key. Use a project key from Composio Settings → Project Settings → API Keys.", "Could not reach Composio. Try again later.", "Could not save the key. Check it and retry.", "This is a Composio consumer key (starting with ck_). Use a project key from Composio Settings → Project Settings → API Keys."],
    ja: ["これは OpenRouter のキーです。「設定 → モデル」で入力してください。", "Composio がこのキーを受け付けませんでした。Composio の「Settings → Project Settings → API Keys」にあるプロジェクトキーを使用してください。", "Composio に接続できません。しばらくしてから再試行してください。", "キーを保存できません。確認して再試行してください。", "これは Composio のコンシューマーキー（ck_ で始まるキー）です。Composio の「Settings → Project Settings → API Keys」にあるプロジェクトキーを使用してください。"],
  };
  setLocale(locale);
  api.connectorsStatus.mockResolvedValue({ connectors: [], composio_configured: false });
  const { c, root, click } = setup(); await c.load(); click("configure-composio");
  for (const [kind, index] of [["openrouter_key", 0], ["auth", 1], ["network", 2], ["timeout", 2], ["private-provider-payload", 3], ["consumer_key", 4]] as const) {
    api.connectorsSetKey.mockRejectedValueOnce(new Error(kind));
    const candidate = kind === "consumer_key" ? "ck_private-consumer-test-value" : "private-project-key";
    root.querySelector<HTMLInputElement>("#conn-key")!.value = candidate;
    click("save-key"); await settle();
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(messages[locale][index]);
    expect(root.querySelector<HTMLInputElement>("#conn-key")?.value).toBe(candidate);
    expect(root.innerHTML + JSON.stringify(c.view())).not.toContain(candidate);
    expect(root.textContent).not.toContain("private-provider-payload");
  }
  c.reset();
});


test("built-in services work without a key, search locally, and use their existing join RPC", async () => {
  const own = { ...storePlugin({ ...toolkit, slug: "sentry", name: "Sentry" }, []), source: undefined, popular: true };
  api.integrationsCatalog.mockResolvedValue({ services: [own] });
  api.connectorsStatus.mockResolvedValue({ connectors: [], composio_configured: false });
  api.integrationsConnect.mockReturnValue(new Promise(() => {}));
  const { c, root, click } = setup(); await c.load();
  expect(apps(root)).toHaveLength(1);
  expect(root.querySelector(".n, .num")).toBeNull();
  expect(root.querySelector('[data-conn="configure-composio"]')).not.toBeNull();
  c.input({ id: "conn-search", value: "unmatched" } as HTMLInputElement);
  expect(root.querySelectorAll(".cs-card")).toHaveLength(0);
  expect(root.querySelector(".cs-none")?.textContent).toBe("Nothing matches");
  c.input({ id: "conn-search", value: "Sentry" } as HTMLInputElement);
  expect(apps(root)).toHaveLength(1);
  click("join", "sentry");
  expect(api.integrationsConnect).toHaveBeenCalledWith({ catalog_id: "sentry" });
  expect(api.connectorsConnect).not.toHaveBeenCalled();
  expect(api.connectorsCatalog).not.toHaveBeenCalled(); c.reset();
});

test("own services win across slugs and names, and broad groups filter both sources", async () => {
  api.integrationsCatalog.mockResolvedValue({ services: [{ ...storePlugin(toolkit, []), source: undefined, popular: true }] });
  api.connectorsCatalog.mockResolvedValue({ items: [toolkit, { ...toolkit, slug: "notion-alt" }, { ...toolkit, slug: "github", name: "GitHub", categories: ["developer"] }], categories: [{ id: "docs", name: "Documents" }, { id: "other", name: "Other" }] });
  const { c, root, click } = setup(); await c.load(); await settle();
  expect(apps(root)).toHaveLength(2);
  expect(root.querySelectorAll('[data-conn="join"][data-id="notion"]')).toHaveLength(1);
  click("store-group", "documents"); await settle();
  expect(root.querySelectorAll(".cs-card")).toHaveLength(1);
  expect(root.querySelector('[data-conn="join"][data-id="notion"]')).not.toBeNull();
  click("store-group", "development");
  expect(apps(root)).toHaveLength(1);
  expect(root.querySelector('[data-conn="join"][data-id="github"]')).not.toBeNull(); c.reset();
});

test("a managed catalog failure leaves built-ins available and a late key reply cannot reopen a closed dialog", async () => {
  api.integrationsCatalog.mockResolvedValue({ services: [{ ...storePlugin(toolkit, []), source: undefined }] });
  api.connectorsCatalog.mockRejectedValue(new Error("offline"));
  const { c, root, click } = setup(); await c.load(); await settle();
  expect(root.querySelector('[data-conn="join"][data-id="notion"]')).not.toBeNull();
  expect(root.querySelector('[data-cs-body] [role="alert"]')).not.toBeNull();
  expect(root.querySelector('[data-cs-body] [data-conn="retry-store"]')).not.toBeNull();
  api.connectorsStatus.mockResolvedValue({ connectors: [], composio_configured: false }); await c.load();
  let reject!: (error: Error) => void;
  api.connectorsSetKey.mockReturnValue(new Promise((_, no) => { reject = no; }));
  click("configure-composio"); root.querySelector<HTMLInputElement>("#conn-key")!.value = "private-key"; click("save-key");
  click("close"); reject(new Error("consumer_key")); await settle();
  expect(c.view()).toMatchObject({ keyOpen: false, keyBusy: false, keyError: "" });
  expect(root.querySelector("#conn-key")).toBeNull(); c.reset();
});


test.each(["available", "added", "connecting", "needs-key"])("both sources of apps share their row and action markup when %s", state => {
  const base = { ...storePlugin({ ...toolkit, logo: "", needs: state === "needs-key" ? "key" : "sign_in" }, []), server_id: state === "added" ? "existing" : null };
  const render = (managed: boolean) => {
    const item = { ...base, source: managed ? "composio" as const : undefined };
    const root = document.createElement("div");
    root.innerHTML = connectionsHTML({ ...emptyConnectionsView(), configured: true,
      catalog: managed ? [] : [item], composioCatalog: managed ? [item] : [],
      groups: [managedGroup({ ...connectors[0]!, id: "existing" })],
      inventory: { state: "complete", count: 1, apps: [{ id: "existing", name: item.name, state: "ready", connected: true, enabled: true, tools: 1 }] },
      login: state === "connecting" ? { target: item.id, name: item.name } : null });
    return root.querySelector(`[data-conn="open-store"][data-id="${item.id}"]`)?.closest<HTMLElement>(".cs-card") ?? null;
  };
  const own = render(false), managed = render(true);
  if (!own || !managed) throw new Error("the app has no card");
  if (state === "added") {
    for (const card of [own, managed]) { expect(card.querySelector(".cs-state")).not.toBeNull(); expect(card.querySelector('[data-conn="join"]')).toBeNull(); }
    expect(managed.outerHTML).toBe(own.outerHTML);
    return;
  }
  if (state === "connecting") {
    expect(own.querySelector<HTMLButtonElement>('[data-conn="cancel-login"]')!.disabled).toBe(false);
    expect(managed.querySelector<HTMLButtonElement>('[data-conn="cancel-login"]')!.disabled).toBe(false);
  }
  expect(managed.outerHTML).toBe(own.outerHTML);
  expect(managed.querySelector(".need")).toBeNull();
  if (state === "needs-key") {
    const join = managed.querySelector<HTMLButtonElement>('[data-conn="join"]')!;
    expect(join.disabled).toBe(false); expect(join.hasAttribute("title")).toBe(false);
    expect(managed.textContent).not.toMatch(/API key|key/i);
  }
});

const keyApp: Toolkit = { ...toolkit, slug: "acme", name: "Acme", logo: "", needs: "key" };
const keyPlan = { slug: "acme", name: "Acme", needs: "key", scheme: "API_KEY", redirect_url: null, guide_url: "https://docs.acme.example/keys", app_url: "https://acme.example",
  fields: [{ name: "generic_api_key", label: "API Key", description: "Your Acme key", required: true, secret: true, default: null }] };

test("加入 on an app that needs a key hands it to Raphael: no form opens here and nothing is asked of Composio", async () => {
  api.connectorsCatalog.mockResolvedValue({ items: [keyApp], categories: [] });
  api.connectorsToolkit.mockResolvedValue(keyPlan);
  const { c, root, click } = setup(); await c.load(); await settle();
  expect(root.querySelector(".need")).toBeNull();
  click("open-store", "acme");
  expect(root.querySelector(".cs-needs")).toBeNull();
  expect(root.querySelector(".cs-info")?.textContent).toContain("API key");
  click("join", "acme"); await settle();
  expect(api.connectorsConnect).not.toHaveBeenCalled();
  expect(api.integrationsConnect).not.toHaveBeenCalled();
  expect(document.querySelector(".cn-setup-dialog")).toBeNull();
  expect(c.view().login).toBeNull(); c.reset();
});

test("managed rows open the shared page and connect through their own provider", async () => {
  api.connectorsConnect.mockResolvedValue({ connected: false, error: "cancelled" });
  const { c, root, click } = setup(); await c.load(); await settle();
  click("open-store", "github");
  expect(root.querySelector(".cs-page .cs-app")?.textContent).toContain("GitHub");
  expect(root.querySelector(".cs-meta, .cs-say")).toBeNull();
  expect(root.querySelector(".cs-info")?.textContent).toContain("Composio");
  click("join", "github"); await settle();
  expect(api.connectorsConnect).toHaveBeenCalledWith("github", undefined, [], false);
  expect(api.integrationsConnect).not.toHaveBeenCalled();
  expect(root.querySelector(".cs-page")).not.toBeNull();
  expect(root.querySelector(".cs-join .cs-connect")?.getAttribute("data-conn")).toBe("join");
  expect(root.querySelector('.note[role="alert"]')).toBeNull(); c.reset();
});

test("a refresh with old tools visible disables the switches and shows progress until the new tools arrive", async () => {
  const { c, root, click } = setup();
  await c.load();
  click("open", "composio:notion");
  await settle();
  click("tool-list");
  let answer!: (value: unknown) => void;
  api.connectorsTools.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
  click("refresh", "composio:notion");
  const controls = () => [...root.querySelectorAll<HTMLButtonElement>('[data-conn="kind"], [data-conn="tool"], [data-conn="refresh"]')];
  expect(controls()).toHaveLength(6);
  expect(controls().every(control => control.disabled)).toBe(true);
  expect(root.querySelector('[data-conn="refresh"]')?.textContent).toBe("Reading…");
  for (const button of controls()) c.click(button);
  expect(api.connectorsTools).toHaveBeenCalledTimes(2);
  expect(api.connectorsSetTools).not.toHaveBeenCalled();
  answer({ items: tools });
  await settle();
  expect(controls()).toHaveLength(6);
  expect(controls().every(control => !control.disabled)).toBe(true);
  c.reset();
});

test("key Save requires a nonblank value and follows the restored value on failure", async () => {
  api.connectorsStatus.mockResolvedValue({ connectors: [], composio_configured: false });
  api.connectorsSetKey.mockRejectedValueOnce(new Error("auth"));
  const { root, c, click } = setup();
  await c.load();
  click("configure-composio");
  const save = () => root.querySelector<HTMLButtonElement>('[data-conn="save-key"]')!;
  const edit = (value: string) => {
    const field = root.querySelector<HTMLInputElement>("#conn-key")!;
    field.value = value;
    c.input(field);
  };
  expect(save().disabled).toBe(true);
  edit("  ");
  expect(save().disabled).toBe(true);
  edit(" example ");
  expect(save().disabled).toBe(false);
  c.click(save());
  expect(save().disabled).toBe(true);
  await settle();
  expect(api.connectorsSetKey).toHaveBeenCalledExactlyOnceWith("example");
  expect(save().disabled).toBe(false);
  edit("");
  expect(save().disabled).toBe(true);
  c.reset();
});

test("account Save follows the initial label, edits and a failed write", async () => {
  connectors[0]!.accounts = [{ id: "work", status: "ACTIVE", label: "Work" }, { id: "new", status: "ACTIVE" }];
  api.core.mockRejectedValueOnce(new Error("offline"));
  const { c, click, root } = setup();
  await c.load();
  click("open", "composio:notion");
  await settle();
  for (const account of ["work", "new"]) {
    c.click(root.querySelector(`[data-conn="account-menu"][data-account="${account}"]`)!);
    document.querySelector<HTMLButtonElement>('[data-conn="account-label"]')!.click();
    const field = document.querySelector<HTMLInputElement>("[data-account-name]")!;
    const save = document.querySelector<HTMLButtonElement>('[data-dlg="save"]')!;
    const edit = (value: string) => { field.value = value; field.dispatchEvent(new Event("input", { bubbles: true })); };
    expect(save.disabled).toBe(account === "new");
    edit("   ");
    expect(save.disabled).toBe(true);
    edit(" Team ");
    expect(save.disabled).toBe(false);
    if (account === "work") {
      save.click();
      expect(save.disabled && field.disabled).toBe(true);
      await settle();
      expect(api.core).toHaveBeenCalledExactlyOnceWith("connectors.label", { id: "composio:notion", account_id: "work", label: "Team" });
      expect(save.disabled || field.disabled).toBe(false);
    }
    document.querySelector<HTMLButtonElement>('[data-dlg="cancel"]')!.click();
  }
  c.reset();
});

test("a timeout stays with the initiating catalog row or page and clears on retry", async () => {
  api.connectorsConnect.mockResolvedValue({ connected: false, error: "timeout" });
  const { root, c, click } = setup();
  await c.load();
  const message = "The sign-in took too long and was stopped.";
  const again = "Sign-in didn't finish. Try again.";
  const row = () => root.querySelector('[data-conn="join"][data-id="github"]')!.closest(".cs-card")!;
  click("join", "github");
  await settle();
  expect(row().querySelector('.ds.is-failed[role="alert"]')?.textContent).toBe(again);
  expect(root.querySelector(".note, .cs-grid [role=group]")).toBeNull();
  expect(toaster.info).not.toHaveBeenCalled();
  click("open-store", "github");
  expect(root.textContent).not.toContain(again);
  click("back");
  expect(row().textContent).toContain(again);
  click("join", "github");
  expect(root.textContent).not.toContain(again);
  await settle();
  click("open-store", "github");
  click("join", "github");
  await settle();
  expect(root.querySelector('.cs-page .note[role="status"]')?.textContent).toBe(message);
  click("back");
  expect(root.textContent).not.toContain(message);
  expect(root.textContent).not.toContain(again);
  expect(toaster.info).not.toHaveBeenCalled();
  c.reset();
});

test("retry reads missing app details in place and a later failed read removes the old connected mark", async () => {
  api.toolsetsList.mockRejectedValueOnce(new Error("offline"));
  const { c, root, click } = setup();
  await c.load();
  click("open-store", "notion");
  expect(root.querySelector('[data-conn="join"], .cs-join .cs-state')).toBeNull();
  c.click(root.querySelector('[data-conn="retry-connections"]')!);
  await settle();
  expect(root.querySelector(".cs-join .cs-state")?.textContent).toBe("Connected");
  expect(root.querySelector('[data-conn="retry-connections"]')).toBeNull();
  api.toolsetsList.mockRejectedValueOnce(new Error("offline"));
  await c.load();
  expect(root.querySelector(".cs-join .cs-state")).toBeNull();
  expect(root.querySelector('[data-conn="retry-connections"]')).not.toBeNull();
  expect(api.connectorsConnect).not.toHaveBeenCalled();
  c.reset();
});

test("removing the last managed connection restores catalogue paging and a single Back step", async () => {
  connectors = connectors.slice(0, 1);
  api.toolsetsList.mockResolvedValue({ groups: [] });
  api.connectorsCatalog.mockResolvedValue({ items: Array.from({ length: 50 }, (_, i) => ({
    ...toolkit, slug: "notes" + i, name: "Notes " + i,
  })), categories: [] });
  api.connectorsDisconnect.mockImplementation(async () => { connectors = []; });
  const { c, click, root } = setup();
  await c.load();
  const search = root.querySelector<HTMLInputElement>("#conn-search")!;
  search.value = "notes";
  c.input(search);
  click("connected");
  click("open", "composio:notion");
  await settle();
  click("disconnect", "composio:notion");
  await settle();
  document.querySelector<HTMLElement>('.mb-delete [data-dlg="delete"]')!.click();
  await settle();
  expect(c.navView()).toBe("");
  expect(root.querySelectorAll(".cs-card")).toHaveLength(24);
  c.scrolled(root.querySelector("[data-cs-scroll]")!);
  expect(root.querySelectorAll(".cs-card")).toHaveLength(48);
  click("open-store", "notes0");
  click("back");
  expect(c.key(new KeyboardEvent("keydown", { key: "Escape" }))).toBe(false);
  c.reset();
});

test("Add another account waits visibly for the same browser sign-in", async () => {
  connectors[0]!.accounts = [{ id: "work", status: "ACTIVE" }];
  let finish!: (value: unknown) => void;
  api.connectorsConnect.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const { c, click, root } = setup();
  await c.load();
  click("open", "composio:notion");
  await settle();
  const add = () => root.querySelector<HTMLButtonElement>('[data-conn="add-account"]')!;
  c.click(add());
  expect(add().disabled).toBe(true);
  expect(add().textContent).toBe(t("conn.loggingIn"));
  finish({ connected: false, error: "cancelled" });
  await settle();
  expect(add().disabled).toBe(false);
  expect(add().textContent).toContain(t("account.add"));
  c.reset();
});

test.each([["a first", false], ["a new", true]])("%s Composio key stays in its field until its window closes, which does not wait for the apps", async (_name, configured) => {
  api.connectorsStatus.mockResolvedValue({ connectors: [], composio_configured: configured });
  let finish!: () => void;
  api.connectorsSetKey.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  const { c, root, click } = setup();
  await c.load();
  const field = () => root.querySelector<HTMLInputElement>("#conn-key");
  click("configure-composio");
  field()!.value = "sample";
  c.input(field()!);
  const reading = new Promise<never>(() => {});
  api.connectorsStatus.mockReturnValue(reading);
  api.connectorsCatalog.mockReturnValue(reading);
  click("save-key");
  await settle();
  expect([field()!.value, field()!.disabled]).toEqual(["sample", true]);
  finish();
  await settle();
  expect(root.querySelector("#conn-key, #cs-dialog")).toBeNull();
  expect(root.innerHTML).not.toContain("sample");
  c.reset();
});

test("a late key save leaves the next dialog draft and Save intact", async () => {
  api.connectorsStatus.mockResolvedValue({ connectors: [], composio_configured: false });
  let finish!: () => void;
  api.connectorsSetKey.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  const { c, root, click } = setup();
  await c.load();
  const field = () => root.querySelector<HTMLInputElement>("#conn-key")!;
  click("configure-composio");
  field().value = "first";
  click("save-key");
  await settle();
  click("close");
  click("configure-composio");
  field().value = "second";
  c.input(field());
  finish();
  await settle();
  expect(field().value).toBe("second");
  expect(root.querySelector<HTMLButtonElement>('[data-conn="save-key"]')!.disabled).toBe(false);
  expect(JSON.stringify(c.view()) + root.innerHTML).not.toContain("second");
  c.reset();
});
