import { nameCardClose } from "./card";
import { t } from "./i18n";
import { readingArea } from "./reading-area";
import { releaseRichScroll } from "./message-rich";
import { bindNavLayer } from "./nav-layers";
import { memberColor, ownerBubble } from "./owner-bubble";
import { ico } from "./ui";

export const waitingCard = (card: HTMLElement): boolean =>
  card.dataset.ownerKind !== "ask_owner" &&
  (card.dataset.cardState === "asked" || !!card.querySelector(":scope > .card-failure[data-waiting]") || card.querySelector(".card-head .card-status.is-waiting")?.closest(".conversation-card") === card);

const FLASH_MS = 1200;
const CLOSE = ":scope > .card-head .card-close";
const CARD_IDS = ["ownerQuestion", "connector", "secretCard", "permissionCard", "computerCard", "desktopWork", "mailCard", "mailOffer", "mcpProposal", "pairingCard"] as const;

function cardKey(card: HTMLElement): string | undefined {
  const step = card.closest<HTMLElement>("[data-rz-key]")?.dataset.rzKey;
  if (step) return `step:${step}`;
  const kind = CARD_IDS.find(key => card.dataset[key]);
  if (kind) return `${kind}:${card.dataset[kind]}`;
  const closeId = card.querySelector<HTMLElement>(CLOSE)?.dataset.cardClose;
  if (closeId) return `close:${closeId}`;
  const line = card.closest<HTMLElement>("[data-key]");
  if (line) return `line:${line.dataset.key}:${Array.from(line.querySelectorAll(".conversation-card")).indexOf(card)}`;
}

export function mountCardFloat(o: {
  stage: HTMLElement;
  scroller: HTMLElement;
  thread: HTMLElement;
  memberOfCard(card: HTMLElement): Parameters<typeof memberColor>[0];
}): { sync(): void } {
  const pill = document.createElement("div");
  pill.className = "card-float";
  pill.hidden = true;
  pill.innerHTML =
    `<button type="button" class="btn card-float-open" aria-expanded="false">` +
    `<span class="card-float-title"></span><span class="card-float-chev" aria-hidden="true">${ico("down")}</span></button>` +
    `<button type="button" class="btn card-float-back">${ico("reply")}</button>`;
  o.stage.append(pill);
  const openButton = pill.querySelector<HTMLButtonElement>(".card-float-open")!;
  const backButton = pill.querySelector<HTMLButtonElement>(".card-float-back")!;
  const title = pill.querySelector<HTMLElement>(".card-float-title")!;

  let card: HTMLElement | null = null;
  let place: HTMLElement | null = null;
  let away = false;
  let restoreMargins: (() => void) | undefined;
  let restoreClose: (() => void) | undefined;
  const poppedKeys = new Set<string>();
  const poppedCards = new WeakSet<HTMLElement>();
  let pop: Animation | undefined;
  let watch: IntersectionObserver | undefined, margin = "";
  function watchArea(): void {
    const target = place ?? card;
    if (!target) return;
    const view = readingArea(o.scroller);
    if (typeof IntersectionObserver !== "function") {
      const box = target.getBoundingClientRect();
      away = !view.height || box.bottom <= view.top || box.top >= view.bottom;
      draw();
      return;
    }
    const rootMargin = `${-view.insetTop}px 0px ${-view.insetBottom}px 0px`;
    if (watch && margin === rootMargin) return;
    margin = rootMargin;
    watch?.disconnect();
    const current = new IntersectionObserver(entries => {
      const entry = entries.find(item => item.target === (place ?? card));
      if (watch !== current || !entry) return;
      away = !entry.isIntersecting || entry.intersectionRect?.height === 0;
      draw();
    }, { root: o.scroller, rootMargin, threshold: [0, Number.EPSILON] });
    watch = current;
    watch.observe(target);
  }

  function words(): void {
    const back = t("cardFloat.back");
    if (backButton.getAttribute("aria-label") !== back) { backButton.setAttribute("aria-label", back); backButton.title = back; }
    const name = card?.querySelector(".card-title")?.textContent?.trim() ?? "";
    if (title.textContent !== name) title.textContent = name;
  }

  function tint(current: HTMLElement): void {
    const { fill, words } = ownerBubble(memberColor(o.memberOfCard(current)));
    pill.style.setProperty("--card-float-fill", fill);
    pill.dataset.words = words;
  }

  function popOnce(current: HTMLElement): void {
    const key = cardKey(current);
    if (key ? poppedKeys.has(key) : poppedCards.has(current)) return;
    if (key) poppedKeys.add(key);
    else poppedCards.add(current);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    pop = pill.animate?.([
      { transform: "translateX(-50%) scale(0.92, 0.84)" },
      { transform: "translateX(-50%) scale(1.035, 1.08)", offset: 0.55 },
      { transform: "translateX(-50%) scale(1)" },
    ], { duration: 300, easing: "ease-out" });
  }

  function finishPop(): void {
    pop?.finish();
    pop = undefined;
  }

  function land(): void {
    if (place) {
      restoreMargins?.();
      restoreMargins = undefined;
      restoreClose?.();
      restoreClose = undefined;
      if (card) {
        card.classList.remove("is-floating");
        for (const name of ["--float-top", "--float-left", "--float-width", "--float-height"]) card.style.removeProperty(name);
        watch?.observe(card);
      }
      watch?.unobserve(place);
      place.remove();
      place = null;
    }
    openButton.setAttribute("aria-expanded", "false");
  }

  function position(): void {
    if (!place || !card) return;
    const under = pill.getBoundingClientRect(), pane = (pill.offsetParent ?? o.stage).getBoundingClientRect();
    const view = readingArea(o.scroller), edge = 8;
    const natural = parseFloat(place.style.width);
    const width = Math.min(natural, pane.width ? Math.max(0, pane.width - 2 * edge) : natural);
    const top = under.bottom + edge;
    const centred = (under.left + under.right - width) / 2;
    const left = Math.max(pane.left + edge, Math.min(centred, pane.right - edge - width));
    card.style.setProperty("--float-top", `${top}px`);
    card.style.setProperty("--float-left", `${left}px`);
    card.style.setProperty("--float-width", `${width}px`);
    card.style.setProperty("--float-height", `${Math.max(0, view.bottom - top)}px`);
  }

  function lift(): void {
    if (!card || place) return;
    finishPop();
    const box = card.getBoundingClientRect();
    place = document.createElement("div");
    place.className = "card-float-place";
    const style = getComputedStyle(card), inline = card.style;
    const margins = ["margin-top", "margin-right", "margin-bottom", "margin-left"].map(name => {
      place!.style.setProperty(name, style.getPropertyValue(name));
      return [name, inline.getPropertyValue(name), inline.getPropertyPriority(name)] as const;
    });
    place.style.height = `${box.height}px`;
    place.style.width = `${box.width}px`;
    place.style.maxWidth = "100%";
    restoreMargins = () => {
      for (const [name, value, priority] of margins) inline.setProperty(name, value, priority);
    };
    inline.margin = "0";
    card.before(place);
    watch?.unobserve(card);
    watch?.observe(place);
    position();
    card.classList.add("is-floating");
    const close = card.querySelector<HTMLElement>(CLOSE);
    if (close && !close.hasAttribute("data-card-dismiss")) restoreClose = nameCardClose(close, "collapse");
    openButton.setAttribute("aria-expanded", "true");
  }

  function draw(): void {
    if (card && away) {
      tint(card);
      if (pill.hidden) { pill.hidden = false; popOnce(card); }
    } else {
      if (!pill.hidden) { finishPop(); pill.hidden = true; }
      land();
    }
    words();
  }

  function sync(): void {
    const cards = [...o.thread.querySelectorAll<HTMLElement>(".conversation-card")].filter(waitingCard);
    const next = cards[cards.length - 1] ?? null;
    if (next === card && card?.isConnected) { watchArea(); draw(); return; }
    const keep = place && card && next && cardKey(card) && cardKey(card) === cardKey(next);
    const scroll = card?.scrollTop ?? 0;
    land();
    if (card) watch?.unobserve(card);
    card = next;
    away = !!keep;
    if (card) {
      if (watch) watch.observe(card);
      if (keep) { lift(); card.scrollTop = scroll; }
      watchArea();
    }
    draw();
  }

  o.thread.addEventListener("click", event => {
    if (!place || !(event.target instanceof Element)) return;
    const close = event.target.closest(".card-close");
    if (!close || close !== card?.querySelector(CLOSE) || card.querySelector(":scope > .card-failure")) return;
    event.preventDefault();
    event.stopPropagation();
    land();
    openButton.focus({ preventScroll: true });
  }, { capture: true });
  openButton.addEventListener("click", () => (place ? land() : lift()));
  backButton.addEventListener("click", () => {
    const target = card;
    land();
    if (!target) return;
    releaseRichScroll(o.scroller);
    target.scrollIntoView({ block: "center" });
    target.classList.add("is-flash");
    setTimeout(() => target.classList.remove("is-flash"), FLASH_MS);
  });
  bindNavLayer(pill, () => { land(); openButton.focus({ preventScroll: true }); }, { active: () => !!place, restore: () => () => openButton.click() });
  const layout = (): void => { watchArea(); position(); };
  window.addEventListener("resize", layout);
  if (typeof IntersectionObserver !== "function") o.scroller.addEventListener("scroll", watchArea, { passive: true });
  if (typeof ResizeObserver === "function") {
    const resize = new ResizeObserver(layout);
    for (const node of [o.stage, o.scroller, pill]) resize.observe(node);
    const rows = new MutationObserver(changes => {
      for (const change of changes) {
        for (const node of change.addedNodes) if (node instanceof Element && node.matches(".pending-questions")) resize.observe(node);
        for (const node of change.removedNodes) if (node instanceof Element && node.matches(".pending-questions")) resize.unobserve(node);
      }
      layout();
    });
    rows.observe(o.stage, { childList: true });
    for (const row of o.stage.querySelectorAll(":scope > .pending-questions")) resize.observe(row);
    const dock = o.stage.querySelector(":scope > .ra-dock"), find = o.stage.previousElementSibling;
    if (dock) resize.observe(dock);
    if (find?.matches(".ra-find")) resize.observe(find);
  }

  let queued = false;
  const later = (): void => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; sync(); });
  };
  new MutationObserver(later).observe(o.thread, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-card-state", "class"] });
  sync();
  return { sync: later };
}
