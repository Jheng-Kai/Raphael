import { Window } from "happy-dom";
import { expect, it, vi } from "vitest";
import { checkRendered } from "./checks.mjs";
import scenes from "./scenes/answer-forms.mjs";
import { sceneLatinNames } from "./runner.mjs";
import { auditDocument } from "./audit.mjs";

it("the card check rejects selectable rows and buttons while leaving the heading selectable", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<div class="page-agent"><div class="mb-chat"><section class="rich-form message-spending"><header class="rich-head"><span>Spending</span><button data-rich-act="card-filter">Rent</button></header><div class="data-row" data-point="Rent">Rent</div></section></div></div>';
  vi.stubGlobal("document", doc);
  vi.stubGlobal("getComputedStyle", node => ({ borderTopWidth: "1px", backgroundColor: "white", userSelect: node.style.userSelect || "text" }));
  try {
    const controls = doc.querySelectorAll("button, [data-point]");
    for (const control of controls) {
      expect(() => checkRendered("form-spending")).toThrow("selection");
      control.style.userSelect = "none";
    }
    expect(checkRendered("form-spending").cards).toBe(1);
    doc.querySelector(".rich-head > span").style.userSelect = "none";
    expect(() => checkRendered("form-spending")).toThrow("selection");
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("a score card can draw only lazy ESPN logos without a referrer", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<div class="page-agent"><div class="mb-chat"><section class="rich-form message-scores"><div data-point="Team"><img class="score-logo" loading="lazy" referrerpolicy="no-referrer" src="https://a.espncdn.com/i/teamlogos/nba/500/scoreboard/ny.png"></div></section></div></div>';
  vi.stubGlobal("document", doc);
  vi.stubGlobal("getComputedStyle", () => ({borderTopWidth:"1px",backgroundColor:"white",userSelect:"none"}));
  try {
    expect(checkRendered("form-scores").cards).toBe(1);
    const logo = doc.querySelector("img");
    for (const [key, value] of [["src", "https://example.test/logo.png"], ["referrerpolicy", "origin"], ["loading", "eager"], ["onerror", "bad"]]) {
      const before = logo.getAttribute(key);
      logo.setAttribute(key, value);
      expect(() => checkRendered("form-scores")).toThrow("form data");
      if (before === null) logo.removeAttribute(key);
      else logo.setAttribute(key, before);
    }
  } finally {vi.unstubAllGlobals(); browser.happyDOM.abort();}
});

it("keeps installed tunnel product names while still flagging untranslated controls", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<button>Tailscale Funnel</button><button>Cloudflare Tunnel</button><button>ngrok</button><button>Save</button>';
  for (const element of doc.querySelectorAll('*')) element.getBoundingClientRect = () => ({left:0,top:0,right:120,bottom:32,width:120,height:32});
  try {
    const audit = auditDocument(doc, {width:1120,height:900}, [], sceneLatinNames({steps:[]}, "zh-TW", {}));
    expect(audit.mixedLanguage.map(item => item.word)).toEqual(["Save"]);
  } finally {browser.happyDOM.abort();}
});

it.each(["owner"])("the shared %s question heading needs a close action and no duplicate status", kind => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = `<section class="conversation-card" data-${kind}-question="sample" data-card-state="asked"><header class="card-head"><h3>Question</h3><button data-${kind}-answer="cancel">Close</button></header></section>`;
  for (const element of doc.querySelectorAll('*')) {
    element.checkVisibility = () => true;
    element.getBoundingClientRect = () => ({left:0,right:480,width:480,height:50});
  }
  vi.stubGlobal("document", doc);
  vi.stubGlobal("getComputedStyle", () => ({paddingRight:"0",borderRightWidth:"0",overflowY:"visible"}));
  try {
    expect(() => checkRendered("card-shell")).not.toThrow();
    doc.querySelector('button').remove();
    expect(() => checkRendered("card-shell")).toThrow("question close follows");
  } finally {vi.unstubAllGlobals(); browser.happyDOM.abort();}
});

it.each(['data-member-template', 'data-template-connection="gmail" data-connected="false"'])("a template request has no invented card status (%s)", attrs => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = `<section class="conversation-card" ${attrs}><header class="card-head"><b>Recipe</b></header></section>`;
  for (const element of doc.querySelectorAll('*')) {
    element.checkVisibility = () => true;
    element.getBoundingClientRect = () => ({left:0,right:480,width:480,height:50});
  }
  vi.stubGlobal("document", doc);
  vi.stubGlobal("getComputedStyle", () => ({paddingRight:"0",borderRightWidth:"0",overflowY:"visible"}));
  try {
    expect(() => checkRendered("card-shell")).not.toThrow();
    doc.querySelector('header').insertAdjacentHTML('beforeend', '<span class="card-status">Ready</span>');
    expect(() => checkRendered("card-shell")).toThrow("no invented status");
    doc.querySelector('.card-status').remove();
    doc.querySelector('.conversation-card').removeAttribute('data-member-template');
    doc.querySelector('.conversation-card').dataset.connected = 'true';
    expect(() => checkRendered("card-shell")).toThrow("status always has a word");
  } finally {vi.unstubAllGlobals(); browser.happyDOM.abort();}
});

it("a × in a card's head is always shown and ends the head at the right padding", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<section class="conversation-card"><header class="card-head"><b>Page</b><span class="card-status">Failed</span><button class="card-close"></button></header></section>';
  const places = { "card-status": { left: 400, right: 450 }, "card-close": { left: 456, right: 480 } };
  for (const element of doc.querySelectorAll('*')) {
    element.checkVisibility = () => true;
    element.getBoundingClientRect = () => ({ left: 0, right: 480, width: 480, height: 50, ...places[element.className] });
  }
  vi.stubGlobal("document", doc);
  vi.stubGlobal("getComputedStyle", () => ({ paddingRight: "0", borderRightWidth: "0", overflowY: "visible" }));
  try {
    expect(() => checkRendered("card-shell")).not.toThrow();
    doc.querySelector('.card-close').checkVisibility = () => false;
    expect(() => checkRendered("card-shell")).toThrow("a × in the card's head is shown");
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("a card's buttons stand at the card's right padding, not only at the end of their own row", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<section class="conversation-card"><header class="card-head"><b>Page</b><span class="card-status">Failed</span></header><div class="card-actions"><button class="btn pri">Retry</button></div></section>';
  const places = { "card-status": { left: 400, right: 480 }, "card-actions": { left: 0, right: 80 }, "btn pri": { left: 0, right: 80 } };
  for (const element of doc.querySelectorAll('*')) {
    element.checkVisibility = () => true;
    element.getBoundingClientRect = () => ({ left: 0, right: 480, width: 480, height: 50, ...places[element.className] });
  }
  vi.stubGlobal("document", doc);
  vi.stubGlobal("getComputedStyle", () => ({ paddingRight: "0", borderRightWidth: "0", overflowY: "visible", backgroundColor: "rgb(255, 255, 255)" }));
  try {
    expect(() => checkRendered("card-shell")).toThrow("the card's buttons stand at its right");
    places["card-actions"] = { left: 0, right: 480 };
    places["btn pri"] = { left: 400, right: 480 };
    expect(() => checkRendered("card-shell")).not.toThrow();
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("a question's answer button stands at the field height and shares the field's row (R-UI-17)", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<section class="conversation-card" data-owner-question="q" data-card-state="asked"><header class="card-head"><h3>Question</h3><button data-owner-answer="cancel"></button></header>' +
    '<div class="question-submit"><input class="mb-fin"><button class="btn sm pri">Send</button></div></section>';
  const places = { INPUT: { top: 0, bottom: 30, height: 30 }, BUTTON: { top: 0, bottom: 22, height: 22 } };
  for (const element of doc.querySelectorAll('*')) {
    element.checkVisibility = () => true;
    element.getBoundingClientRect = () => ({ left: 0, right: 480, width: 480, top: 0, bottom: 50, height: 50, ...(element.matches('.question-submit *') ? places[element.tagName] : {}) });
  }
  vi.stubGlobal('document', doc);
  vi.stubGlobal('getComputedStyle', () => ({ paddingRight: '0', borderRightWidth: '0', overflowY: 'visible', backgroundColor: 'rgb(255, 255, 255)', getPropertyValue: () => '30px' }));
  try {
    expect(() => checkRendered('card-shell')).toThrow(/a card's text button stands at the field height: Send is 22 px against 30/);
    places.BUTTON = { top: 0, bottom: 30, height: 30 };
    expect(() => checkRendered('card-shell')).not.toThrow();
    places.BUTTON = { top: 4, bottom: 36, height: 32 };
    expect(() => checkRendered('card-shell')).toThrow(/share one height and centre/);
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("a page open in the conversation's place is the whole area: the panel folded, the page's pill, Share, no dialog", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<div class="page-agent"><div class="mb-det" hidden></div><section class="mb-chat"><div class="mb-head"><span class="mb-head-l"><button class="icon back" data-page-back aria-label="返回"><svg></svg></button></span>' +
    '<span class="mb-head-c"><span class="conversation-head" hidden><span class="mb-pill">小晴</span></span><span class="pgv-pill"><svg class="i"></svg>輕量後背包</span></span>' +
    '<div class="ra-tools"><button class="icon share" data-page-act aria-label="存成檔案"><svg></svg></button></div></div>' +
    '<div class="ra-stage is-page" data-page-kind="page"><div class="ra-scroll"></div><div class="pgv"><div class="pgv-body"><div class="pgv-page"><div class="pgv-frame-box"><iframe class="pg-frame"></iframe></div><div class="pgv-head"></div><div class="pgv-foot"></div></div></div><div class="pgv-status" hidden></div></div>' +
    '<div class="ra-dock"><div class="composer"><div class="cmp-row"><div class="cmp-field"></div><div class="cmp-bar"><button class="cmp-attach"></button><button class="cmp-mode"></button><span class="cmp-model"></span><span class="cmp-pair"></span></div></div></div></div></div><section class="pg-card"><b class="card-title">輕量後背包</b></section></section></div>';
  const rect = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
  const places = { "mb-chat": rect(280, 0, 1100, 900), "mb-head": rect(280, 0, 1100, 60), "icon back": rect(290, 12, 326, 48), "icon share": rect(1000, 12, 1036, 48), "pgv-pill": rect(550, 20, 830, 60),
    "ra-stage is-page": rect(280, 0, 1100, 900), "pgv-page": rect(280, 0, 1100, 900), "pgv-frame-box": rect(280, 0, 1100, 900), "pg-frame": rect(280, 0, 1100, 900), "pgv-head": rect(280, 0, 1100, 60), "cmp-row": rect(420, 834, 960, 886), "ra-dock": rect(280, 834, 1100, 900),
    "cmp-attach": rect(430, 844, 462, 876), "cmp-field": rect(472, 846, 910, 874), "cmp-pair": rect(920, 844, 952, 876) };
  for (const element of doc.querySelectorAll('*')) {
    element.checkVisibility = () => true;
    element.getBoundingClientRect = () => places[element.className || element.tagName.toLowerCase()] ?? rect(0, 0, 10, 10);
  }
  doc.querySelector(".conversation-head").checkVisibility = () => false;
  vi.stubGlobal('document', doc);
  vi.stubGlobal('innerHeight', 900); vi.stubGlobal('innerWidth', 1100);
  const band = { backgroundColor: "rgba(0, 0, 0, 0)", backgroundImage: "none", pointerEvents: "none" };
  const drawn = { before: "none", controls: false, header: false };
  vi.stubGlobal('getComputedStyle', (element, pseudo) => pseudo ? { content: drawn.before, backgroundColor: "rgba(0, 0, 0, 0)" } : ({ display: /cmp-(mode|model)/.test(element.className) && !drawn.controls ? "none" : "block", visibility: /^(ra-scroll|pgv-foot|pgv-head)$/.test(element.className) ? "hidden" : "visible", pointerEvents: "auto", borderRadius: element.className === "pgv-frame-box" ? "0px" : "999px", borderTopLeftRadius: "999px",
    borderTopWidth: element.className === "cmp-row" ? "1px" : "0px", backgroundColor: element.className === "mb-head" && !drawn.header ? "rgba(0, 0, 0, 0)" : "rgb(31, 31, 31)", backgroundImage: "none", maskImage: "none", top: "60px", height: "840px", overflow: "visible", overflowY: element.className === "pgv-page" ? "hidden" : "auto",
    boxShadow: element.className === "cmp-row" ? "rgba(0, 0, 0, 0.06) 0px 6px 20px 0px" : "none", marginLeft: "0px", paddingLeft: "0px", paddingRight: "0px", maxWidth: "none",
    paddingTop: "0px", paddingBottom: "0px", borderTopLeftRadius: "999px", getPropertyValue: name => ({ "--sp-6": "32px", "--pgv-pill-h": "52px", "--pgv-pill-max": "660px", "--pgv-pill-gap": "14px" })[name] ?? "", ...(element.className === "ra-dock" ? band : {}) }));
  try {
    expect(checkRendered('page-inplace').width).toBe(820);
    doc.body.insertAdjacentHTML("beforeend", '<div class="mb-scrim"></div>');
    expect(() => checkRendered('page-inplace')).toThrow(/no dialog, no scrim and no ×/);
    doc.querySelector(".mb-scrim").remove();
    places["icon back"] = rect(700, 12, 736, 48);
    expect(() => checkRendered('page-inplace')).toThrow(/at the header's top left/);
    places["icon back"] = rect(290, 12, 326, 48);
    doc.querySelector(".mb-det").hidden = false;
    expect(() => checkRendered('page-inplace')).toThrow(/details panel is folded/);
    doc.querySelector(".mb-det").hidden = true;
    doc.querySelector(".conversation-head").checkVisibility = () => true;
    expect(() => checkRendered('page-inplace')).toThrow(/member's pill gives way/);
    doc.querySelector(".conversation-head").checkVisibility = () => false;
    const share = doc.querySelector("[data-page-act]");
    share.removeAttribute("data-page-act");
    expect(() => checkRendered('page-inplace')).toThrow(/Share leads the header's tools/);
    share.setAttribute("data-page-act", "");
    places["pg-frame"] = rect(380, 0, 1000, 900);
    expect(() => checkRendered('page-inplace')).toThrow(/spans the full width of the view/);
    places["pg-frame"] = rect(280, 0, 1100, 900);
    places["pgv-page"] = rect(280, 0, 1100, 790);
    expect(() => checkRendered('page-inplace')).toThrow(/fills the area|runs to the window's foot/);
    places["pgv-page"] = rect(280, 0, 1100, 900);
    band.backgroundColor = "rgb(10, 10, 10)";
    expect(() => checkRendered('page-inplace')).toThrow(/no band behind the composer/);
    band.backgroundColor = "rgba(0, 0, 0, 0)";
    band.pointerEvents = "auto";
    expect(() => checkRendered('page-inplace')).toThrow(/no band behind the composer/);
    band.pointerEvents = "none";
    places["pg-frame"] = rect(280, 0, 1100, 790); places["pgv-frame-box"] = rect(280, 0, 1100, 790);
    expect(() => checkRendered('page-inplace')).toThrow(/fills the area from the window's top edge to its foot/);
    places["pg-frame"] = rect(280, 60, 1100, 900); places["pgv-frame-box"] = rect(280, 60, 1100, 900);
    expect(() => checkRendered('page-inplace')).toThrow(/fills the area from the window's top edge to its foot/);
    places["pg-frame"] = rect(280, 0, 1100, 900); places["pgv-frame-box"] = rect(280, 0, 1100, 900);
    drawn.before = '""';
    expect(() => checkRendered('page-inplace')).toThrow(/paints nothing behind the page/);
    drawn.before = "none";
    doc.querySelector(".pgv-page").style.setProperty("--pgv-bg", "rgb(10, 10, 10)");
    expect(() => checkRendered('page-inplace')).toThrow(/no colour of the page's is painted by the window/);
    doc.querySelector(".pgv-page").style.removeProperty("--pgv-bg");
    drawn.header = true;
    expect(() => checkRendered('page-inplace')).toThrow(/the header is transparent over the page/);
    drawn.header = false;
    drawn.controls = true;
    expect(() => checkRendered('page-inplace')).toThrow(/composer is one line while a page stands/);
    drawn.controls = false;
    places["cmp-pair"] = rect(472, 872, 504, 904);
    expect(() => checkRendered('page-inplace')).toThrow(/one row/);
    places["cmp-pair"] = rect(920, 844, 952, 876);
    places["cmp-row"] = rect(300, 834, 1080, 886);
    expect(() => checkRendered('page-inplace')).toThrow(/small pill, not the full-width bar/);
    places["cmp-row"] = rect(420, 822, 960, 886);
    expect(() => checkRendered('page-inplace')).toThrow(/as tall as its token/);
    places["cmp-row"] = rect(420, 824, 960, 876);
    expect(() => checkRendered('page-inplace')).toThrow(/14 px above the window's foot/);
    places["cmp-row"] = rect(300, 834, 840, 886);
    expect(() => checkRendered('page-inplace')).toThrow(/centred over the page/);
    places["cmp-row"] = rect(420, 834, 960, 886);
    doc.querySelector(".ra-dock").insertAdjacentHTML("afterend", '<div class="foot-fade"></div>');
    places["foot-fade"] = rect(280, 790, 1100, 900);
    const fadeEl = doc.querySelector(".foot-fade");
    fadeEl.checkVisibility = () => true;
    fadeEl.getBoundingClientRect = () => places["foot-fade"];
    expect(() => checkRendered('page-inplace')).toThrow(/nothing draws a band or fade across the page's foot/);
    doc.querySelector(".foot-fade").remove();
    const scrolling = doc.querySelector(".pgv-page");
    Object.defineProperty(scrolling, "scrollHeight", { value: 2000, configurable: true }); Object.defineProperty(scrolling, "clientHeight", { value: 900, configurable: true });
    expect(() => checkRendered('page-inplace')).toThrow(/the area does not scroll/);
    delete scrolling.scrollHeight; delete scrolling.clientHeight;
    doc.body.querySelector(".pgv-page").insertAdjacentHTML("afterbegin", '<h2 class="pgv-title">輕量後背包</h2>');
    expect(() => checkRendered('page-inplace')).toThrow(/title is the pill's/);
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("a travel form allows only its lazy referrer-free HTTPS picture", () => {
  const browser = new Window(), doc = browser.document;
  const src = "https://images.example.test/hotel.svg";
  doc.body.innerHTML = `<div class="page-agent"><section class="mb-chat"><section class="rich-form message-hotels" style="border-top:1px solid;background-color:rgb(22, 22, 22)"><article data-point="Bay" class="trip-row"><span class="trip-picture"><img loading="lazy" referrerpolicy="no-referrer" src="${src}"></span></article></section></section></div>`;
  const card = doc.querySelector(".rich-form"), img = card.querySelector("img");
  const row = card.querySelector(".trip-row");
  row.style.userSelect = "none";
  card.dataset.source = JSON.stringify({ items: [{ photos: [src] }] });
  vi.stubGlobal("document", doc); vi.stubGlobal("getComputedStyle", node => browser.getComputedStyle(node));
  try {
    expect(() => checkRendered("form-hotels")).not.toThrow();
    row.style.userSelect = "text";
    expect(() => checkRendered("form-hotels")).toThrow(/form-hotels controls/);
    row.style.userSelect = "none";
    for (const [field, value] of [["src", "https://elsewhere.test/a"], ["referrerpolicy", "origin"], ["loading", "eager"], ["onerror", "alert(1)"]]) {
      const old = img.getAttribute(field);
      img.setAttribute(field, value);
      expect(() => checkRendered("form-hotels")).toThrow(/form data/);
      if (old === null) img.removeAttribute(field);
      else img.setAttribute(field, old);
    }
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("the forecast and sorted table scenes check how their cards use the reply width", () => {
  for (const name of ["form-forecast-full", "form-table-sorted"]) {
    expect(scenes.find(scene => scene.name === name).steps).toContainEqual({ action: "check", name: "reply-measure" });
  }
});

it("all data, shopping and travel scenes measure the width of the reply", () => {
  const cards = scenes.filter(scene => /^form-(stock|holdings|spending|balances|transactions|scores|products|shipment|places|flights|hotels|cars|events)\b/.test(scene.name));
  expect(cards).toHaveLength(17);
  for (const scene of cards) expect(scene.steps, scene.name).toContainEqual({ action: "check", name: "reply-measure" });
});

it("reply measurements match the bubble edge within one pixel and reserve wider space only for visible tables", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = `<section class="thread"><div class="ra-body"><div class="chat-message" data-reply>
    <div class="ans-line"><div class="ans">Words</div><div class="message-actions">Copy</div></div>
    <section class="rich-block message-table"><div class="rich-scroll"></div></section>
    <section class="rich-block message-forecast"></section><section class="rich-block message-tasks"></section>
    <section class="rich-block answer-form-pending"></section></div></div></section>`;
  let room = 800, words = 640, table = 640, card = 640, overflow = 0, offset = 0;
  browser.HTMLElement.prototype.checkVisibility = () => true;
  browser.HTMLElement.prototype.getBoundingClientRect = function () {
    const width = this.matches(".message-table") ? table : this.matches(".rich-block") ? card :
      this.matches(".ans") ? words : this.matches(".message-actions") ? 48 : room;
    const left = 32 + (this.matches(".message-actions") ? words + 4 : this.matches(".message-forecast") ? offset : 0);
    return { left, right: left + width, height: 100, width };
  };
  const scroll = doc.querySelector(".rich-scroll");
  Object.defineProperties(scroll, {
    clientWidth: { get: () => table - 34 }, scrollWidth: { get: () => table - 34 + overflow },
  });
  vi.stubGlobal("document", doc);
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: key => key === "--pa-bw" ? "640px" : "" }));
  const check = () => checkRendered("reply-measure");
  try {
    expect(check).not.toThrow();
    card = 641;
    expect(check).not.toThrow();
    card = 642;
    expect(check).toThrow(/bubble edge/);
    card = 640;
    offset = 3;
    expect(check).toThrow(/bubble edge/);
    offset = 0;
    table = 638;
    expect(check).toThrow(/table.*bubble/);
    table = 740;
    expect(check).not.toThrow();
    scroll.hidden = true;
    expect(check).toThrow(/bubble edge/);
    scroll.hidden = false;
    overflow = 100;
    expect(check).toThrow(/before scrolling/);
    table = 800;
    expect(check).not.toThrow();
    table = 802;
    expect(check).toThrow(/conversation/);
    room = 568;
    overflow = 0;
    table = words = card = 486;
    expect(check).not.toThrow();
    words = 488;
    expect(check).toThrow(/bubble edge/);
    words = 150;
    card = 480;
    expect(check).toThrow(/bubble edge/);
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("both map checks expect the credited view at once and reject other image sources or a different referrer policy", () => {
  const browser = new Window(), doc = browser.document;
  const tiles = Array.from({ length: 12 }, (_, index) => `<img src="https://tile.openstreetmap.org/14/${13681 + index % 4}/${7057 + Math.floor(index / 4)}.png">`).join("");
  doc.body.innerHTML = `<div class="page-agent"><section class="mb-chat"><section class="rich-form message-map" style="border-top:1px solid;background-color:rgb(22, 22, 22)">
    <div class="map-view"><div class="map-tiles" style="overflow-x:hidden">${tiles}</div>
    ${'<span class="map-mark" data-point="A"></span>'.repeat(5)}<a class="map-credit">© OpenStreetMap contributors</a></div>
    ${'<div class="map-row"></div>'.repeat(5)}</section></section></div>`;
  for (const element of doc.querySelectorAll("*")) {
    element.checkVisibility = () => true;
    element.getBoundingClientRect = () => ({ left: 0, top: 0, right: 600, bottom: 300, width: 600, height: 300 });
  }
  const images = [...doc.querySelectorAll("img")];
  for (const [index, tile] of images.entries()) {
    const left = index % 4 * 180 - 60, top = Math.floor(index / 4) * 180 - 120;
    tile.getBoundingClientRect = () => ({ left, top, right: left + 180, bottom: top + 180, width: 180, height: 180 });
    Object.defineProperties(tile, { complete: { value: true }, naturalWidth: { value: 256 } });
    tile.referrerPolicy = "strict-origin-when-cross-origin";
  }
  vi.stubGlobal("document", doc);
  vi.stubGlobal("getComputedStyle", node => browser.getComputedStyle(node));
  try {
    for (const name of ["form-map", "form-map-loaded"]) {
      const steps = scenes.find(scene => scene.name === name).steps;
      expect(steps.some(step => step.action === "click")).toBe(false);
      expect(() => checkRendered(name)).not.toThrow();
    }
    images[0].referrerPolicy = "unsafe-url";
    expect(() => checkRendered("form-map-loaded")).toThrow(/origin/);
    images[0].referrerPolicy = "strict-origin-when-cross-origin";
    images[0].src = "https://example.test/other.png";
    expect(() => checkRendered("form-map")).toThrow(/form data/);
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("form checks count the active conversation without hidden private replies", () => {
  const browser = new Window(), doc = browser.document;
  const card = kind => `<section class="rich-form message-${kind}" style="border-top-width:1px;border-top-style:solid;background-color:rgb(22, 22, 22)">${kind === "board" ? '<article class="board-card" data-point="Review"></article>' : ""}${kind === "chart" ? `<svg>${'<circle data-point="Mon"><title>Value: 3</title></circle>'.repeat(6)}</svg>` : ""}</section>`;
  doc.body.innerHTML = `<div class="page-agent"><section class="mb-chat" hidden>${card("forecast")}</section><section class="mb-chat"><div class="au-room-message">${["forecast", "board", "chart"].map(card).join("")}</div></section></div>`;
  vi.stubGlobal("document", doc); vi.stubGlobal("getComputedStyle", node => browser.getComputedStyle(node));
  try { expect(() => checkRendered("form-room")).not.toThrow(); }
  finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("shop form checks allow only lazy private pictures in their own boxes", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<div class="page-agent"><section class="mb-chat"><section class="rich-form message-places" style="border-top-width:1px;border-top-style:solid;background-color:rgb(22, 22, 22)"><article class="shop-item" data-point="Park"><span class="shop-photo"><img loading="lazy" referrerpolicy="no-referrer" src="https://images.example.test/park.svg"></span><a data-act="open-url" href="https://example.org/park">Website</a></article></section></section></div>';
  vi.stubGlobal("document", doc); vi.stubGlobal("getComputedStyle", node => browser.getComputedStyle(node));
  try {
    const row = doc.querySelector(".shop-item"), link = row.querySelector("a");
    row.style.userSelect = link.style.userSelect = "none";
    expect(() => checkRendered("form-places")).not.toThrow();
    for (const control of [row, link]) {
      control.style.userSelect = "text";
      expect(() => checkRendered("form-places")).toThrow(/form-places controls/);
      control.style.userSelect = "none";
    }
    const img = doc.querySelector("img");
    img.removeAttribute("referrerpolicy");
    expect(() => checkRendered("form-places")).toThrow(/form data/);
    img.setAttribute("referrerpolicy", "no-referrer");
    img.setAttribute("onerror", "fail()");
    expect(() => checkRendered("form-places")).toThrow(/form data/);
    img.removeAttribute("onerror");
    img.removeAttribute("loading");
    expect(() => checkRendered("form-places")).toThrow(/form data/);
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});
