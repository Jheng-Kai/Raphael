// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ core: vi.fn(), roomTranscribe: vi.fn(), attachmentStage: vi.fn(), attachmentsDiscard: vi.fn(), attachmentsGet: vi.fn() }));
vi.mock("./api", () => api);

import { createChatComposer } from "./chat-composer";
import { richFieldOf } from "./composer-rich-field";

const composers: ReturnType<typeof createChatComposer>[] = [];
beforeEach(() => { api.core.mockResolvedValue({}); document.body.innerHTML = ""; });
afterEach(() => { for (const composer of composers.splice(0)) composer.dispose(); });

function conversation(words = "") {
  const send = vi.fn().mockResolvedValue(undefined);
  const composer = createChatComposer({ placeholder: () => "Room message", send });
  composers.push(composer);
  const scroll = document.createElement("div");
  scroll.className = "ra-scroll";
  scroll.tabIndex = 0;
  document.body.append(scroll, composer.el);
  composer.input.value = words;
  composer.input.dispatchEvent(new Event("input", { bubbles: true }));
  const view = richFieldOf(composer.input)!.view;
  const pointAt = () => {
    scroll.focus();
    const line = view.dom.querySelector("p")!;
    document.getSelection()!.collapse(line.firstChild ?? line, line.textContent!.length);
  };
  return { composer, send, scroll, view, pointAt };
}
const enter = (more: KeyboardEventInit = {}, target: Element = document.activeElement ?? document.body) => {
  const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...more });
  target.dispatchEvent(event);
  return event;
};

describe("Enter with the focus on no control and the text cursor in a message box", () => {
  test.each(["the conversation", "the page body"])("sends what stands in the box from %s", where => {
    const { send, pointAt } = conversation("Ship it");
    pointAt();
    if (where === "the page body") (document.activeElement as HTMLElement).blur();
    const event = enter();
    expect(event.defaultPrevented).toBe(true);
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith("Ship it", []);
  });

  test("puts no line into an empty box and sends nothing", () => {
    const { send, composer, pointAt } = conversation();
    pointAt();
    expect(enter().defaultPrevented).toBe(true);
    expect(send).not.toHaveBeenCalled();
    expect(composer.input.value).toBe("");
  });

  test("Shift+Enter starts a new line in the box and gives it the focus back", () => {
    const { send, composer, view, pointAt } = conversation("First");
    pointAt();
    expect(enter({ shiftKey: true }).defaultPrevented).toBe(true);
    expect(send).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(view.dom);
    view.dispatch(view.state.tr.insertText("Second"));
    expect(composer.input.value).toBe("First\nSecond");
  });

  test("leaves the keys of an input method alone", () => {
    const { send, pointAt } = conversation("Ship it");
    pointAt();
    expect(enter({ isComposing: true }).defaultPrevented).toBe(false);
    expect(enter({ keyCode: 229 }).defaultPrevented).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  test.each([
    ["a button", "<button>Copy</button>"], ["a link", '<a href="#x">Link</a>'], ["a field", "<input>"],
    ["a dialog", '<div role="dialog" tabindex="-1"></div>'], ["a menu", '<div role="menu"><div tabindex="-1"></div></div>'],
    ["an open page", '<div class="pgv"><div tabindex="-1"></div></div>'], ["a focusable row", '<div tabindex="0"></div>'],
  ])("%s with the focus keeps its own Enter", (_, markup) => {
    const { send, view } = conversation("Ship it");
    const holder = document.createElement("div");
    holder.innerHTML = markup;
    document.body.append(holder);
    const control = holder.querySelector<HTMLElement>("button, a, input, [tabindex]")!;
    control.focus();
    document.getSelection()!.collapse(view.dom.querySelector("p")!.firstChild!, 1);
    expect(document.activeElement).toBe(control);
    expect(enter().defaultPrevented).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  test.each(['<div role="menu"></div>', '<div aria-modal="true"></div>', '<div class="modal-scrim"></div>'])
  ("neither sends nor adds a line while %s covers the conversation", markup => {
    const { send, composer, pointAt } = conversation("Ship it");
    document.body.insertAdjacentHTML("beforeend", markup);
    pointAt();
    expect(enter().defaultPrevented).toBe(true);
    expect(send).not.toHaveBeenCalled();
    expect(composer.input.value).toBe("Ship it");
  });

  test("leaves a box that is out of sight and words selected outside a box alone", () => {
    const { send, composer, scroll, pointAt } = conversation("Ship it");
    composer.el.hidden = true;
    pointAt();
    expect(enter().defaultPrevented).toBe(false);
    composer.el.hidden = false;
    scroll.textContent = "Reply words";
    scroll.focus();
    document.getSelection()!.collapse(scroll.firstChild!, 2);
    expect(enter().defaultPrevented).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  test("goes to the box that holds the cursor, as in a side thread beside its group", () => {
    const group = conversation("For the group"), side = conversation("For the thread");
    side.pointAt();
    enter();
    expect(side.send).toHaveBeenCalledWith("For the thread", []);
    expect(group.send).not.toHaveBeenCalled();
  });
});
