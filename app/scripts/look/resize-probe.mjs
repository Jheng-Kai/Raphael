import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { summarizeTrace } from "./drag-probe.mjs";

export async function resizeProbe(page, options, directory) {
  await page.evaluate(installReadingProbe);
  const limits = options.limits ?? {};
  let result = await measureResize(page, options, directory), missed = overLimits(result, limits);
  if (onlyTiming(missed)) {
    const first = Object.fromEntries(missed.map(name => [name, result[name]]));
    result = { ...(await measureResize(page, options, directory)), firstTry: first };
    missed = overLimits(result, limits);
  }
  if (missed.length) {
    const problems = missed.map(name => `${name} ${JSON.stringify(result[name])} > ${limits[name]}`);
    throw Object.assign(new Error(`Resizing a pane stalls or shakes: ${problems.join("; ")} | ${JSON.stringify({ ...result, perText: undefined })}`), { assertion: result });
  }
  return result;
}

export const TIMING_LIMITS = new Set(["workMsMax", "workMsP95", "releaseMsP95", "framesOver20", "framesOver25", "framesOver50"]);

export const overLimits = (result, limits) => Object.entries(limits).filter(([name, limit]) => result[name] > limit).map(([name]) => name);

export const onlyTiming = missed => missed.length > 0 && missed.every(name => TIMING_LIMITS.has(name));

export function releaseMsP95(work, marks) {
  const after = work.slice(marks[1] ?? work.length).sort((a, b) => a - b);
  return after[Math.floor(after.length * 0.95)] ?? 0;
}

export function readingPixels(rows) {
  const pixels = rows.map(row => row.line == null ? null : Math.round(row.line * row.scale));
  if (!pixels.length || pixels.includes(null)) return Infinity;
  return Math.max(...pixels.map(at => Math.abs(at - pixels[0])));
}

export function wholePixelStep(distance, scale) {
  const pixels = distance * scale;
  return Math.abs(pixels - Math.round(pixels)) <= Math.max(1, scale) / 64 + 0.0001;
}

export function columnLead(room, column, scale) {
  return Math.max(0, Math.floor((room - column) * scale / 2 + 1e-6) / scale);
}

async function measureResize(page, { edge, dx, moves = 60, toggle, watch = [], everyWord = false, anchor = false, shots = 0, ...rest }, directory) {
  const throttle = Number(process.env.LOOK_RESIZE_THROTTLE) || rest.throttle || 1;
  await page.waitForFunction(() => {
    const now = performance.now(), calls = window.__look.calls.filter(call => call.command === "core_call");
    return calls.every(call => call.t1 !== undefined) && now - Math.max(0, ...calls.map(call => call.t1)) > 800;
  }, { timeout: 15000, polling: 100 });
  await page.waitForFunction(() => new Promise(resolve => {
    let last = performance.now(), good = 0;
    const tick = now => { good = now - last < 25 ? good + 1 : 0; last = now; if (good >= 30) resolve(true); else requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }), { timeout: 20000 });
  const client = await page.createCDPSession();
  await client.send("Performance.enable");
  if (throttle > 1) await client.send("Emulation.setCPUThrottlingRate", { rate: throttle });
  const read = async () => Object.fromEntries((await client.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value]));
  const traceFile = `resize-probe-${edge ?? toggle}`.replace(/[^a-z0-9-]+/gi, "_") + ".trace.json";

  const pass = async sampled => {
    if (!sampled) await page.tracing.start({ path: join(directory, traceFile), categories: ["toplevel", "devtools.timeline", "blink.user_timing", "v8.execute", ...(process.env.LOOK_INVALIDATIONS ? ["disabled-by-default-devtools.timeline.invalidationTracking"] : [])] });
    if (!sampled) await new Promise(resolve => setTimeout(resolve, 500));
    let grip = null;
    if (edge) {
      const handle = await (await page.$(edge)).boundingBox();
      grip = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
      await page.mouse.move(grip.x, grip.y);
      await new Promise(resolve => setTimeout(resolve, 400));
    }
    await page.evaluate((sampled, watch, everyWord, anchor) => {
      const seen = window.__resize = { frames: [], work: [], loaf: [], longTasks: [], writes: 0, observerRuns: 0, samples: [], marks: [] };
      seen.tasks = new PerformanceObserver(list => { for (const entry of list.getEntries()) seen.longTasks.push(Math.round(entry.duration)); });
      seen.tasks.observe({ entryTypes: ["longtask"] });
      try {
        seen.frameObserver = new PerformanceObserver(list => { for (const entry of list.getEntries()) seen.loaf.push({ ms: Math.round(entry.duration) }); });
        seen.frameObserver.observe({ type: "long-animation-frame", buffered: false });
      } catch { seen.noLoaf = true; }
      seen.mutations = new MutationObserver(records => { seen.writes += records.length; });
      for (const node of [document.documentElement, document.querySelector("#nav"), document.querySelector(".page-agent"), document.querySelector(".mb-det"), document.querySelector(".wbody")]) {
        if (node) seen.mutations.observe(node, { attributes: true, attributeFilter: ["style", "data-sidebar-collapsed", "data-det", "data-resizing"] });
      }
      const nav = document.querySelector("#nav");
      const lines = node => { const range = document.createRange(); range.selectNodeContents(node); return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size; };
      const words = everyWord || anchor ? [...document.querySelectorAll("body *")].filter(node => {
        if (!(node instanceof HTMLElement) || node.closest("[hidden], [aria-hidden='true']")) return false;
        if (![...node.childNodes].some(child => child.nodeType === 3 && child.textContent.trim())) return false;
        const box = node.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth;
      }).slice(0, 400) : [];
      seen.wordNames = words.map(node => `${node.tagName.toLowerCase()}${node.className && typeof node.className === "string" ? "." + node.className.trim().split(/\s+/).join(".") : ""} «${node.textContent.trim().slice(0, 24)}»`);
      const scroller = anchor ? document.querySelector(".page-agent:not([hidden]) .ra-scroll") : null, stage = scroller?.closest(".ra-stage") ?? scroller;
      const column = scroller?.querySelector(":scope > .ra-col");
      const area = () => { const box = stage.getBoundingClientRect(); return { left: Math.max(0, box.left), right: Math.min(innerWidth, box.right) }; };
      const stageTexts = scroller ? [...stage.querySelectorAll("*")].filter(node => {
        if (!(node instanceof HTMLElement) || node.closest("[hidden], [aria-hidden='true'], svg")) return false;
        if (![...node.childNodes].some(child => child.nodeType === 3 && child.textContent.trim())) return false;
        const box = node.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight;
      }).slice(0, 600) : [];
      seen.stageNames = stageTexts.map(node => `${node.tagName.toLowerCase()}${typeof node.className === "string" && node.className ? "." + node.className.trim().split(/\s+/).join(".") : ""} «${node.textContent.trim().slice(0, 24)}»`);
      let line = null;
      if (scroller) {
        const view = scroller.getBoundingClientRect(), bottom = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 4;
        const style = getComputedStyle(scroller), top = view.top + parseFloat(style.scrollPaddingTop), end = view.bottom - parseFloat(style.scrollPaddingBottom);
        seen.anchorMode = bottom ? "bottom" : "top";
        line = globalThis.__lookReadingLine(scroller, top, end, bottom);
        if (line) seen.anchorText = line.text.textContent.slice(line.at, line.at + 20);
      }
      const lineTop = () => {
        if (!line?.text.isConnected) return null;
        const one = document.createRange();
        one.setStart(line.text, line.at); one.setEnd(line.text, line.at + 1);
        const box = one.getBoundingClientRect();
        return box.height ? box.top : null;
      };
      const sample = () => {
        const row = { scale: window.devicePixelRatio, nav: nav.getBoundingClientRect().width, pressed: !!seen.pressed, text: [], words: [] };
        if (scroller) {
          const now = area();
          let over = 0, who = "";
          stageTexts.forEach((node, at) => {
            if (!node.isConnected) return;
            const box = node.getBoundingClientRect();
            if (!box.width) return;
            const out = Math.max(now.left - box.left, box.right - now.right);
            if (out > over) { over = out; who = seen.stageNames[at]; }
          });
          row.over = over; row.overWho = who; row.hscroll = scroller.scrollWidth - scroller.clientWidth; row.line = lineTop(); row.scrollTop = scroller.scrollTop; row.gap = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop; row.col = column?.getBoundingClientRect().width; row.lead = column ? column.getBoundingClientRect().left - (scroller.getBoundingClientRect().left + scroller.clientLeft + (parseFloat(getComputedStyle(scroller).paddingLeft) || 0)) : null; row.pane = scroller.getBoundingClientRect().width; row.room = row.pane - (parseFloat(getComputedStyle(scroller).paddingLeft) || 0) - (parseFloat(getComputedStyle(scroller).paddingRight) || 0);
        }
        for (const entry of watch) {
          const node = document.querySelector(entry.selector);
          const first = node?.getClientRects()[0], box = entry.ref ? document.querySelector(entry.ref)?.getBoundingClientRect() : null, ref = box ? (entry.refEdge === "right" ? box.right : box.left) : 0;
          row.text.push(first ? { x: first.left, y: first.top, ref, lines: entry.lines ? lines(node) : 1 } : null);
        }
        for (const node of words) {
          const first = node.isConnected ? node.getClientRects()[0] : null;
          row.words.push(first ? [Math.round(first.top * 100) / 100, lines(node)] : null);
        }
        seen.samples.push(row);
      };
      seen.runsBefore = window.__resizeRuns ?? 0;
      seen.frameLoop = true;
      let last = performance.now();
      let beat = null, flip = false;
      beat = document.createElement("div");
      beat.setAttribute("aria-hidden", "true");
      beat.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none;opacity:0;contain:strict";
      document.body.append(beat);
      let frameStart = 0;
      const onBeat = () => { if (!seen.frameLoop) return; seen.work.push(performance.now() - frameStart); if (sampled) sample(); };
      seen.observer = new ResizeObserver(onBeat);
      seen.observer.observe(beat);
      seen.rearm = () => { seen.observer.disconnect(); seen.observer = new ResizeObserver(onBeat); seen.observer.observe(beat); };
      seen.beat = beat;
      const tick = now => { if (!seen.frameLoop) return; seen.frames.push(now - last); last = now; frameStart = now; flip = !flip; beat.style.width = flip ? "2px" : "1px"; requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    }, sampled, watch, everyWord, anchor);

    const before = await read();
    if (!sampled && process.env.LOOK_CPUPROFILE) { await client.send("Profiler.enable"); await client.send("Profiler.setSamplingInterval", { interval: 200 }); await client.send("Profiler.start"); }
    if (toggle) {
      for (let round = 0; round < 2; round++) {
        await page.evaluate(toggle => { if (toggle === "sidebar") window.dispatchEvent(new Event("raphael:toggle-sidebar")); else document.querySelector(toggle).click(); }, toggle);
        await new Promise(resolve => setTimeout(resolve, 700));
      }
    } else {
      const { x, y } = grip;
      await page.evaluate(() => window.__resize.marks.push(window.__resize.frames.length));
      await page.mouse.down();
      await page.evaluate(() => { window.__resize.pressed = true; window.__resize.rearm(); });
      for (let step = 1; step <= moves; step++) { await page.mouse.move(x + dx * step / moves, y); await new Promise(resolve => setTimeout(resolve, 16)); }
      for (let step = moves - 1; step >= 0; step--) { await page.mouse.move(x + dx * step / moves, y); await new Promise(resolve => setTimeout(resolve, 16)); }
      await page.evaluate(() => { window.__resize.marks.push(window.__resize.frames.length); window.__resize.pressed = false; });
      await page.mouse.up();
      await new Promise(resolve => setTimeout(resolve, 300));
      await page.waitForFunction(() => !document.querySelector("[data-dragging] > .ra-stage > .ra-scroll"), { timeout: 5000, polling: "raf" });
    }
    const after = await read();
    let profile = null;
    if (!sampled && process.env.LOOK_CPUPROFILE) {
      const { profile: taken } = await client.send("Profiler.stop");
      const self = new Map(), byId = new Map(taken.nodes.map(node => [node.id, node]));
      taken.samples.forEach((id, at) => { const frame = byId.get(id).callFrame, key = `${frame.functionName || "(anonymous)"} ${frame.url.split("/").slice(-2).join("/")}:${frame.lineNumber + 1}`; self.set(key, (self.get(key) ?? 0) + (taken.timeDeltas[at] ?? 0) / 1000); });
      profile = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([name, ms]) => [name, Math.round(ms)]);
    }
    await page.evaluate(() => { window.__resize.end = window.__resize.frames.length; });
    let events = [];
    if (!sampled) {
      await page.tracing.stop();
      const raw = await readFile(join(directory, traceFile), "utf8"), tracing = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
      events = tracing.traceEvents ?? tracing;
    }
    const seen = await page.evaluate(() => {
      const seen = window.__resize;
      seen.tasks.disconnect(); seen.mutations.disconnect(); seen.frameObserver?.disconnect(); seen.observer?.disconnect(); seen.beat?.remove(); seen.frameLoop = false;
      return { frames: seen.frames, work: seen.work, anchorMode: seen.anchorMode, anchorText: seen.anchorText, loaf: seen.loaf, longTasks: seen.longTasks, writes: seen.writes, observerRuns: (window.__resizeRuns ?? 0) - seen.runsBefore, samples: seen.samples, wordNames: seen.wordNames, marks: seen.marks, end: seen.end };
    });
    return { before, after, events, seen, profile };
  };

  const timed = await pass(false);
  await new Promise(resolve => setTimeout(resolve, 300));
  const sampledPass = watch.length || everyWord || anchor ? await pass(true) : null;
  const shotFiles = [];
  if (shots && edge) {
    const slug = edge.replace(/[^a-z0-9-]+/gi, "_");
    await new Promise(resolve => setTimeout(resolve, 300));
    const handle = await (await page.$(edge)).boundingBox(), x = handle.x + handle.width / 2, y = handle.y + handle.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    let at = 0;
    for (let n = 1; n <= shots; n++) {
      const to = dx * n / shots;
      for (let step = 1; step <= 20; step++) { await page.mouse.move(x + at + (to - at) * step / 20, y); await new Promise(resolve => setTimeout(resolve, 16)); }
      at = to;
      await new Promise(resolve => setTimeout(resolve, 120));
      const file = `resize-${slug}-mid-${n}.png`;
      await page.screenshot({ path: join(directory, file) });
      shotFiles.push(file);
    }
    for (let step = 19; step >= 0; step--) { await page.mouse.move(x + at * step / 20, y); await new Promise(resolve => setTimeout(resolve, 16)); }
    await page.mouse.up();
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  if (throttle > 1) await client.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await client.detach();

  const round = (value, digits = 1) => +value.toFixed(digits);
  const frames = timed.seen.frames.slice(1, timed.seen.end), count = Math.max(1, frames.length);
  const delta = name => timed.after[name] - timed.before[name];
  const trace = summarizeTrace(timed.events);
  const layoutObjects = timed.events.filter(event => event.name === "Layout" && event.ph === "X").reduce((sum, event) => sum + (event.args?.beginData?.dirtyObjects ?? 0), 0);
  const recalcs = timed.events.filter(event => event.name === "UpdateLayoutTree" && event.ph === "X");
  const reasons = {};
  for (const event of timed.events.filter(event => /Invalidat/.test(event.name) && event.args?.data)) {
    const data = event.args.data, key = `${event.name}: ${data.reason ?? ""} ${data.changedProperty ?? data.changedAttribute ?? ""} ${data.nodeName ?? ""}`.trim();
    reasons[key] = (reasons[key] ?? 0) + 1;
  }
  const result = {
    check: "resize-probe", recalcElements: recalcs.reduce((sum, event) => sum + (event.args?.elementCount ?? 0), 0), recalcCount: recalcs.length,
    ...(process.env.LOOK_INVALIDATIONS ? { reasons: Object.fromEntries(Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 12)) } : {}), edge, toggle, moves, throttle, trace: traceFile,
    frameCount: frames.length, frameGapMax: round(Math.max(0, ...frames)), frameGapMedian: round([...frames].sort((a, b) => a - b)[Math.floor(frames.length / 2)] ?? 0),
    slowFrames: frames.map((gap, at) => [at, round(gap)]).filter(([, gap]) => gap > 25).slice(0, 12), marks: timed.seen.marks,
    framesOver25: frames.filter(gap => gap > 25).length, framesOver50: frames.filter(gap => gap > 50).length,
    longTasks: timed.seen.longTasks.length, longestTaskMs: Math.max(0, ...timed.seen.longTasks), longFrames: timed.seen.loaf.length, longestFrameMs: Math.max(0, ...timed.seen.loaf.map(frame => frame.ms)),
    layoutsPerFrame: round(delta("LayoutCount") / count, 2), styleRecalcsPerFrame: round(delta("RecalcStyleCount") / count, 2),
    layoutMs: round(delta("LayoutDuration") * 1000), styleMs: round(delta("RecalcStyleDuration") * 1000), scriptMs: round(delta("ScriptDuration") * 1000), taskMs: round(delta("TaskDuration") * 1000),
    layoutMsPerFrame: round(delta("LayoutDuration") * 1000 / count, 2), styleMsPerFrame: round(delta("RecalcStyleDuration") * 1000 / count, 2),
    layoutObjectsPerFrame: Math.round(layoutObjects / count), paintMs: trace.paintMs,
    releaseMsP95: round(releaseMsP95(timed.seen.work, timed.seen.marks), 2),
    workMsMax: round(Math.max(0, ...timed.seen.work.slice(1))), workMsP95: round([...timed.seen.work.slice(1)].sort((a, b) => a - b)[Math.floor(timed.seen.work.length * 0.95)] ?? 0, 2),
    workMsMedian: round([...timed.seen.work.slice(1)].sort((a, b) => a - b)[Math.floor(timed.seen.work.length * 0.5)] ?? 0, 2),
    framesOver20: frames.filter(gap => gap > 20).length, shots: shotFiles, ...(timed.profile ? { profile: timed.profile } : {}),
    recalcElementsPerWrite: timed.seen.writes ? Math.round(recalcs.reduce((sum, event) => sum + (event.args?.elementCount ?? 0), 0) / timed.seen.writes) : 0,
    widthWrites: timed.seen.writes, widthWritesPerFrame: round(timed.seen.writes / count, 2), observerRuns: timed.seen.observerRuns, nodes: timed.after.Nodes,
  };
  if (sampledPass) {
    const rows = sampledPass.seen.samples;
    let shake = 0, fractional = 0, rewraps = 0;
    const perText = watch.map((entry, at) => {
      let shakes = 0, odd = 0, wraps = 0, missing = 0, prev = null;
      const changes = [];
      for (const row of rows) {
        const now = row.text[at];
        if (!now) { prev = null; missing++; continue; }
        if (prev) {
          if (!wholePixelStep(now.x - prev.x, row.scale)) odd++;
          if (Math.abs((now.x - now.ref) - (prev.x - prev.ref)) > 0.01 || Math.abs(now.y - prev.y) > 0.01) {
            shakes++;
            if (changes.length < 16) changes.push([rows.indexOf(row), Math.round((now.x - now.ref - prev.x + prev.ref) * 100) / 100, Math.round((now.y - prev.y) * 100) / 100]);
          }
          if (now.lines !== prev.lines) wraps++;
        }
        prev = now;
      }
      shake += shakes; fractional += odd; rewraps += wraps;
      return { selector: entry.selector, shakes, fractionalFrames: odd, rewraps: wraps, missing, ...(process.env.LOOK_SERIES ? { changes } : {}) };
    });
    const wholeSteps = perText.reduce((sum, entry, at) => sum + (watch[at].whole ? entry.fractionalFrames : 0), 0);
    Object.assign(result, { scale: rows[0]?.scale, sampledFrames: rows.length, shake, fractional, wholeSteps, rewraps, perText });
    if (everyWord || anchor) {
      const moved = (sampledPass.seen.wordNames ?? []).map((name, at) => {
        let frames = 0, most = 0, prev = null;
        for (const row of rows) {
          const now = row.pressed ? row.words?.[at] : null;
          if (now && prev && Math.abs(now[0] - prev[0]) > 0.01) { frames++; most = Math.max(most, Math.abs(now[0] - prev[0])); }
          prev = now;
        }
        return { name, frames, most: Math.round(most * 100) / 100 };
      }).filter(word => word.frames).sort((a, b) => b.frames - a.frames);
      Object.assign(result, { wordsWatched: sampledPass.seen.wordNames?.length ?? 0, wordsJumped: moved.length, moved: moved.slice(0, 20) });
      const flickering = new Set(), flickerWords = [];
      (sampledPass.seen.wordNames ?? []).forEach((name, at) => {
        let prev = null, before = 0;
        rows.forEach((row, index) => {
          const now = row.pressed ? row.words?.[at]?.[0] : null;
          const step = now != null && prev != null ? now - prev : 0;
          if (Math.abs(step) > 0.5 && Math.abs(before) > 0.5 && Math.sign(step) !== Math.sign(before) && Math.abs(step + before) <= 1) { flickering.add(index); if (flickerWords.length < 8) flickerWords.push(`${name} @${index} ${before > 0 ? "+" : ""}${round(before)},${step > 0 ? "+" : ""}${round(step)}`); }
          before = step; prev = now;
        });
      });
      Object.assign(result, { flicker: flickering.size, flickerWords });
    }
    if (anchor) {
      const lines = rows.map(row => row.line).filter(value => value != null);
      const base = lines[0] ?? 0;
      Object.assign(result, {
        anchorMode: sampledPass.seen.anchorMode, anchorText: sampledPass.seen.anchorText, anchorSamples: lines.length,
        readingPixels: sampledPass.seen.anchorMode === "bottom" ? 0 : readingPixels(rows),
        anchorDrift: sampledPass.seen.anchorMode === "bottom" ? round(Math.max(0, ...rows.filter(row => row.gap != null).map(row => Math.abs(row.gap))), 2) : round(Math.max(0, ...lines.map(value => Math.abs(value - base))), 2),
        overflowMax: round(Math.max(0, ...rows.map(row => row.over ?? 0)), 1), overflowFrames: rows.filter(row => (row.over ?? 0) > 1.5).length,
        overflowWho: [...new Set(rows.filter(row => (row.over ?? 0) > 1.5).map(row => row.overWho))].slice(0, 6),
        hscrollMax: Math.max(0, ...rows.map(row => row.hscroll ?? 0)),
      });
      const held = rows.filter(row => row.pressed && row.col != null);
      let colSteps = 0, colJump = 0, leadOff = 0;
      held.forEach((row, at) => {
        if (row.lead != null) leadOff = Math.max(leadOff, Math.abs(row.lead - columnLead(row.room, row.col, row.scale)));
        if (!at) return;
        const change = Math.abs(row.col - held[at - 1].col);
        if (change < 0.01) return;
        colSteps++;
        colJump = Math.max(colJump, change - Math.abs(row.pane - held[at - 1].pane));
      });
      Object.assign(result, {
        colSteps, colJump: round(colJump, 2), leadOff: round(leadOff, 2), colWidths: [...new Set(held.map(row => Math.round(row.col * 10) / 10))].length,
        ...(process.env.LOOK_SERIES ? { anchorSeries: rows.filter(row => row.pressed).map(row => [Math.round((row.line ?? -1) * 10) / 10, Math.round(row.scrollTop * 10) / 10, Math.round(row.nav)]) } : {}),
      });
    }
  }
  return result;
}

export function installReadingProbe() {
  globalThis.__lookReadingLine = (scroller, top, end, bottom = false) => {
    const walker = document.createTreeWalker(scroller, NodeFilter.SHOW_TEXT), range = document.createRange();
    let best = null;
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (!text.data.trim() || text.parentElement.closest("[hidden], [aria-hidden='true'], svg, textarea, button")) continue;
      range.selectNodeContents(text);
      for (const rect of range.getClientRects()) {
        if (rect.width <= 2 || rect.height <= 4 || rect.top < top - 0.5 || rect.bottom > end) continue;
        if (best && (bottom ? rect.bottom <= best.rect.bottom : rect.top >= best.rect.top)) continue;
        let left = rect.left, right = rect.right, visible = true;
        for (let el = text.parentElement; el && el !== scroller; el = el.parentElement) {
          const style = getComputedStyle(el);
          if (style.visibility === "hidden") { visible = false; break; }
          if (style.overflowX && style.overflowX !== "visible") {
            const box = el.getBoundingClientRect();
            left = Math.max(left, box.left);
            right = Math.min(right, box.right);
          }
          if (style.overflowY && style.overflowY !== "visible") {
            const box = el.getBoundingClientRect();
            if (rect.top < box.top - 0.5 || rect.bottom > box.bottom) { visible = false; break; }
          }
        }
        if (!visible || left >= right) continue;
        best = { text, rect, left, right };
      }
    }
    if (!best) return null;
    for (let at = 0; at < best.text.length; at++) {
      range.setStart(best.text, at);
      range.setEnd(best.text, at + 1);
      const box = range.getBoundingClientRect();
      if (box.width && Math.abs(box.top - best.rect.top) < 2 && box.right > best.left && box.left < best.right) return { text: best.text, at, top: box.top };
    }
    return null;
  };
}
