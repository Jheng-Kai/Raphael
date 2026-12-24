import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";
import { panelCards } from "./panel-cards.mjs";

const drawn = (change = () => {}) => {
  const window = new Window(), { document } = window;
  document.body.innerHTML = `<div class="mb-det"><div class="mb-tab-body">
    <section><div class="mb-dh">R</div><div class="mb-card mb-rts">
      <div class="mb-routine-row"><span class="routine-sentence"><svg class="i"></svg></span><span class="mb-rt-main">Digest</span></div></div></section>
    <section><div class="mb-dh">M</div><div class="mb-card member-msg"><section class="sgroup"><div class="slist">
      <div class="row msg-head"><span class="msg-name"><span class="mono"></span><span class="msg-bot">Slack</span></span></div>
      <div class="row msg-sub"><span class="msg-code">CODE</span></div></div></section></div></section>
    <div class="lib-group"><div class="mb-dh">L</div><div class="mb-card lib-card"><button class="lib-row"><span class="lib-icon"></span><span class="lib-title">Notes.md</span></button></div></div>
  </div></div>`;
  const box = (selector, left, width, height) => document.querySelectorAll(selector).forEach(node => {
    node.getBoundingClientRect = () => ({ left, right: left + width, width, height, top: 0, bottom: height });
    node.checkVisibility = () => true;
  });
  box("section, .lib-group, .mb-dh", 100, 270, 18);
  box(".mb-card", 100, 270, 200);
  box(".routine-sentence > .i", 112, 20, 20);
  box(".msg-name > .mono, .lib-icon", 111, 22, 22);
  box(".mb-rt-main, .msg-bot, .msg-code, .lib-title", 141, 80, 18);
  box(".mb-routine-row", 101, 268, 56);
  box(".msg-head", 101, 268, 40);
  box(".msg-sub", 101, 268, 60);
  box(".lib-row", 105, 260, 36);
  const styles = node => ({
    backgroundColor: "rgb(31, 31, 31)", borderTopWidth: "0.5px", borderTopColor: "rgb(48, 48, 48)", borderTopLeftRadius: "12px",
    borderLeftWidth: "0.5px", paddingLeft: node.matches(".mb-dh") ? "10.5px" : node.matches(".lib-card") ? "4px" : "0px",
  });
  change({ box, document });
  return { document, getComputedStyle: styles };
};
const check = change => {
  const page = drawn(change);
  vi.stubGlobal("document", page.document);
  vi.stubGlobal("getComputedStyle", page.getComputedStyle);
  try { return panelCards("member-panel-details"); } finally { vi.unstubAllGlobals(); }
};

describe("the cards of the details panel", () => {
  it("accepts one column and each kind of row at its own height", () => {
    expect(check()).toEqual({ check: "panel-cards", cards: 3 });
    expect(check(({ box }) => box(".mb-routine-row", 101, 268, 74))).toBeTruthy();
  });

  it.each([
    [".mb-routine-row", 58, "a routine is 56 px high"],
    [".mb-routine-row", 54, "a routine is 56 px high"],
    [".msg-head", 42, "a chat platform or a person is 40 px high"],
    [".msg-head", 38, "a chat platform or a person is 40 px high"],
    [".lib-row", 38, "a Library row is 36 px high"],
    [".lib-row", 34, "a Library row is 36 px high"],
  ])("reports %s drawn %i px high", (selector, height, message) => {
    expect(() => check(({ box }) => box(selector, 101, 268, height))).toThrow(message);
  });

  it.each([".mb-rt-main", ".msg-bot", ".msg-code", ".lib-title"])("reports words of %s that start 2 px left or right of the others", selector => {
    for (const left of [139, 143]) expect(() => check(({ box }) => box(selector, left, 80, 18))).toThrow("start 41 px");
  });

  it("reports a mark 2 px off the column and a label off its edge", () => {
    expect(() => check(({ box }) => box(".lib-icon", 113, 22, 22))).toThrow("centred 22 px");
    expect(() => check(({ box }) => box(".mb-dh", 102, 270, 18))).toThrow("left edge of the marks' column");
  });
});
