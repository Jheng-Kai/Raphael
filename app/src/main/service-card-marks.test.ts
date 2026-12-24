/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { Window } from "happy-dom";
import { connectorCardHTML } from "./connector-card";

const browsers: Window[] = [];
afterEach(async () => {
  for (const browser of browsers.splice(0)) await browser.happyDOM.abort();
});

const css = (name: string): string => readFileSync(join(__dirname, name), "utf8").replace(/\r\n/g, "\n");

test("a connection card's white tile takes the artwork and colours made for a light ground, in the dark theme too", () => {
  for (const theme of ["light", "dark"]) {
    const browser = new Window();
    browsers.push(browser);
    browser.document.documentElement.dataset.theme = theme;
    const style = browser.document.createElement("style");
    style.textContent = css("connections.css") + css("card.css");
    browser.document.head.append(style);
    browser.document.body.innerHTML = connectorCardHTML({ id: "c1", app: "deepwiki", name: "DeepWiki", state: "pending", reconnect: false, tool_count: 0, error: null, expires_at_ms: 0, resumed: false });
    const shown = (cls: string): boolean => browser.getComputedStyle(browser.document.querySelector(`.card-heading > .mono > .${cls}`)!).display !== "none";
    expect([shown("lg-l"), shown("lg-d")], theme).toEqual([true, false]);
    expect(browser.getComputedStyle(browser.document.querySelector(".card-heading > .mono")!).colorScheme, theme).toBe("light");
  }
});
