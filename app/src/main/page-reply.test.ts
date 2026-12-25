// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import * as api from "./api";
import { replyContentHTML } from "./message-content";
import { mountPageView } from "./page-view";

afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

async function mount(face?: (size: number) => string) {
  vi.spyOn(api, "pagesViewing").mockResolvedValue({ viewing: "page" });
  document.body.innerHTML = '<main><ol class="thread"></ol></main>';
  const stage = document.querySelector("main")!, list = stage.querySelector("ol")!;
  const view = mountPageView(stage, { fold() {}, unfold() {}, face });
  view.open({ id: "page", title: "Summary", kind: "page", leave() {} });
  const answer = (id: number, text: string) => '<li class="tn" data-id="' + id + '"><div class="chat-message" data-reply="true">' + replyContentHTML(text) + "</div></li>";
  list.innerHTML = answer(1, "Earlier answer");
  await view.sent();
  const show = async (text: string) => {
    list.innerHTML = answer(1, "Earlier answer") + answer(2, text);
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    return stage.querySelector<HTMLElement>(".pgv-status")!;
  };
  return { view, show, list, stage };
}

test("the page starts at the opening bubble and skips tables and code inside wrappers", async () => {
  const { view, show } = await mount();
  const status = await show("First **words**.\n\n![chart](https://example.com/image.png)\n\n<div><pre>secret code</pre><p>Then more.</p><table><tr><td>cell</td></tr></table></div>\n\n~~~js\nmore code\n~~~");
  expect(status.textContent).toBe("First words. Then more.");
  expect((await show("First\n\n![chart](https://example.com/image.png)\n\n~~~js\ncode\n~~~")).textContent).toBe("First");
  view.close();
});

test("a page hides a prose-free answer and recognizes a new turn with the same opening", async () => {
  const { view, show } = await mount();
  expect((await show("| Key |\n| --- |\n| Cell |\n\n~~~sh\nls\n~~~")).hidden).toBe(true);
  expect((await show("Earlier answer")).textContent).toBe("Earlier answer");
  view.close();
});

test("the face follows the room message supplying the words even without a working line", async () => {
  const { view, list, stage } = await mount();
  const face = (who: string) => `<span class="av" data-who="${who}"></span>`;
  const working = (who: string) => `<li class="tn"><div class="live-presence">${face(who)}<span class="live-action">Working ${who}</span></div></li>`;
  const reply = (who: string) => `<li class="tn" data-room-message="${who}"><div class="ra"><span class="ra-face">${face(who)}</span><div class="chat-message">${replyContentHTML("Answer " + who)}</div></div></li>`;
  const check = async (html: string, who: string, words: string) => {
    list.innerHTML = html;
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    const strip = stage.querySelector(".pgv-strip")!;
    expect(strip.textContent).toBe(words);
    expect(strip.querySelectorAll(".av")).toHaveLength(1);
    expect(strip.querySelector<HTMLElement>(".av")!.dataset.who).toBe(who);
    expect(strip.querySelector<HTMLElement>(".av")!.style.getPropertyValue("--av")).toBe("19px");
  };
  await check(reply("A"), "A", "Answer A");
  await check(working("B"), "B", "Working B");
  await check(working("B") + working("C"), "C", "Working C");
  await check(working("B") + reply("C"), "C", "Answer C");
  await check(reply("C") + reply("D"), "D", "Answer D");
  view.close();
});

test("an immediate private reply uses the conversation member's face", async () => {
  const { view, show } = await mount(size => `<span class="av" data-size="${size}"></span>`);
  expect((await show("Ready")).querySelector(".av")?.getAttribute("data-size")).toBe("19");
  view.close();
});
