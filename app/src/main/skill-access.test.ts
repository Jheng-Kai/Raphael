/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { Window } from "happy-dom";

const css = (path: string): string => readFileSync(join(__dirname, path), "utf8").replace(/\r\n/g, "\n");

test("a long access label keeps to its limit, and on a narrow list it stands under the name", async () => {
  const browser = new Window();
  const style = browser.document.createElement("style");
  style.textContent = css("styles.css") + css("skill-library.css");
  browser.document.head.append(style);
  browser.document.body.innerHTML = '<div class="slist"><div class="row"><div class="ctl"><button class="sel skl-access"></button></div></div></div>';
  expect(browser.getComputedStyle(browser.document.querySelector(".skl-access")!).maxWidth).toBe("200px");
  await browser.happyDOM.abort();
  expect(css("skill-library.css")).toMatch(/^@container \(max-width: 380px\) \{\n  \.modal-body \.slist > \.row\.skl-entry\.skl-pack \{ flex-wrap: wrap; \}\n  \.skl \.skl-pack > \.btn:is\(\.skl-open, \.skl-doc-open\) \{ position: static; flex: 1 0 100%;/m);
});
