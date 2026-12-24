// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";
import { claimTip, closeMenu, dismissTip, openPopover, releaseTip, toaster } from "./ui";
import { dropEchoTitles, messageTooltip } from "./message-tooltip";

test("a tip that only repeats the words on screen never shows, outside the dictation pages", () => {
  document.body.innerHTML = '<section><p class="work-line" data-tooltip="檔案太大，我在本機抽出那段函式。">檔案太大，我在本機抽出那段函式。</p>' +
    '<button data-tooltip="停止" aria-label="停止"><svg></svg></button></section>' +
    '<div class="page-dictation"><p data-tooltip="今天的聽寫">今天的聽寫</p></div>';
  const host = document.querySelector("section")!, dictation = document.querySelector<HTMLElement>(".page-dictation")!;
  messageTooltip(host); messageTooltip(dictation);
  const tip = host.querySelector<HTMLElement>('[role="tooltip"]')!;
  host.querySelector("p")!.dispatchEvent(new Event("pointerover", { bubbles: true }));
  expect(tip.hidden).toBe(true);
  host.querySelector("button")!.dispatchEvent(new Event("pointerover", { bubbles: true }));
  expect(tip.hidden).toBe(false);
  expect(tip.textContent).toBe("停止");
  dictation.querySelector("p")!.dispatchEvent(new Event("pointerover", { bubbles: true }));
  expect(dictation.querySelector<HTMLElement>('[role="tooltip"]')!.hidden).toBe(false);
});

test("the browser's own title is taken away under the pointer when it only repeats the words", () => {
  document.body.innerHTML = '<section><span id="echo" title="研究摘要.md">研究摘要.md</span><button id="icon" title="新增"><svg></svg></button></section>';
  dropEchoTitles(document.querySelector("section")!);
  for (const id of ["echo", "icon"]) document.getElementById(id)!.dispatchEvent(new Event("pointerover", { bubbles: true }));
  expect(document.getElementById("echo")!.hasAttribute("title")).toBe(false);
  expect(document.getElementById("icon")!.getAttribute("title")).toBe("新增");
});

test("typing outside the sidebar hides its tooltip until an intentional hover or focus", async () => {
  document.body.innerHTML = '<section><span data-tooltip="Working">Face</span></section><textarea></textarea>';
  const host = document.querySelector("section")!, face = host.querySelector("span")!;
  messageTooltip(host);
  const tip = host.querySelector<HTMLElement>('[role="tooltip"]')!;
  const measure = vi.spyOn(face, "getBoundingClientRect");
  face.dispatchEvent(new Event("pointerover", {bubbles:true}));
  expect(tip.hidden).toBe(false);
  measure.mockClear();
  document.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", {key:"a", bubbles:true}));
  face.dataset.tooltip = "Waiting";
  face.dispatchEvent(new Event("pointerover", {bubbles:true}));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(tip.hidden).toBe(true);
  expect(measure).not.toHaveBeenCalled();
  face.dispatchEvent(new MouseEvent("pointermove", {bubbles:true, movementX:1}));
  expect(tip.hidden).toBe(false);
  expect(measure).toHaveBeenCalledTimes(1);
  document.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", {key:"b", bubbles:true}));
  face.dispatchEvent(new Event("focusin", {bubbles:true}));
  expect(tip.hidden).toBe(false);
  measure.mockRestore();
});

test("moving within an animated tooltip target does not measure it again", () => {
  document.body.innerHTML = '<section><span data-tooltip="Working"><i>One</i><b>Two</b></span></section>';
  const host = document.querySelector("section")!, face = host.querySelector("span")!;
  messageTooltip(host);
  const measure = vi.spyOn(face, "getBoundingClientRect");
  face.firstElementChild!.dispatchEvent(new Event("pointerover", {bubbles:true}));
  expect(measure).toHaveBeenCalledTimes(1);
  face.firstElementChild!.dispatchEvent(new MouseEvent("pointerout", {bubbles:true, relatedTarget:face.lastElementChild}));
  face.lastElementChild!.dispatchEvent(new Event("pointerover", {bubbles:true}));
  expect(host.querySelector<HTMLElement>('[role="tooltip"]')!.hidden).toBe(false);
  expect(measure).toHaveBeenCalledTimes(1);
  face.dispatchEvent(new MouseEvent("pointerout", {bubbles:true, relatedTarget:host}));
  expect(host.querySelector<HTMLElement>('[role="tooltip"]')!.hidden).toBe(true);
  measure.mockRestore();
});

test("the armed Escape hint replaces the hovered or focused Stop tooltip", () => {
  document.body.innerHTML = '<section><button data-tooltip="Stop" aria-label="Stop"><svg></svg></button></section>';
  const host = document.querySelector("section")!, button = host.querySelector("button")!;
  messageTooltip(host);
  const tooltip = host.querySelector<HTMLElement>('[role="tooltip"]')!;
  button.dispatchEvent(new Event("pointerover", { bubbles: true }));
  expect(tooltip.hidden).toBe(false);
  button.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  button.dataset.cancelArmed = "true";
  for (const type of ["pointerover", "focusin"]) {
    button.dispatchEvent(new Event(type, { bubbles: true }));
    expect(tooltip.hidden).toBe(true);
    expect(button.hasAttribute("aria-describedby")).toBe(false);
  }
  delete button.dataset.cancelArmed;
  button.dispatchEvent(new Event("pointerover", { bubbles: true }));
  expect(tooltip.hidden).toBe(false);
});

test("a header hover opens below its avatar and remains clear of the window chrome", () => {
  document.body.innerHTML = '<section><header class="mb-head"><span data-tooltip="Checking a sample">Face</span></header></section>';
  const host = document.querySelector("section")!, face = host.querySelector<HTMLElement>("span")!;
  messageTooltip(host);
  const tip = host.querySelector<HTMLElement>('[role="tooltip"]')!;
  vi.spyOn(face, "getBoundingClientRect").mockReturnValue({left: 300, top: 36, right: 328, bottom: 64, width: 28, height: 28} as DOMRect);
  vi.spyOn(tip, "getBoundingClientRect").mockReturnValue({width: 150, height: 28} as DOMRect);
  face.dispatchEvent(new Event("pointerover", {bubbles: true}));
  expect(Number.parseFloat(tip.style.top)).toBeGreaterThanOrEqual(70);
  expect(document.activeElement).not.toBe(face);
  vi.restoreAllMocks();
});

test("a hover near the top stays below its target and completely inside the viewport", () => {
  document.body.innerHTML = '<section><span data-tooltip="Checking a sample">Face</span></section>';
  const host = document.querySelector("section")!, face = host.querySelector<HTMLElement>("span")!;
  messageTooltip(host);
  const tip = host.querySelector<HTMLElement>('[role="tooltip"]')!;
  vi.spyOn(face, "getBoundingClientRect").mockReturnValue({left: 2, top: 10, right: 30, bottom: 38, width: 28, height: 28} as DOMRect);
  vi.spyOn(tip, "getBoundingClientRect").mockReturnValue({width: 150, height: 28} as DOMRect);
  face.dispatchEvent(new Event("pointerover", {bubbles: true}));
  expect(Number.parseFloat(tip.style.top)).toBeGreaterThanOrEqual(38 + 6);
  expect(Number.parseFloat(tip.style.top) + 28).toBeLessThanOrEqual(innerHeight - 8);
  vi.restoreAllMocks();
});

test("a face's live action is a tip in the open list and left to the card on the rail, where a button beside the faces keeps its own", async () => {
  document.body.innerHTML = '<section><button class="mb-row"><b>Sample</b><span data-presence-member="1" data-tooltip="Checking">Face</span></button><button class="rz-entry"><span data-tooltip="Checking">Face</span></button><button id="own" data-tooltip="Update">Icon</button></section>';
  const host = document.querySelector("section")!, faces = [...host.querySelectorAll<HTMLElement>("span")];
  messageTooltip(host);
  const tip = host.querySelector<HTMLElement>('[role="tooltip"]')!;
  const said = (at: Element): string | null => { at.dispatchEvent(new Event("pointerover", {bubbles: true})); return tip.hidden ? null : tip.textContent; };
  expect(faces.map(said)).toEqual(["Checking", "Checking"]);
  faces[1]!.dataset.tooltip = "Waiting for a colleague";
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(tip.textContent).toBe("Waiting for a colleague");
  document.documentElement.setAttribute("data-sidebar-collapsed", "");
  expect(said(faces[1]!)).toBeNull();
  expect(faces.map(said)).toEqual([null, null]);
  expect(said(host.querySelector("#own")!)).toBe("Update");
  document.documentElement.removeAttribute("data-sidebar-collapsed");
});

test("a native title yields to a popover until the pointer leaves and keeps its accessible label", () => {
  document.body.innerHTML = '<section><button title="Save" aria-label="Save"><svg></svg></button></section>';
  const host = document.querySelector("section")!, button = host.querySelector("button")!;
  const enter = () => button.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  const leave = () => button.dispatchEvent(new PointerEvent("pointerleave"));
  dropEchoTitles(host);
  enter();
  expect(button.title).toBe("Save");
  try {
    openPopover(button, "", { className: "menu", role: "dialog" });
    expect(button.title).toBe("");
    expect(button.getAttribute("aria-label")).toBe("Save");
    leave();
    expect(button.title).toBe("Save");
    enter();
    expect(button.title).toBe("");
    button.title = "Saved";
    leave();
    expect(button.title).toBe("Saved");
  } finally { closeMenu(); }
});

test("a chart's native value yields to a menu without losing the point's accessible name", () => {
  document.body.innerHTML = '<section><button data-tooltip="Copy"></button><svg aria-label="Visits by day"><title>Visits</title><rect tabindex="0"><title>Mon, 3 visits</title></rect></svg></section>';
  const host = document.querySelector("section")!, button = host.querySelector("button")!;
  const chart = host.querySelector("svg")!, point = host.querySelector("rect")!, value = point.querySelector("title")!;
  dropEchoTitles(host);
  messageTooltip(host);
  const enter = (at: Element) => at.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  enter(button);
  expect(host.querySelector('[role="tooltip"]:not([hidden])')).not.toBeNull();
  enter(point);
  expect(host.querySelector('[role="tooltip"]:not([hidden])')).toBeNull();
  expect(value.textContent).toBe("Mon, 3 visits");
  try {
    openPopover(button, "", { className: "menu", role: "menu" });
    expect(value.textContent).toBe("");
    expect(point.getAttribute("aria-label")).toBe("Mon, 3 visits");
    point.dispatchEvent(new PointerEvent("pointerleave"));
    expect(value.textContent).toBe("Mon, 3 visits");
    expect(point.hasAttribute("aria-label")).toBe(false);
    enter(chart);
    expect(chart.firstElementChild!.textContent).toBe("");
    expect(chart.getAttribute("aria-label")).toBe("Visits by day");
    chart.dispatchEvent(new PointerEvent("pointerleave"));
    expect(chart.firstElementChild!.textContent).toBe("Visits");
  } finally { closeMenu(); }
});

test("cut menu names and control hints survive while outside tips stay silent", () => {
  const host = document.body.appendChild(document.createElement("section"));
  const trigger = host.appendChild(document.createElement("button"));
  trigger.title = "Outside hint";
  const menu = openPopover(trigger, '<button title="Example name"><span class="mt">Example name</span></button><button title="Use more time">Persistent</button><button data-tooltip="Read more" aria-describedby="details">Help</button>', { role: "menu", className: "menu" });
  dropEchoTitles(menu);
  dropEchoTitles(host);
  messageTooltip(menu);
  const [name, control, help] = menu.querySelectorAll("button");
  const line = name.querySelector("span")!;
  let width = 100;
  Object.defineProperties(line, { clientWidth: { get: () => width }, scrollWidth: { value: 100 } });
  const over = (target: Element) => target.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  try {
    over(line);
    expect(name.hasAttribute("title")).toBe(false);
    name.dispatchEvent(new PointerEvent("pointerleave"));
    width = 50;
    over(line);
    expect(name.title).toBe("Example name");
    over(control);
    expect(control.title).toBe("Use more time");
    over(trigger);
    expect(trigger.title).toBe("");
    help.focus();
    const tip = menu.querySelector<HTMLElement>('[role="tooltip"]')!;
    expect(tip.hidden).toBe(false);
    expect(help.getAttribute("aria-describedby")).toBe("details " + tip.id);
    closeMenu();
    expect(help.getAttribute("aria-describedby")).toBe("details");
  } finally { closeMenu(); host.remove(); }
});

test("a cut app description yields on first hover and stays silent until the pointer leaves", () => {
  document.body.innerHTML = '<section><button data-cut-tip><i></i><span class="ds">A long description</span></button></section>';
  const host = document.querySelector("section")!, row = host.querySelector("button")!, line = row.querySelector("span")!;
  Object.defineProperties(line, { clientWidth: { value: 50 }, scrollWidth: { value: 100 } });
  dropEchoTitles(host);
  const over = () => line.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  const leave = () => row.dispatchEvent(new PointerEvent("pointerleave"));
  dismissTip();
  const notice = vi.spyOn(toaster, "visible", "get").mockReturnValue(true);
  line.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, relatedTarget: row.querySelector("i") }));
  expect(row.title).toBe("");
  leave();
  over();
  expect(row.title).toBe("");
  notice.mockRestore();
  over();
  expect(row.title).toBe("");
  leave();
  const other = vi.fn();
  claimTip(other);
  over();
  expect(row.title).toBe("");
  expect(other).not.toHaveBeenCalled();
  releaseTip(other);
  leave();
  try {
    openPopover(row, "", { className: "menu", role: "dialog" });
    over();
    expect(row.title).toBe("");
  } finally { closeMenu(); }
  leave();
  expect(row.hasAttribute("title")).toBe(false);
  over();
  expect(row.title).toBe("A long description");
  dismissTip();
  over();
  expect(row.title).toBe("");
  leave();
});
