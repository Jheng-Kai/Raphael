import { trapDialogTab } from "./dialog-focus";
import { isTopLayer, registerDismissal } from "./dismissals";
import { t } from "./i18n";
import { copyButton, esc, headerCloseButton, iconButton } from "./ui";
import { copyStoredPicture } from "./picture-message";
import { ARROW_PX, ZOOM_IN_MOST, ZOOM_STEP, wheelFactor, wheelPixels } from "./diagram-zoom";
import { pictureFeedback } from "./picture-feedback";
import { forgetPicture, isKept, knownMediaUrl, mediaUrl, STORED_ID } from "./media-cache";
import { core } from "./api";

const PRESS_ZOOM_LEAST = 2;
const DRAG_SLOP = 4;
const PICTURES = '[data-act="attachment-image"], [data-act="lightbox"], .cmp-pic';

const pictureSrc = (button: HTMLElement): string => button.querySelector("img")?.getAttribute("src") ?? "";
const pictureId = (button: HTMLElement): string => button.dataset.attachment ?? button.querySelector<HTMLElement>("[data-attachment]")?.dataset.attachment ?? "";

const knownSrc = (button: HTMLElement): string => {
  const id = pictureId(button);
  return STORED_ID.test(id) ? knownMediaUrl(id) ?? "" : pictureSrc(button);
};
const readStored = (id: string): Promise<{ mime: string; data: string }> => core("attachments.get", { id });

function samePictures(button: HTMLElement): HTMLElement[] {
  const waiting = button.closest<HTMLElement>(".cmp-file");
  if (waiting) return [...waiting.querySelectorAll<HTMLElement>(".cmp-pic")];
  const message = button.closest<HTMLElement>('.me, li[data-room-message], li[data-side-message]');
  const line = message ? null : button.closest<HTMLElement>("li[data-id]");
  const lines = message ? [message] : line?.parentElement ? [...line.parentElement.children].filter(item => item instanceof HTMLElement && item.dataset.id === line.dataset.id) : [];
  return lines.flatMap(item => [...item.querySelectorAll<HTMLElement>(PICTURES)]).filter(picture => message || !picture.closest(".me"));
}

const turnLabel = (side: "prev" | "next"): string => t(side === "prev" ? "agent.previousImage" : "agent.nextImage");
const edgeButton = (side: "prev" | "next"): string =>
  `<button type="button" class="btn lb-edge lb-${side}" data-lb="${side}" aria-label="${esc(turnLabel(side))}"></button>`;

let closing: (() => void) | null = null;
export const closeMediaLightbox = (): void => { closing?.(); };

export function openLightbox(origin: HTMLElement, label: string, body: string, options: { cls?: string; onClose?: () => void; reopen?: () => void; returnFocus?: () => HTMLElement } = {}): HTMLElement {
  closing?.();
  const scrim = document.createElement("div");
  scrim.className = "mb-scrim media-lightbox";
  scrim.setAttribute("role", "dialog");
  scrim.setAttribute("aria-modal", "true");
  scrim.setAttribute("aria-label", label || t("agent.viewImage"));
  scrim.innerHTML = `<div class="lb-card${options.cls ? ` ${options.cls}` : ""}" tabindex="-1">${body}${headerCloseButton(t("common.close"), ' data-lb="close"', "lb-close")}</div>`;
  const card = scrim.querySelector<HTMLElement>(".lb-card")!;
  let stopOutside = (): void => {};
  const close = (): void => {
    stopOutside();
    closing = null;
    options.onClose?.();
    scrim.remove();
    document.removeEventListener("keydown", onKey, true);
    (options.returnFocus?.() ?? origin).focus({ preventScroll: true });
  };
  const onKey = (ev: KeyboardEvent): void => {
    if (!isTopLayer(card)) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      close();
    } else if (ev.key === "Tab") {
      trapDialogTab(ev, card);
    }
  };
  scrim.addEventListener("click", (ev) => {
    if ((ev.target as Element).closest('[data-lb="close"]')) close();
  });
  document.addEventListener("keydown", onKey, true);
  scrim.addEventListener("wheel", event => { if (event.ctrlKey) event.preventDefault(); }, { passive: false });
  document.body.append(scrim);
  closing = close;
  stopOutside = registerDismissal(card, close, undefined, undefined, {
    restore: () => options.reopen ?? (options.onClose ? undefined : () => { if (origin.isConnected) openLightbox(origin, label, body, options); }),
  });
  scrim.querySelector<HTMLElement>('[data-lb="close"]')?.focus();
  return card;
}

export async function showFilePicture(button: HTMLElement, name: string, mime: string, data: ArrayBuffer, signal: AbortSignal, back: () => void): Promise<void> {
  const url = URL.createObjectURL(new Blob([data], { type: mime }));
  const image = new Image();
  const cancel = () => { image.removeAttribute("src"); URL.revokeObjectURL(url); };
  signal.addEventListener("abort", cancel, { once: true });
  image.src = url;
  await image.decode();
  if (signal.aborted) return;
  signal.removeEventListener("abort", cancel);
  back();
  openMediaLightbox(button, { url, name });
}

export function openMediaLightbox(button: HTMLElement, source: string | { url: string; name: string }, load?: (id: string) => Promise<string | undefined>, pictures = samePictures(button), at = pictures.indexOf(button)): void {
  const file = typeof source === "object" ? source : undefined;
  let src = typeof source === "string" ? source : source.url;
  const multiple = !file && at >= 0 && pictures.length > 1;
  const bar = multiple ? `<div class="lb-foot">${iconButton("left", turnLabel("prev"), ' data-lb="prev"')}<span role="status"></span>${iconButton("right", turnLabel("next"), ' data-lb="next"')}</div>` : "";
  const page = document.documentElement.dataset;
  let tone: string | undefined;
  const card = openLightbox(button, button.dataset.title ?? "", `<img class="lb-img" alt="">${bar}`, {
    onClose: () => {
      if (file) URL.revokeObjectURL(file.url);
      if (tone) page.pageTone = tone; else delete page.pageTone;
    },
    reopen: file ? () => button.click() : () => openMediaLightbox(button, src, load, pictures, at),
    returnFocus: () => button,
  });
  tone = page.pageTone;
  page.pageTone = "dark";
  const img = card.querySelector<HTMLImageElement>(".lb-img")!, close = card.querySelector<HTMLButtonElement>(".lb-close")!;
  const foot = card.querySelector<HTMLElement>(".lb-foot");
  const resetZoom = zoomPicture(card, img);
  const beside = (side: string): HTMLElement | undefined => pictures[at + (side === "prev" ? -1 : 1)];
  const updateSide = (side: "prev" | "next"): void => {
    const picture = beside(side), strip = `.lb-edge[data-lb="${side}"]`;
    foot!.querySelector<HTMLButtonElement>(`[data-lb="${side}"]`)!.disabled = !picture;
    if (!picture) { card.querySelector(strip)?.remove(); return; }
    if (!card.querySelector(strip)) {
      if (side === "prev") card.insertAdjacentHTML("afterbegin", edgeButton(side));
      else img.insertAdjacentHTML("beforebegin", edgeButton(side));
    }
    const edge = card.querySelector(strip)!, known = knownSrc(picture);
    const peek = (shown: string): void => {
      if (beside(side) !== picture) return;
      const image = new Image();
      image.alt = "";
      image.src = shown;
      edge.replaceChildren(image);
    };
    edge.replaceChildren();
    if (known) peek(known);
    else if (load && STORED_ID.test(pictureId(picture))) {
      if (!picture.querySelector(".picture-error")) void load(pictureId(picture)).then(url => { if (url) peek(url); }, () => {});
    } else void mediaUrl(pictureId(picture), readStored).then(peek, () => {});
  };
  let turn = 0;
  const name = (): string => file?.name || button.dataset.title || button.querySelector("img")?.alt || "";
  const showRetry = (loading = false): void => {
    resetZoom();
    img.hidden = true;
    img.removeAttribute("src");
    let retry = card.querySelector<HTMLButtonElement>('[data-lb="retry"]');
    if (!retry) {
      retry = document.createElement("button");
      retry.type = "button";
      retry.className = "btn lb-retry";
      retry.dataset.lb = "retry";
      img.after(retry);
      retry.addEventListener("click", function () { if (!this.hasAttribute("aria-busy")) showRetry(true); });
    }
    pictureFeedback(retry, name(), loading ? "loading" : "failed");
    if (!loading) return;
    const mine = ++turn, id = pictureId(button);
    void (load ? load(id) : mediaUrl(id, readStored)).then(url => {
      if (mine !== turn || !card.isConnected) return;
      if (!url) { showRetry(); return; }
      src = url;
      resetZoom();
      draw();
    }, () => { if (mine === turn && card.isConnected) showRetry(); });
  };
  img.addEventListener("error", () => {
    const id = pictureId(button);
    if (!card.isConnected || !STORED_ID.test(id) || !src || img.getAttribute("src") !== src) return;
    forgetPicture(id, src);
    src = "";
    showRetry();
  });
  const draw = (): void => {
    const focused = document.activeElement, title = name(), id = pictureId(button);
    card.parentElement!.setAttribute("aria-label", title || t("agent.viewImage"));
    img.alt = title;
    const retry = card.querySelector('[data-lb="retry"]');
    if (retry && retry === focused) close.focus();
    retry?.remove();
    if (!src && STORED_ID.test(id)) showRetry(!!load);
    else { img.hidden = false; img.src = src; }
    card.querySelector(".lb-copy")?.remove();
    if (id) {
      close.insertAdjacentHTML("beforebegin", iconButton("copy", t("chat.copyImage"), ' data-lb="copy"', "lb-copy"));
      const copy = card.querySelector<HTMLElement>(".lb-copy")!;
      const name = button.querySelector("img")?.getAttribute("alt") || title || undefined;
      copy.addEventListener("click", () => { void copyButton(copy, () => copyStoredPicture(id, name)); });
    }
    if (!foot) return;
    foot.querySelector("span")!.textContent = `${at + 1} / ${pictures.length}`;
    updateSide("prev");
    updateSide("next");
    if (focused?.matches(".lb-foot button:disabled")) foot.querySelector<HTMLButtonElement>("button:not(:disabled)")!.focus();
    else if (focused && !focused.isConnected) (focused.matches(".lb-copy") ? card.querySelector<HTMLElement>(".lb-copy") ?? close : close).focus();
  };
  draw();
  const step = (side: string): void => {
    const next = beside(side);
    if (!foot || !next) return;
    const mine = ++turn;
    const show = (shown: string): void => {
      if (mine !== turn || !card.isConnected) return;
      button = next;
      src = shown;
      at = pictures.indexOf(next);
      card.parentElement!.classList.add("again");
      resetZoom();
      draw();
    };
    const known = knownSrc(next), id = pictureId(next);
    if (load && STORED_ID.test(id) && (!isKept(id) || next.querySelector(".picture-error"))) show("");
    else if (known || !STORED_ID.test(id)) show(known);
    else void mediaUrl(id, readStored).then(show, () => show(""));
  };
  card.addEventListener("click", event => {
    const side = (event.target as Element).closest<HTMLElement>('[data-lb="prev"], [data-lb="next"]')?.dataset.lb;
    if (side) step(side);
  });
  card.addEventListener("keydown", event => {
    if (event.ctrlKey || event.metaKey || event.altKey || card.hasAttribute("data-zoomed")) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    step(event.key === "ArrowLeft" ? "prev" : "next");
  });
}

export function zoomPicture(card: HTMLElement, img: HTMLImageElement): () => void {
  let scale = 1, x = 0, y = 0, dragged = false;
  let held: { id: number; x: number; y: number; fromX: number; fromY: number } | null = null;
  let loaded = false;
  img.addEventListener("load", () => { loaded = true; });
  img.addEventListener("error", () => { loaded = false; });
  const ready = (): boolean => loaded && !img.hidden && !!img.getAttribute("src");
  const own = (): number => img.naturalWidth / img.clientWidth || 1;
  const most = (): number => Math.max(ZOOM_IN_MOST, own());
  const room = (): { left: number; top: number; width: number; height: number } => {
    const box = card.getBoundingClientRect(), around = getComputedStyle(card.parentElement!);
    const above = parseFloat(around.paddingTop) || 0, below = parseFloat(around.paddingBottom) || 0;
    return { left: -box.left, top: above - box.top, width: window.innerWidth, height: window.innerHeight - above - below };
  };
  const within = (offset: number, size: number, start: number, space: number): number =>
    size > space ? Math.min(start, Math.max(start + space - size, offset)) : start + (space - size) / 2;
  const set = (next: number, nx: number, ny: number, eased = false): void => {
    scale = Math.min(most(), Math.max(1, next));
    if (scale > 1) {
      const space = room();
      x = within(nx, card.clientWidth * scale, space.left, space.width);
      y = within(ny, card.clientHeight * scale, space.top, space.height);
    } else x = y = 0;
    const shape = scale > 1 ? `translate(${x}px, ${y}px) scale(${scale})` : "";
    card.toggleAttribute("data-eased", eased && shape !== img.style.transform);
    img.style.transform = shape;
    card.toggleAttribute("data-zoomed", scale > 1);
    if (scale > 1 && card.querySelector(".lb-edge:focus")) card.querySelector<HTMLElement>('[data-lb="close"]')?.focus();
  };
  const zoomAt = (factor: number, px: number, py: number, eased = false): void => {
    const next = Math.min(most(), Math.max(1, scale * factor)), ratio = next / scale;
    set(next, px - (px - x) * ratio, py - (py - y) * ratio, eased);
  };
  const pressZoom = (): number => {
    const space = room(), fit = Math.min(space.width / card.clientWidth, space.height / card.clientHeight);
    return Math.min(most(), Math.max(PRESS_ZOOM_LEAST, own(), fit || 1));
  };
  const at = (event: MouseEvent): [number, number] => {
    const box = card.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  };
  const middle = (): [number, number] => [card.clientWidth / 2, card.clientHeight / 2];
  card.parentElement!.addEventListener("wheel", event => {
    event.preventDefault();
    if (!ready()) return;
    if (event.ctrlKey) { zoomAt(wheelFactor(event, card.clientHeight), ...at(event)); return; }
    if (scale === 1) return;
    const pixels = (delta: number): number => wheelPixels(delta, event.deltaMode, card.clientHeight);
    const turned = event.shiftKey && !event.deltaX;
    set(scale, x - pixels(turned ? event.deltaY : event.deltaX), y - pixels(turned ? 0 : event.deltaY));
  }, { passive: false });
  img.addEventListener("click", event => {
    if (!ready() || dragged) return;
    if (scale > 1) set(1, 0, 0, true);
    else zoomAt(pressZoom(), ...at(event), true);
  });
  img.addEventListener("transitionend", () => card.removeAttribute("data-eased"));
  img.addEventListener("dragstart", event => { if (scale > 1) event.preventDefault(); });
  img.addEventListener("pointerdown", event => {
    if (event.button !== 0 || held) return;
    dragged = false;
    if (scale > 1) event.preventDefault();
    try { img.setPointerCapture(event.pointerId); } catch { }
    held = { id: event.pointerId, x: event.clientX, y: event.clientY, fromX: event.clientX, fromY: event.clientY };
  });
  img.addEventListener("pointermove", event => {
    if (!held || event.pointerId !== held.id) return;
    if (!dragged && Math.hypot(event.clientX - held.fromX, event.clientY - held.fromY) <= DRAG_SLOP) return;
    dragged = true;
    if (scale === 1) return;
    const dx = event.clientX - held.x, dy = event.clientY - held.y;
    held = { ...held, x: event.clientX, y: event.clientY };
    card.dataset.panning = "";
    set(scale, x + dx, y + dy);
  });
  const drop = (event: PointerEvent): void => {
    if (!held || event.pointerId !== held.id) return;
    held = null;
    delete card.dataset.panning;
  };
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"] as const) img.addEventListener(name, drop);
  card.addEventListener("keydown", event => {
    if (!ready() || event.ctrlKey || event.metaKey || event.altKey) return;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-ARROW_PX, 0], ArrowRight: [ARROW_PX, 0], ArrowUp: [0, -ARROW_PX], ArrowDown: [0, ARROW_PX] };
    if (event.key === "+" || event.key === "=") zoomAt(ZOOM_STEP, ...middle());
    else if (event.key === "-" || event.key === "_") zoomAt(1 / ZOOM_STEP, ...middle());
    else if (event.key === "0") set(1, 0, 0, true);
    else if (moves[event.key] && scale > 1) set(scale, x + moves[event.key]![0], y + moves[event.key]![1]);
    else return;
    event.preventDefault();
  });
  return () => {
    loaded = false;
    if (held && img.hasPointerCapture(held.id)) img.releasePointerCapture(held.id);
    held = null;
    delete card.dataset.panning;
    set(1, 0, 0);
  };
}
