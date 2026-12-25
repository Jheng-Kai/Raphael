import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";
import { checkRendered } from "./checks.mjs";
import { columnLead, onlyTiming, overLimits, readingPixels, releaseMsP95, wholePixelStep } from "./resize-probe.mjs";

describe("the resize probe's limits", () => {
  it("names every limit a result is over, and none it meets", () => {
    expect(overLimits({ workMsP95: 18, rewraps: 0, anchorDrift: 3 }, { workMsP95: 16, rewraps: 0, anchorDrift: 1 })).toEqual(["workMsP95", "anchorDrift"]);
    expect(overLimits({ workMsP95: 16 }, { workMsP95: 16 })).toEqual([]);
  });
  it("measures a drag again only when every limit missed is a frame's timing, never what the screen shows", () => {
    expect(onlyTiming(["workMsP95"])).toBe(true);
    expect(onlyTiming(["workMsP95", "framesOver20", "framesOver50", "workMsMax", "framesOver25"])).toBe(true);
    expect(onlyTiming(["workMsP95", "anchorDrift"])).toBe(false);
    for (const seen of ["rewraps", "colJump", "leadOff", "overflowMax", "hscrollMax", "flicker", "wholeSteps", "recalcElementsPerWrite"]) expect(onlyTiming([seen])).toBe(false);
    expect(onlyTiming([])).toBe(false);
  });
});

it("checks the release frames separately and catches a single screen pixel of reading drift", () => {
  expect(releaseMsP95([...Array(100).fill(1), 3, 2, 4, 18], [0, 100])).toBe(18);
  expect(onlyTiming(["releaseMsP95"])).toBe(true);
  const sample = line => ({ line, scale: 1.4 });
  expect(readingPixels([sample(100), sample(100.3)])).toBe(0);
  expect(readingPixels([sample(100), sample(100.4)])).toBe(1);
  expect(readingPixels([sample(100), sample(null)])).toBe(Infinity);
  expect(onlyTiming(["readingPixels"])).toBe(false);
});

it("checks each movement in screen pixels including distances quantized by layout", () => {
  for (const zoom of [0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.5, 1.75, 2]) {
    for (const display of [1, 1.25, 1.5, 2]) {
      const scale = zoom * display;
      for (const step of [-4, -1, 0, 1, 2]) {
        expect(wholePixelStep(step / scale, scale)).toBe(true);
        expect(wholePixelStep(Math.floor(64 * step / scale) / 64, scale)).toBe(true);
        expect(wholePixelStep((step + 0.5) / scale, scale)).toBe(false);
      }
    }
  }
  expect(wholePixelStep(0.714, 1.4)).toBe(true);
  expect(wholePixelStep(1, 1.4)).toBe(false);
  expect(columnLead(799, 768, 1.4)).toBeCloseTo(15);
  expect(columnLead(770, 768, 1.4)).toBeCloseTo(1 / 1.4);
  expect(columnLead(768, 768, 1.4)).toBe(0);
});

it("requires the exact width in storage and on the grid at a fractional zoom", () => {
  const browser = new Window(), { document, localStorage } = browser;
  document.body.innerHTML = '<div class="wbody"><nav id="nav"><div class="mb-top"><button data-col="search"></button></div></nav><main id="main" class="page-agent"><aside class="mb-det"><div class="det-edge" role="separator"></div></aside></main></div>';
  const width = 458 / 1.4;
  const page = document.querySelector("main"), nav = document.querySelector("nav");
  const rect = { width, left: 0, height: 400 };
  for (const node of document.querySelectorAll("*")) {
    node.checkVisibility = () => true;
    node.getBoundingClientRect = () => rect;
  }
  page.getBoundingClientRect = () => ({ ...rect, left: width });
  nav.parentElement.style.setProperty("--side-live", width + "px");
  page.style.setProperty("--panel-live", width + "px");
  vi.stubGlobal("window", { devicePixelRatio: 1.4 });
  vi.stubGlobal("document", document);
  vi.stubGlobal("getComputedStyle", () => ({ width: "0px", getPropertyValue: () => "280px" }));
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("innerWidth", 1120);
  vi.stubGlobal("localStorage", localStorage);
  try {
    for (const pane of ["sidebar", "panel"]) {
      const check = () => checkRendered(pane + "-width");
      localStorage.setItem(`raphael.${pane}.width`, String(width));
      expect(check).not.toThrow();
      localStorage.setItem(`raphael.${pane}.width`, String(Math.round(width)));
      expect(check).toThrow(/exact even screen width/);
    }
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});

it("requires the widest panel to reach its announced maximum and leave 424 pixels", () => {
  const browser = new Window(), { document } = browser;
  document.body.innerHTML = '<nav id="nav"></nav><main class="page-agent"><div class="mb-chat"></div><aside class="mb-det"><div class="det-edge" aria-valuemax="416"></div></aside></main>';
  let width = 416;
  document.querySelector("#nav").getBoundingClientRect = () => ({ width: 280 });
  document.querySelector(".mb-chat").getBoundingClientRect = () => ({ width: 841 - width });
  document.querySelector(".mb-det").getBoundingClientRect = () => ({ width });
  vi.stubGlobal("window", { devicePixelRatio: 1 });
  vi.stubGlobal("document", document);
  vi.stubGlobal("innerWidth", 1121);
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "280px" }));
  try {
    const check = () => checkRendered("panel-widest");
    expect(check()).toMatchObject({ pane: 425, panel: 416 });
    for (width of [414, 417, 418]) {
      document.querySelector(".det-edge").setAttribute("aria-valuemax", String(width));
      expect(check).toThrow();
    }
  } finally { vi.unstubAllGlobals(); browser.happyDOM.abort(); }
});
