import { ownerQuestionBring } from "./api";
import { cardKey } from "./card";
import { describeError } from "./format";
import { onLocaleChange, t } from "./i18n";
import { releaseRichScroll } from "./message-rich";
import { memberColor, paintCountButton } from "./owner-bubble";
import { readingArea } from "./reading-area";
import type { OwnerQuestion } from "./types";
import { esc, ico, toaster } from "./ui";

type Target = { card?: HTMLElement; question?: OwnerQuestion; distance: number; below: boolean };

const waiting = (card: HTMLElement): boolean => card.dataset.cardState === "asked" ||
  !!card.querySelector(":scope > .card-failure[data-waiting], :scope > .card-head .card-status.is-waiting");

function readable(card: HTMLElement, box: DOMRect, view: ReturnType<typeof readingArea>): boolean {
  if (!view.height || box.bottom <= view.top || box.top >= view.bottom) return false;
  if (card.dataset.ownerKind !== "ask_owner") return true;
  return [...card.querySelectorAll(".card-title, [data-owner-option], [data-owner-skip], [data-owner-answer-input]")].some(node => {
    const { top, bottom } = node.getBoundingClientRect();
    return bottom > top && top >= view.top && bottom <= view.bottom;
  });
}

export function mountWaitingCards(o: {
  thread: HTMLElement;
  scroller: HTMLElement;
  memberOfCard(card?: HTMLElement, member?: number): Parameters<typeof memberColor>[0];
  questions(): readonly OwnerQuestion[];
  changed(): Promise<void>;
  reveal(turn: number): Promise<void>;
  leavePane?(): void;
  below?(question: OwnerQuestion): boolean;
}) {
  const { thread, scroller } = o, stage = scroller.parentElement!;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn waiting-cards";
  button.hidden = true;
  stage.append(button);
  let next: Target | undefined, busy = false, frame = 0;
  let brought: { id: string; turn: number } | undefined;

  function jump(card: HTMLElement): void {
    releaseRichScroll(scroller);
    const height = readingArea(scroller).height;
    const tall = height > 0 && card.getBoundingClientRect().height > height;
    card.scrollIntoView({ block: tall ? "start" : "center", behavior: "instant" });
    if (!card.hasAttribute("tabindex")) card.tabIndex = -1;
    card.focus({ preventScroll: true });
    card.classList.add("is-flash");
    setTimeout(() => card.classList.remove("is-flash"), 1200);
    schedule();
  }

  function sync(): void {
    frame = 0;
    const mounted = [...thread.querySelectorAll<HTMLElement>(".conversation-card")];
    const ids = new Set(mounted.map(card => card.dataset.ownerQuestion));
    const pending = o.questions().filter(question => question.state === "asked" && question.kind === "ask_owner");
    if (brought) {
      const { id, turn } = brought;
      const moved = mounted.find(card => card.dataset.ownerQuestion === id && (card.closest(".tn-asked") || Number(card.dataset.ownerTurn) === turn));
      if (moved || !pending.some(question => question.id === id)) brought = undefined;
      if (moved && waiting(moved)) jump(moved);
    }
    const targets = new Map<string | HTMLElement, Target>(), visible = new Set<string | HTMLElement>();
    let view: ReturnType<typeof readingArea> | undefined;
    for (const card of mounted) {
      if (!waiting(card) || card.closest("[hidden]")) continue;
      view ??= readingArea(scroller);
      const box = card.getBoundingClientRect();
      const key = card.dataset.ownerQuestion ?? cardKey(card) ?? card;
      if (readable(card, box, view)) { visible.add(key); targets.delete(key); continue; }
      if (visible.has(key) || targets.has(key)) continue;
      targets.set(key, { card, distance: Math.max(0, view.top - box.bottom, box.top - view.bottom), below: box.top + box.bottom >= view.top + view.bottom });
    }
    for (const question of pending) if (!ids.has(question.id)) {
      targets.set(question.id, { question, distance: Infinity, below: o.below?.(question) ?? true });
    }
    next = [...targets.values()].sort((a, b) => a.distance - b.distance)[0];
    button.hidden = !next || !!scroller.closest("[hidden]");
    if (!next || button.hidden) return;
    const direction = next.below ? "down" : "up";
    const label = t(targets.size === 1 ? "chat.waitingOne" : "chat.waitingMany", { p0: targets.size });
    if (button.dataset.direction !== direction || button.textContent !== label) {
      button.dataset.direction = direction;
      button.innerHTML = ico(next.below ? "arrowDown" : "arrowUp") + `<span>${esc(label)}</span>`;
    }
    paintCountButton(button, memberColor(o.memberOfCard(next.card, next.question?.member_id)));
    const bounds = stage.getBoundingClientRect(), rect = button.getBoundingClientRect();
    button.style.left = `${Math.round(bounds.left + (bounds.width - rect.width) / 2) - bounds.left}px`;
    const lower = latest?.getBoundingClientRect();
    if (lower?.height && rect.height && lower.top < rect.bottom) button.hidden = true;
  }

  function schedule(): void {
    if (!frame) frame = requestAnimationFrame(sync);
  }

  button.addEventListener("click", async () => {
    if (busy || !next) return;
    const { card, question } = next;
    o.leavePane?.();
    if (card && (!thread.contains(card) || !waiting(card))) return schedule();
    if (card && (card.dataset.ownerKind !== "ask_owner" || card.closest(".tn-asked"))) return jump(card);
    const id = question?.id ?? card!.dataset.ownerQuestion!;
    const current = () => !!thread.querySelector(`[data-owner-question="${CSS.escape(id)}"][data-card-state="asked"]`) || o.questions().some(item => item.id === id && item.state === "asked");
    if (!current()) return;
    busy = button.disabled = true;
    brought = undefined;
    try {
      const { turn_id: turn } = await ownerQuestionBring(id);
      if (!current()) return;
      await o.changed();
      if (!current()) return;
      await o.reveal(turn);
      if (!current()) return;
      if (Number(scroller.dataset.windowLater)) scroller.dispatchEvent(new CustomEvent("conversation-latest"));
      brought = { id, turn };
    } catch (error) {
      if (current()) toaster.info(describeError(error));
    } finally {
      busy = button.disabled = false;
      schedule();
    }
  });

  scroller.addEventListener("scroll", schedule, { passive: true });
  const observer = new MutationObserver(schedule);
  const latest = stage.querySelector(":scope > .conversation-latest");
  if (latest) observer.observe(latest, { attributes: true, attributeFilter: ["hidden", "style"] });
  observer.observe(thread, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-card-state", "class", "hidden", "data-owner-turn"] });
  observer.observe(scroller, { attributes: true, attributeFilter: ["hidden", "data-window-later"] });
  if (stage.parentElement) observer.observe(stage.parentElement, { attributes: true, attributeFilter: ["data-rz-view", "hidden"] });
  const resize = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
  if (resize) {
    for (const node of [stage, scroller, thread, stage.querySelector(":scope > .ra-dock"), stage.previousElementSibling]) if (node) resize.observe(node);
  }
  const off = onLocaleChange(schedule);
  schedule();
  return { sync: schedule, dispose() {
    observer.disconnect(); resize?.disconnect(); off();
    scroller.removeEventListener("scroll", schedule);
    cancelAnimationFrame(frame);
    button.remove();
  } };
}
