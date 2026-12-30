import { toaster } from "./ui";
import { t } from "./i18n";
import { RICH_POINT, type RichPoint } from "./message-rich";
import type { MessageQuote } from "./types";

function quote({ label, text }: RichPoint): MessageQuote {
  return { text, author: t("chat.aboutPoint", { p0: label }) };
}

export function mountOffers(thread: HTMLElement, take: (point: MessageQuote) => void, send: (choice: { text: string; quote: MessageQuote }) => Promise<void>, blocked: () => boolean) {
  let sending = false;
  thread.addEventListener(RICH_POINT, event => take(quote((event as CustomEvent<RichPoint>).detail)));
  thread.addEventListener("click", event => {
    const button = (event.target as Element).closest?.("button[data-choose]");
    const item = button?.closest<HTMLElement>("article[data-point]");
    if (!item || sending || !thread.contains(item)) return;
    if (blocked()) { toaster.info(t("chat.sendUnavailable")); return; }
    sending = true;
    const point = { label: item.dataset.point!, text: item.dataset.pointText! };
    void send({ text: t("chat.takeItem"), quote: quote(point) }).finally(() => { sending = false; });
  });
  return (): void => {
    for (const card of thread.querySelectorAll('.chat-message[data-reply] .rich-form:is(.message-products,.message-places,.message-flights,.message-hotels,.message-cars,.message-events)')) {
      const items = card.querySelectorAll<HTMLElement>("article[data-point]");
      const source = card.querySelector(".wx-foot")?.textContent;
      if (items.length < 2 && !(source && card.matches(".message-products,.message-flights,.message-hotels"))) continue;
      for (const item of items) {
        if (item.hasAttribute("data-sold-out") || item.querySelector("[data-choose]")) continue;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "btn sm";
        button.dataset.choose = "";
        button.textContent = t("chat.chooseItem");
        button.setAttribute("aria-label", button.textContent + " " + item.dataset.point);
        const link = item.querySelector(":is(.trip-fare, .trip-hotel .trip-cost, article) > a.message-link:last-child");
        if (link) {
          const links = document.createElement("span");
          links.className = "shop-links";
          link.replaceWith(links);
          links.append(link, button);
        } else (item.querySelector(".shop-links, .trip-fare, .trip-hotel .trip-cost") ?? item).append(button);
      }
    }
  };
}
