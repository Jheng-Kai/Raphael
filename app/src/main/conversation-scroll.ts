import { onLocaleChange, t } from "./i18n";
import { followRichScroll, releaseRichScroll } from "./message-rich";
import { NEAR_BOTTOM_PX } from "./reading-area";
import { openUnread } from "./unread-divider";
import { unseenMessages } from "./unseen-messages";
import { iconButton } from "./ui";

export function passWheelUnder(head: HTMLElement, stage: HTMLElement): void {
  head.addEventListener("wheel", event => {
    if (event.ctrlKey || !event.deltaY) return;
    const under = stage.classList.contains("is-page") ? stage.querySelector<HTMLElement>(".rp-scroll") : stage.querySelector<HTMLElement>(":scope > .ra-scroll");
    if (!under || under.scrollHeight <= under.clientHeight) return;
    event.preventDefault();
    under.dispatchEvent(new WheelEvent("wheel", { deltaY: event.deltaY, deltaMode: event.deltaMode }));
    under.scrollTop += event.deltaY * (event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? under.clientHeight : 1);
  }, { passive: false });
}

export function mountConversationScroll<Row extends { id: number }>(scroller: HTMLElement, shown = () => true) {
  const stage = scroller.parentElement!;
  stage.insertAdjacentHTML("beforeend", iconButton("arrowDown", t("chat.latest"), ' hidden', "conversation-latest"));
  const button = stage.lastElementChild as HTMLButtonElement;
  const unseen = unseenMessages<Row>(scroller, button, shown);
  const dock = stage.querySelector<HTMLElement>(":scope > .ra-dock");
  scroller.tabIndex = 0;
  let nearBottom = true;
  const controller = new AbortController(), { signal } = controller;
  const observed = typeof IntersectionObserver === 'function';
  const showButton = (): void => {
    button.hidden = scroller.hidden || (!Number(scroller.dataset.windowLater) && nearBottom && !button.dataset.news);
  };
  const sync = (announce = observed): void => {
    if (!observed) nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= NEAR_BOTTOM_PX;
    unseen.refresh();
    showButton();
    if (announce) scroller.dispatchEvent(new CustomEvent("conversation-near-bottom", { detail: nearBottom && !Number(scroller.dataset.windowLater) }));
  };
  const position = (): void => {
    const under = dock?.offsetHeight ?? 0;
    stage.style.setProperty("--ra-dock", `${under}px`);
    button.style.bottom = `${Math.max(12, stage.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom + under + 5)}px`;
  };
  let intersection: IntersectionObserver | undefined, end: HTMLElement | undefined;
  if (observed) {
    end = document.createElement("span");
    end.className = 'conversation-end'; end.setAttribute('aria-hidden', 'true');
    end.style.cssText = 'display:block;height:0;pointer-events:none;position:relative;top:calc(var(--ra-dock, 0px) + var(--ra-foot, 0px))';
    scroller.append(end);
    intersection = new IntersectionObserver(entries => {
      nearBottom = entries[entries.length - 1]?.isIntersecting ?? true; sync();
    }, { root: scroller, rootMargin: `0px 0px ${NEAR_BOTTOM_PX}px 0px` });
    intersection.observe(end);
  }
  button.addEventListener("click", () => {
    scroller.dispatchEvent(new CustomEvent("conversation-latest"));
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }, { signal });
  let frame = 0;
  const schedule = (): void => {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; sync(observed && !!Number(scroller.dataset.windowLater)); });
  };
  scroller.addEventListener("scroll", () => { if (!observed || unseen.pending() || button.dataset.news) schedule(); }, { passive: true, signal });
  document.addEventListener("visibilitychange", schedule, { signal });
  const changes = new MutationObserver(schedule);
  changes.observe(scroller, { attributes: true, attributeFilter: ["hidden", "data-window-later"] });
  let resize: ResizeObserver | undefined;
  if (typeof ResizeObserver === "function") {
    resize = new ResizeObserver(() => { position(); if (!observed || unseen.pending() || button.dataset.news) schedule(); });
    if (!observed) for (const child of scroller.children) resize.observe(child);
    resize.observe(scroller); resize.observe(stage);
    if (dock) resize.observe(dock);
  }
  position();
  const stopLocale = onLocaleChange(unseen.label);
  sync();
  return Object.assign(() => {
    controller.abort(); stopLocale();
    changes.disconnect(); resize?.disconnect(); intersection?.disconnect();
    cancelAnimationFrame(frame); end?.remove(); button.remove();
  }, {
    locate: unseen.locate, first: unseen.first, reset: unseen.reset, refresh: () => sync(false),
    track(...args: Parameters<typeof unseen.track>) {
      unseen.track(...args);
      showButton();
    },
    open() {
      releaseRichScroll(scroller);
      if (!openUnread(scroller, unseen.first())) followRichScroll(scroller, true);
      nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= NEAR_BOTTOM_PX;
      unseen.opened();
      sync(false);
    },
  });
}
