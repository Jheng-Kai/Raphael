import "./proactive.css";
import * as api from "./api";
import { cardFailure } from "./card";
import { describeError } from "./format";
import { onLocaleChange, t } from "./i18n";
import { offerRoutine } from "./member-dialogs";
import { readPanelWork, type PanelWork } from "./member-panel-work";
import { RAPHAEL_ID } from "./members";
import { PANES, entryState, paneHTML, tabsHTML, taskPillHTML, type ProactivePane, type ProactiveView } from "./proactive-panes";
import { raphaelName } from "./raphael";
import { lightHTML } from "./sidebar-light";
import type { AgentTurn, MainEvent, ProactiveOverview, ProactiveProposal, ProactiveTask } from "./types";
import { esc, iconButton, patchHTML, reducedMotion, toaster } from "./ui";

export type { ProactiveView } from "./proactive-panes";
const CHEER_MS = 1900;

export interface ProactiveHost {
  el: HTMLElement;
  head: HTMLElement;
  trigger: HTMLElement;
  headLeft: HTMLElement;
  column: HTMLElement;
  scroller: HTMLElement;
  sidebarTop: HTMLElement | null;
  ready(): boolean;
  inRaphael(): boolean;
  shown(): boolean;
  conversation(): number | undefined;
  mainConversation(): number | undefined;
  feedUnread(): boolean;
  face(id: number, size: number): string;
  openConversation(conversation: number): void;
  openRaphael(): void;
  openMember(id: number): void;
  openPage(page: { id: string; title: string; conversation?: number; turn: number }): void;
  redraw(): void;
  refresh(): void;
}

export interface Proactive {
  view(): ProactiveView;
  go(view: ProactiveView): void;
  draw(): void;
  load(): Promise<void>;
  follow(event: MainEvent): void;
  overview(): ProactiveOverview | null;
  taskOf(conversation: number | undefined): ProactiveTask | undefined;
  nextStep(conversation: number | undefined, index: number): Promise<void> | null;
  click(event: MouseEvent): boolean;
  cheering(taskId: number): boolean;
  answering(key: string): boolean;
  stamp(turn: AgentTurn): string;
  leavePane(): void;
}

export function createProactive(host: ProactiveHost): Proactive {
  let overview: ProactiveOverview | null = null;
  let view: ProactiveView = "feed";
  let from: ProactiveView = "tasks";
  let loads = 0;
  let work: PanelWork | null = null;
  let workFailed = false;
  const cheers = new Set<number>();
  const leaving = new Set<number>();
  const busy = new Set<string>();
  const states = new Map<number, string>();
  const extra = new Map<number, ProactiveTask>();

  const nav = document.createElement("div");
  nav.className = "rz-nav"; nav.hidden = true;
  const tabs = document.createElement("span");
  tabs.className = "rz-tabs"; tabs.setAttribute("role", "tablist");
  nav.append(tabs);
  const pill = document.createElement("span");
  pill.className = "rz-task-pill"; pill.hidden = true;
  host.head.append(nav, pill);
  const made = document.createElement("template");
  made.innerHTML = iconButton("arrowLeft", t("proactive.back"), ' data-rz="back" hidden', "ra-tool rz-back");
  const backButton = made.content.firstElementChild as HTMLElement;
  host.headLeft.prepend(backButton);
  const panes = Object.fromEntries(PANES.map(id => {
    const pane = document.createElement("div");
    pane.className = "rz-pane"; pane.dataset.view = id; pane.hidden = true;
    host.column.append(pane);
    return [id, pane];
  })) as unknown as Record<ProactivePane, HTMLElement>;
  const entry = document.createElement("button");
  entry.type = "button"; entry.className = "rz-entry"; entry.hidden = true;
  host.sidebarTop?.prepend(entry);

  const allTasks = (): ProactiveTask[] => [...(overview?.active ?? []), ...(overview?.ended ?? []), ...extra.values()];
  const taskOf = (conversation: number | undefined): ProactiveTask | undefined =>
    conversation === undefined ? undefined : allTasks().find(task => task.conversation_id === conversation);
  const taskById = (id: number): ProactiveTask | undefined => allTasks().find(task => task.id === id);
  const shownTask = (): ProactiveTask | undefined => host.inRaphael() ? taskOf(host.conversation()) : undefined;

  function note(next: ProactiveOverview): void {
    for (const task of [...next.active, ...next.ended]) {
      const before = states.get(task.id);
      if (task.state === "done" && (before === "running" || before === "needs") && !reducedMotion()) cheer(task.id);
      states.set(task.id, task.state);
      extra.delete(task.id);
    }
  }

  function cheer(id: number): void {
    cheers.add(id); leaving.add(id);
    queueMicrotask(() => burst(id));
    setTimeout(() => { cheers.delete(id); leaving.delete(id); host.redraw(); draw(); }, CHEER_MS);
  }

  function burst(id: number): void {
    const ring = shownTask()?.id === id && !pill.hidden ? pill.querySelector<HTMLElement>(".rz-ring") : null;
    if (!ring) return;
    const box = ring.getBoundingClientRect();
    const drops = document.createElement("span");
    drops.className = "rz-burst";
    drops.style.left = `${box.left + box.width / 2}px`; drops.style.top = `${box.top + box.height / 2}px`;
    drops.innerHTML = "<b></b>" + Array.from({ length: 9 }, (_, index) => `<i style="--a:${index * 40 + 8}deg;--d:${22 + (index % 3) * 7}px;--w:${index * 22}ms"></i>`).join("");
    document.body.append(drops);
    pill.classList.add("is-cheer");
    setTimeout(() => { drops.remove(); pill.classList.remove("is-cheer"); }, 1100);
  }

  async function load(): Promise<void> {
    const mine = ++loads;
    try {
      const next = await api.core<ProactiveOverview>("proactive.overview");
      if (mine !== loads || !next || !Array.isArray(next.active)) return;
      note(next); overview = next;
    } catch {
      if (mine !== loads) return;
    }
    draw();
    host.redraw();
  }

  async function loadLibrary(): Promise<void> {
    try { work = await readPanelWork(RAPHAEL_ID); workFailed = false; }
    catch { workFailed = true; }
    if (view === "library") draw();
  }

  function drawEntry(): void {
    const { light, words } = entryState(overview, host.inRaphael(), host.feedUnread());
    patchHTML(entry, `${host.face(RAPHAEL_ID, 22)}<b>${esc(raphaelName())}</b>${lightHTML(light === "wait" ? "waiting" : light ? "message" : null)}`);
    if (entry.title !== words) { entry.title = words; entry.setAttribute("aria-label", words); }
    entry.hidden = !host.ready();
    entry.setAttribute("aria-current", String(host.inRaphael() && host.shown()));
    entry.dataset.light = light;
  }

  function draw(): void {
    const raphael = host.inRaphael(), task = shownTask();
    const mode = !raphael ? "" : task ? "task" : "nav";
    if (mode) host.head.dataset.rz = mode; else delete host.head.dataset.rz;
    nav.hidden = mode !== "nav"; pill.hidden = mode !== "task"; backButton.hidden = mode !== "task";
    if (mode === "nav") { if (host.trigger.parentElement !== nav) nav.prepend(host.trigger); }
    else if (host.trigger.parentElement !== host.head) host.head.prepend(host.trigger);
    const pane = mode === "nav" && view !== "feed" ? view : null;
    if (pane) host.el.dataset.rzView = pane; else delete host.el.dataset.rzView;
    if (mode === "nav") {
      tabs.setAttribute("aria-label", raphaelName());
      patchHTML(tabs, tabsHTML(view, overview, host.feedUnread()));
    }
    if (task) {
      patchHTML(pill, taskPillHTML(task));
      backButton.title = t("proactive.back"); backButton.setAttribute("aria-label", t("proactive.back"));
    }
    const data = { overview, work, workFailed, busy: (key: string) => busy.has(key), leaving: (id: number) => leaving.has(id), face: host.face };
    for (const id of PANES) {
      panes[id].hidden = pane !== id;
      if (pane === id) patchHTML(panes[id], paneHTML(id, data));
    }
    drawEntry();
  }

  function go(next: ProactiveView): void {
    const main = host.mainConversation();
    view = next;
    if (shownTask() && main !== undefined) host.openConversation(main);
    if (next === "library") void loadLibrary();
    draw();
    if (next === "feed") host.scroller.dispatchEvent(new CustomEvent("conversation-latest"));
    host.scroller.scrollTop = next === "feed" ? host.scroller.scrollHeight : 0;
  }

  function openTask(task: ProactiveTask, origin: ProactiveView): void {
    from = origin;
    if (!taskById(task.id)) extra.set(task.id, task);
    host.openConversation(task.conversation_id);
    draw();
  }

  async function act(key: string, run: () => Promise<unknown>, card?: Element | null): Promise<void> {
    if (busy.has(key)) return;
    busy.add(key); host.redraw(); draw();
    try { await run(); }
    catch (error) { if (!cardFailure(card ?? null, () => { void act(key, run, card); })) toaster.info(describeError(error)); }
    busy.delete(key);
    await load();
    host.refresh();
  }

  async function openIdea(id: number): Promise<void> {
    if (!overview?.proposals.some(proposal => proposal.id === id)) return;
    await act(`idea:${id}`, async () => {
      const opened = await api.core<{ task?: ProactiveTask; routine?: NonNullable<ProactiveProposal["routine"]> }>("proactive.proposal_open", { id });
      if (opened.task) { openTask(opened.task, "ideas"); return; }
      const routine = opened.routine;
      if (!routine || !(await offerRoutine({ title: routine.title, prompt: routine.prompt, schedule: routine.schedule }))) return;
      await api.routinesCreate({ member_id: routine.member_id, title: routine.title, prompt: routine.prompt, schedule: routine.schedule, when: null });
      await api.core("proactive.proposal_settle", { id });
    });
  }

  function openFile(id: string): void {
    const file = work?.files.find(item => item.id === id);
    if (!file) return;
    const unavailable = (): void => { toaster.info(t("agent.fileUnavailable")); };
    if (file.kind === "page" && file.turn_id) host.openPage({ id: file.id.replace(/^page:/, ""), title: file.title, conversation: file.conversation_id ?? undefined, turn: file.turn_id });
    else if (file.attachment_id) void api.openAttachment(file.attachment_id).catch(unavailable);
    else void api.openLibraryFile(RAPHAEL_ID, file.id).catch(unavailable);
  }

  function answerQuestion(button: HTMLElement, holder: HTMLElement): void {
    const local = button.closest<HTMLElement>(".permission-card [data-act]");
    const task = Number((local ? local.closest<HTMLElement>("[data-task]") : button)?.dataset.task);
    const id = local ? local.dataset.card ?? "" : button.dataset.id ?? "";
    if (!Number.isInteger(task) || !id) return;
    const choice = local?.dataset.act;
    const approved = local ? choice === "perm-always" || choice === "perm-once" : button.dataset.bgq === "yes";
    const digest = holder.querySelector<HTMLElement>("[data-digest]")?.dataset.digest;
    void act(holder.dataset.rzKey ?? `question:${id}`, async () => {
      const reply = await api.core<{ status: string }>("background.answer", { task_id: task, question_id: id, approved,
        ...(local && digest ? { digest, always: choice === "perm-always", never: choice === "perm-never" } : {}) });
      if (reply.status !== "approved" && reply.status !== "denied") toaster.info(t("bgq.gone"));
    }, holder.querySelector(".conversation-card"));
  }

  function click(event: MouseEvent): boolean {
    const target = event.target as Element;
    const question = target.closest<HTMLElement>('[data-rz-waiting="question"]');
    const answer = question ? target.closest<HTMLElement>(".permission-card [data-act], [data-bgq]") : null;
    if (question && answer) {
      if (!(answer as HTMLButtonElement).disabled) answerQuestion(answer, question);
      return true;
    }
    const control = target.closest<HTMLElement>("[data-rz]");
    if (!control || (control as HTMLButtonElement).disabled) return false;
    const taskId = Number(control.dataset.task), stepId = Number(control.dataset.step);
    const card = control.closest(".conversation-card");
    const step = (method: string, more: object): void => { void act(`${taskId}:${stepId}`, () => api.core(method, { task_id: taskId, ...more }), card); };
    switch (control.dataset.rz) {
      case "view": go(control.dataset.view as ProactiveView); break;
      case "back": go(from); break;
      case "dismiss": void act(`idea:${control.dataset.idea}`, () => api.core("proactive.proposal_dismiss", { id: Number(control.dataset.idea) })); break;
      case "idea": void openIdea(Number(control.dataset.idea)); break;
      case "open-ideas": go("ideas"); break;
      case "task": { const task = taskById(taskId); if (task) openTask(task, "tasks"); break; }
      case "open-task": {
        const known = taskById(taskId), conversation = Number(control.dataset.conversation);
        if (known) openTask(known, "feed");
        else if (Number.isSafeInteger(conversation)) { from = "feed"; host.openConversation(conversation); void load(); }
        break;
      }
      case "file": openFile(control.dataset.file ?? ""); break;
      case "open-member": host.openMember(Number(control.dataset.member)); break;
      case "approve": step("proactive.step_answer", { step_id: stepId, approved: true }); break;
      case "decline": step("proactive.step_answer", { step_id: stepId, approved: false }); break;
      case "assign": step("proactive.step_assign", { step_id: stepId, member_id: Number(control.dataset.member) }); break;
      case "stop": step("proactive.task_stop", {}); break;
      default: return false;
    }
    return true;
  }

  function nextStep(conversation: number | undefined, index: number): Promise<void> | null {
    const task = host.inRaphael() ? taskOf(conversation) : undefined;
    if (!task || task.state !== "planned") return null;
    return act(`start:${task.id}`, () => api.core(index === 0 ? "proactive.task_start" : "proactive.task_stop", { task_id: task.id }));
  }

  function follow(event: MainEvent): void {
    if (event.type === "ProactiveChanged" || event.type === "CoreReady") void load();
    else if (event.type === "MembersChanged" || (event.type === "AgentTurn" && (event.member_id ?? RAPHAEL_ID) === RAPHAEL_ID)) {
      draw();
      if (view === "library" && event.type === "AgentTurn") void loadLibrary();
    }
  }

  for (const pane of Object.values(panes)) pane.addEventListener("keydown", event => {
    const row = (event.target as Element).closest<HTMLElement>('.rz-row[role="button"]');
    if (row && event.target === row && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); row.click(); }
  });
  entry.addEventListener("click", () => host.openRaphael());
  onLocaleChange(draw);

  return {
    view: () => view, go, draw, load, follow, overview: () => overview, taskOf, nextStep, click,
    cheering: id => cheers.has(id), answering: key => busy.has(key),
    stamp: turn => turn.plan ? `${cheers.has(turn.plan.id)}:${turn.plan.waiting ? busy.has(`${turn.plan.id}:${turn.plan.waiting.step_id}`) : ""}` : "",
    leavePane: () => { if (view !== "feed" && host.inRaphael() && !shownTask()) { view = "feed"; draw(); } },
  };
}
