import { cardHTML, cardFailure } from "./card";
import { core } from "./api";
import { onAvatarChange } from "./avatar";
import { faceHTML, RAPHAEL_ID } from "./members";
import { describeError } from "./format";
import { onLocaleChange, t } from "./i18n";
import type { MainEvent, PermissionCard } from "./types";
import { permissionCardHTML } from "./permission-card";
import { esc, toaster } from "./ui";
import { raphaelName } from "./raphael";

export interface BackgroundQuestion {
  id: string;
  task_id: number;
  member_id: number;
  prefix: string;
  text: string;
  tier: string | null;
  created_at_ms: number;
  expires_at_ms: number;
  permission?: PermissionCard;
}

export type AnswerStatus = "approved" | "denied" | "expired" | "cancelled" | "unknown" | string;

export interface Asker {
  face: string;
  name: string | null;
}

const RAPHAEL: Asker = {
  get face() {
    return faceHTML({ id: RAPHAEL_ID, name: "" }, 22, { cls: "bgq-face" });
  },
  name: null,
};

export function backgroundQuestionHTML(q: BackgroundQuestion, busy = false, asker: Asker = RAPHAEL): string {
  if (q.permission) return `<div data-bgq-card="${esc(q.id)}" data-task="${q.task_id}">${permissionCardHTML(q.permission, !busy, asker.name || raphaelName())}</div>`;
  const off = busy ? " disabled" : "";
  const ids = ` data-task="${q.task_id}" data-id="${esc(q.id)}"`;
  return cardHTML({ title: asker.name ? t("cards.permission", { p0: asker.name }) : t("perm.title"), status: "waiting", body: q.text,
    actions: `<button type="button" class="btn sm pri bgq-yes" data-bgq="yes"${ids}${off}>${esc(t("perm.once"))}</button>` +
      `<button type="button" class="btn sm" data-bgq="no"${ids}${off}>${esc(t("perm.deny"))}</button>`,
    cls: "bgq-card", attrs: ` data-bgq-card="${esc(q.id)}"`,
  });
}

export interface BackgroundQuestionsHost {
  memberId(): number;
  roomId?(): number | undefined;
  threadId?(): number | undefined;
  asker?(question?: BackgroundQuestion): Asker;
  changed?(): void;
}

export interface BackgroundQuestions {
  element: HTMLElement;
  load(): Promise<void>;
  reset(): void;
  dispose(): void;
  redraw(): void;
  follow(event: MainEvent): void;
  questions(): readonly BackgroundQuestion[];
}

const REFRESH_DELAY_MS = 120;

export function createBackgroundQuestions(host: BackgroundQuestionsHost): BackgroundQuestions {
  const element = document.createElement("div");
  element.className = "bgq-list";
  element.hidden = true;
  let shown: BackgroundQuestion[] = [];
  const answering = new Set<string>();
  let loads = 0, disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const drawn = new WeakMap<Element, string>();
  const markEdges = (): void => {
    element.toggleAttribute("data-above", element.scrollTop > 0);
    element.toggleAttribute("data-below", element.scrollTop + element.clientHeight < element.scrollHeight - 1);
  };
  const sized = typeof ResizeObserver === "function" ? new ResizeObserver(markEdges) : null;
  element.addEventListener("scroll", markEdges, { passive: true });
  sized?.observe(element);

  function draw(): void {
    if (disposed) return;
    const before = new Map<string, Element>();
    for (const card of [...element.children]) before.set((card as HTMLElement).dataset.bgqCard ?? "", card);
    const cards = shown.map((q) => {
      const html = backgroundQuestionHTML(q, answering.has(q.id), host.asker?.(q));
      const old = before.get(q.id);
      if (old && drawn.get(old) === html) return old;
      const made = document.createElement("template");
      made.innerHTML = html;
      const card = made.content.firstElementChild as HTMLElement;
      drawn.set(card, html);
      sized?.observe(card);
      return card;
    });
    const changed = cards.length !== before.size || cards.some((card, n) => element.children[n] !== card);
    if (changed) element.replaceChildren(...cards);
    element.hidden = shown.length === 0;
    if (changed) { markEdges(); host.changed?.(); }
  }

  function reset(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    loads++;
    shown = [];
    answering.clear();
    draw();
  }

  async function load(): Promise<void> {
    if (disposed) return;
    const mine = ++loads;
    try {
      const room = host.roomId?.();
      const next = await core<{ questions: BackgroundQuestion[] }>("background.questions.list", room === undefined ? { member_id: host.memberId() } : { room_id: room, ...(host.threadId?.() === undefined ? {} : { thread_id: host.threadId!() }) });
      if (mine !== loads) return;
      shown = next?.questions ?? [];
    } catch {
      if (mine !== loads) return;
    }
    draw();
  }

  async function answer(taskId: number, id: string, approved: boolean, choice?: string): Promise<void> {
    if (answering.has(id)) return;
    answering.add(id);
    draw();
    try {
      const permission = shown.find(q => q.id === id)?.permission;
      const reply = await core<{ status: AnswerStatus }>("background.answer", { task_id: taskId, question_id: id, approved,
        ...(permission ? { digest: permission.digest, always: choice === "perm-always", never: choice === "perm-never" } : {}) });
      if (reply.status === "approved_not_saved") toaster.info(t("perm.notSaved"));
      else if (reply.status !== "approved" && reply.status !== "denied") toaster.info(t("bgq.gone"));
    } catch (err) {
      const card = [...element.querySelectorAll<HTMLElement>("[data-bgq-card]")].find(card => card.dataset.bgqCard === id);
      const face = card?.matches(".conversation-card") ? card : card?.querySelector(":scope > .conversation-card") ?? null;
      if (!cardFailure(face, () => { void answer(taskId, id, approved, choice); })) toaster.info(describeError(err));
      answering.delete(id);
      card?.querySelectorAll<HTMLButtonElement>("button").forEach(button => { button.disabled = false; });
      return;
    }
    answering.delete(id);
    await load();
  }

  element.addEventListener("click", (e) => {
    const local = (e.target as Element | null)?.closest<HTMLButtonElement>('.permission-card [data-act]');
    if (local) {
      e.stopPropagation();
      if (local.disabled) return;
      const task = Number(local.closest<HTMLElement>("[data-task]")?.dataset.task);
      if (Number.isInteger(task)) void answer(task, local.dataset.card ?? "", ["perm-always", "perm-once"].includes(local.dataset.act ?? ""), local.dataset.act);
      return;
    }
    const button = (e.target as Element | null)?.closest<HTMLButtonElement>("[data-bgq]");
    if (!button || button.disabled) return;
    const taskId = Number(button.dataset.task);
    const id = button.dataset.id ?? "";
    if (!Number.isInteger(taskId) || !id) return;
    void answer(taskId, id, button.dataset.bgq === "yes");
  });

  function follow(event: MainEvent): void {
    if (event.type !== "WorkerChanged" || (event.state === "running" && !shown.some(question => question.task_id === event.task_id))) return;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void load();
    }, REFRESH_DELAY_MS);
  }

  const stopLocale = onLocaleChange(draw), stopAvatar = onAvatarChange(draw);
  function dispose(): void {
    disposed = true;
    sized?.disconnect();
    stopLocale(); stopAvatar(); reset();
  }

  return { element, load, reset, dispose, redraw: draw, follow, questions: () => shown };
}
