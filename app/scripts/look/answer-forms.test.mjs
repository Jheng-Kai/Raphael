import { Window } from "happy-dom";
import { expect, it, vi } from "vitest";
import { checkRendered } from "./checks.mjs";
import { sceneLatinNames } from "./runner.mjs";
import { auditDocument } from "./audit.mjs";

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
  // A page card's hidden × was once taken by the shared failure of a link the page could not open.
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
  // A failed page's 再試一次 stood at the card's left in a row its parent had shrunk to the button, and passed.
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
  // The judge on 6e2ca315: 送出回答 was 22 px tall beside a 30 px field, and 28 px was read for both card buttons.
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
  // The × once stood outside a dialog's page; the page now replaces the conversation, the header's arrow goes back, and (R-PAGE-08)
  // it takes the whole area beside the sidebar with the page's own pill in the header's centre and Share at its right.
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<div class="page-agent"><div class="mb-det" hidden></div><section class="mb-chat"><div class="mb-head"><span class="mb-head-l"><button class="icon back" data-page-back aria-label="返回"><svg></svg></button></span>' +
    '<span class="mb-head-c"><span class="conversation-head" hidden><span class="mb-pill">小晴</span></span><span class="pgv-pill"><svg class="i"></svg>輕量後背包</span></span>' +
    '<div class="ra-tools"><button class="icon share" data-page-act aria-label="存成檔案"><svg></svg></button></div></div>' +
    '<div class="ra-stage is-page" data-page-kind="page"><div class="ra-scroll"></div><div class="pgv"><div class="pgv-body"><div class="pgv-page"><div class="pgv-frame-box"><iframe class="pg-frame"></iframe></div><div class="pgv-head"></div><div class="pgv-foot"></div></div></div><div class="pgv-status" hidden></div></div>' +
    '<div class="ra-dock"><div class="composer"><div class="cmp-row"><div class="cmp-field"></div><div class="cmp-bar"><button class="cmp-attach"></button><button class="cmp-mode"></button><span class="cmp-model"></span><span class="cmp-pair"></span></div></div></div></div></div><section class="pg-card"><b class="card-title">輕量後背包</b></section></section></div>';
  const rect = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
  // Since R-PAGE-11 the area runs to the window's foot (900) and the composer's pill stands over it, 14 px above the foot and 52 px tall; since
  // R-PAGE-10 the page's window is the frame, which fills the area from the window's top edge down to its foot under the transparent header (R-PAGE-16).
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
  // The dock draws no band and takes no pointer; the composer floats on its own surface, edge and shadow.
  const band = { backgroundColor: "rgba(0, 0, 0, 0)", backgroundImage: "none", pointerEvents: "none" };
  // What the window paints behind the page (the area's ::before) and which of the composer's setting-up controls are drawn.
  const drawn = { before: "none", controls: false, header: false };
  vi.stubGlobal('getComputedStyle', (element, pseudo) => pseudo ? { content: drawn.before, backgroundColor: "rgba(0, 0, 0, 0)" } : ({ display: /cmp-(mode|model)/.test(element.className) && !drawn.controls ? "none" : "block", visibility: /^(ra-scroll|pgv-foot|pgv-head)$/.test(element.className) ? "hidden" : "visible", pointerEvents: "auto", borderRadius: element.className === "pgv-frame-box" ? "0px" : "999px", borderTopLeftRadius: "999px",
    borderTopWidth: element.className === "cmp-row" ? "1px" : "0px", backgroundColor: element.className === "mb-head" && !drawn.header ? "rgba(0, 0, 0, 0)" : "rgb(31, 31, 31)", backgroundImage: "none", maskImage: "none", top: "60px", height: "840px", overflow: "visible", overflowY: element.className === "pgv-page" ? "hidden" : "auto",
    boxShadow: element.className === "cmp-row" ? "rgba(0, 0, 0, 0.06) 0px 6px 20px 0px" : "none", marginLeft: "0px", paddingLeft: "0px", paddingRight: "0px", maxWidth: "none",
    paddingTop: "0px", paddingBottom: "0px", borderTopLeftRadius: "999px", getPropertyValue: name => ({ "--sp-6": "32px", "--pgv-pill-h": "52px", "--pgv-pill-max": "660px", "--pgv-pill-gap": "14px" })[name] ?? "", ...(element.className === "ra-dock" ? band : {}) }));
  try {
    expect(checkRendered('page-inplace').width).toBe(820);
    // A dialog over the page, the arrow far from the header's left, the panel still open, the member's pill still there, no Share,
    // a page with margins either side, a page cut off at the composer's row or on a band behind it, a title line in the page: each is refused.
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
    // Cut off where the composer's row begins (a band of the page must not stand there).
    places["pgv-page"] = rect(280, 0, 1100, 790);
    expect(() => checkRendered('page-inplace')).toThrow(/fills the area|runs to the window's foot/);
    places["pgv-page"] = rect(280, 0, 1100, 900);
    band.backgroundColor = "rgb(10, 10, 10)";
    expect(() => checkRendered('page-inplace')).toThrow(/no band behind the composer/);
    band.backgroundColor = "rgba(0, 0, 0, 0)";
    band.pointerEvents = "auto";
    expect(() => checkRendered('page-inplace')).toThrow(/no band behind the composer/);
    band.pointerEvents = "none";
    // The page's window ends above the composer's row instead of running to the window's foot (R-PAGE-11): a strip stands under it, refused.
    places["pg-frame"] = rect(280, 0, 1100, 790); places["pgv-frame-box"] = rect(280, 0, 1100, 790);
    expect(() => checkRendered('page-inplace')).toThrow(/fills the area from the window's top edge to its foot/);
    // A strip of the app's own colour above the page (the frame starting under the header's band, as it once did): refused.
    places["pg-frame"] = rect(280, 60, 1100, 900); places["pgv-frame-box"] = rect(280, 60, 1100, 900);
    expect(() => checkRendered('page-inplace')).toThrow(/fills the area from the window's top edge to its foot/);
    places["pg-frame"] = rect(280, 0, 1100, 900); places["pgv-frame-box"] = rect(280, 0, 1100, 900);
    // The window paints something behind the page (an area's ::before, or a colour the page said): refused.
    drawn.before = '""';
    expect(() => checkRendered('page-inplace')).toThrow(/paints nothing behind the page/);
    drawn.before = "none";
    doc.querySelector(".pgv-page").style.setProperty("--pgv-bg", "rgb(10, 10, 10)");
    expect(() => checkRendered('page-inplace')).toThrow(/no colour of the page's is painted by the window/);
    doc.querySelector(".pgv-page").style.removeProperty("--pgv-bg");
    // A header that paints a surface of its own over the page (a black band across the top of a light page) is refused.
    drawn.header = true;
    expect(() => checkRendered('page-inplace')).toThrow(/the header is transparent over the page/);
    drawn.header = false;
    // The composer keeps its setting-up controls while a page stands (R-PAGE-15), or is no longer one row: refused.
    drawn.controls = true;
    expect(() => checkRendered('page-inplace')).toThrow(/composer is one line while a page stands/);
    drawn.controls = false;
    places["cmp-pair"] = rect(472, 872, 504, 904);
    expect(() => checkRendered('page-inplace')).toThrow(/one row/);
    places["cmp-pair"] = rect(920, 844, 952, 876);
    // The composer over a page is a small pill (R-PAGE-18) 52 px tall, at most 660 px wide, 14 px above the window's foot and centred over the page:
    // a bar as wide as the thread's, a taller or shorter one, one that stands higher or lower, and one off centre are each refused.
    places["cmp-row"] = rect(300, 834, 1080, 886);
    expect(() => checkRendered('page-inplace')).toThrow(/small pill, not the full-width bar/);
    places["cmp-row"] = rect(420, 822, 960, 886);
    expect(() => checkRendered('page-inplace')).toThrow(/as tall as its token/);
    places["cmp-row"] = rect(420, 824, 960, 876);
    expect(() => checkRendered('page-inplace')).toThrow(/14 px above the window's foot/);
    places["cmp-row"] = rect(300, 834, 840, 886);
    expect(() => checkRendered('page-inplace')).toThrow(/centred over the page/);
    places["cmp-row"] = rect(420, 834, 960, 886);
    // A band or a fade of the app's own across the page's foot, from an element that is not the page, the pill or the answer line, is refused.
    doc.querySelector(".ra-dock").insertAdjacentHTML("afterend", '<div class="foot-fade"></div>');
    places["foot-fade"] = rect(280, 790, 1100, 900);
    const fadeEl = doc.querySelector(".foot-fade");
    fadeEl.checkVisibility = () => true;
    fadeEl.getBoundingClientRect = () => places["foot-fade"];
    expect(() => checkRendered('page-inplace')).toThrow(/nothing draws a band or fade across the page's foot/);
    doc.querySelector(".foot-fade").remove();
    // An area that scrolls (it once did; the page scrolls in its frame now) is refused.
    const scrolling = doc.querySelector(".pgv-page");
    Object.defineProperty(scrolling, "scrollHeight", { value: 2000, configurable: true }); Object.defineProperty(scrolling, "clientHeight", { value: 900, configurable: true });
    expect(() => checkRendered('page-inplace')).toThrow(/the area does not scroll/);
    delete scrolling.scrollHeight; delete scrolling.clientHeight;
    doc.body.querySelector(".pgv-page").insertAdjacentHTML("afterbegin", '<h2 class="pgv-title">輕量後背包</h2>');
    expect(() => checkRendered('page-inplace')).toThrow(/title is the pill's/);
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("form checks count the active conversation without hidden private replies", () => {
  const browser = new Window(), doc = browser.document;
  const card = kind => `<section class="message-${kind}"><button data-rich-act="copy-source"></button>${kind === "chart" ? `<svg>${'<circle><title>Value: 3</title></circle>'.repeat(6)}</svg>` : ""}</section>`;
  doc.body.innerHTML = `<div class="page-agent"><section class="mb-chat" hidden>${card("forecast")}</section><section class="mb-chat"><div class="au-room-message">${["forecast", "board", "chart"].map(card).join("")}</div></section></div>`;
  vi.stubGlobal("document", doc);
  try { expect(() => checkRendered("form-room")).not.toThrow(); }
  finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});
