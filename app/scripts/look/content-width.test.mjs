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
    measure($('.bubble'), 488, 688);
    expect(() => checkRendered('thread-edges')).toThrow(/replies begin at the composer's left edge \(20 against 32\)/);
    measure($('.thread .ra'), 32, 300);
    measure($('.peer-thread'), 28, 692);
    expect(() => checkRendered('thread-edges')).toThrow(/the members' conversation spans/);
    measure($('.peer-thread'), 32, 688);
    measure($('.room-thread-dock .composer'), 732, 1148);
    expect(() => checkRendered('thread-edges')).toThrow(/the side thread spans/);
    measure($('.room-thread-dock .composer'), 744, 1136);
    expect(checkRendered('thread-edges').edges.map(edge => [edge.where, edge.owner, edge.replies])).toEqual([["the thread", 1, 1], ["the members' conversation", 0, 1], ["the side thread", 0, 1]]);
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it.each([
  ["conversation", 176, 768],
  ["Raphael", 32, 656],
  ["room", 48, 624],
  ["side thread", 744, 392],
  ["page", 24, 660],
])("matches every background question to the %s composer on both edges", (place, left, width) => {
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
      measure(card, left - 16, width);
      expect(check).toThrow(/background question spans the composer's edges/);
      measure(card, left, width - 16);
      expect(check).toThrow(/background question spans the composer's edges/);
      measure(card, left, width);
    }
    expect(check().edges.map(edge => [edge.left, edge.right])).toEqual([[left, left + width], [left, left + width]]);
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("keeps the reading limit inside a full-width background card and the compact limit outside the dock", () => {
  const browser = new Window(), doc = browser.document;
  doc.documentElement.style.setProperty("--sp-6", "32px");
  doc.documentElement.style.setProperty("--sp-5", "24px");
  doc.body.innerHTML = '<div class="ra-dock"><div class="ra-bgq"><div class="bgq-list"><section class="conversation-card bgq-card" style="padding:0;border:0 solid"><span class="card-status">Waiting</span><p class="card-body">Question</p></section></div></div><form class="composer"></form></div>';
  const card = doc.querySelector("section"), body = doc.querySelector("p");
  const measure = (element, width) => { element.getBoundingClientRect = () => ({ left: 16, right: 16 + width, width, height: 48 }); };
  for (const element of doc.querySelectorAll("*")) measure(element, 768);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("getComputedStyle", browser.getComputedStyle.bind(browser));
  try {
    expect(() => checkRendered("content-width")).toThrow(/card-body/);
    measure(body, 640);
    expect(() => checkRendered("content-width")).not.toThrow();
    expect(checkRendered("card-shell").cards).toBe(1);
    measure(card, 480);
    expect(() => checkRendered("card-shell")).toThrow(/composer/);
    measure(card, 768);
    doc.body.append(card);
    expect(() => checkRendered("card-shell")).toThrow(/at most 480px/);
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
  measure($('.chat-message'), 32, 658); measure($('.ans'), 32, 606);
  $('.chat-message').style.setProperty('--pa-bw', '640px');
  doc.createRange = () => ({ selectNodeContents() {}, getClientRects: () => [{ top: 0 }, { top: 24 }] });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('getComputedStyle', browser.getComputedStyle.bind(browser));
  try {
    expect(checkRendered('thread-edges').edges[0].where).toBe('the thread');
    measure($('.ans'), 32, 560);
    expect(() => checkRendered('thread-edges')).toThrow(/a reply that wraps ends at the bubble edge \(560 against 606\)/);
    measure($('.ans'), 32, 606);
    measure($('.chat-message'), 32, 700);
    expect(() => checkRendered('thread-edges')).toThrow(/a message stays between the composer's edges/);
    measure($('.chat-message'), 32, 688);
    measure($('.day'), 300, 420);
    expect(() => checkRendered('thread-edges')).toThrow(/a date stands across the composer's edges \(300-420 against 32-688\)/);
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
  measure($('.bubble'), 488, 688); measure($('.owner-face'), 692, 712); measure($('.ra'), 32, 688); measure($('.ra-body'), 64, 400); measure($('.ra-face'), 8, 28);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('getComputedStyle', browser.getComputedStyle.bind(browser));
  try {
    expect(() => checkRendered('thread-edges')).toThrow(/words and cards begin at the composer's left edge \(64 against 32\)/);
    measure($('.ra-body'), 32, 400);
    measure($('.ra-face'), -4, 16);
    expect(() => checkRendered('thread-edges')).toThrow(/a member's face hangs in the left gutter, inside the scroll \(-4-16 against 0-32\)/);
    measure($('.ra-face'), 8, 28);
    measure($('.owner-face'), 668, 688);
    expect(() => checkRendered('thread-edges')).toThrow(/the owner's face hangs in the right gutter/);
    measure($('.owner-face'), 692, 712);
    expect(checkRendered('thread-edges').edges.map(edge => [edge.where, edge.owner, edge.replies, edge.hung])).toEqual([["the thread", 1, 1, true]]);
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});
