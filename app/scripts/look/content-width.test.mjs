import { Window } from "happy-dom";
import { expect, it, vi } from "vitest";
import { checkRendered } from "./checks.mjs";

it("rejects the store toolbar and Add action having different content edges", () => {
  const browser = new Window(), doc = browser.document;
  doc.documentElement.style.setProperty('--sp-6', '32px');
  doc.documentElement.style.setProperty('--sp-5', '24px');
  doc.body.innerHTML = '<div class="modal-scrim"><div class="set-content"><div class="set-head"><h1>Connections</h1><button>Add</button></div><div class="cs cs-apps"><div class="cs-find"><label class="field"></label></div><div class="cs-chips"></div><div class="cs-results"><div class="cs-grid" style="grid-template-columns:640px"><div class="cs-card"></div></div></div></div></div></div>';
  const measure = (element, left, right) => { element.getBoundingClientRect = () => ({ left, right, width: right - left, height: 32 }); };
  const content = doc.querySelector('.set-content'), heading = doc.querySelector('.set-head'), action = doc.querySelector('button'), store = doc.querySelector('.cs'), search = doc.querySelector('.field'), groups = doc.querySelector('.cs-chips');
  [content, heading, store, search, groups].forEach(element => measure(element, 297, 937));
  measure(action, 903, 977);
  const results = doc.querySelector('.cs-results'), grid = doc.querySelector('.cs-grid'), card = doc.querySelector('.cs-card');
  [results, grid, card].forEach(element => measure(element, 297, 937));
  vi.stubGlobal('document', doc);
  vi.stubGlobal('getComputedStyle', browser.getComputedStyle.bind(browser));
  try {
    expect(() => checkRendered('content-width')).toThrow(/header action shares/);
    measure(action, 863, 937);
    measure(groups, 297, 900);
    expect(() => checkRendered('content-width')).toThrow(/toolbar shares/);
    measure(groups, 297, 937);
    measure(results, 297, 900);
    expect(() => checkRendered('content-width')).toThrow(/toolbar shares/);
    measure(results, 297, 937); measure(card, 297, 681);
    expect(() => checkRendered('content-width')).toThrow(/store rows fill/);
    measure(card, 297, 937);
    grid.style.gridTemplateColumns = '312px 312px'; measure(card, 297, 609);
    expect(() => checkRendered('content-width')).not.toThrow();
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("rejects the owner's stretched dictionary geometry on 97fa61bd", () => {
  const browser = new Window();
  browser.document.documentElement.style.setProperty('--sp-6', '32px');
  browser.document.documentElement.style.setProperty('--sp-5', '24px');
  browser.document.body.innerHTML = '<div class="wrow"></div><section class="icard"></section><div class="slist"></div>';
  const [word, stat, list] = browser.document.body.children;
  const measure = (element, width) => { element.getBoundingClientRect = () => ({ width, height: 64 }); };
  measure(word, 694); measure(stat, 384); measure(list, 640);
  vi.stubGlobal('document', browser.document);
  vi.stubGlobal('getComputedStyle', browser.getComputedStyle.bind(browser));
  try {
    expect(() => checkRendered('content-width')).toThrow(/wrow.*694.*320/);
    measure(word, 320); measure(stat, 618);
    expect(() => checkRendered('content-width')).toThrow(/icard.*618.*384/);
    measure(stat, 384);
    expect(checkRendered('content-width').measurements).toHaveLength(3);
    measure(list, 900);
    expect(() => checkRendered('content-width')).toThrow(/list.*900.*640/);
    list.hidden = true;
    expect(checkRendered('content-width').measurements).toHaveLength(2);
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("rejects the judge's 720 thread inset on 2d5e3cf8: the column starts and ends where its composer does", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<section class="mb-chat"><div class="ra-find" hidden></div><div class="ra-stage"><div class="ra-scroll"><div class="ra-col"><ol class="thread">' +
    '<li class="tn"><div class="me"><div class="chat-message owner-message"><div class="bubble"></div></div></div></li><li class="tn"><div class="ra"></div></li>' +
    '</ol></div></div><div class="ra-dock"><form class="composer"></form></div></div><div class="peer-chat"><div class="peer-scroll"><ol class="peer-thread"><li class="tn peer-line"><div class="ra"></div></li></ol></div></div></section>' +
    '<aside class="room-side-thread"><div class="room-side-scroll"><div class="room-thread-origin"><div class="ra"></div></div><ol class="thread"></ol></div><div class="room-thread-dock"><form class="composer"></form></div></aside>';
  const measure = (element, left, right) => { element.getBoundingClientRect = () => ({ left, right, width: right - left, top: 0, bottom: 40, height: 40 }); };
  const $ = selector => doc.querySelector(selector);
  measure($('.ra-stage'), 0, 720); measure($('.ra-dock .composer'), 32, 688);
  measure($('.ra-col'), 20, 700); measure($('.bubble'), 500, 700); measure($('.thread .ra'), 20, 300);
  measure($('.peer-chat'), 0, 720); measure($('.peer-thread'), 32, 688); measure($('.peer-line .ra'), 32, 400);
  measure($('.room-side-thread'), 720, 1160); measure($('.room-side-scroll'), 720, 1160); measure($('.room-thread-origin'), 744, 1136); measure($('.room-thread-origin .ra'), 744, 900); measure($('.room-thread-dock .composer'), 744, 1136);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('getComputedStyle', browser.getComputedStyle.bind(browser));
  try {
    expect(() => checkRendered('thread-edges')).toThrow(/the thread spans the composer's edges: 20-700 against 32-688/);
    measure($('.ra-col'), 32, 688);
    expect(() => checkRendered('thread-edges')).toThrow(/owner's messages end at the composer's right edge \(700 against 688\)/);
    measure($('.bubble'), 480, 680);
    expect(() => checkRendered('thread-edges')).toThrow(/owner's messages end at the composer's right edge \(680 against 688\)/);
    measure($('.bubble'), 488, 688);
    expect(() => checkRendered('thread-edges')).toThrow(/replies begin at the composer's left edge \(20 against 32\)/);
    measure($('.thread .ra'), 40, 300);
    expect(() => checkRendered('thread-edges')).toThrow(/replies begin at the composer's left edge \(40 against 32\)/);
    measure($('.thread .ra'), 32, 300);
    measure($('.peer-thread'), 28, 692);
    expect(() => checkRendered('thread-edges')).toThrow(/the members' conversation spans/);
    measure($('.peer-thread'), 32, 688);
    measure($('.room-thread-dock .composer'), 732, 1148);
    expect(() => checkRendered('thread-edges')).toThrow(/the side thread spans/);
    measure($('.room-thread-dock .composer'), 744, 1136);
    $('.ra-find').removeAttribute('hidden');
    $('.mb-chat').classList.add("au-room-pane", "has-side-thread");
    measure($('.mb-chat'), 0, 1160);
    $('.ra-find').getBoundingClientRect = () => ({ top: 104, bottom: 140, height: 36, left: 833, right: 1148, width: 315 });
    expect(() => checkRendered('thread-edges')).toThrow(/the search box floats inside the conversation/);
    $('.ra-find').getBoundingClientRect = () => ({ top: 60, bottom: 96, height: 36, left: 393, right: 708, width: 315 });
    $('.mb-chat').classList.remove("au-room-pane", "has-side-thread");
    measure($('.mb-chat'), 0, 720);
    measure($('.ra-stage'), 12, 708);
    $('.mb-chat').insertAdjacentHTML("afterbegin", '<div class="rz-tabs"></div>');
    $('.rz-tabs').getBoundingClientRect = () => ({ bottom: 88 });
    expect(() => checkRendered('thread-edges')).toThrow(/the search box floats inside/);
    $('.ra-find').getBoundingClientRect = () => ({ top: 104, bottom: 140, height: 36, left: 393, right: 708, width: 315 });
    expect(checkRendered('thread-edges').edges.map(edge => [edge.where, edge.owner, edge.replies])).toEqual([["the thread", 1, 1], ["the members' conversation", 0, 1], ["the side thread", 0, 1]]);
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("rejects a list or a + menu that stands off its message box's left edge", () => {
  for (const kind of ["completion-menu", "composer-plus"]) {
    const browser = new Window(), doc = browser.document;
    doc.body.innerHTML = `<form class="composer"><textarea aria-controls="app-popover"></textarea></form><div id="app-popover" class="menu ${kind}"></div>`;
    const form = doc.querySelector('form'), layer = doc.querySelector('#app-popover');
    const measure = (element, left, width) => { element.getBoundingClientRect = () => ({ left, right: left + width, width, top: 0, bottom: 40, height: 40 }); };
    measure(form, 501, 768); measure(layer, 513, 360);
    vi.stubGlobal('document', doc);
    vi.stubGlobal('getComputedStyle', browser.getComputedStyle.bind(browser));
    try {
      expect(() => checkRendered('thread-edges')).toThrow(/stands on its left edge and is no wider: 513-873 against 501-1269/);
      measure(layer, 501, 360);
      expect(checkRendered('thread-edges').edges.map(edge => edge.where)).toEqual(["the open list"]);
      measure(form, 501, 320);
      expect(() => checkRendered('thread-edges')).toThrow(/is no wider/);
    } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
  }
});

it("rejects a popover opened from a strip over the message box that ends beside its right edge", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<div class="ra-stage"><div class="pending-questions"><button aria-controls="app-popover"></button></div><div class="ra-dock"><form class="composer"></form></div></div><div id="app-popover" class="menu"></div>';
  const measure = (element, left, width) => { element.getBoundingClientRect = () => ({ left, right: left + width, width, top: 0, bottom: 40, height: 40 }); };
  measure(doc.querySelector('form'), 501, 768); measure(doc.querySelector('#app-popover'), 910, 360);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('getComputedStyle', browser.getComputedStyle.bind(browser));
  try {
    expect(() => checkRendered('thread-edges')).toThrow(/stands on its right edge and is no wider: 910-1270 against 501-1269/);
    measure(doc.querySelector('#app-popover'), 909, 360);
    expect(checkRendered('thread-edges').edges.map(edge => edge.where)).toEqual(["the open list"]);
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it.each([
  ["conversation", 176, 768],
  ["Raphael", 32, 656],
  ["room", 48, 624],
  ["side thread", 744, 392],
  ["page", 24, 660],
])("starts every background question at the %s composer's left edge and keeps it inside", (place, left, width) => {
  const browser = new Window(), doc = browser.document;
  const side = place === "side thread";
  const cards = '<div class="bgq-list"><div class="conversation-card bgq-card"></div><div data-bgq-card><div class="conversation-card permission-card"></div></div></div>';
  doc.body.innerHTML = `<section class="page-agent" ${place === "Raphael" ? "data-raphael" : ""}><div class="${place === "room" ? "au-room-pane" : "mb-chat"}">
    <div class="${side ? "room-side-thread" : "ra-stage"} ${place === "page" ? "is-page" : ""}">
      <div class="${side ? "room-thread-dock" : "ra-dock"}">${side ? cards : `<div class="ra-bgq">${cards}</div>`}<form class="composer"></form></div>
    </div></div></section>`;
  const measure = (element, x, w) => { element.getBoundingClientRect = () => ({ left: x, right: x + w, width: w, height: 40 }); };
  for (const element of doc.querySelectorAll("div, form")) measure(element, left, width);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("getComputedStyle", browser.getComputedStyle.bind(browser));
  try {
    const check = () => checkRendered("thread-edges");
    for (const card of doc.querySelectorAll(".conversation-card")) {
      measure(card, left - 16, 300);
      expect(check).toThrow(/starts at the composer's left edge/);
      measure(card, left, width + 16);
      expect(check).toThrow(/ends inside it/);
      measure(card, left, 300);
    }
    expect(check().edges.map(edge => [edge.left, edge.right])).toEqual([[left, left + 300], [left, left + 300]]);
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("holds a background question to the size of every other card, at its composer's left edge", () => {
  const browser = new Window(), doc = browser.document;
  doc.documentElement.style.setProperty("--sp-6", "32px");
  doc.documentElement.style.setProperty("--sp-5", "24px");
  doc.body.innerHTML = '<div class="ra-dock"><div class="ra-bgq"><div class="bgq-list"><section class="conversation-card bgq-card" style="padding:0;border:0 solid"><span class="card-status">Waiting</span><p class="card-body">Question</p></section></div></div><form class="composer"></form></div>';
  const card = doc.querySelector("section");
  const measure = (element, width) => { element.getBoundingClientRect = () => ({ left: 16, right: 16 + width, width, height: 48 }); };
  for (const element of doc.querySelectorAll("*")) measure(element, 768);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("getComputedStyle", browser.getComputedStyle.bind(browser));
  try {
    expect(() => checkRendered("card-shell")).toThrow(/at most 560px/);
    for (const element of [card, ...card.children]) measure(element, 562);
    expect(() => checkRendered("card-shell")).toThrow(/at most 560px/);
    for (const element of [card, ...card.children]) measure(element, 560);
    expect(checkRendered("card-shell").cards).toBe(1);
    expect(() => checkRendered("content-width")).not.toThrow();
    measure(doc.querySelector("form"), 460);
    expect(() => checkRendered("card-shell")).toThrow(/composer's left edge/);
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("rejects a wrapped reply off the bubble edge and a date narrower than the column", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<section class="mb-chat"><div class="ra-stage"><div class="ra-scroll"><div class="ra-col"><ol class="thread">' +
    '<li class="day">Today</li><li class="tn"><div class="ra"><div class="ra-body"><div class="chat-message"><div class="ans">words</div></div></div></div></li>' +
    '</ol></div></div><div class="ra-dock"><form class="composer"></form></div></div></section>';
  const measure = (element, left, right) => { element.getBoundingClientRect = () => ({ left, right, width: right - left, top: 0, bottom: 40, height: 40 }); };
  const $ = selector => doc.querySelector(selector);
  measure($('.ra-stage'), 0, 720); measure($('.ra-dock .composer'), 32, 688); measure($('.ra-col'), 32, 688); measure($('.thread .ra'), 32, 688);
  measure($('.day'), 32, 688); measure($('.ra-body'), 32, 688);
  measure($('.chat-message'), 32, 658); measure($('.ans'), 32, 592);
  $('.chat-message').style.setProperty('--pa-bw', '560px');
  doc.createRange = () => ({ selectNodeContents() {}, getClientRects: () => [{ top: 0 }, { top: 24 }] });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('getComputedStyle', browser.getComputedStyle.bind(browser));
  try {
    expect(checkRendered('thread-edges').edges[0].where).toBe('the thread');
    measure($('.ans'), 32, 560);
    expect(() => checkRendered('thread-edges')).toThrow(/a reply that wraps ends at the bubble edge \(560 against 592\)/);
    $('.ans').innerHTML = '<div class="message-text">words<section class="rich-block message-table"><div class="rich-scroll"></div></section></div>';
    doc.createRange = () => ({ selectNodeContents() {}, getClientRects: () => [{ top: 0 }] });
    for (const right of [416, 640]) {
      measure($('.ans'), 32, right); measure($('.message-table'), 46, right - 14); measure($('.rich-scroll'), 46, right - 14);
      expect(() => checkRendered('thread-edges')).toThrow(`a reply that holds a table ends at the bubble edge (${right} against 592)`);
    }
    measure($('.ans'), 32, 592); measure($('.message-table'), 46, 578); measure($('.rich-scroll'), 46, 578);
    expect(() => checkRendered('thread-edges')).not.toThrow();
    measure($('.chat-message'), 32, 700);
    expect(() => checkRendered('thread-edges')).toThrow(/a message stays between the composer's edges/);
    measure($('.chat-message'), 32, 688);
    for (const [left, right] of [[300, 420], [40, 680]]) {
      measure($('.day'), left, right);
      expect(() => checkRendered('thread-edges')).toThrow(`a date spans the thread (${left}-${right} against 32-688)`);
    }
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("rejects the judge's room inset on 6e2ca315: a group's words and cards begin and end where its composer does, its faces hang in the gutter", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<section class="mb-chat au-room-pane"><div class="ra-stage"><div class="ra-scroll"><div class="ra-col"><ol class="thread au-room-thread">' +
    '<li class="tn"><div class="me"><span class="owner-face"></span><div class="chat-message owner-message"><div class="bubble"></div></div></div></li>' +
    '<li class="tn"><div class="ra"><span class="ra-face"></span><div class="ra-body"></div></div></li></ol></div></div><div class="ra-dock"><form class="composer"></form></div></div></section>';
  const measure = (element, left, right) => { element.getBoundingClientRect = () => ({ left, right, width: right - left, top: 0, bottom: 40, height: 40 }); };
  const $ = selector => doc.querySelector(selector);
  measure($('.ra-stage'), 0, 720); measure($('.ra-scroll'), 0, 720); measure($('.ra-dock .composer'), 32, 688); measure($('.ra-col'), 32, 688);
  measure($('.bubble'), 488, 688); measure($('.owner-face'), 692, 716); measure($('.ra'), 32, 688); measure($('.ra-body'), 64, 400); measure($('.ra-face'), 4, 28);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('getComputedStyle', browser.getComputedStyle.bind(browser));
  try {
    expect(() => checkRendered('thread-edges')).toThrow(/words and cards begin at the composer's left edge \(64 against 32\)/);
    measure($('.ra-body'), 40, 400);
    expect(() => checkRendered('thread-edges')).toThrow(/words and cards begin at the composer's left edge \(40 against 32\)/);
    measure($('.ra-body'), 32, 400);
    measure($('.ra-face'), -4, 16);
    expect(() => checkRendered('thread-edges')).toThrow(/a member's face hangs in the left gutter, inside the scroll \(-4-16 against 0-32\)/);
    measure($('.ra-face'), 4, 28);
    measure($('.owner-face'), 664, 688);
    expect(() => checkRendered('thread-edges')).toThrow(/the owner's face hangs in the right gutter/);
    measure($('.owner-face'), 692, 716);
    expect(checkRendered('thread-edges').edges.map(edge => [edge.where, edge.owner, edge.replies, edge.hung])).toEqual([["the thread", 1, 1, true]]);
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("a room's face stands level with the last line of its words at both of its sizes, its quote above the bubble", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<header>' + '<span class="au-room-participant" data-tooltip="Sample · Role"><i class="au-room-crown"></i></span>'.repeat(3) + '</header><ol class="au-room-thread">我不同意' +
    '<li class="au-room-message"><div class="ra"><span class="ra-face" data-tooltip="Sample"></span><div class="ra-body"><b class="au-room-author">Sample</b><div class="chat-message"><span class="room-quote"><b class="quote-author">Other</b></span><div class="ans-line"><div class="ans">Words</div></div></div></div></div></li>'.repeat(3) + '</ol>';
  const start = { "au-room-author": [40, 0, 1, 1], "ra-face": [12, 129, 24, 24], "room-quote": [40, 68, 200, 28], ans: [40, 100, 300, 60] };
  let places = start;
  browser.HTMLElement.prototype.checkVisibility = () => true;
  browser.HTMLElement.prototype.getBoundingClientRect = function () {
    const [left, top, width, height] = places[this.className] ?? [0, 0, 400, 40];
    return { left, top, width, height, right: left + width, bottom: top + height };
  };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("getComputedStyle", () => ({ paddingBottom: "8px", lineHeight: "22px" }));
  const check = changes => { places = { ...start, ...changes }; return checkRendered("room-discussion"); };
  try {
    expect(check().replyQuotes).toBe(3);
    expect(() => check({ "ra-face": [16, 131, 20, 20] })).not.toThrow();
    for (const face of [[16, 140, 20, 20], [16, 120, 20, 20], [12, 136, 24, 24]]) expect(() => check({ "ra-face": face }), face.join()).toThrow("level with the last line of its words");
    for (const quote of [[40, 104, 200, 28], [54, 68, 200, 28]]) expect(() => check({ "room-quote": quote }), quote.join()).toThrow("its reply quote stands above the bubble");
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("a reply's buttons stand against its bubble, or clear of the reaction on its corner", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<div class="tn" data-id="8201"><div class="ra"><div class="chat-message" data-reply><div class="ans-line"><div class="ans">Words</div><div class="message-actions"></div></div></div></div></div>';
  let gap = 4;
  browser.HTMLElement.prototype.getBoundingClientRect = function () {
    const left = this.matches(".message-actions") ? 340 + gap : 40, right = this.matches(".ans") ? 340 : 400 + gap;
    return { left, right, width: right - left, top: 0, bottom: 130, height: 130 };
  };
  doc.elementFromPoint = () => null;
  vi.stubGlobal("document", doc);
  vi.stubGlobal("innerWidth", 1120);
  const check = () => checkRendered("message-hugs-bubble");
  try {
    expect(check).not.toThrow();
    for (gap of [-1, 15]) expect(check, `${gap}`).toThrow("the actions stand against the bubble");
    doc.querySelector(".ans").insertAdjacentHTML("beforeend", '<span class="message-reactions"></span>');
    expect(check).not.toThrow();
    for (gap of [-1, 17]) expect(check, `${gap}`).toThrow("the actions stand against the bubble");
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("takes the composer's own 28px buttons as whole", async () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<form class="composer"><div class="cmp-bar"><button class="cmp-attach" aria-label="+"></button><button class="cmp-mode" aria-label="Manual"><svg class="i"></svg><span>Manual</span></button>' +
    '<div class="cmp-model"><button class="mp-trigger"><span class="mp-tname">Sol</span><svg class="i"></svg></button></div><div class="cmp-pair"><button></button></div></div></form>';
  const place = (selector, left, width, height) => { const element = doc.querySelector(selector); element.getBoundingClientRect = () => ({ left, right: left + width, top: (28 - height) / 2, bottom: (28 + height) / 2, width, height }); };
  place(".composer", 0, 400, 28); place(".cmp-bar", 0, 400, 28); place(".cmp-attach", 0, 28, 28); place(".cmp-mode", 32, 60, 28); place(".cmp-mode svg", 36, 16, 16); place(".cmp-mode span", 56, 32, 16);
  place(".cmp-model", 280, 88, 28); place(".mp-trigger", 280, 88, 28); place(".mp-tname", 288, 40, 16); place(".mp-trigger svg", 344, 16, 16); place(".cmp-pair", 372, 28, 28); place(".cmp-pair button", 372, 28, 28);
  for (const element of doc.querySelectorAll("*")) element.checkVisibility = () => true;
  Object.defineProperty(doc.querySelector(".cmp-bar"), "clientWidth", { value: 400 });
  const style = { borderLeftWidth: "0", borderRightWidth: "0", borderTopWidth: "0", borderBottomWidth: "0", paddingLeft: "0", paddingRight: "0", paddingTop: "0", paddingBottom: "0", columnGap: "4px", fontSize: "12px", font: "12px serif" };
  const create = doc.createElement.bind(doc);
  doc.createElement = tag => tag === "canvas" ? { getContext: () => ({ measureText: () => ({ width: 1 }) }) } : create(tag);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("getComputedStyle", () => style);
  try {
    expect((await checkRendered("composer-row-fits")).rows).toHaveLength(1);
    place(".cmp-attach", 0, 24, 24);
    await expect(checkRendered("composer-row-fits")).rejects.toThrow(/keeps its 28px/);
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});
