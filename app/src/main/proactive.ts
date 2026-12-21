import "./proactive.css";
import * as api from "./api";
import { cardFailure } from "./card";
import { feedEvents, livePlan, stepsHTML, type ProposalAway } from "./proactive-cards";
import { describeError } from "./format";
import { onLocaleChange, t } from "./i18n";
import { RAPHAEL_ID } from "./members";
import { PANES, entryLine, entryState, newestIdea, paneHTML, tabsHTML, taskPillHTML, type ProactivePane, type ProactiveView } from "./proactive-panes";
import { ideaActions, openPreview, startLabel, type PreviewHooks } from "./proactive-preview";
import { raphaelName } from "./raphael";
import { confirmDelete } from "./member-dialogs";
import { lightHTML } from "./sidebar-light";
import type { AgentTurn, MainEvent, ProactiveOverview, ProactiveProposal, ProactiveTask, ProactiveTaskState } from "./types";
import { backButton as backHTML, closeMenu, esc, openMenu, openPopover, patchHTML, reducedMotion, toaster } from "./ui";

export type { ProactiveView } from "./proactive-panes";
const CHEER_MS = 1900;
const FOLD_MS = 760;
const AWAY_MS = 760;

export interface ProactiveHost {
  el: HTMLElement;
  head: HTMLElement;
  trigger: HTMLElement;
  headLeft: HTMLElement;
  headRight: HTMLElement;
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
  redraw(): void;
  refresh(): void;
  reread(): void;
}

export interface Proactive {
  view(): ProactiveView;
  go(view: ProactiveView): void;
  draw(): void;
  load(): Promise<void>;
  follow(event: MainEvent): void;
  overview(): ProactiveOverview | null;
  taskOf(conversation: number | undefined): ProactiveTask | undefined;
  taskState(taskId: number): ProactiveTaskState | undefined;
  proposalAway(proposalId: number): ProposalAway | undefined;
  click(event: MouseEvent): boolean;
  cheering(taskId: number): boolean;
  answering(key: string): boolean;
  stamp(turn: AgentTurn): string;
  keepPlan(conversation: number | undefined, plan: ProactiveTask | undefined): void;
  planOf(conversation: number | undefined): ProactiveTask | undefined;
  leavePane(): void;
}

const SEEN_KEY = "raphael.proactive.ideasSeen";
const ideasSeen = (): number => { try { return Number(localStorage.getItem(SEEN_KEY)) || 0; } catch { return 0; } };

export function createProactive(host: ProactiveHost): Proactive {
  let overview: ProactiveOverview | null = null;
  let view: ProactiveView = "feed";
  let from: ProactiveView = "tasks";
  let loads = 0;
  let here = false;
  let endedOpen = false;
  const cheers = new Set<number>();
  const leaving = new Set<number>();
  const away = new Map<number, ProposalAway>();
  const busy = new Set<string>();
  const states = new Map<number, string>();
  const extra = new Map<number, ProactiveTask>();
  const plans = new Map<number, ProactiveTask>();

  const tabs = document.createElement("div");
  tabs.className = "rz-tabs"; tabs.setAttribute("role", "tablist"); tabs.hidden = true;
  const pill = document.createElement("button");
  pill.type = "button"; pill.className = "rz-task-pill"; pill.dataset.rz = "plan"; pill.hidden = true;
  pill.setAttribute("aria-haspopup", "dialog"); pill.setAttribute("aria-expanded", "false");
  host.head.append(tabs, pill);
  const made = document.createElement("template");
  made.innerHTML = backHTML(t("proactive.back"), ' data-rz="back" hidden', "ra-tool rz-back");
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

  const allTasks = (): ProactiveTask[] => [...(overview?.active ?? []), ...(overview?.ended ?? []), ...extra.values(), ...plans.values()];
  const taskOf = (conversation: number | undefined): ProactiveTask | undefined =>
    conversation === undefined ? undefined : allTasks().find(task => task.conversation_id === conversation);
  const taskById = (id: number): ProactiveTask | undefined => allTasks().find(task => task.id === id);
  const shownTask = (): ProactiveTask | undefined => host.inRaphael() ? taskOf(host.conversation()) : undefined;

  function note(next: ProactiveOverview): void {
    for (const task of [...next.active, ...next.ended]) {
      const before = states.get(task.id);
      if (task.state === "done" && before !== undefined && before !== "done" && !reducedMotion()) cheer(task.id);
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

  function foldPlan(id: number): void {
    const card = document.querySelector<HTMLElement>(`.tn-plan [data-rz-steps="${id}"]`);
    if (!card || pill.hidden || reducedMotion()) return;
    const from = card.getBoundingClientRect(), to = pill.getBoundingClientRect();
    const ghost = card.cloneNode(true) as HTMLElement;
    ghost.classList.add("rz-plan-ghost"); ghost.setAttribute("aria-hidden", "true");
    Object.assign(ghost.style, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px` });
    ghost.style.setProperty("--dx", `${to.left + to.width / 2 - from.left - from.width / 2}px`);
    ghost.style.setProperty("--dy", `${to.top + to.height / 2 - from.top - from.height / 2}px`);
    ghost.style.setProperty("--sx", String(Math.min(1, to.width / Math.max(1, from.width))));
    ghost.style.setProperty("--sy", String(Math.min(1, to.height / Math.max(1, from.height))));
    document.body.append(ghost);
    pill.classList.add("is-took");
    setTimeout(() => { ghost.remove(); pill.classList.remove("is-took"); }, FOLD_MS);
  }

  function openPlan(): void {
    const plan = plans.get(host.conversation() ?? -1);
    if (!plan || pill.getAttribute("aria-expanded") === "true") { closeMenu(); return; }
    openPopover(pill, stepsHTML(plan, { face: host.face }), { className: "rz-plan-pop", role: "dialog", label: plan.title, placement: "below" });
  }

  async function load(): Promise<void> {
    const mine = ++loads;
    try {
      const next = await api.core<ProactiveOverview>("proactive.overview");
      if (mine !== loads || !next || !Array.isArray(next.active) || [...away.values()].some(state => state !== "gone")) return;
      note(next); overview = next;
    } catch {
      if (mine !== loads) return;
    }
    draw();
    host.redraw();
  }

  function drawEntry(): void {
    if (host.inRaphael() && host.shown() && newestIdea(overview) > ideasSeen()) {
      try { localStorage.setItem(SEEN_KEY, String(newestIdea(overview))); } catch { }
    }
    const { light, words } = entryState(overview, host.inRaphael(), host.feedUnread(), ideasSeen()), line = entryLine(overview);
    patchHTML(entry, `${host.face(RAPHAEL_ID, 22)}<span class="rz-entry-main"><b>${esc(raphaelName())}</b>` +
      `${line.text ? `<small${line.wait ? ' data-tone="wait"' : ""}>${esc(line.text)}</small>` : ""}</span>${lightHTML(light === "wait" ? "waiting" : light ? "message" : null)}`);
    const label = line.text ? "" : words;
    if (entry.title !== label) {
      entry.title = label;
      if (label) entry.setAttribute("aria-label", label); else entry.removeAttribute("aria-label");
    }
    entry.hidden = !host.ready();
    entry.setAttribute("aria-current", String(host.inRaphael() && host.shown()));
    entry.dataset.light = light;
  }

  function draw(): void {
    const raphael = host.inRaphael(), task = shownTask();
    const mode = !raphael ? "" : task ? "task" : "nav";
    for (const holder of [host.head, host.el]) if (mode) holder.dataset.rzMode = mode; else delete holder.dataset.rzMode;
    tabs.hidden = mode !== "nav"; pill.hidden = mode !== "task"; backButton.hidden = mode !== "task";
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
    const data = { overview, endedOpen, leaving: (id: number) => leaving.has(id), away: (id: number) => away.get(id) === "leaving", face: host.face };
    for (const id of PANES) {
      panes[id].hidden = pane !== id;
      if (pane === id) patchHTML(panes[id], paneHTML(id, data));
    }
    drawEntry();
    const arrived = mode === "nav" && host.ready() && host.shown();
    if (arrived && !here) void api.core("proactive.checkin").catch(() => undefined);
    here = arrived;
  }

  function go(next: ProactiveView): void {
    const main = host.mainConversation();
    view = next;
    if (shownTask() && main !== undefined) host.openConversation(main);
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

  async function settled(): Promise<void> { await load(); host.refresh(); }

  async function putAway(id: number, method: "proactive.proposal_skip" | "proactive.proposal_dismiss"): Promise<void> {
    away.set(id, "asked");
    let reply: { skipped?: boolean; dismissed?: boolean };
    try { reply = await api.core(method, { id }); }
    catch (error) { away.delete(id); void load(); throw error; }
    if (!reply.skipped && !reply.dismissed) { away.delete(id); await settled(); return; }
    away.set(id, "leaving"); draw(); host.redraw();
    setTimeout(() => { away.set(id, "gone"); void load(); host.reread(); }, reducedMotion() ? 0 : AWAY_MS);
  }

  const ideaHooks: PreviewHooks = {
    face: host.face,
    async start(item) {
      if (item.kind === "routine") {
        const routine = item.routine;
        if (!routine) return false;
        await api.routinesCreate({ member_id: routine.member_id, title: routine.title, prompt: routine.prompt, schedule: routine.schedule, when: null });
        await api.core("proactive.proposal_settle", { id: item.id });
        await settled();
        return true;
      }
      const started = await api.core<{ task: ProactiveTask }>("proactive.proposal_start", { id: item.id });
      if (!taskById(started.task.id)) extra.set(started.task.id, started.task);
      const main = host.mainConversation();
      if (main !== undefined && host.conversation() !== main) host.openConversation(main);
      go("feed");
      await settled();
      return true;
    },
    async like(item, liked) {
      const rated = await api.core<{ proposal: ProactiveProposal }>("proactive.proposal_like", { id: item.id, liked });
      await settled();
      return rated.proposal;
    },
    skip: item => putAway(item.id, "proactive.proposal_skip"),
    dismiss: item => putAway(item.id, "proactive.proposal_dismiss"),
  };

  function openIdea(id: number): boolean {
    const proposal = overview?.proposals.find(item => item.id === id);
    if (!proposal) return false;
    openPreview(proposal, ideaHooks);
    return true;
  }

  let picking = false;
  function ideaMenu(button: HTMLElement, id: number): void {
    const proposal = overview?.proposals.find(item => item.id === id);
    if (!proposal) return;
    const pick = (work: () => Promise<boolean>) => () => {
      closeMenu();
      if (picking) return;
      picking = true;
      void work().catch(error => { toaster.info(describeError(error)); }).finally(() => { picking = false; });
    };
    openMenu(button, [], "", () => {}, undefined, [
      { label: startLabel(proposal), icon: "play", run: pick(() => ideaHooks.start(proposal)) },
      ...ideaActions(proposal, ideaHooks, pick),
    ]);
  }

  function taskMenu(button: HTMLElement, id: number): void {
    const task = taskById(id);
    if (!task) return;
    const run = (work: () => Promise<void>) => () => { closeMenu(); void work(); };
    openMenu(button, [], "", () => {}, undefined, [
      ...(task.state === "review" ? [{ label: t("proactive.finish"), icon: "check" as const,
        run: run(() => act(`task:${id}`, () => api.core("proactive.task_finish", { task_id: id }))) }] : []),
      { label: t("members.delete"), icon: "trash" as const, danger: true, run: run(() => removeTask(task)) },
    ]);
  }

  async function removeTask(task: ProactiveTask): Promise<void> {
    if (!(await confirmDelete(task.title))) return;
    plans.delete(task.conversation_id); extra.delete(task.id);
    await act(`task:${task.id}`, () => api.core("proactive.task_delete", { task_id: task.id }));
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
      case "idea": openIdea(Number(control.dataset.idea)); break;
      case "idea-more": ideaMenu(control, Number(control.dataset.idea)); break;
      case "open-ideas": {
        const id = Number(control.dataset.proposal), started = allTasks().find(task => task.proposal_id === id);
        if (openIdea(id)) break;
        if (started) openTask(started, "feed");
        else go("ideas");
        break;
      }
      case "task": { const task = taskById(taskId); if (task) openTask(task, control.closest<HTMLElement>(".rz-pane")?.dataset.view === "ideas" ? "ideas" : "tasks"); break; }
      case "open-task": {
        const known = taskById(taskId), conversation = Number(control.dataset.conversation);
        if (known) openTask(known, "feed");
        else if (Number.isSafeInteger(conversation)) { from = "feed"; host.openConversation(conversation); void load(); }
        break;
      }
      case "open-member": host.openMember(Number(control.dataset.member)); break;
      case "approve": step("proactive.step_answer", { step_id: stepId, approved: true }); break;
      case "decline": step("proactive.step_answer", { step_id: stepId, approved: false }); break;
      case "assign": step("proactive.step_assign", { step_id: stepId, member_id: Number(control.dataset.member) }); break;
      case "task-more": taskMenu(control, taskId); break;
      case "fold": endedOpen = !endedOpen; draw(); break;
      case "plan": openPlan(); break;
      default: return false;
    }
    return true;
  }

  function follow(event: MainEvent): void {
    if (event.type === "ProactiveChanged" || event.type === "CoreReady") void load();
    else if (event.type === "MembersChanged" || (event.type === "AgentTurn" && (event.member_id ?? RAPHAEL_ID) === RAPHAEL_ID)) draw();
  }

  for (const pane of Object.values(panes)) pane.addEventListener("keydown", event => {
    const row = (event.target as Element).closest<HTMLElement>('.rz-row[role="button"]');
    if (row && event.target === row && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); row.click(); }
  });
  entry.addEventListener("click", () => host.openRaphael());
  onLocaleChange(draw);

  return {
    view: () => view, go, draw, load, follow, overview: () => overview, taskOf, taskState: id => taskById(id)?.state, proposalAway: id => away.get(id), click,
    cheering: id => cheers.has(id), answering: key => busy.has(key),
    stamp: turn => feedEvents(turn).map(event => event.task_id === undefined ? away.get(event.proposal_id!) ?? "" : taskById(event.task_id)?.state ?? "").join(),
    keepPlan: (conversation, plan) => {
      if (conversation === undefined || !plan) return;
      const before = plans.get(conversation);
      plans.set(conversation, plan);
      if (before && livePlan(before) && !livePlan(plan) && shownTask()?.id === plan.id) foldPlan(plan.id);
    },
    planOf: conversation => conversation === undefined ? undefined : plans.get(conversation),
    leavePane: () => { if (view !== "feed" && host.inRaphael() && !shownTask()) { view = "feed"; draw(); } },
  };
}
