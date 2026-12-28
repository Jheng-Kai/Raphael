// @vitest-environment happy-dom
import { markFindRuns } from "./conversation-find-text";
import { expect, test, vi } from "vitest";
import { getLocale, setLocale, t } from "./i18n";
import { findTexts, setCodeColors } from "./conversation-find-text";
import { mountConversationFind } from "./conversation-find";
import { mountRichContent } from "./message-rich";
import { replyContentHTML } from "./message-content";
import { readFileSync } from "node:fs";
import { eventLineHTML, eventPeopleHTML } from "./event-line";

test("find navigates unmounted records without mounting the entire history", async () => {
  document.body.innerHTML = '<button></button><aside></aside><main></main>';
  const thread = document.querySelector<HTMLElement>('main')!;
  const records = Array.from({length:150}, (_, id) => ({key:`turn:${id}`, texts:[id === 5 || id === 140 ? 'needle' : 'other words']}));
  const reveal = vi.fn((key: string) => { thread.innerHTML = `<li data-key="${key}:answer"><div class="message-text">needle</div></li>`; });
  const find = mountConversationFind({button:document.querySelector('button')!,bar:document.querySelector('aside')!,thread,scroll:thread,load:async()=>{},records:()=>records,reveal});
  find.open();
  const input = document.querySelector<HTMLInputElement>('input')!;
  input.value='needle'; input.dispatchEvent(new Event('input'));
  await new Promise(resolve=>setTimeout(resolve,260));
  expect(reveal).toHaveBeenLastCalledWith('turn:140');
  expect(document.querySelector('.ra-find-count')!.textContent).toBe('2/2');
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',shiftKey:true}));
  expect(reveal).toHaveBeenLastCalledWith('turn:5');
  expect(document.querySelector('mark.is-current')?.closest<HTMLElement>('[data-key]')?.dataset.key).toBe('turn:5:answer');
  expect(thread.children).toHaveLength(1);
});

test("find starts at the newest word, wraps in both directions, and closes in place", async () => {
  document.body.innerHTML = '<button id="open"></button><div id="bar"></div><div id="scroll"><ol><li class="message-text">needle and needle</li><li class="message-text">new needle</li></ol></div>';
  const scroll = document.querySelector<HTMLElement>('#scroll')!;
  const find = mountConversationFind({ button: document.querySelector('#open')!, bar: document.querySelector('#bar')!, thread: document.querySelector('ol')!, scroll, load: async () => {} });
  document.querySelector<HTMLButtonElement>('#open')!.click();
  const input = document.querySelector<HTMLInputElement>('input')!;
  input.value = 'needle'; input.dispatchEvent(new Event('input'));
  await new Promise(resolve => setTimeout(resolve, 260));
  expect(document.querySelector('.ra-find-count')!.textContent).toBe('3/3');
  input.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter'}));
  expect(document.querySelector('.ra-find-count')!.textContent).toBe('1/3');
  input.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', shiftKey:true}));
  expect(document.querySelector('.ra-find-count')!.textContent).toBe('3/3');
  expect(document.querySelectorAll('mark.is-current')).toHaveLength(1);
  scroll.scrollTop = 123;
  input.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'}));
  expect(document.querySelectorAll('mark')).toHaveLength(0);
  expect(scroll.scrollTop).toBe(123);
  expect(find.isOpen()).toBe(false);
});

test("a closed pending load cannot restore highlights; a failed load never claims a complete count", async () => {
  document.body.innerHTML = '<button></button><aside></aside><main><div class="message-text">needle</div></main>';
  let done!: () => void;
  const load = vi.fn(() => new Promise<void>(resolve => { done=resolve; }));
  const find = mountConversationFind({button:document.querySelector('button')!,bar:document.querySelector('aside')!,thread:document.querySelector('main')!,scroll:document.querySelector('main')!,load});
  find.open();
  const input=document.querySelector<HTMLInputElement>('input')!;
  input.value='needle';input.dispatchEvent(new Event('input'));
  await new Promise(resolve=>setTimeout(resolve,260));
  find.close();done();await Promise.resolve();await Promise.resolve();
  expect(document.querySelector('mark')).toBeNull();
});

test("words are found across a date that is kept whole", async () => {
  document.body.innerHTML = '<button></button><aside></aside><main><div class="message-text"><p>due <span class="whole-word">2026-12-18</span> noon</p></div></main>';
  const thread = document.querySelector<HTMLElement>('main')!;
  const find = mountConversationFind({ button: document.querySelector('button')!, bar: document.querySelector('aside')!, thread, scroll: thread, load: async () => {} });
  find.open();
  const input = document.querySelector<HTMLInputElement>('input')!;
  input.value = 'due 2026-12-18 noon'; input.dispatchEvent(new Event('input'));
  await new Promise(resolve => setTimeout(resolve, 260));
  expect([...document.querySelectorAll('mark')].map(mark => mark.textContent)).toEqual(['due ', '2026-12-18', ' noon']);
  expect(new Set([...document.querySelectorAll<HTMLElement>('mark')].map(mark => mark.dataset.findMatch)).size).toBe(1);
  expect(document.querySelector('.whole-word > mark')?.textContent).toBe('2026-12-18');
  find.close();
});

test("typing updates without another jump and failures keep the count incomplete", async () => {
  document.body.innerHTML = '<button></button><aside></aside><main><div class="message-text">needle needle</div></main>';
  const jump=vi.fn();
  const old=HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView=jump;
  const load=vi.fn().mockResolvedValue(undefined);
  const find=mountConversationFind({button:document.querySelector('button')!,bar:document.querySelector('aside')!,thread:document.querySelector('main')!,scroll:document.querySelector('main')!,load});
  try {
    find.open();const input=document.querySelector<HTMLInputElement>('input')!;
    input.value='needle';input.dispatchEvent(new Event('input'));await new Promise(resolve=>setTimeout(resolve,260));
    expect(jump).toHaveBeenCalledOnce();
    input.value='needl';input.dispatchEvent(new Event('input'));await new Promise(resolve=>setTimeout(resolve,260));
    expect(jump).toHaveBeenCalledOnce();expect(document.querySelector('.ra-find-count')!.textContent).toBe('2/2');
    load.mockRejectedValueOnce(new Error('Synthetic history failure'));
    input.value='failed';input.dispatchEvent(new Event('input'));await new Promise(resolve=>setTimeout(resolve,260));
    expect(document.querySelector('.ra-find-count')!.textContent).not.toContain("/");
    expect(document.querySelector('.ra-find-count')!.textContent!.length).toBeGreaterThan(10);
    expect(document.querySelector('mark')).toBeNull();
    expect(document.querySelector<HTMLButtonElement>('[data-find="next"]')!.disabled).toBe(true);
  } finally {HTMLElement.prototype.scrollIntoView=old;find.close();}
});
test("typing during the first pending history load still starts at the newest match", async () => {
  document.body.innerHTML = '<button></button><aside></aside><main><div class="message-text">needle needle needle</div></main>';
  let firstDone!: () => void;
  const load = vi.fn().mockImplementationOnce(() => new Promise<void>(resolve => { firstDone = resolve; })).mockResolvedValue(undefined);
  const find = mountConversationFind({button:document.querySelector('button')!,bar:document.querySelector('aside')!,thread:document.querySelector('main')!,scroll:document.querySelector('main')!,load});
  find.open();
  const input = document.querySelector<HTMLInputElement>('input')!;
  input.value = 'n'; input.dispatchEvent(new Event('input'));
  await new Promise(resolve => setTimeout(resolve, 260));
  input.value = 'needle'; input.dispatchEvent(new Event('input'));
  await new Promise(resolve => setTimeout(resolve, 260));
  expect(document.querySelector('.ra-find-count')!.textContent).toBe('3/3');
  firstDone(); await Promise.resolve(); await Promise.resolve();
  expect(document.querySelector('.ra-find-count')!.textContent).toBe('3/3');
  find.close();
});

test("find reads what a reply says, never a block's own heading or the labels of a chart, which stay as they were drawn", async () => {
  const reply = replyContentHTML("Run python here:\n\n```python\nprint(1)\n```\n\nThe Frame costs more.\n\n| Part | Cost |\n| --- | --- |\n| Frame | 120 |\n| Wheels | 80 |");
  document.body.innerHTML = `<button></button><aside></aside><main>${reply}</main>`;
  const thread = document.querySelector<HTMLElement>('main')!;
  thread.querySelector<HTMLElement>(".message-table > .rich-scroll")!.hidden = true;
  thread.querySelector<HTMLElement>(".table-chart")!.hidden = false;
  const labels = thread.querySelector(".table-chart")!.innerHTML;
  const find = mountConversationFind({ button: document.querySelector('button')!, bar: document.querySelector('aside')!, thread, scroll: thread, load: async () => {} });
  find.open();
  const input = document.querySelector<HTMLInputElement>('input')!;
  for (const [word, places] of [["python", ["P"]], ["Frame", ["P", "TD"]], ["Cost", ["P", "TH"]], ["print", ["CODE"]]] as const) {
    input.value = word!; input.dispatchEvent(new Event('input'));
    await new Promise(resolve => setTimeout(resolve, 260));
    expect([...document.querySelectorAll("mark")].map(mark => mark.closest("p, code, td, th")?.tagName)).toEqual(places);
    expect(document.querySelector('.ra-find-count')!.textContent).toBe(places.length === 2 ? "1/2" : "1/1");
  }
  expect(thread.querySelector(".table-chart")!.innerHTML).toBe(labels);
  find.close();
});

test("paged find reveals the source cell through a chart and a folded row and keeps it visible on redraw", async () => {
  const reply = replyContentHTML("| Item | Price |\n| --- | --- |\n| Frame | 120 |\n| Wheel | 80 |");
  document.body.innerHTML = '<aside></aside><main><li class="tn" data-key="turn:6" data-id="6">' + reply + '</li></main>';
  const thread = document.querySelector("main")!;
  mountRichContent(thread);
  const toggle = thread.querySelector<HTMLButtonElement>('[data-rich-act="table-chart"]')!;
  toggle.click();
  thread.querySelector<HTMLElement>("tbody tr")!.hidden = true;
  const find = mountConversationFind({ bar: document.querySelector("aside")!, thread, scroll: thread, load: async () => {},
    records: () => [{ key: "turn:6", texts: ["Item Price Frame 120 Wheel 80"] }] });
  find.open();
  const input = document.querySelector("input")!;
  for (const word of ["Frame", "Price"]) {
    input.value = word; input.dispatchEvent(new Event("input"));
    await new Promise(resolve => setTimeout(resolve, 260));
    expect(thread.querySelector(".table-chart mark")).toBeNull();
    expect(thread.querySelectorAll("mark")).toHaveLength(1);
    const hit = thread.querySelector("mark.is-current")!;
    expect(hit.textContent).toBe(word);
    expect(hit.closest("[hidden]")).toBeNull();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    if (word === "Frame") toggle.click();
  }
  find.close();
  expect(thread.querySelector<HTMLElement>("tbody tr")!.hidden).toBe(true);
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  find.open();
  input.value = "Price"; input.dispatchEvent(new Event("input"));
  await new Promise(resolve => setTimeout(resolve, 260));
  thread.firstElementChild!.innerHTML = reply;
  find.refresh();
  await new Promise(resolve => setTimeout(resolve, 40));
  expect(thread.querySelector<HTMLElement>(".rich-scroll")!.hidden).toBe(false);
  expect(thread.querySelector("mark.is-current")?.textContent).toBe("Price");
  find.dispose();
  expect(thread.querySelector<HTMLElement>(".rich-scroll")!.hidden).toBe(true);
  thread.querySelector<HTMLButtonElement>('[data-rich-act="table-chart"]')!.click();
});

test("disposing Find releases the opener and stops the previous bar from handling input", async () => {
  document.body.innerHTML = '<button></button><aside></aside><main></main>';
  const button = document.querySelector("button")!, bar = document.querySelector("aside")!, thread = document.querySelector("main")!;
  const load = vi.fn(async () => {});
  const find = mountConversationFind({ button, bar, thread, scroll: thread, load });
  button.click();
  expect(find.isOpen()).toBe(true);
  const input = bar.querySelector("input")!;
  find.dispose();
  button.click();
  expect(find.isOpen()).toBe(false);
  expect(bar.hidden).toBe(true);
  expect(button.getAttribute("aria-expanded")).toBe("false");
  input.value = "word"; input.dispatchEvent(new Event("input"));
  await new Promise(resolve => setTimeout(resolve, 240));
  expect(load).not.toHaveBeenCalled();
});

test("find floats over the conversation as one box and makes room above the oldest message", () => {
  const css = (name: string): string => readFileSync(`src/main/${name}`, "utf8").replace(/\r\n/g, "\n");
  expect([...css("members.css").matchAll(/--row-hang: ([^;]+);/g)].map(match => match[1])).toEqual(["0px"]);
  const agent = css("agent.css");
  expect(agent).toMatch(/\.ra-find \{ position: absolute; z-index: 3; top: calc\(var\(--pa-top\) \+ var\(--row-hang\)\); right: var\(--sp-3\);[^}]*width: min\(315px, calc\(100% - 2 \* var\(--sp-3\)\)\); height: var\(--h-ctl-lg\);/);
  expect(agent).toContain(".thread mark[data-find-match] { padding: 0; border-radius: 0; background: var(--find-other); color: var(--find-other-ink); }");
  expect(agent).toContain(".thread mark.is-current { background: var(--find-hit); color: var(--find-hit-ink); box-shadow: 0 0 0 2px var(--find-hit); }");
  expect(css("conversations.css")).toContain(".mb-chat > .ra-find:not([hidden]) + .ra-stage { --find-room: calc(var(--h-ctl-lg) + var(--sp-2)); }");
  document.body.innerHTML = '<aside></aside><main></main>';
  mountConversationFind({ bar: document.querySelector("aside")!, thread: document.querySelector("main")!, scroll: document.querySelector("main")!, load: async () => {} });
  expect([...document.querySelector(".ra-find")!.children].map(child => child.getAttribute("class")!.split(" ")[0])).toEqual(["ra-find-ic", "ra-find-input", "ra-find-count", "ra-find-sep", "btn", "btn", "btn"]);
});

test("opening find leaves the message being read where it was", () => {
  document.body.innerHTML = '<aside></aside><div class="scroll"><ol><li class="chat-message"><p class="message-text">words</p></li></ol></div>';
  const bar = document.querySelector<HTMLElement>("aside")!, scroll = document.querySelector<HTMLElement>(".scroll")!, message = document.querySelector<HTMLElement>(".chat-message")!;
  scroll.scrollTop = 200;
  scroll.getBoundingClientRect = () => ({ top: 0, bottom: 600 }) as DOMRect;
  message.getBoundingClientRect = () => new DOMRect(0, (bar.hidden ? 300 : 344) - scroll.scrollTop, 100, 40);
  mountConversationFind({ bar, thread: document.querySelector("ol")!, scroll, load: async () => {} }).open();
  expect(scroll.scrollTop).toBe(244);
});

test("closing Find restores folds, work and whole words while holding the message now being read", async () => {
  document.body.innerHTML = '<aside></aside><main><ol><li class="chat-message"><div class="message-text"><p>due <span class="whole-word">2026-12-18</span> noon</p>' +
    '<details class="message-details" data-source="closed"><summary>Title</summary><p>due 2026-12-18 noon</p></details>' +
    '<details open><summary>Open</summary><p>Keep</p></details></div></li>' +
    '<li class="work-section" data-thinking-turn="5"><div class="work-body" hidden><div class="timeline-event"><span class="event-line">due 2026-12-18 noon</span></div></div></li>' +
    '<li class="chat-message is-expanded"><div class="message-text">Reading</div></li></ol></main>';
  const thread = document.querySelector("ol")!, scroll = document.querySelector("main")!;
  const first = thread.querySelector<HTMLElement>(".chat-message")!, last = thread.lastElementChild as HTMLElement;
  const original = thread.querySelector(".whole-word")!, fold = thread.querySelector("details")!;
  const stop = mountRichContent(scroll);
  const find = mountConversationFind({ bar: document.querySelector("aside")!, thread, scroll, load: async () => {} });
  find.open();
  const input = document.querySelector("input")!;
  input.value = "due 2026-12-18 noon"; input.dispatchEvent(new Event("input"));
  await new Promise(resolve => setTimeout(resolve, 260));
  expect(document.querySelector(".ra-find-count")!.textContent).toBe("3/3");
  expect(thread.querySelector<HTMLElement>(".work-body")!.hidden).toBe(false);
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true }));
  expect(fold.open).toBe(true);
  expect(first.classList.contains("is-search-expanded")).toBe(true);
  scroll.scrollTop = 250;
  scroll.getBoundingClientRect = () => new DOMRect(0, 0, 500, 300);
  first.getBoundingClientRect = () => new DOMRect(0, -250, 500, 100);
  last.getBoundingClientRect = () => new DOMRect(0, (fold.open ? 260 : 222) - scroll.scrollTop, 500, 90);
  find.close();
  expect(first.classList.contains("is-search-expanded")).toBe(false);
  expect(last.classList.contains("is-expanded")).toBe(true);
  expect(fold.open).toBe(false);
  expect(thread.querySelectorAll("details")[1]!.open).toBe(true);
  expect(thread.querySelector<HTMLElement>(".work-body")!.hidden).toBe(true);
  expect(thread.querySelector(".whole-word")).toBe(original);
  expect(thread.querySelector("p")!.textContent).toBe("due 2026-12-18 noon");
  expect(scroll.scrollTop).toBe(212);
  find.dispose(); stop();
});

test("late syntax highlighting leaves the current code match in place and appears on close", async () => {
  const reply = replyContentHTML("```js\nconst total = 42;\n```");
  document.body.innerHTML = `<aside></aside><main>${reply}</main>`;
  const thread = document.querySelector("main")!, block = thread.querySelector<HTMLElement>(".message-code")!;
  const find = mountConversationFind({ bar: document.querySelector("aside")!, thread, scroll: thread, load: async () => {} });
  find.open();
  const input = document.querySelector("input")!;
  input.value = "total = 42"; input.dispatchEvent(new Event("input"));
  await new Promise(resolve => setTimeout(resolve, 260));
  const mark = thread.querySelector("mark.is-current")!;
  expect(mark.textContent).toBe("total = 42");
  thread.getBoundingClientRect = block.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400);
  const stop = mountRichContent(thread);
  await vi.waitFor(() => expect(block.dataset.highlighted).toBe("true"));
  expect(thread.querySelector("mark.is-current")).toBe(mark);
  find.close();
  expect(thread.querySelector("code .hljs-keyword")?.textContent).toBe("const");
  expect(thread.querySelector("mark")).toBeNull();
  find.open(); input.value = "total = 42"; input.dispatchEvent(new Event("input"));
  await new Promise(resolve => setTimeout(resolve, 260));
  expect([...thread.querySelectorAll("mark.is-current")].map(piece => piece.textContent).join("")).toBe("total = 42");
  expect(thread.querySelector(".hljs-number mark.is-current")?.textContent).toBe("42");
  find.dispose(); stop();
});

test("Find skips stale occurrences instead of counting the same mark twice", async () => {
  document.body.innerHTML = '<aside></aside><main></main>';
  const thread = document.querySelector("main")!;
  const find = mountConversationFind({ bar: document.querySelector("aside")!, thread, scroll: thread, load: async () => {},
    records: () => [{key: "turn:1", texts: ["cost cost"]}, {key: "turn:2", texts: ["cost"]}],
    reveal: key => { thread.innerHTML = '<li data-key="' + key + '"><p class="message-text">' + (key === "turn:1" ? "İ cost" : "other") + '</p></li>'; },
  });
  find.open();
  const input = document.querySelector("input")!;
  input.value = "cost"; input.dispatchEvent(new Event("input"));
  await new Promise(resolve => setTimeout(resolve, 260));
  expect(document.querySelector(".ra-find-count")!.textContent).toBe("1/1");
  expect(thread.querySelector("mark.is-current")?.textContent).toBe("cost");
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  expect(document.querySelector(".ra-find-count")!.textContent).toBe("1/1");
  find.dispose();
});

test("Find reveals matching diagram source only for the duration of the search", async () => {
  const reply = replyContentHTML("```mermaid\nflowchart TD\n  Apple --> Pear\n```");
  document.body.innerHTML = `<aside></aside><main>${reply}</main>`;
  const thread = document.querySelector("main")!, pre = thread.querySelector("pre")!;
  const toggle = thread.querySelector('[data-rich-act="view-source"]')!;
  pre.hidden = true;
  thread.querySelector<HTMLElement>(".message-diagram")!.dataset.diagramState = "rendered";
  const find = mountConversationFind({ bar: document.querySelector("aside")!, thread, scroll: thread, load: async () => {} });
  find.open();
  const input = document.querySelector("input")!;
  input.value = "Pear"; input.dispatchEvent(new Event("input"));
  await new Promise(resolve => setTimeout(resolve, 260));
  expect(pre.querySelector("mark.is-current")?.textContent).toBe("Pear");
  expect(pre.hidden).toBe(false);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  find.close();
  expect(pre.hidden).toBe(true);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  find.dispose();
});

test("Find moves only the surfaces it would cover and undoes that move on an untouched close", () => {
  for (const [kind, left, top, shift] of [
    ["ans", 50, 71, 0], ["bubble", 300, 78.5, 25.5], ["me-file", 300, 20, 44],
    ["conversation-card", 300, 97, 7], ["media-card", 320, 67, 37], ["attachment-file", 300, 10, 0],
    ["attachment-file", 300, 103.5, 0.5], ["team-file", 300, 104, 0], ["bubble", 300, 128, 0],
    ["rich-block", 300, 60, 44], ["message-quote", 300, 96, 8], ["pg-card", 300, 85, 19],
  ] as const) {
    document.body.innerHTML = `<aside></aside><main><ol><li class="chat-message"><div class="${kind === "message-quote" ? "bubble" : kind}">${kind === "message-quote" ? '<button class="message-quote"></button>' : ""}</div></li></ol></main>`;
    const bar = document.querySelector("aside")!, scroll = document.querySelector("main")!;
    scroll.scrollTop = 200;
    scroll.getBoundingClientRect = () => new DOMRect(0, 0, 600, 500);
    bar.getBoundingClientRect = () => new DOMRect(273, 60, 315, 36);
    const y = () => top + (bar.hidden ? 0 : 44) + 200 - scroll.scrollTop;
    scroll.querySelector("li")!.getBoundingClientRect = () => new DOMRect(0, y(), 600, 100);
    const surface = scroll.querySelector("div")!;
    surface.getBoundingClientRect = () => new DOMRect(left, y(), 120, 48);
    const find = mountConversationFind({ bar, thread: scroll.querySelector("ol")!, scroll, load: async () => {} });
    find.open();
    scroll.dispatchEvent(new Event("scroll"));
    find.open();
    expect(y(), kind).toBe(top + shift);
    find.close();
    expect(y(), kind).toBe(top);
    find.open();
    scroll.scrollTop += 60;
    scroll.dispatchEvent(new Event("scroll"));
    const place = y();
    find.close();
    expect(y(), kind).toBe(place);
    find.dispose();
  }
});

test("Find holds the reading pixel at fractional zoom even at the scroll limit", () => {
  for (const zoom of [1, 1.25, 1.4, 2]) for (const place of ["middle", "end", "short"]) {
    document.body.innerHTML = '<aside></aside><main><ol><li class="chat-message"><div class="ans">Words</div></li></ol></main>';
    const bar = document.querySelector("aside")!, scroll = document.querySelector("main")!, thread = document.querySelector("ol")!;
    const message = document.querySelector("li")!, words = thread.querySelector("div")!;
    const start = place === "short" ? 0 : 180;
    let position = start;
    const room = () => bar.hidden ? 0 : Math.round(44 * zoom) / zoom;
    const limit = () => place === "middle" ? 500 : place === "short" ? 0 : start + Math.floor(44 * zoom) / zoom * Number(!bar.hidden);
    Object.defineProperty(scroll, "scrollTop", {
      get: () => position,
      set: (y: number) => { position = Math.trunc(Math.max(0, Math.min(limit(), y))); },
    });
    scroll.getBoundingClientRect = () => new DOMRect(0, 0, 600, 500);
    bar.getBoundingClientRect = () => new DOMRect(273, 60, 315, 36);
    const top = () => 90 + start + room() - position + (parseFloat(thread.style.marginTop) || 0);
    message.getBoundingClientRect = () => new DOMRect(0, top(), 600, 32);
    words.getBoundingClientRect = () => new DOMRect(20, top(), 120, 32);
    const find = mountConversationFind({ bar, thread, scroll, load: async () => {} });
    const before = top();
    for (let pass = 0; pass < 2; pass++) {
      find.open();
      scroll.dispatchEvent(new Event("scroll"));
      expect(Math.abs(top() - before), `${zoom} ${place}`).toBeLessThan(0.5);
      find.close();
      expect(top()).toBe(before);
      expect(scroll.scrollTop).toBe(start);
    }
    find.open();
    if (place !== "short") {
      scroll.scrollTop -= 20;
      scroll.dispatchEvent(new Event("scroll"));
      expect(thread.style.marginTop).toBe("");
    }
    find.dispose();
    expect(thread.style.marginTop).toBe("");
    expect(thread.style.marginBottom).toBe("");
  }
});

test("Find announces loading in the current language during typing and history reads", async () => {
  vi.useFakeTimers();
  const original = getLocale();
  document.body.innerHTML = '<aside></aside><main><div class="message-text">needle</div></main>';
  const bar = document.querySelector("aside")!, thread = document.querySelector("main")!;
  let done!: () => void;
  const load = vi.fn(() => new Promise<void>(resolve => { done = resolve; }));
  const find = mountConversationFind({ bar, thread, scroll: thread, load });
  try {
    setLocale("en");
    find.open();
    const input = bar.querySelector("input")!, count = bar.querySelector('[role="status"]')!;
    input.value = "needle"; input.dispatchEvent(new Event("input"));
    expect(load).not.toHaveBeenCalled();
    expect(count.textContent).toBe(t("common.loading"));
    await vi.advanceTimersByTimeAsync(200);
    expect(load).toHaveBeenCalledOnce();
    expect(count.textContent).toBe(t("common.loading"));
    setLocale("ja");
    expect(count.textContent).toBe(t("common.loading"));
    done(); await Promise.resolve();
    expect(count.textContent).toBe("1/1");
    input.value = "waiting"; input.dispatchEvent(new Event("input"));
    find.close(); find.open();
    expect(count.textContent).toBe("");
  } finally {
    find.dispose(); setLocale(original); vi.useRealTimers();
  }
});

test("Find moves across coloured code as one occurrence and restores the original nodes", async () => {
  const source = '<span class="hljs-keyword">let</span> a = <span class="hljs-number"><span>42</span></span>; a = <span class="hljs-number">42</span>';
  const row = '<article class="message-code" data-key="turn:1"><pre><code>' + source + '</code></pre></article>';
  document.body.innerHTML = '<aside></aside><main>' + row + '</main>';
  const thread = document.querySelector("main")!, code = thread.querySelector("code")!;
  const original = [...code.childNodes], number = code.querySelector(".hljs-number span")!.firstChild;
  const find = mountConversationFind({ bar: document.querySelector("aside")!, thread, scroll: thread, load: async () => {},
    records: () => [{key: "turn:1", texts: findTexts(row)}] });
  find.open();
  const input = document.querySelector("input")!;
  input.value = "a = 42"; input.dispatchEvent(new Event("input"));
  await new Promise(resolve => setTimeout(resolve, 260));
  const check = (id: number) => {
    expect(document.querySelector('[role="status"]')!.textContent).toBe(String(id + 1) + "/2");
    expect(code.firstChild).toBe(original[0]);
    const pieces = [...code.querySelectorAll<HTMLElement>("mark.is-current")];
    expect(pieces.map(piece => piece.dataset.findMatch)).toEqual([String(id), String(id)]);
    expect(pieces.map(piece => piece.textContent)).toEqual(["a = ", "42"]);
    expect(code.querySelectorAll('[aria-current="true"]')).toHaveLength(1);
    expect(pieces[0]!.getAttribute("aria-current")).toBe("true");
    expect(code.querySelectorAll(".hljs-number mark")).toHaveLength(2);
  };
  check(1);
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  check(0);
  find.close();
  expect(code.innerHTML).toBe(source);
  original.forEach((node, i) => expect(code.childNodes[i]).toBe(node));
  expect(code.querySelector(".hljs-number span")!.firstChild).toBe(number);
  find.open();
  input.value = "42"; input.dispatchEvent(new Event("input"));
  await new Promise(resolve => setTimeout(resolve, 260));
  const latest = source.replace(/hljs-number/g, "hljs-literal");
  setCodeColors(code, latest);
  expect(code.querySelector(".hljs-number mark")).toBeTruthy();
  find.dispose();
  expect(code.innerHTML).toBe(latest);
});

test.each(["clear", "close", "picture"])("Find keeps the reading pixel inside one long reply when folds return on %s", async action => {
  vi.useFakeTimers();
  document.body.innerHTML = '<aside></aside><main><ol class="thread"><li class="tn" data-key="reply"><div class="chat-message"><div class="message-text"><details><summary>More</summary><p>match</p></details><p class="read">match here</p><div class="rich-block"></div></div></div></li></ol></main>';
  const bar = document.querySelector("aside")!, scroll = document.querySelector("main")!, thread = document.querySelector("ol")!;
  const fold = thread.querySelector("details")!, message = thread.querySelector<HTMLElement>(".chat-message")!;
  const paragraph = thread.querySelector<HTMLElement>(".read")!, picture = thread.querySelector<HTMLElement>(".rich-block")!;
  scroll.scrollTop = 700;
  scroll.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400);
  const start = () => (bar.hidden ? 0 : 44) - scroll.scrollTop;
  const reading = () => start() + 810 + (fold.open ? 276 : 0) + (parseFloat(thread.style.marginTop) || 0);
  thread.firstElementChild!.getBoundingClientRect = message.getBoundingClientRect = () => new DOMRect(0, start(), 580, 2500);
  paragraph.getBoundingClientRect = () => new DOMRect(0, start(), 400, action === "picture" ? 0 : 1800);
  picture.getBoundingClientRect = () => new DOMRect(0, reading(), 500, 600);
  let text: Text;
  vi.spyOn(document, "createRange").mockReturnValue({
    setStart(node: Text) { text = node; }, setEnd() {},
    getBoundingClientRect: () => paragraph.contains(text) ? new DOMRect(0, reading(), 10, action === "picture" ? 0 : 20) : new DOMRect(0, start(), 20, 20),
  } as unknown as Range);
  const find = mountConversationFind({ bar, thread, scroll, load: async () => {} });
  const input = bar.querySelector("input")!;
  const search = async (value: string) => {
    input.value = value;
    input.dispatchEvent(new Event("input"));
    await vi.advanceTimersByTimeAsync(201);
  };
  try {
    find.open();
    expect(reading()).toBe(110);
    await search("match");
    for (const shiftKey of [true, false]) input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey }));
    expect(fold.open).toBe(true);
    scroll.scrollTop = 1020;
    scroll.dispatchEvent(new Event("scroll"));
    expect(reading()).toBe(110);
    if (action === "clear") await search("");
    else find.close();
    expect(fold.open).toBe(false);
    expect(reading()).toBe(110);
    expect(scroll.scrollTop).toBe(action === "clear" ? 744 : 700);
  } finally { find.dispose(); vi.useRealTimers(); vi.restoreAllMocks(); }
});

test.each([["容量", 2], ["disk.raw", 1], ["2026-12-18 noon", 1], ["）的", 1]])("finding %s around code that keeps its bracket leaves the code in place and puts the reply back as it was", (query, count) => {
  document.body.innerHTML = '<main><div class="message-text"><p>磁碟<span class="with-marks">（<code>disk.raw</code>）</span>的容量，容量 due <span class="whole-word">2026-12-18</span> noon</p></div></main>';
  const thread = document.querySelector<HTMLElement>("main")!, before = thread.innerHTML;
  const found = markFindRuns(thread, query);
  expect(found.marks).toHaveLength(count);
  expect(thread.querySelector("code")?.textContent).toBe("disk.raw");
  expect(thread.querySelectorAll(".whole-word, .with-marks")).toHaveLength(2);
  found.clear();
  expect(thread.innerHTML).toBe(before);
});

test.each([
  ["Alex Rivera", 2], ["Alex Rivera did", 1], ["與 Alex Rivera、Rindfleischetikettierungsgesetz 完成", 1], ["fleisch", 1], ["Ben opened it", 1],
])("finding %s on an event line marks a name drawn in parts and puts the line back as it was", (query, count) => {
  const face = '<span aria-hidden="true"><span></span></span>';
  document.body.innerHTML = `<main>${eventPeopleHTML("與 \u00000\u0000、\u00001\u0000 完成", [{ name: "Alex Rivera", face }, { name: "Rindfleischetikettierungsgesetz", face }])
    }${eventPeopleHTML("\u00000\u0000 did it", [{ name: "Alex Rivera", face }])}${eventLineHTML("\u0000 opened it", face, "Ben")}</main>`;
  const thread = document.querySelector<HTMLElement>("main")!, before = thread.innerHTML;
  const found = markFindRuns(thread, query);
  expect(new Set(found.marks.map(mark => mark.dataset.findMatch)).size).toBe(count);
  expect([...thread.querySelectorAll("mark")].map(mark => mark.textContent).join("")).toBe(query.repeat(count));
  found.clear();
  expect(thread.innerHTML).toBe(before);
});
