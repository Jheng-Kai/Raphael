import { travelAction } from "./cards-travel";
import { unseenWhileHeld } from "./held-view";
import { describeError } from "./format";
import { t } from "./i18n";
import { openDialog } from "./member-dialogs";
import { messageUrl, tableClipboardHTML, tablePlainText, toggleStates } from "./message-content";
import { cardAction } from "./cards-data";
import { mountShopCards, toggleOptions } from "./cards-shop";
import { mapTiles } from "./message-forms";
import { mountMessagePaths } from "./message-paths";
import { nextSort, rememberChart, rememberSort, sortedOrder, tableChart, tableChartHTML, tableCharts, tableSorts, type TableSort } from "./message-table";
import { closeMenu, copyButton, copyRich, esc, iconButton, openMenu, toaster } from "./ui";
import { DRAG_PX, overflowAt } from "./context-menu";
import { type DiagramZoom, mountDiagramZoom } from "./diagram-zoom";
import "./message-rich.css";
import { mountShimmers } from './shimmer';
import { repaintView, SETTLE_MS } from "./reading-place";
import { parseAnswerForm } from "../shared/answer-forms";
import { IS_MAC } from "../shared/platform";

export const REPAINT_MAX_MS = 600;

export const RICH_POINT = "rich-point";
const refusedTiles = new Set<string>();
export interface RichPoint { label: string; text: string }

export const TASKS_KEY = "raphael.tasks";
export const TASKS_KEPT = 500;
function readTasks(): Record<string, boolean> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(TASKS_KEY) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, boolean> : {};
  } catch { return {}; }
}
function writeTask(key: string, checked: boolean): void {
  const tasks = readTasks();
  delete tasks[key]; tasks[key] = checked;
  const keys = Object.keys(tasks);
  for (const old of keys.slice(0, Math.max(0, keys.length - TASKS_KEPT))) delete tasks[old];
  try { localStorage.setItem(TASKS_KEY, JSON.stringify(tasks)); } catch { return; }
}

export function firstBelow<T extends Element>(nodes: readonly T[], y: number): T | undefined {
  let low = 0, high = nodes.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (nodes[middle]!.getBoundingClientRect().bottom > y) high = middle;
    else low = middle + 1;
  }
  return nodes[low];
}

interface ReadingAnchor {
  node?: HTMLElement; scrollTop: number; queued: boolean; correction: boolean; follows: boolean;
  held: boolean;
  height: number;
  position?: number; turnId?: string; roomId?: string; content?: string | null;
  generation: number;
  reply?: { turn: string; old: Set<string> };
}
const anchors = new WeakMap<HTMLElement, ReadingAnchor>();
const ANCHOR_CONTENT = ".rich-block, .message-text, .message-actions";
const REPLY = '[data-reply="true"], .au-room-message > .ra';
const TABLE_LINES = ["id", "roomMessage", "sideMessage", "peerKey"];
function replyKey(node: HTMLElement): string | undefined {
  const turn = node.closest<HTMLElement>(".tn");
  const id = turn?.dataset.id ?? (turn?.dataset.roomMessage ? `room:${turn.dataset.roomMessage}` : undefined);
  return id && `${id}:${node.closest<HTMLElement>("[data-seq]")?.dataset.seq ?? ""}`;
}
function replyKeys(root: HTMLElement): string[] {
  return [...root.querySelectorAll<HTMLElement>(REPLY)].map(replyKey).filter((key): key is string => !!key);
}
function holdAt(root: HTMLElement, state: ReadingAnchor, node: HTMLElement): void {
  state.reply = undefined; state.follows = false; state.held = true;
  state.scrollTop = root.scrollTop; state.height = root.scrollHeight;
  state.node = node.querySelector<HTMLElement>(ANCHOR_CONTENT) ?? node;
  state.position = state.node.getBoundingClientRect().top;
  const owner = state.node.closest<HTMLElement>(".tn");
  state.turnId = owner?.dataset.id; state.roomId = owner?.dataset.roomMessage;
  state.content = state.node.dataset.source ?? state.node.textContent;
}
function askedAbove(reply: HTMLElement, reach: number): HTMLElement | undefined {
  const top = reply.getBoundingClientRect().top;
  for (let turn = reply.closest<HTMLElement>(".tn"); turn; turn = turn.previousElementSibling as HTMLElement | null) {
    const asked = turn.querySelector<HTMLElement>(":scope > .me");
    if (asked) return top - asked.getBoundingClientRect().top <= reach ? asked : undefined;
    if (top - turn.getBoundingClientRect().top > reach) return undefined;
  }
  return undefined;
}
function toLatest(root: HTMLElement, state: ReadingAnchor): void {
  const reply = state.reply;
  const node = reply && [...root.querySelectorAll<HTMLElement>(REPLY)].find(item => {
    const key = replyKey(item);
    return !!key && key.startsWith(reply.turn) && !reply.old.has(key);
  });
  if (!node) { state.reply = undefined; root.scrollTop = 1e9; return; }
  const lead = parseFloat(getComputedStyle(root).scrollPaddingTop) || 0;
  const start = askedAbove(node, root.clientHeight / 2) ?? node;
  const line = root.scrollTop + start.getBoundingClientRect().top - root.getBoundingClientRect().top - lead;
  if (line >= root.scrollHeight - root.clientHeight) { root.scrollTop = 1e9; return; }
  root.scrollTop = line;
  holdAt(root, state, node);
}
const NEAR_BOTTOM_PX = 80;
const ASIDE = "[hidden], [data-rz-view]";
const AT_BOTTOM_PX = 2;
const SCROLL_UP_KEYS = new Set(["PageUp", "ArrowUp", "Home"]);
function readingAnchor(root: HTMLElement): ReadingAnchor {
  const known = anchors.get(root);
  if (known) return known;
  const state: ReadingAnchor = { scrollTop: root.scrollTop, height: 0, queued: false, correction: false, follows: true, held: false, generation: 0 };
  anchors.set(root, state);
  selectAnchor(root, state);
  const observed = typeof IntersectionObserver === 'function' && !!root.querySelector('.conversation-end');
  const schedule = (): void => {
    if (state.queued) return;
    state.queued = true;
    requestAnimationFrame(() => { state.queued = false; selectAnchor(root, state); });
  };
  root.addEventListener("conversation-near-bottom", event => {
    if (!observed || root.closest(ASIDE)) return;
    const near = (event as CustomEvent<boolean>).detail;
    if (near && state.held) return;
    state.follows = near;
    if (state.follows) { state.node = undefined; state.position = undefined; }
    else schedule();
  });
  root.addEventListener("scroll", () => {
    if (observed) { if (!state.follows) schedule(); return; }
    if (state.scrollTop !== root.scrollTop) schedule();
  }, { passive: true });
  const letGo = (): void => {
    if (!state.follows) return;
    const top = root.scrollTop;
    if (top <= 0) return;
    state.follows = false; state.held = true; state.scrollTop = top; state.height = root.scrollHeight;
    state.node = undefined; state.position = undefined; state.reply = undefined;
  };
  root.addEventListener("wheel", event => { if (event.deltaY < 0 && !event.ctrlKey) letGo(); }, { passive: true });
  root.addEventListener("keydown", event => {
    const target = event.target as HTMLElement;
    if ((SCROLL_UP_KEYS.has(event.key) || (event.key === " " && event.shiftKey)) && !target.closest?.("input, textarea, select, [contenteditable]")) letGo();
  });
  let touchY: number | undefined;
  root.addEventListener("touchstart", event => { touchY = event.touches[0]?.clientY; }, { passive: true });
  root.addEventListener("touchmove", event => {
    const y = event.touches[0]?.clientY;
    if (y !== undefined && touchY !== undefined && y > touchY + 2) letGo();
  }, { passive: true });
  root.addEventListener("conversation-latest", () => { state.held = false; state.follows = true; state.node = undefined; state.position = undefined; state.reply = undefined; });
  root.addEventListener("conversation-hold", () => {
    state.follows = false; state.held = true; state.scrollTop = root.scrollTop; state.height = root.scrollHeight;
    state.node = undefined; state.position = undefined; state.reply = undefined;
  });
  if (typeof ResizeObserver === "function") {
    let settle = 0, since = 0, cancel = (): void => {};
    const repaintSoon = (): void => {
      const now = performance.now();
      if (!settle) since = now;
      clearTimeout(settle);
      settle = window.setTimeout(() => { settle = 0; cancel(); cancel = repaintView(root); }, Math.max(0, Math.min(SETTLE_MS, since + REPAINT_MAX_MS - now)));
    };
    const stick = new ResizeObserver(() => {
      if (state.follows && !Number(root.dataset.windowLater) && root.isConnected && !root.closest(ASIDE)) {
        toLatest(root, state);
        if (IS_MAC) repaintSoon();
      }
    });
    const watch = (node: Node): void => { if (node instanceof Element) stick.observe(node); };
    stick.observe(root);
    root.childNodes.forEach(watch);
    new MutationObserver(records => { for (const record of records) record.addedNodes.forEach(watch); }).observe(root, { childList: true });
  }
  return state;
}
function selectAnchor(root: HTMLElement, state: ReadingAnchor): void {
  const was = state.scrollTop, before = state.height;
  state.scrollTop = root.scrollTop; state.height = root.scrollHeight;
  const gap = state.height - state.scrollTop - root.clientHeight, later = Number(root.dataset.windowLater) > 0;
  const up = was - state.scrollTop;
  if (state.held) state.held = later || gap > AT_BOTTOM_PX || (up > 0.5 && before - state.height < up - 0.5);
  state.follows = !state.held && !later && gap < NEAR_BOTTOM_PX;
  if (state.follows) { state.node = undefined; state.position = undefined; return; }
  const top = root.getBoundingClientRect().top + 2;
  const thread = root.querySelector<HTMLElement>(".thread") ?? root;
  const turn = firstBelow([...thread.children] as HTMLElement[], top);
  state.node = turn && (firstBelow([...turn.querySelectorAll<HTMLElement>(ANCHOR_CONTENT)], top) ?? turn);
  state.node ??= root.querySelector<HTMLElement>(ANCHOR_CONTENT) ?? undefined;
  state.position = state.node?.getBoundingClientRect().top;
  const owner = state.node?.closest<HTMLElement>('.tn');
  state.turnId = owner?.dataset.id; state.roomId = owner?.dataset.roomMessage;
  state.content = state.node?.dataset.source ?? state.node?.textContent;
}
export function richScrollFollows(root: HTMLElement): boolean { return readingAnchor(root).follows; }
export function followRichScroll(root: HTMLElement): void {
  const state = readingAnchor(root);
  state.follows = true; state.held = false; state.node = undefined; state.position = undefined; state.reply = undefined;
  queueRichCorrection(root, state);
}
export function releaseRichScroll(root: HTMLElement): void {
  const state = readingAnchor(root);
  state.generation++; state.correction = false; state.follows = false; state.held = false;
  state.node = undefined; state.position = undefined; state.reply = undefined;
}
interface ScrollProbe { phase: string; richScroll: unknown[] }
interface ScrollTrace { elements: string[] }
function scrollProbe(): ScrollProbe | undefined {
  return (window as typeof window & { __raphaelConversationProbe?: ScrollProbe }).__raphaelConversationProbe;
}
export function preserveRichScroll(root: HTMLElement, change: () => void, now = false): void {
  const state = readingAnchor(root), probe = scrollProbe();
  const trace = probe && { at: performance.now(), phase: probe.phase, elements: [] as string[], coalesced: state.correction, follows: state.follows };
  if (trace) probe!.richScroll.push(trace);
  if (now && !state.follows && !state.correction) selectAnchor(root, state);
  const before = state.follows && root.querySelector(".tn") ? replyKeys(root) : null;
  change();
  if (before) {
    const old = new Set(before), after = replyKeys(root);
    const last = after.reduce((found, key, at) => old.has(key) ? at : found, -1);
    const key = after.slice(last + 1).find(key => !old.has(key));
    const turn = key?.slice(0, key.lastIndexOf(":") + 1);
    if (turn !== undefined && turn !== state.reply?.turn) state.reply = { turn, old };
  }
  if (now) keepPlace(root, state, trace);
  else queueRichCorrection(root, state, trace);
}
function queueRichCorrection(root: HTMLElement, state: ReadingAnchor, trace?: ScrollTrace): void {
  if (state.correction) return;
  state.correction = true;
  const generation = state.generation;
  requestAnimationFrame(() => {
    if (generation !== state.generation) return;
    state.correction = false;
    keepPlace(root, state, trace);
  });
}
function keepPlace(root: HTMLElement, state: ReadingAnchor, trace?: ScrollTrace): void {
  if (!root.isConnected || root.closest("[data-rz-view]")) return;
  if (state.follows) { toLatest(root, state); return; }
  let anchor = state.node;
  if (anchor && !anchor.isConnected) {
    const turns = state.turnId ? root.querySelectorAll<HTMLElement>(`.tn[data-id="${CSS.escape(state.turnId)}"]`)
      : state.roomId ? root.querySelectorAll<HTMLElement>(`.tn[data-room-message="${CSS.escape(state.roomId)}"]`) : [];
    anchor = [...turns].flatMap(turn => [...turn.querySelectorAll<HTMLElement>(ANCHOR_CONTENT)])
      .find(node => (node.dataset.source ?? node.textContent) === state.content);
  }
  if (!anchor || state.position === undefined) return;
  trace?.elements.push(`${state.turnId ?? state.roomId ?? 'content'}:${anchor.tagName.toLowerCase()}.${anchor.className}`);
  const after = anchor.getBoundingClientRect().top, delta = after - state.position;
  if (Math.abs(delta) >= 1) root.scrollTop = state.scrollTop + delta;
  state.scrollTop += delta;
  state.node = anchor;
  state.position = after - delta;
}

let renderQueue: Promise<void> = Promise.resolve();
const diagrams = new Map<string, string | null>();
let instance = 0;
function uniqueSVG(svg: string): string {
  const suffix = `-instance-${++instance}`;
  const ids = new Set([...svg.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
  return svg.replace(/\bid="([^"]+)"/g, (_all, id: string) => `id="${id}${suffix}"`)
    .replace(/#([\w-]+)/g, (all, id: string) => ids.has(id) ? `#${id}${suffix}` : all)
    .replace(/aria-labelledby="([^"]+)"/g, (_all, value: string) => `aria-labelledby="${value.split(" ").map(id => ids.has(id) ? id + suffix : id).join(" ")}"`);
}
const plainColor = (color: string): string => color.replace(/^color\(srgb ([^\s)]+) ([^\s)]+) ([^\s)]+).*$/,
  (_all, ...parts: string[]) => "#" + parts.slice(0, 3).map(part => Math.round(Number(part) * 255).toString(16).padStart(2, "0")).join(""));
function colorsOf(block: HTMLElement): Record<string, string> {
  const probe = block.appendChild(document.createElement("i"));
  const colors = Object.fromEntries(Object.entries({ panel: "--panel", surface: "--surface-2", text: "--text", muted: "--text-2", edge: "--edge" })
    .map(([key, token]) => { probe.style.color = `var(${token})`; return [key, plainColor(getComputedStyle(probe).color)]; }));
  probe.remove();
  return colors;
}

export function mountRichContent(root: HTMLElement): void {
  readingAnchor(root);
  root.addEventListener("error", event => {
    const image = event.target;
    if (image instanceof HTMLImageElement && image.matches(".message-scores .score-logo")) image.remove();
  }, true);
  root.addEventListener("toggle", event => {
    const toggle = event.target;
    if (!(toggle instanceof HTMLDetailsElement) || !toggle.matches(".message-details") || !toggle.dataset.source) return;
    if (toggleStates.size >= 200) toggleStates.delete(toggleStates.keys().next().value!);
    toggleStates.set(toggle.dataset.source, toggle.open);
  }, true);
  mountShopCards(root);
  const checkPaths = mountMessagePaths(root);
  const redrawn = (change: () => void, now = false): void => {
    preserveRichScroll(root, change, now);
    root.dispatchEvent(new CustomEvent("conversation-measure", { bubbles: true }));
  };
  const taskKey = (input: HTMLInputElement): string | undefined => {
    const reply = input.closest<HTMLElement>(`${REPLY}, [data-side-message] > .ra`), turn = reply?.closest<HTMLElement>(".tn");
    const side = turn?.dataset.sideMessage, version = Number(turn?.dataset.version ?? 1);
    const key = side ? `room:${side}:` : reply && replyKey(reply);
    return key && reply ? `${key}${version > 1 ? `@${version}` : ""}:${[...reply.querySelectorAll(".message-task > input")].indexOf(input)}` : undefined;
  };
  const applyTasks = (scope: ParentNode): void => {
    const tasks = readTasks();
    for (const input of scope.querySelectorAll<HTMLInputElement>(".message-task > input")) {
      const key = taskKey(input);
      if (!key) continue;
      input.disabled = !!input.closest("[data-earlier]");
      if (key in tasks) input.checked = tasks[key] === true;
    }
  };
  root.addEventListener("change", event => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.matches(".message-task > input")) return;
    const key = taskKey(input);
    if (key) writeTask(key, input.checked);
  });
  const pointAt = (node: Element): void => {
    const label = node.getAttribute("data-point") ?? "";
    if (label) node.dispatchEvent(new CustomEvent<RichPoint>(RICH_POINT, { bubbles: true, detail: { label, text: node.getAttribute("data-point-text") || label } }));
  };
  const tableKey = (block: HTMLElement): string | undefined => {
    const line = block.closest<HTMLElement>(".tn"), id = line && TABLE_LINES.map(name => line.dataset[name] && `${name}:${line.dataset[name]}`).find(Boolean);
    return id ? `${id}:${[...line.querySelectorAll(".message-table")].indexOf(block)}` : undefined;
  };
  const orderTable = (block: HTMLElement, sort: TableSort | undefined): void => {
    const body = block.querySelector("tbody");
    if (!body) return;
    const rows = [...body.querySelectorAll<HTMLElement>(":scope > tr")].sort((a, b) => Number(a.dataset.row) - Number(b.dataset.row));
    const words = rows.map(row => [...row.querySelectorAll(":scope > td")].map(cell => (cell.textContent ?? "").trim()));
    const order = sort ? sortedOrder(words, sort) : rows.map((_, i) => i);
    body.replaceChildren(...order.map(i => rows[i]!));
    for (const cell of block.querySelectorAll<HTMLElement>("th[data-col]")) {
      if (sort && Number(cell.dataset.col) === sort.col) cell.setAttribute("aria-sort", sort.dir); else cell.removeAttribute("aria-sort");
    }
    const host = block.querySelector<HTMLElement>(".table-chart");
    const chart = host && tableChart([...block.querySelectorAll("th[data-col]")].map(cell => (cell.textContent ?? "").trim()), order.map(i => words[i]!), sort?.col);
    if (host && chart) host.innerHTML = tableChartHTML(chart, order.map(i => words[i]!.join(", ")));
  };
  const showChart = (block: HTMLElement, shown: boolean): void => {
    block.querySelector('[data-rich-act="table-chart"]')!.setAttribute("aria-pressed", String(shown));
    block.querySelector<HTMLElement>(".rich-scroll")!.hidden = shown;
    block.querySelector<HTMLElement>(".table-chart")!.hidden = !shown;
  };
  const sortTable = (head: HTMLElement): void => {
    const block = head.closest<HTMLElement>(".message-table"), sorted = block?.querySelector<HTMLElement>("th[aria-sort]");
    if (!block?.querySelector("tbody")) return;
    const next = nextSort(sorted ? { col: Number(sorted.dataset.col), dir: sorted.getAttribute("aria-sort") as TableSort["dir"] } : undefined, Number(head.dataset.col));
    const key = tableKey(block);
    if (key) rememberSort(key, next);
    redrawn(() => orderTable(block, next), true);
  };
  const applyTables = (scope: HTMLElement): void => {
    for (const block of [scope, ...scope.querySelectorAll<HTMLElement>(".message-table")]) {
      const key = block.matches(".message-table") ? tableKey(block) : undefined;
      if (!key) continue;
      if (tableSorts.has(key)) orderTable(block, tableSorts.get(key));
      if (tableCharts.has(key) && block.querySelector(".table-chart")) showChart(block, true);
    }
  };
  root.addEventListener("click", event => {
    const target = event.target as Element;
    if (target.closest?.("[data-rich-act]")) return;
    const head = target.closest?.<HTMLElement>(".message-table th[data-col]");
    if (head && root.contains(head)) { if (!target.closest("a")) sortTable(head); return; }
    const pointed = target.closest?.("[data-point]");
    if (!pointed || !root.contains(pointed) || target.closest("a, button, input")) return;
    const selection = getSelection();
    if (selection && !selection.isCollapsed && selection.anchorNode && pointed.contains(selection.anchorNode)) return;
    pointAt(pointed);
  });
  root.addEventListener("keydown", event => {
    const target = event.target as Element;
    if ((event.key !== "Enter" && event.key !== " ") || event.repeat || event.isComposing) return;
    if (target.matches?.(".message-table th[data-col]")) { event.preventDefault(); sortTable(target as HTMLElement); }
    else if (target.matches?.("[data-point]")) { event.preventDefault(); pointAt(target); }
  });
  let rightPress: { x: number; y: number } | null = null;
  root.addEventListener("pointerdown", event => { rightPress = event.button === 2 ? { x: event.clientX, y: event.clientY } : null; }, true);
  root.addEventListener("contextmenu", event => {
    const form = (event.target as Element).closest?.<HTMLElement>(".rich-form"), press = rightPress;
    rightPress = null;
    if (!form || event.defaultPrevented || overflowAt(event.target)) return;
    event.preventDefault();
    if (event.button === 2 && press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > DRAG_PX) return;
    const at = event.button === 2 ? new DOMRect(event.clientX, event.clientY, 0, 0) : undefined;
    openMenu(form, [], "", () => {}, undefined, [{ label: t("chat.copy"), icon: "copy", run(item) { closeMenu(); void copyButton(item, form.dataset.source ?? ""); } }],
      { className: "mb-menu", ...(at ? { anchorRect: () => at } : {}) });
  });
  root.addEventListener("error", event => {
    const img = event.target;
    if (img instanceof HTMLImageElement && img.matches(".trip-picture > img")) img.hidden = true;
  }, true);
  const states = new WeakMap<HTMLElement, string>();
  const themes = new WeakMap<HTMLElement, number>();
  let themeVersion = 0;
  const images = new Map<string, HTMLImageElement>();
  const sourceViews = new Map<string, boolean>();
  const codeBlocks = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>(".message-code")].filter(block => !block.closest("details:not([open])"));
  let blocks = codeBlocks();
  const refresh = (checkBlocks = true): void => {
    if (!root.isConnected) return;
    for (const card of root.querySelectorAll<HTMLElement>(".message-map:not([data-map-shown])")) attachMap(card);
    const waiting = checkBlocks ? blocks.filter(block => block.classList.contains("message-diagram")
      ? block.dataset.complete === "true" && themes.get(block) !== themeVersion
      : !!block.dataset.language && !block.dataset.query && !states.has(block)) : [];
    const unseen = waiting.length ? unseenWhileHeld(root) : null;
    const pending = unseen ? waiting.filter(block => !unseen(block)) : waiting;
    if (pending.length) {
      const viewport = root.getBoundingClientRect();
      if (!viewport.width) return;
      const first = firstBelow(pending, viewport.top - 300);
      for (let index = first ? pending.indexOf(first) : pending.length; index < pending.length; index++) {
        const block = pending[index]!;
        const rect = block.getBoundingClientRect();
        if (rect.top > viewport.bottom + 300) break;
        if (!rect.width || rect.bottom < viewport.top - 300) continue;
        const source = block.dataset.source ?? "", language = block.dataset.language ?? "";
        if (block.classList.contains("message-diagram")) {
          if (block.dataset.complete !== "true") continue;
          if (sourceViews.has(source) && !block.dataset.query) block.querySelector('[data-rich-act="view-source"]')?.setAttribute("aria-expanded", String(sourceViews.get(source)));
          const colors = colorsOf(block), key = JSON.stringify([source, colors]);
          themes.set(block, themeVersion);
          if (states.get(block) === key) continue;
          states.set(block, key);
          renderQueue = renderQueue.then(async () => {
            if (!block.isConnected || states.get(block) !== key) return;
            const renderer = await import("./message-diagram");
            if (!diagrams.has(key)) {
              const svg = await renderer.renderDiagram(source, colors);
              if (diagrams.size >= 64) diagrams.delete(diagrams.keys().next().value!);
              diagrams.set(key, svg);
            }
            if (!block.isConnected || states.get(block) !== key) return;
            const svg = diagrams.get(key), view = block.querySelector<HTMLElement>(".diagram-view")!;
            redrawn(() => {
              if (svg) {
                view.innerHTML = uniqueSVG(svg); view.hidden = false;
                block.querySelector("pre")!.hidden = block.querySelector('[data-rich-act="view-source"]')?.getAttribute("aria-expanded") === "true" ? false : true;
                block.querySelector<HTMLElement>(".rich-note")!.hidden = true;
                block.querySelector<HTMLButtonElement>('[data-rich-act="expand"]')!.hidden = false;
                block.dataset.diagramState = "rendered";
                view.dataset.richAct = "open-diagram"; view.tabIndex = 0; view.setAttribute("role", "button"); view.setAttribute("aria-label", t("chat.diagramOpen"));
              } else {
                block.dataset.diagramState = "source";
                delete view.dataset.richAct; view.removeAttribute("tabindex"); view.removeAttribute("role"); view.removeAttribute("aria-label");
              }
            }, true);
          }).catch(() => { if (block.isConnected) block.dataset.diagramState = "source"; });
        } else if (language && !block.dataset.query && !states.has(block)) {
          states.set(block, source);
          void import("./message-highlight").then(({ highlight }) => {
            const html = highlight(source, language);
            if (block.isConnected && html) redrawn(() => { block.querySelector("code")!.innerHTML = html; }, true);
            block.dataset.highlighted = "true";
          }).catch(() => { });
        }
      }
    }
    for (const card of root.querySelectorAll<HTMLElement>(".message-image")) {
      const image = images.get(card.dataset.imageUrl ?? "");
      if (image && !card.querySelector("img")) attachImage(card, image.cloneNode() as HTMLImageElement);
    }
  };
  function attachMap(card: HTMLElement): void {
    const form = parseAnswerForm("map", card.dataset.source ?? "");
    if (form?.kind !== "map") return;
    card.dataset.mapShown = "1";
    card.querySelector<HTMLElement>(".map-tiles")!.replaceChildren(...mapTiles(form).filter(tile => !refusedTiles.has(tile.src)).map(tile => {
      const image = new Image(); image.referrerPolicy = "strict-origin-when-cross-origin"; image.alt = ""; image.draggable = false;
      image.style.left = `${tile.left}%`; image.style.top = `${tile.top}%`;
      image.onerror = () => { refusedTiles.add(tile.src); image.remove(); };
      image.src = tile.src;
      return image;
    }));
  }
  function attachImage(card: HTMLElement, image: HTMLImageElement): void {
    const body = card.querySelector<HTMLElement>(".rich-image-body")!;
    const button = document.createElement("button"); button.type = "button"; button.className = "rich-image-open"; button.dataset.richAct = "expand-image";
    button.setAttribute("aria-label", t("chat.expandBlock")); button.append(image);
    const settle = (): void => { if (card.isConnected) redrawn(() => { image.style.height = ""; }, true); };
    image.style.height = "220px"; image.onload = settle;
    image.onerror = () => { images.delete(card.dataset.imageUrl ?? ""); if (card.isConnected) redrawn(() => { body.textContent = t("chat.imageFailed"); }, true); };
    redrawn(() => body.replaceChildren(button));
    if (image.complete && image.naturalWidth) settle();
  }
  let pressed: { x: number; y: number } | null = null;
  root.addEventListener("pointerdown", event => {
    pressed = (event.target as Element).closest?.('[data-rich-act="open-diagram"]') ? { x: event.clientX, y: event.clientY } : null;
  }, true);
  root.addEventListener("keydown", event => {
    const target = event.target as HTMLElement;
    if ((event.key !== "Enter" && event.key !== " ") || event.repeat || event.isComposing || !target.matches?.('[data-rich-act="open-diagram"]')) return;
    event.preventDefault();
    showDiagram(target.innerHTML, colorsOf(target).panel);
  });
  root.addEventListener("click", event => {
    const target = (event.target as Element).closest<HTMLElement>("[data-rich-act]");
    if (!target || !root.contains(target)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    const block = target.closest<HTMLElement>(".rich-block")!;
    const source = block.dataset.source ?? "";
    switch (target.dataset.richAct) {
      case "open-diagram": {
        const moved = pressed !== null && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > PRESS_SLOP_PX;
        const selection = getSelection();
        const selecting = !!selection && !selection.isCollapsed && !!selection.anchorNode && block.contains(selection.anchorNode);
        pressed = null;
        if (!moved && !selecting) showDiagram(target.innerHTML, colorsOf(block).panel);
        break;
      }
      case "copy-source": void copyButton(target, source).catch(error => toaster.info(describeError(error))); break;
      case "copy-table": {
        const order = [...block.querySelectorAll<HTMLElement>("tbody > tr")].map(row => Number(row.dataset.row));
        void copyButton(target, () => copyRich(tablePlainText(source, order), tableClipboardHTML(source, order))).catch(error => toaster.info(describeError(error))); break;
      }
      case "view-source": {
        const show = target.getAttribute("aria-expanded") !== "true";
        if (sourceViews.size >= 64) sourceViews.delete(sourceViews.keys().next().value!);
        sourceViews.set(source, show);
        target.setAttribute("aria-expanded", String(show));
        if (block.dataset.diagramState === "rendered") redrawn(() => { block.querySelector("pre")!.hidden = !show; }, true);
        break;
      }
      case "load-image": {
        const url = messageUrl(block.dataset.imageUrl); if (!url) break;
        const image = new Image(); image.referrerPolicy = "no-referrer"; image.crossOrigin = null;
        image.alt = block.querySelector(".rich-head > span")?.textContent ?? "";
        if (images.size >= 32) images.delete(images.keys().next().value!);
        images.set(url, image); attachImage(block, image); image.src = url; break;
      }
      case "card-range":
      case "card-detail":
      case "card-filter":
      case "card-more": redrawn(() => cardAction(block, target), true); break;
      case "copy-order": void copyButton(target, target.dataset.order!); break;
      case "show-options": redrawn(() => toggleOptions(target), true); break;
      case "trip-rules":
      case "trip-photo":
      case "trip-more": redrawn(() => travelAction(block, target), true); break;
      case "table-chart": {
        const shown = target.getAttribute("aria-pressed") !== "true", key = tableKey(block);
        if (key) rememberChart(key, shown);
        redrawn(() => {
          const state = readingAnchor(root);
          holdAt(root, state, block);
          showChart(block, shown);
          if (root.scrollHeight - root.clientHeight - root.scrollTop <= AT_BOTTOM_PX) selectAnchor(root, state);
        }, true);
        break;
      }
      case "expand-image": {
        const image = block.querySelector("img")!;
        showLarge(image.alt, `<img src="${esc(image.src)}" alt="${esc(image.alt)}" referrerpolicy="no-referrer">`); break;
      }
      case "expand": showDiagram(block.querySelector(".diagram-view")!.innerHTML, colorsOf(block).panel); break;
    }
  }, true);
  const newContent = new Set<HTMLElement>();
  let framed = false, checkBlocks = false;
  const schedule = (check = false): void => {
    checkBlocks ||= check;
    if (framed) return;
    framed = true;
    requestAnimationFrame(() => {
      framed = false;
      const check = checkBlocks; checkBlocks = false;
      blocks = blocks.filter(block => root.contains(block) && !block.closest("details:not([open])"));
      const added = new Set<HTMLElement>();
      for (const node of newContent) if (root.contains(node)) {
        if (node.matches(".message-code")) added.add(node);
        for (const block of node.querySelectorAll<HTMLElement>(".message-code")) added.add(block);
        mountShimmers(node);
        applyTasks(node);
        applyTables(node);
      }
      checkPaths(newContent);
      newContent.clear();
      if (added.size) blocks = [...new Set([...blocks, ...added])].filter(block => !block.closest("details:not([open])"))
        .sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
      refresh(check || added.size > 0);
    });
  };
  const observer = new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) if (node instanceof HTMLElement) newContent.add(node);
    schedule();
  });
  observer.observe(root, { childList: true, subtree: true });
  root.addEventListener("scroll", () => schedule(!richScrollFollows(root)), { passive: true });
  root.addEventListener("conversation-near-bottom", event => { if (!(event as CustomEvent<boolean>).detail) schedule(true); });
  root.addEventListener("toggle", event => { if (event.target instanceof HTMLElement) newContent.add(event.target); schedule(true); }, true);
  new MutationObserver(() => { themeVersion++; schedule(true); }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-skin", "style"] });
  if (typeof ResizeObserver === "function") new ResizeObserver(() => schedule(true)).observe(root);
  mountShimmers(root);
  applyTasks(root);
  applyTables(root);
  checkPaths([root]);
  refresh();
}

function showLarge(title: string, body: string): void {
  openDialog({ title, body, cls: "rich-view-dialog", actions: {}, onAct(_act, _target, dialog) { dialog.close(); } });
}

const PRESS_SLOP_PX = 4;

function showDiagram(svg: string, ground: string): void {
  const hint = `diagram-hint-${++instance}`;
  let zoom: DiagramZoom | undefined;
  const dialog = openDialog({
    title: t("chat.diagram"), cls: "rich-view-dialog diagram-dialog", actions: {},
    tools: `<div class="diagram-tools">${iconButton("minus", t("chat.diagramZoomOut"), ' data-dlg="zoom-out"')}${iconButton("plus", t("chat.diagramZoomIn"), ' data-dlg="zoom-in"')}${iconButton("expand", t("chat.diagramZoomReset"), ' data-dlg="zoom-reset"')}</div>`,
    body: `<div class="diagram-stage" tabindex="0" role="group" aria-label="${esc(t("chat.diagram"))}" aria-describedby="${hint}"><div class="diagram-pan">${uniqueSVG(svg)}</div></div>` +
      `<p class="diagram-hint" id="${hint}">${esc(t("chat.diagramHint"))}</p>`,
    onAct(act, _target, dialog) { if (!zoom?.act(act)) dialog.close(); },
    onClose() { zoom?.stop(); },
  });
  const stage = dialog.el.querySelector<HTMLElement>(".diagram-stage")!;
  if (ground) stage.style.setProperty("--diagram-ground", ground);
  zoom = mountDiagramZoom(stage, dialog.el);
  stage.focus({ preventScroll: true });
}
