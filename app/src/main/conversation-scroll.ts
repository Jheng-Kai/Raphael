import { onLocaleChange, t } from "./i18n";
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

export function mountConversationScroll(scroller: HTMLElement): void {
  const stage = scroller.parentElement!;
  stage.insertAdjacentHTML("beforeend", iconButton("arrowDown", t("chat.latest"), ' hidden', "conversation-latest"));
  const button = stage.lastElementChild as HTMLButtonElement;
  const dock = stage.querySelector<HTMLElement>(":scope > .ra-dock");
  scroller.tabIndex = 0;
  let nearBottom = true;
  const observed = typeof IntersectionObserver === 'function';
  const sync = (announce = observed): void => {
    if (!observed) nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 80;
    button.hidden = scroller.hidden || (!Number(scroller.dataset.windowLater) && nearBottom);
    if (button.hidden) delete button.dataset.news;
    if (announce) scroller.dispatchEvent(new CustomEvent("conversation-near-bottom", { detail: nearBottom && !Number(scroller.dataset.windowLater) }));
  };
  const position = (): void => {
    const under = dock?.offsetHeight ?? 0;
    stage.style.setProperty("--ra-dock", `${under}px`);
    button.style.bottom = `${Math.max(12, stage.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom + under + 12)}px`;
  };
  if (observed) {
    const end = document.createElement('span');
    end.className = 'conversation-end'; end.setAttribute('aria-hidden', 'true');
    end.style.cssText = 'display:block;height:1px;pointer-events:none;position:relative;top:var(--ra-dock,0px)';
    scroller.append(end);
    new IntersectionObserver(entries => {
      nearBottom = entries[entries.length - 1]?.isIntersecting ?? true; sync();
    }, { root: scroller, rootMargin: '0px 0px 80px 0px' }).observe(end);
  }
  scroller.addEventListener("conversation-news", () => { if (!button.hidden) button.dataset.news = ""; });
  button.addEventListener("click", () => {
    scroller.dispatchEvent(new CustomEvent("conversation-latest"));
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  });
  let queued = false;
  const schedule = (): void => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; sync(observed && !!Number(scroller.dataset.windowLater)); });
  };
  if (!observed) scroller.addEventListener("scroll", schedule, { passive: true });
  new MutationObserver(schedule).observe(scroller, { attributes: true, attributeFilter: ["hidden", "data-window-later"] });
  if (typeof ResizeObserver === "function") {
    const resize = new ResizeObserver(position);
    resize.observe(scroller); resize.observe(stage);
    if (dock) resize.observe(dock);
  }
  position();
  onLocaleChange(() => { button.setAttribute("aria-label", t("chat.latest")); button.title = t("chat.latest"); });
  sync();
}
