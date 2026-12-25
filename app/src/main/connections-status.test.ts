/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { Window } from "happy-dom";
import { setLocale, t } from "./i18n";
import { type ConnectionsView, connectionsHTML, emptyConnectionsView } from "./connections";
import type { ConnectionGroup, StoreService } from "./types";

const browsers: Window[] = [];
afterEach(async () => {
  setLocale("zh-TW");
  for (const browser of browsers.splice(0)) await browser.happyDOM.abort();
});

const words = (text: string) => ({ "zh-TW": text, en: text, ja: text });
const catalog: StoreService[] = [{
  id: "notion", name: "Notion", publisher: "Notion", url: "https://mcp.notion.example/mcp", category: "docs", icon: "notion", popular: true,
  summary: words("Notion"), about: words("Notion"), examples: { "zh-TW": [], en: [], ja: [] }, server_id: "ab12",
}];
const notes: ConnectionGroup = {
  id: "ab12", name: "Notion", enabled: true, status: "ready", error: null, auth: "oauth", catalog_id: "notion",
  transport: "http", command: "", url: "https://mcp.notion.example/mcp", env: [], headers: [], args: [],
  tool_count: 1, enabled_count: 1, write_count: 0, read_count: 1, checked_at_ms: 0,
  tools: [{ name: "search", description: "Search the workspace.", enabled: true, kind: "read" }],
};
const view = (over: Partial<ConnectionsView>): ConnectionsView => ({ ...emptyConnectionsView(), groups: [notes], catalog, ...over });
const groupPage = (id: string, over: Partial<ConnectionsView> = {}): string => connectionsHTML(view({ open: { kind: "group", id }, ...over }));
const connectedList = (over: Partial<ConnectionsView> = {}): string => connectionsHTML(view({ screen: "connected", ...over }));

function dom(html: string): Document {
  const browser = new Window();
  browsers.push(browser);
  browser.document.body.innerHTML = html;
  return browser.document as unknown as Document;
}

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
  const word = (over: Partial<ConnectionGroup>) => {
    const g = { ...notes, ...over }, connected = g.enabled && g.status === "ready";
    const inventory = { state: "complete" as const, count: Number(connected), apps: [{ ...g, state: g.status, connected, tools: Number(connected) }] };
    return dom(groupPage("ab12", { groups: [g], inventory })).querySelector(".cs-join .cs-state")?.textContent ?? "";
  };
  expect(word({})).toBe("已連結");
  expect(word({ status: "error", error: "auth" })).toBe("");
  expect(word({ status: "error", error: "timeout" })).toBe("");
  expect(word({ enabled: false, status: "disabled" })).toBe("");
  expect(word({ status: "unchecked" })).toBe("");
});

test("a tool list that failed is told in its own section, under its heading", () => {
  const failed = dom(groupPage("ab12", { groups: [{ ...notes, source: "composio", tools_state: "failed" }] }));
  expect(failed.querySelector(".cs-tools-failed")!.closest(".cs-sec")!.querySelector("h3")!.textContent).toBe(t("conn.toolsHeading"));
});

test("keyboard focus on a row rings the whole row", () => {
  const css = readFileSync(join(__dirname, "connections.css"), "utf8").split("\n");
  for (const row of [".cs-card", ".cs-linked"]) {
    expect(css.filter((line) => line.startsWith(`:where(:root[data-keys]) ${row}:has(> .btn.cs-main:focus-visible) {`)).pop(), row).toContain("box-shadow: 0 0 0 2px var(--focus)");
  }
});

test("only current inventory can mark a row, page and chip as connected", () => {
  for (const state of ["ready", "duplicate", "no_tools", "disabled", "unknown"] as const) {
    const connected = state === "ready";
    const app = { id: notes.id, name: notes.name, state, connected, enabled: state !== "disabled", tools: state === "no_tools" ? 0 : 1 };
    const current = view({
      placed: new Map([[notes.id, connected ? "off" : "apps"]]),
      inventory: { state: state === "unknown" ? "partial" : "complete", count: state === "unknown" ? null : Number(connected), apps: [app] },
    });
    const list = dom(connectionsHTML(current));
    expect(list.querySelectorAll(".cs-have .cs-mini"), state).toHaveLength(Number(connected));
    expect(list.querySelector(".cs-have-t")?.textContent).toBe(connected ? t("conn.have", { p0: 1 }) : t("conn.apps"));
    expect(!!list.querySelector('[data-id="notion"] .cs-state'), state).toBe(connected);
    const page = dom(connectionsHTML({ ...current, open: { kind: "app", id: "notion" } }));
    expect(!!page.querySelector(".cs-join .cs-state"), state).toBe(connected);
    expect(page.querySelector('[data-conn="join"]')).toBeNull();
    expect(!!page.querySelector('[data-conn="retry-connections"]')).toBe(state === "unknown");
  }
});

test("an unreadable or missing connection has neither a badge nor a second Connect action", () => {
  const inventory = { state: "complete" as const, count: 1, apps: [{ id: notes.id, name: notes.name, enabled: true, state: "ready" as const, tools: 1, connected: true }] };
  for (const over of [{ groups: "failed", inventory }, { groups: [], inventory }, { inventory: "failed" }, { inventory, detailsFailed: true }] satisfies Partial<ConnectionsView>[]) {
    const current = view(over);
    expect(dom(connectionsHTML(current)).querySelector('[data-id="notion"] .cs-state')).toBeNull();
    const page = dom(connectionsHTML({ ...current, open: { kind: "app", id: "notion" } }));
    expect(page.querySelector('.cs-state, [data-conn="join"]')).toBeNull();
    expect(page.querySelector('[role="alert"]')?.textContent).toContain(t("conn.loadFailed"));
    expect(page.querySelectorAll('[data-conn="retry-connections"]')).toHaveLength(1);
  }
});

test("the management title and its bar agree with the button for working, saved and unreadable apps", () => {
  const app = { id: notes.id, name: notes.name, enabled: true, state: "ready" as const, tools: 1, connected: true };
  const ready = { state: "complete" as const, count: 1, apps: [app] };
  const cases: [Partial<ConnectionsView>, boolean][] = [
    [{ inventory: ready }, true],
    [{ inventory: { state: "complete", count: 0, apps: [{ ...app, tools: 0, state: "no_tools", connected: false }] } }, false],
    [{ inventory: { state: "unknown", count: null, apps: [] } }, false],
    [{ inventory: { state: "partial", count: null, apps: [app] } }, false],
    [{ inventory: "loading" }, false], [{ inventory: "failed" }, false],
    [{ inventory: ready, detailsFailed: true }, false], [{ inventory: { ...ready, count: 2 } }, false],
  ];
  for (const [current, confirmed] of cases) {
    const title = t(confirmed ? "conn.tab.installed" : "conn.apps");
    const chip = dom(connectionsHTML(view(current))).querySelector(".cs-have-t");
    expect(chip?.textContent).toBe(confirmed ? t("conn.have", { p0: 1 }) : title);
    const list = dom(connectedList(current));
    expect(list.querySelector(".cs-connected > h2.big")?.textContent).toBe(title);
    expect(list.querySelector(".cs-connected .page-bar-t")?.textContent).toBe(title);
  }
});

test("failed account reads leave names and Retry without stale account badges", () => {
  const group: ConnectionGroup = { ...notes, source: "composio", status: "error", error: "auth",
    accounts: [{ label: "Work", status: "ACTIVE" }, { label: "Other", status: "FAILED" }] };
  const page = (detailsFailed: boolean) => dom(groupPage(notes.id, { groups: [group], detailsFailed }));
  const unread = page(true);
  expect(unread.querySelector(".cs-accts")?.textContent).toContain("Work");
  expect(unread.querySelectorAll(".cs-acct")).toHaveLength(2);
  expect(unread.querySelector(".cs-badge, .ca-alert")).toBeNull();
  expect(unread.querySelectorAll('[role="alert"] [data-conn="retry-connections"]')).toHaveLength(1);
  expect(page(false).querySelectorAll(".cs-badge.ok, .cs-badge.err")).toHaveLength(2);
});
