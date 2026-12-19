import { Window } from "happy-dom";
import { expect, it, vi } from "vitest";
import { checkRendered } from "./checks.mjs";
import batch from "./scenes/batch.mjs";

it("checks that send now leaves the owner bubble between the earlier replies", () => {
  const browser = new Window();
  const { document } = browser;
  const { turns: [work, owner], sendNowAnswer } = batch.find(scene => scene.name === "owner-sendnow-order").fixture;
  document.body.innerHTML = `<div class="thread">
    <div class="tn" data-id="2072"><div data-seq="1"><div data-reply><span class="message-text">${work.messages[0].text}</span></div></div></div>
    <div class="tn" data-id="2073"><div class="owner-message"><span class="message-text">${owner.question}</span></div></div>
    <div class="tn" data-id="2072" data-after="2073"><div data-seq="2"><div data-reply><span class="message-text">${work.messages[1].text}</span></div></div></div>
    <div class="tn" data-id="2073"><div data-reply><span class="message-text">${sendNowAnswer}</span></div></div>
  </div>`;
  const nodes = [...document.querySelectorAll(".message-text")];
  const place = (node, top) => { node.getBoundingClientRect = () => ({ top, bottom: top + 20, width: 100, height: 20 }); };
  nodes.forEach((node, index) => { node.checkVisibility = () => true; place(node, index * 30); });
  browser.__look = { calls: [{ method: "agent.history.send_now", params: { turn_id: owner.id } }] };
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  try {
    const check = () => checkRendered("owner-sendnow-order");
    expect(check).not.toThrow();
    expect(work.messages[1].after_turn_id).toBe(owner.id);
    place(nodes[2], 10);
    expect(check).toThrow("in that order");
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it.each(["light", "dark"])("checks the sidebar release row's colour and alignment in %s", theme => {
  const browser = new Window();
  const { document } = browser;
  const blue = theme === "light" ? "#0a7cc4" : "#5cc4ff";
  const text = theme === "light" ? "#0a0a0a" : "#f5f5f5";
  const line = theme === "light" ? "#dedede" : "#303030";
  document.body.innerHTML = `<style>
      :root { --raphael-icon: ${blue}; --text: ${text}; --line: ${line}; }
      .sidebar-update-btn { color: var(--text); border: 1px solid var(--line); text-align: center; }
      .sidebar-update-btn[data-update-ready], .sidebar-update-btn[data-update-updating] { border-color: var(--raphael-icon); }
      .sidebar-update-btn .i { color: var(--raphael-icon); }
    </style><nav class="side"><button class="sidebar-update-btn" data-update-ready><svg class="i"></svg><span class="nav-t">Restart to update</span></button></nav>`;
  const button = document.querySelector("button"), icon = button.querySelector("svg"), words = button.querySelector(".nav-t");
  const rect = (left, right) => ({ left, right, width: right - left, top: 0, bottom: 20, height: 20 });
  button.getBoundingClientRect = () => rect(0, 200);
  icon.getBoundingClientRect = () => rect(36, 52);
  words.getBoundingClientRect = () => rect(60, 164);
  document.createRange = () => ({ selectNodeContents() {}, getBoundingClientRect: () => words.getBoundingClientRect() });
  vi.stubGlobal("document", document);
  vi.stubGlobal("innerWidth", 1120);
  vi.stubGlobal("getComputedStyle", element => browser.getComputedStyle(element));
  const ready = () => checkRendered("sidebar-update");
  try {
    for (const state of ["ready", "updating"]) {
      button.toggleAttribute("data-update-ready", state === "ready");
      button.toggleAttribute("data-update-updating", state === "updating");
      button.disabled = state === "updating";
      words.textContent = state === "ready" ? "Restart to update" : "Updating";
      const name = state === "ready" ? "sidebar-update" : "sidebar-update:updating";
      const check = () => checkRendered(name);
      expect.soft(check()).toEqual({ check: name });
      button.style.borderColor = "var(--line)";
      expect.soft(check).toThrow("the update pill has a Raphael-blue hairline border");
      button.style.removeProperty("border-color");
      words.style.color = "var(--raphael-icon)";
      expect.soft(check).toThrow("the update action uses the normal text colour");
      words.style.removeProperty("color");
    }
    button.removeAttribute("data-update-updating");
    button.disabled = false;
    words.setAttribute("data-update-waiting", "");
    words.textContent = "Waiting for members";
    button.title = words.textContent;
    const waiting = () => checkRendered("sidebar-update:waiting");
    expect.soft(waiting).not.toThrow();
    expect.soft(ready).toThrow("the ready update row is visible");
    button.style.borderColor = "var(--raphael-icon)";
    expect.soft(waiting).toThrow("the waiting or error row has the ordinary hairline border");
    button.style.removeProperty("border-color");

    words.removeAttribute("data-update-waiting");
    button.setAttribute("data-update-error", "");
    const error = () => checkRendered("sidebar-update:error");
    expect.soft(error).not.toThrow();
    button.style.borderColor = "var(--raphael-icon)";
    expect.soft(error).toThrow("the waiting or error row has the ordinary hairline border");
    button.removeAttribute("data-update-error");
    words.textContent = "Restart to update";
    button.removeAttribute("title");
    button.setAttribute("data-update-ready", "");
    button.style.removeProperty("border-color");
    icon.getBoundingClientRect = () => rect(12, 28);
    words.getBoundingClientRect = () => rect(36, 140);
    expect.soft(ready).toThrow("centred in the button");
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it("checks that a busy skill update stays on the title line before the actions", () => {
  const browser = new Window();
  const { document } = browser;
  document.body.innerHTML = `<div class="modal-scrim"><section class="skl-page">
    <header class="skl-page-head"><div class="skl-page-title" style="column-gap: 8px">
      <span class="back-title"><h1 class="skl-page-name" style="text-overflow: ellipsis">Notes</h1></span>
      <button class="btn sm skl-update" data-skl="refresh" data-key="set:1" disabled aria-busy="true" style="flex-shrink: 0"><span class="spin" aria-hidden="true"></span>更新</button>
      <div class="skl-page-actions"><button data-skl="remove" disabled></button></div>
    </div></header><p class="skl-source">owner/notes</p>
  </section></div>`;
  const rect = (left, top = 0) => ({ left, right: left + 60, top, bottom: top + 24, width: 60, height: 24 });
  const update = document.querySelector(".skl-update");
  document.querySelector("h1").getBoundingClientRect = () => rect(40);
  document.querySelector(".skl-page-actions").getBoundingClientRect = () => rect(280);
  update.getBoundingClientRect = () => rect(108);
  vi.stubGlobal("document", document);
  vi.stubGlobal("getComputedStyle", element => browser.getComputedStyle(element));
  const check = () => checkRendered("skill-library-refresh");
  try {
    expect(check()).toEqual({ check: "skill-library-refresh" });
    update.getBoundingClientRect = () => rect(108, 30);
    expect(check).toThrow("beside the title");
    update.getBoundingClientRect = () => rect(220);
    expect(check).toThrow("beside the title");
    document.querySelector(".skl-source").append(update);
    expect(check).toThrow("beside the title");
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it("checks the Tools card and rejects a highlighted row without keyboard focus", () => {
  const browser = new Window();
  const { document } = browser;
  document.body.innerHTML = `<style>
      :root { --panel: rgb(248, 248, 248); }
      .slist { background: var(--panel); border: 1px solid; }
      .slist > .row { min-height: 52px; background: rgba(0, 0, 0, 0); box-shadow: none; }
    </style><div class="modal-body"><div class="set-content">
      <header class="set-head"><h1 id="set-title">Tools</h1><button class="close-button">Close</button></header>
      <section class="sgroup" data-svc-section><h2>Services</h2><div class="slist">
        ${["search", "read", "vision", "pdf", "speech"].map(id => `<div class="row row-open" data-id="${id}">
          <div class="lbl"><div class="t">${id}</div><div class="d">Current provider</div></div>
          <div class="ctl"><button class="tg" role="switch"></button><button class="btn icon row" data-svc="open"></button></div>
        </div>`).join("")}
      </div></section></div></div>`;
  for (const element of document.querySelectorAll(".set-content *")) {
    const left = element.matches(".ctl, .ctl > *") ? 120 : 0;
    const right = element.matches(".lbl, .lbl > *") ? 100 : 200;
    element.getBoundingClientRect = () => ({ left, right, width: right - left, height: 52 });
  }
  vi.stubGlobal("document", document);
  vi.stubGlobal("getComputedStyle", element => browser.getComputedStyle(element));
  const check = () => checkRendered("tools-settings-template");
  try {
    expect(check()).toEqual({ check: "tools-settings-template", rows: 5 });
    const first = document.querySelector(".slist > .row");
    first.style.backgroundColor = "rgb(230, 230, 230)";
    expect(check).toThrow("rows without keyboard focus have no highlight");
    first.style.backgroundColor = "rgba(0, 0, 0, 0)";
    document.querySelector(".slist").className = "cs-list";
    expect(check).toThrow("Services has the shared section title and card");
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it("checks a middle Settings row's full-width hover layer", () => {
  const browser = new Window();
  const { document } = browser;
  document.body.innerHTML = '<div class="slist"><div class="row"></div><div class="row row-open"></div><div class="row"></div></div>';
  const card = document.querySelector(".slist"), row = card.children[1];
  const matches = row.matches.bind(row);
  row.matches = selector => matches(selector.replace(":hover", ""));
  card.getBoundingClientRect = () => ({ left: 0, right: 240 });
  row.getBoundingClientRect = () => ({ left: 17, right: 223 });
  const hover = "rgb(234, 234, 234)";
  const layer = { backgroundColor: hover, top: "0px", bottom: "0px", left: "-16px", right: "-16px" };
  vi.stubGlobal("document", {
    querySelector: selector => document.querySelector(selector.replace(":hover", "")),
    createElement: tag => document.createElement(tag),
  });
  vi.stubGlobal("getComputedStyle", (_element, pseudo) => pseudo === "::after" ? layer : { color: hover });
  try {
    expect(checkRendered("settings-list-hover")).toEqual({ check: "settings-list-hover", fill: hover });
    layer.right = "0px";
    expect(() => checkRendered("settings-list-hover")).toThrow("both edges of the card");
    layer.right = "-16px";
    layer.backgroundColor = "transparent";
    expect(() => checkRendered("settings-list-hover")).toThrow("the shared row layer has the hover fill");
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it.each(["host", "docker"])("aligns the %s screen card to the Library filter row within one pixel", transport => {
  const browser = new Window();
  const doc = browser.document;
  const toolbar = transport === "host" ? '<div class="host-browser-toolbar"></div>' : "";
  doc.body.innerHTML = `<aside class="mb-det" data-details-tab="library"><div class="mb-det-scroll">
    <div class="lib-filters"></div><section class="desktop-panel"><div class="desktop-screen">${toolbar}</div></section>
  </div></aside>`;
  const rectangle = (top, left, height) => ({ top, left, right: left + 320, bottom: top + height, width: 320, height });
  const row = doc.querySelector(".lib-filters"), screen = doc.querySelector(".desktop-screen");
  const bar = screen.querySelector(".host-browser-toolbar");
  const toolbarHeight = bar ? 64 : 0;
  let top = 150, left = 20;
  row.getBoundingClientRect = () => rectangle(150, 20, 32);
  screen.getBoundingClientRect = () => rectangle(top, left, 225 + toolbarHeight);
  if (bar) bar.getBoundingClientRect = () => rectangle(top, left, toolbarHeight);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", browser);
  const check = () => checkRendered(`computer-canvas-place:${transport}`);
  try {
    expect(checkRendered("computer-library-anchor")).toMatchObject({ top: 150, left: 20 });
    doc.querySelector(".mb-det").dataset.detailsTab = "computer";
    expect(check()).toMatchObject({ top: 150, libraryTop: 150 });
    top += 1;
    expect(check()).toMatchObject({ top: 151, libraryTop: 150 });
    top += 1;
    expect(check).toThrow("starts at the Library filter row");
    top = 150;
    left += 2;
    expect(check).toThrow("same side insets");
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it("reports each shifted scroll container and the app root's position", () => {
  const browser = new Window();
  const doc = browser.document;
  doc.body.innerHTML = '<div class="wbody"><nav id="nav"></nav><main id="main"></main></div>';
  const app = doc.querySelector(".wbody");
  let appRootY = 0;
  app.getBoundingClientRect = () => ({ top: appRootY });
  Object.defineProperty(doc, "scrollingElement", { value: doc.documentElement });
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", browser);
  const check = () => checkRendered("page-unshifted");
  try {
    expect(check()).toEqual({ check: "page-unshifted", windowY: 0, documentTop: 0, bodyTop: 0, appTop: 0, mainTop: 0, navTop: 0, appRootY: 0 });
    for (const [element, property, report] of [
      [browser, "scrollY", "windowY"], [doc.scrollingElement, "scrollTop", "documentTop"], [doc.body, "scrollTop", "bodyTop"],
      [app, "scrollTop", "appTop"], [doc.getElementById("main"), "scrollTop", "mainTop"], [doc.getElementById("nav"), "scrollTop", "navTop"],
    ]) {
      Object.defineProperty(element, property, { value: 60, configurable: true });
      expect(check).toThrow(`${report}=60`);
      Object.defineProperty(element, property, { value: 0 });
    }
    appRootY = -60;
    expect(check).toThrow("appRootY=-60");
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it.each(["keys", "apps"])("hit-tests the dim at the window edges of the %s step", step => {
  const highlightsSearch = step === "apps";
  const browser = new Window();
  const doc = browser.document;
  Object.defineProperties(doc.documentElement, {
    clientWidth: { value: 720 },
    clientHeight: { value: 600 },
  });
  doc.documentElement.style.setProperty("--float", "rgb(240, 240, 240)");
  doc.documentElement.style.setProperty("--raphael-color", "rgb(61, 181, 255)");
  doc.body.innerHTML = `
    <nav id="nav"><div class="sidebar-conversations"></div><button class="sidebar-account"></button></nav>
    <main id="main"></main>
    ${highlightsSearch ? '<div class="modal-scrim" data-standalone="connections"><div class="modal"><input id="conn-search"><button>Telegram Connect</button></div></div>' : ""}
    <div class="window-chrome" id="window-chrome">
      <div class="window-drag"></div>
      <div class="window-controls"><button class="window-button"><svg></svg></button></div>
    </div>
    <div class="tour" data-mode="step" data-step="${step}" data-state="${highlightsSearch ? "see" : "do"}" data-dim="${highlightsSearch ? "spot" : "all"}">
      <div class="tour-catch" style="--scrim: rgba(0, 0, 0, 0.5); background-color: rgba(0, 0, 0, 0.5); opacity: 1; pointer-events: auto"></div>
      <div class="tour-spot" style="pointer-events: none; animation-name: none; border-radius: 12px; outline-width: 2px; outline-style: solid; outline-color: rgb(61, 181, 255); outline-offset: 0px; box-shadow: 0 0 8px blue" ${highlightsSearch ? "" : "hidden"}></div>
      <div class="tour-ground">
        <div class="tour-slime"><div class="slime-surface" style="--slime-color: #3db5ff"><div class="slime-body"></div></div></div>
        <div class="tour-glow" style="background-image: radial-gradient(black, transparent); opacity: 0.5"></div>
      </div>
      <div class="tour-bubble" role="dialog" aria-label="Tour" style="background-color: var(--float)">
        <div class="tour-head">
          <h2 class="tour-title">${highlightsSearch ? "Connect apps" : "Call me anytime"}</h2>
          <button class="btn icon close-button" data-tour="close" aria-label="End tour"><svg></svg></button>
        </div>
        <p class="tour-text">Raphael's guided tour</p>
        <span class="tour-count" role="img" aria-label="Step ${highlightsSearch ? 5 : 11} of 11">${Array.from({ length: 11 }, (_, index) =>
          `<span class="tour-dot"${index === (highlightsSearch ? 4 : 10) ? " data-current" : ""}></span>`).join("")}</span>
        ${highlightsSearch ? '<div class="tour-foot"><div class="tour-buttons"><button class="btn sm pri" data-tour="gotIt">Got it</button></div></div>' : ""}
        <div class="tour-keys"><kbd>Alt</kbd><kbd>R</kbd></div>
      </div>
    </div>`;
  const measure = (selector, left, top, width, height) => {
    for (const element of doc.querySelectorAll(selector)) {
      element.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height });
    }
  };
  measure(".window-chrome", 0, 0, 720, 38);
  measure(".sidebar-account", 8, 550, 30, 30);
  measure("#conn-search", 0, 8, 88, 200);
  measure(".tour-spot", 0, 8, 710, 470);
  measure(".modal", 0, 8, 710, 470);
  measure(".modal button", 570, 100, 120, 45);
  measure(".tour-catch", 0, 0, 720, 600);
  measure(".tour-bubble", 300, 100, 160, 90);
  measure(".tour-ground", 300, 200, 80, 64);
  measure(".tour-slime", 308, 200, 64, 64);
  measure(".slime-body", 318, 215, 44, 35);
  measure(".tour-glow", 304, 245, 72, 14);
  measure(".tour-bubble button, kbd", 310, 140, 24, 24);
  browser.__look = { data: { device: { agent_keys: ["Alt+R"] } } };
  const dim = doc.querySelector(".tour-catch");
  const captionGlyph = doc.querySelector(".window-button svg");
  const dragStrip = doc.querySelector(".window-drag");
  const check = () => checkRendered(highlightsSearch ? "tour-step-5-seen" : "tour-step-11");
  const hits = new Map(highlightsSearch ? [["0.25,38.5", doc.body], ["355,48", doc.querySelector(".modal")], ["355,243", doc.querySelector(".modal")]] : []);
  doc.elementFromPoint = (x, y) => {
    if (Math.round(x) >= doc.documentElement.clientWidth || Math.round(y) >= doc.documentElement.clientHeight) return null;
    return hits.get(`${x},${y}`) ?? dim;
  };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", browser);
  vi.stubGlobal("getComputedStyle", browser.getComputedStyle.bind(browser));
  try {
    if (highlightsSearch) {
      expect(check().pressable).toBe(2);
      measure(".modal button", 320, 150, 120, 45);
      expect(check).toThrow("the bubble clears the pressable element Telegram Connect");
      const bubble = doc.querySelector(".tour-bubble");
      bubble.dataset.side = "inside";
      expect(check).toThrow("Raphael stands on the dialog only when no strip round it holds the group");
      measure(".modal", 0, 8, 710, 560);
      measure(".tour-spot", 0, 8, 710, 560);
      hits.set("355,288", doc.querySelector(".modal"));
      expect(check().side).toBe("inside");
      doc.querySelector(".modal-scrim").style.paddingTop = "120px";
      expect(check).toThrow("the dialog keeps its own place");
      doc.querySelector(".modal-scrim").style.paddingTop = "";
      delete bubble.dataset.side;
      measure(".modal", 0, 8, 710, 470);
      measure(".tour-spot", 0, 8, 710, 470);
      measure(".modal button", 570, 100, 120, 45);
    }
    expect(check().dimPoints).toEqual([
      [0.25, 0.25], [719.25, 0.25],
      ...(highlightsSearch ? [] : [[0.25, 38.5]]), [719.25, 38.5],
      [0.25, 599.25], [719.25, 599.25], ...(highlightsSearch ? [] : [[360, 300]]),
    ]);
    for (const [x, y, uncovered] of [
      [0.25, 0.25, dragStrip],
      [719.25, 0.25, captionGlyph],
      ...(highlightsSearch ? [] : [[0.25, 38.5, doc.body]]),
      [719.25, 38.5, doc.body],
      [719.25, 599.25, doc.body],
    ]) {
      hits.set(`${x},${y}`, uncovered);
      expect(check).toThrow(`the dim covers window point (${x}, ${y})`);
      hits.delete(`${x},${y}`);
    }
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});
