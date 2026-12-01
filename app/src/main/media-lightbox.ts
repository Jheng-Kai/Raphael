import { isTopLayer, registerDismissal } from "./dismissals";
import { t } from "./i18n";
import { copyButton, esc, headerCloseButton, iconButton } from "./ui";
import { copyStoredPicture } from "./picture-message";

let closing: (() => void) | null = null;
export const closeMediaLightbox = (): void => { closing?.(); };

export function openLightbox(origin: HTMLElement, label: string, body: string, options: { cls?: string; onClose?: () => void; reopen?: () => void } = {}): HTMLElement {
  closing?.();
  const scrim = document.createElement("div");
  scrim.className = "mb-scrim media-lightbox";
  scrim.setAttribute("role", "dialog");
  scrim.setAttribute("aria-modal", "true");
  scrim.setAttribute("aria-label", label || t("agent.viewImage"));
  scrim.innerHTML = `<div class="lb-card${options.cls ? ` ${options.cls}` : ""}">${body}${headerCloseButton(t("common.close"), ' data-lb="close"', "lb-close")}</div>`;
  const card = scrim.querySelector<HTMLElement>(".lb-card")!;
  let stopOutside = (): void => {};
  const close = (): void => {
    stopOutside();
    closing = null;
    options.onClose?.();
    scrim.remove();
    document.removeEventListener("keydown", onKey, true);
    origin.focus({ preventScroll: true });
  };
  const onKey = (ev: KeyboardEvent): void => {
    if (!isTopLayer(card)) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      close();
    }
  };
  scrim.addEventListener("click", (ev) => {
    if ((ev.target as Element).closest('[data-lb="close"]')) close();
  });
  document.addEventListener("keydown", onKey, true);
  document.body.append(scrim);
  closing = close;
  stopOutside = registerDismissal(card, close, undefined, undefined, {
    restore: () => options.reopen ?? (options.onClose ? undefined : () => { if (origin.isConnected) openLightbox(origin, label, body, options); }),
  });
  scrim.querySelector<HTMLElement>('[data-lb="close"]')?.focus();
  return card;
}

export function openMediaLightbox(button: HTMLElement, src: string): void {
  const title = button.dataset.title ?? "";
  const id = button.dataset.attachment ?? button.querySelector<HTMLElement>("[data-attachment]")?.dataset.attachment ?? "";
  const copy = id ? iconButton("copy", t("chat.copyImage"), ' data-lb="copy"', "lb-copy") : "";
  const card = openLightbox(button, title, `<img class="lb-img" src="${esc(src)}" alt="${esc(title)}">${copy}`);
  card.querySelector<HTMLElement>('[data-lb="copy"]')?.addEventListener("click", event => {
    const name = button.querySelector("img")?.getAttribute("alt") || title || undefined;
    void copyButton(event.currentTarget as HTMLElement, () => copyStoredPicture(id, name));
  });
}
