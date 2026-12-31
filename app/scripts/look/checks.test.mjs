import { Window } from "happy-dom";
import { expect, it, vi } from "vitest";
import { installReadingProbe } from "./resize-probe.mjs";
import { checkRendered } from "./checks.mjs";
import batch from "./scenes/batch.mjs";

it("checks the microphone stays beside the work action for a picture without words", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<div class="page-agent"><form class="composer" data-task-state="running"><input class="cmp-input"><button class="cmp-attach"></button>' +
    '<span class="cmp-pair"><button class="cmp-voice"><svg class="i"></svg></button><button class="cmp-send" hidden disabled></button><button class="cmp-stop"></button></span></form></div>';
  const mic = doc.querySelector(".cmp-voice"), stop = doc.querySelector(".cmp-stop"), send = doc.querySelector(".cmp-send");
  for (const node of doc.querySelectorAll("*")) {
    const left = node === mic ? 0 : 36;
    node.getBoundingClientRect = () => ({ left, right: left + 28, top: 0, width: 28, height: 28 });
    node.checkVisibility = () => !node.closest("[hidden]");
  }
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", browser);
  vi.stubGlobal("getComputedStyle", node => ({ backgroundColor: node === send ? "blue" : "white", borderTop: "1px solid gray" }));
  try {
    checkRendered("composer-slot-stop");
    doc.querySelector("form").insertAdjacentHTML("afterbegin", '<span class="cmp-chip"></span>');
    stop.hidden = true;
    send.disabled = send.hidden = false;
    expect(checkRendered("composer-pair").hasDraft).toBe(true);
    checkRendered("composer-slot-send");
    mic.hidden = true;
    expect(() => checkRendered("composer-pair")).toThrow(/microphone/);
    expect(() => checkRendered("composer-slot-send")).toThrow(/microphone/);
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it("checks that send now leaves the owner bubble below both earlier replies", () => {
  const browser = new Window();
  const { document } = browser;
  const { turns: [work, owner], sendNowAnswer } = batch.find(scene => scene.name === "owner-sendnow-order").fixture;
  document.body.innerHTML = `<div class="thread">
    <div class="tn" data-id="2072"><div data-seq="1"><div data-reply><span class="message-text">${work.messages[0].text}</span></div></div>
      <div data-seq="2"><div data-reply><span class="message-text">${work.messages[1].text}</span></div></div></div>
    <div class="tn" data-id="2073"><div class="owner-message"><span class="message-text">${owner.question}</span></div>
      <div data-reply><span class="message-text">${sendNowAnswer}</span></div></div>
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
    place(nodes[1], 60);
    place(nodes[2], 30);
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

it("checks that a busy skill update stands in the page's head, level with its tile and before the trash", () => {
  const browser = new Window();
  const { document } = browser;
  document.body.innerHTML = `<div class="modal-scrim"><section class="skl-page">
    <header class="page-bar"></header><div class="cs-app skl-head"><span class="cs-tile lg"></span><h1 class="skl-page-name" style="overflow-wrap: anywhere">Notes</h1>
      <div class="cs-join"><button class="btn sm skl-update" data-skl="refresh" data-key="set:1" disabled aria-busy="true"><span class="spin" aria-hidden="true"></span>更新</button>
        <div class="ctl"><button data-skl="remove" disabled></button></div></div></div><p class="skl-source">owner/notes</p>
  </section></div>`;
  const rect = (left, top = 0) => ({ left, right: left + 60, top, bottom: top + 24, width: 60, height: 24 });
  const update = document.querySelector(".skl-update");
  document.querySelector("h1").getBoundingClientRect = () => rect(40);
  document.querySelector('[data-skl="remove"]').getBoundingClientRect = () => rect(280);
  document.querySelector(".cs-tile").getBoundingClientRect = () => rect(0);
  update.getBoundingClientRect = () => rect(108);
  vi.stubGlobal("document", document);
  vi.stubGlobal("getComputedStyle", element => browser.getComputedStyle(element));
  const check = () => checkRendered("skill-library-refresh");
  try {
    expect(check()).toEqual({ check: "skill-library-refresh" });
    update.getBoundingClientRect = () => rect(108, 30);
    expect(check).toThrow("level with the tile");
    update.getBoundingClientRect = () => rect(80);
    expect(check).toThrow("level with the tile");
    update.getBoundingClientRect = () => rect(260);
    expect(check).toThrow("level with the tile");
    document.querySelector(".skl-source").append(update);
    expect(check).toThrow("in the page's head");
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
      .slist > .row { min-height: 56px; background: rgba(0, 0, 0, 0); box-shadow: none; }
    </style><div class="modal"><button class="close-button modal-x">Close</button><div class="modal-body"><div class="set-content">
      <header class="set-head"><h1 id="set-title">Tools</h1></header>
      <section class="sgroup" data-svc-section><h2>Services</h2><div class="slist">
        ${["search", "read", "vision", "pdf", "speech"].map(id => `<div class="row row-open" data-id="${id}">
          <div class="lbl"><div class="t">${id}</div><div class="d">Current provider</div></div>
          <div class="ctl"><button class="tg" role="switch"></button><button class="btn icon row" data-svc="open"></button></div>
        </div>`).join("")}
      </div></section></div></div></div>`;
  for (const element of document.querySelectorAll(".modal-x, .set-content *")) {
    const left = element.matches(".ctl, .ctl > *") ? 120 : 0;
    const right = element.matches(".lbl, .lbl > *") ? 100 : 200;
    element.getBoundingClientRect = () => ({ left, right, width: right - left, height: 56 });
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

it("checks that an idea keeps Start and More visible beside its text", () => {
  const browser = new Window();
  const { document } = browser;
  document.body.innerHTML = `<div class="page-agent"><div class="composer"></div>
    <button class="rz-tab" data-view="ideas"><small>1</small></button>
    <div class="rz-pane" data-view="ideas"><div data-rz="idea" data-idea="1">
      <span class="rz-row-main"><b>Sample</b><span>Check the figures</span></span>
      <button data-rz="idea-start" class="btn sm">開始</button><button data-rz="idea-more"></button>
    </div></div></div>`;
  const item = { state: "open", id: 1, title: "Sample", reason: "Check the figures", steps: [{ kind: "work", member_id: 1 }] };
  const row = document.querySelector('[data-rz="idea"]'), [start, more] = row.querySelectorAll("button");
  for (const node of document.querySelectorAll("*")) {
    const left = node === start ? 220 : node === more ? 292 : 0;
    const width = node === start ? 56 : node === more ? 32 : node === row ? 340 : 208;
    node.checkVisibility = () => !node.hidden;
    node.getBoundingClientRect = () => ({ left, right: left + width, width, height: 32 });
  }
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", { __look: { data: {}, calls: [], proactiveProposals: () => [item], proactiveTasks: () => [] } });
  vi.stubGlobal("getComputedStyle", node => ({ opacity: node.style.opacity || "1", whiteSpace: "nowrap" }));
  const check = () => checkRendered("proactive-ideas");
  try {
    expect(check().proposals).toEqual(["Sample"]);
    more.style.opacity = "0";
    expect(check).toThrow("Start and More are visible");
    more.style.opacity = "1";
    start.hidden = true;
    expect(check).toThrow("Start and More are visible");
    start.hidden = false;
    start.getBoundingClientRect = () => ({ left: 200, right: 256, width: 56, height: 32 });
    expect(check).toThrow("the buttons fit beside the text");
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it("checks the original idea card in the feed after Start", () => {
  const browser = new Window();
  const { document } = browser;
  document.body.innerHTML = `<div class="page-agent"><header class="conversation-head" data-rz-mode="nav"></header>
    <div class="thread"><div class="tn" data-id="4"><div class="rz-offer"><button class="rz-link" data-rz="open-task" data-task="7">
    <span class="attachment-name"><small class="rz-link-kind">進行中 0/4</small><small>Sample goal</small></span>
    <span class="rz-mark"><span class="think"><i></i><i></i><i></i></span></span></button></div></div></div></div>`;
  for (const node of document.querySelectorAll("*")) {
    node.checkVisibility = () => true;
    node.getBoundingClientRect = () => ({ width: 44, height: 44 });
  }
  const task = { id: 7, title: "整理訪談重點，準備週三的原型檢查", goal: "Sample goal" };
  const look = { data: { turns: [{ id: 4, messages: [{ kind: "event", text: JSON.stringify({ type: "proposal_card", proposal_id: 1 }) }] }] },
    calls: [{ command: "core_call", method: "proactive.proposal_start" }], proactiveTasks: () => [task],
    proactiveProposals: () => [{ id: 1, state: "accepted" }] };
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", { __look: look });
  try {
    expect(checkRendered("proactive-started-feed")).toEqual({ check: "proactive-started-feed" });
    document.querySelector(".tn").dataset.id = "9";
    expect(() => checkRendered("proactive-started-feed")).toThrow("the original idea");
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it("measures a task's waiting card against the checklist above it and rejects any other left edge or width", () => {
  const browser = new Window();
  const { document } = browser;
  document.body.innerHTML = `<div class="page-agent"><header class="conversation-head"></header><div class="thread"><div class="ra-body">
      <div class="chat-message rz-steps-host" id="list"><section class="rz-steps">Steps</section></div>
      <section class="conversation-card rz-ask" id="card"></section>
    </div></div></div>`;
  const place = (selector, left, width = 520) => {
    const element = document.querySelector(selector);
    element.checkVisibility = () => true;
    element.getBoundingClientRect = () => ({ left, right: left + width, width, top: 0, bottom: 40, height: 40 });
  };
  const lay = (card, width) => {
    place("#list", 300, 700); place("#list > section", 300, 420);
    place("#card", card, width);
  };
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", { innerWidth: 1440, __look: { data: {}, calls: [] } });
  const check = () => checkRendered("proactive-align");
  try {
    lay(300);
    expect(check()).toEqual({ check: "proactive-align", viewport: 1440, card: 300, list: 300, difference: 0 });
    lay(312);
    expect(check).toThrow("the card's frame starts on the left edge of the checklist above it: 312 against 300 (12 px)");
    lay(300.6);
    expect(check).toThrow("(0.6 px)");
    lay(300); place("#list > section", 288, 420);
    expect(check).toThrow("the card's frame starts on the left edge of the checklist above it: 300 against 288 (12 px)");
    lay(300, 562);
    expect(check).toThrow("at the shared card width");
    lay(300);
    document.querySelector("#card").innerHTML = `<div class="card-well"><div class="card-field" id="field"><span id="word">Name</span><span id="value">Sample</span></div></div>`;
    place("#field", 314, 452); place("#word", 314, 60); place("#value", 386, 380);
    expect(check()).toMatchObject({ difference: 0, fields: [12] });
    place("#value", 374, 380);
    expect(check).toThrow("each field's value stands clear of its name (0 px)");
    document.querySelector("#card").remove();
    expect(check).toThrow("one card waits (0)");
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it("checks Raphael's entry at the top of the sidebar: flat, filled as the selected tab when open, bare elsewhere, never a row of the list", () => {
  const browser = new Window();
  const { document } = browser;
  document.body.innerHTML = `<div class="page-agent"><header class="conversation-head" data-rz-mode="nav"><div class="rz-tabs"><button class="rz-tab" aria-selected="true"></button></div></header></div>
    <aside class="mb-col"><div class="mb-top"><button class="rz-entry" aria-current="true" aria-label="Raphael · one thing waits">
      <span class="slime-surface"></span><span class="mb-dot is-wait" data-light="waiting"></span></button><button class="btn"></button></div></aside>`;
  for (const element of document.querySelectorAll("body *")) {
    element.checkVisibility = () => !element.hasAttribute("hidden");
    element.getBoundingClientRect = () => ({ left: 0, right: 36, width: 36, top: 0, bottom: 36, height: 36 });
    element.getAnimations = () => [];
  }
  const entry = document.querySelector(".rz-entry"), head = document.querySelector(".conversation-head"), tabs = document.querySelector(".rz-tabs");
  const flat = { boxShadow: "none", borderTopWidth: "0px", outlineStyle: "none", outlineWidth: "0px", borderTopLeftRadius: "999px" };
  const styles = new Map([[entry, { ...flat, backgroundColor: "rgba(10, 10, 10, 0.08)" }], [document.querySelector(".rz-tab"), { ...flat, backgroundColor: "rgba(10, 10, 10, 0.08)" }]]);
  const calls = [];
  vi.stubGlobal("document", document);
  vi.stubGlobal("getComputedStyle", element => styles.get(element) ?? flat);
  vi.stubGlobal("window", { innerWidth: 1440, __look: { data: { members: [{ id: 0, name: "Raphael" }] }, calls } });
  const check = () => checkRendered("proactive-entry");
  try {
    expect(check()).toEqual({ check: "proactive-entry", label: "Raphael · one thing waits" });
    entry.querySelector(".mb-dot").classList.remove("is-wait");
    expect(check).toThrow("a task that waits lights its orange dot");
    entry.querySelector(".mb-dot").classList.add("is-wait");
    entry.parentElement.append(entry);
    expect(check).toThrow("Raphael's entry leads the sidebar's top row");
    entry.parentElement.prepend(entry);
    document.querySelector(".mb-col").insertAdjacentHTML("beforeend", '<div data-member="0"></div>');
    expect(check).toThrow("Raphael is still no row of the list");
    document.querySelector('[data-member="0"]').remove();
    styles.get(entry).boxShadow = "0 0 0 1px rgb(255, 255, 255)";
    expect(check).toThrow("it is flat: no ring, frame or shadow");
    styles.get(entry).boxShadow = "none";
    styles.get(entry).borderTopLeftRadius = "12px";
    expect(check).toThrow("the open place is filled as the selected tab is, in its circle (rgba(10, 10, 10, 0.08), 12px)");
    styles.get(entry).borderTopLeftRadius = "999px";
    entry.getBoundingClientRect = () => ({ left: 0, right: 120, width: 120, top: 0, bottom: 36, height: 36 });
    expect(check).toThrow("a 36px button as search and the plus are (120 x 36)");
    entry.getBoundingClientRect = () => ({ left: 0, right: 36, width: 36, top: 0, bottom: 36, height: 36 });
    entry.insertAdjacentHTML("beforeend", "<b>Raphael</b>");
    expect(check).toThrow("it shows Raphael's face alone, named for a screen reader");
    entry.querySelector("b").remove();
    expect(() => checkRendered("proactive-entry-away")).toThrow("it is not the open place");
    entry.setAttribute("aria-current", "false");
    expect(() => checkRendered("proactive-entry-away")).toThrow("and a slime's header has no tabs");
    delete head.dataset.rzMode; tabs.setAttribute("hidden", "");
    expect(() => checkRendered("proactive-entry-away")).toThrow("it has no fill while elsewhere");
    styles.get(entry).backgroundColor = "rgba(0, 0, 0, 0)";
    expect(checkRendered("proactive-entry-away")).toEqual({ check: "proactive-entry-away", label: "Raphael · one thing waits" });
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it("checks the sidebar's top left corner: it moves the window, and Raphael's button stands just before search", () => {
  const browser = new Window();
  const { document } = browser;
  document.body.innerHTML = `<div class="page-agent"><div class="mb-chat" data-rz-mode="nav"></div></div><main id="main"></main><nav id="nav"><aside class="mb-col"><div class="mb-top" data-window-drag>
    <button class="rz-entry" aria-current="true"></button><button data-col="search"></button><button data-col="add"></button></div><nav class="mb-scroll"></nav></aside></nav>`;
  const boxes = { ".rz-entry": [136, 172, 12, 48], '[data-col="search"]': [182, 218, 12, 48] };
  const boxOf = element => Object.entries(boxes).find(([selector]) => element.matches(selector))?.[1] ?? [0, 0, 0, 0];
  for (const element of document.querySelectorAll("body *")) {
    element.checkVisibility = () => true;
    element.getBoundingClientRect = () => { const [left, right, top, bottom] = boxOf(element); return { left, right, width: right - left, top, bottom, height: bottom - top }; };
  }
  document.elementFromPoint = (x, y) => [...document.querySelectorAll("button")].find(element => { const [left, right, top, bottom] = boxOf(element); return x > left && x < right && y > top && y < bottom; }) ?? document.querySelector(".mb-top");
  vi.stubGlobal("document", document);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("window", { innerWidth: 1440, __look: { data: { members: [] }, calls: [] } });
  const check = () => checkRendered("sidebar-shell");
  const later = "no brand and no fold button", corner = "the top-left corner moves the window";
  try {
    expect(check).toThrow(later);
    for (const box of [[12, 48, 12, 48], [60, 96, 12, 48], [100, 136, 12, 48], [190, 226, 12, 48]]) {
      boxes[".rz-entry"] = box;
      expect(check).toThrow(corner);
    }
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it("checks Raphael's entry on the folded rail: a flat square as wide and round as the rail's buttons, its face in the middle, brightened by the rows' wash", () => {
  const browser = new Window();
  const { document } = browser;
  document.documentElement.setAttribute("data-sidebar-collapsed", "");
  document.body.innerHTML = `<nav id="nav"><div class="mb-top"><button class="rz-entry"><span class="av"></span><span class="mb-dot"></span></button></div><button class="sidebar-account"></button></nav>`;
  const boxes = { ".rz-entry": [17, 71, 60, 104], ".sidebar-account": [17, 71, 800, 854], ".av": [30, 58, 68, 96], ".mb-dot": [53, 59, 65, 71] };
  for (const element of document.querySelectorAll("body *")) {
    element.checkVisibility = () => !element.hasAttribute("hidden");
    element.getBoundingClientRect = () => {
      const [left, right, top, bottom] = Object.entries(boxes).find(([selector]) => element.matches(selector))?.[1] ?? [0, 20, 0, 20];
      return { left, right, width: right - left, top, bottom, height: bottom - top };
    };
    element.getAnimations = () => [];
  }
  const entry = document.querySelector(".rz-entry"), own = entry.matches.bind(entry);
  let hovered = true;
  entry.matches = selector => selector === ":hover" ? hovered : own(selector);
  const flat = { boxShadow: "none", borderTopWidth: "0px", outlineStyle: "none", outlineWidth: "0px", borderTopLeftRadius: "12px" };
  const look = { ...flat, backgroundColor: "rgba(10, 10, 10, 0.05)" };
  vi.stubGlobal("document", document);
  vi.stubGlobal("getComputedStyle", element => element === entry ? look : element.tagName === "I" ? { backgroundColor: "rgba(10, 10, 10, 0.05)" } : flat);
  vi.stubGlobal("window", { innerWidth: 1440, __look: { data: { members: [{ id: 0, name: "Raphael" }] }, calls: [] } });
  const check = () => checkRendered("proactive-entry-rail");
  try {
    expect(check()).toEqual({ check: "proactive-entry-rail", width: 54, radius: "12px" });
    look.borderTopLeftRadius = "999px";
    expect(check).toThrow("it is a square of the rail, as wide and as round as the account button (54 vs 54, 999px vs 12px)");
    look.borderTopLeftRadius = "12px";
    boxes[".rz-entry"] = [17, 61, 60, 104];
    expect(check).toThrow("(44 vs 54");
    boxes[".rz-entry"] = [17, 71, 60, 104];
    look.boxShadow = "0 0 0 1px rgb(255, 255, 255)";
    expect(check).toThrow("no ring, frame or shadow");
    look.boxShadow = "none";
    boxes[".av"] = [20, 48, 68, 96];
    expect(check).toThrow("its face stands in the middle");
    boxes[".av"] = [30, 58, 68, 96];
    hovered = false;
    expect(check).toThrow("under the pointer it brightens with the wash of the sidebar's rows");
    hovered = true;
    entry.insertAdjacentHTML("beforeend", "<b>Raphael</b>");
    expect(check).toThrow("the entry is Raphael's face alone");
    entry.querySelector("b").remove();
    document.documentElement.removeAttribute("data-sidebar-collapsed");
    expect(check).toThrow("the sidebar is folded to its rail");
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it("checks that a narrow conversation keeps the header's left button clear of Raphael's three tabs beneath the header", () => {
  const browser = new Window();
  const { document } = browser;
  document.body.innerHTML = `<div class="page-agent"><div class="page-head mb-head"><span class="mb-head-l"><button class="btn icon" id="list"></button></span>
    <div class="rz-tabs"><button class="rz-tab"></button><button class="rz-tab"></button><button class="rz-tab"></button></div></div></div>`;
  const boxes = { ".mb-head": [0, 440, 0, 100], "#list": [16, 52, 0, 36], ".rz-tabs": [60, 400, 60, 88] };
  for (const element of document.querySelectorAll("body *")) {
    element.checkVisibility = () => !element.hasAttribute("hidden");
    element.getBoundingClientRect = () => {
      const [left, right, top, bottom] = Object.entries(boxes).find(([selector]) => element.matches(selector))?.[1] ?? [0, 20, 0, 20];
      return { left, right, width: right - left, top, bottom, height: bottom - top };
    };
  }
  let room = 36;
  Object.defineProperties(document.querySelector(".mb-head-l"), { clientWidth: { get: () => room }, scrollWidth: { get: () => 36 } });
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", { innerWidth: 1440, __look: { data: { members: [{ id: 0, name: "Raphael" }] }, calls: [] } });
  const check = () => checkRendered("proactive-tabs-narrow");
  try {
    expect(check()).toEqual({ check: "proactive-tabs-narrow", tabs: 340 });
    room = 27;
    expect(check).toThrow("the header's left button keeps its room (27 of 36 px)");
    room = 36;
    boxes[".rz-tabs"] = [10, 350, 20, 48];
    expect(check).toThrow("the tabs never run under the left button");
    boxes[".rz-tabs"] = [60, 460, 60, 88];
    expect(check).toThrow("the three tabs stay inside the conversation (60-460 of 0-440)");
    boxes[".rz-tabs"] = [60, 400, 60, 88];
    document.querySelector(".rz-tab").setAttribute("hidden", "");
    expect(check).toThrow("the three tabs stay inside the conversation");
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it("checks the sole current conversation including Raphael and clears it away from chat", () => {
  const browser = new Window(), { document } = browser;
  document.body.innerHTML = `<main class="page-agent"><div class="mb-chat" data-rz-mode="nav"></div></main><nav id="nav">
    <button class="rz-entry" aria-current="true"></button><button class="nav mb-row" data-room="7"></button></nav>`;
  vi.stubGlobal("document", document);
  const check = () => checkRendered("sidebar-selection").selected;
  const entry = document.querySelector(".rz-entry"), room = document.querySelector("[data-room]"), page = document.querySelector("main");
  try {
    expect(check()).toBe("raphael");
    room.setAttribute("aria-current", "true");
    expect(check).toThrow("found 2");
    entry.removeAttribute("aria-current");
    page.classList.add("is-room");
    expect(check()).toBe("7");
    room.removeAttribute("aria-current");
    expect(check).toThrow("found 0");
    entry.setAttribute("aria-current", "true");
    expect(check).toThrow("group");
    page.hidden = true;
    expect(check).toThrow("found 1");
    entry.removeAttribute("aria-current");
    expect(check()).toBeNull();
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it("measures the rail gap, window insets, single action and two rendered lines of preview", () => {
  const browser = new Window(), { document } = browser;
  document.documentElement.setAttribute("data-sidebar-collapsed", "");
  document.body.innerHTML = `<div class="window-chrome"></div><nav id="nav" class="side">
    <button class="mb-row" data-member="1"><b>Sample</b><span class="mb-row-p">Long preview</span></button>
    <div role="tooltip"><b>Sample</b><i>Comparing sample sources</i><span>Long preview</span></div></nav>`;
  const tip = document.querySelector('[role="tooltip"]'), row = document.querySelector(".mb-row");
  const card = { left: 100, top: 80, width: 242, height: 96 };
  const boxes = new Map([[tip, card], [row, { top: 101, height: 54 }], [document.querySelector("nav"), { right: 88 }],
    [tip.children[0], { height: 20 }], [tip.children[1], { height: 18 }], [tip.children[2], { height: 36 }]]);
  for (const el of document.querySelectorAll("body *")) {
    el.checkVisibility = () => true;
    el.getBoundingClientRect = () => ({ ...boxes.get(el), right: el === tip ? card.left + card.width : boxes.get(el)?.right, bottom: el === tip ? card.top + card.height : 32 });
  }
  vi.stubGlobal("document", document);
  vi.stubGlobal("innerWidth", 350);
  vi.stubGlobal("innerHeight", 260);
  vi.stubGlobal("getComputedStyle", () => ({ lineHeight: "18px", textOverflow: "ellipsis" }));
  const check = () => checkRendered("presence-rail-hover");
  try {
    expect(check()).toEqual({ check: "presence-rail-hover" });
    card.left = 96;
    expect(check).toThrow("12 px");
    card.left = 100; card.width = 243;
    expect(check).toThrow("viewport");
    card.width = 242;
    boxes.get(tip.children[1]).height = 36;
    expect(check).toThrow("name and action");
    boxes.get(tip.children[1]).height = 18;
    for (const height of [18, 54]) {
      boxes.get(tip.children[2]).height = height;
      expect(check).toThrow("two visible lines");
    }
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it.each([false, true])("measures the list, faces and controls in the open list and on the rail (rail %s)", rail => {
  const browser = new Window(), { document } = browser;
  document.documentElement.toggleAttribute("data-sidebar-collapsed", rail);
  document.body.innerHTML = `<main id="main" class="page-agent"><div class="mb-chat" data-rz-mode="nav"></div></main>
    <nav id="nav"><aside class="mb-col"><div class="mb-top" data-window-drag>
      <button class="rz-entry" aria-current="true"></button><button data-col="search"></button><button data-col="add"></button>
    </div><button class="nav mb-row mb-tile" data-member="1"><span class="av"></span><b>Lee</b></button>
    <button class="nav mb-row" data-room="7"><span class="room-avatar"></span><span class="mb-row-main"></span></button></aside>
    <div class="side-foot"><div class="sidebar-foot-row">
      <button class="nav sidebar-account" aria-label="Account" aria-haspopup="menu" aria-expanded="false"><span class="owner-face"></span></button>
      <button class="nav sidebar-apps" aria-label="Connect apps" data-connect-apps><span class="sidebar-apps-icon"><svg class="i"></svg></span></button>
    </div></div><div class="side-edge" role="separator"></div></nav>`;
  const get = selector => document.querySelector(selector);
  if (rail) {
    get("[data-col=search]").hidden = true;
    get(".side-foot").prepend(get("[data-col=add]"));
    get(".sidebar-account").before(get(".sidebar-apps"));
  }
  const sizes = { "#nav": rail ? 88 : 300, ".av": rail ? 36 : 60, ".room-avatar": 36, ".owner-face": 36,
    ".sidebar-account": rail ? 54 : 36, "[data-col=add]": rail ? 28 : 36, ".sidebar-apps": rail ? 28 : 36, ".side-edge": 6 };
  const offsets = { "#main": sizes["#nav"], ".side-edge": 294, ".rz-entry": 156, "[data-col=search]": 202, "[data-col=add]": 246 };
  for (const element of document.querySelectorAll("body *")) {
    const value = (values, fallback) => values[Object.keys(values).find(selector => element.matches(selector))] ?? fallback;
    element.checkVisibility = () => !element.hidden;
    element.getBoundingClientRect = () => {
      const width = value(sizes, 36), left = value(offsets, 0), top = element.matches(".sidebar-account") ? 700 : 20;
      return { width, height: width, left, right: left + width, top, bottom: top + width };
    };
  }
  document.elementFromPoint = x => get(x >= 202 ? "[data-col=search]" : ".mb-top");
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", { __look: { data: { members: [] } } });
  vi.stubGlobal("matchMedia", () => ({ matches: rail }));
  vi.stubGlobal("localStorage", browser.localStorage);
  vi.stubGlobal("getComputedStyle", () => ({ borderRadius: "999px", borderTopWidth: "0px", borderTopColor: "rgba(0, 0, 0, 0)",
    backgroundColor: "white", cursor: "col-resize", content: '""', borderRightStyle: "solid", borderRightWidth: "1px", width: "0px" }));
  const check = () => checkRendered("sidebar-shell");
  try {
    expect(check()).toMatchObject({ compact: rail });
    if (rail) expect(checkRendered("foot-rest")).toMatchObject({ face: 36, pill: [28, 28] });
    for (const [selector, wrong] of [[".owner-face", 32], [".sidebar-account", rail ? 36 : 54], [".room-avatar", 40],
      [".av", rail ? 60 : 36], ["[data-col=add]", rail ? 36 : 28], ["#nav", 280]]) {
      const right = sizes[selector];
      sizes[selector] = wrong;
      expect(check, selector).toThrow();
      sizes[selector] = right;
    }
    get(".sidebar-foot-row").append(get(".sidebar-foot-row").firstElementChild);
    expect(check).toThrow(/Tab follows/);
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it("checks the count is visible only on a folded folder at rest", () => {
  const browser = new Window(), { document } = browser;
  document.body.innerHTML = `<nav id="nav"><section class="mb-sec" data-group="1" draggable="true" data-open="false">
    <div class="mb-ghead"><span class="mb-gcount">1</span></div><div class="mb-gbody"><div class="mb-gclip"><div class="mb-item"></div></div></div>
    </section><section class="mb-sec mb-hidden" data-open="true"><div class="mb-ghead"><span class="mb-gcount">2</span></div>
    <div class="mb-gclip"><div class="mb-item"></div><div data-hidden-rooms><div></div></div></div></section></nav>`;
  document.querySelector(".mb-gbody").inert = true;
  for (const element of document.querySelectorAll(".mb-ghead, .mb-gcount")) {
    element.checkVisibility = () => !element.hidden;
    element.getBoundingClientRect = () => ({ width: 20, height: 18 });
  }
  const [closed, open] = document.querySelectorAll(".mb-gcount");
  open.style.opacity = "0";
  vi.stubGlobal("document", document);
  vi.stubGlobal("getComputedStyle", el => ({ opacity: el.style.opacity || "1", visibility: el.style.visibility || "visible" }));
  vi.stubGlobal("localStorage", { getItem: () => "[1]" });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const check = () => checkRendered("sidebar-folded");
  try {
    expect(check()).toEqual({ check: "sidebar-folded" });
    open.style.opacity = "1";
    expect(check).toThrow("only a folded folder");
    open.style.opacity = "0";
    closed.style.visibility = "hidden";
    expect(check).toThrow("only a folded folder");
    closed.style.visibility = "visible";
    closed.style.opacity = "0";
    expect(check).toThrow("only a folded folder");
    closed.parentElement.matches = selector => selector.includes(":focus-within");
    expect(check()).toEqual({ check: "sidebar-folded" });
    open.textContent = "1";
    expect(check).toThrow("only a folded folder");
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it("the MCP test result must appear inside the form without a manual scroll", () => {
  const browser = new Window();
  const { document } = browser;
  document.body.innerHTML = '<div class="modal"><div class="cs-form"><div class="cs-form-body"><textarea id="conn-pairs"></textarea><p data-conn-report>Result</p></div><footer class="cs-foot"></footer></div></div>';
  const place = (selector, top, bottom) => { document.querySelector(selector).getBoundingClientRect = () => ({ top, bottom }); };
  place(".cs-form-body", 40, 300);
  place(".cs-foot", 300, 380);
  vi.stubGlobal("document", document);
  try {
    const check = () => checkRendered("connections-form-result");
    place("[data-conn-report]", 260, 300);
    expect(check).not.toThrow();
    place("[data-conn-report]", 310, 350);
    expect(check).toThrow("the test result appears above the foot");
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it("an unknown inventory offers the apps and a retry without a count or marks", async () => {
  const browser = new Window();
  const { document } = browser;
  document.body.innerHTML = '<div class="modal-scrim"><div class="cs-top"><button class="cs-have" data-conn="connected"><span class="cs-have-t">應用程式</span></button></div><button data-conn="retry-connections"></button></div>';
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke: async () => ({ team_context: { connected: null, inventory_state: "unknown" } }) } });
  try {
    const check = () => checkRendered("apps-unreadable");
    await expect(check()).resolves.toMatchObject({ state: "unknown" });
    document.querySelector(".cs-have").insertAdjacentHTML("beforeend", '<span class="cs-mini"></span>');
    expect(check).toThrow("without claiming a connection");
    document.querySelector(".cs-mini").remove();
    document.querySelector(".cs-have-t").textContent = "已連結";
    expect(check).toThrow("without claiming a connection");
    document.querySelector(".cs-top").outerHTML = '<div class="cs-connected"><div class="page-bar-t">應用程式</div><h2 class="big">應用程式</h2></div>';
    const list = () => checkRendered("apps-unreadable-list");
    await expect(list()).resolves.toMatchObject({ state: "unknown" });
    for (const selector of [".page-bar-t", "h2.big"]) {
      const title = document.querySelector(selector);
      title.textContent = "已連結";
      expect(list).toThrow("without claiming a connection");
      title.textContent = "應用程式";
    }
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it("requires the visible vault filter to match the card list", () => {
  const browser = new Window();
  const { document } = browser;
  document.body.innerHTML = `<section class="vault"><div class="tabs seg" role="group"><button data-kind="card" aria-pressed="true"></button></div><div class="vault-row">公司差旅卡</div></section>`;
  vi.stubGlobal("document", document);
  try {
    expect(checkRendered("vault-filter")).toEqual({ check: "vault-filter", passed: true });
    document.querySelector("button").setAttribute("aria-pressed", "false");
    expect(() => checkRendered("vault-filter")).toThrow("card filter");
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it("checks that activity has one keyboard stop on the chart and none on its days", () => {
  const browser = new Window();
  const { document } = browser;
  document.body.innerHTML = `<div class="page-overview"><svg class="heat" tabindex="0">
    <rect class="is-picked" data-tip="10 月 20 日：100 字"></rect></svg>
    <div class="heat-tip message-tooltip">10 月 20 日：100 字</div></div>`;
  for (const node of document.querySelectorAll(".heat, .is-picked, .heat-tip")) {
    const top = node.matches(".heat-tip") ? 10 : 50;
    node.checkVisibility = () => true;
    node.getBoundingClientRect = () => ({ left: 0, right: 100, width: 100, top, bottom: top + 20, height: 20 });
  }
  vi.stubGlobal("document", document);
  vi.stubGlobal("innerWidth", 700);
  vi.stubGlobal("innerHeight", 500);
  vi.stubGlobal("getComputedStyle", browser.getComputedStyle.bind(browser));
  try {
    const check = () => checkRendered("dictation-heat-hover");
    expect(check).not.toThrow();
    document.querySelector("rect").setAttribute("tabindex", "0");
    expect(check).toThrow("one keyboard stop");
    document.querySelector("rect").removeAttribute("tabindex");
    document.querySelector(".heat").removeAttribute("tabindex");
    expect(check).toThrow("one keyboard stop");
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it("asks the other find hits for a fill of their own", () => {
  const browser = new Window(), doc = browser.document;
  doc.body.innerHTML = '<div class="ra-find"><span class="ra-find-count">1/1</span><button></button><button></button><button></button></div><ol class="thread"><li><mark data-find-match="0" class="is-current" aria-current="true">a</mark><span><mark data-find-match="0" class="is-current">b</mark></span><mark data-find-match="1">a</mark></li></ol>';
  for (const element of doc.querySelectorAll("*")) { element.checkVisibility = () => true; element.getBoundingClientRect = () => ({ width: 10, height: 10, top: 0, bottom: 10, left: 0, right: 10 }); }
  browser.__polishSearch = { total: 1, wrap: true, stable: true, noMatch: true, closedInPlace: true };
  let other = "rgb(246, 223, 182)";
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("getComputedStyle", element => ({ outlineStyle: "none", textDecorationLine: "none", textDecorationStyle: "solid", color: "rgb(0, 0, 0)", backgroundColor: element.matches("mark.is-current") ? "rgb(200, 120, 13)" : element.matches("mark") ? other : "rgb(255, 255, 255)" }));
  try {
    expect(() => checkRendered("polish-search")).not.toThrow();
    const piece = doc.querySelector("li span mark");
    piece.dataset.findMatch = "1";
    expect(() => checkRendered("polish-search")).toThrow("one exact word");
    piece.dataset.findMatch = "0";
    other = "rgba(0, 0, 0, 0)";
    expect(() => checkRendered("polish-search")).toThrow("their own fill");
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("measures the rail's foot as the plus, 12px, the Connections icon, 8px and the account", () => {
  const browser = new Window(), { document } = browser;
  document.documentElement.toggleAttribute("data-sidebar-collapsed", true);
  document.documentElement.toggleAttribute("data-sidebar-narrow", true);
  const row = n => `<div class="mb-item"><button class="nav mb-row" data-n="${n}"${n ? "" : ' aria-current="true"'}><span class="av"></span></button></div>`;
  document.body.innerHTML = `<nav id="nav"><div class="mb-scroll">${[0, 1, 2, 3].map(row).join("")}</div><div class="side-foot">
    <button data-col="add"></button><button class="sidebar-apps" aria-label="Connect apps"><span class="sidebar-apps-icon"><svg class="i"></svg></span></button><button class="sidebar-account"></button></div></nav>`;
  const tops = { add: 500, apps: 540, account: 576 };
  for (const element of document.querySelectorAll("body, body *")) {
    element.checkVisibility = () => true;
    element.getBoundingClientRect = () => {
      const [left, top, width, height] = element.matches("#nav") ? [0, 0, 88, 700] : element.matches(".mb-scroll") ? [0, 60, 88, 420]
        : element.matches(".side-foot") ? [0, 500, 88, 130] : element.matches(".mb-row, .mb-item") ? [17, 60 + 58 * (element.dataset.n ?? element.querySelector("[data-n]").dataset.n), 54, 54]
          : element.matches(".av") ? [26, 0, 36, 36] : element.matches(".i") ? [35, 545, 18, 18] : element.matches("[data-col=add]") ? [30, tops.add, 28, 28]
            : element.matches(".sidebar-apps") ? [30, tops.apps, 28, 28] : element.matches(".sidebar-account") ? [17, tops.account, 54, 54] : [0, 0, 0, 0];
      return { left, top, width, height, right: left + width, bottom: top + height };
    };
  }
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", { __look: { data: { members: [] } } });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal("innerHeight", 700);
  vi.stubGlobal("localStorage", browser.localStorage);
  vi.stubGlobal("getComputedStyle", element => ({ backgroundColor: element.matches?.("[aria-current]") ? "white" : "rgba(0, 0, 0, 0)", borderTopLeftRadius: "12px", overflowY: "auto", display: "block", visibility: "visible", opacity: "1" }));
  try {
    expect(checkRendered("sidebar-air")).toMatchObject({ narrow: true, faces: 4 });
    for (const [part, top] of [["apps", 534], ["account", 574]]) {
      const right = tops[part];
      tops[part] = top;
      expect(() => checkRendered("sidebar-air"), part).toThrow("12px and then 8px apart");
      tops[part] = right;
    }
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it.each(["reading-place", "reading-line"])("checks %s against a readable line and ignores the fades", kind => {
  const browser = new Window(), { document } = browser;
  document.body.innerHTML = '<div class="page-agent"><div class="ra-scroll"><p>Covered</p><p>Clipped</p><p>Reading</p><p>Behind dock</p></div></div>';
  const scroll = document.querySelector(".ra-scroll");
  scroll.checkVisibility = () => true;
  scroll.getBoundingClientRect = () => new browser.DOMRect(0, 0, 600, 500);
  Object.defineProperties(scroll, { scrollHeight: { value: 2500 }, clientHeight: { value: 500 } });
  const tops = { Covered: 60, Clipped: 105, Reading: 110, "Behind dock": 425 };
  let text;
  const rect = () => new browser.DOMRect(0, tops[text.data], 40, 20);
  document.createRange = () => ({ selectNodeContents(node) { text = node; }, setStart(node) { text = node; }, setEnd() {}, getClientRects: () => [rect()], getBoundingClientRect: rect });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", document);
  vi.stubGlobal("NodeFilter", browser.NodeFilter);
  const folded = scroll.children[1];
  folded.getBoundingClientRect = () => new browser.DOMRect(0, -100, 600, 180);
  vi.stubGlobal("getComputedStyle", node => node === folded ? { overflowY: "hidden" } : { scrollPaddingTop: "104px", scrollPaddingBottom: "100px" });
  vi.stubGlobal("__lookReadingLine", undefined);
  installReadingProbe();
  try {
    checkRendered(`${kind}-before`);
    tops.Covered += 12;
    tops.Clipped += 12;
    expect(checkRendered(`${kind}-kept`).moved).toBe(0);
    tops.Reading += 20;
    expect(() => checkRendered(`${kind}-kept`)).toThrow("the line read");
    tops.Reading = 405;
    expect(() => checkRendered(`${kind}-before`)).toThrow("a line is whole");
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});

it("checks the fixed computer foot with and without overflowing notes", () => {
  const browser = new Window(), { document } = browser;
  document.body.innerHTML = '<section class="desktop-panel" data-expanded><div class="desktop-screen"></div><div class="desktop-foot"><div class="desktop-notes" style="overflow-y:auto"></div><div class="desktop-bar"><div class="desktop-dock"><div class="desktop-mode"></div></div></div></div></section>';
  const place = (name, top, height) => {
    const node = document.querySelector(".desktop-" + name);
    node.getBoundingClientRect = () => ({ width: 640, left: 30, right: 670, top, bottom: top + height, height });
  };
  place("screen", 60, 450); place("foot", 518, 100.3); place("notes", 518, 0);
  for (const name of ["bar", "dock", "mode"]) place(name, 582.3, 36);
  vi.stubGlobal("document", document); vi.stubGlobal("innerWidth", 700); vi.stubGlobal("innerHeight", 620);
  vi.stubGlobal("getComputedStyle", browser.getComputedStyle.bind(browser));
  try {
    const check = () => checkRendered("computer-foot-layout");
    expect(check().items).toHaveLength(1);
    place("notes", 518, 56.3);
    const notes = document.querySelector(".desktop-notes");
    Object.defineProperty(notes, "scrollHeight", {value: 180});
    expect(check).toThrow("scroll by keyboard");
    notes.tabIndex = 0;
    expect(check().items).toHaveLength(2);
    const screen = document.querySelector(".desktop-screen");
    screen.innerHTML = '<div class="host-browser-toolbar"></div>';
    screen.firstChild.getBoundingClientRect = () => ({height: 85});
    place("screen", 60, 535);
    expect(check).toThrow("reserves a line");
    vi.stubGlobal("innerHeight", 705);
    place("foot", 603, 100.3); place("notes", 603, 56.3);
    for (const name of ["bar", "dock", "mode"]) place(name, 667.3, 36);
    expect(check().items).toHaveLength(2);
    notes.tabIndex = -1;
    expect(check).toThrow("scroll by keyboard");
    notes.tabIndex = 0;
    place("foot", 603, 132);
    expect(check).toThrow("reserves a line");
    place("foot", 603, 100.3);
    const bar = document.querySelector(".desktop-bar");
    Object.defineProperty(bar, "scrollWidth", {value: 796, configurable: true});
    Object.defineProperty(bar, "clientWidth", {value: 636, configurable: true});
    expect(check).toThrow("out of sight");
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("lets no face into a card, its computer screen included", () => {
  const browser = new Window(), { document } = browser;
  document.body.innerHTML = '<section class="conversation-card" data-card-state="cancelled"><div data-card-screen><div class="desktop-boot-face"><i class="slime"></i></div></div></section>';
  document.querySelector(".conversation-card").getBoundingClientRect = () => ({ width: 400, height: 80, left: 0, right: 400, top: 0, bottom: 80 });
  vi.stubGlobal("document", document); vi.stubGlobal("getComputedStyle", browser.getComputedStyle.bind(browser));
  try {
    expect(() => checkRendered("card-shell")).toThrow("no face is inside a card");
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("checks that the importer's button of Team skills is a small one ending on its card", () => {
  const browser = new Window();
  const { document } = browser;
  document.body.innerHTML = `<div class="modal-scrim"><div class="modal"><button class="modal-x"></button><div class="modal-body"><div class="set-content">
    <header class="set-head"><h1 id="set-title">團隊技能</h1></header><section class="skl" aria-label="團隊技能"><div class="data-heading"><h2>Plugins</h2>
    <button class="btn sm skl-add" data-skl="import-open">Import</button></div><div class="slist skl-list"><p class="skl-empty">還沒有技能。</p></div></section></div></div></div></div>`;
  const place = (node, left, top, width) => {
    node.checkVisibility = () => true;
    node.getBoundingClientRect = () => ({ left, right: left + width, top, bottom: top + 24, width, height: 24 });
  };
  const action = document.querySelector('[data-skl="import-open"]');
  place(action, 540, 0, 60);
  place(document.querySelector(".skl-list"), 0, 32, 600);
  place(document.querySelector(".modal-x"), 560, -60, 24);
  place(document.querySelector("section.skl"), 0, 0, 600);
  place(document.querySelector(".skl-empty"), 0, 40, 600);
  vi.stubGlobal("document", document);
  try {
    const check = () => checkRendered("skill-library-empty");
    expect(check).not.toThrow();
    action.classList.remove("sm");
    expect(check).toThrow("small button");
  } finally {
    vi.unstubAllGlobals();
    browser.happyDOM.abort();
  }
});
