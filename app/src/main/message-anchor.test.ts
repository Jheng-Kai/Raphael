// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { replyContentHTML } from "./message-content";
import { preserveRichScroll, richScrollFollows } from "./message-rich";

afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

function thread() {
  const root = document.body.appendChild(document.createElement("div"));
  root.innerHTML = '<ol class="thread"></ol>';
  Object.defineProperties(root, { scrollHeight: { value: 30000 }, clientHeight: { value: 400 } });
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 400));
  return { root, list: root.firstElementChild as HTMLElement };
}

test("one scroll frame in a hundred mounted turns reads the chosen paragraph once and searches only for the thread and its parts", async () => {
  const { root, list } = thread();
  const words = "<p>One</p><p>Two</p><p>Three</p><p>Four</p><p>Five</p><p>Six</p>";
  list.innerHTML = Array.from({ length: 100 }, (_, id) =>
    '<li class="tn" data-key="turn:' + id + '" data-id="' + id + '"><div class="message-text">' + words +
    '<section class="rich-block message-code" data-source="code"></section></div></li>').join("");
  for (const [id, item] of [...list.children].entries()) {
    vi.spyOn(item, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, id * 280 - root.scrollTop, 600, 280));
  }
  const parts = [...list.children[53]!.querySelectorAll("p")];
  parts.forEach((part, at) => vi.spyOn(part, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 53 * 280 + at * 40 - root.scrollTop, 600, 40)));
  richScrollFollows(root);
  const one = vi.spyOn(Element.prototype, "querySelector"), all = vi.spyOn(Element.prototype, "querySelectorAll");
  const reads = parts.map(part => vi.spyOn(part, "textContent", "get"));
  root.scrollTop = 53 * 280 + 120;
  root.dispatchEvent(new Event("scroll"));
  await new Promise(requestAnimationFrame);
  expect({ reads: reads.map(read => read.mock.calls.length), searches: one.mock.calls.length + all.mock.calls.length })
    .toEqual({ reads: [0, 0, 0, 1, 0, 0], searches: 2 });
});

test("the first table or code keeps the paragraph being read as its last words stream in", () => {
  for (const block of ["| Day |\n| --- |\n| Mon |", "```sh\nls\n```"]) {
    const { root, list } = thread();
    const draw = (moved: number, more: string) => {
      list.innerHTML = '<li class="tn" data-key="turn:3" data-id="3">' + replyContentHTML("First\n\nSecond" + more) + "</li>";
      vi.spyOn(list.firstElementChild!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -40, 600, 500));
      [...list.querySelector(".message-text")!.children].forEach((part, i) =>
        vi.spyOn(part, "getBoundingClientRect").mockReturnValue(new DOMRect(0, moved + i * 40 - 40, 600, 40)));
    };
    root.scrollTop = 100;
    draw(0, "");
    preserveRichScroll(root, () => draw(26.5, " paragraph\n\n" + block), true);
    expect(root.scrollTop).toBe(126.5);
  }
});

test("a repeated paragraph stays in the same divided item and at its own position on redraw", () => {
  const { root, list } = thread();
  const draw = (shift: number) => {
    list.innerHTML = ["turn:1", "turn:1:after:3"].map(key => '<li class="tn" data-id="1" data-key="' + key + '">' +
      replyContentHTML("Same\n\nSame") + "</li>").join("");
    [...list.children].forEach((item, i) => {
      const top = (i - 1) * 80 - 40 + shift;
      vi.spyOn(item, "getBoundingClientRect").mockReturnValue(new DOMRect(0, top, 600, 80));
      [...item.querySelectorAll("p")].forEach((part, j) =>
        vi.spyOn(part, "getBoundingClientRect").mockReturnValue(new DOMRect(0, top + j * 40, 600, 40)));
    });
  };
  root.scrollTop = 200;
  draw(0); preserveRichScroll(root, () => draw(15), true);
  expect(root.scrollTop).toBe(215);
});

test("splitting a turn moves the reading place with its message even when earlier paragraphs repeat", () => {
  const { root, list } = thread();
  const message = (seq: number) => '<div data-seq="' + seq + '">' + replyContentHTML("Same\n\nSame") + "</div>";
  const item = (key: string, body: string) => '<li class="tn" data-id="1" data-key="' + key + '">' + body + "</li>";
  const draw = (split: boolean) => {
    list.innerHTML = split ? item("turn:1", message(1)) + item("turn:1:after:3", message(2)) : item("turn:1", message(1) + message(2));
    vi.spyOn(list.firstElementChild!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -120, 600, split ? 80 : 160));
    [...list.querySelectorAll("p")].forEach((part, i) =>
      vi.spyOn(part, "getBoundingClientRect").mockReturnValue(new DOMRect(0, (i - 3) * 40 + (split && i >= 2 ? 60 : 0), 600, 40)));
  };
  root.scrollTop = 200;
  draw(false); preserveRichScroll(root, () => draw(true), true);
  expect(root.scrollTop).toBe(260);
});

function scrolledThread() {
  const { root, list } = thread();
  let at = 0, max = 29600;
  Object.defineProperty(root, "scrollTop", { get: () => at, set: (value: number) => { at = Math.max(0, Math.min(value, max)); } });
  const draw = (shift: number) => {
    list.innerHTML = '<li class="tn" data-key="turn:3" data-id="3">' + replyContentHTML("Read") + "</li>";
    for (const part of [list.firstElementChild!, list.querySelector("p")!]) {
      vi.spyOn(part, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 1500 + shift - at, 600, 40));
    }
  };
  const limit = (value: number) => { max = value; at = Math.min(at, max); };
  draw(0);
  root.scrollTop = 1520;
  richScrollFollows(root);
  return { root, draw, limit };
}
const nextFrame = (): Promise<unknown> => new Promise(requestAnimationFrame);

test("a redraw whose browser clamps the scroll for a moment leaves the read paragraph where it was", async () => {
  const { root, draw, limit } = scrolledThread();
  preserveRichScroll(root, () => { draw(0); limit(1467); limit(29600); });
  expect(root.scrollTop).toBe(1520);
  await nextFrame();
  expect(root.scrollTop).toBe(1520);
});

test("a scroll of the owner's own between a redraw and its correction stands, and only the layout's shift is added", async () => {
  const { root, draw } = scrolledThread();
  preserveRichScroll(root, () => draw(15));
  root.scrollTop -= 100;
  await nextFrame();
  expect(root.scrollTop).toBe(1435);
});

test("content that really became shorter above the read paragraph keeps it in place though the browser clamped the scroll", async () => {
  const { root, draw, limit } = scrolledThread();
  preserveRichScroll(root, () => { draw(-50); limit(1490); });
  await nextFrame();
  expect(root.scrollTop).toBe(1470);
});
