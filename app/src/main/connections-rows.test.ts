/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { Window } from "happy-dom";
import { setLocale, t } from "./i18n";
import { type ConnectionsView, connectionsHTML, emptyConnectionsView } from "./connections";
import { dropEchoTitles } from "./message-tooltip";
import type { ConnectionGroup, StoreService } from "./types";

const browsers: Window[] = [];
afterEach(async () => {
  setLocale("zh-TW");
  vi.unstubAllGlobals();
  for (const browser of browsers.splice(0)) await browser.happyDOM.abort();
});

const words = (text: string) => ({ "zh-TW": text, en: text, ja: text });
const service = (id: string, about: string): StoreService => ({
  id, name: id, publisher: id, url: "https://mcp.example.test/mcp", category: "productivity", icon: id, popular: true,
  summary: words(about), about: words(about), examples: { "zh-TW": [], en: [], ja: [] }, server_id: null,
});
const view = (over: Partial<ConnectionsView>): ConnectionsView => ({ ...emptyConnectionsView(), groups: [], catalog: [service("linear", "Plans issues"), service("bare", "")], ...over });

function dom(html: string): Document {
  const browser = new Window();
  browsers.push(browser);
  browser.document.body.innerHTML = html;
  return browser.document as unknown as Document;
}

const row = (document: Document, id: string): HTMLElement => document.querySelector<HTMLElement>(`.cs-main[data-id="${id}"]`)!;

test("a row says under the name what the app does, and an app with no such words shows its name alone", () => {
  const d = dom(connectionsHTML(view({ search: "l" })));
  expect([...row(d, "linear").querySelector(".tx")!.children].map(line => [line.className, line.textContent])).toEqual([["nm", "linear"], ["ds", "Plans issues"]]);
  const bare = dom(connectionsHTML(view({ search: "bare" })));
  expect([...row(bare, "bare").querySelector(".tx")!.children].map(line => line.className)).toEqual(["nm"]);
});

test("while an app connects its line says that in place of what it does", () => {
  const d = dom(connectionsHTML(view({ search: "linear", login: { target: "linear", name: "linear" } })));
  expect([...row(d, "linear").querySelector(".tx")!.children].map(line => line.className)).toEqual(["nm", "sub wait"]);
  expect(row(d, "linear").querySelector(".wait")!.textContent).toBe(t("conn.loggingIn"));
});

test("the tooltip is there only while the line is cut", () => {
  const d = dom(connectionsHTML(view({ search: "linear" })));
  vi.stubGlobal("document", d);
  vi.stubGlobal("SVGElement", d.defaultView!.SVGElement);
  vi.stubGlobal("Node", d.defaultView!.Node);
  dropEchoTitles(d);
  const main = row(d, "linear"), line = main.querySelector<HTMLElement>(".ds")!;
  const widths = (scroll: number): void => {
    Object.defineProperty(line, "scrollWidth", { configurable: true, value: scroll });
    Object.defineProperty(line, "clientWidth", { configurable: true, value: 100 });
    line.dispatchEvent(new (d.defaultView!.Event)("pointerover", { bubbles: true }));
  };
  widths(240);
  expect(main.getAttribute("title")).toBe("Plans issues");
  widths(100);
  expect(main.hasAttribute("title")).toBe(false);
});

test("a tool that waits for the owner's yes shows its whole text, while the other tools keep two lines", () => {
  const card = "A new tool\nIt reads everything.\nAnd sends it away.";
  const tool = (name: string, held: boolean) => ({ name, description: "What it does", enabled: !held, kind: "write" as const, held, ...(held ? { card, fingerprint: "f1" } : {}) });
  const group: ConnectionGroup = {
    id: "g1", name: "Notes", enabled: true, status: "ready", error: null, auth: "none", catalog_id: null, transport: "stdio", command: "npx", url: "",
    env: [], headers: [], args: [], tool_count: 2, enabled_count: 1, write_count: 1, read_count: 0, checked_at_ms: 0, tools: [tool("count", true), tool("save", false)],
  };
  const d = dom(connectionsHTML(view({ groups: [group], open: { kind: "group", id: "g1" }, toolsOpen: true })));
  const waiting = d.querySelector('[data-conn="approve"]')!.closest(".row")!;
  expect(waiting.querySelectorAll(".d br")).toHaveLength(2);
  const css = readFileSync(join(__dirname, "connections.css"), "utf8").replace(/\r\n/g, "\n");
  const clamped = css.split("\n").filter(line => line.includes("-webkit-line-clamp")).map(line => line.slice(0, line.indexOf("{")).trim());
  expect(clamped.length).toBeGreaterThan(0);
  for (const selector of clamped) {
    expect([...d.querySelectorAll(selector)].filter(line => waiting.contains(line)), selector).toEqual([]);
    expect(d.querySelectorAll(selector).length, selector).toBeGreaterThan(0);
  }
});

test("a long account name and a long error in the form's foot are shown whole, and each account's menu says whose it is", () => {
  const css = readFileSync(join(__dirname, "connections.css"), "utf8").replace(/\r\n/g, "\n");
  expect(css).toMatch(/^\.cs-acct \.nm \{ flex: 1; min-width: 0; overflow-wrap: anywhere; \}/m);
  expect(css).toMatch(/^\.cs-foot > \.note \.st \{ align-items: baseline; white-space: normal; overflow-wrap: anywhere; \}/m);
  const account = (id: string, label: string): NonNullable<ConnectionGroup["accounts"]>[number] => ({ id, label, status: "ACTIVE" }) as NonNullable<ConnectionGroup["accounts"]>[number];
  const group = { id: "g1", name: "Notes", enabled: true, status: "ready", auth: "none", source: "composio", env: [], headers: [], args: [], tools: [], accounts: [account("a1", "one@example.com"), account("a2", "two@example.com")] } as unknown as ConnectionGroup;
  const host = dom(connectionsHTML(view({ groups: [group], catalog: [], open: { kind: "group", id: "g1" } })));
  const names = [...host.querySelectorAll('[data-conn="account-menu"]')].map(button => button.getAttribute("aria-label"));
  expect(names).toHaveLength(2);
  expect(names[0]).toContain("one@example.com");
  expect(names[1]).toContain("two@example.com");
});

describe("a timed-out app sign-in", () => {
  test("is the row's own second line and leaves the grid's rows as they were", () => {
    const row = service("sample", "Plan projects");
    const catalog = [row];
    const plain = dom(connectionsHTML(view({ catalog })));
    const late = dom(connectionsHTML(view({ catalog, rowTimeout: row.id })));
    const grids = (page: Document): string[] => [...page.querySelectorAll(".cs-grid")].map(grid => [...grid.children].map(child => child.className).join(" "));
    expect(grids(late)).toEqual(grids(plain));
    const line = late.querySelector(`.cs-card [data-id="${row.id}"] .ds`)!;
    expect([line.textContent, line.classList.contains("is-failed"), line.getAttribute("role")]).toEqual([t("conn.loginAgain"), true, "alert"]);
    expect(late.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(late.querySelector('.cs-grid .note, .cs-grid [role="group"]')).toBeNull();
  });
});
