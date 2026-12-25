// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { measureMessagePreviews, messagePreviewMeasure } from "./message-preview";
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

test("repeated resize and font notifications measure every preview at most once per frame", () => {
  const root = document.createElement("ol"); document.body.append(root);
  root.innerHTML = `<li data-expandable><div class="message-text">${"Long message ".repeat(20)}</div><button data-act="expand-message"></button></li>`;
  const text = root.querySelector<HTMLElement>(".message-text")!;
  Object.defineProperties(text, {clientHeight: {value: 100}, scrollHeight: {value: 300}});
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => { frames.push(callback); return frames.length; });
  const query = vi.spyOn(root, "querySelectorAll"), measure = messagePreviewMeasure(root);
  for (let i = 0; i < 20; i++) measure();
  expect(query).not.toHaveBeenCalled(); expect(frames).toHaveLength(1);
  frames.shift()!(0);
  expect(query).toHaveBeenCalledTimes(1);
  expect(root.firstElementChild!.classList.contains("is-clipped")).toBe(true);
});

test("opening details in a short bubble that then outgrows its lines opens the whole bubble, so nothing is cut off", () => {
  const root = document.createElement("ol"); document.body.append(root);
  root.innerHTML = `<li data-expandable><div class="message-text">${"Problem running workflow ".repeat(6)}<details><summary>Show Details</summary>Asana could not reach the webhook</details></div><button data-act="expand-message" hidden></button></li>`;
  const message = root.firstElementChild as HTMLElement, text = root.querySelector<HTMLElement>(".message-text")!;
  const details = root.querySelector("details")!, expand = root.querySelector<HTMLButtonElement>("button")!;
  let tall = 100;
  Object.defineProperties(text, {clientHeight: {value: 100}, scrollHeight: {get: () => tall}});
  const pressed = vi.fn(() => message.classList.add("is-expanded"));
  expand.addEventListener("click", pressed);
  messagePreviewMeasure(root);
  details.open = true; tall = 260;
  details.dispatchEvent(new Event("toggle"));
  expect(pressed).toHaveBeenCalledTimes(1);
  expect(expand.hidden).toBe(false);
  details.open = false; tall = 100;
  details.dispatchEvent(new Event("toggle"));
  expect(pressed).toHaveBeenCalledTimes(1);
});

test("a picture that loads inside a bubble measures it again, so a bubble it made too tall offers to show all", () => {
  const root = document.createElement("ol"); document.body.append(root);
  root.innerHTML = `<li data-expandable><div class="message-text">${"A picture of the error ".repeat(6)}<img alt=""></div><button data-act="expand-message" hidden></button></li>`;
  const text = root.querySelector<HTMLElement>(".message-text")!;
  let tall = 100;
  Object.defineProperties(text, {clientHeight: {value: 100}, scrollHeight: {get: () => tall}});
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => { frames.push(callback); return frames.length; });
  messagePreviewMeasure(root);
  tall = 400;
  root.querySelector("img")!.dispatchEvent(new Event("load"));
  frames.shift()!(0);
  expect(root.firstElementChild!.classList.contains("is-clipped")).toBe(true);
  expect(root.querySelector("button")!.hidden).toBe(false);
});

test.each(["<p>1<br>2<br>3</p>", "<ol><li>1</li><li>2</li></ol>", "<p>1</p><p>2</p>"])("a short message of several lines is measured, so none of them is cut with no way to open it: %s", html => {
  const root = document.createElement("ol"); document.body.append(root);
  root.innerHTML = `<li data-expandable><div class="message-text">${html}</div><button data-act="expand-message" hidden></button></li>`;
  Object.defineProperties(root.querySelector(".message-text")!, {clientHeight: {value: 100}, scrollHeight: {value: 140}});
  measureMessagePreviews(root);
  expect(root.firstElementChild!.classList.contains("is-clipped")).toBe(true);
  expect(root.querySelector("button")!.hidden).toBe(false);
});

test("a picture under a short line is measured too, so a tall picture still offers to show all", () => {
  const root = document.createElement("ol"); document.body.append(root);
  root.innerHTML = `<li data-expandable><div class="message-text">Chart<img alt=""></div><button data-act="expand-message" hidden></button></li>`;
  const text = root.querySelector<HTMLElement>(".message-text")!;
  Object.defineProperties(text, {clientHeight: {value: 100}, scrollHeight: {value: 400}});
  measureMessagePreviews(root);
  expect(root.firstElementChild!.classList.contains("is-clipped")).toBe(true);
  expect(root.querySelector("button")!.hidden).toBe(false);
});

test("a bubble of a turn marked far by a held edge is not measured, so the turn is not laid out for it", () => {
  const root = document.createElement("ol"); document.body.append(root);
  root.innerHTML = Array.from({ length: 100 }, (_, at) => `<li${at < 96 ? " data-far" : ""}><div data-expandable><div class="message-text">${"A long question about the report ".repeat(8)}</div><button data-act="expand-message" hidden></button></div></li>`).join("");
  let reads = 0;
  for (const text of root.querySelectorAll(".message-text")) Object.defineProperties(text, { clientHeight: { get: () => { reads++; return 100; } }, scrollHeight: { value: 400 } });
  measureMessagePreviews(root, { all: true });
  expect(reads).toBe(4);
  expect(root.querySelectorAll(".is-clipped")).toHaveLength(4);
});

test("each preview is read once before any fold changes the layout of its neighbours", () => {
  const root = document.createElement("ol");
  document.body.append(root);
  root.innerHTML = `<li data-expandable><div class="message-text">${"A long question ".repeat(10)}</div><button data-act="expand-message" hidden></button></li>`.repeat(4);
  const before: number[] = [];
  for (const text of root.querySelectorAll(".message-text")) Object.defineProperties(text, {
    clientHeight: { get: () => { before.push(root.querySelectorAll(".is-clipped, button:not([hidden])").length); return 80; } },
    scrollHeight: { value: 160 },
  });
  measureMessagePreviews(root);
  expect(before).toEqual([0, 0, 0, 0]);
  expect(root.querySelectorAll(".is-clipped button:not([hidden])")).toHaveLength(4);
});
