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
  const word = (over: Partial<ConnectionGroup>) => dom(groupPage("ab12", { groups: [{ ...notes, ...over }] })).querySelector(".cs-join .cs-state")?.textContent ?? "";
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
