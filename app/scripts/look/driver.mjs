import { writeFile } from "node:fs/promises";
import { assertStableClick, stableSnapshot, stableControls } from "./stable-click.mjs";
import { checkFrame, checkRendered } from "./checks.mjs";
import { pageBand, pageCovered } from "./page-band.mjs";
import { idleCost, paintedSlime, slimeBoard, slimeParts, slimePointer, slimeSharp } from "./slime-board.mjs";
import { eventStorm } from "./event-storm.mjs";
import { placesProblems, slimePlaces } from "./slime-places.mjs";
import { sendProbe } from "./send-probe.mjs";
import { typingProbe } from "./typing-probe.mjs";
import { dragProbe } from "./drag-probe.mjs";
import { resizeProbe } from "./resize-probe.mjs";
import { followProbe } from "./follow-probe.mjs";
import { animationAudit, motionCost, motionDetails } from "./motion-cost.mjs";

/**
 * Opening a conversation as the owner does, by its row in the sidebar: the
 * time until its newest turn is drawn and painted, and the main thread's long tasks meanwhile, `rounds` times
 * (the first open is cold, the others come back to it). `limits` fails the step past `coldMs`, `warmMs` or
 * `longTaskMs`.
 */
async function openCost(page, { from, to, newest, rounds = 3, limits = {}, first = [], once = [], never = [] }) {
  const samples = [];
  for (let round = 0; round < rounds; round++) {
    await page.evaluate(id => document.querySelector(`.mb-col [data-member="${id}"]`).click(), from);
    await page.waitForFunction(id => !document.querySelector(`.page-agent:not([hidden]) .tn[data-id="${id}"]`), {}, newest);
    await new Promise(resolve => setTimeout(resolve, 300));
    samples.push(await page.evaluate(async ({ to, newest }) => {
      const long = [], watch = new PerformanceObserver(list => { for (const entry of list.getEntries()) long.push(entry.duration); });
      watch.observe({ type: "longtask" });
      const started = performance.now(), before = window.__look.calls.length;
      document.querySelector(`.mb-col [data-member="${to}"]`).click();
      while (!document.querySelector(`.page-agent:not([hidden]) .tn[data-id="${newest}"]`)) await new Promise(resolve => setTimeout(resolve, 4));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const ms = performance.now() - started;
      watch.disconnect();
      // The core requests the open made, in order: each is a round trip to a core that may be busy.
      const calls = window.__look.calls.slice(before).map(call => (call.method ?? call.command) + (call.from ? ` [${call.from}]` : "")).filter(Boolean);
      return { ms: Math.round(ms), longTaskMs: Math.round(long.reduce((sum, value) => sum + value, 0)), turns: document.querySelectorAll(".page-agent:not([hidden]) .tn").length, calls };
    }, { to, newest }));
  }
  const result = { check: "open-cost", samples, coldMs: samples[0].ms, warmMs: Math.max(0, ...samples.slice(1).map(sample => sample.ms)),
    longTaskMs: Math.max(...samples.map(sample => sample.longTaskMs)) };
  for (const [key, limit] of Object.entries(limits)) {
    if (result[key] > limit) throw Object.assign(new Error(`Opening a conversation: ${key} ${result[key]} ms is over ${limit} ms`), { assertion: result });
  }
  // The core answers in order: the thread is asked for first (its conversations on a first open), once, and nothing
  // the open does not need is asked for at all.
  for (const [round, sample] of samples.entries()) {
    const methods = sample.calls.map(call => call.split(" [")[0]);
    const problem = first.length && !first.includes(methods[0]) ? `the first request is ${methods[0]}, not ${first.join(" or ")}`
      : once.find(method => methods.filter(name => name === method).length > 1) ? `${once.find(method => methods.filter(name => name === method).length > 1)} is asked for twice`
      : never.find(method => methods.includes(method)) ? `${never.find(method => methods.includes(method))} is asked for` : "";
    if (problem) throw Object.assign(new Error(`Opening a conversation (round ${round + 1}): ${problem}: ${methods.join(" > ")}`), { assertion: result });
  }
  return result;
}

/**
 * Start-up asks for the first view before anything optional.
 * The core answers on one loop, so a model-catalog read that arrives with the Home overview slows the overview
 * several times over. Waits until every `heavy` read has been asked for (the window reads them ahead on its own), then
 * fails if one of them began before the `firstView` reads that began earlier were answered, if the heavy reads
 * overlapped, or if a first-view read is missing. `calls` come from the mock core, which stamps start (`t0`) and answer (`t1`).
 */
export function startupOrderProblem(calls, { firstView, heavy }) {
  const core = calls.filter(call => call.command === "core_call");
  const of = names => core.filter(call => names.includes(call.method));
  const missing = [...firstView, ...heavy].find(method => !core.some(call => call.method === method));
  if (missing) return `${missing} was never asked for`;
  const unanswered = of([...firstView, ...heavy]).find(call => call.t1 === undefined);
  if (unanswered) return `${unanswered.method} was never answered`;
  const reads = of(heavy).sort((a, b) => a.t0 - b.t0);
  const begin = reads[0].t0;
  const late = of(firstView).filter(call => call.t0 < begin && call.t1 > begin)[0];
  if (late) return `${reads[0].method} began while ${late.method} was still waiting for its answer`;
  const overlapping = reads.find((call, index) => index > 0 && call.t0 < reads[index - 1].t1);
  if (overlapping) return `${overlapping.method} began before ${reads[reads.indexOf(overlapping) - 1].method} was answered`;
  return "";
}

async function startupOrder(page, step) {
  await page.waitForFunction(heavy => heavy.every(method => window.__look.calls.some(call => call.method === method && call.t1 !== undefined)), { timeout: 30000 }, step.heavy);
  const calls = await page.evaluate(() => window.__look.calls.filter(call => call.command === "core_call").map(({ method, t0, t1 }) => ({ command: "core_call", method, t0, t1 })));
  const result = { check: "startup-order", order: calls.map(call => `${call.method}@${Math.round(call.t0)}${call.t1 === undefined ? "" : `-${Math.round(call.t1)}`}`) };
  const problem = startupOrderProblem(calls, step);
  if (problem) throw Object.assign(new Error(`Start-up order: ${problem}: ${result.order.join(" > ")}`), { assertion: result });
  return result;
}

export function finiteMotionSettled() {
  return document.getAnimations().every(animation => animation.playState !== "running" || animation.effect?.getTiming().iterations === Infinity ||
    // This is the notification's lifetime, not its entrance; capture the success while it is visible.
    (animation.animationName === "toast-count" && animation.effect?.target?.matches(".toast-bar")));
}

/** Wait for real entrance transitions without changing their paint measurements or infinite activity indicators. */
/** A hand reaches a page's button from outside the frame: the app hears the pointer up to its edge, and nothing after that. */
export async function pressInFrame(page, element) {
  await element.scrollIntoView();
  const box = await element.boundingBox(), owner = await page.$(".pg-frame");
  const edge = await owner.boundingBox();
  await owner.dispose();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(edge.x - 20, y);
  await page.mouse.move(x, y, { steps: 6 });
  await page.mouse.down();
  await page.mouse.up();
}

async function waitForPageFrame(page) {
  const deadline = Date.now() + 10000;
  for (;;) {
    const frame = page.frames().find(item => item !== page.mainFrame() && item.url().startsWith("data:text/html"));
    if (frame) return frame;
    if (Date.now() > deadline) throw new Error("No page frame appeared");
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

export async function settleMotion(page) {
  try { await page.waitForFunction(finiteMotionSettled, { timeout: 5000 }); }
  catch (error) {
    const pending = await page.evaluate(() => document.getAnimations().filter(animation =>
      animation.playState === "running" && animation.effect?.getTiming().iterations !== Infinity
    ).map(animation => ({ name: animation.animationName ?? "transition", target: animation.effect?.target?.outerHTML,
      currentTime: animation.currentTime, timing: animation.effect?.getTiming() })));
    throw new Error(`Motion did not settle: waiting for finite entrance animations; pending=${JSON.stringify(pending)}`, { cause: error });
  }
}

export async function decodeVisibleImages() {
  await document.fonts.ready;
  await Promise.all([...document.images].filter(image => {
    const box = image.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth;
  }).map(image => image.decode().catch(() => {})));
}

export function findVisibleElement(selector) {
  const shown = element => {
    const box = element.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return false;
    for (let parent = element; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (parent.hidden || style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
    }
    return true;
  };
  const found = [...document.querySelectorAll(selector)].find(shown);
  if (found) return found;
  // A row draws no ⋯ (styles.css): a step that waits for one, or hovers it, has the row it sits in. A
  // message's work is in its ⋯ menu (timeline.ts): a step that waits for the work control has that ⋯.
  for (const element of document.querySelectorAll(selector)) {
    if (element.matches("[data-overflow]") && getComputedStyle(element).display === "none") {
      // A wrapper that held only the ⋯ has no size now: the row is the first box out from it, unless that row is hidden.
      let row = element.parentElement;
      while (row && !(row.getBoundingClientRect().width > 0 && row.getBoundingClientRect().height > 0) && getComputedStyle(row).display !== "none" && !row.hidden) row = row.parentElement;
      if (row && shown(row)) return row;
    }
    const more = element.matches('[data-act="thinking"][hidden]') ? element.closest(".chat-message")?.querySelector('[data-act="more-message"]') : null;
    if (more && shown(more.closest(".chat-message"))) return more;
  }
  return null;
}

/** The window's command key as the page counts it: "Meta" (⌘) where it runs as on a Mac, "Control" elsewhere. */
async function primaryKey(page) {
  return await page.evaluate(() => document.documentElement.dataset.platform === "macos") ? "Meta" : "Control";
}

export async function perform(page, step, evidenceDirectory) {
  // A step marked `wide` is for the full list: on a window narrower than 860 px the list is the rail of faces, which has
  // no folder headings, no ⋯ and no edge to drag, so the step is left out there (its check returns at once the same way).
  if (step.wide && await page.evaluate(() => matchMedia("(max-width: 859px)").matches)) return { action: step.action, skipped: "narrow" };
  let stableAssertion;
  // A collapsed work section can precede the visible reply with the same selector.
  const visible = async (selector, timeout = 6000) => {
    try { return (await page.waitForFunction(findVisibleElement, { timeout }, selector)).asElement(); }
    catch (error) { throw new Error(`No visible match: ${selector}`, { cause: error }); }
  };
  const click = async selector => {
    // Rows keep their ⋯ out of sight: a step that names one presses it the way the
    // owner does, with a right click on its row (context-menu.ts), which presses the very same button.
    const row = await page.evaluate(selector => {
      const button = document.querySelector(selector);
      if (!button?.matches("[data-overflow]") || button.getClientRects().length) return null;
      for (let node = button.parentElement; node; node = node.parentElement) {
        if (!(node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0)) continue;
        node.scrollIntoView({ block: "nearest", inline: "nearest" });
        const box = node.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      }
      return null;
    }, selector);
    if (row) {
      await page.mouse.click(row.x, row.y, { button: "right" });
      await page.evaluate(at => { if (window.__look) window.__look.pointer = at; }, row);
      return;
    }
    // A message's work opens from its ⋯ menu; only react, reply and ⋯ beside the bubble.
    const work = await page.evaluate(selector => {
      const control = [...document.querySelectorAll(selector)].find(node => node.matches('[data-act="thinking"][hidden]') && node.closest(".chat-message")?.getClientRects().length);
      if (!control) return null;
      const message = control.closest(".chat-message"), id = `look-work-${Math.random().toString(36).slice(2)}`;
      message.querySelector('[data-act="more-message"]')?.setAttribute("data-look-more", id);
      message.scrollIntoView({ block: "nearest" });
      return id;
    }, selector);
    if (work) {
      await page.hover(`[data-look-more="${work}"]`);
      await page.click(`[data-look-more="${work}"]`);
      await page.waitForSelector('#app-popover [data-pick="work"]', { visible: true, timeout: 6000 });
      await page.click('#app-popover [data-pick="work"]');
      return;
    }
    for (let attempt = 0; ; attempt++) {
      const element = await visible(selector);
      try { await element.click(); return; }
      catch (error) {
        // A production redraw can replace a menu between lookup and pointer dispatch.
        // Retry only pre-dispatch stale/unclickable handles; never replay app errors.
        if (attempt >= 2 || !/Node is detached|Node is either not clickable or not an Element/.test(error.message)) throw error;
      } finally { await element.dispose(); }
    }
  };
  const fill = async (selector, text) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const element = await visible(selector);
      try {
        const filled = await element.evaluate((input, value) => {
          if (!input.isConnected) return false;
          input.focus();
          if (!input.isConnected) return false;
          input.value = value;
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        }, text);
        if (filled) return;
      } finally { await element.dispose(); }
    }
    throw new Error(`Field was replaced before input: ${selector}`);
  };
  // Measure the real event through its next painted frame, excluding automation transport time.
  if (step.measure) await page.evaluate(({ selector, action, measure }) => {
    window.__raphaelPaint = new Promise(resolve => {
      document.addEventListener(action === "type" ? "input" : "click", function capture(event) {
        if (!event.target.closest(selector)) return;
        document.removeEventListener(action === "type" ? "input" : "click", capture, true);
        const start = performance.now(), tasks = [];
        performance.mark("look-paint-start");
        const observer = new PerformanceObserver(list => tasks.push(...list.getEntries()));
        observer.observe({ type: "longtask" });
        const finish = () => requestAnimationFrame(() => requestAnimationFrame(() => {
          tasks.push(...observer.takeRecords()); observer.disconnect();
          performance.mark("look-paint-end");
          resolve({ startTime: start, durationMs: performance.now() - start,
            longTasks: tasks.filter(task => task.startTime + task.duration > start).map(task => ({ start: task.startTime, duration: task.duration })),
            domNodes: document.querySelectorAll('[data-cs-body] *').length, cards: document.querySelectorAll('.cs-card').length });
        }));
        const ready = () => {
          if (!measure.readySelector || document.querySelector(measure.readySelector) || performance.now() - start > 2000) finish();
          else requestAnimationFrame(ready);
        };
        ready();
      }, true);
    });
  }, step);
  switch (step.action) {
    case "menu-wheel": {
      await page.evaluate(() => {
        window.__menuWheelTrusted = false;
        document.addEventListener('wheel', event => { window.__menuWheelTrusted = event.isTrusted; }, { capture: true, once: true });
      });
      const viewport = page.viewport();
      await page.mouse.move(viewport.width - 20, viewport.height - 180);
      await page.mouse.wheel({ deltaY: 260 });
      await page.waitForFunction(() => window.__menuWheelTrusted && !document.querySelector('#app-popover, #app-submenu'), { timeout: 1800 });
      break;
    }
    case "menu-resize": {
      const viewport = page.viewport();
      try {
        await page.setViewport({ ...viewport, width: viewport.width - 40 });
        await page.waitForFunction(() => !document.querySelector('#app-popover, #app-submenu'), { timeout: 1800 });
      } finally { await page.setViewport(viewport); }
      break;
    }
    case "menu-edge": {
      const row = await page.$eval('.mb-col [data-member-item="1"]', el => { const box = el.getBoundingClientRect(); return { x: box.right - 6, y: box.top + box.height / 2 }; });
      await page.mouse.click(row.x, row.y, { button: "right" });
      await page.waitForSelector('#app-popover [data-pick="move"]', { visible: true });
      break;
    }
    case "menu-work-storm": {
      const before = await page.evaluate(() => ['app-popover', 'app-submenu'].map(id => {
        const el = document.getElementById(id); return { x: el.offsetLeft, y: el.offsetTop };
      }));
      await page.evaluate(() => {
        window.__menuParent = document.getElementById('app-popover'); window.__menuChild = document.getElementById('app-submenu');
        window.__look.data.members.find(member => member.id === 1).preview = window.__look.data.handoffGroupSample.answer;
        window.__look.emit({ type: "MembersChanged" });
        for (let i = 0; i < 20; i++) window.__look.emit({ type: "WorkerChanged", task_id: 42, state: "running", running: true });
        document.dispatchEvent(new Event('scroll'));
      });
      await new Promise(resolve => setTimeout(resolve, 700));
      const stable = await page.evaluate(before => {
        const child = document.getElementById('app-submenu');
        return child === window.__menuChild && document.getElementById('app-popover') === window.__menuParent &&
          ['app-popover', 'app-submenu'].every((id, index) => {
            const el = document.getElementById(id); return el.offsetLeft === before[index].x && el.offsetTop === before[index].y;
          });
      }, before);
      if (!stable) throw new Error("Work redraw moved or closed a menu");
      break;
    }
    case "menu-settings-redraw": {
      const before = await page.$eval('#app-popover', el => ({ x: el.offsetLeft, y: el.offsetTop }));
      await page.evaluate(() => {
        window.__menuSettingAnchor = document.querySelector('.sel[data-k="retention"]');
        window.__look.data.settings.history_retention_days = 7;
        window.__look.emit({ type: "SettingsChanged" });
      });
      await page.waitForFunction(() => document.querySelector('.sel[data-k="retention"]') !== window.__menuSettingAnchor &&
        document.querySelector('#app-popover [data-value="7"][aria-checked="true"]'));
      const stable = await page.$eval('#app-popover', (el, at) => el.offsetLeft === at.x && el.offsetTop === at.y, before);
      if (!stable) throw new Error("Settings redraw moved its open menu");
      break;
    }
    case "menu-diagonal": {
      const boxes = await page.evaluate(() => {
        const row = document.querySelector('#app-popover [data-pick="move"]').getBoundingClientRect(), child = document.querySelector('#app-submenu').getBoundingClientRect();
        return { row: { left: row.left, right: row.right, top: row.top, bottom: row.bottom }, child: { left: child.left, right: child.right, top: child.top, bottom: child.bottom } };
      });
      const start = { x: boxes.row.left + 20, y: (boxes.row.top + boxes.row.bottom) / 2 };
      const end = { x: boxes.child.left + 20, y: boxes.child.bottom - 15 };
      await page.mouse.move(start.x, start.y);
      for (let i = 1; i <= 12; i++) {
        await page.mouse.move(start.x + (end.x - start.x) * i / 12, start.y + (end.y - start.y) * i / 12);
        await new Promise(resolve => setTimeout(resolve, 12));
        if (!await page.$('#app-submenu')) throw new Error('A diagonal trip closed the submenu');
      }
      break;
    }
    case "handoff-arrival": {
      await page.evaluate(() => {
        window.__handoffGroup = document.querySelector('[data-handoff-group]');
        window.__peerChat = document.querySelector('.peer-chat');
        window.__handoffOwner = document.querySelector('.tn[data-id="1"] .me');
        window.__handoffAnswer = document.querySelector('.tn[data-id="1"] .ra');
        const turn = window.__look.data.turns.find(turn => turn.id === 1);
        turn.handoffs.push({ ...turn.handoffs[0], task_id: 850, work_turn_id: 950 });
        for (let i = 0; i < 20; i++) window.__look.emit({ type: "WorkerChanged", task_id: 850, state: "running", running: true });
      });
      await page.waitForFunction(() => document.querySelector('[data-peer-keys~="850"]') && (!window.__peerChat || document.querySelector('.peer-chat [data-peer-key="850"]')), { timeout: 5000 });
      break;
    }
    case "reload":
      await page.reload({waitUntil:"networkidle0",timeout:20000});
      await page.waitForSelector('.page-agent:not([hidden]) .conversation-trigger',{visible:true,timeout:10000});
      break;
    case "saved-file": {
      // The file a report was saved as (report_save), opened as a browser opens it: on its own, with nothing of the app.
      // The scene is marked `file`: the boundary's errors are read here, before the app's page is gone.
      const { html, errors } = await page.evaluate(() => ({ html: window.__look.calls.findLast(call => call.command === "report_save")?.html ?? null, errors: window.__look.errors }));
      if (errors.length) throw new Error(`Before the file: ${errors.join("; ")}`);
      if (!html) throw new Error("Nothing was saved as a file");
      if (evidenceDirectory) await writeFile(`${evidenceDirectory}/saved-report.html`, html);
      // A blank page, not a data: address: a top frame may not go to one, so the file's own contents links would not move.
      await page.goto("about:blank", { timeout: 20000 });
      await page.setContent(html, { waitUntil: "load", timeout: 20000 });
      break;
    }
    case 'polish-caption': {
      const dialog = await page.$('.mb-dialog') ?? await page.$('.modal-scrim:not([hidden]) .modal');
      const before = await page.evaluate(() => window.__look.calls.length);
      for (const action of ['minimize', 'maximize', 'close']) {
        const selector = `[data-window-action="${action}"]`;
        if (!await page.$eval(selector, el => { const r=el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)); })) throw new Error('caption is covered');
        await click(selector);
      }
      // The caption's own strip (index.html) stands above every dialog. The sidebar's top row is a second drag area, which a modal dialog rightly covers.
      if (!await page.$eval('.window-chrome [data-window-drag]', el => { const r=el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)); })) throw new Error('caption drag area is covered');
      await click('.window-chrome [data-window-drag]');
      await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
      const result = await page.evaluate(before => {
        const calls = window.__look.calls.slice(before).map(c=>c.command);
        const once = method => calls.filter(c=>c===`plugin:window|${method}`).length===1;
        window.__polishCaption = ['minimize','toggle_maximize','close','start_dragging'].every(once);
        return window.__polishCaption;
      }, before);
      if (!result || !await dialog.evaluate(el=>el.isConnected && !el.closest('[hidden]'))) throw new Error('caption action was intercepted or dismissed the dialog');
      await page.mouse.click(4, 100);
      await page.waitForFunction(el => !el.isConnected || !!el.closest('[hidden]'), {timeout:2000}, dialog);
      await dialog.dispose();
      if (step.kind === 'settings') await perform(page, { action: 'account-menu', item: 'settings' }, evidenceDirectory);
      else if (step.kind === 'member') { await perform(page, {action:'open-details'}, evidenceDirectory); await click('.mb-det [data-det="routine-open"]'); }
      else { await click('[data-room-menu]'); await click('[data-pick="delete"]'); }
      await page.evaluate(() => { window.__polishCaptionOutside = true; });
      break;
    }
    case 'polish-search': {
      const bar = '.ra-find:not([hidden])';
      const value = () => page.$eval(`${bar} .ra-find-count`, el=>el.textContent);
      const expectCount = async expected => {
        await page.waitForFunction(expected => [...document.querySelectorAll('.ra-find:not([hidden]) .ra-find-count')].some(el=>el.textContent===expected), {timeout:6000}, expected);
      };
      await expectCount(`${step.total}/${step.total}`);
      const field = await visible(`${bar} .ra-find-input`);
      const geometry = () => page.$$eval(`${bar} button`, buttons=>buttons.map(el=>{const b=el.getBoundingClientRect();return [b.x,b.y,b.width,b.height];}));
      const before = await geometry();
      await field.focus(); await page.keyboard.press('Enter'); await expectCount(`1/${step.total}`);
      await page.keyboard.down('Shift'); await page.keyboard.press('Enter'); await page.keyboard.up('Shift'); await expectCount(`${step.total}/${step.total}`);
      await click(`${bar} [data-find="previous"]`); await expectCount(`${step.total-1}/${step.total}`);
      await click(`${bar} [data-find="next"]`); await expectCount(`${step.total}/${step.total}`);
      const offset = () => page.evaluate(() => {
        const mark=document.querySelector('mark.is-current'); return mark?.closest('.ra-scroll, .au-room-scroll')?.scrollTop;
      });
      const top = await offset();
      await field.focus(); const selectAll = await primaryKey(page); await page.keyboard.down(selectAll); await page.keyboard.press('a'); await page.keyboard.up(selectAll); await page.keyboard.type('needl');
      await expectCount(`${step.total}/${step.total}`);
      if (await offset() !== top) throw new Error('typing moved the conversation');
      await page.keyboard.down(selectAll); await page.keyboard.press('a'); await page.keyboard.up(selectAll); await page.keyboard.type('absent-word');
      await page.waitForFunction(() => !document.querySelector('mark[data-find-match]') && [...document.querySelectorAll('.ra-find:not([hidden]) .ra-find-count')].some(el=>el.textContent && !el.textContent.includes('/') && !el.textContent.includes('…')), {timeout:6000});
      if (!await page.$eval(`${bar} .ra-find-count`, el=>el.scrollWidth<=el.clientWidth+1)) throw new Error('no-match words are clipped');
      const after = await geometry();
      if (JSON.stringify(before)!==JSON.stringify(after)) throw new Error('search controls moved as the count changed');
      await page.keyboard.press('Escape');
      if (await page.evaluate(() => !!document.querySelector('.ra-find:not([hidden])') || !!document.querySelector('mark[data-find-match]'))) throw new Error('Escape left search highlights');
      // The bar has no button in the top row: Ctrl+F (⌘F) opens it.
      const findKey = async () => { const primary = await primaryKey(page); await page.keyboard.down(primary); try { await page.keyboard.press('f'); } finally { await page.keyboard.up(primary); } };
      await findKey();
      await field.focus(); await page.keyboard.type('needle'); await expectCount(`${step.total}/${step.total}`);
      const anchor = await page.evaluateHandle(() => document.querySelector('mark.is-current').closest('.chat-message'));
      const closeTop = await anchor.evaluate(el=>el.getBoundingClientRect().top);
      await click(`${bar} [data-find="close"]`);
      const closedTop = await anchor.evaluate(el=>el.getBoundingClientRect().top); await anchor.dispose();
      if (Math.abs(closeTop-closedTop)>1 || await page.$('mark[data-find-match]')) throw new Error('closing changed the location or left highlights');
      await findKey();
      await field.focus(); await page.keyboard.type('needle'); await expectCount(`${step.total}/${step.total}`);
      await field.dispose();
      await page.evaluate(total=>{window.__polishSearch={total,wrap:true,stable:true,noMatch:true,closedInPlace:true};},step.total);
      if (await value()!==`${step.total}/${step.total}`) throw new Error('newest word was not restored');
      break;
    }
    case "viewport": {
      // `scale` emulates another pixel ratio (0 keeps the browser's own); `physical`: the window moved to a screen of another scale
      // keeps its device pixels, so its CSS size changes with the ratio.
      const { width, height, deviceScaleFactor = 1 } = page.viewport(), ratio = await page.evaluate(() => devicePixelRatio);
      const scale = step.scale ?? deviceScaleFactor, keep = step.physical && step.scale ? ratio / step.scale : 1;
      await page.setViewport({ width: step.width ?? Math.round(width * keep), height: step.height ?? Math.round(height * keep), deviceScaleFactor: scale });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      break;
    }
    case "window-control": {
      const selector = `[data-window-action="${step.control}"]`;
      if (step.restore) {
        await click(selector);
        await page.waitForSelector(`${selector}[aria-pressed="true"]`);
      }
      await page.mouse.move(0, 100);
      const element = await visible(selector);
      const measure = () => element.evaluate(button => {
        const box = button.getBoundingClientRect(), style = getComputedStyle(button);
        const glyph = [...button.querySelectorAll('svg')].find(svg => getComputedStyle(svg).display !== 'none').getBoundingClientRect();
        const strip = button.parentElement.getBoundingClientRect();
        const color = token => { const probe = document.createElement('span'); probe.style.color = `var(${token})`; button.append(probe); const value = getComputedStyle(probe).color; probe.remove(); return value; };
        return { background: style.backgroundColor, color: style.color, radius: parseFloat(style.borderRadius),
          x: glyph.x + glyph.width / 2, y: glyph.y + glyph.height / 2,
          centerX: box.x + box.width / 2, centerY: box.y + box.height / 2,
          marginTop: box.top - strip.top, marginBottom: strip.bottom - box.bottom,
          hover: color('--hover'), pressed: color('--pressed'), close: color('--close'), onClose: color('--on-close'),
          title: button.title, label: button.getAttribute('aria-label') };
      });
      const rest = await measure();
      await element.hover();
      await new Promise(resolve => setTimeout(resolve, 160));
      const hovered = await measure();
      // The caption buttons are Windows cells: the token surface fills the square cell (R-UI-16).
      if (hovered.background !== (step.control === 'close' ? hovered.close : hovered.hover) || hovered.radius !== 0) throw new Error('Caption hover needs its token surface on a square cell');
      if (Math.abs(hovered.centerX - hovered.x) > .5 || Math.abs(hovered.centerY - hovered.y) > .5 || Math.abs(rest.x - hovered.x) > .5 || Math.abs(rest.y - hovered.y) > .5) throw new Error('Caption glyph moved or is not centered');
      if (hovered.marginTop > .5 || hovered.marginBottom > .5) throw new Error("A caption cell fills the strip from top to bottom, like a native Windows caption cell");
      if (!hovered.label || hovered.title !== hovered.label) throw new Error('Caption tooltip and accessible label must remain');
      if (step.control === 'close') {
        const rgb = value => value.match(/[\d.]+/g).slice(0, 3).map(Number).map(c => c / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
        const luminance = value => rgb(value).reduce((sum, c, i) => sum + c * [.2126, .7152, .0722][i], 0);
        const a = luminance(hovered.background), b = luminance(hovered.color);
        if ((Math.max(a, b) + .05) / (Math.min(a, b) + .05) < 4.5 || hovered.color !== hovered.onClose) throw new Error('Close glyph must contrast with its error surface');
      }
      if (step.hoverOnly) {
        if (!await page.evaluate(() => document.documentElement.dataset.windowModal === 'true' && !!document.querySelector('.modal-scrim:not([hidden])'))) throw new Error('Caption hover must preserve the open settings modal');
        await element.dispose();
        return { check: "window-control", control: step.control, hovered, modal: true };
      }
      // Release away from the caption so this assertion never minimizes or closes the page.
      await page.mouse.down();
      let pressed;
      try { await new Promise(resolve => setTimeout(resolve, 160)); pressed = await measure(); }
      finally { await page.mouse.move(0, 100); await page.mouse.up(); }
      if (pressed.background !== (step.control === 'close' ? pressed.close : pressed.pressed)) throw new Error('Caption press needs the pressed token');
      // A ring is drawn only in a window that has the system's focus, and the browser window of a look run may not have
      // it (another window was in front, or Tab left the page from its last control): one capture in fifteen failed here
      // with the control focused and no ring. The page is told it has the focus for as long as the ring is read.
      const client = await page.createCDPSession();
      let focus;
      try {
        await client.send('Emulation.setFocusEmulationEnabled', { enabled: true });
        await page.keyboard.press('Tab'); await element.focus();
        focus = await element.evaluate(button => { const style = getComputedStyle(button); return { style: style.outlineStyle, width: parseFloat(style.outlineWidth),
          keys: document.documentElement.hasAttribute('data-keys'), active: document.activeElement === button, visible: button.matches(':focus-visible'), window: document.hasFocus() }; });
      } finally { await client.send('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {}); await client.detach().catch(() => {}); }
      if (focus.style === 'none' || focus.width < 2) throw new Error(`Caption keyboard focus needs a visible ring: ${JSON.stringify(focus)}`);
      await element.evaluate(button => button.blur());
      await element.hover(); await new Promise(resolve => setTimeout(resolve, 160));
      await element.dispose();
      return { check: "window-control", control: step.control, restore: !!step.restore, hovered, pressed, focus };
    }
    case "frame-wait":
    case "frame-click": {
      // A page in the conversation runs in its own origin, so reaching it needs the frame, and a press must be a real one.
      const frame = await waitForPageFrame(page);
      const element = await frame.waitForSelector(step.selector, { visible: true, timeout: 10000 });
      if (step.action === "frame-click") {
        await pressInFrame(page, element);
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      await element.dispose();
      break;
    }
    // The page's own scroll, which the app cannot read (its frame is another origin): the wheel over it, then what it shows. A report
    // open in the same place (`.rp-scroll`) is turned by the same wheel.
    case "frame-scroll": {
      // The middle of the page's window (an HTML page scrolls in its own frame, R-PAGE-10) or of the report's area, which scrolls as a whole.
      const at = await page.evaluate(() => { const box = (document.querySelector(".pgv-frame-box") ?? document.querySelector(".pgv:not([hidden]) .rp-scroll"))?.getBoundingClientRect(); return box && { x: box.x + box.width / 2, y: box.y + Math.min(box.height, innerHeight - box.y) / 2 }; });
      if (!at) throw new Error("No page in the conversation's place to scroll");
      await page.mouse.move(at.x, at.y);
      await page.mouse.wheel({ deltaY: step.deltaY });
      await new Promise(resolve => setTimeout(resolve, 500));
      break;
    }
    // What the frame itself shows, which the app cannot read: a check of checks.mjs `checkFrame` runs inside it (a page's own style, R-PAGE-06).
    case "frame-check": return (await waitForPageFrame(page)).evaluate(checkFrame, step.name);
    // What the screen shows around a page's content (R-PAGE-10, R-PAGE-11): no band of the window's own colour above it (`where: "top"`) or below it
    // (`"end"`, the page read to its end), the page's window ending above the composer's row, and the page's colour in that row down to the window's foot.
    case "page-band": return pageBand(page, await waitForPageFrame(page), step.where, checkFrame, step.side);
    // Nothing the page offers to press stands under the header's buttons or the composer's row (R-PAGE-16), read in the frame against their places.
    case "page-covered": return pageCovered(page, await waitForPageFrame(page), step.where, checkFrame);
    case "frame-expect": {
      const deadline = Date.now() + 8000;
      for (;;) {
        const frames = page.frames().filter(item => item !== page.mainFrame() && item.url().startsWith("data:text/html"));
        // The page scrolls in its own window (R-PAGE-10): where it is read is how far the page has scrolled in its frame.
        const seen = frames.length === 1 ? await frames[0].evaluate(() => ({ text: document.body.innerText, y: Math.round(scrollY), room: Math.max(0, document.documentElement.scrollHeight - innerHeight) })).catch(() => null) : null;
        // A page that fits its place cannot be read lower down: it is asked to be only as far down as it can be (a pixel short is the rounding of a fraction).
        const least = seen && step.scrollAtLeast !== undefined ? Math.min(step.scrollAtLeast, seen.room) : 0;
        const problem = !seen ? `${frames.length} page frames, not one` : step.text && !seen.text.includes(step.text) ? `the page does not show 「${step.text}」` : seen.y < least - 1 ? `the page is at ${seen.y}, not at ${least} or lower down` : "";
        if (!problem) return { action: "frame-expect", scrolled: seen.y };
        if (Date.now() > deadline) throw new Error(`frame-expect: ${problem}`);
        await new Promise(resolve => setTimeout(resolve, 150));
      }
    }
    case "press-feedback": {
      const evidence = [];
      for (const target of step.selectors) {
        const selector = typeof target === 'string' ? target : target.selector;
        const element = await visible(selector);
        try {
          const snapshot = () => element.evaluate(button => {
            const box = button.getBoundingClientRect();
            // A control may answer on a drawn pseudo-element (a pill's ::before surface), which the owner sees as the control's own colour.
            const colorsOf = (node, pseudo) => { const style = getComputedStyle(node, pseudo); return [style.color, style.backgroundColor, style.borderColor, style.opacity]; };
            return { active: button.matches(':active'), bounds: [box.x, box.y, box.width, box.height], colors: [button.parentElement, button, ...button.querySelectorAll('*')].flatMap(node =>
              [colorsOf(node), ...['::before', '::after'].filter(pseudo => !['none', 'normal'].includes(getComputedStyle(node, pseudo).content)).map(pseudo => colorsOf(node, pseudo))]) };
          });
          await element.hover();
          await new Promise(resolve => setTimeout(resolve, 180));
          if (typeof target !== 'string') {
            const box = await element.boundingBox();
            await page.mouse.move(box.x + box.width * target.x, box.y + box.height * target.y);
            await new Promise(resolve => setTimeout(resolve, 180));
          }
          const hovered = await snapshot();
          await page.mouse.down();
          let pressed;
          try { await new Promise(resolve => setTimeout(resolve, 180)); pressed = await snapshot(); }
          finally { await page.mouse.move(0, 100); await page.mouse.up(); }
          if (!pressed.active) throw new Error(`Press did not reach control: ${selector}`);
          if (JSON.stringify(hovered.colors) === JSON.stringify(pressed.colors)) throw new Error(`Press has no color feedback: ${selector}`);
          if (hovered.bounds.some((value, index) => Math.abs(value - pressed.bounds[index]) > 1)) throw new Error(`Pressed control moved: ${selector}`);
          evidence.push({ selector, hovered, pressed });
        } finally { await element.dispose(); }
      }
      return { check: "press-feedback", evidence };
    }
    // A slime of the guide pressed with the real mouse: its surface is pushed down while the button is held and springs back when it
    // is let go (slime.css, the sidebar's own squish), and the press reaches it (nothing lies over it). With `still` the window
    // asks for reduced motion and the slime stays as it was. The page stays on the step it was on.
    case "slime-press": {
      const evidence = [];
      const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
      if (step.still) await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
      try {
        for (const selector of step.selectors) {
          const element = await visible(selector);
          try {
            const box = await element.boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
            const read = () => element.evaluate((node, x, y) => {
              const surface = node.matches(".slime-surface") ? node : node.querySelector(".slime-surface");
              const style = getComputedStyle(surface), at = document.elementFromPoint(x, y);
              const [wide, high = wide] = style.scale.split(" ").map(value => (value === "none" ? 1 : Number(value)));
              return { wide, high, step: document.querySelector("#ob")?.dataset.step, reached: !!at && (node === at || node.contains(at)), surface: surface.hasAttribute("data-slime-still") };
            }, x, y);
            await page.mouse.move(x, y);
            await sleep(120);
            const rest = await read();
            await page.mouse.down();
            let pressed;
            try { await sleep(260); pressed = await read(); } finally { await page.mouse.up(); }
            await sleep(900);
            const after = await read();
            if (!pressed.reached) throw new Error(`The press does not reach the slime: ${selector}`);
            if (step.still) {
              if (Math.abs(pressed.wide - rest.wide) > 0.01 || Math.abs(pressed.high - rest.high) > 0.01) throw new Error(`A slime squishes under reduced motion: ${selector} ${JSON.stringify(pressed)}`);
            } else {
              if (Math.abs(rest.wide - 1) > 0.01 || Math.abs(rest.high - 1) > 0.01) throw new Error(`A slime is not at rest before the press: ${selector} ${JSON.stringify(rest)}`);
              if (!(pressed.wide > 1.08 && pressed.high < 0.88)) throw new Error(`A slime does not squish under the press: ${selector} ${JSON.stringify(pressed)}`);
              if (Math.abs(after.wide - 1) > 0.01 || Math.abs(after.high - 1) > 0.01) throw new Error(`A slime does not spring back after the press: ${selector} ${JSON.stringify(after)}`);
            }
            if (!step.picks && after.step !== rest.step) throw new Error(`A press on a slime moved the guide from ${rest.step} to ${after.step}: ${selector}`);
            evidence.push({ selector, rest, pressed, after });
          } finally { await element.dispose(); }
        }
      } finally {
        if (step.still) await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
      }
      return { check: "slime-press", evidence };
    }
    // Waits until nothing that has an end is still moving (a row coming in, a dialog growing), so that what follows is the page at rest.
    case "wait-still": {
      await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== "running" || animation.effect?.getComputedTiming().iterations === Infinity), { timeout: 6000 });
      break;
    }
    case "composer-measure-start": {
      await page.evaluate(() => {
        const tasks=[];
        const observer=new PerformanceObserver(list=>tasks.push(...list.getEntries().map(entry=>({start:entry.startTime,duration:entry.duration}))));
        observer.observe({type:"longtask"});
        window.__composerMeasure={tasks,observer,start:performance.now(),writes:0};
        const original=Storage.prototype.setItem;
        Storage.prototype.setItem=function(key,value){if(key==="raphael.composer.drafts")window.__composerMeasure.writes++;return original.call(this,key,value);};
      });
      break;
    }
    case "composer-restore-long": {
      const draft = await page.evaluate(() => {
        const conversation=window.__look.data.conversations.find(item=>item.member_id===0&&item.kind!=="quick"&&item.is_default);
        return JSON.stringify({[`member:0:${conversation.id}`]:{text:"@Notion https://example.test/sample ".repeat(6000)}});
      });
      await page.evaluateOnNewDocument(value=>localStorage.setItem("raphael.composer.drafts",value),draft);
      break;
    }
    case "composer-measure-end": {
      await new Promise(resolve=>setTimeout(resolve,450));
      const evidence=await page.evaluate(({selector,longDraft})=>{
        const measure=window.__composerMeasure;
        measure.tasks.push(...measure.observer.takeRecords().map(entry=>({start:entry.startTime,duration:entry.duration})));measure.observer.disconnect();
        const input=document.querySelector(selector),chips=input.closest('.composer').querySelectorAll('.cmp-chip');
        const tasks=measure.tasks.filter(task=>task.start>=measure.start);
        if(tasks.some(task=>task.duration>100))throw new Error(`Composer long task exceeded 100ms: ${JSON.stringify(tasks)}`);
        if(longDraft ? input.value.length<100000 : input.value.length!==0||chips.length!==1)throw new Error('Composer text/chip result differs');
        return {check:'composer-performance',longTasks:tasks,writes:measure.writes,characters:input.value.length,chips:chips.length};
      },step);
      return evidence;
    }
    case "main-event": {
      // Replay only the existing native event boundary; navigation and cards remain real.
      await page.evaluate(event => window.__look.emit(event), step.event);
      break;
    }
    case "overlay-event": {
      await page.evaluate(event => window.__look.overlayChannel.onmessage(event), step.event);
      break;
    }
    case "dictation-paste": {
      await page.focus(step.selector);
      await page.keyboard.type(step.text);
      // Only the existing native event boundary is synthetic; the composer is real.
      await page.evaluate(text => window.__look.emit({ type: "DictationPasted", text }), step.text);
      break;
    }
    case "calendar-tools": {
      if (await page.evaluate(() => document.querySelector('[data-au="tools"]').getBoundingClientRect().width > 0)) await click('[data-au="tools"]');
      break;
    }
    case "calendar-date": {
      // The rail's month where it stands; at a narrow width it is in the drawer, which a date closes again.
      if (await page.evaluate(() => document.querySelector('[data-au="tools"]').getBoundingClientRect().width > 0)) await click('[data-au="tools"]');
      await click(`[data-mini-date="${step.date}"]`);
      break;
    }
    case "account-menu": {
      // The owner's face at the sidebar's foot opens the account menu (R-SIDE-01); `item` then presses one of its rows. The face is the
      // same button in the list and on the rail.
      await click('#nav .sidebar-account');
      await visible('#app-popover.account-menu');
      if (step.item) {
        await click(`#app-popover.account-menu [data-account="${step.item}"]`);
        // The pressed row is gone with the menu, but the pointer stays where it was: on a 720 window that is over the composer's
        // permission button, which then wore its hover fill in every capture after (and the judge read it as a fill at rest).
        // The pointer leaves for the middle of the window's top edge, above the header, over nothing that wears a hover.
        const viewport = page.viewport();
        await page.mouse.move(Math.round((viewport?.width ?? 1120) / 2), 1);
      }
      break;
    }
    case "member-column": {
      if (step.collapsed) throw new Error("Icon strips were removed; use the sidebar scenes");
      // The list is always on screen: the rail of faces on a narrow window, the full list from 860 px.
      break;
    }
    case "settle-motion":
      await settleMotion(page);
      break;
    case "freeze-motion":
      // Every animation held `at` ms in, also on elements drawn again later, so a moving frame is the same each run.
      await page.addStyleTag({ content: `*, *::before, *::after { animation-delay: -${Number(step.at)}ms !important; animation-play-state: paused !important; }` });
      break;
    case "slime-board": {
      await page.evaluate(`globalThis.__lookPaintedSlime = ${paintedSlime}`);
      return await page.evaluate(slimeBoard, step.rows, step.columns, step.centered);
    }
    case "slime-parts": return await page.evaluate(slimeParts);
    case "slime-sharp": {
      const revision = process.env.LOOK_SLIME_BASELINE;
      return await slimeSharp(page, undefined, evidenceDirectory && `${evidenceDirectory}/sharp-${revision ?? "current"}-${await page.evaluate(() => document.documentElement.dataset.theme)}-${page.viewport().width}`, revision);
    }
    case "slime-pointer": return await slimePointer(page, step.selector);
    // The composer's idle emblem as the screen shows it, at the run's pixel ratio, kept beside the run, and compared pixel for
    // pixel with its own bitmap laid on the composer's ground: any resampling on the way to the screen shows as a difference (R-UI-161).
    case "emblem-picture": {
      // The screen is read two device pixels wider on every side and the bitmap laid at each whole-pixel offset in it: a paint
      // snapped to the pixel grid matches at one offset, a resampled one at none. The whole viewport is read: a clip is rounded
      // to whole CSS pixels (puppeteer), which at 125% starts the capture a fraction of a device pixel in and resamples the
      // capture itself.
      const MARGIN = 2;
      const place = await page.evaluate(margin => {
        const img = [...document.querySelectorAll('.composer .cmp-voice .av > img')].find(element => element.checkVisibility()), rect = img.getBoundingClientRect(), ratio = devicePixelRatio;
        // Under a panel's scrim (a window under 1120 px) the screen shows the emblem dimmed: nothing to compare.
        const covered = !img.closest('.cmp-voice').contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
        return { covered, device: [rect.left * ratio, rect.top * ratio], from: [Math.round(rect.left * ratio) - margin, Math.round(rect.top * ratio) - margin], ground: getComputedStyle(img.closest('.composer')).backgroundColor };
      }, MARGIN);
      if (place.covered) return { check: "emblem-picture", covered: true };
      const shot = Buffer.from(await page.screenshot({ type: "png", captureBeyondViewport: false })).toString("base64");
      const comparison = await page.evaluate(async (shot, ground, margin, from) => {
        const img = [...document.querySelectorAll('.composer .cmp-voice .av > img')].find(element => element.checkVisibility());
        const read = async source => { const image = new Image(); image.src = source; await image.decode(); return image; };
        const [screen, bitmap] = await Promise.all([read(`data:image/png;base64,${shot}`), read(img.currentSrc)]);
        const pixels = (draw, width, height) => { const canvas = new OffscreenCanvas(width, height), context = canvas.getContext("2d", { willReadFrequently: true }); draw(context); return context.getImageData(0, 0, width, height).data; };
        const width = bitmap.naturalWidth, height = bitmap.naturalHeight, outer = width + 2 * margin;
        const seen = pixels(context => context.drawImage(screen, -from[0], -from[1]), outer, height + 2 * margin);
        const own = pixels(context => { context.fillStyle = ground; context.fillRect(0, 0, width, height); context.drawImage(bitmap, 0, 0); }, width, height);
        let best = null;
        for (let dy = 0; dy <= 2 * margin; dy++) for (let dx = 0; dx <= 2 * margin; dx++) {
          let worst = 0, off = 0, total = 0;
          for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4, j = ((y + dy) * outer + x + dx) * 4;
            const gap = Math.max(Math.abs(seen[j] - own[i]), Math.abs(seen[j + 1] - own[i + 1]), Math.abs(seen[j + 2] - own[i + 2]));
            worst = Math.max(worst, gap); total += gap; if (gap > 16) off++;
          }
          if (!best || total < best.total) best = { offset: [dx - margin, dy - margin], worst, total, off };
        }
        return { bitmap: [width, height], offset: best.offset, worst: best.worst, mean: Math.round(best.total / (width * height) * 100) / 100, off: best.off };
      }, shot, place.ground, MARGIN, place.from);
      const { width } = page.viewport(), { theme, ratio } = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, ratio: devicePixelRatio }));
      const file = `emblem-${theme}-${width}-x${ratio}.png`;
      // The emblem's own pixels as the screen showed them, where they matched best: the picture to look at, enlarged, for sharpness.
      if (evidenceDirectory) {
        const crop = await page.evaluate(async (shot, offset, margin, size, from) => {
          const image = new Image(); image.src = `data:image/png;base64,${shot}`; await image.decode();
          const canvas = document.createElement("canvas"); canvas.width = size[0]; canvas.height = size[1];
          canvas.getContext("2d").drawImage(image, -(from[0] + offset[0] + margin), -(from[1] + offset[1] + margin));
          return canvas.toDataURL("image/png").split(",")[1];
        }, shot, comparison.offset, MARGIN, comparison.bitmap, place.from);
        await writeFile(`${evidenceDirectory}/${file}`, Buffer.from(crop, "base64"));
      }
      const result = { check: "emblem-picture", file, ratio, device: place.device.map(value => Math.round(value * 1000) / 1000), ...comparison };
      // A resampled picture differs by about ten on average; one painted pixel for pixel by a hundredth.
      if (comparison.mean > 1 || comparison.off > comparison.bitmap[0] * comparison.bitmap[1] / 100) throw Object.assign(new Error(`The emblem on the screen is not its own bitmap: something resampled it (R-UI-161): ${JSON.stringify(result)}`), { assertion: result });
      return result;
    }
    case "idle-cost": return await idleCost(page, step.seconds, step.revision);
    case "motion-cost": return await motionCost(page,step.revision);
    case "motion-details": return await motionDetails(page);
    case "motion-audit": {
      const result = {check:'motion-audit',...await page.evaluate(animationAudit)};
      if(result.failures.length) throw Object.assign(new Error(`Non-compositable endless motion: ${JSON.stringify(result)}`),{assertion:result});
      return result;
    }
    // Slimes move in two places only (R-SLIME-01): the member list's rows and the thinking line; everywhere else they are pictures.
    case "slime-places": {
      const result = await page.evaluate(slimePlaces), problems = placesProblems(result, step.expect);
      if (problems.length) throw Object.assign(new Error(`Slimes move in the wrong places: ${problems.join("; ")} | ${JSON.stringify(result)}`), { assertion: result });
      return { check: "slime-places", ...result };
    }
    case "event-storm": return await eventStorm(page, step);
    case "open-cost": return await openCost(page, step);
    case "startup-order": return await startupOrder(page, step);
    // The composer's voice button pressed and held, as the owner starts speaking to Raphael.
    case "press-voice":
      await page.evaluate(() => { const button = document.querySelector(".page-agent:not([hidden]) .composer .cmp-voice"); button?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1 })); });
      await new Promise(resolve => setTimeout(resolve, 200));
      return { action: "press-voice" };
    // The core's events, as the window hears them (a recording that started, its loudness).
    case "emit":
      await page.evaluate(events => { for (const event of events) window.__look.emit(event); }, step.events);
      await new Promise(resolve => setTimeout(resolve, step.wait ?? 300));
      return { action: "emit", events: step.events.map(event => event.type) };
    // What the core does on its own while the scene waits, as the mock names it (`window.__look[name]`): a member changes
    // a page (`updatePage(id)`), or says its reply to a message written under an open page (`answerPageAsk(text)`).
    case "look-call":
      await page.evaluate(({ name, args }) => { window.__look[name](...args); }, { name: step.name, args: step.args ?? [] });
      await new Promise(resolve => setTimeout(resolve, step.wait ?? 500));
      return { action: "look-call", name: step.name };
    // The mouse's side button (back or forward), pressed and let go as a mouse does, over the window's top bar where
    // nothing is a control: the step comes from the window's own history (nav-input.ts), never from the browser's.
    case "side-button": {
      const at = await page.evaluate(() => ({ x: Math.round(window.innerWidth / 2), y: 6 }));
      await page.mouse.move(at.x, at.y);
      await page.mouse.down({ button: step.button });
      await page.mouse.up({ button: step.button });
      await new Promise(resolve => setTimeout(resolve, step.wait ?? 450));
      return { action: "side-button", button: step.button };
    }
    // The models of the CLI held back by the mock (`codexLate`) arrive now.
    case "codex-arrives": await page.evaluate(() => { window.__look.codexArrives(); }); break;
    // The sign-in console of a CLI ended (cli-signin.ts): `done`, or `stopped` as when its window was closed first.
    case "cli-signin-ends": await page.evaluate((id, outcome) => { window.__look.cliSigninEnds(id, outcome); }, step.cli, step.outcome); break;
    // From now on the roster answers after `ms` (the mock's rosterDelay): the thread is asked for first and the roster comes late.
    case "late-roster": await page.evaluate(ms => { window.__look.rosterDelay = ms; }, step.ms); break;
    case "send-probe": return await sendProbe(page, step);
    case "typing-probe": return await typingProbe(page);
    case "drag-probe": return await dragProbe(page, step, evidenceDirectory);
    case "resize-probe": return await resizeProbe(page, step, evidenceDirectory);
    case "follow-probe": return await followProbe(page, step);
    case "advance-time":
      // Advance the shared fixed clock, then let production timers observe it.
      await page.evaluate(ms => { window.__look.now = Date.now() + ms; }, step.ms);
      await new Promise(resolve => setTimeout(resolve, 100));
      break;
    case "icon-interactions": {
      const element = await visible(step.selector);
      const state = () => element.evaluate(button => {
        const style = getComputedStyle(button), color = document.createElement("span").style;
        color.color = style.getPropertyValue("--accent-icon");
        return { background: style.backgroundColor, color: style.color, accent: color.color, outline: style.outlineStyle, outlineWidth: style.outlineWidth };
      });
      try {
        await element.hover();
        await new Promise(resolve => setTimeout(resolve, 200));
        const hover = await state();
        await page.mouse.down();
        let active;
        try {
          await new Promise(resolve => setTimeout(resolve, 200));
          active = await state();
        } finally { await page.mouse.move(0, 0); await page.mouse.up(); }
        if ([hover, active].some(value => value.background !== "rgba(0, 0, 0, 0)")) throw new Error("Icon hover/active must remain transparent");
        // R-UI-88: a press changes colour from the hover, without a surface (R-UI-16).
        if (active.color === hover.color) throw new Error("A pressed icon must change colour from its hover");
        await page.keyboard.press("Tab");
        await element.focus();
        const focus = await state();
        if (focus.outline === "none" || parseFloat(focus.outlineWidth) < 2) throw new Error("Keyboard icon focus needs a visible ring");
        return { check: "icon-interactions", hover, active, focus };
      } finally { await element.dispose(); }
    }
    case "open-details":
      await visible(".conversation-trigger");
      // Exercise the title from a closed state at every width, including the default wide panel.
      if (await page.$('.conversation-trigger[aria-expanded="true"]')) await click('.mb-det [data-det="close"]');
      await click(".conversation-trigger");
      await visible('.mb-det:not([hidden])');
      break;
    case "open-computer":
      // The panel as the owner left it, or opened on the third tab if it was closed (a window too narrow to keep it open).
      await visible(".conversation-trigger");
      if (!await page.$('.conversation-trigger[aria-expanded="true"]')) await click(".conversation-trigger");
      await visible('.mb-det:not([hidden])');
      // Pressing the tab of the page already shown would show it again, which is not what an owner who stayed does.
      if (!await page.$('.mb-tabs [data-tab="computer"][aria-selected="true"]')) await click('.mb-tabs [data-tab="computer"]');
      break;
    case "close-details-if-open":
      // The settings page closes a panel that would cover it (a narrow window), so only an open one is closed.
      if (await page.$('.mb-det:not([hidden]) [data-det="close"]')) { await click('.mb-det [data-det="close"]'); await page.waitForSelector('.conversation-trigger[aria-expanded="false"]'); }
      break;
    case "close-details": {
      const scrim = await page.$('.mb-det-scrim');
      const box = await scrim?.boundingBox();
      if (box) await page.mouse.click(box.x + 4, box.y + 80);
      else await click('.conversation-trigger');
      await scrim?.dispose();
      break;
    }
    case "check": return page.evaluate(checkRendered, step.name);
    case "slider-stop": {
      // A real press along the track, where the browser puts the thumb's centre for that stop.
      const element = await visible(step.selector);
      const { at, stops } = await element.evaluate((range, level) => {
        const levels = range.dataset.levels.split(",");
        return { at: level === "last" ? levels.findLastIndex(Boolean) : levels.indexOf(level), stops: levels.length };
      }, step.level);
      const box = await element.boundingBox();
      await page.mouse.click(box.x + 8 + (box.width - 16) * (at / (stops - 1)), box.y + box.height / 2);
      await element.dispose();
      break;
    }
    case "click-position": {
      const element = await visible(step.selector);
      try {
        await element.scrollIntoView();
        const box = await element.boundingBox();
        await page.mouse.click(box.x + box.width * step.x, box.y + box.height * step.y);
        const destination = await visible(step.expect);
        // `contains`: the page that opened must be the one of what was pressed (its name stands in it), not just some page.
        const words = step.contains ? await destination.evaluate(node => node.textContent) : "";
        await destination.dispose();
        if (step.contains && !words.includes(step.contains)) throw new Error(`A press on ${step.selector} opened ${JSON.stringify(words.trim())}, not ${JSON.stringify(step.contains)}`);
        return { check: "surface-navigation", selector: step.selector, x: step.x, y: step.y, destination: step.expect };
      } finally { await element.dispose(); }
    }
    // A press that events straddle (the core says something changed between the button going down and coming up): a page that draws
    // itself again from under the press loses it, as the owner's pointer would (a tool call of any member says the connections changed).
    case "press-through": {
      const element = await visible(step.selector);
      try {
        await element.scrollIntoView();
        const box = await element.boundingBox();
        await page.mouse.move(box.x + box.width * step.x, box.y + box.height * step.y);
        await page.mouse.down();
        await page.evaluate(events => { for (const event of events) window.__look.emit(event); }, step.events);
        await new Promise(resolve => setTimeout(resolve, step.wait ?? 500));
        await page.mouse.up();
        const destination = await visible(step.expect);
        const words = step.contains ? await destination.evaluate(node => node.textContent) : "";
        await destination.dispose();
        if (step.contains && !words.includes(step.contains)) throw new Error(`A press on ${step.selector} opened ${JSON.stringify(words.trim())}, not ${JSON.stringify(step.contains)}`);
        return { check: "surface-navigation", selector: step.selector, x: step.x, y: step.y, destination: step.expect };
      } finally { await element.dispose(); }
    }
    case "surface-interactions": {
      const element = await visible(step.selector);
      try {
        await element.scrollIntoView();
        const measure = () => element.evaluate(button => {
          const style = getComputedStyle(button), surface = getComputedStyle(button.parentElement);
          const color = token => { const probe = document.createElement('span'); probe.style.color = `var(${token})`; button.append(probe); const value = getComputedStyle(probe).color; probe.remove(); return value; };
          const visual = [button.parentElement, ...button.parentElement.querySelectorAll('*')].map(node => {
            const box = node.getBoundingClientRect(), css = getComputedStyle(node);
            return [box.x, box.y, box.width, box.height, css.color, node === button.parentElement ? "" : css.borderColor, css.borderWidth, css.boxShadow, css.transform];
          });
          return { background: surface.backgroundColor, border: surface.borderColor, layer: style.backgroundColor, hoverEdge: color('--hover-edge'), outline: style.outlineStyle, width: parseFloat(style.outlineWidth), visual };
        });
        await page.mouse.move(0, 100);
        await new Promise(resolve => setTimeout(resolve, 180));
        const normal = await measure();
        const box = await element.boundingBox();
        await page.mouse.move(box.x + box.width * .98, box.y + box.height * .02);
        await new Promise(resolve => setTimeout(resolve, 180));
        const hovered = await measure();
        await page.evaluate(checkRendered, 'home-hover-content', { normal, hovered });
        await page.mouse.down();
        let pressed;
        try { await new Promise(resolve => setTimeout(resolve, 180)); pressed = await measure(); }
        finally { await page.mouse.move(0, 100); await page.mouse.up(); }
        // R-UI-88: an enabled control changes colour on press without moving; the block's target layer stays transparent.
        if (pressed.background === normal.background || pressed.layer !== 'rgba(0, 0, 0, 0)') throw new Error(`A whole block press changes its surface colour with a transparent target (${step.selector}: ${normal.background} -> ${pressed.background}, target ${pressed.layer})`);
        if (pressed.visual.some((node, index) => node.slice(0, 4).some((value, edge) => Math.abs(value - hovered.visual[index][edge]) > .5))) throw new Error('A whole block press moves nothing inside it');
        await element.focus();
        const pointer = await measure();
        if (pointer.outline !== 'none' && pointer.width > 0) throw new Error('Pointer focus must not show a keyboard ring');
        await page.keyboard.press('Tab'); await element.focus();
        const focus = await measure();
        if (focus.outline === 'none' || focus.width < 2) throw new Error('Whole block keyboard focus needs a visible ring');
        if (step.hoverOnly) { await element.evaluate(button => button.blur()); await element.hover(); }
        return { check: "surface-interactions", selector: step.selector, hovered, pressed, pointer, focus };
      } finally { await element.dispose(); }
    }
    case "stable-click":
    case "click": {
      // A choice in a shared popover (the narrow calendar tools' dates) closes it once made; tabs there stay checked.
      const enabled = step.action === "stable-click" || await page.evaluate(({ selector, selectors }) => [...document.querySelectorAll(selector)].some(node => node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0 && node.matches(selectors) && !node.closest('#nav, .page-home') && !(node.closest('#app-popover') && node.matches('button[aria-pressed]'))), { selector: step.selector, selectors: stableControls });
      if (!enabled) { await click(step.selector); break; }
      const target = await visible(step.selector);
      await target.evaluate(node => node.scrollIntoView({ block: "nearest", inline: "nearest" }));
      await target.dispose();
      const before = await page.evaluate(stableSnapshot, step.selector);
      await click(step.selector);
      for (const action of step.then ?? []) await perform(page, action);
      if (step.ready) await visible(step.ready);
      await new Promise(resolve => setTimeout(resolve, 150));
      await settleMotion(page);
      const after = await page.evaluate(stableSnapshot, step.selector, before.map(item => item.selector));
      try { stableAssertion = assertStableClick(before, after); }
      catch (error) { error.assertion = { check: "stable-click", selector: step.selector, before, after, failed: true }; throw error; }
      break;
    }
    case "upload": {
      const input = await page.$(step.selector);
      if (!input) throw new Error(`No file input: ${step.selector}`);
      try { await input.uploadFile(step.path); } finally { await input.dispose(); }
      break;
    }
    case "clipboard-paste": case "file-drop": {
      if (step.action === "clipboard-paste") await page.focus(step.selector);
      await page.$eval(step.selector, (element, { action, name, image, text, html, hold, mime, size, fill, label }) => {
        // One opaque pixel, a real picture for the composer to show and the look to load. `fill` (and `label`) draw a picture of that
        // colour with its number on it instead, so that pictures in a row can be told apart where it scrolls.
        let picture = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
        if (fill) {
          const canvas = document.createElement("canvas"); canvas.width = 160; canvas.height = 120;
          const ctx = canvas.getContext("2d"); ctx.fillStyle = fill; ctx.fillRect(0, 0, 160, 120);
          if (label) { ctx.fillStyle = "#ffffff"; ctx.font = "bold 56px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(label, 80, 62); }
          picture = canvas.toDataURL("image/png").split(",")[1];
        }
        const bytes = Uint8Array.from(atob(picture), c => c.charCodeAt(0));
        const transfer = new DataTransfer(), file = image ?? name;
        if (file) {
          const input = new File([bytes], file, { type: mime ?? "image/png" });
          // Synthetic oversize metadata exercises pre-read refusals without allocating a gigabyte.
          if (size !== undefined) Object.defineProperty(input, "size", { value: size });
          transfer.items.add(input);
        }
        if (text) transfer.setData("text/plain", text);
        // Rich words, as a page, a document or a message copies them: HTML beside the plain text.
        if (html) transfer.setData("text/html", html);
        if (action === "clipboard-paste") {
          const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer });
          element.dispatchEvent(event);
          // A synthetic paste does nothing by itself: the browser's own default, which writes the words in, is done here when no page code took the paste.
          if (!event.defaultPrevented && text && !file && !html) document.execCommand("insertText", false, text);
          return;
        }
        for (const type of hold ? ["dragenter", "dragover"] : ["dragenter", "dragover", "drop"]) element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
      }, step);
      break;
    }
    case "type": await fill(step.selector, step.text); break;
    // The owner's own keys: each part is typed letter by letter through the real keyboard, or, as `{Shift+Enter}`, `{Tab}`,
    // `{Backspace}`, pressed (with the modifiers named before the last `+`). What the field turns typed words into (a list, a heading,
    // an equation) happens only to keys typed this way, never to a value written into it.
    case "typing": {
      await page.focus(step.selector);
      for (const part of step.parts) {
        const pressed = /^\{(.+)\}$/.exec(part);
        if (!pressed) { await page.keyboard.type(part); continue; }
        const keys = pressed[1].split("+"), last = keys.pop();
        for (const modifier of keys) await page.keyboard.down(modifier);
        try { await page.keyboard.press(last); } finally { for (const modifier of keys.reverse()) await page.keyboard.up(modifier); }
      }
      break;
    }
    case "hover": { const element = await visible(step.selector); await element.hover(); await element.dispose(); break; }
    // A press held past a control's long-press threshold, then let go there (the member voice button records on hold).
    // `release: false` keeps the button down through the still frame (the crop frame's thirds show only while held).
    case "hold": {
      const element = await visible(step.selector), box = await element.boundingBox(); await element.dispose();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
      if (step.release === false) { await new Promise(resolve => setTimeout(resolve, step.ms ?? 100)); break; }
      try { await new Promise(resolve => setTimeout(resolve, step.ms ?? 500)); } finally { await page.mouse.up(); }
      break;
    }
    // A press moved across in small steps and let go: a pane's edge resizes it as the owner's pointer would.
    case "drag": {
      const element = await visible(step.selector), box = await element.boundingBox(); await element.dispose();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      await page.mouse.move(x, y); await page.mouse.down();
      // With `sample`, each frame of the press records where the conversation's column, its composer and the pane stand
      // (`window.__dragSamples`, read by the check `drag-column-edge`), and the pointer goes across a frame at a time.
      if (step.sample) await page.evaluate(() => {
        const samples = window.__dragSamples = [];
        const tick = () => {
          const scroller = [...document.querySelectorAll(".page-agent .ra-scroll")].find(node => node.checkVisibility()), column = scroller?.querySelector(":scope > .ra-col");
          const composer = [...document.querySelectorAll(".page-agent .ra-dock > .composer")].find(node => node.checkVisibility());
          if (column && composer && document.querySelector(".edge-shield")) {
            const box = column.getBoundingClientRect(), dock = composer.getBoundingClientRect(), view = scroller.getBoundingClientRect();
            samples.push({ lead: box.left - (view.left + scroller.clientLeft + (parseFloat(getComputedStyle(scroller).paddingLeft) || 0)), col: box.width, pane: scroller.clientWidth, left: box.left - dock.left, right: box.right - dock.right });
          }
          window.__dragLoop = requestAnimationFrame(tick);
        };
        tick();
      });
      try {
        if (step.sample) for (let at = 1; at <= 24; at++) { await page.mouse.move(x + step.dx * at / 24, y); await new Promise(resolve => setTimeout(resolve, 20)); }
        else await page.mouse.move(x + step.dx, y, { steps: 12 });
      } finally {
        await page.mouse.up();
        if (step.sample) await page.evaluate(() => cancelAnimationFrame(window.__dragLoop));
      }
      break;
    }
    case "desktop-refresh-still": {
      const before = await page.evaluate(() => {
        const panel = document.querySelector('.mb-det');
        window.__desktopWrites = [];
        window.__desktopObserver = new MutationObserver(records => window.__desktopWrites.push(...records));
        window.__desktopObserver.observe(panel, { subtree: true, childList: true, attributes: true, characterData: true });
        return window.__look.calls.filter(call => ['computer.viewer_status', 'computer.viewer_renew'].includes(call.method)).length;
      });
      await page.waitForFunction(count => window.__look.calls.filter(call => ['computer.viewer_status', 'computer.viewer_renew'].includes(call.method)).length > count, { timeout: 6000 }, before);
      const writes = await page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const records = [...window.__desktopWrites, ...window.__desktopObserver.takeRecords()];
        window.__desktopObserver.disconnect();
        return records.map(record => `${record.type}: ${record.target.className}`);
      });
      if (writes.length) throw new Error(`An unchanged desktop refresh wrote to the panel: ${writes.join(', ')}`);
      return { check: 'desktop-refresh-still', mutations: writes.length };
    }
    case 'desktop-drop-file': {
      // A file dragged from the PC onto the computer's screen: the browser's own drop, with a real File in it.
      await page.evaluate(() => {
        const transfer = new DataTransfer();
        transfer.items.add(new File(['meeting notes'], 'notes.txt', { type: 'text/plain' }));
        const target = document.querySelector('.desktop-panel .desktop-screen');
        for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }));
      });
      return {check:'desktop-drop-file', synthetic:true};
    }
    case 'desktop-wait-address': {
      await page.waitForFunction(value => {
        const address = document.querySelector('.host-browser-address');
        return address !== document.activeElement && address?.value === value;
      }, {timeout:6000}, step.value);
      break;
    }
    case 'desktop-preview-input': {
      const handle = await visible('.desktop-screen iframe:not([hidden])');
      const box = await handle.boundingBox();
      const frame = await handle.contentFrame();
      const input = () => frame.evaluate(() => ({
        pointer: window.__desktopPointerEvents?.length ?? 0, keys: window.__desktopAcceptedKeys ?? 0,
        wheel: window.__desktopWheelDelta ?? 0,
      }));
      const before = await input();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel({ deltaY: 64 });
      await page.keyboard.press('k');
      await page.click('[data-desktop="enlarge"]');
      await page.waitForSelector('.desktop-panel[data-expanded][data-interactive="false"]');
      await page.click('[data-desktop="collapse"]');
      const after = await input();
      if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('The preview delivered page input');
      await handle.dispose();
      return {check:'desktop-preview-input', synthetic:true};
    }
    case 'desktop-owner-typing': {
      await page.waitForFunction(() => document.querySelector('.desktop-panel')?.dataset.interactive === 'true');
      // The stream the owner holds: the larger view a card's 接手 opens (R-PANEL-09), or the card's own screen.
      const handle = await page.$('.desktop-panel .desktop-screen iframe:not([hidden]), [data-card-desktop-screen] iframe');
      const frame = await handle.contentFrame();
      await frame.click('canvas');
      await page.keyboard.type('synthetic-owner-input');
      await frame.waitForFunction(() => window.__desktopAcceptedKeys > 0);
      return {check:'desktop-owner-typing', synthetic:true};
    }
    case "desktop-boot-connect": {
      const before = await page.evaluate(() => {
        const box = document.querySelector('.desktop-screen').getBoundingClientRect();
        const source = document.querySelector('.desktop-wallpaper').getAttribute('src');
        Object.assign(window.__look.data.desktop, {state:'running',ready:true});
        return {width:box.width,height:box.height,source};
      });
      await page.waitForSelector('.desktop-screen iframe:not([hidden])', {visible:true});
      const after = await page.evaluate(() => {
        const screen = document.querySelector('.desktop-screen'), frame = screen.querySelector('iframe');
        const box = screen.getBoundingClientRect();
        return {width:box.width,height:box.height,source:screen.querySelector('.desktop-wallpaper').getAttribute('src'),animation:getComputedStyle(frame).animationName};
      });
      if (Math.abs(before.width-after.width) > 1 || Math.abs(before.height-after.height) > 1 || before.source !== after.source) throw new Error('Boot readiness changed the screen geometry or wallpaper period');
      if (after.animation !== 'none') throw new Error('Reduced motion must not fade the stream');
      await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'no-preference'}]);
      const fade = await page.evaluate(() => {
        const frame = document.querySelector('.desktop-screen iframe');
        const animation = frame.getAnimations().find(item => item.animationName === 'desktop-stream-in');
        if (!animation) throw new Error('The connected stream has no fade');
        animation.pause();
        const opacity = [0,120,240].map(time => { animation.currentTime=time; return Number(getComputedStyle(frame).opacity); });
        return {duration:animation.effect.getTiming().duration,opacity};
      });
      if (fade.duration !== 240 || fade.opacity[0] !== 0 || fade.opacity[1] <= 0 || fade.opacity[1] >= 1 || fade.opacity[2] !== 1) throw new Error(`Unexpected stream fade: ${JSON.stringify(fade)}`);
      await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
      return {check:'desktop-boot-connect',before,after,fade};
    }
    case "wait": { const element = await visible(step.selector, step.timeout); await element.dispose(); break; }
    // A call the window makes on its own, after a debounce or from a frame (a page's state): waited for, never slept for.
    // `method` is a core method (`members.list`) or a native command (`device_settings_set`).
    case "wait-call":
      try {
        await page.waitForFunction(({ method, holding }) => window.__look.calls.some(call => (call.method === method || call.command === method) && (!holding || JSON.stringify(call.params ?? call.patch ?? null).includes(holding))),
          { timeout: 6000 }, { method: step.method, holding: step.holding ?? "" });
      } catch (error) { throw new Error(`The window never called ${step.method}${step.holding ? ` with ${step.holding}` : ""}`, { cause: error }); }
      break;
    case "wait-text":
      try {
        await page.waitForFunction(({ selector, text }) => [...document.querySelectorAll(selector)].some(element =>
          element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0 && element.textContent.includes(text)),
        { timeout: 6000 }, { selector: step.selector, text: step.text });
      } catch (error) { throw new Error(`Text did not appear: ${step.selector}: ${step.text}`, { cause: error }); }
      break;
    case "wait-gone":
      // A result that is an absence (an uninstalled app's row, a closed dialog): the selector no longer matches anything.
      try { await page.waitForFunction(selector => !document.querySelector(selector), { timeout: 6000 }, step.selector); }
      catch (error) { throw new Error(`Still present: ${step.selector}`, { cause: error }); }
      break;
    case "require":
      if (!await page.$(step.selector)) throw new Error(`Unavailable in this checkout: ${step.reason} (${step.selector})`);
      break;
    case "nav-key": {
      const mac = await primaryKey(page) === "Meta";
      const modifier = mac ? "Meta" : "AltLeft";
      const back = step.direction === "back";
      await page.keyboard.down(modifier);
      try { await page.keyboard.press(mac ? (back ? "BracketLeft" : "BracketRight") : (back ? "ArrowLeft" : "ArrowRight")); }
      finally { await page.keyboard.up(modifier); }
      break;
    }
    case "key": {
      // `ctrl` is the window's command key: Ctrl on Windows, ⌘ where the page runs as on a Mac (shared/platform.ts `primaryKey`).
      const primary = step.ctrl ? await primaryKey(page) : null;
      if (primary) await page.keyboard.down(primary);
      if (step.shift) await page.keyboard.down("Shift");
      if (step.altRight) await page.keyboard.down("AltRight");
      try { await page.keyboard.press(step.key); } finally {
        if (step.altRight) await page.keyboard.up("AltRight");
        if (step.shift) await page.keyboard.up("Shift");
        if (primary) await page.keyboard.up(primary);
      }
      break;
    }
    case "wheel": {
      const element = await visible(step.selector);
      try {
        const box = await element.boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 3;
        let deltaY = step.deltaY ?? 0;
        if (step.reveal) {
          const target = await visible(step.reveal);
          try { const rect = await target.boundingBox(); deltaY = Math.max(0, rect.y + rect.height + (step.marginBottom ?? 0) - box.y - box.height); }
          finally { await target.dispose(); }
        }
        await page.mouse.move(x, y);
        if (step.ctrl) await page.keyboard.down('Control');
        try { await page.mouse.wheel({ deltaY, deltaX: step.deltaX ?? 0 }); }
        finally { if (step.ctrl) await page.keyboard.up('Control'); }
        await new Promise(resolve => setTimeout(resolve, 100));
      } finally { await element.dispose(); }
      break;
    }
    case "touch-swipe": {
      const element = await visible(step.selector), client = await page.createCDPSession();
      try {
        await element.scrollIntoView();
        const box = await element.boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
        await client.send('Emulation.setTouchEmulationEnabled', { enabled: true });
        await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
        for (let i = 1; i <= 8; i++) await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + step.dx * i / 8, y, id: 1 }] });
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await new Promise(resolve => setTimeout(resolve, 450));
      } finally { await client.send('Emulation.setTouchEmulationEnabled', { enabled: false }); await client.detach(); await element.dispose(); }
      break;
    }
    case "pointer-drag": {
      const element = await visible(step.selector);
      try {
        const box = await element.boundingBox();
        const x = box.x + box.width * (step.x ?? 0.5), y = box.y + box.height * (step.y ?? 0.5);
        const before = await element.evaluate(node => node.getBoundingClientRect().toJSON());
        await page.mouse.move(x, y); await page.mouse.down({ button: step.button ?? "left" });
        try { await page.mouse.move(x + step.dx, y + step.dy, { steps: 12 }); }
        finally { await page.mouse.up({ button: step.button ?? "left" }); }
        if (step.expectMenuClosed && await page.$('#app-popover')) throw new Error('A pointer drag must not open a menu');
        if (step.expectMoved) {
          const after = await element.evaluate(node => node.getBoundingClientRect().toJSON());
          if (Math.abs(after.x - before.x - step.dx) > 1 || Math.abs(after.y - before.y - step.dy) > 1) throw new Error('The group did not follow the pointer');
        }
      } finally { await element.dispose(); }
      break;
    }
    case "right-click": {
      // A real press of the right button in the middle of the element; the page's own `contextmenu` follows it. Where it was is kept for the check.
      const element = await visible(step.selector);
      try {
        await element.scrollIntoView();
        const box = await element.boundingBox();
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        await page.mouse.click(point.x, point.y, { button: "right" });
        await page.evaluate(at => { if (window.__look) window.__look.pointer = at; }, point);
      } finally { await element.dispose(); }
      break;
    }
    case "watch-opens": {
      // R-UI-124: how many times a thing opened, counted as it happens (the end state alone cannot tell a close from a close and a reopen).
      // A node of `selector` that is drawn, a `hidden` taken off one, or `attribute` appearing on one (a window that opens by a flag on the root) is an opening.
      await page.evaluate(({ selector, gone, attribute, over }) => {
        const watch = window.__look.watch = { selector, gone, over, opens: 0 };
        const hit = node => node instanceof Element && (node.matches(selector) || !!node.querySelector(selector));
        new MutationObserver(records => {
          for (const record of records) {
            if (record.type === "childList") watch.opens += [...record.addedNodes].filter(hit).length;
            else if (record.attributeName === "hidden") { if (record.oldValue !== null && !record.target.hidden && hit(record.target)) watch.opens++; }
            else if (attribute && record.attributeName === attribute && record.oldValue === null && record.target.matches?.(selector)) watch.opens++;
          }
        }).observe(document, { childList: true, subtree: true, attributes: true, attributeOldValue: true });
      }, { selector: step.selector, gone: step.gone ?? step.selector, attribute: step.attribute ?? null, over: step.over ?? null });
      break;
    }
    case "press-opener": {
      // The second press on the control that opened the thing, made with the real mouse at a point of that control that the pointer
      // reaches: on the control itself, or on the scrim that lies over it. A control the layout hides (a drawer that closed) is reported, not pressed.
      const point = await page.evaluate(selector => {
        const scrims = ".modal-scrim, .mb-scrim, .cs-scrim, .mb-det-scrim";
        const control = [...document.querySelectorAll(selector)].find(node => node.getClientRects().length && getComputedStyle(node).visibility !== "hidden");
        if (!control) return { pressed: false, reason: "the control is not drawn at this width" };
        const box = control.getBoundingClientRect(), centre = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        const grid = [];
        for (let i = 1; i <= 7; i++) for (let j = 1; j <= 7; j++) grid.push({ x: box.left + box.width * i / 8, y: box.top + box.height * j / 8 });
        grid.sort((a, b) => Math.hypot(a.x - centre.x, a.y - centre.y) - Math.hypot(b.x - centre.x, b.y - centre.y));
        for (const at of grid) {
          if (at.x < 0 || at.y < 0 || at.x >= innerWidth || at.y >= innerHeight) continue;
          const hit = document.elementFromPoint(at.x, at.y);
          if (hit && (control.contains(hit) || hit.matches(scrims))) return { pressed: true, x: at.x, y: at.y, hit: `${hit.tagName.toLowerCase()}.${String(hit.className).split(" ")[0]}`, overScrim: !control.contains(hit) };
        }
        return { pressed: false, reason: "no point of the control is reachable by the pointer (something else covers it)" };
      }, step.selector);
      if (point.pressed) await page.mouse.click(point.x, point.y);
      await page.evaluate(result => { window.__look.pressedOpener = result; }, point);
      break;
    }
    case "focus": await page.focus(step.selector); break;
    case "ime": {
      // The browser's own input-method path (the one WebView2 uses): it makes compositionstart/update and the composing `input`
      // events from a composition, and `insertText` commits it. A commit that arrives after the field lost its composition (a focus
      // change finishes one) inserts its text again, which is how an input method that is not waited for types a character twice.
      const element = await visible(step.selector), client = await page.createCDPSession();
      try {
        await element.focus();
        await element.evaluate(field => {
          const log = window.__imeLog = [];
          for (const type of ["compositionstart", "compositionupdate", "compositionend", "input", "focus", "blur"])
            field.addEventListener(type, event => log.push({ type, data: event.data ?? null, composing: event.isComposing ?? null, value: field.value }), true);
        });
        for (const part of step.sequence) {
          if (part.compose !== undefined) await client.send("Input.imeSetComposition", { text: part.compose, selectionStart: part.compose.length, selectionEnd: part.compose.length });
          else await client.send("Input.insertText", { text: part.commit });
          await new Promise(resolve => setTimeout(resolve, 60));
        }
      } finally { await client.detach(); await element.dispose(); }
      break;
    }
    case "conversation-position": {
      const element = await visible('.ra-scroll');
      await element.evaluate((node, position) => node.scrollTo({ top: position === "up" ? Math.max(1, (node.scrollHeight - node.clientHeight) / 2) : node.scrollHeight, behavior: "instant" }), step.position);
      await element.dispose(); break;
    }
    case "thread-window-earlier": {
      const scroll = await visible('.mb-chat:not([hidden]) .ra-scroll');
      await scroll.evaluate(scroll => {
        scroll.scrollTop = 1;
        const anchor = scroll.querySelector('.tn[data-id], .tn[data-room-message]');
        window.__windowAnchor = { node:anchor, top:anchor.getBoundingClientRect().top };
        scroll.dispatchEvent(new Event('scroll'));
      });
      await page.waitForFunction((scroll, expected) => Number(scroll.dataset.windowMounted) === expected, {timeout:6000}, scroll, step.expected ?? 45);
      await scroll.dispose(); break;
    }
    case "scroll": { const element = await visible(step.selector); await element.evaluate((element, block) => element.scrollIntoView({ block, inline: "nearest", behavior: "instant" }), step.block ?? "end"); await element.dispose(); break; }
    case "wait-scroll-end": {
      const element = await visible(step.selector);
      try { await page.waitForFunction(element => element.scrollTop + element.clientHeight >= element.scrollHeight - 1, { timeout: 6000 }, element); }
      finally { await element.dispose(); }
      break;
    }
    // Raphael (member 0) is no row of the sidebar: its space is the account menu's own entry.
    case "member":
      if (step.id === 0) { await click('#nav .sidebar-account'); await visible('#app-popover.account-menu'); await click('#app-popover.account-menu [data-account="raphael"]'); }
      else await click(`.mb-col [data-member="${step.id}"]`);
      break;
    case "room": await click(`[data-room="${step.id}"]`); break;
    case "new-room": await click('[data-col="add"]'); await click('#app-popover [data-pick="group-chat"]'); break;
    // A room's row draws no ⋯ (R-UI-44): its menu opens the way the owner opens it, with a right click on the row.
    case "room-row-menu": await click(`[data-room-more="${step.id}"]`); break;
    case "rooms-menu": await visible(".mb-col [data-room]"); break;
    case "search":
      // On the rail there is no search button: the card opens by Ctrl+Shift+F, as it does for the owner.
      if (!(await page.$("#app-popover .side-search-input"))) {
        if (await page.$eval('[data-col="search"]', el => el.getClientRects().length > 0)) await click('[data-col="search"]');
        else { await page.keyboard.down("Control"); await page.keyboard.down("Shift"); await page.keyboard.press("KeyF"); await page.keyboard.up("Shift"); await page.keyboard.up("Control"); }
      }
      await fill("#app-popover .side-search-input", step.text); break;
    case "drop": case "drag-start": case "drag-over":
      { const element = await visible(step.selector);
      await element.evaluate((element, options) => {
        const transfer = new DataTransfer();
        transfer.setData("application/x-raphael-member", String(options.memberId ?? element.dataset.memberItem));
        // `edge: "top"` puts the pointer on the row's upper half, where a dragged row lands before it (member-column.ts landingAt).
        const box = element.getBoundingClientRect(), clientY = options.edge === "top" ? box.top + 3 : options.edge === "bottom" ? box.bottom - 3 : box.top + box.height / 2;
        element.dispatchEvent(new DragEvent(options.action === "drop" ? "drop" : options.action === "drag-over" ? "dragover" : "dragstart", { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: box.left + box.width / 2, clientY }));
      }, step);
      await element.dispose(); }
      break;
    default: throw new Error(`Unknown scene action: ${step.action}`);
  }
  // Let event handlers, microtasks and popover positioning finish between declarative actions.
  await new Promise(resolve => setTimeout(resolve, 100));
  if (step.measure) {
    const measured = await page.evaluate(() => window.__raphaelPaint);
    const assertion = { check: step.measure.name, ...measured, budgetMs: step.measure.budgetMs };
    const reject = message => { const error = new Error(message); error.assertion = assertion; throw error; };
    if (step.measure.enforce !== false) {
      if (measured.durationMs > step.measure.budgetMs) reject(`${step.measure.name}: ${measured.durationMs.toFixed(1)}ms exceeds ${step.measure.budgetMs}ms event-to-paint budget`);
      if (step.measure.maxLongTaskMs && measured.longTasks.some(task => task.duration > step.measure.maxLongTaskMs)) reject(`${step.measure.name}: long task exceeds ${step.measure.maxLongTaskMs}ms: ${JSON.stringify(measured.longTasks)}`);
    }
    return { ...assertion, ...(stableAssertion ? { stableClick: stableAssertion } : {}) };
  }
  return stableAssertion;
}
