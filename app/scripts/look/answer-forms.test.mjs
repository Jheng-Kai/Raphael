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
  let fill = { backgroundColor: "white" };
  vi.stubGlobal("getComputedStyle", node => ({ borderTopWidth: "1px", ...fill, userSelect: node.style.userSelect || "text" }));
  try {
    const controls = doc.querySelectorAll("button, [data-point]");
    for (const control of controls) {
      expect(() => checkRendered("form-spending")).toThrow("selection");
      control.style.userSelect = "none";
    }
    expect(checkRendered("form-spending").cards).toBe(1);
    fill = { backgroundColor: "rgba(0, 0, 0, 0)", backgroundImage: "linear-gradient(rgb(244, 244, 244), rgb(237, 237, 237))" };
    expect(checkRendered("form-spending").cards).toBe(1);
    fill.backgroundImage = "none";
    expect(() => checkRendered("form-spending")).toThrow("a form is a card in the shared frame");
    fill = { backgroundColor: "white" };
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
  doc.body.innerHTML = '<section class="conversation-card"><header class="card-head"><b>Page</b><span class="card-status">Failed</span></header><footer class="card-actions"><button class="btn pri">Retry</button></footer></section>';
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
    doc.querySelector("button").checkVisibility = () => false;
    expect(() => checkRendered("card-shell")).toThrow("a footer without a visible action");
    doc.querySelector("footer").checkVisibility = () => false;
    expect(() => checkRendered("card-shell")).not.toThrow();
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("a question's answer button stands inside its field (R-UI-17)", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<section class="conversation-card" data-owner-question="q" data-card-state="asked"><header class="card-head"><h3>Question</h3><button data-owner-answer="cancel"></button></header>' +
    '<div class="question-submit"><input class="mb-fin"><button class="btn sm pri">Send</button></div></section>';
  let button = { left: 440, right: 472, width: 32, top: 4, bottom: 28, height: 24 };
  for (const element of doc.querySelectorAll('*')) {
    element.checkVisibility = () => true;
    element.getBoundingClientRect = () => element.matches('.question-submit > button') ? button : { left: 0, right: 480, width: 480, top: 0, bottom: 33, height: 33 };
  }
  vi.stubGlobal('document', doc);
  vi.stubGlobal('getComputedStyle', () => ({ paddingRight: '0', borderRightWidth: '0', overflowY: 'visible', backgroundColor: 'rgb(255, 255, 255)', getPropertyValue: () => '32px' }));
  try {
    expect(() => checkRendered('card-shell')).not.toThrow();
    button = { ...button, top: 20, bottom: 44 };
    expect(() => checkRendered('card-shell')).toThrow('the answer button stands inside its field');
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
    "cmp-attach": rect(430, 846, 458, 874), "cmp-field": rect(472, 846, 910, 874), "cmp-pair": rect(920, 846, 948, 874) };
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
    places["cmp-attach"] = rect(430, 842, 462, 874);
    expect(() => checkRendered('page-inplace')).toThrow(/28 px round button/);
    places["cmp-attach"] = rect(430, 846, 458, 874);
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
    places["cmp-pair"] = rect(920, 846, 948, 874);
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

it("the forecast and table scenes check how they use the reply width", () => {
  for (const name of ["form-forecast-full", "form-table", "form-table-chart"]) {
    expect(scenes.find(scene => scene.name === name).steps).toContainEqual({ action: "check", name: "reply-measure" });
  }
  expect(scenes.find(scene => scene.name === "form-table").steps.some(step => step.action === "click")).toBe(false);
});

it("the table check rejects a frame, a column name to press and rows out of their written order", () => {
  const browser = new Window(), doc = browser.document;
  const rows = ["健身房 B | 988 | 2.2", "健身房 A | 1,288 | 0.7", "健身房 C | 1680 | 3.4"];
  doc.body.innerHTML = `<div class="page-agent"><section class="mb-chat"><div class="ans"><div class="message-text"><section class="rich-block message-table"><header class="rich-head" style="position:absolute"><div></div></header>
    <div class="rich-scroll"><table><thead><tr><th>健身房</th><th>月費</th><th>離家 km</th></tr></thead><tbody>${rows.map(row => `<tr>${row.split(" | ").map(cell => `<td>${cell}</td>`).join("")}</tr>`).join("")}</tbody></table></div></section></div></div></section></div>`;
  vi.stubGlobal("document", doc);
  vi.stubGlobal("getComputedStyle", ({ style }) => ({ borderTopWidth: style.borderTopWidth || "0px", borderRightWidth: "0px", backgroundColor: style.backgroundColor || "rgba(0, 0, 0, 0)", cursor: style.cursor || "auto", position: style.position || "static" }));
  const check = () => checkRendered("form-table"), table = doc.querySelector(".message-table"), head = doc.querySelector("th"), body = doc.querySelector("tbody");
  try {
    expect(check).not.toThrow();
    for (const [property, value] of [["borderTopWidth", "1px"], ["backgroundColor", "rgb(244, 244, 244)"]]) {
      table.style[property] = value;
      expect(check).toThrow("a table stands plain in its bubble");
      table.style[property] = "";
    }
    head.setAttribute("aria-sort", "ascending");
    expect(check).toThrow("no column name can be pressed");
    head.removeAttribute("aria-sort");
    head.style.cursor = "pointer";
    expect(check).toThrow("no column name can be pressed");
    head.style.cursor = "";
    for (const last of [0, 1]) {
      const written = [...body.children];
      body.append(written[last]);
      expect(check).toThrow("the rows keep the order they were written in");
      body.append(...written);
    }
    doc.querySelector(".rich-head").style.position = "static";
    expect(check).toThrow("the table's icons take no row");
    doc.querySelector(".rich-head").style.position = "absolute";
    doc.querySelector(".mb-chat").append(table);
    expect(check).toThrow("a table stands plain in its bubble");
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("all data, shopping and travel scenes measure the width of the reply", () => {
  const cards = scenes.filter(scene => /^form-(stock|holdings|spending|balances|transactions|scores|products|shipment|places|flights|hotels|cars|events)\b/.test(scene.name));
  expect(cards).toHaveLength(17);
  for (const scene of cards) expect(scene.steps, scene.name).toContainEqual({ action: "check", name: "reply-measure" });
});

it("reply measurements match the bubble edge within one pixel and reserve wider space only for visible tables", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = `<section class="thread"><div class="ra-body"><div class="chat-message" data-reply>
    <div class="ans-line"><div class="ans" data-table><div class="message-text"><p>Words</p><section class="rich-block message-table"><div class="rich-scroll"></div></section><section class="rich-block message-code"></section><section class="rich-block message-tasks"></section></div></div><div class="message-actions">Copy</div></div>
    <section class="rich-block message-forecast"></section><section class="rich-block message-chart"></section>
    <div class="ans-line"><div class="ans"><div class="message-text"><p>More words</p></div></div></div></div></div></section>`;
  const start = { room: 752, wide: 670, table: 642, code: 642, words: 532, plain: 560, card: 560, buttons: 60, overflow: 0, offset: 0, indent: 0 };
  let at = { ...start };
  browser.HTMLElement.prototype.checkVisibility = () => true;
  browser.HTMLElement.prototype.getBoundingClientRect = function () {
    const width = this.matches(".message-table, .rich-scroll") ? at.table : this.matches(".message-code") ? at.code : this.matches(".message-text > *") ? at.words : this.matches(".rich-block") ? at.card :
      this.matches(".ans") ? this.matches("[data-table]") ? at.wide : at.plain : this.matches(".message-actions") ? at.buttons : this.matches(".chat-message") ? at.indent + at.wide + 4 + at.buttons : at.room;
    const left = 40 + (this.closest("[data-table]") ? at.indent : 0) + (this.matches(".message-text > *, .rich-scroll") ? 14 : this.matches(".message-actions") ? at.wide + 4 : this.matches(".message-forecast") ? at.offset : 0);
    return { left, right: left + width, height: 100, width };
  };
  const scroll = doc.querySelector(".rich-scroll");
  Object.defineProperties(scroll, { clientWidth: { get: () => at.table }, scrollWidth: { get: () => at.table + at.overflow } });
  vi.stubGlobal("document", doc);
  vi.stubGlobal("getComputedStyle", () => ({ paddingRight: "14px", getPropertyValue: key => key === "--pa-bw" ? "560px" : "" }));
  const check = changes => { at = { ...start, ...changes }; return checkRendered("reply-measure").measurements; };
  try {
    expect(check().map(part => part.label)).toEqual(["bubble with a table", "rich-block message-forecast", "rich-block message-chart"]);
    expect(check()[0]).toMatchObject({ left: 40, edge: 600, wide: 710, end: 792 });
    expect(() => check({ card: 561 })).not.toThrow();
    for (const changes of [{ card: 562 }, { card: 558 }, { offset: 3 }, { plain: 562 }]) expect(() => check(changes), JSON.stringify(changes)).toThrow(/bubble edge/);
    expect(() => check({ indent: 3 })).toThrow(/a bubble starts at the reply's edge/);
    expect(() => check({ wide: 672 })).toThrow(/a table widens its bubble up to the room its buttons keep/);
    expect(() => check({ table: 700 })).toThrow(/message-table stays inside its bubble/);
    expect(() => check({ words: 560 })).toThrow(/the words beside a table keep the shared measure/);
    for (const code of [532, 600]) expect(() => check({ code }), String(code)).toThrow(/code beside a wide table ends where the table does/);
    expect(() => check({ buttons: 120 })).toThrow(/inside the conversation/);
    expect(() => check({ wide: 600, table: 572, code: 572 })).not.toThrow();
    expect(() => check({ wide: 600, table: 572, code: 572, overflow: 100 })).toThrow(/before scrolling/);
    expect(() => check({ overflow: 100 })).not.toThrow();
    expect(() => check({ wide: 600, table: 572, code: 572, overflow: 100, buttons: 148 })).not.toThrow();
    scroll.hidden = true;
    expect(() => check()).toThrow(/words end within the bubble edge/);
    expect(check({ wide: 560, table: 532 })[0].label).toBe("bubble");
    scroll.hidden = false;
    const narrow = { room: 360, wide: 278, plain: 278, card: 278, table: 250, code: 250, words: 250 };
    expect(() => check(narrow)).not.toThrow();
    for (const changes of [{ card: 270 }, { plain: 280 }]) expect(() => check({ ...narrow, ...changes }), JSON.stringify(changes)).toThrow(/bubble edge/);
    doc.querySelectorAll(".message-forecast, .message-chart, .ans-line:last-child").forEach(part => part.remove());
    expect(check()).toHaveLength(1);
    doc.querySelectorAll(".rich-block").forEach(part => part.remove());
    expect(() => check()).toThrow(/a visible part to measure/);
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("a card's well is a step from its card towards the words in both themes, on a plain or a graded ground", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<section class="conversation-card"><header class="card-head"><span class="card-status">Ready</span></header><div class="card-well">Words</div></section>';
  for (const element of doc.querySelectorAll('*')) {
    element.checkVisibility = () => true;
    element.getBoundingClientRect = () => ({ left: 0, right: 520, width: 520, height: 50 });
  }
  let card, well;
  vi.stubGlobal("document", doc);
  vi.stubGlobal("getComputedStyle", node => ({ paddingRight: "0", borderRightWidth: "0", overflowY: "visible", ...(node.matches(".card-well") ? { backgroundColor: well } : card) }));
  const shell = (ground, ink, fill) => { card = { color: ink, backgroundColor: "rgba(0, 0, 0, 0)", backgroundImage: ground }; well = fill; return () => checkRendered("card-shell"); };
  const light = "linear-gradient(rgb(244, 244, 244), rgb(237, 237, 237))", dark = "linear-gradient(rgb(35, 35, 35), rgb(27, 27, 27))";
  try {
    expect(shell(light, "rgb(17, 17, 17)", "color(srgb 0.0667 0.0667 0.0667 / 0.06)")).not.toThrow();
    expect(shell(dark, "rgb(240, 240, 240)", "color(srgb 0.9412 0.9412 0.9412 / 0.06)")).not.toThrow();
    for (const fill of ["rgba(0, 0, 0, 0)", "rgb(10, 10, 10)"]) expect(shell(dark, "rgb(240, 240, 240)", fill), fill).toThrow("a step from its card's ground towards the words");
    expect(shell(light, "rgb(17, 17, 17)", "rgb(255, 255, 255)")).toThrow("a step from its card's ground towards the words");
    card = { color: "rgb(17, 17, 17)", backgroundColor: "rgb(255, 255, 255)" }; well = "rgb(240, 240, 240)";
    expect(() => checkRendered("card-shell")).not.toThrow();
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("a link in a bubble keeps the words' colour over a line, in a reply and in a group", () => {
  const browser = new Window(), doc = browser.document;
  const chip = (url, name) => `<a class="message-link link-chip" data-url="${url}" data-link-state="ready"><span class="link-mark"><svg></svg></span><span class="link-name">${name}</span></a>`;
  const address = "https://x.com/someone/status/1?ref_src=twsrc";
  doc.body.innerHTML = `<div class="thread"><div class="chat-message" data-reply><div class="message-text">${chip("http://127.0.0.1:5173", "127.0.0.1:5173")}${chip("https://example.com", "Example page")}</div></div>
    <div class="au-room-message"><div class="message-text">${chip(address, "Sample")}</div></div></div>`;
  for (const element of doc.querySelectorAll('*')) {
    element.checkVisibility = () => true;
    element.getBoundingClientRect = () => ({ left: 0, right: 16, width: 16, height: 16 });
  }
  let link;
  const plain = { color: "rgb(17, 17, 17)", lineHeight: "22px", textDecorationLine: "none" };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", { __look: { calls: [{ method: "rooms.send", params: { text: address } }] } });
  vi.stubGlobal("getComputedStyle", node => node.matches(".message-link") ? { ...plain, ...link } : plain);
  try {
    for (const name of ["link-chips", "room-link-sent"]) {
      link = { textDecorationLine: "underline" };
      expect(() => checkRendered(name), name).not.toThrow();
      for (const wrong of [{ textDecorationLine: "none" }, { textDecorationLine: "underline", color: "rgb(10, 124, 196)" }]) {
        link = wrong;
        expect(() => checkRendered(name), name).toThrow("the words' colour over a line");
      }
    }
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
  const card = kind => `<section class="rich-form message-${kind}" style="${kind === "chart" ? "user-select:none;" : ""}border-top-width:1px;border-top-style:solid;background-color:rgb(22, 22, 22)">${kind === "board" ? '<article class="board-card" data-point="Review"></article>' : ""}${kind === "chart" ? `<svg>${'<circle data-point="Mon"><title>Value: 3</title></circle>'.repeat(6)}</svg>` : ""}</section>`;
  doc.body.innerHTML = `<div class="page-agent"><section class="mb-chat" hidden>${card("forecast")}</section><section class="mb-chat"><div class="au-room-message">${["forecast", "board", "chart"].map(card).join("")}</div></section></div>`;
  vi.stubGlobal("document", doc); vi.stubGlobal("getComputedStyle", node => browser.getComputedStyle(node));
  try {
    expect(() => checkRendered("form-room")).not.toThrow();
    doc.querySelector(".message-chart").style.userSelect = "text";
    expect(() => checkRendered("form-room")).toThrow(/selection/);
  }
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

it("the checklist check rejects a row that blocks selecting the task words", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = `<div class="page-agent"><section class="mb-chat"><div class="ans"><div class="message-text">
    <section class="message-table"><table><thead><tr><th>Item</th></tr></thead></table></section>
    <section class="rich-block message-tasks"><ul>${[true, true, false].map(tick => `<li class="message-task"><input type="checkbox"${tick ? " checked" : ""}><span>Task</span></li>`).join("")}</ul></section></div></div></section></div>`;
  vi.stubGlobal("document", doc);
  vi.stubGlobal("localStorage", { getItem: () => '{"first":true}' });
  vi.stubGlobal("getComputedStyle", node => ({ borderTopWidth: "0px", borderRightWidth: "0px", backgroundColor: "rgba(0, 0, 0, 0)", userSelect: node.style.userSelect || "text" }));
  try {
    expect(() => checkRendered("form-tasks")).not.toThrow();
    doc.querySelector("li").style.userSelect = "none";
    expect(() => checkRendered("form-tasks")).toThrow("task words");
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("failed mail shows one explanation above the fields", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<section data-mail-card data-mail-state="failed"><header class="card-head"></header><textarea data-mail-field="body"></textarea><p role="alert" class="card-failure-note">Check delivery</p><button data-act="mail-send"></button></section>';
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", { __look: { calls: [], sent: [] } });
  try {
    const note = doc.querySelector("p");
    note.checkVisibility = () => true;
    note.getBoundingClientRect = () => ({width: 160, height: 20});
    expect(() => checkRendered("card-mail-failed")).toThrow("one reason");
    doc.querySelector("header").after(note);
    expect(() => checkRendered("card-mail-failed")).not.toThrow();
    doc.querySelector("section").append(note.cloneNode(true));
    expect(() => checkRendered("card-mail-failed")).toThrow("one reason");
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("connected drafts stay readable without opening a disclosure", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<section data-permission-card><div class="card-well"><div class="card-field"></div><div class="card-field">#規劃</div><div class="card-field">123.456</div><p class="card-body" style="white-space:pre-wrap;overflow-wrap:anywhere">請確認範例排程，並回覆方便討論的時間。</p></div></section>';
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", { __look: { calls: [] } });
  vi.stubGlobal("getComputedStyle", node => browser.getComputedStyle(node));
  try {
    const body = doc.querySelector("p");
    body.checkVisibility = () => true;
    body.getBoundingClientRect = () => ({width: 160, height: 40});
    expect(() => checkRendered("card-message")).not.toThrow();
    body.style.whiteSpace = "normal";
    expect(() => checkRendered("card-message")).toThrow("line breaks");
    body.style.whiteSpace = "pre-wrap";
    body.style.overflowWrap = "normal";
    expect(() => checkRendered("card-message")).toThrow("wraps");
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("an unreadable stored picture stays named and actionable in the thread", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<div class="ra-body"><button class="attachment-picture"><img data-attachment hidden alt="Plan.png"><span class="picture-error"><bdi>Plan.png</bdi><span>Could not load. Try again.</span></span></button></div>';
  vi.stubGlobal("document", doc);
  try {
    const note = doc.querySelector(".picture-error");
    note.checkVisibility = () => true;
    note.getBoundingClientRect = () => ({width: 96, height: 96});
    expect(() => checkRendered("generated-image-failed")).not.toThrow();
    doc.querySelector("button").disabled = true;
    expect(() => checkRendered("generated-image-failed")).toThrow("another try");
    doc.querySelector("button").disabled = false;
    doc.querySelector("bdi").remove();
    expect(() => checkRendered("generated-image-failed")).toThrow("name");
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("a service status sits at the right edge of its column or wraps to the name's left edge", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<section class="conversation-card service-card"><header class="card-head"><div class="card-heading"><b class="card-title">Service</b></div><span class="card-status">Approval needed</span></header></section>';
  const box = (left, top, width) => ({ left, top, right: left + width, bottom: top + 20, width, height: 20 });
  for (const element of doc.querySelectorAll("*")) {
    element.checkVisibility = () => true;
    element.getBoundingClientRect = () => box(0, 0, 520);
  }
  doc.querySelector(".card-head").getBoundingClientRect = () => box(70, 16, 320);
  doc.querySelector(".card-title").getBoundingClientRect = () => box(70, 16, 180);
  const placeStatus = (left, top) => { doc.querySelector(".card-status").getBoundingClientRect = () => box(left, top, 120); };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("getComputedStyle", () => ({ paddingRight: "16", borderRightWidth: "1", overflowY: "visible" }));
  try {
    placeStatus(270, 16);
    expect(() => checkRendered("card-shell")).not.toThrow();
    placeStatus(70, 40);
    expect(() => checkRendered("card-shell")).not.toThrow();
    placeStatus(270, 40);
    expect(() => checkRendered("card-shell")).toThrow("under the title");
    placeStatus(260, 16);
    expect(() => checkRendered("card-shell")).toThrow("right padding");
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("only quoted cards may stand inside a reply bubble", () => {
  const browser = new Window(), doc = browser.document;
  vi.stubGlobal("document", doc);
  vi.stubGlobal("innerWidth", 720);
  try {
    doc.body.innerHTML = '<div class="page-agent"><div class="chat-message"><div class="ans"><blockquote><section class="rich-block message-image"><button data-rich-act="load-image"></button></section></blockquote></div></div></div>';
    const card = doc.querySelector(".rich-block");
    expect(checkRendered("rich-image").cards).toBe(1);
    doc.querySelector(".ans").append(card);
    expect(() => checkRendered("rich-image")).toThrow("between bubbles");
    doc.querySelector(".chat-message").append(card);
    expect(checkRendered("rich-image").cards).toBe(1);
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});
