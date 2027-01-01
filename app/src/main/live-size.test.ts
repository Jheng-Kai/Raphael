// @vitest-environment happy-dom
import { readdirSync, readFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { createSidebar } from "./sidebar";

const strip = (file: string): string => readFileSync(`src/main/${file}`, "utf8").replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");

test("a drag writes the list's width to the pane grid and the caption strip alone, never to the root, once for each move", async () => {
  localStorage.clear();
  document.documentElement.removeAttribute("data-sidebar-collapsed");
  document.body.innerHTML = '<div class="window-chrome" id="window-chrome"></div><nav id="nav"></nav><main id="main"></main>';
  const nav = document.getElementById("nav")!, chrome = document.getElementById("window-chrome")!, column = document.createElement("aside");
  column.innerHTML = '<div class="mb-top"><button data-col="search"></button><button data-col="add"></button></div>';
  const rootWrites = vi.spyOn(document.documentElement.style, "setProperty");
  createSidebar(nav, column);
  const edge = nav.querySelector<HTMLElement>(".side-edge")!;
  edge.setPointerCapture = vi.fn(); edge.hasPointerCapture = () => true; edge.releasePointerCapture = vi.fn();
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  const writes: string[] = [];
  const watch = new MutationObserver(records => { for (const record of records) writes.push((record.target as HTMLElement).id || record.target.nodeName); });
  watch.observe(document.body, { attributes: true, attributeFilter: ["style"], subtree: true });
  edge.dispatchEvent(new PointerEvent("pointerdown", { button: 0, pointerId: 1, clientX: 348, bubbles: true }));
  for (const x of [340, 330, 320]) edge.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: x, bubbles: true }));
  expect(document.body.style.getPropertyValue("--side-live")).toBe("");
  vi.advanceTimersToNextFrame();
  expect(document.body.style.getPropertyValue("--side-live")).toBe("320px");
  expect(chrome.style.getPropertyValue("--side-live")).toBe("320px");
  expect(document.documentElement.style.getPropertyValue("--sidebar-width")).toBe("");
  expect(rootWrites).not.toHaveBeenCalled();
  await Promise.resolve();
  expect(writes.filter(id => id === "BODY")).toHaveLength(1);
  expect(writes.filter(id => id === "window-chrome")).toHaveLength(1);
  expect(writes.filter(id => id !== "BODY" && id !== "window-chrome")).toEqual([]);
  edge.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, clientX: 320, bubbles: true }));
  vi.useRealTimers();
  watch.disconnect();
  rootWrites.mockRestore();
  document.body.style.removeProperty("--side-live");
});

test("the stylesheet reads the dragged widths from properties that are not inherited, so one write restyles one element", () => {
  const styles = strip("styles.css"), members = strip("members.css"), store = strip("member-store.css");
  expect(styles).toMatch(/@property --side-live \{ syntax: "\*"; inherits: false; \}/);
  expect(styles).toMatch(/@property --panel-live \{ syntax: "\*"; inherits: false; \}/);
  expect(styles).toContain("grid-template-columns: var(--side-live, var(--sidebar-width)) minmax(0, 1fr)");
  expect(styles).toContain("left: var(--side-live, var(--sidebar-width))");
  expect(store).toContain("inset: 0 0 0 var(--side-live, var(--sidebar-width))");
  expect(members).toContain("grid-template-columns: minmax(0, 1fr) var(--panel-live, var(--pa-det))");
  expect(members).toContain("width: var(--panel-live, var(--pa-det))");
  expect(members).not.toMatch(/100vw - var\(--sidebar-width\)/);
});

test("holding an edge sets no inherited property on the root: one shield over the window keeps the cursor and the press", () => {
  localStorage.clear();
  document.documentElement.removeAttribute("data-sidebar-collapsed");
  document.body.innerHTML = '<div class="window-chrome" id="window-chrome"></div><nav id="nav"></nav><main id="main"></main>';
  const nav = document.getElementById("nav")!, column = document.createElement("aside");
  column.innerHTML = '<div class="mb-top"><button data-col="search"></button><button data-col="add"></button></div>';
  createSidebar(nav, column);
  const edge = nav.querySelector<HTMLElement>(".side-edge")!;
  edge.setPointerCapture = vi.fn(); edge.hasPointerCapture = () => true; edge.releasePointerCapture = vi.fn();
  const rootAttributes = (): string => [...document.documentElement.attributes].map(attribute => attribute.name).sort().join(",");
  const before = rootAttributes();
  edge.dispatchEvent(new PointerEvent("pointerdown", { button: 0, pointerId: 1, clientX: 348, bubbles: true }));
  expect(rootAttributes()).toBe(before);
  expect(document.querySelectorAll(".edge-shield")).toHaveLength(1);
  edge.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, clientX: 348, bubbles: true }));
  expect(document.querySelectorAll(".edge-shield")).toHaveLength(0);
  expect(rootAttributes()).toBe(before);
  expect(strip("sidebar.css")).toContain(".edge-shield { position: fixed; inset: 0; z-index: 400; cursor: col-resize; user-select: none; }");
  expect(strip("sidebar.css")).not.toContain(":root[data-resizing]");
});

test("a centred column lands on whole pixels, so it moves by whole pixels while the pane beside it is dragged", () => {
  const agent = strip("agent.css");
  const block = /@supports \(margin-left: round\(down, 1px, 1px\)\) \{([\s\S]*?)\n\}/.exec(agent)?.[1] ?? "";
  expect(block).toContain("--col-lead: max(0px, round(down, calc((100% - var(--pa-colw)) / 2) + var(--px-slack), var(--px)));");
  for (const selector of [".ra-col", ".ra-dock > .composer", ".ra-dock > .ask-card-host", ".ra-dock > .draft-panel", ".peer-thread"]) {
    expect(block, selector).toContain(`.page-agent ${selector}`);
  }
  expect(block).toContain("margin-inline: var(--col-lead) 0;");
  expect(agent).toContain(".ra-col { max-width: var(--pa-colw); margin: 0 auto; }");
});

test("every row centred at the column's width takes its lead from the message box's rounding", () => {
  const sheets = readdirSync("src/main", { recursive: true, encoding: "utf8" }).filter(file => file.endsWith(".css"));
  const rules = sheets.flatMap(file => [...strip(file).replace(/@(media|supports|container)[^{]*\{/g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .flatMap(([, selectors, body]) => selectors!.split(/,(?![^()]*\))/).map(selector => ({ subject: selector.trim().split(/[\s>~+]+/).reverse()[0]!, body: body! }))));
  const columnWide = /(?:^|[;\s])(?:max-)?width:[^;]*var\(--(?:pa-colw|layout-thread-max)\)/;
  const centred = /(?:^|;)\s*(?:margin(?:-inline)?:[^;]*\bauto\b|align-self:\s*center)/;
  const sized = new Set(rules.filter(rule => columnWide.test(rule.body)).map(rule => rule.subject));
  const found = [...new Set(rules.filter(rule => sized.has(rule.subject) && centred.test(rule.body)).map(rule => rule.subject))].sort();
  const leads: Record<string, string> = {
    ".ask-card-host": ".ra-dock > .ask-card-host",
    ".au-room-controls": ".ra-dock > .au-room-controls",
    ".composer": ".ra-dock > .composer",
    ".draft-panel": ".ra-dock > .draft-panel",
    ".model-chips": ".ra-dock > .model-chips",
    ".page-loading": ".ra-wait > .page-loading",
    ".peer-thread": ".peer-thread",
    ".room-meeting-row": ".ra-stage > .room-meeting-row",
    ".quota-chips": "",
    ".ra-bgq": ".ra-dock > .ra-bgq",
    ".ra-col": ".ra-col",
    ".rp-doc": ".rp-doc",
  };
  expect(found).toEqual(Object.keys(leads).sort());
  const block = /@supports \(margin-left: round\(down, 1px, 1px\)\) \{([\s\S]*?)\n\}/.exec(strip("agent.css"))?.[1] ?? "";
  for (const selector of Object.values(leads).filter(Boolean)) expect(block, selector).toContain(`.page-agent ${selector}`);
  expect(block).toContain(".page-agent .ra-stage > .room-meeting-row { align-self: flex-start; margin-inline: max(0px, round(down, calc((100% - var(--pa-colw)) / 2 - var(--q-inset)) + var(--px-slack), var(--px))) 0; }");
  expect(strip("conversations.css")).toContain(".composer > .quota-chips { gap: 0; max-width: none; margin: 0; }");
});
