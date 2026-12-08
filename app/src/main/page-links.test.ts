// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, vi } from "vitest";

const pages = readFileSync(resolve(import.meta.dirname, "../../../core/src/raphael_core/agent/pages.py"), "utf8");
const opening = 'FRAME_NAVIGATION + """';
const helper = pages.slice(pages.indexOf(opening) + opening.length, pages.indexOf('</script>"""'));

const press = (id: string): MouseEvent => {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  document.getElementById(id)!.dispatchEvent(event);
  return event;
};

test("a link on an HTML page opens in the owner's browser and the page stays, while a link to a place in the page still goes there (R-PAGE-21)", () => {
  const browser = (window as unknown as { happyDOM: { setURL(url: string): void; settings: { navigation: Record<string, boolean> } } }).happyDOM;
  browser.setURL("http://127.0.0.1:9/p/abc?theme=light");
  Object.assign(browser.settings.navigation, { disableMainFrameNavigation: true, disableChildPageNavigation: true, disableFallbackToSetURL: true });
  document.body.innerHTML = `<a id="news" href="https://news.example/story?id=7">Story</a><a id="away" target="_blank" href="https://shop.example/a"><b id="inside">Shop</b></a>` +
    `<a id="part" href="#totals">Totals</a><a id="own" href="https://own.example/">Own</a><h2 id="totals">Totals</h2>`;
  document.getElementById("own")!.addEventListener("click", event => event.preventDefault());
  const posted = vi.spyOn(window, "postMessage").mockImplementation(() => {});  new Function(helper)();
  const opened = (): unknown[] => posted.mock.calls.map(([data]) => data).filter(data => (data as { type?: string }).type === "open");

  expect(press("news").defaultPrevented).toBe(true);
  expect(press("inside").defaultPrevented).toBe(true);
  expect(opened()).toEqual([
    { raphaelPage: 1, type: "open", url: "https://news.example/story?id=7" },
    { raphaelPage: 1, type: "open", url: "https://shop.example/a" },
  ]);
  expect(press("part").defaultPrevented).toBe(false);
  press("own");
  expect(opened()).toHaveLength(2);
});
