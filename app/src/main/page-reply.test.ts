// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import * as api from "./api";
import { replyContentHTML } from "./message-content";
import { mountPageView } from "./page-view";

afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

async function mount() {
  vi.spyOn(api, "pagesViewing").mockResolvedValue({ viewing: "page" });
  document.body.innerHTML = '<main><ol class="thread"></ol></main>';
  const stage = document.querySelector("main")!, list = stage.querySelector("ol")!;
  const view = mountPageView(stage);
  view.open({ id: "page", title: "Summary", kind: "page", leave() {} });
  const answer = (id: number, text: string) => '<li class="tn" data-id="' + id + '"><div class="chat-message" data-reply="true">' + replyContentHTML(text) + "</div></li>";
  list.innerHTML = answer(1, "Earlier answer");
  await view.sent();
  const show = async (text: string) => {
    list.innerHTML = answer(1, "Earlier answer") + answer(2, text);
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    return stage.querySelector<HTMLElement>(".pgv-status")!;
  };
  return { view, show };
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
