// @vitest-environment happy-dom
import { beforeEach, expect, test } from "vitest";
import { placesProblems, slimeEyes, slimePlaces } from "./slime-places.mjs";

const surface = (extra = "") => `<span class="slime-surface" ${extra}><svg class="slime"></svg></span>`;

beforeEach(() => { document.body.innerHTML = ""; });

test("a slime in the member list or the thinking line may move, and one anywhere else must be a picture", () => {
  document.body.innerHTML =
    `<div class="mb-list"><button class="mb-row">${surface()}</button></div>` +
    `<div class="live-presence">${surface()}</div>` +
    `<header class="mb-head"><span class="av">${surface('data-slime-still=""')}</span></header>`;
  const result = slimePlaces();
  expect(result.surfaces).toBe(3);
  expect(placesProblems(result)).toEqual([]);
  document.body.insertAdjacentHTML("beforeend", `<aside class="mb-det"><span class="av">${surface()}</span></aside>`);
  expect(placesProblems(slimePlaces())).toEqual([expect.stringContaining("is not drawn as a picture")]);
  document.querySelector(".mb-det .slime-surface").insertAdjacentHTML("beforeend", `<span class="slime-loop"></span>`);
  expect(placesProblems(slimePlaces()).join("|")).toContain("carries animation strips");
});

test("a picture's eyes may blink and turn to the pointer, and nothing else of it may move", () => {
  document.body.innerHTML = `<header class="mb-head"><span class="slime-surface" data-slime-still=""><svg class="slime"><g class="slime-motion"><g class="slime-follow" style="transition-duration: 220ms"><g class="slime-gaze"><path class="slime-eyes"/></g></g></g></svg></span></header>`;
  const running = (selector, iterations = 1) => ({ playState: "running", animationName: "slime-pulse", effect: { target: document.querySelector(selector), getTiming: () => ({ iterations }) } });
  const moving = (...animations) => { document.getAnimations = () => animations; return placesProblems(slimePlaces()); };
  try {
    expect(moving(running(".slime-eyes"), running(".slime-follow"))).toEqual([]);
    expect(moving(running(".slime-eyes", Infinity))).toHaveLength(1);
    expect(moving(running(".slime-motion"))).toHaveLength(1);
    document.querySelector(".slime-motion").style.transitionDuration = "220ms";
    expect(moving()).toEqual([expect.stringContaining("has a transition")]);
  } finally { delete document.getAnimations; }
});

test("a scene can ask for the moving places to be moving, and for pictures only", () => {
  const quiet = { surfaces: 1, found: { list: 0, line: 0, elsewhere: 0 }, offenders: [] };
  expect(placesProblems(quiet, { list: true, line: true })).toHaveLength(2);
  expect(placesProblems({ ...quiet, found: { list: 2, line: 1, elsewhere: 0 } }, { list: true, line: true })).toEqual([]);
  expect(placesProblems({ ...quiet, found: { list: 1, line: 0, elsewhere: 0 } }, { picturesOnly: true })).toHaveLength(1);
});

test("a list that is not on screen is not asked to move, and one that is on screen is", () => {
  const quiet = { surfaces: 1, found: { list: 0, line: 1, elsewhere: 0 }, offenders: [] };
  expect(placesProblems({ ...quiet, listShown: false }, { list: true, line: true })).toEqual([]);
  expect(placesProblems({ ...quiet, listShown: true }, { list: true, line: true })).toEqual([expect.stringContaining("member list")]);
  document.body.innerHTML = `<div class="mb-list"><button class="mb-row">${surface()}</button></div>`;
  const row = document.querySelector(".mb-row");
  row.getBoundingClientRect = () => ({ left: -300, right: -10, top: 10, bottom: 60, width: 290, height: 50 });
  expect(slimePlaces().listShown).toBe(false);
  row.getBoundingClientRect = () => ({ left: 0, right: 290, top: 10, bottom: 60, width: 290, height: 50 });
  expect(slimePlaces().listShown).toBe(true);
  row.style.visibility = "hidden";
  expect(slimePlaces().listShown).toBe(false);
});

test("the eyes say what each slime does, a thinking one with three dots one after another and never in the header, and a scene names what it must see", () => {
  const eyes = (state, shown = state) => `<svg class="slime" data-state="${state}" data-slime-member="1"><g class="slime-shape" data-eyes="idle"></g><g class="slime-shape" data-eyes="${shown}"></g></svg>`;
  const dots = '<span class="slime-dots"><i></i><i></i><i></i></span>';
  const show = (list, header) => { document.body.innerHTML = `<div class="mb-list"><button class="mb-row"><span class="slime-surface">${list}</span></button></div><button class="mb-pill-face"><span class="slime-surface">${header}</span></button>`; };
  const pulse = (...delays) => document.querySelectorAll(".slime-dots > i").forEach((dot, index) => {
    dot.getAnimations = () => delays[index] === undefined ? [] : [{ animationName: "slime-pulse", playState: "running", effect: { getTiming: () => ({ delay: delays[index] }) } }];
  });
  show(eyes("blocked"), eyes("blocked"));
  expect(slimeEyes({ list: ["blocked"], header: ["blocked"] })).toEqual({ check: "slime-eyes", shown: { list: ["blocked"], line: [], header: ["blocked"] } });
  expect(() => slimeEyes({ line: ["blocked"] })).toThrow("no slime in the line shows blocked");
  show(eyes("blocked"), eyes("blocked", "idle"));
  expect(() => slimeEyes()).toThrow("is blocked in the header and its eyes say idle");
  show(eyes("sleeping", "idle"), eyes("thinking"));
  expect(slimeEyes().shown.header).toEqual(["thinking"]);
  show(eyes("thinking"), dots + eyes("thinking"));
  expect(() => slimeEyes()).toThrow("the slime in the header turned into dots");
  show(dots + eyes("thinking"), eyes("thinking"));
  pulse(166.67, -700, -266.67);
  expect(slimeEyes().shown.list).toEqual(["thinking"]);
  pulse(-700, -700, -700);
  expect(() => slimeEyes()).toThrow("do not light one after another");
  pulse(166.67, -700);
  expect(() => slimeEyes()).toThrow("do not light one after another");
  show(eyes("thinking"), eyes("thinking"));
  expect(() => slimeEyes()).toThrow("do not light one after another");
});
