import { afterEach, expect, test, vi } from "vitest";
import { Window } from "happy-dom";
import { setLocale, t } from "./i18n";
import { type ConnectionsView, connectionsHTML, createConnections, emptyConnectionsView } from "./connections";
import type { StoreService } from "./types";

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
  createConnections({ root: d.body, visible: () => true, redraw: () => {}, tryPrompt: () => {} }).painted();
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
