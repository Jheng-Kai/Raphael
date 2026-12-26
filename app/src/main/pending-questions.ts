import { ownerQuestionBring } from "./api";
import { flushAnchor } from "./composer-edge";
import { describeError } from "./format";
import { onLocaleChange, t } from "./i18n";
import { readingArea } from "./reading-area";
import { releaseRichScroll } from "./message-rich";
import type { OwnerQuestion } from "./types";
import { btn, esc, ico, openMenu } from "./ui";

interface PendingQuestion { id: string; title: string; card?: HTMLElement }
export function mountPendingQuestions(thread: HTMLElement, scroller: HTMLElement, changed: () => Promise<void>, questions: () => readonly OwnerQuestion[] = () => [], reveal?: (turn: number) => Promise<void>, privateThread = false): { sync(): void } {
  const row = document.createElement("div");
  row.className = "pending-questions";
  row.hidden = true;
  scroller.before(row);
  let cards: PendingQuestion[] = [], busy = false, queued = false, stamp = "", failure = "";
  let brought: { id: string; turn: number } | undefined;
  const show = (card: HTMLElement): void => {
    releaseRichScroll(scroller);
    card.scrollIntoView({ block: "end", behavior: "instant" });
    card.focus({ preventScroll: true });
  };
  const readable = (card: HTMLElement, view: ReturnType<typeof readingArea>): boolean => {
    if (!view.height) return false;
    if (!privateThread) {
      const bounds = card.getBoundingClientRect();
      return bounds.bottom > view.top && bounds.top < view.bottom;
    }
    return [...card.querySelectorAll<HTMLElement>(".card-title, [data-owner-option], [data-owner-skip], [data-owner-answer-input]")].some(node => {
      const { top, bottom } = node.getBoundingClientRect();
      return bottom > top && top >= view.top && bottom <= view.bottom;
    });
  };
  const sync = (): void => {
    if (brought) {
      const moved = [...thread.querySelectorAll<HTMLElement>("[data-owner-question]")].find(card => card.dataset.ownerQuestion === brought!.id && Number(card.dataset.ownerTurn) === brought!.turn);
      if (moved) {
        brought = undefined;
        show(moved);
      }
    }
    const mounted = [...thread.querySelectorAll<HTMLElement>('[data-owner-kind="ask_owner"]')];
    const asked = mounted.filter(card => card.dataset.cardState === "asked");
    const viewport = asked.length ? readingArea(scroller) : undefined;
    cards = asked.filter(card => !readable(card, viewport!)).map(card => ({ id: card.dataset.ownerQuestion!, title: card.querySelector(".card-title")?.textContent ?? "", card }));
    for (const question of questions()) if (question.state === "asked" && question.kind === "ask_owner" && !mounted.some(card => card.dataset.ownerQuestion === question.id)) cards.push({ id: question.id, title: question.question });
    if (privateThread && !row.hidden && !cards.length && asked.length) {
      row.hidden = true;
      const expanded = readingArea(scroller);
      for (const card of asked) if (!readable(card, expanded)) cards.push({ id: card.dataset.ownerQuestion!, title: card.querySelector(".card-title")?.textContent ?? "", card });
    }
    row.hidden = !cards.length || !!scroller.closest("[hidden]");
    const title = cards[0]?.title ?? "";
    const label = t("ownerQuestion.waiting", { p0: cards.length });
    const next = JSON.stringify([cards.map(card => card.id), title, label, busy, failure]);
    if (stamp === next) return;
    stamp = next;
    row.innerHTML = btn(`${ico("chat")}<span class="pending-question-title">${esc(title)}</span><span class="pending-question-mark">${esc(label)}</span>${ico("down")}`, "sm pending-question", `${busy ? " disabled" : ""}${cards.length > 1 ? ' aria-haspopup="menu"' : ""}`) + `<p role="alert"${failure ? "" : " hidden"}>${esc(failure)}</p>`;
  };
  const schedule = (): void => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; sync(); });
  };
  async function bring(question: PendingQuestion): Promise<void> {
    const current = (): boolean => !!(question.card && thread.contains(question.card)) || questions().some(item => item.id === question.id);
    if (busy || !current()) return;
    if ((privateThread && Number(scroller.dataset.windowLater)) || question.card?.closest(".tn-asked")) {
      if (Number(scroller.dataset.windowLater)) scroller.dispatchEvent(new CustomEvent("conversation-latest"));
      const card = [...thread.querySelectorAll<HTMLElement>(".tn-asked [data-owner-question]")].find(item => item.dataset.ownerQuestion === question.id);
      if (card) show(card);
      schedule();
      return;
    }
    busy = true; failure = ""; sync();
    const id = question.id;
    try {
      const result = await ownerQuestionBring(id);
      if (!current()) return;
      brought = { id, turn: result.turn_id };
      await changed();
      await reveal?.(result.turn_id);
    } catch (error) {
      failure = describeError(error);
    } finally { busy = false; schedule(); }
  }
  row.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("button");
    if (!button || busy) return;
    if (cards.length === 1) void bring(cards[0]);
    else {
      const edge = flushAnchor(button.getBoundingClientRect());
      openMenu(button, cards.map(card => ({ value: card.id, label: card.title })), "", id => {
        const card = cards.find(item => item.id === id);
        if (card) void bring(card);
      }, undefined, [], { anchorRect: () => edge });
    }
  });
  scroller.addEventListener("scroll", schedule, { passive: true });
  new MutationObserver(schedule).observe(thread, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-card-state", "data-owner-turn"] });
  if (typeof ResizeObserver === "function") {
    const resize = new ResizeObserver(schedule);
    resize.observe(scroller); resize.observe(thread);
    const dock = scroller.parentElement?.querySelector(":scope > .ra-dock");
    if (dock) resize.observe(dock);
  }
  onLocaleChange(schedule);
  schedule();
  return { sync: schedule };
}
