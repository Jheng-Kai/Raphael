/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Window } from "happy-dom";
import { setLocale, t } from "./i18n";
import { formatShortDateTime } from "./format";
import type { AppsInventory, AuditEntry, ConnectionGroup, ConnectionTool, InventoryApp, StoreService } from "./types";

const api = vi.hoisted(() => ({
  connectorsStatus: vi.fn(), connectorsCatalog: vi.fn(), connectorsCategories: vi.fn(), connectorsTools: vi.fn(),
  connectorsSetTools: vi.fn(), connectorsConnect: vi.fn(), connectorsGoogleConnect: vi.fn(), connectorsDisconnect: vi.fn(), connectorsRemoveAccount: vi.fn(), connectorsSetKey: vi.fn(),
  toolsetsList: vi.fn(),
  integrationsCatalog: vi.fn(),
  integrationsAudit: vi.fn(),
  integrationsConnect: vi.fn(),
  integrationsConnectCancel: vi.fn(),
  integrationsAdd: vi.fn(),
  integrationsUpdate: vi.fn(),
  integrationsSetIcon: vi.fn(),
  integrationsTest: vi.fn(),
  integrationsRefresh: vi.fn(),
  integrationsSetEnabled: vi.fn(),
  integrationsDisconnect: vi.fn(),
  integrationsSetToolEnabled: vi.fn(),
  integrationsSetToolsEnabled: vi.fn(),
  integrationsApproveTool: vi.fn(),
  integrationsInventory: vi.fn(),
  core: vi.fn(), membersList: vi.fn(), membersSkillsImport: vi.fn(), membersSkillsList: vi.fn(),
}));
vi.mock("./api", () => api);
vi.mock("./ui", async (original) => ({ ...(await original<typeof import("./ui")>()), toaster: { info: vi.fn() } }));
vi.mock("./member-dialogs", () => ({ confirmDelete: vi.fn(async () => true), openDialog: vi.fn() }));
const framed = vi.hoisted(() => ({ pickFramedPicture: vi.fn() }));
vi.mock("./avatar-settings", () => framed);

import {
  type ConnectionForm,
  type ConnectionsView,
  bodyHTML,
  connectionsAddHTML,
  connectionsHTML,
  createConnections,
  emptyConnectionsView,
  examplePrompt,
  fitChips,
  iconHTML,
  moreRows,
  needsLogin,
  ownGoogleEntry,
  toolLabel,
} from "./connections";
import { STORE_GROUPS } from "./store-finder";
import { ico, toaster } from "./ui";
import { genericGlyph, genericMark } from "./service-mark";
import { confirmDelete, openDialog } from "./member-dialogs";

const browsers: Window[] = [];
afterEach(async () => {
  setLocale("zh-TW");
  for (const browser of browsers.splice(0)) await browser.happyDOM.abort();
});

const NOW = Date.UTC(2026, 9, 21, 6, 0);
const CJK = /[㐀-鿿぀-ヿ]/;

const words = (zh: string, en: string, ja: string) => ({ "zh-TW": zh, en, ja });
const service = (id: string, name: string, over: Partial<StoreService> = {}): StoreService => ({
  id, name, publisher: name, url: `https://mcp.${id}.example/mcp`, category: "docs", icon: null, popular: false,
  summary: words(`${name}的一句話`, `${name} in a line`, `${name}の一言`),
  about: words(`${name}的說明`, `About ${name}`, `${name}について`),
  examples: { "zh-TW": [`跟${name}說一`, `跟${name}說二`], en: [`Tell ${name} one`, `Tell ${name} two`], ja: [`${name}に一`, `${name}に二`] },
  server_id: null, ...over,
});
const CATALOG: StoreService[] = [
  service("notion", "Notion", { icon: "notion", popular: true, server_id: "ab12" }),
  service("linear", "Linear", { icon: "linear", popular: true }),
  service("sentry", "Sentry", { icon: "sentry" }),
  service("canva", "Canva", { popular: true }),
];
const many = (count: number, over: Partial<StoreService> = {}): StoreService[] =>
  Array.from({ length: count }, (_, n) => service(`extra-${n}`, `Extra ${String(n).padStart(3, "0")}`, over));

const notes: ConnectionGroup = {
  id: "ab12", name: "Notion", enabled: true, status: "ready", error: null, auth: "oauth", catalog_id: "notion",
  transport: "http", command: "", url: "https://mcp.notion.example/mcp", env: [], headers: [], args: [],
  tool_count: 3, enabled_count: 2, write_count: 2, read_count: 1, checked_at_ms: NOW,
  tools: [
    { name: "search", description: "Search the workspace.", enabled: true, kind: "read" },
    { name: "create_page", description: "Create a page.", enabled: true, kind: "write" },
    { name: "delete_page", description: "Delete a page.", enabled: false, kind: "write" },
  ],
};
const HELD_TOOL: ConnectionTool = {
  name: "count", description: "", enabled: false, kind: "write", title: null, held: true, fingerprint: "f1",
  card: "「Notion」新增了工具「count」。\nCount the notes.\nmode: Which notes to count. [all | open]\nlabel = notes",
};
const custom: ConnectionGroup = {
  ...notes, id: "cu1", name: "Files", catalog_id: null, auth: "none", transport: "stdio", command: "npx", url: "", env: ["API_KEY"],
  tool_count: 1, enabled_count: 1, write_count: 0, read_count: 1, tools: [{ name: "list", description: "List.", enabled: true, kind: "read" }],
};
const GROUPS = [notes, custom];
const AUDIT: AuditEntry[] = [{ id: 1, at_ms: NOW - 60_000, server: "Notion", tool: "create_page", approver: "auto", outcome: "ok" }];
const app = (id: string, name: string, over: Partial<InventoryApp> = {}): InventoryApp => ({ id, name, enabled: true, state: "ready", tools: 2, connected: true, ...over });
const inventoryOf = (apps: InventoryApp[]): AppsInventory => ({ state: "complete", count: apps.filter((a) => a.connected).length, apps });
const INVENTORY = inventoryOf([app("ab12", "Notion"), app("cu1", "Files", { tools: 1 })]);
const view = (over: Partial<ConnectionsView> = {}): ConnectionsView => ({
  ...emptyConnectionsView(), groups: GROUPS, catalog: CATALOG, inventory: INVENTORY, audit: AUDIT, now: NOW, ...over,
});
const form = (over: Partial<ConnectionForm> = {}): ConnectionForm => ({
  type: "stdio", name: "", command: "", args: "", url: "", pairLines: "", busy: false, error: null, ...over,
});
const lastToast = (): string => {
  const calls = vi.mocked(toaster.info).mock.calls;
  return calls[calls.length - 1]![0] as string;
};
const groupPage = (id: string, over: Partial<ConnectionsView> = {}): string => connectionsHTML(view({ open: { kind: "group", id }, ...over }));
const appPage = (id: string, over: Partial<ConnectionsView> = {}): string => connectionsHTML(view({ open: { kind: "app", id }, ...over }));
const connectedList = (over: Partial<ConnectionsView> = {}): string => connectionsHTML(view({ screen: "connected", ...over }));

function dom(html: string): Document {
  const browser = new Window();
  browsers.push(browser);
  browser.document.body.innerHTML = html;
  return browser.document as unknown as Document;
}
const texts = (root: ParentNode, selector: string): string[] => [...root.querySelectorAll(selector)].map((el) => (el.textContent ?? "").trim());
const namesIn = (html: string): string[] => texts(dom(html), ".cs-card .nm");
const sectionsOf = (html: string) => [...dom(html).querySelectorAll(".cs-sec")].map((sec) => ({
  title: sec.querySelector("h2")!.textContent, names: texts(sec, ".cs-card .nm"), all: sec.querySelector(".cs-viewall")?.getAttribute("data-conn") ?? null,
}));
const cardOf = (id: string, over: Partial<ConnectionsView> = {}): HTMLElement =>
  dom(connectionsHTML(view(over))).querySelector(`.cs-card [data-id="${id}"]`)!.closest(".cs-card") as HTMLElement;
const infoOf = (html: string): Record<string, string> =>
  Object.fromEntries([...dom(html).querySelectorAll(".cs-info-row")].map((r) => [r.querySelector(".k")!.textContent, r.querySelector(".v")!.textContent]));

describe("the one view", () => {
  test("is one view with no tabs: the bar, the chips of the categories, then the sections", () => {
    const html = connectionsHTML(view());
    const d = dom(html);
    expect(d.querySelectorAll(".cs.cs-apps")).toHaveLength(1);
    for (const gone of ['[role="tab"]', '[role="tablist"]', ".tabs", '[data-conn="tab"]', ".cs-store-pages", ".cs-store-groups", "[data-cs-pending]", ".cs-dialog", ".cs-scrim", ".cs-list", ".cs-item"]) {
      expect(d.querySelector(gone), gone).toBeNull();
    }
    const order = ["cs-top", 'id="conn-search"', 'data-k="conn-add"', "data-cs-chips", "data-cs-body"].map((x) => html.indexOf(x));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(d.querySelector(".cs-results > .cs-body[data-cs-body]")).not.toBeNull();
    expect(d.querySelector("#conn-search")!.getAttribute("aria-label")).toBe("搜尋應用程式");
    expect(d.querySelector<HTMLInputElement>("#conn-search")!.placeholder).toBe("搜尋應用程式");
    expect(connectionsHTML(view({ search: "linear" }))).toContain('value="linear"');
  });

  test("the menu that adds a server of the user's own is a dropdown at the end of the bar, beside the search", () => {
    expect(connectionsAddHTML()).toMatch(/^<button type="button" class="sel cs-add" aria-haspopup="menu" aria-expanded="false" data-k="conn-add"><span>新增<\/span>/);
    const d = dom(connectionsHTML(view()));
    expect(d.querySelectorAll('[data-k="conn-add"]')).toHaveLength(1);
    const bar = d.querySelector(".cs-bar")!;
    expect(bar.querySelector("#conn-search")).not.toBeNull();
    expect((bar.lastElementChild as HTMLElement).dataset.k).toBe("conn-add");
  });

  test("the dialog's heading from the Settings page stands at the top of the view, over a page and over the connected list", () => {
    const heading = '<h2 class="cs-title">連結應用程式</h2>';
    const top = dom(connectionsHTML(view(), heading)).querySelector(".cs-top")!;
    expect(top.firstElementChild!.className).toBe("cs-title");
    expect(top.querySelector('[data-conn="connected"]')).not.toBeNull();
    for (const html of [connectionsHTML(view({ screen: "connected" }), heading), connectionsHTML(view({ open: { kind: "group", id: "ab12" } }), heading)]) {
      expect(dom(html).querySelector(".cs-vh")!.innerHTML).toBe(heading);
    }
  });

  test("the loading and failed states of the catalog say so, and a failed one can be read again", () => {
    expect(connectionsHTML(view({ catalog: "loading" }))).toContain("讀取中");
    const failed = dom(connectionsHTML(view({ catalog: "failed" })));
    expect(failed.querySelector(".core-note")!.textContent).toContain("無法讀取連接");
    expect(failed.querySelector('[data-conn="retry-builtin-store"]')).not.toBeNull();
    for (const groups of ["loading", "failed"] as const) {
      const d = dom(connectionsHTML(view({ groups })));
      expect(d.querySelector('[data-conn="connected"]')).toBeNull();
      expect(d.querySelectorAll(".cs-card").length).toBeGreaterThan(0);
    }
  });

  test("the managed catalog: the way to its key, its loading, and a failed read that can be tried again", () => {
    const setup = dom(connectionsHTML(view({ configured: false })));
    expect(setup.querySelector(".cs-composio-setup")!.textContent).toContain(t("plugins.moreApps"));
    expect(setup.querySelector('.cs-composio-setup [data-conn="configure-composio"]')).not.toBeNull();
    expect(setup.querySelector("[data-cs-scroll] > [data-cs-body]")!.lastElementChild!.classList.contains("cs-composio-setup")).toBe(true);
    expect(connectionsHTML(view({ configured: true, composioCatalog: "loading" }))).toContain("讀取中");
    const failed = dom(connectionsHTML(view({ configured: true, composioCatalog: "failed" })));
    expect(failed.querySelector('[data-conn="retry-store"]')).not.toBeNull();
    expect(connectionsHTML(view({ configured: null }))).not.toContain("configure-composio");
  });

  test("once a Composio key is saved Connect apps offers no setting for it: it is replaced in Settings › 安全 › 保管箱", () => {
    for (const composioCatalog of [[], "loading", "failed"] as const) {
      const d = dom(connectionsHTML(view({ configured: true, composioCatalog: composioCatalog as ConnectionsView["composioCatalog"] }), "<h1>連結應用程式</h1>"));
      expect(d.querySelector('[data-conn="configure-composio"], [data-k="cs-key-settings"], .cs-composio-setup')).toBeNull();
      expect([...d.querySelector(".cs-top")!.children].map(child => child.localName === "h1" ? "h1" : child.getAttribute("data-conn") ?? child.className)).toEqual(["h1", "connected"]);
    }
    expect(dom(connectionsHTML(view({ configured: false }))).querySelector('.cs-composio-setup [data-conn="configure-composio"]')).not.toBeNull();
  });

  test("the key dialog of Composio stands over the view and over a page, and is the only modal dialog", () => {
    for (const html of [connectionsHTML(view({ keyOpen: true })), connectionsHTML(view({ keyOpen: true, open: { kind: "group", id: "ab12" } }))]) {
      const d = dom(html);
      expect(d.querySelector('.cs-scrim[data-conn="scrim"][data-dialog="composio-key"]')).not.toBeNull();
      const dialog = d.querySelector(".cs-dialog")!;
      expect(dialog.getAttribute("role")).toBe("dialog");
      expect(dialog.getAttribute("aria-modal")).toBe("true");
      expect(dialog.querySelector<HTMLInputElement>("#conn-key")!.type).toBe("password");
      expect(dialog.querySelector('[data-conn="save-key"]')).not.toBeNull();
      expect(dialog.querySelector('[data-conn="close"]')!.getAttribute("aria-label")).toBe("關閉");
      expect(d.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    }
    expect(connectionsHTML(view({ keyOpen: true, keyError: "auth" }))).toContain('role="alert"');
    expect(connectionsHTML(view())).not.toContain("cs-scrim");
  });
});

describe("the chip of the connected apps", () => {
  const chip = (over: Partial<ConnectionsView> = {}): HTMLElement | null => dom(connectionsHTML(view(over))).querySelector<HTMLElement>('[data-conn="connected"]');

  test("shows the core's count and the marks of the apps, and is a button that opens the connected list", () => {
    const shown = chip()!;
    expect(shown.tagName).toBe("BUTTON");
    expect(shown.dataset.k).toBe("cs-have");
    expect(shown.querySelector(".cs-have-t")!.textContent).toBe("2 個已連結");
    expect(shown.querySelectorAll(".cs-mini")).toHaveLength(2);
    expect(shown.querySelector(".cs-minis")!.getAttribute("aria-hidden")).toBe("true");
    setLocale("en");
    expect(chip()!.querySelector(".cs-have-t")!.textContent).toBe("2 connected");
  });

  test("never shows more than four marks, and its number is the core's, not the rows: an app that waits, failed or duplicates another is a row and no count", () => {
    const groups = Array.from({ length: 6 }, (_, n) => ({ ...notes, id: `g${n}`, name: `App ${n}` }));
    const inventory = inventoryOf(groups.map((g, n) => app(g.id, g.name, n < 3 ? {} : { state: "needs_sign_in", connected: false, tools: 0 })));
    const shown = chip({ groups, inventory })!;
    expect(shown.querySelector(".cs-have-t")!.textContent).toBe("3 個已連結");
    expect(shown.querySelectorAll(".cs-mini")).toHaveLength(3);
    const every = chip({ groups, inventory: inventoryOf(groups.map((g) => app(g.id, g.name))) })!;
    expect(every.querySelectorAll(".cs-mini")).toHaveLength(4);
  });

  test("says only 已連結 while the count is not read, cannot be read, is not whole or is nothing, and is absent with no connected apps", () => {
    const partial: AppsInventory = { state: "partial", count: null, apps: INVENTORY.apps };
    for (const inventory of ["loading", "failed", partial, inventoryOf([])] as const) {
      expect(chip({ inventory })!.querySelector(".cs-have-t")!.textContent, JSON.stringify(inventory)).toBe("已連結");
    }
    expect(chip({ groups: [], inventory: inventoryOf([]) })).toBeNull();
    expect(chip({ groups: "loading" })).toBeNull();
    expect(chip({ groups: "failed" })).toBeNull();
  });

  test("no count of the catalogue appears anywhere: not on the chips, the sections, a list or the search", () => {
    const catalog = [...CATALOG, ...many(37)];
    for (const over of [{}, { category: "documents" }, { search: "Extra" }, { search: "zzz" }, { recommendedAll: true }] as Partial<ConnectionsView>[]) {
      const d = dom(connectionsHTML(view({ catalog, ...over })));
      expect(d.querySelector(".cs-apps .n, .cs-apps .num, .cs-apps .cs-count"), JSON.stringify(over)).toBeNull();
      const text = d.body.textContent ?? "";
      expect(text, JSON.stringify(over)).not.toMatch(/\b(41|42|43)\b/);
      expect(text, JSON.stringify(over)).not.toMatch(/\d+\s*[–-]\s*\d+\s*\/\s*\d+/);
    }
  });
});

describe("the sections of 全部", () => {
  test("start with 為你推薦, then a section for each category in order, the connected standing among the others", () => {
    expect(sectionsOf(connectionsHTML(view()))).toEqual([
      { title: "為你推薦", names: ["Linear"], all: null },
      { title: "生產力", names: ["Google（私人連接）", "n8n"], all: null },
      { title: "檔案與文件", names: ["Notion", "Canva", "Sentry"], all: null },
    ]);
    setLocale("en");
    expect(sectionsOf(connectionsHTML(view())).map((s) => s.title)).toEqual(["Recommended for you", "Productivity", "Files and documents"]);
  });

  test("a section shows six apps, and 查看全部 chooses its category; 為你推薦 has its own that lists every one", () => {
    const catalog = [...CATALOG, ...many(8)];
    const [, , documents] = sectionsOf(connectionsHTML(view({ catalog })));
    expect(documents!.title).toBe("檔案與文件");
    expect(documents!.names).toHaveLength(6);
    expect(documents!.all).toBe("store-group");
    const all = dom(connectionsHTML(view({ catalog }))).querySelector('.cs-viewall[data-conn="store-group"]')!;
    expect(all.getAttribute("data-id")).toBe("documents");
    expect(all.textContent).toBe("查看全部");
    expect(all.tagName).toBe("BUTTON");
    for (const section of sectionsOf(connectionsHTML(view({ catalog: [...CATALOG, ...many(200)] })))) expect(section.names.length).toBeLessThanOrEqual(6);
  });

  test("the recommended never repeat in the category sections, and every one that is left stands in its own", () => {
    const popular = ["gmail", "slack", "github", "outlook", "telegram", "discord", "jira", "spotify"].map((id) => service(id, id.charAt(0).toUpperCase() + id.slice(1)));
    const catalog = [...CATALOG, ...popular];
    const [recommended, ...rest] = sectionsOf(connectionsHTML(view({ catalog })));
    expect(recommended!.title).toBe("為你推薦");
    expect(recommended!.names).toEqual(["Gmail", "Slack", "Github", "Outlook", "Telegram", "Discord"]);
    expect(recommended!.all).toBe("recommended-all");
    const elsewhere = rest.flatMap((section) => section.names);
    for (const name of recommended!.names) expect(elsewhere).not.toContain(name);
    expect(elsewhere).toEqual(expect.arrayContaining(["Linear", "Jira", "Spotify"]));
    const [every, ...others] = sectionsOf(connectionsHTML(view({ catalog, recommendedAll: true })));
    expect(every!.names).toHaveLength(9);
    expect(every!.all).toBeNull();
    for (const name of every!.names) expect(others.flatMap((section) => section.names)).not.toContain(name);
  });

  test("an app that is connected is never recommended, however it was added; it stays in its category with a check", () => {
    const slack: ConnectionGroup = { ...notes, id: "s1", name: "Slack", catalog_id: null };
    const catalog = [...CATALOG, service("slack", "Slack"), service("gmail", "Gmail", { server_id: "g1" })];
    const sections = sectionsOf(connectionsHTML(view({ catalog, groups: [...GROUPS, slack] })));
    expect(sections[0]).toEqual({ title: "為你推薦", names: ["Linear"], all: null });
    const rest = sections.slice(1).flatMap((section) => section.names);
    expect(rest).toEqual(expect.arrayContaining(["Slack", "Gmail", "Notion"]));
    expect(cardOf("gmail", { catalog, groups: [...GROUPS, slack] }).querySelector(".cs-state")).not.toBeNull();
    const none = sectionsOf(connectionsHTML(view({ catalog: [service("sentry", "Sentry")] })));
    expect(none.map((s) => s.title)).not.toContain("為你推薦");
  });

  test("a large provider catalog stays bounded, and late apps stay reachable by category, slug and alias", () => {
    const composioCatalog = Array.from({ length: 1800 }, (_, index) => service(`catalog-${String(index).padStart(4, "0")}`, `App ${String(index).padStart(4, "0")}`, { source: "composio", category: `category-${index}` }));
    composioCatalog.push(service("googledrive", "Google Drive", { source: "composio", category: "storage" }));
    const base = view({ configured: true, catalog: [], composioCatalog });
    const first = sectionsOf(bodyHTML(base));
    for (const section of first) expect(section.names.length).toBeLessThanOrEqual(6);
    expect(first.find((s) => s.title === "其他")!.all).toBe("store-group");
    expect(first[0]).toEqual({ title: "為你推薦", names: ["Google Drive"], all: null });
    expect(dom(bodyHTML({ ...base, category: "other" })).querySelectorAll(".cs-card")).toHaveLength(24);
    expect(bodyHTML({ ...base, category: "other", shown: 2000 })).toContain('data-id="catalog-1799"');
    const late = dom(bodyHTML({ ...base, search: "catalog-1799" }));
    expect(late.querySelectorAll(".cs-card")).toHaveLength(1);
    expect(late.querySelector('[data-id="catalog-1799"]')).not.toBeNull();
    expect(bodyHTML({ ...base, search: "雲端硬碟" })).toContain('data-id="googledrive"');
    expect(dom(bodyHTML({ ...base, category: "documents" })).querySelectorAll(".cs-card")).toHaveLength(1);
  });
});

describe("the chips of the categories", () => {
  const chipsOf = (over: Partial<ConnectionsView> = {}): HTMLElement[] => [...dom(connectionsHTML(view(over))).querySelectorAll<HTMLElement>('[data-cs-chips] [data-conn="store-group"]')];

  test("are 全部 and a chip for each category, real buttons; the first five stand in the row and the others are capped into 更多", () => {
    const chips = chipsOf();
    expect(chips.map((c) => c.dataset.id)).toEqual(["", ...STORE_GROUPS]);
    for (const c of chips) {
      expect(c.tagName).toBe("BUTTON");
      expect(c.classList.contains("cs-chip")).toBe(true);
    }
    expect(chips.filter((c) => !c.hidden).map((c) => c.dataset.id)).toEqual(["", ...STORE_GROUPS.slice(0, 5)]);
    expect(chips.filter((c) => c.hidden).map((c) => c.dataset.id)).toEqual(STORE_GROUPS.slice(5));
    expect(chips.filter((c) => c.hasAttribute("data-capped")).map((c) => c.dataset.id)).toEqual(STORE_GROUPS.slice(5));
    expect(chips[0]!.textContent).toBe("全部");
    expect(chips.filter((c) => c.getAttribute("aria-pressed") === "true").map((c) => c.dataset.id)).toEqual([""]);
    const more = dom(connectionsHTML(view())).querySelector('[data-cs-chips] [data-k="conn-more"]')!;
    expect(more.classList.contains("sel")).toBe(true);
    expect(more.getAttribute("aria-haspopup")).toBe("menu");
    expect(more.textContent).toBe("更多");
    expect(dom(connectionsHTML(view())).querySelector("[data-cs-chips]")!.getAttribute("aria-label")).toBe("分類");
  });

  test("a chosen category always stands in the row, in the place of the last chip", () => {
    const chosen = chipsOf({ category: "finance" });
    expect(chosen.filter((c) => !c.hidden).map((c) => c.dataset.id)).toEqual(["", "communication", "productivity", "development", "documents", "finance"]);
    expect(chosen.filter((c) => c.getAttribute("aria-pressed") === "true").map((c) => c.dataset.id)).toEqual(["finance"]);
    const inside = chipsOf({ category: "development" });
    expect(inside.filter((c) => c.hidden).map((c) => c.dataset.id)).toEqual(STORE_GROUPS.slice(5));
  });

  test("none is chosen while there is a search: the search is over the whole catalog", () => {
    const chips = chipsOf({ category: "documents", search: "linear" });
    expect(chips.filter((c) => c.getAttribute("aria-pressed") === "true")).toHaveLength(0);
  });

  test("fitChips hides the chips that do not fit, keeps the chosen one, and leaves 更多 to show them", () => {
    const fit = (over: Partial<ConnectionsView>): { hidden: string[]; moreHidden: boolean } => {
      const row = dom(connectionsHTML(view(over))).querySelector<HTMLElement>("[data-cs-chips]")!;
      Object.defineProperty(row, "clientWidth", { get: () => 650, configurable: true });
      Object.defineProperty(row, "scrollWidth", { get: () => [...row.children].filter((el) => !(el as HTMLElement).hidden).length * 100, configurable: true });
      fitChips(row);
      return {
        hidden: [...row.querySelectorAll<HTMLElement>('[data-conn="store-group"]')].filter((c) => c.hidden).map((c) => c.dataset.id!),
        moreHidden: Boolean(row.querySelector<HTMLElement>(".cs-more")!.hidden),
      };
    };
    expect(fit({})).toEqual({ hidden: ["marketing", "sales", "finance", "media", "other"], moreHidden: false });
    expect(fit({ category: "marketing" })).toEqual({ hidden: ["documents", "sales", "finance", "media", "other"], moreHidden: false });
  });
});

describe("a chosen category", () => {
  test("is one list of all its apps under its own name, the connected too, popular ones first and then by name, without sections", () => {
    const html = connectionsHTML(view({ category: "documents" }));
    const d = dom(html);
    expect(texts(d, ".cs-card .nm")).toEqual(["Notion", "Linear", "Canva", "Sentry"]);
    expect(d.querySelectorAll(".cs-body > .cs-grid")).toHaveLength(1);
    expect(d.querySelector(".cs-body > .cs-sec")).toBeNull();
    expect(texts(d, ".cs-body h2")).toEqual(["檔案與文件"]);
    expect(d.querySelector(".cs-body")!.firstElementChild!.matches(".cs-sec-head")).toBe(true);
    expect(d.querySelector(".cs-sec-head button")).toBeNull();
    expect(dom(connectionsHTML(view({ category: "documents", search: "linear" }))).querySelector(".cs-body h2")).toBeNull();
    expect(namesIn(connectionsHTML(view({ category: "productivity" })))).toEqual(["Google（私人連接）", "n8n"]);
    expect(dom(connectionsHTML(view({ category: "finance" }))).querySelector(".cs-none")!.textContent).toBe("沒有符合的項目");
  });

  test("draws two dozen rows at a time and says whether there are more", () => {
    const catalog = [...CATALOG, ...many(100)];
    expect(namesIn(connectionsHTML(view({ catalog, category: "documents" })))).toHaveLength(24);
    expect(namesIn(connectionsHTML(view({ catalog, category: "documents", shown: 96 })))).toHaveLength(96);
    expect(namesIn(connectionsHTML(view({ catalog, category: "documents", shown: 200 })))).toHaveLength(104);
    expect(moreRows(view({ catalog, category: "documents" }))).toBe(true);
    expect(moreRows(view({ catalog, category: "documents", shown: 96 }))).toBe(true);
    expect(moreRows(view({ catalog, category: "documents", shown: 200 }))).toBe(false);
    expect(moreRows(view({ catalog }))).toBe(false);
    expect(moreRows(view({ catalog, search: "Extra" }))).toBe(true);
  });
});

describe("the search", () => {
  const found = (search: string, over: Partial<ConnectionsView> = {}): string[] => namesIn(connectionsHTML(view({ search, ...over })));

  test("searches the whole catalog by name, publisher and summary, and lists the matches once, in one list", () => {
    const html = connectionsHTML(view({ search: "linear" }));
    expect(namesIn(html)).toEqual(["Linear"]);
    const d = dom(html);
    expect(d.querySelector(".cs-body > .cs-sec")).toBeNull();
    expect(d.querySelectorAll(".cs-body > .cs-grid")).toHaveLength(1);
    expect(found("一句話")).toEqual(["Notion", "Linear", "Canva", "Sentry"]);
    expect(found("N8N")).toEqual(["n8n"]);
  });

  test("a connected app is in the results, with its check and no button to connect", () => {
    expect(found("notion")).toEqual(["Notion"]);
    const card = cardOf("notion", { search: "notion" });
    expect(card.querySelector(".cs-state")).not.toBeNull();
    expect(card.querySelector('[data-conn="join"]')).toBeNull();
  });

  test("ignores the chosen category, and a blank search is none", () => {
    expect(found("n8n", { category: "finance" })).toEqual(["n8n"]);
    expect(found("linear", { category: "productivity" })).toEqual(["Linear"]);
    const blank = connectionsHTML(view({ search: "   ", category: "" }));
    expect(sectionsOf(blank)).toEqual(sectionsOf(connectionsHTML(view())));
  });

  test("the app whose name is what was typed comes first, then names that start with it or hold it, then the rest", () => {
    const catalog = [service("timely", "Timely"), service("onliner", "Onliner"), service("linear", "Linear"), service("line", "LINE")];
    expect(found("line", { catalog }).slice(0, 3)).toEqual(["LINE", "Linear", "Onliner"]);
    expect(found("line", { catalog })).toContain("Timely");
  });

  test("the app named what was typed comes first even when many other apps share that word as their publisher", () => {
    const catalog = [...Array.from({ length: 40 }, (_, n) => service(`app-${n}`, `App ${String(n).padStart(2, "0")}`, { publisher: "Composio", popular: true })), service("composio", "Composio")];
    expect(found("composio", { catalog })[0]).toBe("Composio");
    expect(found("Composio", { catalog })[0]).toBe("Composio");
    expect(found("composio", { catalog })).toContain("App 00");
  });

  test("a search for Composio finds Composio itself first, whose row opens its key, with or without a key yet", () => {
    const composioCatalog = [service("slack", "Slack", { source: "composio", publisher: "Composio" })];
    for (const [search, configured] of [["compo", true], ["Composio", true], ["composio", false]] as const) {
      const d = dom(connectionsHTML(view({ search, configured, composioCatalog })));
      const first = d.querySelector(".cs-grid .cs-card")!;
      expect(first.querySelector(".nm")!.textContent).toBe("Composio");
      expect(first.querySelector(".cs-main")!.getAttribute("data-conn")).toBe("configure-composio");
      expect(!!first.querySelector(".cs-state"), search).toBe(configured);
      expect(d.querySelectorAll('[data-conn="configure-composio"]').length).toBe(configured ? 1 : 2);
      expect(d.querySelector(".cs-none")).toBeNull();
    }
    expect(dom(connectionsHTML(view({ search: "slack", configured: true, composioCatalog }))).querySelector('[data-conn="configure-composio"]')).toBeNull();
  });

  test("a typo or swapped letters still finds the app by its name, after what it finds as typed", () => {
    const catalog = [service("gmail", "Gmail", { icon: "gmail" }), service("gmailer", "Mailer Gmail Tools"), ...CATALOG];
    expect(found("gamil", { catalog })).toEqual(["Gmail", "Mailer Gmail Tools"]);
    expect(found("linaer", { catalog })).toEqual(["Linear"]);
    expect(found("sentry", { catalog })).toEqual(["Sentry"]);
    expect(found("360", { catalog })).toEqual([]);
  });

  test("finds the apps of the managed catalog too, and says so when nothing matches", () => {
    const composioCatalog = [service("slack", "Slack", { source: "composio" })];
    expect(found("slack", { configured: true, composioCatalog })).toEqual(["Slack"]);
    const none = dom(connectionsHTML(view({ search: "zzz" })));
    expect(none.querySelector(".cs-none")!.textContent).toBe("沒有符合的項目");
    expect(none.querySelector(".cs-none")!.getAttribute("role")).toBe("status");
    expect(none.querySelectorAll(".cs-card")).toHaveLength(0);
  });
});

describe("a row of the apps", () => {
  test("is a container with the button that opens the app's page and, beside it, the one that connects; no button is in a button", () => {
    const html = connectionsHTML(view());
    const card = cardOf("linear");
    expect([...card.children].map((c) => c.tagName)).toEqual(["BUTTON", "BUTTON"]);
    const main = card.querySelector<HTMLElement>("button.cs-main")!;
    expect(main.dataset).toMatchObject({ conn: "open-store", id: "linear", k: "cs-store:linear" });
    expect(main.getAttribute("title")).toBe("Linear的一句話");
    expect(main.querySelector(".nm")!.textContent).toBe("Linear");
    expect(main.querySelector(".cs-tile")!.getAttribute("aria-hidden")).toBe("true");
    const connect = card.querySelector<HTMLButtonElement>("button.cs-connect")!;
    expect(connect.dataset).toMatchObject({ conn: "join", id: "linear" });
    expect(connect.textContent).toBe("連結");
    expect(connect.getAttribute("aria-label")).toBe("連結 Linear");
    expect(connect.disabled).toBe(false);
    expect(html).not.toMatch(/<button(?:(?!<\/button>).)*<button/s);
    setLocale("en");
    expect(cardOf("linear").querySelector(".cs-connect")!.textContent).toBe("Connect");
    expect(cardOf("linear").querySelector(".cs-connect")!.getAttribute("aria-label")).toBe("Connect Linear");
  });

  test("a connected app stays listed with its state in words and no connect button; its row still opens its page", () => {
    const card = cardOf("notion");
    expect(card.querySelector(".cs-state")!.textContent).toBe("已連結");
    expect(card.querySelector(".cs-state svg")).toBeNull();
    expect(card.querySelector('[data-conn="join"], .cs-connect, [data-conn="cancel-login"]')).toBeNull();
    expect(card.querySelectorAll("button")).toHaveLength(1);
    expect(card.querySelector("button.cs-main")!.getAttribute("data-conn")).toBe("open-store");
    setLocale("en");
    expect(cardOf("notion").querySelector(".cs-state")!.textContent).toBe("Connected");
  });

  test("has no word about what the app needs: that is said on its page", () => {
    const catalog = [...CATALOG, service("acme", "Acme", { needs: "key" }), service("devapp", "Devapp", { needs: "own_app" })];
    for (const id of ["acme", "devapp", "n8n", "google"]) {
      const card = cardOf(id, { catalog });
      expect(card.querySelector(".need, .sub"), id).toBeNull();
      expect(card.textContent, id).not.toMatch(/金鑰|API|開發者|需要/);
      const connect = card.querySelector<HTMLButtonElement>('[data-conn="join"]')!;
      expect(connect.disabled).toBe(false);
      expect(connect.hasAttribute("title")).toBe(false);
    }
  });

  test("n8n is set up in the conversation: its row asks nothing, and a connection that is n8n, however it was named, marks it connected", () => {
    const card = cardOf("n8n");
    expect(card.querySelector('[data-conn="join"]')).not.toBeNull();
    expect(card.innerHTML).toMatch(/<span class="mono md logo-mono" style="--brand:#EA4B71">/);
    const own: ConnectionGroup = { ...custom, id: "n1", name: "Workflows", transport: "http", url: "https://n8n.example.com/mcp-server/http" };
    const connected = cardOf("n8n", { groups: [...GROUPS, own] });
    expect(connected.querySelector(".cs-state")).not.toBeNull();
    expect(connected.querySelector('[data-conn="join"]')).toBeNull();
  });

  test("a service with no bundled mark uses the generic app mark, and known marks keep their brand colour", () => {
    const html = connectionsHTML(view());
    expect(html).toContain(genericGlyph());
    expect(html).not.toContain(ico("plug"));
    expect(html).not.toContain(">C<");
    expect(html).toMatch(/class="mono md logo-mono" style="--brand:#5E6AD2"/);
    expect(cardOf("notion").innerHTML).toMatch(/class="mono md logo-mono">/);
    expect(html).not.toMatch(/class="mono[^"]*tile|background/);
  });

  test("while a login is open the row says so with a button to cancel, and the other 連結 buttons stay pressable", () => {
    const login = { target: "linear", name: "Linear" };
    const card = cardOf("linear", { login });
    expect(card.querySelector(".sub.wait")!.textContent).toBe("請在瀏覽器登入…");
    expect(card.querySelector('[data-conn="cancel-login"]')).not.toBeNull();
    expect(card.querySelector('[data-conn="join"]')).toBeNull();
    expect(card.querySelector<HTMLButtonElement>('[data-conn="cancel-login"]')!.disabled).toBe(false);
    expect(cardOf("sentry", { login }).querySelector<HTMLButtonElement>('[data-conn="join"]')!.disabled).toBe(false);
    const catalog = [...CATALOG, service("slack", "Slack", { source: "composio" })];
    expect(cardOf("slack", { catalog, login: { target: "slack", name: "Slack" } }).querySelector<HTMLButtonElement>('[data-conn="cancel-login"]')!.disabled).toBe(false);
    expect(cardOf("slack", { catalog, login }).querySelector<HTMLButtonElement>('[data-conn="join"]')!.disabled).toBe(false);
  });

  test("an app that needs no sign-in says it is connecting, not that it waits for the browser", () => {
    const open = service("context7", "Context7", { icon: "context7", auth: "none" });
    const card = cardOf("context7", { catalog: [...CATALOG, open], login: { target: "context7", name: "Context7" } });
    expect(card.querySelector(".sub.wait")!.textContent).toBe("連線中…");
  });
});

describe("the connected apps", () => {
  const rows = (html: string): Element[] => [...dom(html).querySelectorAll(".cs-linked")];

  test("are one list behind the chip, with a back chevron: a row for each service with its mark, name, line and switch", () => {
    const html = connectedList();
    const d = dom(html);
    expect(d.querySelectorAll(".cs.cs-connected")).toHaveLength(1);
    expect(d.querySelector(".cs-apps")).toBeNull();
    const back = d.querySelector(".cs-connected > .page-bar > .back-button")!;
    expect(back.getAttribute("data-conn")).toBe("back");
    expect(back.getAttribute("title")).toBe("返回");
    expect(back.querySelector("svg.i")).not.toBeNull();
    expect(d.querySelector(".page-bar")!.matches("[data-late-title]")).toBe(true);
    expect(d.querySelector(".page-bar-t")!.innerHTML).toBe("<span>已連結</span>");
    expect(d.querySelector(".page-bar")!.nextElementSibling!.outerHTML).toBe('<h2 class="big">已連結</h2>');
    expect(d.querySelector(".page-bar-act, .close-button")).toBeNull();
    expect(d.querySelectorAll(".cs-body > .cs-grid")).toHaveLength(1);
    const [notion, files] = rows(html);
    expect(rows(html)).toHaveLength(2);
    expect(notion!.getAttribute("data-conn")).toBe("open");
    expect(notion!.getAttribute("data-id")).toBe("ab12");
    const main = notion!.querySelector<HTMLElement>("button.cs-main")!;
    expect(main.dataset).toMatchObject({ conn: "open", id: "ab12", k: "cs-open:ab12" });
    expect(main.querySelector(".nm")!.textContent).toBe("Notion");
    expect(main.querySelector(".ds")!.textContent).toBe("Notion的一句話");
    expect(main.querySelector(".logo-mono")).not.toBeNull();
    expect(notion!.innerHTML).toMatch(/class="tg" role="switch" aria-checked="true" aria-label="開啟 Notion" data-conn="enable" data-id="ab12"/);
    expect(notion!.matches('[data-row="connected-app"]')).toBe(true);
    expect([...notion!.children]).toEqual([main, notion!.querySelector(".tg")]);
    expect(files!.textContent).toContain("npx");
    expect(files!.querySelector(".mono.md svg.logo-generic")).not.toBeNull();
    expect(files!.querySelector(".logo-mono")).toBeNull();
    expect(html).toContain(genericGlyph());
    expect(files!.querySelector(".cs-tile")!.textContent).toBe("");
    const remote = rows(connectedList({ groups: [{ ...custom, transport: "http", url: "https://example.com/mcp" }] }))[0]!;
    expect(remote.querySelector(".ds")!.textContent).toBe("https://example.com/mcp");
  });

  test("is offered only when something is connected: with nothing, the screen is the one view", () => {
    const empty = dom(connectedList({ groups: [], inventory: inventoryOf([]) }));
    expect(empty.querySelector(".cs-apps")).not.toBeNull();
    expect(empty.querySelector(".cs-connected")).toBeNull();
    for (const groups of ["loading", "failed"] as const) expect(dom(connectedList({ groups })).querySelector(".cs-connected")).toBeNull();
  });

  test("the app switch is on exactly when the app is enabled, independently of tool exclusions", () => {
    const switchOf = (groups: ConnectionGroup[]): string => dom(connectedList({ groups })).querySelector(".cs-linked [role=switch]")!.getAttribute("aria-checked")!;
    expect(switchOf([{ ...notes, enabled: false, status: "disabled" }])).toBe("false");
    expect(switchOf([notes])).toBe("true");
    const allOn: ConnectionGroup = { ...notes, tools: notes.tools.map((x) => ({ ...x, enabled: true })) };
    expect(switchOf([allOn])).toBe("true");
    const managed: ConnectionGroup = { ...allOn, source: "composio", tools: [], disabled_tools: ["NOTION_DELETE"] };
    expect(switchOf([managed])).toBe("true");
    expect(connectedList()).not.toContain('aria-checked="mixed"');
  });

  test("says what is wrong with a service in its line; the way to sign in again is on its page", () => {
    const login: ConnectionGroup = { ...notes, status: "error", error: "auth" };
    expect(needsLogin(login)).toBe(true);
    expect(needsLogin({ ...login, error: "timeout" })).toBe(false);
    expect(needsLogin({ ...login, auth: "none" })).toBe(false);
    const out = connectedList({ groups: [login] });
    expect(out).toContain("需要重新登入");
    expect(out).not.toContain('data-conn="relogin"');
    expect(connectedList({ groups: [{ ...notes, status: "error", error: "timeout" }] })).toContain("連線失敗：太久沒有回應");
    expect(connectedList({ groups: [{ ...notes, status: "unchecked" }] })).toContain("還沒有讀取工具");
  });

  test("keeps the list clean: the tools and the latest actions are on each service's page, not here", () => {
    const html = connectedList();
    expect(html).not.toContain("最近的動作");
    expect(html).not.toContain("create_page");
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain('data-conn="server-menu"');
  });

  describe("the apps that cannot be called", () => {
    const slack: ConnectionGroup = { ...notes, id: "w1", name: "Slack", status: "error", error: "auth", description: "Slack的一句話" };
    const twin: ConnectionGroup = { ...notes, id: "d1", name: "Notion 2", description: "Notion again" };
    const empty: ConnectionGroup = { ...custom, id: "e1", name: "Empty" };
    const off: ConnectionGroup = { ...custom, id: "o1", name: "Notes", enabled: false, status: "disabled", env: [], args: ["-y", "notes"] };
    const inventory = inventoryOf([
      app("ab12", "Notion"), app("cu1", "Files", { tools: 1 }), app("w1", "Slack", { state: "needs_sign_in", connected: false, tools: 0 }),
      app("d1", "Notion 2", { state: "duplicate", connected: false }), app("e1", "Empty", { state: "no_tools", connected: false, tools: 0 }),
      app("o1", "Notes", { state: "disabled", enabled: false, connected: false, tools: 0 }),
    ]);
    const all = view({ groups: [notes, custom, slack, twin, empty, off], inventory, screen: "connected" });

    test("the apps that can be called now come first; the others follow under their own heading, each with its switch and its page", () => {
      const d = dom(connectionsHTML(all));
      const sections = [...d.querySelectorAll(".cs-body > .cs-sec")];
      expect(sections.map((s) => s.querySelector(":scope > h3")!.textContent)).toEqual(["應用程式", "尚未連結", "已關閉"]);
      expect(texts(sections[0]!, ".nm")).toEqual(["Notion", "Files"]);
      const later = sections[1]!, offSection = sections[2]!;
      expect(texts(later, ".nm")).toEqual(["Slack", "Notion 2", "Empty"]);
      expect(later.textContent).toContain("需要重新登入");
      expect(later.textContent).toContain("與另一個連線重複");
      expect(later.textContent).toContain("工具已全部關閉");
      expect(texts(offSection, ".nm")).toEqual(["Notes"]);
      expect(offSection.textContent).toContain("npx -y notes");
      expect(offSection.innerHTML).toMatch(/aria-checked="false" aria-label="開啟 Notes"/);
      expect(later.querySelectorAll('[data-conn="enable"]')).toHaveLength(3);
      expect(offSection.querySelectorAll('.cs-linked[data-conn="open"]')).toHaveLength(1);
      const noOff = dom(connectionsHTML(view({ groups: [notes, custom, slack], inventory, screen: "connected" })));
      expect([...noOff.querySelectorAll(".cs-body > .cs-sec > h3")].map((h) => h.textContent)).toEqual(["應用程式", "尚未連結"]);
      const chip = dom(connectionsHTML(view({ groups: [notes, custom, slack, twin, empty, off], inventory })));
      expect(chip.querySelectorAll(".cs-have .cs-mini")).toHaveLength(2);
      expect(chip.querySelector(".cs-have-t")!.textContent).toBe("2 個已連結");
      expect(dom(connectedList()).querySelector(".cs-body :is(h2, h3)")).toBeNull();
    });

    test("while the count is not read, or cannot be, the apps are one list as before", () => {
      for (const inv of ["loading", "failed"] as const) {
        const d = dom(connectedList({ groups: [notes, slack], inventory: inv }));
        expect(d.querySelectorAll(".cs-body > .cs-grid")).toHaveLength(1);
        expect(d.body.textContent).not.toContain("尚未連結");
      }
    });

    test("an inventory that is not whole says which app it could not read, and counts none of them", () => {
      const partial = { state: "partial" as const, count: null, apps: [app("ab12", "Notion", { state: "unknown", connected: false, tools: 0 })] };
      const html = connectedList({ groups: [notes], inventory: partial });
      expect(html).toContain("無法讀取");
      expect(connectionsHTML(view({ groups: [notes], inventory: partial })).includes("0 個")).toBe(false);
      expect(dom(connectionsHTML(view({ groups: [notes], inventory: partial }))).querySelector(".cs-have-t")!.textContent).toBe("已連結");
    });

    test("the dialog holds connectors only: no skills section, no import button, no skill rows", () => {
      const states = [view(), all, view({ groups: [] }), view({ search: "zzz" }), view({ category: "documents" }), view({ open: { kind: "group", id: "ab12" } }), view({ open: { kind: "app", id: "linear" } }), view({ screen: "connected" })];
      for (const state of states) {
        const html = connectionsHTML(state);
        expect(html).not.toMatch(/data-skills-section|skill-discover|skill-open|skill-enable|retry-skills|cs-skill|data-library-skill|data-dialog="skill/);
        expect(html).not.toMatch(/<h2>技能<\/h2>|技能|匯入/);
      }
      expect(connectionsHTML(view())).toContain("data-cs-body");
    });
  });
});

describe("a connected row and the back chevron", () => {
  const css = readFileSync(join(__dirname, "connections.css"), "utf8").replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (selector: string): string => css.split("\n").filter((line) => line.startsWith(`${selector} {`)).pop() ?? "";

  test("a row is one real button of the mark, the name and the line, with the switch beside it, and opens the page the main view's row opens", () => {
    const [notion] = [...dom(connectedList()).querySelectorAll(".cs-linked")];
    const main = notion!.querySelector<HTMLElement>("button.cs-main")!;
    expect(main.querySelector(".cs-tile")).not.toBeNull();
    expect(main.querySelector(".nm")).not.toBeNull();
    expect(main.querySelector(".ds")).not.toBeNull();
    expect(main.querySelector('[role="switch"]')).toBeNull();
    expect(notion!.querySelector(':scope > [role="switch"]')!.getAttribute("data-conn")).toBe("enable");
    expect(notion!.getAttribute("data-conn")).toBe("open");
    expect(groupPage("ab12")).toBe(appPage("notion"));
  });

  test("a connected row's 「已連結」 is part of the row's one button that opens the app's page, and 連結 alone does something else", () => {
    const card = cardOf("notion");
    const state = card.querySelector(".cs-state")!;
    expect(state.closest("[data-conn]")!.getAttribute("data-conn")).toBe("open-store");
    expect(state.closest(".btn.cs-main")).toBe(card.querySelector(".cs-main"));
    expect(card.querySelectorAll("button")).toHaveLength(1);
    const linear = cardOf("linear");
    expect(linear.querySelector(".cs-connect")!.closest("[data-conn]")!.getAttribute("data-conn")).toBe("join");
    expect(linear.querySelector(".cs-main")!.getAttribute("data-conn")).toBe("open-store");
  });

  test("a row is one button: the pointer and one hover fill over the whole row, with 連結 or its switch on it, in the connected list and the main view alike", () => {
    expect(rule(".cs-card, .cs-linked")).toMatch(/min-height: 64px; margin-inline: calc\(-1 \* var\(--sp-3\)\); padding-inline: var\(--sp-3\); border-radius: var\(--r-card\); cursor: pointer;/);
    expect(rule(".cs-card:hover, .cs-linked:hover")).toBe(".cs-card:hover, .cs-linked:hover { background: color-mix(in srgb, var(--text) 5%, transparent); }");
    expect(rule(".cs-card:has(> .btn.cs-main:active), .cs-linked:has(> .btn.cs-main:active)")).toMatch(/\{ background: var\(--fill\); \}$/);
    for (const row of [".cs-card", ".cs-linked"]) expect(rule(`:where(:root[data-keys]) ${row}:has(> .btn.cs-main:focus-visible)`), row).toContain("box-shadow: 0 0 0 2px var(--focus)");
    expect(rule(".cs-card .btn.cs-main:is(:hover, :active):not(:disabled), .cs-linked .btn.cs-main:is(:hover, :active):not(:disabled)")).toMatch(/background:\s*transparent/);
    expect(rule(".cs-sec-head")).not.toMatch(/padding|margin-inline/);
  });

  test("the connected list and app pages have the shared back button in the page bar", () => {
    for (const html of [connectedList(), groupPage("ab12"), appPage("linear")]) expect(dom(html).querySelectorAll(".page-bar > .back-button[data-nav-back]")).toHaveLength(1);
    expect(dom(connectionsHTML(view())).querySelector(".page-bar, .back-button")).toBeNull();
  });
});

describe("the page of a connected app", () => {
  const page = (html: string) => dom(html).querySelector(".cs.cs-page")!;

  test("takes the place of the view, with a back chevron, and is no modal dialog", () => {
    const html = groupPage("ab12");
    const d = dom(html);
    expect(d.querySelectorAll(".cs.cs-page")).toHaveLength(1);
    expect(d.querySelector(".cs-apps, .cs-connected, [data-cs-body], .cs-chips")).toBeNull();
    for (const gone of [".cs-dialog", ".cs-scrim", '[role="dialog"]', '[data-conn="close"]']) expect(d.querySelector(gone), gone).toBeNull();
    const back = d.querySelector<HTMLElement>('[data-conn="back"]')!;
    expect(back.dataset.k).toBe("cs-back");
    expect(back.getAttribute("aria-label")).toBe("返回");
    expect(back.getAttribute("title")).toBe("返回");
    const gone = dom(groupPage("nope"));
    expect(gone.querySelector(".cs-apps")).not.toBeNull();
    expect(gone.querySelector(".cs-page")).toBeNull();
    expect(dom(appPage("nope")).querySelector(".cs-page")).toBeNull();
  });

  test("the bar has the back and, once the page has scrolled, the mark and the name, and under it stands one row of the mark on a white tile, the name, its state, its menu and its switch, and no button to connect", () => {
    const head = page(groupPage("ab12")).querySelector(".page-bar")!;
    expect(head.querySelector('[data-conn="back"]')).not.toBeNull();
    expect(head.matches("[data-late-title]") && head.querySelector(".page-bar-t")!.textContent).toBe("Notion");
    expect(head.querySelector(".page-bar-t > .cs-tile.sm:first-child .logo-mono")).not.toBeNull();
    expect(head.querySelector("h2, .page-bar-act, [data-conn=join]")).toBeNull();
    const row = head.nextElementSibling!;
    expect(row.classList.contains("cs-app")).toBe(true);
    expect(row.querySelector(":scope > .cs-tile.lg .logo-mono.xl")).not.toBeNull();
    const title = row.querySelector(":scope > h2.big")!;
    expect(title.textContent).toBe("Notion");
    expect(title.id).toBe("cs-page-title");
    const join = row.querySelector(":scope > .cs-join")!;
    expect(row.lastElementChild).toBe(join);
    expect(join.querySelector(".cs-state")!.innerHTML).toBe("已連結");
    const toggle = join.querySelector<HTMLElement>('[role="switch"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.getAttribute("aria-label")).toBe("開啟 Notion");
    expect(toggle.dataset).toMatchObject({ conn: "enable", id: "ab12", k: "cs-dlg-enable" });
    const menu = join.querySelector<HTMLElement>('[data-conn="server-menu"]')!;
    expect(menu.dataset.id).toBe("ab12");
    expect(join.lastElementChild).toBe(toggle);
    expect(menu.getAttribute("aria-haspopup")).toBe("menu");
    expect(menu.getAttribute("aria-label")).toBeTruthy();
    expect(menu.getAttribute("title")).toBe(menu.getAttribute("aria-label"));
    expect(join.querySelector('[data-conn="join"], .cs-connect')).toBeNull();
    expect(page(groupPage("ab12")).querySelector(".cs-desc")!.textContent).toBe("Notion的說明");
    const busy = page(groupPage("ab12", { busy: new Set(["ab12"]) })).querySelector(".cs-join")!;
    expect(busy.querySelector<HTMLButtonElement>('[role="switch"]')!.disabled).toBe(true);
    expect(busy.querySelector<HTMLButtonElement>('[data-conn="server-menu"]')!.disabled).toBe(true);
  });

  test("the page of the entry of a connected app is the page of its connection", () => {
    const d = dom(appPage("notion"));
    expect(d.querySelector(".cs-join .cs-state")).not.toBeNull();
    expect(d.querySelector('.cs-join [data-k="cs-dlg-enable"]')).not.toBeNull();
    expect(d.querySelector('.cs-join [data-conn="server-menu"]')).not.toBeNull();
    expect(d.querySelector('[data-conn="join"]')).toBeNull();
    expect(d.querySelector('[data-conn="tool-list"]')).not.toBeNull();
  });

  test("has a Tools section and an Information card, and the tool count is on, of all", () => {
    const d = dom(groupPage("ab12"));
    expect(texts(d, ".cs-sec > h3")).toEqual(["帳號", "工具", "資訊"]);
    expect([...d.querySelectorAll(".cs-sec > h3")].every((h) => h.nextElementSibling!.matches(".cs-box"))).toBe(true);
    expect(d.querySelector('[data-conn="tool-list"]')!.textContent).toContain("已開啟 2/3 個工具（2 個會改動、1 個只讀取）");
    expect(infoOf(groupPage("ab12"))).toEqual({
      [t("conn.info.provider")]: t("conn.info.builtIn"),
      [t("conn.info.category")]: "檔案與文件",
      [t("conn.info.signIn")]: "OAuth",
      [t("conn.server")]: "https://mcp.notion.example/mcp",
      [t("conn.toolsHeading")]: "3",
    });
    setLocale("en");
    expect(Object.keys(infoOf(groupPage("ab12")))).toEqual(["Provider", "Category", "Sign-in", "Server", "Tools"]);
    expect(texts(dom(groupPage("ab12")), ".cs-sec > h3")).toEqual(["Account", "Tools", "Information"]);
  });

  test("kind permissions are always reachable above the folded tools, with binary switches and counts", () => {
    const d = dom(groupPage("ab12"));
    const kinds = [...d.querySelectorAll(".cs-kind")];
    expect(kinds.map((k) => k.querySelector(".t")!.textContent)).toEqual(["會改動1/2", "只讀取1/1"]);
    expect(kinds.map((k) => k.querySelector(".num")!.textContent)).toEqual(["1/2", "1/1"]);
    expect(kinds.map((k) => k.querySelector("[role=switch]")!.getAttribute("aria-checked"))).toEqual(["false", "true"]);
    expect(kinds.map((k) => (k.querySelector("[role=switch]") as HTMLElement).dataset.kind)).toEqual(["write", "read"]);
    expect(groupPage("ab12").indexOf('data-conn="kind"')).toBeLessThan(groupPage("ab12").indexOf('data-conn="tool-list"'));
    const onlyRead = dom(groupPage("cu1"));
    expect(onlyRead.querySelector<HTMLButtonElement>('[data-kind="write"]')!.disabled).toBe(true);
    expect(onlyRead.querySelector<HTMLButtonElement>('[data-kind="write"]')!.getAttribute("aria-checked")).toBe("false");
    expect(onlyRead.querySelector<HTMLButtonElement>('[data-kind="read"]')!.disabled).toBe(false);
    for (const state of [view(), view({ open: { kind: "group", id: "ab12" } }), view({ screen: "connected" })]) {
      expect(connectionsHTML(state)).not.toContain('aria-checked="mixed"');
    }
  });

  test("its tools are one folded line, which unfolds into them under write and read headings, a switch each", () => {
    const folded = dom(groupPage("ab12"));
    expect(folded.querySelector('[data-conn="tool-list"]')!.getAttribute("aria-expanded")).toBe("false");
    expect(folded.querySelector('[data-conn="tool-list"]')!.getAttribute("data-k")).toBe("cs-count");
    expect(folded.querySelector('[data-conn="tool"]')).toBeNull();
    expect(folded.querySelector(".cs-plugin-tools")).toBeNull();
    const html = groupPage("ab12", { toolsOpen: true });
    const open = dom(html);
    expect(open.querySelector('[data-conn="tool-list"]')!.getAttribute("aria-expanded")).toBe("true");
    expect(open.querySelectorAll('[data-conn="tool"]')).toHaveLength(3);
    expect(texts(open, ".cs-plugin-tools h3")).toEqual(["會改動", "只讀取"]);
    expect(texts(open, ".tool-name")).toEqual(["Create page", "Delete page", "Search"]);
    expect(open.querySelector('.tool-name[title="search"]')).not.toBeNull();
    expect(html).toMatch(/aria-checked="false" aria-label="開啟工具 Delete page" data-conn="tool" data-id="ab12" data-tool="delete_page"/);
    expect(dom(groupPage("cu1", { toolsOpen: true })).querySelectorAll('[data-conn="tool"]')).toHaveLength(1);
    expect(html).not.toMatch(/<button(?:(?!<\/button>).)*<button/s);
  });

  test("a tool the server added is held on the page with its card and one button, and is no part of the switches", () => {
    const group = { ...notes, held_count: 1, tools: [...notes.tools, HELD_TOOL] };
    const page = dom(groupPage("ab12", { groups: [group, custom] }));
    const allow = page.querySelector('[data-conn="approve"]')!;
    expect([allow.getAttribute("data-id"), allow.getAttribute("data-tool"), allow.getAttribute("data-fingerprint"), allow.textContent]).toEqual(["ab12", "count", "f1", "允許"]);
    const held = allow.closest(".row")!;
    expect(held.textContent).toContain("「Notion」新增了工具「count」。");
    expect(held.textContent).toContain("mode: Which notes to count. [all | open]");
    expect(held.querySelectorAll("br")).toHaveLength(3);
    expect(held.querySelector('[role="switch"]')).toBeNull();
    expect(texts(page, ".cs-kind .num")).toEqual(["1/2", "1/1"]);
    expect(page.querySelector('[data-k="cs-count"]')!.textContent).toContain("2/3");
    const open = dom(groupPage("ab12", { groups: [group, custom], toolsOpen: true }));
    expect(open.querySelectorAll('[data-conn="tool"]')).toHaveLength(3);
    expect(open.querySelectorAll('[data-conn="approve"]')).toHaveLength(1);
    expect(dom(groupPage("cu1", { groups: [group, custom] })).querySelector('[data-conn="approve"]')).toBeNull();
    const only = dom(groupPage("ab12", { groups: [{ ...group, tools: [HELD_TOOL], tool_count: 0, enabled_count: 0, write_count: 0, read_count: 0 }, custom] }));
    expect(only.querySelectorAll('[data-conn="approve"]')).toHaveLength(1);
    expect(only.querySelector('[data-conn="kind"]')).toBeNull();
  });

  test("tools being read, or not to be read, say so and offer to read them again", () => {
    const loading = dom(groupPage("ab12", { groups: [{ ...notes, source: "composio", tools: [], tools_state: "loading" }, custom] }));
    expect(loading.querySelector('.page-loading[role="status"]')!.getAttribute("aria-label")).toBe("讀取中…");
    expect(loading.querySelector('[data-conn="kind"]')).toBeNull();
    const again = dom(groupPage("ab12", { groups: [{ ...notes, source: "composio", tools_state: "loading" }, custom] }));
    expect(again.querySelector('[role="status"]')).toBeNull();
    expect(again.querySelectorAll('[data-conn="kind"]').length).toBeGreaterThan(0);
    const failed = dom(groupPage("ab12", { groups: [{ ...notes, source: "composio", tools_state: "failed" }, custom] }));
    expect(failed.querySelector('.cs-sec > .cs-box > .note.cs-tools-failed[role="alert"] [data-conn="refresh"]')).not.toBeNull();
    expect(failed.querySelector(".cs-tools-failed")!.closest(".cs-sec")!.querySelector("h3")!.textContent).toBe(t("conn.toolsHeading"));
    expect(failed.querySelector('[data-conn="kind"]')).toBeNull();
    expect(Object.keys(infoOf(groupPage("ab12", { groups: [{ ...notes, source: "composio", tools: [], tools_state: "loading" }, custom] })))).not.toContain(t("conn.toolsHeading"));
  });

  test("the store service's primary try button is localized in a Chinese window", () => {
    expect(groupPage("ab12")).toMatch(/<button type="button" class="btn pri" data-conn="try" data-id="ab12" data-k="cs-try">試用<\/button>/);
    expect(examplePrompt(CATALOG[0])).toBe("跟Notion說一");
    setLocale("en");
    expect(groupPage("ab12")).toContain('data-k="cs-try">Try it</button>');
    expect(examplePrompt(CATALOG[0])).toBe("Tell Notion one");
    expect(examplePrompt(undefined)).toBeNull();
    expect(examplePrompt({ ...CATALOG[0]!, examples: { "zh-TW": [], en: [], ja: [] } })).toBeNull();
    expect(groupPage("cu1")).not.toContain('data-conn="try"');
  });

  test("keeps disconnect in the overflow menu and the secondary controls before Try it", () => {
    const html = groupPage("ab12");
    const acts = html.slice(html.indexOf('class="action-row cs-acts'));
    expect(html).toContain('data-conn="server-menu"');
    expect(html).not.toContain('data-conn="disconnect"');
    expect(acts.indexOf('data-conn="refresh"')).toBeLessThan(acts.indexOf('data-conn="try"'));
    expect(acts).toMatch(/class="btn sm" data-conn="relogin" data-id="ab12"[^>]*>重新登入</);
    expect(acts).toMatch(/class="btn sm" data-conn="refresh" data-id="ab12"[^>]*>重新讀取工具</);
    expect(groupPage("cu1")).not.toContain('data-conn="relogin"');
  });

  test("a login that ran out is said at the top with its button; while it is open, every sign-in waits", () => {
    const groups = [{ ...notes, status: "error" as const, error: "auth" }, custom];
    const out = groupPage("ab12", { groups });
    expect(out).toContain("需要重新登入");
    expect(out).toMatch(/<div class="ca-alert">.*data-conn="relogin" data-id="ab12" data-k="cs-relogin-top"/);
    expect(out.match(/data-conn="relogin"/g)).toHaveLength(1);
    const waiting = groupPage("ab12", { groups, login: { target: "ab12", name: "Notion" } });
    expect(waiting).toMatch(/data-conn="relogin"[^>]*disabled[^>]*>請在瀏覽器登入…/);
  });

  test("a failure of the connection is said at the top, without a button for it", () => {
    const failed = dom(groupPage("ab12", { groups: [{ ...notes, status: "error", error: "timeout" }, custom] }));
    expect(failed.querySelector(".ca-alert .msg")!.textContent).toBe("連線失敗：太久沒有回應");
    expect(failed.querySelector(".ca-alert button")).toBeNull();
  });

  test("has that service's own latest actions, folded under a row that counts them, and the note that no content is kept", () => {
    const audit = [...AUDIT, { ...AUDIT[0]!, id: 2, server: "Files", tool: "list" }];
    const folded = groupPage("ab12", { audit });
    expect(folded).toMatch(/<button type="button" class="btn gr" data-conn="audit" aria-expanded="false" data-k="cs-audit"><span class="gt">最近的動作<em class="num">1<\/em>/);
    expect(folded).not.toContain("自動執行");
    const open = groupPage("ab12", { audit, auditOpen: true });
    expect(open).toContain('aria-expanded="true"');
    expect(open).toContain("Create page");
    expect(open).not.toContain(">List<");
    expect(open).toContain("自動執行");
    expect(open).toContain("只記錄時間、工具和結果，不記錄內容。");
    expect(groupPage("cu1")).not.toContain("最近的動作");
    expect(groupPage("ab12", { audit: [] })).not.toContain("最近的動作");
    expect(open).not.toMatch(/T[0-3]\b/);
  });

  test("says in its own words that a changed tool was accepted, and never calls it a failure", () => {
    const audit = [{ ...AUDIT[0]!, approver: "user" as const, outcome: "descriptor_accepted" as const }];
    const open = groupPage("ab12", { audit, auditOpen: true });
    expect(open).toContain("已接受變更");
    expect(open).not.toContain("失敗");
  });

  test("knows every outcome the core records", () => {
    const source = readFileSync(join(__dirname, "../../../core/src/raphael_core/integrations/audit.py"), "utf8");
    const outcomes = [...(/^OUTCOMES = \(([^)]*)\)/m.exec(source)?.[1] ?? "").matchAll(/"([a-z_]+)"/g)].map((match) => match[1]!);
    expect(outcomes).toContain("descriptor_accepted");
    for (const outcome of outcomes.filter((name) => name !== "error")) {
      const audit = [{ ...AUDIT[0]!, outcome: outcome as AuditEntry["outcome"] }];
      expect(groupPage("ab12", { audit, auditOpen: true }), outcome).not.toContain("失敗");
    }
  });

  test("has no levels, no review step and no word about pending tools", () => {
    for (const html of [groupPage("ab12", { toolsOpen: true }), groupPage("ab12"), connectionsHTML(view()), appPage("linear"), connectedList()]) {
      expect(html).not.toMatch(/T[0-3]\b|決定權限|先問我|按住確認|待決定|conn-tier|conn-draft|conn-all|review/);
    }
  });

  test("a server that changed its tools shows them all the same, new ones on", () => {
    const grown: ConnectionGroup = { ...notes, tools: [...notes.tools, { name: "fresh", description: "New.", enabled: true, kind: "read" }], tool_count: 4, read_count: 2, enabled_count: 3 };
    expect(groupPage("ab12", { groups: [grown] })).toContain("已開啟 3/4 個工具（2 個會改動、2 個只讀取）");
    const html = groupPage("ab12", { groups: [grown], toolsOpen: true });
    expect(html).toMatch(/aria-checked="true" aria-label="開啟工具 Fresh"/);
    expect(html).not.toMatch(/>新<|待決定/);
  });

  test("a server of the user's own has no store words: the command and the names of its secrets, and an information card of what is known", () => {
    const d = dom(groupPage("cu1"));
    expect(d.querySelector(".cs-desc")!.textContent).toBe("自訂伺服器");
    expect(d.body.textContent).not.toContain("由 ");
    expect(d.querySelector('[data-conn="tool-list"]')!.textContent).toContain("已開啟 1/1 個工具（0 個會改動、1 個只讀取）");
    expect(infoOf(groupPage("cu1"))).toEqual({
      [t("conn.info.signIn")]: t("conn.info.none"), [t("conn.form.command")]: "npx", [t("conn.form.env")]: "API_KEY", [t("conn.toolsHeading")]: "1",
    });
    expect(infoOf(groupPage("cu1", { groups: [notes, { ...custom, env: [] }] }))).not.toHaveProperty([t("conn.form.env")]);
    const remote = { ...custom, transport: "http" as const, url: "https://example.com/mcp", command: "", env: [], headers: ["Authorization"] };
    expect(infoOf(groupPage("cu1", { groups: [notes, remote] }))).toMatchObject({ [t("conn.server")]: "https://example.com/mcp", [t("conn.form.headers")]: "Authorization" });
    expect(infoOf(groupPage("cu1", { groups: [notes, remote] }))).not.toHaveProperty([t("conn.form.command")]);
    expect(infoOf(groupPage("ab12"))).not.toHaveProperty([t("conn.form.env")]);
  });

  test("tools not read yet say how to read them", () => {
    expect(groupPage("cu1", { groups: [{ ...custom, tools: [], tool_count: 0, status: "unchecked" }] })).toContain("按「重新讀取工具」");
  });

  test("says its account: a row for each account of a managed one, the owner's own Google, a signed-in server", () => {
    const managed: ConnectionGroup = { ...notes, source: "composio", accounts: [{ status: "ACTIVE" }, { status: "EXPIRED" }] };
    const d = dom(groupPage("ab12", { groups: [managed, custom] }));
    expect(texts(d, ".cs-acct .nm")).toEqual(["帳號 1", "帳號 2"]);
    expect(texts(d, ".cs-acct .cs-badge")).toEqual(["已連結", "已過期"]);
    expect(texts(d, ".cs-acct .cs-badge.ok")).toEqual(["已連結"]);
    expect(texts(d, ".cs-acct .cs-badge.warn")).toEqual(["已過期"]);
    expect(d.querySelector(".cs-acct .cs-badge.err")).toBeNull();
    expect(d.querySelector('.cs-accts [data-conn="add-account"]')).not.toBeNull();
    const google: ConnectionGroup = { ...notes, id: "google", source: "google", accounts: [{ status: "ACTIVE" }] };
    expect(groupPage("google", { groups: [google] })).toContain("你的 Google 帳號");
    expect(d.body.textContent).not.toMatch(/@|\bca_/);
    expect(texts(dom(groupPage("ab12", { groups: [notes] })), ".cs-acct")).toHaveLength(1);
    expect(dom(groupPage("ab12", { groups: [notes] })).querySelector(".cs-acct")!.textContent).toBe("Notion已登入");
    expect(groupPage("cu1")).not.toContain('class="cs-acct"');
    expect(groupPage("ab12", { groups: [{ ...managed, status: "error", error: "auth" }] })).toContain("需要重新登入");
  });

  test("a sign-in that is needed is amber wherever it is said, and only a failed account is red", () => {
    const stale: ConnectionGroup = { ...notes, status: "error", error: "auth" };
    const d = dom(groupPage("ab12", { groups: [stale] }));
    expect(d.querySelector(".ca-alert")!.textContent).toContain("需要重新登入");
    expect(d.querySelector(".cs-acct .cs-badge")!.className).toBe("cs-badge warn");
    const line = dom(connectedList({ groups: [stale] })).querySelector(".cs-linked .st")!;
    expect([line.textContent, line.classList.contains("warn"), line.querySelector(".dot.warn") !== null]).toEqual(["需要重新登入", true, true]);
    const managed: ConnectionGroup = { ...notes, source: "composio", accounts: [{ status: "REVOKED" }, { status: "FAILED" }] };
    expect([...dom(groupPage("ab12", { groups: [managed] })).querySelectorAll(".cs-acct .cs-badge")].map(badge => badge.className)).toEqual(["cs-badge warn", "cs-badge err"]);
    expect(dom(groupPage("ab12", { groups: [stale] })).querySelector(".ca-alert.is-failed")).toBeNull();
    expect(dom(groupPage("ab12", { groups: [{ ...notes, status: "error", error: "timeout" }] })).querySelector(".ca-alert.is-failed")).not.toBeNull();
  });

  test("「已連結」 stands beside the switch only while the app is switched on and its connection works", () => {
    const word = (over: Partial<ConnectionGroup>) => dom(groupPage("ab12", { groups: [{ ...notes, ...over }] })).querySelector(".cs-join .cs-state")?.textContent ?? "";
    expect(word({})).toBe("已連結");
    expect(word({ status: "error", error: "auth" })).toBe("");
    expect(word({ status: "error", error: "timeout" })).toBe("");
    expect(word({ enabled: false, status: "disabled" })).toBe("");
    expect(word({ status: "unchecked" })).toBe("");
  });

  test("a login error is told on the page of the app it belongs to", () => {
    const html = groupPage("ab12", { loginError: { target: "ab12", kind: "denied" } });
    expect(html).toContain("你在瀏覽器上拒絕了，所以沒有加入。");
    expect(groupPage("cu1", { loginError: { target: "ab12", kind: "denied" } })).not.toContain("拒絕");
    expect(groupPage("ab12", { dialogNotice: { text: "已重新登入 Notion", kind: "ok" } })).toContain("已重新登入 Notion");
  });
});

describe("the names of tools", () => {
  const tool = (name: string, title?: string | null) => ({ name, description: "", enabled: true, kind: "read" as const, title });
  test("the title a server gives is used", () => {
    expect(toolLabel(tool("notion-search", "Search Notion"), "Notion")).toBe("Search Notion");
    expect(toolLabel(tool("x", "  "), "")).toBe("X");
  });
  test("otherwise the name is made readable: the service's prefix off, dashes and underscores as spaces, a capital", () => {
    expect(toolLabel(tool("notion-create-pages"), "Notion")).toBe("Create pages");
    expect(toolLabel(tool("notion_get_users"), "Notion")).toBe("Get users");
    expect(toolLabel(tool("create_page"), "Notion")).toBe("Create page");
    expect(toolLabel(tool("list-issues"), "Linear")).toBe("List issues");
    expect(toolLabel(tool("linear"), "Linear")).toBe("Linear");
    expect(toolLabel(tool("-_"), "")).toBe("-_");
    expect(toolLabel(tool("getUser"), "")).toBe("GetUser");
  });
});

describe("the page of an app that is not connected", () => {
  test("has a big mark, the name, the button that connects, things to say, what it is and its information", () => {
    const html = appPage("linear");
    const d = dom(html);
    expect(d.querySelector('[data-conn="back"]')).not.toBeNull();
    expect(d.querySelector(".cs-tile.lg .logo-mono.xl")).not.toBeNull();
    expect(d.querySelector("h2.big")!.textContent).toBe("Linear");
    const connect = d.querySelector<HTMLButtonElement>(".cs-join button.pri.cs-connect")!;
    expect(connect.dataset).toMatchObject({ conn: "join", id: "linear" });
    expect(connect.textContent).toBe("連結");
    expect(connect.disabled).toBe(false);
    expect(d.querySelector(".cs-desc")!.textContent).toBe("Linear的說明");
    expect(d.querySelector(".cs-say")!.previousElementSibling!.textContent).toBe("可以這樣說");
    expect(texts(d, ".cs-say li")).toEqual(["跟Linear說一", "跟Linear說二"]);
    for (const gone of [".cs-state", '[role="switch"]', '[data-conn="server-menu"]', '[data-conn="tool-list"]', ".cs-acts", ".cs-accts", ".cs-needs"]) expect(d.querySelector(gone), gone).toBeNull();
    expect(infoOf(html)).toEqual({
      [t("conn.info.provider")]: t("conn.info.builtIn"),
      [t("conn.info.category")]: "檔案與文件",
      [t("conn.info.signIn")]: "OAuth",
      [t("conn.server")]: "https://mcp.linear.example/mcp",
    });
  });

  test("an app that is not one click asks nothing on its page: Raphael explains it, and its info says how it signs in", () => {
    const catalog = [...CATALOG, service("acme", "Acme", { needs: "key" }), service("devapp", "Devapp", { needs: "own_app" }), service("slack", "Slack", { source: "composio", url: "" }), service("open", "Open", { auth: "none" })];
    const acme = dom(appPage("acme", { catalog }));
    expect(acme.querySelector(".cs-needs")).toBeNull();
    expect(infoOf(appPage("acme", { catalog }))[t("conn.info.signIn")]).toBe("API 金鑰");
    expect(dom(appPage("devapp", { catalog })).querySelector(".cs-needs")).toBeNull();
    expect(infoOf(appPage("devapp", { catalog }))[t("conn.info.signIn")]).toBe(t("conn.info.ownApp"));
    expect(infoOf(appPage("slack", { catalog }))[t("conn.info.provider")]).toBe("Composio");
    expect(Object.keys(infoOf(appPage("slack", { catalog }))).includes(t("conn.server"))).toBe(false);
    expect(infoOf(appPage("open", { catalog }))[t("conn.info.signIn")]).toBe(t("conn.info.none"));
  });

  test("n8n and the owner's own Google are set up in the conversation: their pages ask nothing", () => {
    const n8n = dom(appPage("n8n"));
    expect(n8n.querySelector(".cs-needs")).toBeNull();
    expect(n8n.querySelector('[data-conn="join"]')).not.toBeNull();
    expect(infoOf(appPage("n8n"))).toMatchObject({ [t("conn.info.provider")]: "n8n", [t("conn.info.signIn")]: "API 金鑰", [t("conn.info.category")]: "生產力" });
    expect(infoOf(appPage("google"))).toMatchObject({ [t("conn.info.provider")]: "Google", [t("conn.info.signIn")]: "OAuth" });
    expect(dom(appPage("google")).querySelector(".cs-desc")!.textContent).toContain("不經過 Composio");
  });

  test("a public service has no login to wait for: it says it is connecting", () => {
    const open = service("context7", "Context7", { icon: "context7", auth: "none" });
    const login = { target: "context7", name: "Context7" };
    const page = dom(appPage("context7", { catalog: [...CATALOG, open], login }));
    expect(page.querySelector(".cs-wait")!.textContent).toBe("連線中…");
    expect(page.body.textContent).not.toContain("請在瀏覽器登入");
  });

  test("waiting for the browser it says so and has 取消; a failed login says why and the button is back", () => {
    const waiting = dom(appPage("linear", { login: { target: "linear", name: "Linear" } }));
    expect(waiting.querySelector(".cs-wait")!.textContent).toBe("請在瀏覽器登入…");
    expect(waiting.querySelector('[data-conn="cancel-login"]')!.textContent).toBe("取消");
    expect(waiting.querySelector('[data-conn="join"]')).toBeNull();
    const denied = appPage("linear", { loginError: { target: "linear", kind: "denied" } });
    expect(denied).toContain("你在瀏覽器上拒絕了，所以沒有加入。");
    expect(denied).toContain('data-conn="join"');
    expect(appPage("linear", { loginError: { target: "linear", kind: "timeout" } })).toContain("太久沒有登入");
    expect(appPage("linear", { loginError: { target: "linear", kind: "network" } })).toContain(t("conn.err.network"));
    expect(appPage("sentry", { loginError: { target: "linear", kind: "denied" } })).not.toContain("拒絕");
    expect(dom(appPage("linear", { login: { target: "sentry", name: "Sentry" } })).querySelector<HTMLButtonElement>('[data-conn="join"]')!.disabled).toBe(false);
  });
});

describe("the form that connects a server of the user's own", () => {
  test("takes the place of the view with the name, a transport dropdown, multiline fields and test and save actions", () => {
    const html = connectionsHTML(view({ form: form() }));
    const page = dom(html);
    expect(html).toContain("新增 MCP 伺服器");
    expect(texts(page, '[data-k="conn-type"]')).toEqual(["執行指令"]);
    expect([...page.querySelectorAll(".add-grid > *")].map((el) => el.querySelector("[id], [data-k]")?.getAttribute("id") ?? el.querySelector("[data-k]")?.getAttribute("data-k")))
      .toEqual(["conn-name", "conn-type", "conn-command", "conn-pairs"]);
    expect(html).not.toContain('id="conn-limit"');
    expect(html).not.toContain('data-conn="icon-menu"');
    expect(html).not.toContain('role="tablist"');
    expect(html).not.toContain("data-cs-body");
    expect(html).toContain('id="conn-args" rows="4"');
    expect(html).toContain('id="conn-command"');
    expect(html).toContain("只接你信任的程式。");
    expect(html).not.toContain('class="cd-help"');
    expect(html).toContain('data-conn="connect"');
    expect(html).toContain('data-conn="form-cancel"');
    expect(html.indexOf('data-conn="form-cancel"')).toBeLessThan(html.indexOf('data-conn="connect"'));
    const body = page.querySelector(".cs-form > .cs-form-body[data-pane-scroll]")!, foot = page.querySelector(".cs-form > .cs-foot:last-child")!;
    expect(body.previousElementSibling!.matches(".page-bar") && body.nextElementSibling).toBe(foot);
    expect(foot.querySelector(".trust")!.textContent).toContain("只接你信任的程式。");
    expect([...foot.querySelectorAll(".action-row.add-acts .btn")].map((b) => b.getAttribute("data-conn"))).toEqual(["test-draft", "form-cancel", "connect"]);
    expect(body.querySelector("#conn-pairs + .fhint")).not.toBeNull();
    expect(html).not.toContain('role="dialog"');
  });

  test("a server being edited shows its icon beside its name, and the icon opens a menu", () => {
    const html = connectionsHTML(view({ form: form({ id: "cu1", name: "Files", command: "npx" }) }));
    const icon = dom(html).querySelector<HTMLButtonElement>('.conn-who > [data-conn="icon-menu"][data-id="cu1"]')!;
    expect(icon.getAttribute("aria-haspopup")).toBe("menu");
    expect(icon.getAttribute("aria-label")).toBe("圖示");
    expect(icon.nextElementSibling!.querySelector("#conn-name")).not.toBeNull();
    expect(dom(connectionsHTML(view({ form: form({ id: "cu1", busy: true }) }))).querySelector<HTMLButtonElement>('[data-conn="icon-menu"]')!.disabled).toBe(true);
  });

  test("an icon of the server's own is drawn in the form and the list, and only an image is drawn", () => {
    const png = "data:image/png;base64,iVBORw0KGgo=";
    const own = { ...custom, name: "GitHub Lab", icon_image: png };
    const html = connectionsHTML(view({ groups: [notes, own], form: form({ id: "cu1", name: "GitHub Lab" }) }));
    expect(dom(html).querySelector('[data-conn="icon-menu"] img')!.getAttribute("src")).toBe(png);
    expect(connectedList({ groups: [notes, own] })).toContain(`src="${png}"`);
    const page = connectedList({ groups: [notes, { ...own, icon_image: "data:text/html;base64,PGI+" }] });
    expect(page).not.toContain("data:text/html");
  });

  test("an address and a header for the network type; the values of secrets are never printed", () => {
    const f = form({ id: "remote", type: "http", name: "Remote", url: "https://example.com/mcp", pairLines: "Authorization=" });
    const html = connectionsHTML(view({ form: f }));
    expect(html).toContain('id="conn-url"');
    expect(html).not.toContain('id="conn-command"');
    expect(html).toContain("Authorization");
    expect(html).toContain("標頭");
    expect(html).not.toContain("TOPSECRET");
    expect(html).toContain('id="conn-pairs"');
    expect(texts(dom(html), '[data-k="conn-type"]')).toEqual(["連到網址"]);
  });
});

describe("the rules for this dialog", () => {
  const slack: ConnectionGroup = { ...notes, id: "w1", name: "Slack", source: "composio", status: "error", error: "auth", accounts: [{ status: "EXPIRED" }, { status: "ACTIVE" }] };
  const more = {
    groups: [...GROUPS, slack],
    inventory: inventoryOf([app("ab12", "Notion"), app("cu1", "Files", { tools: 1 }), app("w1", "Slack", { state: "needs_sign_in", connected: false, tools: 0 })]),
  };
  const pages = (): string[] => [
    connectionsHTML(view()),
    connectionsHTML(view(more)),
    connectedList(more),
    groupPage("w1", more),
    connectionsHTML(view({ category: "documents" })),
    connectionsHTML(view({ catalog: [...CATALOG, ...many(8)] })),
    connectionsHTML(view({ search: "lin" })),
    connectionsHTML(view({ login: { target: "linear", name: "Linear" } })),
    connectionsHTML(view({ configured: false })),
    groupPage("ab12", { auditOpen: true }),
    groupPage("ab12", { toolsOpen: true }),
    groupPage("ab12", { groups: [{ ...notes, status: "error", error: "auth" }] }),
    appPage("linear", { loginError: { target: "linear", kind: "denied" } }),
    connectionsHTML(view({ form: form({ pairLines: "TOKEN=" }) })),
    appPage("notion"),
  ];

  test("everything that does something is a button or a switch with a shape, and every choice is a dropdown", () => {
    const all = pages().join("") + connectionsHTML(view({ keyOpen: true }));
    const acts = [...all.matchAll(/<(\w+)[^>]*data-conn="([\w-]+)"/g)].filter((m) => !(m[1] === "div" && ["open", "scrim"].includes(m[2]!))).map((m) => m[1]);
    expect(acts.length).toBeGreaterThan(30);
    expect(new Set(acts)).toEqual(new Set(["button"]));
    for (const tag of all.match(/<button[^>]*>/g)!) expect(tag).toMatch(/class="(btn[ "]|sel[ "]|tg|cs-have)/);
    expect(all).not.toMatch(/<a[ >]/);
    expect(all).not.toContain("<select");
    expect(all).not.toContain('type="radio"');
    expect(all).not.toContain("onclick");
  });

  test("the chips are real buttons that say whether they are chosen, not clickable text", () => {
    const chips = dom(connectionsHTML(view())).querySelectorAll('[data-cs-chips] button[data-conn="store-group"]');
    expect(chips).toHaveLength(1 + STORE_GROUPS.length);
    for (const chip of chips) expect(chip.getAttribute("aria-pressed")).toMatch(/^(true|false)$/);
  });

  test("the icon-only buttons (back, the menu of an app) are named in their label and tooltip", () => {
    for (const html of [groupPage("ab12"), groupPage("ab12", { toolsOpen: true }), appPage("linear")]) {
      const tags = html.match(/<button[^>]*class="btn icon[ "][^>]*>/g)!;
      expect(tags.length).toBeGreaterThan(0);
      for (const tag of tags) expect(tag).toMatch(/aria-label="[^"]+" title="[^"]+"/);
    }
  });

  test.each(["en", "ja"] as const)("is in one language at a time (%s)", (locale) => {
    setLocale(locale);
    const all = pages().join("");
    for (const zh of ["已安裝", "已連結", "商店", "加入", "中斷連線", "熱門", "只讀取", "會改動", "請在瀏覽器登入", "重新登入", "重新讀取工具", "最近的動作", "沒有符合", "技能", "尚未連結", "帳號", "為你推薦", "搜尋應用程式", "查看全部", "返回", "更多", "資訊"]) expect(all).not.toContain(zh);
    if (locale === "en") {
      expect(all).toContain(">Connected<");
      expect(all).toContain("2 connected");
      expect(all).toContain("Recommended for you");
      expect(all).toContain("Search apps");
      expect(all).toContain(">Connect<");
      expect(all).toContain("See all");
      expect(all).toContain("Sign in in your browser…");
      expect(all).toContain("2/3 tools on (2 write, 1 read)");
      expect(all).toContain("Tell Linear one");
      expect(all).toContain(">Try it<");
      expect(all).toContain(">Information<");
      expect(all).toContain(">Tools<");
      expect(all).not.toContain("Skills");
      expect(all).toContain("Not connected");
      expect(all).toContain("Account 1");
      expect(all).not.toMatch(CJK);
    } else {
      expect(all).toContain("接続済み");
      expect(all).toContain("ブラウザでログインしてください…");
      expect(all).toContain("Linearに一");
      expect(all).not.toContain("スキル");
      expect(all).toContain("未接続");
      expect(all).toContain("アカウント 1");
      expect(all).not.toMatch(/Installed|Popular|Sign in|Contains|Recent actions|Disconnect|Private skills|Not connected|Account|Recommended|Search apps|Information/);
      expect(all).not.toContain("跟");
    }
  });
});

describe("what the dialog does", () => {
  const host = { visible: () => true, redraw: vi.fn(), tryPrompt: vi.fn() };
  const button = (conn: string, extra: Record<string, string> = {}): Element =>
    ({ closest: () => ({ dataset: { conn, ...extra } }) }) as unknown as Element;
  const key = (k: string): KeyboardEvent => {
    const e = { key: k, target: null, defaultPrevented: false, preventDefault: vi.fn(() => void (e.defaultPrevented = true)) };
    return e as unknown as KeyboardEvent;
  };
  const input = (id: string, value: string): HTMLInputElement => ({ id, value }) as HTMLInputElement;
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
  const mounted = async (c: ReturnType<typeof createConnections>): Promise<{ document: Document; done: () => Promise<void> }> => {
    const browser = new Window();
    browser.document.body.innerHTML = connectionsHTML(c.view());
    vi.stubGlobal("document", browser.document);
    vi.stubGlobal("window", browser.window);
    vi.stubGlobal("innerWidth", 1120);
    vi.stubGlobal("innerHeight", 720);
    vi.stubGlobal("HTMLElement", browser.HTMLElement);
    return { document: browser.document as unknown as Document, done: async () => { vi.unstubAllGlobals(); await browser.happyDOM.abort(); } };
  };

  beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
    vi.mocked(toaster.info).mockReset();
    api.toolsetsList.mockResolvedValue({ groups: GROUPS });
    api.connectorsStatus.mockResolvedValue({ connectors: [], composio_configured: true, google_configured: false });
    api.connectorsCatalog.mockResolvedValue({ categories: [], items: CATALOG.map(s => ({ slug: s.id, name: s.name, description: s.summary["zh-TW"], logo: "", categories: [], needs: "sign_in", no_auth: false })) });
    api.connectorsCategories.mockResolvedValue({ items: [] });
    api.integrationsCatalog.mockResolvedValue({ services: CATALOG });
    api.integrationsAudit.mockResolvedValue({ entries: AUDIT });
    api.integrationsInventory.mockResolvedValue(INVENTORY);
    api.membersList.mockResolvedValue({ members: [{ id: 0, name: "拉斐爾" }, { id: 1, name: "Ada" }, { id: 2, name: "Ben" }], groups: [] });
    for (const name of ["integrationsRefresh", "integrationsSetEnabled", "integrationsSetToolEnabled"] as const) api[name].mockResolvedValue({});
    api.integrationsDisconnect.mockResolvedValue({ removed: true, revoked: true });
    api.integrationsConnectCancel.mockResolvedValue({ cancelled: true });
    host.redraw.mockReset();
    host.tryPrompt.mockReset();
  });

  test("reads the services, the store, the latest actions and the core's count, and starts on the one view", async () => {
    const c = createConnections(host);
    expect(c.view().groups).toBe("loading");
    expect(c.view().inventory).toBe("loading");
    await c.load();
    expect(c.view().groups).toEqual(GROUPS);
    expect((c.view().catalog as StoreService[]).map(s => s.id)).toEqual(CATALOG.map(s => s.id));
    expect(c.view().audit).toEqual(AUDIT);
    expect(c.view().inventory).toEqual(INVENTORY);
    expect(c.view()).toMatchObject({ screen: "apps", open: null, category: "", search: "", recommendedAll: false });
    expect("tab" in c.view() || "storePage" in c.view()).toBe(false);
  });

  test("the count is the core's: read with the services, unknown when it cannot be read, and read again by every change", async () => {
    api.integrationsInventory.mockRejectedValueOnce("down");
    const c = createConnections(host);
    await c.load();
    expect(c.view().inventory).toBe("failed");
    expect(c.view().groups).toEqual(GROUPS);
    await c.load();
    expect(c.view().inventory).toEqual(INVENTORY);
    api.integrationsInventory.mockResolvedValue(inventoryOf([app("cu1", "Files", { tools: 1 })]));
    c.followEvent({ type: "ConnectionsChanged" });
    await settle();
    expect((c.view().inventory as AppsInventory).count).toBe(1);
  });

  test("a connection that stopped redraws the open page at once, so its row asks to sign in again (R-ACCT-04)", async () => {
    const c = createConnections(host);
    await c.load(); await settle();
    api.integrationsInventory.mockResolvedValue(inventoryOf([app("cu1", "Files", { tools: 1 })]));
    c.followEvent({ type: "ConnectionLost", id: "composio:gmail", name: "Gmail" });
    await settle();
    expect((c.view().inventory as AppsInventory).count).toBe(1);
  });

  test("never reads a member's skills, and a change of a member's skills leaves the dialog alone", async () => {
    const c = createConnections(host);
    await c.load(); await settle();
    host.redraw.mockClear();
    c.followEvent({ type: "MembersChanged" });
    await settle();
    expect(api.membersSkillsList).not.toHaveBeenCalled();
    expect(api.membersSkillsImport).not.toHaveBeenCalled();
    expect(api.core.mock.calls.filter(([method]) => String(method).startsWith("members.skills"))).toHaveLength(0);
    expect(host.redraw).not.toHaveBeenCalled();
    expect("skills" in c.view() || "skill" in c.view()).toBe(false);
  });

  test("edits a custom server with blank existing secrets, tests without saving, then persists the draft", async () => {
    api.integrationsTest.mockResolvedValue({ ok: true, tools: ["list"] });
    api.integrationsUpdate.mockResolvedValue({ server: custom });
    const c = createConnections(host);
    await c.load();
    c.click(button("edit-server", { id: "cu1" }));
    expect(c.view().form).toMatchObject({ id: "cu1", pairLines: "API_KEY=", command: "npx" });
    c.input(input("conn-command", "uvx"));
    c.click(button("test-draft")); await settle();
    expect(api.integrationsTest).toHaveBeenCalledWith(expect.objectContaining({ id: "cu1", command: "uvx", env: [{ name: "API_KEY", value: "" }] }));
    expect(api.integrationsTest.mock.calls[0]![0]).not.toHaveProperty("result_size_limit");
    expect(api.integrationsUpdate).not.toHaveBeenCalled();
    expect(c.view().form).not.toBeNull();
    c.click(button("connect")); await settle();
    expect(api.integrationsUpdate).toHaveBeenCalledWith("cu1", expect.objectContaining({ command: "uvx" }));
    expect(api.integrationsUpdate.mock.calls[0]![1]).not.toHaveProperty("result_size_limit");
    expect(c.view().form).toBeNull();
    c.click(button("test-server", { id: "cu1" })); await settle();
    expect(api.integrationsTest).toHaveBeenLastCalledWith({ id: "cu1" });
  });

  test("a picture for a server's icon is framed as a face is before it is sent, the default comes back, and a server whose form is not open gets nothing", async () => {
    api.integrationsSetIcon.mockResolvedValue({ server: custom });
    framed.pickFramedPicture.mockReset();
    const c = createConnections(host);
    await c.load();
    c.click(button("edit-server", { id: "cu1" }));
    const page = await mounted(c);
    try {
      const pick = async (data: string, id = "cu1"): Promise<void> => {
        const picks = framed.pickFramedPicture.mock.calls.length, sent = api.integrationsSetIcon.mock.calls.length;
        c.click(button("icon-upload", { id }));
        expect(framed.pickFramedPicture.mock.calls.length).toBe(picks + 1);
        const [then, title] = framed.pickFramedPicture.mock.calls[picks]! as [(picture: { name: string; mime: string; data: string }) => Promise<void>, () => string];
        expect(title()).toBe("圖示");
        expect(api.integrationsSetIcon.mock.calls.length).toBe(sent);
        await then({ name: "avatar.png", mime: "image/webp", data });
      };
      const loads = api.toolsetsList.mock.calls.length;
      await pick("UklGRg==");
      await settle(); await settle();
      expect(api.integrationsSetIcon).toHaveBeenCalledWith("cu1", "UklGRg==");
      expect(api.toolsetsList.mock.calls.length).toBeGreaterThan(loads);
      expect(c.view().form).toMatchObject({ id: "cu1", busy: false, error: null });
      c.click(button("icon-clear", { id: "cu1" })); await settle(); await settle();
      expect(api.integrationsSetIcon).toHaveBeenLastCalledWith("cu1", null);
      const sent = api.integrationsSetIcon.mock.calls.length;
      await pick("UklGRh==", "cu9");
      await settle(); await settle();
      expect(api.integrationsSetIcon.mock.calls.length).toBe(sent);
    } finally { await page.done(); }
  });

  test("asking Raphael for a server's icon hands it the server's name", async () => {
    const askIcon = vi.fn();
    const c = createConnections({ ...host, askIcon });
    await c.load();
    c.click(button("edit-server", { id: "cu1" }));
    c.click(button("icon-ask", { id: "cu1" }));
    expect(askIcon).toHaveBeenCalledWith("Files");
    expect(api.integrationsSetIcon).not.toHaveBeenCalled();
  });

  test("with nothing connected yet it is still the one view: no chip, no list of the connected, and no switching away", async () => {
    api.toolsetsList.mockResolvedValue({ groups: [] });
    api.integrationsInventory.mockResolvedValue(inventoryOf([]));
    const c = createConnections(host);
    await c.load();
    expect(c.view().screen).toBe("apps");
    const d = dom(connectionsHTML(c.view()));
    expect(d.querySelector('[data-conn="connected"]')).toBeNull();
    expect(d.querySelector(".cs-apps")).not.toBeNull();
    c.click(button("connected"));
    expect(dom(connectionsHTML(c.view())).querySelector(".cs-connected")).toBeNull();
    await c.load();
    expect(c.view().screen).toBe("connected");
  });

  test("names each view for the way back and comes back from the name: the connected list, an app's page over it, and none for a gone app", async () => {
    const c = createConnections(host);
    await c.load(); await settle();
    expect(c.navView()).toBe("");
    c.click(button("connected"));
    expect(c.navView()).toBe("connected");
    c.click(button("open", { id: "ab12" }));
    expect(c.navView()).toBe("connected/group:ab12");
    c.showNavView("connected");
    expect(c.view()).toMatchObject({ screen: "connected", open: null });
    c.showNavView("connected/group:ab12");
    expect(c.view()).toMatchObject({ screen: "connected", open: { kind: "group", id: "ab12" } });
    c.showNavView("");
    expect(c.view()).toMatchObject({ screen: "apps", open: null });
    c.showNavView("group:gone");
    expect(c.view()).toMatchObject({ screen: "apps", open: null });
  });

  test("read in the background at launch it decides nothing about where the dialog opens, and leaving puts it back on the one view", async () => {
    let shown = false;
    const c = createConnections({ ...host, visible: () => shown });
    await c.load(); await settle();
    expect(c.view().screen).toBe("apps");
    expect(c.view().catalog).toEqual(CATALOG);
    shown = true;
    c.click(button("connected"));
    c.click(button("open", { id: "ab12" }));
    c.click(button("back"));
    c.click(button("store-group", { id: "finance" }));
    c.click(button("recommended-all"));
    expect(c.view()).toMatchObject({ screen: "connected", category: "finance", recommendedAll: true });
    c.reset();
    expect(c.view()).toMatchObject({ screen: "apps", open: null, category: "", search: "", recommendedAll: false, shown: 24 });
  });

  test("says the services cannot be had when the first read fails, and keeps the old ones when a later one does", async () => {
    api.toolsetsList.mockRejectedValueOnce("down");
    api.connectorsStatus.mockRejectedValueOnce("down");
    const c = createConnections(host);
    await c.load();
    expect(c.view().groups).toBe("failed");
    expect(c.view().catalog).toEqual(CATALOG);
    await c.load();
    api.toolsetsList.mockRejectedValueOnce("down");
    api.connectorsStatus.mockRejectedValueOnce("down");
    await c.load();
    expect(c.view().groups).toEqual(GROUPS);
    expect((c.view().catalog as StoreService[]).map(s => s.id)).toEqual(CATALOG.map(s => s.id));
  });

  test("a press on 「已連結」 in a row of the one view opens that app's page", async () => {
    const c = createConnections(host);
    await c.load();
    const state = dom(connectionsHTML(c.view())).querySelector(".cs-card .cs-state")!;
    expect(c.click(state)).toBe(true);
    expect(c.view().open).toMatchObject({ kind: "app" });
    expect(c.view().open!.id).toBe(state.closest(".cs-card")!.querySelector(".cs-main")!.getAttribute("data-id"));
  });

  test("a press on a connected row (its button, its mark, name or line, or the row itself) opens the app's page, and a press on the switch only turns the app off or on", async () => {
    const c = createConnections(host);
    await c.load();
    const row = dom(connectedList()).querySelector(".cs-linked")!;
    for (const selector of [".cs-main", ".cs-main .ds", ".cs-main .nm", ".cs-main .cs-tile"]) {
      c.click(button("connected"));
      expect(c.click(row.querySelector(selector)!), selector).toBe(true);
      expect(c.view().open, selector).toEqual({ kind: "group", id: "ab12" });
      c.click(button("back"));
      expect(c.view(), selector).toMatchObject({ open: null, screen: "connected" });
    }
    expect(c.click(row)).toBe(true);
    expect(c.view().open).toEqual({ kind: "group", id: "ab12" });
    c.click(button("back"));
    expect(c.click(row.querySelector('[role="switch"]')!)).toBe(true);
    expect(c.view().open).toBeNull();
    await settle();
    expect(api.integrationsSetEnabled).toHaveBeenCalledWith("ab12", false);
  });

  test("a reading that finds nothing new touches nothing, so a press that is on its way to a row is not lost, and one that finds something draws", async () => {
    const c = createConnections(host);
    await c.load();
    await settle();
    c.click(button("connected"));
    host.redraw.mockClear();
    api.toolsetsList.mockClear();
    c.followEvent({ type: "ConnectionsChanged" });
    await settle();
    expect(api.toolsetsList, "it did read").toHaveBeenCalledTimes(1);
    expect(host.redraw, "the page stands as it is").not.toHaveBeenCalled();
    c.click(button("open", { id: "ab12" }));
    host.redraw.mockClear();
    c.followEvent({ type: "ConnectionsChanged" });
    await settle();
    expect(host.redraw).not.toHaveBeenCalled();
    c.click(button("back")); c.click(button("back"));
    host.redraw.mockClear();
    c.followEvent({ type: "ConnectionsChanged" });
    await settle();
    expect(host.redraw).not.toHaveBeenCalled();
    api.integrationsInventory.mockResolvedValue(inventoryOf([app("cu1", "Files", { tools: 1 })]));
    c.followEvent({ type: "ConnectionsChanged" });
    await settle();
    expect(host.redraw).toHaveBeenCalledTimes(1);
  });

  test("the tools of an app that arrive after the owner stepped back to the list leave the list as it is, and draw on the page they belong to", async () => {
    const composio = { id: "composio:gmail", kind: "composio", name: "Gmail", description: "", logo: "", status: "ACTIVE", enabled: true, accounts: [{ id: "a1", status: "ACTIVE" }], enabled_tools: ["GMAIL_FETCH_EMAILS"], disabled_tools: [] };
    api.connectorsStatus.mockResolvedValue({ connectors: [composio], composio_configured: true, google_configured: false });
    let arrive: (value: { items: unknown[] }) => void = () => {};
    api.connectorsTools.mockImplementation(() => new Promise((resolve) => { arrive = resolve; }));
    const c = createConnections(host);
    await c.load();
    await settle();
    c.click(button("connected"));
    c.click(button("open", { id: "composio:gmail" }));
    c.click(button("back"));
    host.redraw.mockClear();
    arrive({ items: [{ slug: "GMAIL_FETCH_EMAILS", name: "搜尋郵件", description: "", kind: "read", enabled: true }] });
    await settle();
    expect(host.redraw, "the list the owner is on is not drawn again for tools it does not show").not.toHaveBeenCalled();
    api.connectorsTools.mockImplementation(() => Promise.resolve({ items: [{ slug: "GMAIL_FETCH_EMAILS", name: "搜尋郵件", description: "", kind: "read", enabled: true }, { slug: "GMAIL_CREATE_DRAFT", name: "撰寫草稿", description: "", kind: "write", enabled: true }] }));
    host.redraw.mockClear();
    c.click(button("open", { id: "composio:gmail" }));
    await settle();
    expect(host.redraw).toHaveBeenCalled();
    expect(dom(connectionsHTML(c.view())).querySelector(".cs-page .cs-tools")).not.toBeNull();
  });

  test("a switch that was turned draws again once it is done, even when the reading after it finds nothing else", async () => {
    const c = createConnections(host);
    await c.load();
    await settle();
    c.click(button("connected"));
    host.redraw.mockClear();
    c.click(button("enable", { id: "ab12" }));
    expect(c.view().busy.has("ab12")).toBe(true);
    await settle();
    expect(c.view().busy.size).toBe(0);
    expect(host.redraw.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(connectionsHTML(c.view())).not.toMatch(/data-id="ab12"[^>]*disabled/);
  });

  test("opens the list of the connected from the chip, opens a page from a row, and steps back one view at a time", async () => {
    const c = createConnections(host);
    await c.load();
    c.click(button("connected"));
    expect(c.view().screen).toBe("connected");
    c.click(button("open", { id: "ab12" }));
    expect(c.view().open).toEqual({ kind: "group", id: "ab12" });
    c.click(button("back"));
    expect(c.view()).toMatchObject({ open: null, screen: "connected" });
    c.click(button("back"));
    expect(c.view().screen).toBe("apps");
    host.redraw.mockClear();
    c.click(button("back"));
    expect(host.redraw).not.toHaveBeenCalled();
    c.click(button("open-store", { id: "linear" }));
    expect(c.view().open).toEqual({ kind: "app", id: "linear" });
    c.click(button("back"));
    expect(c.view()).toMatchObject({ open: null, screen: "apps" });
    expect(c.click(button("tab", { id: "store" }))).toBe(false);
    expect(c.click(button("manage", { id: "ab12" }))).toBe(false);
    c.click(button("open", { id: "nope" }));
    c.click(button("open-store", { id: "nope" }));
    expect(c.view().open).toBeNull();
  });

  test("a page whose app is gone closes when the services are read again", async () => {
    const c = createConnections(host);
    await c.load();
    c.click(button("open", { id: "ab12" }));
    api.toolsetsList.mockResolvedValue({ groups: [custom] });
    await c.load();
    expect(c.view().open).toBeNull();
    c.click(button("open-store", { id: "linear" }));
    api.integrationsCatalog.mockResolvedValue({ services: [CATALOG[0]!] });
    api.connectorsStatus.mockResolvedValue({ connectors: [], composio_configured: false, google_configured: false });
    await c.load();
    expect(c.view().open).toBeNull();
  });

  test("the page of a store app whose connection exists is the page of that connection", async () => {
    const c = createConnections(host);
    await c.load();
    c.click(button("open-store", { id: "notion" }));
    expect(c.view().open).toEqual({ kind: "app", id: "notion" });
    const d = dom(connectionsHTML(c.view()));
    expect(d.querySelector('[data-k="cs-dlg-enable"]')).not.toBeNull();
    expect(d.querySelector('[data-conn="join"]')).toBeNull();
    await settle();
    c.click(button("enable", { id: "ab12" })); await settle();
    expect(api.integrationsSetEnabled).toHaveBeenLastCalledWith("ab12", false);
  });

  test("an unchanged refresh of the managed catalog keeps what is drawn, while changed rows still redraw", async () => {
    const c = createConnections(host);
    await c.load();
    await settle();
    const catalog = c.view().composioCatalog;
    expect(api.connectorsCatalog).toHaveBeenCalledTimes(1);
    host.redraw.mockClear();
    c.click(button("retry-store"));
    await settle();
    expect(api.connectorsCatalog).toHaveBeenCalledTimes(2);
    expect(c.view().composioCatalog).toEqual(catalog);
    expect(host.redraw).not.toHaveBeenCalled();
    api.connectorsCatalog.mockResolvedValueOnce({ categories: [], items: [] });
    c.click(button("retry-store"));
    await settle();
    expect(c.view().composioCatalog).toEqual([]);
    expect(host.redraw).toHaveBeenCalledTimes(1);
    await c.load();
    expect(api.connectorsCatalog).toHaveBeenCalledTimes(3);
  });

  test("the app switch changes only the enabled flag and leaves all tool permissions intact", async () => {
    const c = createConnections(host); await c.load();
    c.click(button("enable", { id: "ab12" })); await settle();
    expect(api.integrationsSetEnabled).toHaveBeenLastCalledWith("ab12", false);
    api.toolsetsList.mockResolvedValueOnce({ groups: [{ ...notes, enabled: false }] }); await c.load();
    c.click(button("enable", { id: "ab12" })); await settle();
    expect(api.integrationsSetEnabled).toHaveBeenLastCalledWith("ab12", true);
    expect(api.integrationsSetToolsEnabled).not.toHaveBeenCalled();
    expect(api.integrationsSetToolEnabled).not.toHaveBeenCalled(); c.reset();
  });

  test("server kind switches use one bulk call, preserve the other kind, and never enable the app", async () => {
    api.integrationsSetToolsEnabled.mockResolvedValue({});
    const c = createConnections(host); await c.load();
    c.click(button("kind", { id: "ab12", kind: "write" })); await settle();
    expect(api.integrationsSetToolsEnabled).toHaveBeenLastCalledWith("ab12", ["create_page", "delete_page"], true);
    c.click(button("kind", { id: "ab12", kind: "read" })); await settle();
    expect(api.integrationsSetToolsEnabled).toHaveBeenLastCalledWith("ab12", ["search"], false);
    c.click(button("kind", { id: "ab12", kind: "unknown" })); await settle();
    expect(api.integrationsSetToolsEnabled).toHaveBeenCalledTimes(2);
    expect(api.integrationsSetToolEnabled).not.toHaveBeenCalled();
    expect(api.integrationsSetEnabled).not.toHaveBeenCalled(); c.reset();
  });

  test("allowing a held tool sends the version its card showed, and a tool that is not held sends nothing", async () => {
    api.integrationsApproveTool.mockResolvedValue({});
    api.toolsetsList.mockResolvedValue({ groups: [{ ...notes, held_count: 1, tools: [...notes.tools, HELD_TOOL] }, custom] });
    const c = createConnections(host); await c.load();
    c.click(button("approve", { id: "ab12", tool: "search", fingerprint: "f9" })); await settle();
    expect(api.integrationsApproveTool).not.toHaveBeenCalled();
    c.click(button("approve", { id: "ab12", tool: "count", fingerprint: "f1" })); await settle();
    expect(api.integrationsApproveTool).toHaveBeenCalledTimes(1);
    expect(api.integrationsApproveTool).toHaveBeenLastCalledWith("ab12", "count", "f1");
    c.reset();
  });

  test("the page unfolds its list of tools and folds it again, and unfolds the latest actions", async () => {
    const c = createConnections(host);
    await c.load();
    c.click(button("open", { id: "ab12" }));
    expect(c.view()).toMatchObject({ toolsOpen: false, auditOpen: false });
    c.click(button("tool-list"));
    expect(c.view().toolsOpen).toBe(true);
    c.click(button("tool-list"));
    expect(c.view().toolsOpen).toBe(false);
    c.click(button("tool-list"));
    c.click(button("audit"));
    expect(c.view().auditOpen).toBe(true);
    c.click(button("back"));
    c.click(button("open", { id: "ab12" }));
    expect(c.view()).toMatchObject({ open: { kind: "group", id: "ab12" }, toolsOpen: false, auditOpen: false });
  });

  test("Escape steps back one view at a time: the key's dialog, then the page, then the connected list, and once there is nothing it is the Settings'", async () => {
    const c = createConnections(host);
    await c.load();
    c.click(button("connected"));
    c.click(button("open", { id: "ab12" }));
    c.click(button("configure-composio"));
    expect(c.view().keyOpen).toBe(true);
    const first = key("Escape");
    expect(c.key(first)).toBe(true);
    expect(first.preventDefault).toHaveBeenCalled();
    expect(c.view()).toMatchObject({ keyOpen: false, open: { kind: "group", id: "ab12" }, screen: "connected" });
    expect(c.key(key("Escape"))).toBe(true);
    expect(c.view()).toMatchObject({ open: null, screen: "connected" });
    expect(c.key(key("Escape"))).toBe(true);
    expect(c.view().screen).toBe("apps");
    const last = key("Escape");
    expect(c.key(last)).toBe(false);
    expect(last.preventDefault).not.toHaveBeenCalled();
    c.click(button("open-store", { id: "linear" }));
    const handled = key("Escape");
    handled.preventDefault();
    expect(c.key(handled)).toBe(false);
    expect(c.view().open).not.toBeNull();
    expect(c.key(key("Escape"))).toBe(true);
    expect(c.view().open).toBeNull();
    expect(c.key(key("a"))).toBe(false);
  });

  test("the × of the key's dialog closes only that dialog, and leaves raw backdrop targets to shared gesture handling", async () => {
    const c = createConnections(host);
    await c.load();
    c.click(button("open", { id: "ab12" }));
    c.click(button("close"));
    expect(c.view().open).not.toBeNull();
    c.click(button("configure-composio"));
    const scrim: { dataset: { conn: string }; closest?: () => unknown } = { dataset: { conn: "scrim" } };
    scrim.closest = () => scrim;
    expect(c.click({ closest: () => scrim } as unknown as Element)).toBe(true);
    expect(c.view().keyOpen).toBe(true);
    expect(c.click(scrim as unknown as Element)).toBe(true);
    expect(c.view().keyOpen).toBe(true);
    c.click(button("close"));
    expect(c.view().keyOpen).toBe(false);
    expect(c.view().open).not.toBeNull();
  });

  test("the search filters what is under the bar without drawing the page again", async () => {
    const c = createConnections(host);
    await c.load();
    const { document, done } = await mounted(c);
    try {
      const search = document.querySelector("#conn-search");
      const shell = document.querySelector(".cs");
      host.redraw.mockClear();
      expect(c.input(input("conn-search", "linear"))).toBe(true);
      expect(c.view().search).toBe("linear");
      expect(texts(document, ".cs-card .nm")).toEqual(["Linear"]);
      expect(document.querySelector(".cs-body .cs-sec")).toBeNull();
      expect(document.querySelector('[data-cs-chips] [aria-pressed="true"]')).toBeNull();
      expect(host.redraw).not.toHaveBeenCalled();
      expect(document.querySelector("#conn-search")).toBe(search);
      expect(document.querySelector(".cs")).toBe(shell);
      c.input(input("conn-search", ""));
      expect(document.querySelectorAll(".cs-body > .cs-sec").length).toBeGreaterThan(1);
      expect(document.querySelector('[data-cs-chips] [aria-pressed="true"]')!.getAttribute("data-id")).toBe("");
    } finally { await done(); }
  });

  test("a chip clears the search and lists its category; a search ignores the chosen chip", async () => {
    const c = createConnections(host);
    await c.load();
    const { document, done } = await mounted(c);
    try {
      const field = document.querySelector<HTMLInputElement>("#conn-search")!;
      field.value = "linear";
      c.input(field);
      expect(texts(document, ".cs-card .nm")).toEqual(["Linear"]);
      host.redraw.mockClear();
      c.click(document.querySelector('[data-cs-chips] [data-id="documents"]') as unknown as Element);
      expect(c.view()).toMatchObject({ category: "documents", search: "" });
      expect(field.value).toBe("");
      expect(texts(document, ".cs-card .nm")).toEqual(["Notion", "Linear", "Canva", "Sentry"]);
      expect(document.querySelector('[data-cs-chips] [aria-pressed="true"]')!.getAttribute("data-id")).toBe("documents");
      field.value = "n8n";
      c.input(field);
      expect(texts(document, ".cs-card .nm")).toEqual(["n8n"]);
      expect(c.view().category).toBe("documents");
      c.click(document.querySelector('[data-cs-chips] [data-id=""]') as unknown as Element);
      expect(c.view()).toMatchObject({ category: "", search: "" });
      expect(document.querySelectorAll(".cs-body > .cs-sec").length).toBeGreaterThan(1);
      expect(host.redraw).not.toHaveBeenCalled();
    } finally { await done(); }
  });

  test("choosing a category redraws only the chips and the list: the page, the search box and the focus on the chip stay", async () => {
    const c = createConnections(host);
    await c.load();
    const { document, done } = await mounted(c);
    try {
      const shell = document.querySelector(".cs");
      const search = document.querySelector("#conn-search");
      const list = document.querySelector<HTMLElement>("[data-cs-scroll]")!;
      list.scrollTop = 120;
      const chip = document.querySelector<HTMLElement>('[data-cs-chips] [data-id="documents"]')!;
      chip.focus();
      host.redraw.mockClear();
      c.click(chip as unknown as Element);
      expect(host.redraw).not.toHaveBeenCalled();
      expect(document.querySelector(".cs")).toBe(shell);
      expect(document.querySelector("#conn-search")).toBe(search);
      const chosen = document.querySelector<HTMLElement>('[data-cs-chips] [data-id="documents"]')!;
      expect(chosen.getAttribute("aria-pressed")).toBe("true");
      expect(document.activeElement).toBe(chosen);
      expect(list.scrollTop).toBe(0);
      const html = document.querySelector("[data-cs-body]")!.innerHTML;
      c.click(chosen as unknown as Element);
      expect(document.querySelector("[data-cs-body]")!.innerHTML).toBe(html);
    } finally { await done(); }
  });

  test("更多 lists exactly the categories that are not in the row, and choosing one lists its apps", async () => {
    const c = createConnections(host);
    await c.load();
    const menu = c.menuFor("conn-more")!;
    expect(menu.choices.map((x) => x.value)).toEqual(STORE_GROUPS.slice(5));
    expect(menu.choices.map((x) => x.label)).toEqual(["銷售與客服", "財務", "設計與媒體", "其他"]);
    expect(menu.current).toBe("");
    menu.pick("sales");
    expect(c.view().category).toBe("sales");
    const after = c.menuFor("conn-more")!;
    expect(after.choices.map((x) => x.value)).toEqual(["marketing", "finance", "media", "other"]);
    expect(after.current).toBe("sales");
    const { document, done } = await mounted(c);
    try {
      const row = document.querySelector<HTMLElement>("[data-cs-chips]")!;
      Object.defineProperty(row, "clientWidth", { get: () => 650, configurable: true });
      Object.defineProperty(row, "scrollWidth", { get: () => [...row.children].filter((el) => !(el as HTMLElement).hidden).length * 100, configurable: true });
      c.painted();
      const hidden = [...row.querySelectorAll<HTMLElement>('[data-conn="store-group"]')].filter((chip) => chip.hidden).map((chip) => chip.dataset.id);
      expect(hidden.length).toBeGreaterThan(4);
      expect(c.menuFor("conn-more")!.choices.map((x) => x.value)).toEqual(hidden);
      expect(row.querySelector<HTMLElement>('[data-conn="store-group"][data-id="sales"]')!.hidden).toBe(false);
    } finally { await done(); }
    expect(c.menuFor("nothing")).toBeNull();
  });

  test("a long list draws its next rows when the end comes near, and not before", async () => {
    api.integrationsCatalog.mockResolvedValue({ services: [...CATALOG, ...many(100)] });
    const c = createConnections(host);
    await c.load();
    const { document, done } = await mounted(c);
    try {
      c.click(document.querySelector('[data-cs-chips] [data-id="documents"]') as unknown as Element);
      const scroll = document.querySelector<HTMLElement>("[data-cs-scroll]")!;
      const cards = (): number => document.querySelectorAll(".cs-body > .cs-grid > .cs-card").length;
      const place = (top: number): void => {
        Object.defineProperty(scroll, "scrollHeight", { get: () => 5000, configurable: true });
        Object.defineProperty(scroll, "clientHeight", { get: () => 600, configurable: true });
        Object.defineProperty(scroll, "scrollTop", { get: () => top, set: () => undefined, configurable: true });
      };
      expect(cards()).toBe(24);
      expect(c.view().shown).toBe(24);
      place(1000); c.scrolled(scroll);
      expect(cards()).toBe(24);
      place(4300); c.scrolled(scroll);
      expect(cards()).toBe(48);
      expect(texts(document, ".cs-body > .cs-grid > .cs-card .nm").slice(22, 26)).toEqual(texts(dom(bodyHTML(view({ catalog: [...CATALOG, ...many(100)], category: "documents", shown: 200 }))), ".cs-card .nm").slice(22, 26));
      place(4300); c.scrolled(scroll);
      expect(cards()).toBe(72);
      place(4300); c.scrolled(scroll);
      expect(cards()).toBe(96);
      place(4300); c.scrolled(scroll);
      expect(cards()).toBe(104);
      place(4300); c.scrolled(scroll);
      expect(cards()).toBe(104);
      c.scrolled(document.body as unknown as Element);
      expect(cards()).toBe(104);
    } finally { await done(); }
  });

  test("a page being open or the connected list being shown keep a scroll from drawing rows", async () => {
    api.integrationsCatalog.mockResolvedValue({ services: [...CATALOG, ...many(100)] });
    const c = createConnections(host);
    await c.load();
    c.click(button("store-group", { id: "documents" }));
    const grid = new Window();
    grid.document.body.innerHTML = '<div data-cs-scroll><div data-cs-body><div class="cs-grid"></div></div></div>';
    try {
      const scroll = grid.document.querySelector("[data-cs-scroll]") as unknown as HTMLElement;
      Object.defineProperty(scroll, "scrollHeight", { get: () => 5000, configurable: true });
      Object.defineProperty(scroll, "clientHeight", { get: () => 600, configurable: true });
      Object.defineProperty(scroll, "scrollTop", { get: () => 4300, configurable: true });
      vi.stubGlobal("document", grid.document);
      vi.stubGlobal("HTMLElement", grid.HTMLElement);
      c.click(button("open", { id: "ab12" }));
      c.scrolled(scroll);
      c.click(button("back"));
      c.click(button("connected"));
      c.scrolled(scroll);
      expect(grid.document.querySelectorAll(".cs-card")).toHaveLength(0);
      expect(c.view().shown).toBe(24);
      c.click(button("back"));
      c.scrolled(scroll);
      expect(grid.document.querySelectorAll(".cs-card")).toHaveLength(24);
      expect(c.view().shown).toBe(48);
    } finally { vi.unstubAllGlobals(); await grid.happyDOM.abort(); }
  });

  test("連結 on n8n, or on an app that needs a developer app, leaves for the conversation with what was typed", async () => {
    api.integrationsCatalog.mockResolvedValue({ services: [...CATALOG, service("acme", "Acme", { needs: "own_app" })] });
    const c = createConnections(host);
    await c.load();
    c.click(button("join", { id: "n8n" }));
    expect(host.tryPrompt).toHaveBeenLastCalledWith("幫我連接 n8n");
    expect(c.view().form).toBeNull();
    c.click(button("join", { id: "acme" }));
    expect(host.tryPrompt).toHaveBeenLastCalledWith("幫我連接 Acme");
    expect(api.integrationsConnect).not.toHaveBeenCalled();
    expect(api.connectorsConnect).not.toHaveBeenCalled();
  });

  test("連結 on an app that asks for a key hands it to Raphael with its slug, and signing it in again does too, a sign-in stays one click", async () => {
    api.integrationsCatalog.mockResolvedValue({ services: [...CATALOG, service("acme", "Acme", { needs: "key" }), service("linear", "Linear", { needs: "sign_in" })] });
    api.toolsetsList.mockResolvedValue({ groups: [{ ...notes, id: "ac01", name: "Acme", catalog_id: "acme", status: "error", error: "auth" }] });
    api.integrationsConnect.mockResolvedValue({ connected: true, server: { id: "li01" } });
    const askConnect = vi.fn();
    const c = createConnections({ ...host, askConnect });
    await c.load();
    c.click(button("join", { id: "acme" }));
    expect(askConnect).toHaveBeenLastCalledWith("acme", "Acme");
    c.click(button("join", { id: "google" }));
    expect(askConnect).toHaveBeenLastCalledWith("google", "Google（私人連接）");
    c.click(button("relogin", { id: "ac01" }));
    expect(askConnect).toHaveBeenLastCalledWith("acme", "Acme");
    expect(askConnect).toHaveBeenCalledTimes(3);
    expect(api.connectorsConnect).not.toHaveBeenCalled();
    expect(api.integrationsConnect).not.toHaveBeenCalled();
    expect(host.tryPrompt).not.toHaveBeenCalled();
    expect(c.view().form).toBeNull();
    c.click(button("join", { id: "linear" }));
    await settle();
    expect(api.integrationsConnect).toHaveBeenCalledWith({ catalog_id: "linear" });
    expect(askConnect).toHaveBeenCalledTimes(3);
  });

  test("the view offers the owner's own Google, and its 連結 leaves for the conversation where the card walks the steps", async () => {
    const c = createConnections(host);
    await c.load();
    const entry = ownGoogleEntry(null);
    expect(entry).toMatchObject({ id: "google", name: "Google（私人連接）", icon: "google", server_id: null });
    expect(entry.about["zh-TW"]).toContain("不經過 Composio");
    expect(namesIn(connectionsHTML(c.view()))).toContain("Google（私人連接）");
    c.click(button("join", { id: "google" }));
    expect(host.tryPrompt).toHaveBeenLastCalledWith("幫我連接我自己的 Google 帳號");
    expect(c.view().form).toBeNull();
    expect(api.connectorsConnect).not.toHaveBeenCalled();
    expect(api.connectorsGoogleConnect).not.toHaveBeenCalled();
    expect(ownGoogleEntry("google").server_id).toBe("google");
  });

  test("a new key saved over the saved one reads the connections and the catalog again", async () => {
    const c = createConnections(host);
    await c.load();
    await settle();
    expect(api.connectorsCatalog).toHaveBeenCalledTimes(1);
    c.click(button("configure-composio"));
    expect(c.view().keyOpen).toBe(true);
    const { document, done } = await mounted(c);
    try {
      document.querySelector<HTMLInputElement>("#conn-key")!.value = " comp_new ";
      api.connectorsSetKey.mockResolvedValueOnce({ configured: true });
      api.connectorsCatalog.mockResolvedValue({ categories: [], items: [{ slug: "zapapp", name: "Zapapp", description: "", logo: "", categories: [], needs: "sign_in", no_auth: false }] });
      const reads = api.connectorsStatus.mock.calls.length;
      c.click(button("save-key"));
      await settle(); await settle();
      expect(api.connectorsSetKey).toHaveBeenCalledWith("comp_new");
      expect(document.querySelector<HTMLInputElement>("#conn-key")!.value).toBe("");
      expect(api.connectorsStatus.mock.calls.length).toBeGreaterThan(reads);
      expect(api.connectorsCatalog).toHaveBeenCalledTimes(2);
      expect(c.view().keyOpen).toBe(false);
      expect((c.view().composioCatalog as StoreService[]).map(s => s.id)).toEqual(["zapapp"]);
    } finally { await done(); }
  });

  test("a Composio key that is refused stays in its field, to be checked with the eye and fixed", async () => {
    const c = createConnections(host);
    await c.load();
    await settle();
    c.click(button("configure-composio"));
    const { document, done } = await mounted(c);
    try {
      document.querySelector<HTMLInputElement>("#conn-key")!.value = "comp_refused";
      api.connectorsSetKey.mockRejectedValueOnce(new Error("auth"));
      c.click(button("save-key"));
      await settle(); await settle();
      expect(c.view().keyOpen).toBe(true);
      expect(c.view().keyError).toBe("auth");
      expect(document.querySelector<HTMLInputElement>("#conn-key")!.value).toBe("comp_refused");
      expect(document.querySelector("#conn-key")!.parentElement!.querySelector("[data-reveal]")).not.toBeNull();
    } finally { await done(); }
  });

  test("a read of the catalog still on its way when a new key is saved is of the old key, and the new key's catalog is read", async () => {
    let oldCatalog!: (value: unknown) => void;
    api.connectorsCatalog.mockReturnValueOnce(new Promise((resolve) => { oldCatalog = resolve; }));
    const c = createConnections(host);
    void c.load();
    await settle(); await settle();
    expect(api.connectorsCatalog).toHaveBeenCalledTimes(1);
    c.click(button("configure-composio"));
    const { document, done } = await mounted(c);
    try {
      document.querySelector<HTMLInputElement>("#conn-key")!.value = "comp_new";
      api.connectorsSetKey.mockResolvedValueOnce({ configured: true });
      api.connectorsCatalog.mockResolvedValue({ categories: [], items: [{ slug: "zapapp", name: "Zapapp", description: "", logo: "", categories: [], needs: "sign_in", no_auth: false }] });
      let status!: (value: unknown) => void;
      api.connectorsStatus.mockReturnValueOnce(new Promise((resolve) => { status = resolve; }));
      c.click(button("save-key"));
      await settle();
      oldCatalog({ categories: [], items: [{ slug: "oldapp", name: "Oldapp", description: "", logo: "", categories: [], needs: "sign_in", no_auth: false }] });
      await settle();
      status({ connectors: [], composio_configured: true, google_configured: false });
      await settle(); await settle();
      expect(api.connectorsCatalog).toHaveBeenCalledTimes(2);
      expect((c.view().composioCatalog as StoreService[]).map(s => s.id)).toEqual(["zapapp"]);
    } finally { await done(); }
  });

  test("a key saved after the dialog was closed and opened again is written after the one still being checked", async () => {
    const c = createConnections(host);
    await c.load();
    await settle();
    c.click(button("configure-composio"));
    const { document, done } = await mounted(c);
    try {
      const field = document.querySelector<HTMLInputElement>("#conn-key")!;
      let first!: (value: unknown) => void;
      api.connectorsSetKey.mockReturnValueOnce(new Promise((resolve) => { first = resolve; })).mockResolvedValueOnce({ configured: true });
      field.value = "comp_first";
      c.click(button("save-key"));
      await settle();
      c.click(button("close"));
      c.click(button("configure-composio"));
      field.value = "comp_second";
      c.click(button("save-key"));
      await settle();
      expect(api.connectorsSetKey.mock.calls.map(call => call[0])).toEqual(["comp_first"]);
      first({ configured: true });
      await settle(); await settle(); await settle();
      expect(api.connectorsSetKey.mock.calls.map(call => call[0])).toEqual(["comp_first", "comp_second"]);
    } finally { await done(); }
  });

  test("a key replaced in the vault, with the connections unread, still takes the Composio apps off the page and reads the catalog again", async () => {
    const gmail = { id: "composio:gmail", kind: "composio", name: "Gmail", description: "", logo: "", status: "ACTIVE", enabled: true, accounts: [{ id: "a1", status: "ACTIVE" }], enabled_tools: [], disabled_tools: [] };
    api.connectorsStatus.mockResolvedValue({ connectors: [gmail], composio_configured: true, google_configured: false });
    const c = createConnections(host);
    await c.load();
    await settle();
    expect(c.view().composioApps).toBe(true);
    expect(api.connectorsCatalog).toHaveBeenCalledTimes(1);
    api.toolsetsList.mockRejectedValue(new Error("network"));
    api.connectorsStatus.mockResolvedValue({ connectors: [], composio_configured: true, google_configured: false });
    await c.keyReplaced();
    await settle();
    const groups = c.view().groups;
    expect(Array.isArray(groups) && groups.some(g => g.source === "composio")).toBe(false);
    expect(c.view().composioApps).toBe(false);
    expect(api.connectorsCatalog).toHaveBeenCalledTimes(2);
    api.connectorsStatus.mockResolvedValue({ connectors: [], composio_configured: false, google_configured: false });
    await c.keyReplaced();
    expect(c.view().configured).toBe(false);
  });

  test("a new key saved while its dialog was closed still takes the old apps off the page, and the same key again keeps them", async () => {
    const gmail = { id: "composio:gmail", kind: "composio", name: "Gmail", description: "", logo: "", status: "ACTIVE", enabled: true, accounts: [{ id: "a1", status: "ACTIVE" }], enabled_tools: [], disabled_tools: [] };
    const hasGmail = (c: ReturnType<typeof createConnections>): boolean => { const g = c.view().groups; return Array.isArray(g) && g.some(x => x.id === "composio:gmail"); };
    api.connectorsStatus.mockResolvedValue({ connectors: [gmail], composio_configured: true, google_configured: false });
    const c = createConnections(host);
    await c.load();
    await settle();
    expect(hasGmail(c)).toBe(true);
    api.toolsetsList.mockRejectedValue(new Error("network"));
    c.click(button("configure-composio"));
    const { document, done } = await mounted(c);
    try {
      const field = document.querySelector<HTMLInputElement>("#conn-key")!;
      field.value = "comp_same";
      api.connectorsSetKey.mockResolvedValueOnce({ configured: true });
      c.click(button("save-key"));
      await settle(); await settle(); await settle();
      expect(hasGmail(c)).toBe(true);
      c.click(button("configure-composio"));
      field.value = "comp_other";
      let answer!: (value: unknown) => void;
      api.connectorsSetKey.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
      c.click(button("save-key"));
      await settle();
      c.click(button("close"));
      api.connectorsStatus.mockResolvedValue({ connectors: [], composio_configured: true, google_configured: false });
      answer({ configured: true });
      await settle(); await settle(); await settle();
      expect(hasGmail(c)).toBe(false);
      expect(c.view().keyOpen).toBe(false);
    } finally { await done(); }
  });

  test("a new key whose connections cannot be read again still takes the old apps off the page", async () => {
    const gmail = { id: "composio:gmail", kind: "composio", name: "Gmail", description: "", logo: "", status: "ACTIVE", enabled: true, accounts: [{ id: "a1", status: "ACTIVE" }], enabled_tools: [], disabled_tools: [] };
    api.connectorsStatus.mockResolvedValue({ connectors: [gmail], composio_configured: true, google_configured: false });
    const c = createConnections(host);
    await c.load();
    await settle();
    c.click(button("configure-composio"));
    const { document, done } = await mounted(c);
    try {
      document.querySelector<HTMLInputElement>("#conn-key")!.value = "comp_new";
      api.connectorsSetKey.mockResolvedValueOnce({ configured: true });
      api.connectorsStatus.mockRejectedValue(new Error("network"));
      c.click(button("save-key"));
      await settle(); await settle(); await settle();
      const groups = c.view().groups;
      expect(Array.isArray(groups) && groups.some(g => g.id === "composio:gmail")).toBe(false);
      expect(c.view().composioApps).toBe(false);
    } finally { await done(); }
  });

  test("an app that is already connected is not joined again", async () => {
    const c = createConnections(host);
    await c.load();
    c.click(button("join", { id: "notion" }));
    expect(api.integrationsConnect).not.toHaveBeenCalled();
    expect(host.tryPrompt).not.toHaveBeenCalled();
    expect(c.view().login).toBeNull();
  });

  test("signs in from the visible app card without a success toast", async () => {
    let finish!: (value: { connected: boolean; error?: string }) => void;
    api.integrationsConnect.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const c = createConnections(host);
    await c.load();
    c.click(button("join", { id: "linear" }));
    expect(api.integrationsConnect).toHaveBeenCalledWith({ catalog_id: "linear" });
    expect(c.view().login).toEqual({ target: "linear", name: "Linear" });
    c.click(button("join", { id: "linear" }));
    expect(api.integrationsConnect).toHaveBeenCalledTimes(1);
    finish({ connected: true }); await settle();
    expect(c.view().login).toBeNull();
    expect(toaster.info).not.toHaveBeenCalled();
    expect(c.view().screen).toBe("apps");
  });

  test("after a sign-in from an app's page the page stays open and shows the connected state", async () => {
    api.integrationsConnect.mockResolvedValue({ connected: true });
    const c = createConnections(host);
    await c.load();
    c.click(button("open-store", { id: "linear" }));
    expect(dom(connectionsHTML(c.view())).querySelector(".cs-join .cs-connect")).not.toBeNull();
    const linear: ConnectionGroup = { ...notes, id: "li1", name: "Linear", catalog_id: "linear" };
    api.toolsetsList.mockResolvedValue({ groups: [...GROUPS, linear] });
    api.integrationsCatalog.mockResolvedValue({ services: CATALOG.map((s) => (s.id === "linear" ? { ...s, server_id: "li1" } : s)) });
    api.integrationsInventory.mockResolvedValue(inventoryOf([app("ab12", "Notion"), app("cu1", "Files"), app("li1", "Linear")]));
    c.click(button("join", { id: "linear" }));
    await settle();
    expect(c.view().open).toEqual({ kind: "app", id: "linear" });
    expect(c.view().dialogNotice).toBeNull();
    expect(toaster.info).not.toHaveBeenCalled();
    const d = dom(connectionsHTML(c.view()));
    expect(d.querySelector(".cs-join .cs-state")).not.toBeNull();
    expect(d.querySelector(".cs-join [role=switch]")).not.toBeNull();
    expect(d.querySelector(".cs-join .cs-connect")).toBeNull();
    expect(d.querySelector("[data-cs-notice]")).toBeNull();
  });

  test("a login that fails says why on the app's page, with no toast; from a row it is a toast, and a cancelled one says nothing", async () => {
    const c = createConnections(host);
    await c.load();
    api.integrationsConnect.mockResolvedValueOnce({ connected: false, error: "denied" });
    c.click(button("open-store", { id: "linear" }));
    c.click(button("join", { id: "linear" }));
    await settle();
    expect(c.view().loginError).toEqual({ target: "linear", kind: "denied" });
    expect(c.view().login).toBeNull();
    expect(toaster.info).not.toHaveBeenCalled();
    expect(connectionsHTML(c.view())).toContain("你在瀏覽器上拒絕了，所以沒有加入。");
    api.integrationsConnect.mockRejectedValueOnce(new Error("boom"));
    c.click(button("join", { id: "linear" }));
    expect(c.view().loginError).toBeNull();
    await settle();
    expect(c.view().loginError).toEqual({ target: "linear", kind: "error" });
    c.click(button("back"));
    api.integrationsConnect.mockResolvedValueOnce({ connected: false, error: "network" });
    c.click(button("join", { id: "sentry" }));
    await settle();
    expect(lastToast()).toBe(t("plugins.connectFailed"));
    vi.mocked(toaster.info).mockClear();
    api.integrationsConnect.mockResolvedValueOnce({ connected: false, error: "timeout" });
    c.click(button("join", { id: "sentry" }));
    await settle();
    expect(toaster.info).not.toHaveBeenCalled();
    api.integrationsConnect.mockResolvedValueOnce({ connected: false, error: "cancelled" });
    c.click(button("join", { id: "sentry" }));
    await settle();
    expect(toaster.info).not.toHaveBeenCalled();
    expect(c.view().loginError).toBeNull();
  });

  test("cancels a login that is under way, from the row or from the page", async () => {
    api.integrationsConnect.mockReturnValue(new Promise(() => undefined));
    const c = createConnections(host);
    await c.load();
    c.click(button("cancel-login"));
    expect(api.integrationsConnectCancel).toHaveBeenCalledTimes(1);
    c.click(button("join", { id: "linear" }));
    expect(dom(connectionsHTML(c.view())).querySelector('.cs-card [data-conn="cancel-login"]')).not.toBeNull();
    c.click(button("open-store", { id: "linear" }));
    expect(dom(connectionsHTML(c.view())).querySelector('.cs-join [data-conn="cancel-login"]')).not.toBeNull();
    c.click(button("cancel-login"));
    expect(api.integrationsConnectCancel).toHaveBeenCalledTimes(2);
    api.integrationsConnectCancel.mockRejectedValueOnce(new Error("gone"));
    c.click(button("cancel-login")); await settle();
    expect(c.view().dialogNotice?.kind).toBe("err");
    c.reset();
  });

  test("one sign-in waits at a time and holds nothing back: connecting another app ends it first, and a cancelled one says nothing", async () => {
    let finishFirst: (value: { connected: boolean; error?: string }) => void = () => undefined;
    api.integrationsConnect.mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }));
    api.integrationsConnectCancel.mockImplementation(async () => { finishFirst({ connected: false, error: "cancelled" }); return { cancelled: true }; });
    api.integrationsConnect.mockReturnValueOnce(new Promise(() => undefined));
    const c = createConnections(host);
    await c.load();
    c.click(button("join", { id: "linear" }));
    expect(c.view().login).toEqual({ target: "linear", name: "Linear" });
    expect(dom(connectionsHTML(c.view())).querySelector<HTMLButtonElement>('[data-conn="join"][data-id="sentry"]')!.disabled).toBe(false);
    c.click(button("join", { id: "sentry" }));
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(api.integrationsConnectCancel).toHaveBeenCalledTimes(1);
    expect(api.integrationsConnect).toHaveBeenCalledTimes(2);
    expect(c.view().login).toEqual({ target: "sentry", name: "Sentry" });
    expect(c.view().loginError).toBeNull();
    expect(toaster.info).not.toHaveBeenCalled();
    c.click(button("join", { id: "sentry" }));
    await settle();
    expect(api.integrationsConnect).toHaveBeenCalledTimes(2);
    c.reset();
  });

  test("a sign-in that cannot be ended starts nothing on top of it", async () => {
    api.integrationsConnect.mockReturnValue(new Promise(() => undefined));
    api.integrationsConnectCancel.mockRejectedValueOnce(new Error("gone"));
    const c = createConnections(host);
    await c.load();
    c.click(button("join", { id: "linear" }));
    c.click(button("join", { id: "sentry" }));
    await settle();
    expect(api.integrationsConnect).toHaveBeenCalledTimes(1);
    expect(c.view().login?.target).toBe("linear");
    c.reset();
  });

  describe("the accounts of an app (R-ACCT-01)", () => {
    const gmail = (accounts: NonNullable<ConnectionGroup["accounts"]>) => ({
      id: "composio:gmail", kind: "composio", name: "Gmail", description: "", logo: "", status: accounts.some((a) => a.status === "ACTIVE") ? "ACTIVE" : "INITIATED", enabled: true,
      accounts, enabled_tools: [], disabled_tools: [],
    });
    const openGmail = async (accounts: NonNullable<ConnectionGroup["accounts"]>) => {
      api.connectorsStatus.mockResolvedValue({ connectors: [gmail(accounts)], composio_configured: true, google_configured: false });
      api.connectorsRemoveAccount.mockResolvedValue({ connector: gmail([]) });
      api.connectorsDisconnect.mockResolvedValue({ disconnected: true });
      vi.mocked(confirmDelete).mockClear();
      const c = createConnections(host);
      await c.load();
      c.click(button("open", { id: "composio:gmail" }));
      return c;
    };
    const TWO = [{ id: "a1", status: "ACTIVE", label: "Work" }, { id: "a2", status: "ACTIVE", label: "Me" }, { id: "a3", status: "INITIATED" }];

    test("two Gmail addresses have separate rows and removal targets only the selected account", async () => {
      const work = { id: "a1", status: "ACTIVE", display_name: "work@example.test" };
      const home = { id: "a2", status: "ACTIVE", display_name: "home@example.test" };
      const c = await openGmail([work, home]);
      try {
        const d = dom(connectionsHTML(c.view()));
        expect(texts(d, ".cs-acct .nm")).toEqual(["Gmail · work@example.test", "Gmail · home@example.test"]);
        const menus = [...d.querySelectorAll<HTMLElement>('.cs-acct [data-conn="account-menu"]')];
        expect(menus.map(row => row.dataset.account)).toEqual(["a1", "a2"]);
        api.connectorsStatus.mockResolvedValue({ connectors: [gmail([home])], composio_configured: true, google_configured: false });
        c.click(button("account-remove", { id: "composio:gmail", account: menus[0]?.dataset.account ?? "" }));
        await settle();
        expect(confirmDelete).toHaveBeenCalledWith("work@example.test", expect.anything());
        expect(api.connectorsRemoveAccount).toHaveBeenCalledWith("composio:gmail", "a1");
        expect(api.connectorsDisconnect).not.toHaveBeenCalled();
        expect(texts(dom(connectionsHTML(c.view())), ".cs-acct .nm")).toEqual(["Gmail · home@example.test"]);
      } finally { c.reset(); }
    });

    test("accounts with no address and no name say when each was made, and the newest says so (R-ACCT-04)", async () => {
      const first = { id: "a1", status: "ACTIVE", created_at: Date.UTC(2026, 9, 20, 6, 0) / 1000 };
      const second = { id: "a2", status: "ACTIVE", created_at: Date.UTC(2026, 9, 21, 6, 0) / 1000, newest: true };
      const c = await openGmail([first, second]);
      try {
        const names = texts(dom(connectionsHTML(c.view())), ".cs-acct .nm");
        expect(names).toEqual([`帳號 1 · ${formatShortDateTime(first.created_at * 1000)}`, `帳號 2 · ${formatShortDateTime(second.created_at * 1000)} · 最新`]);
      } finally { c.reset(); }
      const one = await openGmail([{ id: "a1", status: "ACTIVE", created_at: first.created_at }, { id: "a2", status: "ACTIVE", label: "Me", created_at: second.created_at, newest: true }]);
      try { expect(texts(dom(connectionsHTML(one.view())), ".cs-acct .nm")[1]).toBe("Me"); } finally { one.reset(); }
      const alone = await openGmail([{ id: "a1", status: "ACTIVE", created_at: first.created_at }]);
      try { expect(texts(dom(connectionsHTML(alone.view())), ".cs-acct .nm")).toEqual(["帳號 1"]); } finally { alone.reset(); }
    });

    test("the page reads Composio's accounts after it draws, and draws again only when one was removed elsewhere", async () => {
      let held = [{ id: "a1", status: "ACTIVE", label: "Old" }, { id: "a2", status: "ACTIVE", label: "New" }];
      api.connectorsStatus.mockReset();
      api.connectorsStatus.mockImplementation(async (accounts?: boolean) => {
        if (accounts === true) held = held.slice(-1);
        return { connectors: [gmail(held)], composio_configured: true, google_configured: false };
      });
      const c = createConnections(host);
      await c.load();
      await settle();
      try {
        expect(api.connectorsStatus.mock.calls.map(call => call[0] === true)).toEqual([false, true, false, true]);
        c.click(button("open", { id: "composio:gmail" }));
        expect(texts(dom(connectionsHTML(c.view())), ".cs-acct .nm")).toEqual(["New"]);
      } finally { c.reset(); }
      api.connectorsStatus.mockClear();
      const quiet = createConnections(host);
      await quiet.load();
      await settle();
      try { expect(api.connectorsStatus.mock.calls.map(call => call[0] === true)).toEqual([false, true]); } finally { quiet.reset(); }
    });

    test("every row is a name, a status in a badge and a ⋯; the 帳號名稱 button is gone", async () => {
      const c = await openGmail(TWO);
      const d = dom(connectionsHTML(c.view()));
      expect(texts(d, ".cs-acct .nm")).toEqual(["Work", "Me", "帳號 3"]);
      expect(texts(d, ".cs-acct .cs-badge")).toEqual(["已連結", "已連結", "等待登入"]);
      expect([...d.querySelectorAll(".cs-acct")].map((row) => row.firstElementChild!.className)).toEqual(["nm", "nm", "nm"]);
      expect(d.querySelector(".cs-accts")!.lastElementChild!.matches('.btn.cs-acct-add[data-conn="add-account"]')).toBe(true);
      expect(d.querySelectorAll('.cs-acct [data-conn="account-menu"]')).toHaveLength(3);
      expect(d.querySelector('.cs-acct [data-conn="account-label"]')).toBeNull();
      expect(d.body.textContent).not.toContain("帳號名稱");
      expect(d.querySelector('.cs-accts [data-conn="add-account"]')).not.toBeNull();
      c.reset();
    });

    test("the menu has 重新命名 and then 移除, and renaming is what the 帳號名稱 button did", async () => {
      const c = await openGmail(TWO);
      const { document, done } = await mounted(c);
      try {
        const more = document.querySelector<HTMLElement>('.cs-acct [data-conn="account-menu"][data-account="a2"]')!;
        expect(more.getAttribute("aria-label")).toBe("更多動作");
        c.click(more);
        const items = Array.from(document.querySelectorAll<HTMLElement>('#app-popover [role="menuitem"]'));
        expect(items.map((item) => item.textContent)).toEqual(["重新命名", "移除"]);
        expect(items.map((item) => item.classList.contains("danger"))).toEqual([false, true]);
        expect(items.map((item) => item.dataset.conn)).toEqual(["account-label", "account-remove"]);
        expect(items.every((item) => item.dataset.account === "a2" && item.dataset.id === "composio:gmail")).toBe(true);
      } finally { await done(); }
    });

    test("a row that stopped working has 重新登入 first, which signs in again in its place and asks no new name (R-ACCT-04)", async () => {
      const c = await openGmail([{ id: "a1", status: "ACTIVE", label: "Work" }, { id: "a9", status: "EXPIRED", label: "公司信箱" }]);
      const { document, done } = await mounted(c);
      try {
        c.click(document.querySelector<HTMLElement>('.cs-acct [data-conn="account-menu"][data-account="a9"]')!);
        const items = Array.from(document.querySelectorAll<HTMLElement>('#app-popover [role="menuitem"]'));
        expect(items.map((item) => item.textContent)).toEqual(["重新登入", "重新命名", "移除"]);
        api.connectorsConnect.mockResolvedValueOnce({ connected: true, connector: gmail([{ id: "a1", status: "ACTIVE", label: "Work" }, { id: "a10", status: "ACTIVE", label: "公司信箱" }]) });
        c.click(items[0]!);
        await settle();
        expect(api.connectorsConnect).toHaveBeenCalledWith("gmail", undefined, ["a9"], true);
        expect(openDialog).not.toHaveBeenCalled();
      } finally { await done(); c.reset(); }
    });

    test("重新登入 on the app lets the core choose what it replaces and asks no new name, while 加入另一個帳號 replaces nothing and asks one", async () => {
      vi.mocked(openDialog).mockClear();
      const c = await openGmail([{ id: "a1", status: "ACTIVE", label: "Sam" }]);
      api.connectorsConnect.mockResolvedValueOnce({ connected: true, connector: gmail([{ id: "a2", status: "ACTIVE", label: "Sam" }]) });
      c.click(button("relogin", { id: "composio:gmail" }));
      await settle();
      expect(api.connectorsConnect).toHaveBeenLastCalledWith("gmail", undefined, [], true);
      expect(openDialog).not.toHaveBeenCalled();
      c.reset();
      const d = await openGmail([{ id: "a1", status: "ACTIVE" }, { id: "a9", status: "EXPIRED" }]);
      vi.mocked(openDialog).mockReturnValueOnce({ el: { querySelector: () => null } } as unknown as ReturnType<typeof openDialog>);
      api.connectorsConnect.mockResolvedValueOnce({ connected: true, connector: gmail([{ id: "a1", status: "ACTIVE" }, { id: "a9", status: "EXPIRED" }, { id: "a3", status: "ACTIVE" }]) });
      d.click(button("add-account", { id: "composio:gmail" }));
      await settle();
      expect(api.connectorsConnect).toHaveBeenLastCalledWith("gmail", undefined, [], false);
      expect(openDialog).toHaveBeenCalledWith(expect.objectContaining({ title: "帳號名稱" }));
      d.reset();
    });

    test("relogin() from a lost connection's notice opens that app's page and signs in again in place of the dead account", async () => {
      const c = await openGmail([{ id: "a9", status: "EXPIRED" }]);
      api.connectorsConnect.mockReturnValue(new Promise(() => undefined));
      c.relogin("composio:gmail");
      await settle();
      expect(c.view().open).toEqual({ kind: "group", id: "composio:gmail" });
      expect(api.connectorsConnect).toHaveBeenLastCalledWith("gmail", undefined, [], true);
      c.relogin("composio:nothing");
      c.reset();
    });

    test.each(["INITIATED", "INITIALIZING", "EXPIRED", "REVOKED", "FAILED", "INACTIVE"])("a row that is %s is removed at once, with no question", async (status) => {
      const c = await openGmail([{ id: "a1", status: "ACTIVE" }, { id: "a9", status }]);
      c.click(button("account-remove", { id: "composio:gmail", account: "a9" }));
      await settle();
      expect(confirmDelete).not.toHaveBeenCalled();
      expect(api.connectorsRemoveAccount).toHaveBeenCalledWith("composio:gmail", "a9");
      c.reset();
    });

    test("a connected account asks the app's delete question first, and only a yes removes it", async () => {
      const c = await openGmail(TWO);
      vi.mocked(confirmDelete).mockResolvedValueOnce(false);
      c.click(button("account-remove", { id: "composio:gmail", account: "a2" }));
      await settle();
      expect(confirmDelete).toHaveBeenCalledWith("Me", { words: { title: "移除「Me」？", hint: "移除後就不能再用這個帳號。", action: "移除" } });
      expect(api.connectorsRemoveAccount).not.toHaveBeenCalled();
      c.click(button("account-remove", { id: "composio:gmail", account: "a1" }));
      await settle();
      expect(confirmDelete).toHaveBeenLastCalledWith("Work", expect.anything());
      expect(api.connectorsRemoveAccount).toHaveBeenCalledWith("composio:gmail", "a1");
      c.reset();
    });

    test("the last connected account is the app: removing it asks the app's own disconnect question in the red dialog, not another", async () => {
      const c = await openGmail([{ id: "a1", status: "ACTIVE", label: "Work" }, { id: "a3", status: "INITIATED" }]);
      const { done } = await mounted(c);
      try {
        vi.mocked(confirmDelete).mockResolvedValueOnce(false);
        c.click(button("account-remove", { id: "composio:gmail", account: "a1" }));
        await settle();
        expect(confirmDelete).toHaveBeenCalledExactlyOnceWith("Gmail", { words: { title: "中斷連線 Gmail？", hint: "重新連線之前，就不能再使用它。", action: "中斷連線" } });
        expect(api.connectorsRemoveAccount).not.toHaveBeenCalled();
        expect(api.connectorsDisconnect).not.toHaveBeenCalled();
        c.click(button("account-remove", { id: "composio:gmail", account: "a1" }));
        await settle();
        expect(confirmDelete).toHaveBeenCalledTimes(2);
        expect(api.connectorsRemoveAccount).not.toHaveBeenCalled();
        expect(api.connectorsDisconnect).toHaveBeenCalledWith("composio:gmail");
      } finally { await done(); c.reset(); }
    });

    test("a failure says so in the notice and leaves the row", async () => {
      const c = await openGmail(TWO);
      api.connectorsRemoveAccount.mockRejectedValueOnce(new Error("network"));
      c.click(button("account-remove", { id: "composio:gmail", account: "a3" }));
      await settle();
      expect(c.view().dialogNotice).toMatchObject({ kind: "err" });
      expect(texts(dom(connectionsHTML(c.view())), ".cs-acct .nm")).toEqual(["Work", "Me", "帳號 3"]);
      c.reset();
    });

    test("the account a sign-in waits for is removed while that sign-in is open, and the sign-in that ended says nothing (R-ACCT-03)", async () => {
      const c = await openGmail(TWO);
      let ends!: (answer: unknown) => void;
      api.connectorsConnect.mockReturnValueOnce(new Promise((resolve) => { ends = resolve; }));
      c.click(button("add-account", { id: "composio:gmail" }));
      await settle();
      expect(c.view().login).toMatchObject({ target: "composio:gmail" });
      c.click(button("account-remove", { id: "composio:gmail", account: "a3" }));
      await settle();
      expect(confirmDelete).not.toHaveBeenCalled();
      expect(api.connectorsRemoveAccount).toHaveBeenCalledWith("composio:gmail", "a3");
      api.connectorsStatus.mockResolvedValue({ connectors: [gmail(TWO.slice(0, 2))], composio_configured: true, google_configured: false });
      ends({ connected: false, error: "cancelled" });
      await settle();
      const view = c.view();
      expect(view.login).toBeNull();
      expect(view.loginError).toBeNull();
      expect(view.dialogNotice).toBeNull();
      expect(texts(dom(connectionsHTML(view)), ".cs-acct .nm")).toEqual(["Work", "Me"]);
      c.reset();
    });
  });

  test("switches a service on or off, a tool on or off, and reads its tools again", async () => {
    const c = createConnections(host);
    await c.load();
    c.click(button("enable", { id: "cu1" }));
    await settle();
    expect(api.integrationsSetEnabled).toHaveBeenCalledWith("cu1", false);
    c.click(button("tool", { id: "ab12", tool: "delete_page" }));
    await settle();
    expect(api.integrationsSetToolEnabled).toHaveBeenLastCalledWith("ab12", "delete_page", true);
    c.click(button("tool", { id: "ab12", tool: "search" }));
    await settle();
    expect(api.integrationsSetToolEnabled).toHaveBeenLastCalledWith("ab12", "search", false);
    c.click(button("refresh", { id: "ab12" }));
    await settle();
    expect(api.integrationsRefresh).toHaveBeenCalledWith("ab12");
  });

  test("disconnects only when the red dialog's button is pressed, without a toast after successful revocation", async () => {
    const c = createConnections(host);
    await c.load();
    c.click(button("open", { id: "ab12" }));
    vi.mocked(confirmDelete).mockClear();
    vi.mocked(confirmDelete).mockResolvedValueOnce(false);
    c.click(button("disconnect", { id: "ab12" }));
    await settle();
    expect(confirmDelete).toHaveBeenCalledExactlyOnceWith("Notion", { words: { title: "刪除「Notion」？", hint: "此操作無法復原。", action: "刪除" } });
    expect(api.integrationsDisconnect).not.toHaveBeenCalled();
    expect(c.view().open).not.toBeNull();
    api.toolsetsList.mockResolvedValue({ groups: [custom] });
    c.click(button("disconnect", { id: "ab12" }));
    await settle();
    expect(api.integrationsDisconnect).toHaveBeenCalledTimes(1);
    expect(api.integrationsDisconnect).toHaveBeenCalledWith("ab12");
    expect(c.view().open).toBeNull();
    expect(toaster.info).not.toHaveBeenCalled();
  });

  test("says where to revoke access if it was not revoked by the provider", async () => {
    api.toolsetsList.mockResolvedValue({ groups: [{ ...notes, auth: "oauth" }, custom] });
    api.integrationsDisconnect.mockResolvedValue({ removed: true, revoked: false });
    const c = createConnections(host);
    await c.load();
    c.click(button("open", { id: "ab12" }));
    c.click(button("disconnect", { id: "ab12" }));
    await settle();
    expect(toaster.info).toHaveBeenCalledExactlyOnceWith(t("conn.revokeInApp", { p0: "Notion" }));
  });

  test("a service whose login ran out signs in again from its page, which stays open", async () => {
    api.toolsetsList.mockResolvedValue({ groups: [{ ...notes, status: "error", error: "auth" }, custom] });
    api.integrationsConnect.mockResolvedValue({ connected: true, server: { id: "ab12" } });
    const c = createConnections(host);
    await c.load();
    c.click(button("open", { id: "ab12" }));
    c.click(button("relogin", { id: "ab12" }));
    expect(api.integrationsConnect).toHaveBeenCalledWith({ id: "ab12" });
    await settle();
    expect(c.view().open).toEqual({ kind: "group", id: "ab12" });
    expect(c.view().dialogNotice).toBeNull();
    expect(toaster.info).not.toHaveBeenCalled();
  });

  describe("a server of the user's own", () => {
    const menu = (c: ReturnType<typeof createConnections>) => c.menuFor("conn-add")!;

    test("the add menu offers a form, JSON paste and app discovery", async () => {
      const c = createConnections(host);
      await c.load();
      expect(menu(c).choices.map((x) => x.value)).toEqual(["custom", "paste", "import"]);
      menu(c).pick("custom");
      expect(c.view().form).not.toBeNull();
      expect(c.menuFor("nothing")).toBeNull();
    });

    test("the form opens over a page too, and drops it", async () => {
      const c = createConnections(host);
      await c.load();
      c.click(button("open", { id: "ab12" }));
      menu(c).pick("custom");
      expect(c.view()).toMatchObject({ open: null });
      expect(c.view().form).not.toBeNull();
    });

    test("the values go to the core once, the names stay, the form is dropped, and the service is on the list of the connected", async () => {
      api.integrationsAdd.mockResolvedValue({ server: { id: "new1" } });
      const c = createConnections(host);
      await c.load();
      menu(c).pick("custom");
      c.input(input("conn-name", " Notes "));
      c.input(input("conn-command", "npx"));
      c.input(input("conn-args", "-y\nnotes-server\npath with spaces"));
      c.input(input("conn-pairs", "API_KEY=TOPSECRET"));
      c.click(button("connect"));
      await settle();
      expect(api.integrationsAdd).toHaveBeenCalledWith({
        name: "Notes", transport: "stdio", command: "npx", args: ["-y", "notes-server", "path with spaces"], env: [{ name: "API_KEY", value: "TOPSECRET" }], headers: undefined,
      });
      expect(api.integrationsRefresh).not.toHaveBeenCalled();
      expect(c.view().form).toBeNull();
      expect(c.view().screen).toBe("connected");
      expect(JSON.stringify(c.view())).not.toContain("TOPSECRET");
    });

    test("an address with a header; a half-typed pair and missing fields are told before anything is sent", async () => {
      api.integrationsAdd.mockResolvedValue({ server: { id: "new2" } });
      const c = createConnections(host);
      await c.load();
      menu(c).pick("custom");
      c.click(button("connect"));
      expect(c.view().form!.error!()).toBe("請填名稱");
      c.input(input("conn-name", "Remote"));
      c.click(button("connect"));
      expect(c.view().form!.error!()).toBe("請填指令");
      c.menuFor("conn-type")!.pick("http");
      c.click(button("connect"));
      expect(c.view().form!.error!()).toBe("請填網址");
      c.input(input("conn-url", "https://example.com/mcp"));
      c.input(input("conn-pairs", "Authorization"));
      c.click(button("connect"));
      await settle();
      expect(c.view().form!.error!()).toBe("請使用每行 KEY=value 的格式");
      c.input(input("conn-pairs", "Authorization=Bearer TOKEN"));
      c.click(button("connect"));
      await settle();
      expect(api.integrationsAdd).toHaveBeenCalledTimes(1);
      expect(api.integrationsAdd).toHaveBeenCalledWith({
        name: "Remote", transport: "http", url: "https://example.com/mcp", headers: [{ name: "Authorization", value: "Bearer TOKEN" }], env: undefined,
      });
    });

    test("a refused connection keeps the form and says why; cancelling drops what was typed", async () => {
      api.integrationsAdd.mockRejectedValue("[-32602] Invalid params: A plugin with this name exists already");
      const c = createConnections(host);
      await c.load();
      menu(c).pick("custom");
      c.input(input("conn-name", "Notes"));
      c.input(input("conn-command", "npx"));
      c.click(button("connect"));
      await settle();
      expect(c.view().form!.busy).toBe(false);
      expect(c.view().form!.error!()).toContain(t("missing.unknown"));
      c.click(button("form-cancel"));
      expect(c.view().form).toBeNull();
    });
  });

  test("leaving the dialog drops the form, the page, the search and the category, but not a login that is under way", async () => {
    api.integrationsConnect.mockReturnValue(new Promise(() => undefined));
    const c = createConnections(host);
    await c.load();
    c.click(button("connected"));
    c.click(button("open", { id: "ab12" }));
    c.click(button("join", { id: "linear" }));
    c.menuFor("conn-add")!.pick("custom");
    c.input(input("conn-name", "Half"));
    c.input(input("conn-pairs", "TOKEN=TOPSECRET"));
    c.input(input("conn-search", "lin"));
    c.click(button("store-group", { id: "finance" }));
    c.reset();
    expect(c.view()).toMatchObject({ screen: "apps", open: null, toolsOpen: false, auditOpen: false, form: null, search: "", category: "", keyOpen: false });
    expect(c.view().login).not.toBeNull();
    expect(JSON.stringify(c.view())).not.toContain("TOPSECRET");
  });

  test("ignores a click that is none of its own", () => {
    const c = createConnections(host);
    expect(c.click({ closest: () => null } as unknown as Element)).toBe(false);
    expect(c.click(button("nothing-of-ours"))).toBe(false);
  });
});

test("unknown connections use the generic app mark at both sizes without exposing the name as markup or initials", () => {
  for (const size of ["md", "xl"] as const) {
    for (const name of ["Files", "筆記", "<img src=x onerror=alert(1)>", ""]) {
      expect(iconHTML(name, null, size)).toBe(genericMark(size));
      expect(iconHTML(name, null, size)).toBe(`<span class="mono ${size}" aria-hidden="true">${genericGlyph()}</span>`);
    }
  }
});
