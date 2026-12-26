// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { followLines, keepReadingPlace } from "./reading-place";
import { messageClipboardHTML, replyContentHTML } from "./message-content";
import { anchorNodes, firstBelow, followRichScroll, mountRichContent, preserveRichScroll, releaseRichScroll, richScrollFollows } from "./message-rich";
import { copyButton, copyRich } from "./ui";
import { renderDiagram } from "./message-diagram";
import { openDialog } from "./member-dialogs";
import { t } from "./i18n";
vi.mock("./member-dialogs", () => ({ openDialog: vi.fn((options: { body: string; tools?: string }) => {
  const el = document.createElement("div");
  el.innerHTML = `<div class="mb-dlg-head">${options.tools ?? ""}</div><div class="mb-dlg-body">${options.body}</div>`;
  document.body.append(el);
  return { el, close: vi.fn() };
}) }));
vi.mock("./message-highlight", () => ({ highlight: () => '<span>Highlighted code</span>' }));
vi.mock("./message-diagram", () => ({ renderDiagram: vi.fn(async () => '<svg><path d="M0 0L1 1" /></svg>') }));
vi.mock("./ui", async importOriginal => ({ ...await importOriginal<typeof import("./ui")>(), copyButton: vi.fn(async () => {}), copyRich: vi.fn(async () => {}) }));
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test("completed code highlighting needs no layout on ordinary reply mutations", async () => {
  const root = document.createElement("div"); document.body.append(root);
  root.innerHTML = replyContentHTML('```python\nprint(1)\n```');
  const geometry = vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(0,0,600,400));
  vi.spyOn(root.querySelector('.message-code')!, "getBoundingClientRect").mockReturnValue(new DOMRect(0,0,600,40));
  mountRichContent(root);
  await vi.waitFor(() => expect(root.querySelector('[data-highlighted="true"]')).not.toBeNull());
  await new Promise(requestAnimationFrame);
  geometry.mockClear();
  for (let index = 0; index < 20; index++) root.append(document.createElement("p"));
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
  expect(geometry).not.toHaveBeenCalled();
});

test("code colored while the thread follows its bottom keeps the bottom in the step it is colored, without waiting for a frame or a resize report", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const root = document.createElement("div"); document.body.append(root);
  root.innerHTML = replyContentHTML('```python\nprint(1)\n```');
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(0,0,600,400));
  vi.spyOn(root.querySelector('.message-code')!, "getBoundingClientRect").mockReturnValue(new DOMRect(0,0,600,40));
  const writes: number[] = [];
  Object.defineProperty(root, "scrollTop", { configurable: true, get: () => 0, set: (value: number) => { writes.push(value); } });
  mountRichContent(root);
  await vi.waitFor(() => expect(root.querySelector('[data-highlighted="true"]')).not.toBeNull());
  expect(writes).toEqual([1e9]);
  await new Promise(requestAnimationFrame);
  expect(writes).toEqual([1e9]);
});

test("ordinary reply mutations do not remeasure pending offscreen code", async () => {
  const root = document.createElement("div"); document.body.append(root);
  root.innerHTML = replyContentHTML('```python\nprint(1)\n```');
  const geometry = vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(0,0,600,400));
  vi.spyOn(root.querySelector('.message-code')!, "getBoundingClientRect").mockReturnValue(new DOMRect(0,-2000,600,40));
  mountRichContent(root);
  geometry.mockClear();
  for (let index = 0; index < 20; index++) root.append(document.createElement("p"));
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
  expect(geometry).not.toHaveBeenCalled();
  expect(root.querySelector('[data-highlighted="true"]')).toBeNull();
});

test("a code block of a turn marked far by a held edge is not read, and is colored once the mark is gone", async () => {
  const root = document.createElement("div"); document.body.append(root);
  root.innerHTML = '<ol class="thread"><li data-far></li></ol>';
  const turn = root.querySelector("li")!;
  turn.innerHTML = replyContentHTML('```python\nprint(1)\n```');
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 400));
  const block = vi.spyOn(root.querySelector(".message-code")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 10, 600, 40));
  mountRichContent(root);
  expect(block).not.toHaveBeenCalled();
  turn.removeAttribute("data-far");
  root.dispatchEvent(new CustomEvent("conversation-near-bottom", { detail: false }));
  await vi.waitFor(() => expect(root.querySelector('[data-highlighted="true"]')).not.toBeNull());
});

test("a diagram retains its render across text updates and rerenders for changed theme tokens", async () => {
  const root = document.createElement("div"); document.body.append(root);
  root.style.setProperty('--text', 'rgb(1, 2, 3)');
  root.innerHTML = replyContentHTML('```mermaid\nflowchart LR\n  Alpha --> Beta\n```');
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(0,0,600,400));
  vi.spyOn(root.querySelector('.message-code')!, "getBoundingClientRect").mockReturnValue(new DOMRect(0,0,600,40));
  const before = vi.mocked(renderDiagram).mock.calls.length;
  mountRichContent(root);
  await vi.waitFor(() => expect(vi.mocked(renderDiagram).mock.calls.length).toBe(before + 1));
  root.append(document.createElement('p'));
  await new Promise(requestAnimationFrame);
  expect(vi.mocked(renderDiagram).mock.calls.length).toBe(before + 1);
  root.style.setProperty('--text', 'rgb(4, 5, 6)');
  document.documentElement.dataset.theme = 'dark';
  await vi.waitFor(() => expect(vi.mocked(renderDiagram).mock.calls.length).toBe(before + 2));
  delete document.documentElement.dataset.theme;
});

test("a diagram is drawn in the colours painted where it stands, a mixed one too, in a form the drawing knows", async () => {
  const root = document.createElement("div"); document.body.append(root);
  root.innerHTML = replyContentHTML("```mermaid\nflowchart LR\n  Painted --> Here\n```");
  const block = root.querySelector<HTMLElement>(".message-code")!;
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 400));
  vi.spyOn(block, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 40));
  const painted: Record<string, string> = { "var(--panel)": "rgb(241, 241, 241)", "var(--surface-2)": "color(srgb 0.909804 0.909804 0.909804)", "var(--text)": "rgb(28, 28, 28)", "var(--text-2)": "rgb(82, 82, 82)", "var(--edge)": "color(srgb 0.878431 0.878431 0.878431)" };
  const real = window.getComputedStyle.bind(window);
  const spy = vi.spyOn(window, "getComputedStyle").mockImplementation((node, pseudo) => {
    const color = node.parentElement === block && painted[(node as HTMLElement).style?.color];
    return color ? { color } as CSSStyleDeclaration : real(node, pseudo);
  });
  const before = vi.mocked(renderDiagram).mock.calls.length;
  mountRichContent(root);
  await vi.waitFor(() => expect(vi.mocked(renderDiagram).mock.calls.length).toBe(before + 1));
  expect(vi.mocked(renderDiagram).mock.lastCall![1]).toEqual({ panel: "rgb(241, 241, 241)", surface: "#e8e8e8", text: "rgb(28, 28, 28)", muted: "rgb(82, 82, 82)", edge: "#e0e0e0" });
  expect(block.querySelector(":scope > i")).toBeNull();
  spy.mockRestore();
});

async function drawnDiagram(source: string): Promise<HTMLElement> {
  const root = document.createElement("div"); document.body.append(root);
  root.innerHTML = replyContentHTML("```mermaid\n" + source + "\n```");
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 400));
  vi.spyOn(root.querySelector(".message-code")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 40));
  mountRichContent(root);
  await vi.waitFor(() => expect(root.querySelector('.message-diagram[data-diagram-state="rendered"] .diagram-view svg')).not.toBeNull());
  return root;
}
const press = (target: Element, at: [number, number], to = at): void => {
  target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: at[0], clientY: at[1], button: 0 }));
  target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: to[0], clientY: to[1], detail: 1 }));
};
const opened = (): number => vi.mocked(openDialog).mock.calls.filter(([options]) => options.cls?.includes("diagram-dialog")).length;

test("a press anywhere on a drawn diagram's chart opens it larger, and the header's icons keep their own actions", async () => {
  const pending = document.createElement("div"); document.body.append(pending);
  pending.innerHTML = replyContentHTML("```mermaid\nflowchart LR\n  Writing -->");
  expect(pending.querySelector(".diagram-view")!.matches('[role], [tabindex], [data-rich-act]')).toBe(false);

  const root = await drawnDiagram("flowchart LR\n  Press --> Opens");
  const view = root.querySelector<HTMLElement>(".diagram-view")!;
  expect(view.getAttribute("role")).toBe("button");
  expect(view.tabIndex).toBe(0);
  expect(view.getAttribute("aria-label")).toBe(t("chat.diagramOpen"));
  expect(view.hasAttribute("title")).toBe(false);
  vi.mocked(openDialog).mockClear();

  root.querySelector<HTMLButtonElement>('[data-rich-act="copy-source"]')!.click();
  expect(copyButton).toHaveBeenLastCalledWith(expect.any(HTMLElement), "flowchart LR\n  Press --> Opens");
  root.querySelector<HTMLButtonElement>('[data-rich-act="view-source"]')!.click();
  expect(root.querySelector<HTMLElement>(".message-diagram pre")!.hidden).toBe(false);
  press(root.querySelector(".message-diagram .rich-head")!, [580, 12]);
  expect(opened()).toBe(0);

  press(view.querySelector("path")!, [120, 60]);
  expect(opened()).toBe(1);
  const options = vi.mocked(openDialog).mock.calls[0]![0];
  expect(options.title).toBe(t("chat.diagram"));
  expect(options.body).toContain("<svg");
  expect(options.body).not.toContain("data-rich-act");
  press(view, [8, 8]);
  expect(opened()).toBe(2);
  root.querySelector<HTMLButtonElement>('[data-rich-act="expand"]')!.click();
  expect(opened()).toBe(3);
});

test("a press that moved, or that selected words of the chart, does not open the diagram", async () => {
  vi.mocked(renderDiagram).mockResolvedValueOnce('<svg viewBox="0 0 200 100"><text>Selectable words</text></svg>');
  const root = await drawnDiagram("flowchart LR\n  Select --> Words");
  const view = root.querySelector<HTMLElement>(".diagram-view")!, words = view.querySelector("text")!;
  vi.mocked(openDialog).mockClear();
  press(words, [40, 40], [90, 42]);
  expect(opened()).toBe(0);
  root.querySelector<HTMLButtonElement>('[data-rich-act="view-source"]')!.click();
  getSelection()!.selectAllChildren(root.querySelector("pre")!);
  press(words, [40, 40]);
  expect(opened()).toBe(0);
  getSelection()!.selectAllChildren(words);
  press(words, [40, 40]);
  expect(opened()).toBe(1);
  getSelection()!.removeAllRanges();
  press(words, [40, 40], [42, 41]);
  expect(opened()).toBe(2);
});

test("Enter or Space on the focused chart opens the diagram larger, and other keys do not", async () => {
  const root = await drawnDiagram("flowchart LR\n  Keys --> Open");
  const view = root.querySelector<HTMLElement>(".diagram-view")!;
  vi.mocked(openDialog).mockClear();
  view.focus();
  for (const key of ["Tab", "a", "ArrowDown"]) view.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  expect(opened()).toBe(0);
  const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  view.dispatchEvent(enter);
  expect(opened()).toBe(1);
  expect(enter.defaultPrevented).toBe(true);
  const space = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
  view.dispatchEvent(space);
  expect(opened()).toBe(2);
  expect(space.defaultPrevented).toBe(true);
});

test("the end of an older mounted window is not the newest conversation turn", () => {
  const root = document.createElement("div"); root.dataset.windowLater = "80";
  document.body.append(root);
  Object.defineProperties(root, { scrollHeight: {value:600}, clientHeight: {value:300} });
  root.scrollTop = 300;
  expect(richScrollFollows(root)).toBe(false);
});

test("the shared end observer keeps automatic following free of scroll geometry reads", async () => {
  vi.stubGlobal("IntersectionObserver", class {});
  const root = document.createElement("div");
  root.innerHTML = '<div class="conversation-end"></div>';
  document.body.append(root);
  preserveRichScroll(root, () => {});
  await new Promise(requestAnimationFrame);
  root.dispatchEvent(new CustomEvent("conversation-near-bottom", { detail: true }));
  const read = vi.fn(() => { throw new Error("Unexpected following geometry read"); });
  Object.defineProperties(root, {
    scrollTop: { get: read, set: () => {} },
    scrollHeight: { get: read },
    clientHeight: { get: read },
  });
  for (let index = 0; index < 20; index++) root.dispatchEvent(new Event("scroll"));
  preserveRichScroll(root, () => root.append(document.createElement("div")));
  await new Promise(requestAnimationFrame);
  expect(read).not.toHaveBeenCalled();
});

test("following coalesces mutations and explicit navigation cancels an older correction", async () => {
  const root = document.createElement("div");
  root.innerHTML = '<div class="ra-col"><ol class="thread"></ol></div>';
  document.body.append(root);
  const write = vi.fn();
  Object.defineProperty(root, "scrollTop", { get: () => 0, set: write });
  richScrollFollows(root);
  for (let index = 0; index < 20; index++) preserveRichScroll(root, () => {});
  await new Promise(requestAnimationFrame);
  expect(write).toHaveBeenCalledExactlyOnceWith(1e9);
  preserveRichScroll(root, () => {});
  releaseRichScroll(root);
  await new Promise(requestAnimationFrame);
  expect(write).toHaveBeenCalledTimes(1);
  followRichScroll(root);
  await new Promise(requestAnimationFrame);
  expect(write).toHaveBeenCalledTimes(2);
});

test("a remote Markdown image has no source or request until its explicit load click and omits the referrer", () => {
  const root = document.createElement("div"); document.body.append(root);
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue({ width: 600, top: 0 } as DOMRect);
  root.innerHTML = replyContentHTML('![Preview](https://images.example/private.png?synthetic=secret)');
  mountRichContent(root);
  expect(root.querySelector("img,[src]")).toBeNull();
  expect(root.querySelector("a")).toBeNull();
  root.querySelector<HTMLButtonElement>('[data-rich-act="load-image"]')!.click();
  const image = root.querySelector("img")!;
  expect(image.src).toBe("https://images.example/private.png?synthetic=secret");
  expect(image.referrerPolicy).toBe("no-referrer");
  expect(root.querySelector('[data-rich-act="expand-image"]')).not.toBeNull();
});

test("asynchronous rich content follows latest but preserves the reader's visible anchor away from bottom", async () => {
  const root = document.createElement("div"), anchor = document.createElement("div"); anchor.className = "message-text";
  root.append(anchor); document.body.append(root);
  Object.defineProperties(root, { scrollHeight: { configurable: true, value: 1800 }, clientHeight: { value: 500 } });
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue({ top: 0 } as DOMRect);
  let offset = 10; vi.spyOn(anchor, "getBoundingClientRect").mockImplementation(() => ({ top: offset, bottom: offset + 30 } as DOMRect));
  root.scrollTop = 200;
  preserveRichScroll(root, () => { offset = 110; });
  await new Promise(requestAnimationFrame);
  expect(root.scrollTop).toBe(300);
  root.scrollTop = 1300; root.dispatchEvent(new Event("scroll"));
  await new Promise(requestAnimationFrame);
  preserveRichScroll(root, () => Object.defineProperty(root, "scrollHeight", { value: 2000 }));
  await new Promise(requestAnimationFrame);
  expect(root.scrollTop).toBe(1e9);
});

test("a picture growing under the header fade keeps the readable reply in place", () => {
  const root = document.createElement("div");
  root.innerHTML = '<ol class="thread"><li class="tn"><div class="rich-block"></div><div class="message-text">Reply</div></li></ol>';
  document.body.append(root);
  Object.defineProperties(root, { scrollHeight: { value: 1800 }, clientHeight: { value: 500 } });
  root.getBoundingClientRect = () => new DOMRect(0, 0, 600, 500);
  root.style.scrollPaddingTop = "104px";
  root.scrollTop = 200;
  const turn = root.querySelector("li")!;
  turn.getBoundingClientRect = () => new DOMRect(0, -20, 500, 400);
  let growth = 0;
  turn.firstElementChild!.getBoundingClientRect = () => new DOMRect(0, -20, 500, 80 + growth);
  turn.lastElementChild!.getBoundingClientRect = () => new DOMRect(0, 108 + growth, 500, 80);
  preserveRichScroll(root, () => { growth = 120; }, true);
  expect(root.scrollTop).toBe(320);
});

test("repainting a streaming reply above the reader restores the same persisted turn and content anchor", async () => {
  const root = document.createElement("div"); root.innerHTML = '<li class="tn" data-id="12"><div class="message-text">Still reading this reply</div></li>';
  document.body.append(root);
  Object.defineProperties(root, { scrollHeight: { value: 1800 }, clientHeight: { value: 500 } });
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue({ top: 0 } as DOMRect);
  vi.spyOn(root.querySelector('.message-text')!, "getBoundingClientRect").mockReturnValue({ top: 10, bottom: 40 } as DOMRect);
  root.scrollTop = 200;
  preserveRichScroll(root, () => {
    root.innerHTML = '<li class="tn" data-id="12"><div class="message-text">Still reading this reply</div></li>';
    vi.spyOn(root.querySelector('.message-text')!, "getBoundingClientRect").mockReturnValue({ top: 110, bottom: 140 } as DOMRect);
  });
  await new Promise(requestAnimationFrame);
  expect(root.scrollTop).toBe(300);
});

test("a reply that repeats a line and grows keeps the one the reader is at, not the first of the same words", async () => {
  const root = document.createElement("div"), table = "| Gym | Fee |\n| --- | --- |\n| A | 988 |";
  const text = [table, "Example:", "One", "---", "Example:", "Two", "---", "Example:", "Three", "---", "Four"].join("\n\n");
  const draw = (reply: string, moved: number): void => {
    root.innerHTML = `<li class="tn" data-id="12">${replyContentHTML(reply)}</li>`;
    [...root.querySelector(".message-text")!.children].forEach((piece, at) => vi.spyOn(piece, "getBoundingClientRect").mockImplementation(() => ({ top: at * 40 + moved - root.scrollTop, bottom: at * 40 + 30 + moved - root.scrollTop } as DOMRect)));
    vi.spyOn(root.firstElementChild!, "getBoundingClientRect").mockReturnValue({ top: -root.scrollTop, bottom: 2000 } as DOMRect);
  };
  document.body.append(root);
  Object.defineProperties(root, { scrollHeight: { value: 1800 }, clientHeight: { value: 500 } });
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue({ top: 0 } as DOMRect);
  draw(text, 0);
  for (const at of [7, 9]) {
    root.scrollTop = at * 40;
    root.dispatchEvent(new Event("scroll"));
    await new Promise(requestAnimationFrame);
    preserveRichScroll(root, () => draw(`${text}\n\nFive`, 16));
    await new Promise(requestAnimationFrame);
    expect(root.scrollTop).toBe(at * 40 + 16);
    draw(text, 0);
  }
});

test("repeated mutations retain one anchor without collecting or measuring the whole thread", async () => {
  const root = document.createElement("div");
  root.innerHTML = `<ol class="thread">${Array.from({ length: 150 }, (_, index) => `<li class="tn" data-id="${index}"><div class="message-text">Reply ${index}</div></li>`).join("")}</ol>`;
  document.body.append(root);
  Object.defineProperties(root, { scrollHeight: { configurable: true, value: 20000 }, clientHeight: { configurable: true, value: 500 } });
  root.scrollTop = 2000;
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue({ top: 0 } as DOMRect);
  const turns = [...root.querySelectorAll<HTMLElement>(".tn")];
  for (const [index, turn] of turns.entries()) vi.spyOn(turn, "getBoundingClientRect").mockReturnValue({ top: index * 100 - 2000, bottom: index * 100 - 1900 } as DOMRect);
  const anchor = turns[20]!.firstElementChild!;
  let top = 10;
  vi.spyOn(anchor, "getBoundingClientRect").mockImplementation(() => ({ top, bottom: top + 40 } as DOMRect));
  preserveRichScroll(root, () => {});
  const query = vi.spyOn(root, "querySelectorAll");
  const anchorRect = vi.mocked(anchor.getBoundingClientRect);
  anchorRect.mockClear();
  Object.defineProperties(root, {
    scrollHeight: { get: () => { throw new Error("Container height read during content update"); } },
    clientHeight: { get: () => { throw new Error("Container viewport read during content update"); } },
  });
  turns.forEach(turn => vi.mocked(turn.getBoundingClientRect).mockClear());
  for (let index = 0; index < 10; index++) preserveRichScroll(root, () => { top += 5; });
  expect(query).not.toHaveBeenCalled();
  expect(turns.reduce((count, turn) => count + vi.mocked(turn.getBoundingClientRect).mock.calls.length, 0)).toBe(0);
  await new Promise(requestAnimationFrame);
  expect(anchorRect).toHaveBeenCalledTimes(1);
  expect(root.scrollTop).toBe(2050);
});

test("a quote or search jump invalidates a queued latest correction", async () => {
  const root = document.createElement('div'); document.body.append(root);
  Object.defineProperties(root, { scrollHeight: {value:900}, clientHeight: {value:300} });
  root.scrollTop = 600;
  preserveRichScroll(root, () => {});
  releaseRichScroll(root);
  root.scrollTop = 120;
  preserveRichScroll(root, () => {});
  await new Promise(requestAnimationFrame);
  expect(root.scrollTop).toBe(120);
});

test("card copy actions copy a table as TSV and as a formatted table, and exact code source, without invoking a tool", async () => {
  const root = document.createElement("div"); document.body.append(root);
  root.innerHTML = replyContentHTML('| Name | Value |\n| --- | --- |\n| **Alpha** | `a|b` |\n\n```bash\necho "hello"\n```');
  mountRichContent(root);
  root.querySelector<HTMLButtonElement>('[data-rich-act="copy-table"]')!.click();
  await (vi.mocked(copyButton).mock.lastCall![1] as () => Promise<void>)();
  expect(copyRich).toHaveBeenLastCalledWith("Name\tValue\nAlpha\ta|b", "<table><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody><tr><td><strong>Alpha</strong></td><td><code>a|b</code></td></tr></tbody></table>");
  root.querySelector<HTMLButtonElement>('[data-rich-act="copy-source"]')!.click();
  expect(copyButton).toHaveBeenLastCalledWith(expect.any(HTMLElement), 'echo "hello"');
});

test("a table copies its rows in the order written, as words and as a table, and never its chart", async () => {
  const table = "| Gym | Fee |\n| --- | --- |\n| Gym B | 988 |\n| Gym A | 1,288 |\n| Gym C | 1680 |";
  const root = document.createElement("div"); document.body.append(root);
  root.innerHTML = replyContentHTML(table);
  mountRichContent(root);
  root.querySelector<HTMLElement>("th")!.click();
  root.querySelector<HTMLButtonElement>('[data-rich-act="copy-table"]')!.click();
  await (vi.mocked(copyButton).mock.lastCall![1] as () => Promise<void>)();
  const [words, html] = vi.mocked(copyRich).mock.lastCall! as [string, string];
  expect(words).toBe("Gym\tFee\nGym B\t988\nGym A\t1,288\nGym C\t1680");
  expect(html).toBe("<table><thead><tr><th>Gym</th><th>Fee</th></tr></thead><tbody><tr><td>Gym B</td><td>988</td></tr><tr><td>Gym A</td><td>1,288</td></tr><tr><td>Gym C</td><td>1680</td></tr></tbody></table>");
  expect(messageClipboardHTML(`Fees:\n\n${table}`)).toBe("<p>Fees:</p><table><thead><tr><th>Gym</th><th>Fee</th></tr></thead><tbody><tr><td>Gym B</td><td>988</td></tr><tr><td>Gym A</td><td>1,288</td></tr><tr><td>Gym C</td><td>1680</td></tr></tbody></table>");
});

test("an answer form has no copy button of its own and keeps its source for the message menu", () => {
  const root = document.createElement("div"); document.body.append(root);
  const source = '{"columns":[{"title":"Ready","cards":[{"title":"Review"}]}]}';
  root.innerHTML = replyContentHTML("```board\n" + source + "\n```");
  mountRichContent(root);
  const form = root.querySelector<HTMLElement>(".rich-form.message-board")!;
  expect(form.querySelector('.rich-head, [data-rich-act="copy-source"]')).toBeNull();
  expect(form.dataset.source).toBe(source);
});

test("the reading anchor in a bubble of words, a table and code is the piece in sight, while plain words, a card and the buttons are one piece each", () => {
  const scope = document.createElement("div");
  const name = (node: Element): string => node.classList.item(1) ?? node.classList.item(0) ?? node.localName;
  scope.innerHTML = replyContentHTML("Fees:\n\n| Gym | Fee |\n| --- | --- |\n| A | 988 |\n\nRun:\n\n```sh\nls\n```") + '<div class="message-actions"></div>';
  expect(anchorNodes(scope).map(name)).toEqual(["p", "message-table", "p", "message-code", "message-actions"]);
  scope.innerHTML = replyContentHTML("One\n\nTwo");
  expect(anchorNodes(scope).map(name)).toEqual(["p", "p"]);
  scope.innerHTML = replyContentHTML("One\n\n![map](https://images.example/map.png)\n\nTwo");
  expect(anchorNodes(scope).map(name)).toEqual(["p", "message-image", "p"]);
});

test("the reading anchor is found by halving, reading a few positions of a long thread instead of all", () => {
  const lines = Array.from({ length: 1000 }, (_, index) => {
    const line = document.createElement("p");
    line.getBoundingClientRect = vi.fn(() => new DOMRect(0, index * 40 - 20_000, 100, 40));
    return line;
  });
  expect(firstBelow(lines, 62)).toBe(lines[501]);
  expect(lines.reduce((reads, line) => reads + vi.mocked(line.getBoundingClientRect).mock.calls.length, 0)).toBeLessThanOrEqual(11);
  expect(firstBelow(lines, 1e9)).toBeUndefined();
  expect(firstBelow([], 0)).toBeUndefined();
});


test("scrolling reuses the observer's code list and only measures nearby blocks", () => {
  const root = document.createElement("div"); document.body.append(root);
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => { frames.push(callback); return frames.length; });
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 400));
  const blocks = Array.from({length: 1000}, (_, index) => {
    const block = document.createElement("div"); block.className = "message-code";
    vi.spyOn(block, "getBoundingClientRect").mockReturnValue(new DOMRect(0, index * 50 - 25_000, 600, 40));
    root.append(block); return block;
  });
  mountRichContent(root);
  blocks.forEach(block => vi.mocked(block.getBoundingClientRect).mockClear());
  const query = vi.spyOn(root, "querySelectorAll");
  for (let i = 0; i < 20; i++) root.dispatchEvent(new Event("scroll"));
  expect(frames).toHaveLength(1); frames.shift()!(0);
  expect(query.mock.calls.some(([selector]) => selector === ".message-code")).toBe(false);
  expect(blocks.reduce((count, block) => count + vi.mocked(block.getBoundingClientRect).mock.calls.length, 0)).toBeLessThan(40);
});

function stickThread(view = { height: 2000, client: 600, top: 1400 }, parent = document.body as HTMLElement) {
  let resized: () => void = () => {};
  const watched: Element[] = [];
  vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { resized = callback; } observe(node: Element) { watched.push(node); } disconnect() {} });
  vi.stubGlobal("IntersectionObserver", class {});
  const root = document.createElement("div");
  root.innerHTML = '<div class="ra-col"><ol class="thread"></ol></div><span class="conversation-end"></span>';
  parent.append(root);
  Object.defineProperties(root, {
    scrollHeight: { configurable: true, get: () => view.height },
    clientHeight: { configurable: true, get: () => view.client },
    scrollTop: { configurable: true, get: () => view.top, set: (value: number) => { view.top = Math.max(0, Math.min(value, view.height - view.client)); } },
  });
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue({ top: 0 } as DOMRect);
  richScrollFollows(root);
  const gap = (): number => view.height - view.top - view.client;
  const change = (next: Partial<typeof view>): void => { Object.assign(view, next); view.top = Math.min(view.top, view.height - view.client); resized(); };
  const scroll = async (top: number): Promise<void> => { root.scrollTop = top; root.dispatchEvent(new Event("scroll")); await new Promise(requestAnimationFrame); };
  return { root, view, watched, gap, change, scroll };
}

test("a thread at its bottom stays there through every change of its height or its scroller's, in the frame of the change", () => {
  const thread = stickThread();
  expect(thread.watched).toEqual([thread.root, thread.root.querySelector(".ra-col"), thread.root.querySelector(".conversation-end")]);
  for (const next of [{ height: 2272 }, { height: 2316 }, { height: 2290 }, { client: 520 }, { client: 640 }, { height: 2900, client: 560 }]) {
    thread.change(next);
    expect(thread.gap()).toBe(0);
  }
});

test("the stick to the bottom writes a clamped position and reads no container geometry", () => {
  const thread = stickThread();
  const read = vi.fn(() => { throw new Error("Unexpected geometry read while following"); });
  const write = vi.fn();
  Object.defineProperties(thread.root, { scrollTop: { get: read, set: write }, scrollHeight: { get: read }, clientHeight: { get: read } });
  for (let index = 0; index < 5; index++) thread.change({});
  expect(write.mock.calls).toEqual(Array.from({ length: 5 }, () => [1e9]));
  expect(read).not.toHaveBeenCalled();
});

test("a thread the owner scrolled up stays where they read, near the bottom or far from it, until they are back at its bottom", async () => {
  const thread = stickThread();
  thread.root.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
  thread.change({ height: 2040 });
  expect(thread.view.top).toBe(1400);
  await thread.scroll(1370);
  thread.root.dispatchEvent(new CustomEvent("conversation-near-bottom", { detail: true }));
  thread.change({ height: 2300 });
  thread.change({ client: 520 });
  expect(thread.view.top).toBe(1370);
  expect(richScrollFollows(thread.root)).toBe(false);
  await thread.scroll(1780);
  expect(richScrollFollows(thread.root)).toBe(true);
  thread.change({ height: 2500 });
  expect(thread.gap()).toBe(0);
});

test("a place in the middle that a width change put back is the owner's: the end in view for a moment does not make the thread follow", async () => {
  const thread = stickThread({ height: 7000, client: 600, top: 4600 });
  thread.change({ height: 5100 });
  thread.root.dispatchEvent(new CustomEvent("conversation-near-bottom", { detail: true }));
  thread.root.scrollTop = 3360;
  thread.root.dispatchEvent(new CustomEvent("conversation-hold"));
  expect(richScrollFollows(thread.root)).toBe(false);
  thread.change({ height: 5120 });
  thread.root.dispatchEvent(new CustomEvent("conversation-near-bottom", { detail: true }));
  thread.change({ height: 5140 });
  expect(thread.view.top).toBe(3360);
  await thread.scroll(4540);
  expect(richScrollFollows(thread.root)).toBe(true);
});

test("content that lands late keeps the place in the step it lands, at the bottom and where the owner reads higher up", () => {
  const thread = stickThread({ height: 4000, client: 600, top: 3400 });
  preserveRichScroll(thread.root, () => { thread.view.height = 4012; }, true);
  expect(thread.gap()).toBe(0);
  thread.root.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
  thread.root.scrollTop = 2000;
  const list = thread.root.querySelector(".thread")!;
  list.innerHTML = '<li class="tn" data-id="1"><div class="message-text">Above</div></li><li class="tn" data-id="2"><div class="message-text">Read</div></li>';
  let grown = 0;
  const at = (node: Element, top: () => number): void => { vi.spyOn(node, "getBoundingClientRect").mockImplementation(() => ({ top: top() - thread.view.top, bottom: top() + 80 - thread.view.top } as DOMRect)); };
  const [above, read] = list.querySelectorAll(".tn");
  at(above!, () => 1500); at(above!.firstElementChild!, () => 1500);
  at(read!, () => 2100 + grown); at(read!.firstElementChild!, () => 2100 + grown);
  preserveRichScroll(thread.root, () => { grown = 12; thread.view.height = 4024; }, true);
  expect(thread.view.top).toBe(2012);
  expect(richScrollFollows(thread.root)).toBe(false);
});

test("a scroll still going up does not take the bottom again, a thread that cannot scroll is not let go, and the latest button follows", async () => {
  const thread = stickThread();
  thread.root.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp", bubbles: true }));
  await thread.scroll(1399);
  expect(richScrollFollows(thread.root)).toBe(false);
  thread.root.dispatchEvent(new Event("conversation-latest"));
  expect(richScrollFollows(thread.root)).toBe(true);
  thread.change({ height: 2400 });
  expect(thread.gap()).toBe(0);
  const field = document.createElement("textarea"); thread.root.querySelector(".thread")!.append(field);
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
  expect(richScrollFollows(thread.root)).toBe(true);
  const short = stickThread({ height: 400, client: 600, top: 0 });
  short.root.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
  short.change({ height: 900 });
  expect(short.gap()).toBe(0);
});

test("a thread the owner scrolled up that comes to its bottom by getting shorter follows again", async () => {
  const thread = stickThread();
  thread.root.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
  await thread.scroll(1300);
  expect(richScrollFollows(thread.root)).toBe(false);
  thread.change({ height: 1500 });
  thread.root.dispatchEvent(new Event("scroll"));
  await new Promise(requestAnimationFrame);
  expect(richScrollFollows(thread.root)).toBe(true);
  thread.change({ height: 1800 });
  expect(thread.gap()).toBe(0);
});

function arrive(thread: ReturnType<typeof stickThread>, html: string, at: number, where: InsertPosition = "beforeend"): HTMLElement {
  const list = thread.root.querySelector(".thread")!;
  preserveRichScroll(thread.root, () => list.insertAdjacentHTML(where, html));
  const replies = list.querySelectorAll<HTMLElement>('[data-reply="true"], .au-room-message > .ra');
  const reply = where === "afterbegin" ? replies[0]! : replies[replies.length - 1]!;
  vi.spyOn(reply, "getBoundingClientRect").mockImplementation(() => ({ top: at - thread.view.top } as DOMRect));
  return reply;
}
const TURN = '<li class="tn" data-id="7"><div class="me"><div class="chat-message owner-message" data-message="question">Hi</div></div></li>';
const REPLY = (seq: number, words = "Start") => `<div data-seq="${seq}"><div class="chat-message" data-message="${seq}" data-reply="true"><div class="message-text">${words}</div></div></div>`;

const tallReply = (asked: number) => {
  const thread = stickThread();
  thread.root.querySelector(".thread")!.innerHTML = TURN;
  const list = thread.root.querySelector(".thread")!;
  vi.spyOn(list.querySelector<HTMLElement>(".me")!, "getBoundingClientRect").mockImplementation(() => ({ top: asked - thread.view.top } as DOMRect));
  preserveRichScroll(thread.root, () => list.querySelector(".tn")!.insertAdjacentHTML("beforeend", REPLY(3)));
  vi.spyOn(list.querySelector<HTMLElement>('[data-reply="true"]')!, "getBoundingClientRect").mockImplementation(() => ({ top: 1950 - thread.view.top } as DOMRect));
  thread.change({ height: 2300 });
  expect(thread.gap()).toBe(0);
  expect(richScrollFollows(thread.root)).toBe(true);
  thread.change({ height: 2700 });
  return thread;
};

test("a new reply taller than the view stops with the owner's message it answers at the top of the view and stays there while it grows, and a short one keeps the bottom", () => {
  const thread = tallReply(1900);
  expect(thread.view.top).toBe(1900);
  expect(richScrollFollows(thread.root)).toBe(false);
  for (const next of [{ height: 3400 }, { client: 520 }, { height: 3600 }]) {
    thread.change(next);
    expect(thread.view.top).toBe(1900);
  }
});

test("a new reply whose question stands more than half a view above it stops with its own top at the top of the view", () => {
  const thread = tallReply(1500);
  expect(thread.view.top).toBe(1950);
  expect(richScrollFollows(thread.root)).toBe(false);
});

test("a reply that streams as one text and ends as paced bubbles is still the new reply, held at its first bubble's top", () => {
  const thread = stickThread();
  const list = thread.root.querySelector(".thread")!;
  list.innerHTML = TURN;
  const turn = list.querySelector(".tn")!;
  vi.spyOn(turn.querySelector<HTMLElement>(".me")!, "getBoundingClientRect").mockImplementation(() => ({ top: 1500 - thread.view.top } as DOMRect));
  preserveRichScroll(thread.root, () => turn.insertAdjacentHTML("beforeend", '<div class="chat-message" data-message="reply" data-reply="true"><div class="message-text">Start</div></div>'));
  vi.spyOn(turn.querySelector<HTMLElement>('[data-message="reply"]')!, "getBoundingClientRect").mockImplementation(() => ({ top: 1950 - thread.view.top } as DOMRect));
  thread.change({ height: 2300 });
  expect(thread.gap()).toBe(0);
  preserveRichScroll(thread.root, () => { turn.querySelector('[data-message="reply"]')!.remove(); turn.insertAdjacentHTML("beforeend", REPLY(4) + REPLY(5)); });
  vi.spyOn(turn.querySelector<HTMLElement>('[data-seq="4"] [data-reply="true"]')!, "getBoundingClientRect").mockImplementation(() => ({ top: 1950 - thread.view.top } as DOMRect));
  thread.change({ height: 2700 });
  expect(thread.view.top).toBe(1950);
  expect(richScrollFollows(thread.root)).toBe(false);
});

test("a reply that fit and was followed past is no longer the new reply once a later turn brings a taller one", () => {
  const thread = stickThread();
  const list = thread.root.querySelector(".thread")!;
  list.innerHTML = TURN;
  preserveRichScroll(thread.root, () => list.querySelector(".tn")!.insertAdjacentHTML("beforeend", REPLY(3)));
  vi.spyOn(list.querySelector<HTMLElement>('[data-reply="true"]')!, "getBoundingClientRect").mockImplementation(() => ({ top: 1950 - thread.view.top } as DOMRect));
  thread.change({ height: 2300 });
  expect(thread.gap()).toBe(0);
  arrive(thread, `<li class="tn" data-id="8">${REPLY(1, "Next")}</li>`, 2250);
  thread.change({ height: 3200 });
  expect(thread.view.top).toBe(2250);
  expect(richScrollFollows(thread.root)).toBe(false);
});

test("the top of a reply waits under the line kept by the scroller's padding, and a reply in a room is found the same way", () => {
  const thread = stickThread();
  thread.root.style.scrollPaddingTop = "24px";
  thread.root.querySelector(".thread")!.innerHTML = '<li class="tn au-room-message" data-room-message="40"><div class="me">Hi all</div></li>';
  arrive(thread, '<li class="tn au-room-message" data-room-message="41"><div class="ra"><div class="ra-body"><div class="chat-message" data-room-part="0">Long</div></div></div></li>', 2050);
  thread.change({ height: 3000 });
  expect(thread.view.top).toBe(2026);
  expect(richScrollFollows(thread.root)).toBe(false);
});

test("an owner who scrolls up before a reply reaches the top keeps their place, and the latest button follows the bottom again", async () => {
  const thread = stickThread();
  thread.root.querySelector(".thread")!.innerHTML = TURN;
  arrive(thread, REPLY(3), 1950);
  thread.root.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
  await thread.scroll(1300);
  thread.change({ height: 2900 });
  expect(thread.view.top).toBe(1300);
  thread.root.dispatchEvent(new Event("conversation-latest"));
  thread.change({ height: 3000 });
  expect(thread.gap()).toBe(0);
});

test("replies drawn on opening, in an older window above, or already there before are not taken as a new reply", () => {
  const thread = stickThread();
  arrive(thread, TURN.replace("</li>", `${REPLY(1)}</li>`), 300);
  thread.change({ height: 4000 });
  expect(thread.gap()).toBe(0);
  arrive(thread, '<li class="tn" data-id="2">' + REPLY(1, "Older") + "</li>", 10, "afterbegin");
  thread.change({ height: 5000 });
  expect(thread.gap()).toBe(0);
  followRichScroll(thread.root);
  const list = thread.root.querySelector(".thread")!;
  preserveRichScroll(thread.root, () => list.querySelector('[data-id="7"] .message-text')!.append(" more"));
  thread.change({ height: 6000 });
  expect(thread.gap()).toBe(0);
  expect(richScrollFollows(thread.root)).toBe(true);
});

test("a hidden thread, an older window and explicit navigation are not pulled to the bottom", () => {
  const thread = stickThread();
  thread.root.hidden = true;
  thread.change({ height: 2300 });
  expect(thread.view.top).toBe(1400);
  thread.root.hidden = false;
  thread.root.dataset.windowLater = "20";
  thread.change({ height: 2400 });
  expect(thread.view.top).toBe(1400);
  delete thread.root.dataset.windowLater;
  releaseRichScroll(thread.root);
  thread.change({ height: 2500 });
  expect(thread.view.top).toBe(1400);
});

test("reply HTML images share Markdown consent, loading and the lightbox", () => {
  const url = "https://example.com/sample.png";
  const markdown = replyContentHTML(`![Sample & example](${url})`);
  const html = replyContentHTML(`<IMG SRC='${url}' ALT="Sample &amp; example" onload="sample()" width="900" />`);
  expect(html).toBe(markdown);
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.append(root);
  mountRichContent(root);
  expect(root.querySelector("img, [src], [onload]")).toBeNull();
  root.querySelector<HTMLButtonElement>('[data-rich-act="load-image"]')!.click();
  expect(root.querySelector("img")?.src).toBe(url);
  expect(root.querySelector("img")?.referrerPolicy).toBe("no-referrer");
  root.querySelector<HTMLButtonElement>('[data-rich-act="expand-image"]')!.click();
  expect(document.querySelector<HTMLImageElement>(".mb-dlg-body img")?.src).toBe(url);
});

test("colored code and a drawn diagram ask the conversation to measure its bubbles again, as their height changed after drawing", async () => {
  const root = document.createElement("div"); document.body.append(root);
  root.innerHTML = replyContentHTML('```python\nprint(1)\n```\n\n```mermaid\nflowchart LR\nA-->B\n```');
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(0,0,600,400));
  for (const block of root.querySelectorAll(".message-code")) vi.spyOn(block, "getBoundingClientRect").mockReturnValue(new DOMRect(0,0,600,40));
  const measured = vi.fn();
  root.addEventListener("conversation-measure", measured);
  mountRichContent(root);
  await vi.waitFor(() => expect(root.querySelector('[data-highlighted="true"]')).not.toBeNull());
  await vi.waitFor(() => expect(root.querySelector(".diagram-view svg")).not.toBeNull());
  expect(measured.mock.calls.length).toBeGreaterThanOrEqual(2);
});

test("a list standing in the thread's place stays where it is read while the thread behind it changes, and the thread follows again once it is back", () => {
  const thread = stickThread();
  const page = document.createElement("div");
  thread.root.before(page); page.append(thread.root);
  page.dataset.rzView = "library";
  thread.root.scrollTop = 0;
  thread.change({ height: 2400 });
  thread.root.dispatchEvent(new CustomEvent("conversation-near-bottom", { detail: false }));
  preserveRichScroll(thread.root, () => {}, true);
  expect(thread.view.top).toBe(0);
  expect(richScrollFollows(thread.root)).toBe(true);
  delete page.dataset.rzView;
  thread.change({ height: 2500 });
  expect(thread.gap()).toBe(0);
  page.remove();
});

test("an edge held at the bottom takes over the question when a tall reply arrives", () => {
  const thread = stickThread(), { root, view } = thread;
  const pane = document.body.appendChild(document.createElement("div"));
  pane.innerHTML = '<div class="ra-stage"></div>';
  pane.firstElementChild!.append(root);
  Object.defineProperty(root, "clientWidth", { value: 600 });
  const list = root.querySelector(".thread")!;
  list.innerHTML = TURN;
  root.querySelector(".ra-col")!.getBoundingClientRect = () => new DOMRect(0, 0, 600, view.height);
  let question = 1900;
  list.querySelector(".me")!.getBoundingClientRect = () => new DOMRect(0, question - view.top, 300, 50);
  const stop = keepReadingPlace(root, ".thread > li", 4, false);
  const release = followLines();
  try {
    preserveRichScroll(root, () => {
      list.querySelector(".tn")!.insertAdjacentHTML("beforeend", REPLY(3));
      list.querySelector('[data-reply]')!.getBoundingClientRect = () => new DOMRect(0, question + 50 - view.top, 500, 1200);
      view.height = 3150;
    }, true);
    expect(view.top).toBe(1900);
    expect(richScrollFollows(root)).toBe(false);
    root.dispatchEvent(new Event("scroll"));
    question += 86;
    thread.change({ height: 3300 });
    expect(view.top).toBe(1986);
    release();
    expect(view.top).toBe(1986);
  } finally { stop(); }
});

test("a side thread keeps its own reading place while the group edge is held and settling", () => {
  const pane = document.body.appendChild(document.createElement("div"));
  pane.innerHTML = '<div class="ra-stage"><div class="ra-scroll"><div class="ra-col"><ol class="thread"></ol></div></div></div><aside><div class="room-side-scroll"><ol class="thread"></ol></div></aside>';
  const [main, side] = pane.querySelectorAll<HTMLElement>(".ra-scroll, .room-side-scroll");
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
  let now = 0, growth = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now += 4);
  for (const root of [main, side]) {
    root.scrollTop = 200;
    Object.defineProperties(root, { clientWidth: { value: 600 }, clientHeight: { value: 400 }, scrollHeight: { value: 6000 } });
    root.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400);
    for (let index = 0; index < 20; index++) {
      const row = root.querySelector("ol")!.appendChild(document.createElement("li"));
      row.className = "tn";
      row.innerHTML = '<div class="message-text"></div>';
      row.firstElementChild!.getBoundingClientRect = row.getBoundingClientRect = () => new DOMRect(0, 250 + index * 300 + growth - root.scrollTop, 500, 240);
    }
    expect(richScrollFollows(root)).toBe(false);
  }
  const stop = keepReadingPlace(main, ".thread > li", 4, false);
  const release = followLines();
  try {
    for (const delta of [60, 90]) {
      expect(pane.hasAttribute("data-dragging")).toBe(true);
      preserveRichScroll(side, () => { growth += delta; }, true);
      expect(side.scrollTop).toBe(200 + growth);
      if (delta === 60) release();
    }
  } finally { stop(); }
});

test("a completed side reply stops with its question while the origin and running rows never take over", () => {
  const thread = stickThread(), { root, view } = thread;
  root.className = "room-side-scroll";
  const list = root.querySelector(".thread")!;
  list.innerHTML = '<li class="tn" data-side-message="7"><div class="me">Question</div></li>';
  list.querySelector(".me")!.getBoundingClientRect = () => new DOMRect(0, 1900 - view.top, 300, 60);
  preserveRichScroll(root, () => {
    list.insertAdjacentHTML("beforebegin", '<div class="room-thread-origin"><li class="tn" data-side-message="5"><div class="ra">Origin</div></li></div>');
    list.insertAdjacentHTML("beforeend", '<li class="tn" data-side-message="8"><div class="ra">Thinking</div></li>');
    view.height = 2600;
  }, true);
  expect(thread.gap()).toBe(0);
  preserveRichScroll(root, () => {
    const answer = list.querySelector<HTMLElement>(".ra")!;
    answer.dataset.reply = "true";
    answer.textContent = "A long answer";
    answer.getBoundingClientRect = () => new DOMRect(0, 1960 - view.top, 300, 900);
    view.height = 2900;
  }, true);
  expect(view.top).toBe(1900);
  expect(richScrollFollows(root)).toBe(false);
});

test("a new group report replaces a short reply as the followed start", () => {
  const thread = stickThread(), { root, view } = thread;
  const list = root.querySelector(".thread")!;
  list.innerHTML = '<li class="tn au-room-message" data-room-message="1"><div class="me">Question</div></li>';
  arrive(thread, '<li class="tn au-room-message" data-room-message="2"><div class="ra">Short</div></li>', 1950);
  thread.change({ height: 2200 });
  expect(thread.gap()).toBe(0);
  preserveRichScroll(root, () => {
    list.insertAdjacentHTML("beforeend", '<li class="tn" data-room-message="3"><section data-room-report="16">Report</section></li>');
    list.querySelector("[data-room-report]")!.getBoundingClientRect = () => new DOMRect(0, 2200 - view.top, 400, 900);
    view.height = 3200;
  }, true);
  expect(view.top).toBe(2200);
  expect(richScrollFollows(root)).toBe(false);
});

test("a long reply above a focused standing question follows the bottom through the ordinary scroll path", () => {
  const { root, view, change } = stickThread();
  const list = root.querySelector<HTMLElement>(".thread")!;
  list.innerHTML = '<li class="tn tn-asked"><textarea data-owner-answer-input></textarea></li>';
  const field = root.querySelector("textarea")!;
  field.value = "Monday";
  field.focus();
  field.setSelectionRange(1, 4);
  field.dispatchEvent(new Event("compositionstart", { bubbles: true }));
  preserveRichScroll(root, () => {
    list.insertAdjacentHTML("afterbegin", '<li class="tn" data-id="9"><div data-reply="true">New result</div></li>');
    list.querySelector("[data-reply]")!.getBoundingClientRect = () => new DOMRect(0, 1600 - view.top, 500, 900);
    view.height += 900;
  }, true);
  expect(view.top).toBe(2300);
  change({ height: 3000 });
  expect(view.top).toBe(2400);
  expect(document.activeElement).toBe(field);
  expect([field.selectionStart, field.selectionEnd]).toEqual([1, 4]);
});

const permission = '<section class="conversation-card permission-card"><footer class="card-actions"><button data-act="perm-once">Allow</button></footer></section>';
const choice = '<section class="conversation-card" data-owner-question="q"><button data-owner-option="A">A</button></section>';

test.each([0, 20, 60])("an answer %i px from the end follows the fold and a second short reply in the same turn", gap => {
  const { root, view, change } = stickThread({ height: 1756, client: 756, top: 1000 });
  const list = root.querySelector(".thread")!;
  list.innerHTML = TURN;
  const turn = list.querySelector(".tn")!;
  turn.querySelector(".me")!.getBoundingClientRect = () => new DOMRect(0, 1190 - view.top, 500, 50);
  preserveRichScroll(root, () => {
    turn.insertAdjacentHTML("beforeend", REPLY(1) + (gap === 20 ? choice : permission));
    turn.querySelector("[data-reply]")!.getBoundingClientRect = () => new DOMRect(0, 1240 - view.top, 500, 460);
    view.height = 1900;
  }, true);
  if (gap) {
    root.dispatchEvent(new WheelEvent("wheel", { deltaY: -gap }));
    view.top -= gap;
  }
  turn.querySelector("button")!.click();
  expect(view.top).toBe(1144);
  change({ height: 1770 });
  expect(view.top).toBe(1014);
  change({ height: 1810 });
  expect(view.top).toBe(1054);
  preserveRichScroll(root, () => {
    turn.insertAdjacentHTML("beforeend", REPLY(2));
    turn.querySelector('[data-seq="2"] [data-reply]')!.getBoundingClientRect = () => new DOMRect(0, 1770 - view.top, 500, 460);
    view.height = 2230;
  }, true);
  expect(view.top).toBe(1474);
  expect(richScrollFollows(root)).toBe(true);
});

test("a card above another message leaves the line being read in place", () => {
  const { root, view } = stickThread();
  const list = root.querySelector(".thread")!;
  list.innerHTML = '<li class="tn" data-id="9">' + choice + REPLY(5) + '</li>';
  root.dispatchEvent(new WheelEvent("wheel", { deltaY: -60 }));
  view.top -= 60;
  list.querySelector("button")!.click();
  preserveRichScroll(root, () => { view.height += 100; }, true);
  expect(view.top).toBe(1340);
});

test.each(["private", "room", "side"])("a tall reply after a card starts on its own first line in a %s thread", scope => {
  const { root, view } = stickThread();
  const list = root.querySelector(".thread")!;
  if (scope === "side") root.className = "room-side-scroll";
  list.innerHTML = TURN + '<li class="tn">' + choice + '</li><li class="tn is-pending"><div class="me"></div></li>';
  list.querySelector(".me")!.getBoundingClientRect = () => new DOMRect(0, 1810 - view.top, 500, 50);
  list.querySelector("button")!.click();
  preserveRichScroll(root, () => {
    const row = scope === "room" ? '<li class="tn au-room-message" data-room-message="8"><div class="ra"></div></li>'
      : scope === "side" ? '<li class="tn" data-side-message="8"><div class="ra" data-reply="true"></div></li>'
      : '<li class="tn" data-id="8">' + REPLY(4) + '</li>';
    list.insertAdjacentHTML("beforeend", row);
    for (const row of list.querySelectorAll(".tn")) row.getBoundingClientRect = () => new DOMRect(0, 1810 - view.top, 500, 100);
    list.querySelector("[data-reply], .ra")!.getBoundingClientRect = () => new DOMRect(0, 1950 - view.top, 500, 1100);
    view.height = 3050;
  }, true);
  expect(view.top).toBe(1950);
  expect(richScrollFollows(root)).toBe(false);
});

test("a docked permission reads to the bottom and a disclosure leaves the view alone", () => {
  const stage = document.body.appendChild(document.createElement("div"));
  stage.className = "ra-stage";
  const { root, view } = stickThread(undefined, stage);
  root.parentElement!.insertAdjacentHTML("beforeend", '<div class="ra-dock">' + permission + '</div>');
  const dock = document.querySelector(".ra-dock")!;
  root.dispatchEvent(new WheelEvent("wheel", { deltaY: -60 }));
  view.top -= 60;
  dock.querySelector("section")!.insertAdjacentHTML("afterbegin", '<button data-card-disclosure>Details</button>');
  dock.querySelector<HTMLButtonElement>("[data-card-disclosure]")!.click();
  expect(view.top).toBe(1340);
  dock.querySelector<HTMLButtonElement>("[data-act]")!.click();
  expect(view.top).toBe(1400);
});


test("a room reply after a permission follows its own part even when the earlier part was short", () => {
  const { root, view } = stickThread();
  const list = root.querySelector(".thread")!;
  list.innerHTML = '<li class="tn au-room-message" data-room-message="7"><div class="ra"><div class="chat-message" data-room-part="0">First</div>' + permission + '</div></li>';
  list.querySelector("button")!.click();
  preserveRichScroll(root, () => {
    const part = list.querySelector(".ra")!.appendChild(document.createElement("div"));
    part.dataset.roomPart = "1";
    part.getBoundingClientRect = () => new DOMRect(0, 1920 - view.top, 500, 1100);
    view.height = 3020;
  }, true);
  expect(view.top).toBe(1920);
});

test.each(["card-save", "card-takeover"])("a %s press inside a card body reads to the end", action => {
  const { root, view } = stickThread();
  const list = root.querySelector(".thread")!;
  list.innerHTML = `<li class="tn"><section class="conversation-card"><button data-act="${action}" data-card="1"></button></section></li>`;
  root.dispatchEvent(new WheelEvent("wheel", { deltaY: -60 }));
  view.top -= 60;
  list.querySelector("button")!.click();
  expect(view.top).toBe(1400);
});
