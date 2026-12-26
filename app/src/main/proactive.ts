import "./proactive.css";
import * as api from "./api";
import { cardAttempt, cardFailureReason, carryCardFailures } from "./card";
import { feedCardsHTML, livePlan, stepsHTML, type ProposalAway, type ProposalStands } from "./proactive-cards";
import { describeError } from "./format";
import { onLocaleChange, t } from "./i18n";
import { rowWords } from "./member-column";
import { RAPHAEL_ID, faceHTML } from "./members";
import { lookAgain } from "./slime-eyes";
import { PANES, entryLight, newestIdea, paneHTML, tabsHTML, taskPillHTML, type ProactivePane, type ProactiveView } from "./proactive-panes";
import { ideaActions, newcomers, openPreview, startLabel, type PreviewHooks } from "./proactive-preview";
import { raphaelName } from "./raphael";
import { confirmDelete } from "./member-dialogs";
import { lightHTML, lightName } from "./sidebar-light";
import type { AgentTurn, MainEvent, Member, ProactiveOverview, ProactiveProposal, ProactiveTask } from "./types";
import { backButton as backHTML, closeMenu, openMenu, openPopover, patchHTML, placeMenu, reducedMotion, toaster } from "./ui";

export type { ProactiveView } from "./proactive-panes";
const CHEER_MS = 1900;
const FOLD_MS = 460;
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
  raphael(): Member | undefined;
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
  drawEntry(): void;
  load(): Promise<void>;
  follow(event: MainEvent): void;
  overview(): ProactiveOverview | null;
  taskOf(conversation: number | undefined): ProactiveTask | undefined;
  outIn(member: number): ProactiveTask | undefined;
  taskById(taskId: number): ProactiveTask | undefined;
  proposalOf(proposalId: number): ProposalStands;
  click(event: MouseEvent): boolean;
  answering(key: string): boolean;
  stamp(turn: AgentTurn, cardTurn?: ReadonlyMap<number, number>): string;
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
  let endedOpen = false;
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
  pill.addEventListener("animationend", () => pill.classList.remove("is-took"));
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
  host.sidebarTop?.addEventListener("sidebar-draw", drawEntry);
  const nameTip = (): void => { entry.title = document.documentElement.hasAttribute("data-sidebar-collapsed") ? "" : raphaelName(); };
  new MutationObserver(nameTip).observe(document.documentElement, { attributeFilter: ["data-sidebar-collapsed"] });

  const allTasks = (): ProactiveTask[] => [...(overview?.active ?? []), ...(overview?.ended ?? []), ...extra.values(), ...plans.values()];
  const taskOf = (conversation: number | undefined): ProactiveTask | undefined =>
    conversation === undefined ? undefined : allTasks().find(task => task.conversation_id === conversation);
  const taskById = (id: number): ProactiveTask | undefined => allTasks().find(task => task.id === id);
  const shownTask = (): ProactiveTask | undefined => host.inRaphael() ? taskOf(host.conversation()) : undefined;

  function unseenResults(key: string, seen: boolean, current?: number | null): boolean {
    if (!overview) return false;
    const reports = overview.active.flatMap(task => task.state === "review" && task.report_turn_id ? [task.report_turn_id] : []);
    try {
      const previous = new Set<number>(JSON.parse(localStorage.getItem(key) ?? "[]"));
      const read = seen ? reports : reports.filter(id => previous.has(id) || id === current);
      if (read.length !== previous.size || read.some(id => !previous.has(id))) localStorage.setItem(key, JSON.stringify(read));
      return read.length < reports.length;
    } catch { }
    return false;
  }

  function note(next: ProactiveOverview): number[] {
    const arriving: number[] = [];
    for (const task of [...next.active, ...next.ended]) {
      const before = states.get(task.id);
      if (task.state === "done" && before !== undefined && before !== "done" && !reducedMotion()) cheer(task.id);
      if ((before === "running" || before === "needs") && !livePlan(task) && host.shown() && !reducedMotion()) {
        const card = host.column.querySelector(`.rz-link[data-task="${task.id}"] .think`)?.getBoundingClientRect();
        const area = host.scroller.getBoundingClientRect();
        if (card && card.height && card.bottom > area.top && card.top < area.bottom) arriving.push(task.id);
      }
      states.set(task.id, task.state);
      extra.delete(task.id);
    }
    return arriving;
  }

  function cheer(id: number): void {
    leaving.add(id);
    queueMicrotask(() => burst(id));
    setTimeout(() => { leaving.delete(id); draw(); }, CHEER_MS);
  }

  function burst(id: number): void {
    const tick = panes.tasks.hidden ? null : panes.tasks.querySelector<HTMLElement>(`[data-rz="task"][data-task="${id}"] .rz-tick`);
    if (!tick) return;
    const box = tick.getBoundingClientRect();
    const drops = document.createElement("span");
    drops.className = "rz-burst";
    drops.style.left = `${box.left + box.width / 2}px`; drops.style.top = `${box.top + box.height / 2}px`;
    drops.innerHTML = "<b></b>" + Array.from({ length: 9 }, (_, index) => `<i style="--a:${index * 40 + 8}deg;--d:${22 + (index % 3) * 7}px;--w:${index * 22}ms"></i>`).join("");
    document.body.append(drops);
    setTimeout(() => drops.remove(), 1100);
  }

  function foldPlan(plan: ProactiveTask): void {
    const list = document.querySelector<HTMLElement>(`.tn-plan [data-rz-steps="${plan.id}"]`);
    if (!list || pill.hidden || reducedMotion()) return;
    const from = list.getBoundingClientRect(), to = pill.getBoundingClientRect(), { backgroundColor, borderColor } = getComputedStyle(list);
    const made = document.createElement("template");
    made.innerHTML = stepsHTML(plan, { face: host.face });
    const ghost = made.content.querySelector<HTMLElement>(".rz-steps")!;
    ghost.classList.add("rz-plan-ghost"); ghost.setAttribute("aria-hidden", "true");
    Object.assign(ghost.style, { backgroundColor, borderColor, left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px` });
    ghost.style.setProperty("--dx", `${to.left + to.width / 2 - from.left - from.width / 2}px`);
    ghost.style.setProperty("--dy", `${to.top + to.height / 2 - from.top - from.height / 2}px`);
    ghost.style.setProperty("--sx", String(Math.min(1, to.width / Math.max(1, from.width))));
    ghost.style.setProperty("--sy", String(Math.min(1, to.height / Math.max(1, from.height))));
    document.body.append(ghost);
    setTimeout(() => ghost.remove(), FOLD_MS);
  }

  let planPop: HTMLElement | null = null;
  function openPlan(): void {
    const plan = plans.get(host.conversation() ?? -1);
    if (!plan || pill.getAttribute("aria-expanded") === "true") { closeMenu(); return; }
    planPop = openPopover(pill, stepsHTML(plan, { face: host.face }), { className: "rz-plan-pop", role: "dialog", label: plan.title, placement: "center" });
  }

  function drawPlan(): void {
    if (!planPop?.isConnected) return;
    const plan = plans.get(host.conversation() ?? -1);
    if (!plan || pill.hidden) { closeMenu(); return; }
    patchHTML(planPop, stepsHTML(plan, { face: host.face }));
    placeMenu();
  }

  async function load(): Promise<void> {
    const mine = ++loads;
    let arriving: number[] = [];
    try {
      const next = await api.core<ProactiveOverview>("proactive.overview");
      if (mine !== loads || !next || !Array.isArray(next.active)) return;
      const proposals = [...next.proposals];
      overview?.proposals.forEach((item, index) => {
        const state = away.get(item.id);
        if (state && state !== "gone" && !proposals.some(other => other.id === item.id)) proposals.splice(index, 0, item);
      });
      arriving = note(next); overview = { ...next, proposals };
    } catch {
      if (mine !== loads) return;
    }
    draw();
    host.redraw();
    for (const id of arriving) {
      const tick = host.column.querySelector(`.rz-link[data-task="${id}"] .rz-tick`);
      if (!tick) continue;
      tick.classList.add("is-pop");
      tick.addEventListener("animationend", () => tick.classList.remove("is-pop"), { once: true });
    }
  }

  function drawEntry(): void {
    const open = host.inRaphael() && host.shown(), raphael = host.raphael();
    if (open && newestIdea(overview) > ideasSeen()) {
      try { localStorage.setItem(SEEN_KEY, String(newestIdea(overview))); } catch { }
    }
    const light = entryLight(overview, raphael, open, host.feedUnread(), ideasSeen(), unseenResults("raphael.proactive.resultsSeen", open));
    patchHTML(entry, `${raphael ? faceHTML(raphael, 28, { moving: true }) : ""}${lightHTML(light, true)}`);
    const words = raphael && rowWords(raphael, raphael.preview);
    entry.dataset.line = words?.text ?? "";
    if (words?.question === undefined) delete entry.dataset.question;
    else entry.dataset.question = words.question;
    entry.dataset.name = raphaelName();
    nameTip();
    entry.setAttribute("aria-label", light ? `${raphaelName()} · ${lightName(light)}` : raphaelName());
    entry.hidden = !host.ready();
    entry.setAttribute("aria-current", String(open));
    lookAgain();
  }

  function draw(): void {
    const raphael = host.inRaphael(), task = shownTask();
    const mode = !raphael ? "" : task ? "task" : "nav";
    for (const holder of [host.head, host.el]) if (mode) holder.dataset.rzMode = mode; else delete holder.dataset.rzMode;
    tabs.hidden = mode !== "nav"; pill.hidden = mode !== "task"; backButton.hidden = mode !== "task";
    const pane = mode === "nav" && view !== "feed" ? view : null;
    if (pane) host.el.dataset.rzView = pane; else delete host.el.dataset.rzView;
    if (raphael) {
      tabs.setAttribute("aria-label", raphaelName());
      const focused = tabs.contains(document.activeElement);
      const unseen = unseenResults("raphael.proactive.tasksSeen", host.shown() && !task && view !== "ideas",
        host.shown() ? task?.report_turn_id : null);
      patchHTML(tabs, tabsHTML(view, overview, host.feedUnread(), unseen));
      for (const tab of tabs.querySelectorAll<HTMLElement>('[role="tab"]')) tab.tabIndex = tab.dataset.view === view ? 0 : -1;
      if (focused) tabs.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    }
    if (task) {
      patchHTML(pill, taskPillHTML(task));
      backButton.title = t("proactive.back"); backButton.setAttribute("aria-label", t("proactive.back"));
    }
    const data = { overview, endedOpen, leaving: (id: number) => leaving.has(id), away: (id: number) => away.get(id) === "leaving", face: host.face };
    for (const id of PANES) {
      panes[id].hidden = pane !== id;
      if (pane === id) { patchHTML(panes[id], paneHTML(id, data)); carryCardFailures(panes[id]); }
    }
    drawEntry();
    drawPlan();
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

  async function act(key: string, run: () => Promise<unknown>, control?: HTMLElement): Promise<void> {
    if (busy.has(key)) return;
    const failed = control && cardAttempt(host.column, control);
    busy.add(key); host.redraw(); draw();
    try { await run(); }
    catch (error) {
      busy.delete(key);
      host.redraw(); draw();
      if (!failed?.(cardFailureReason(error))) toaster.info(describeError(error));
    }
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

  async function start(item: ProactiveProposal, row = false): Promise<boolean> {
    const id = item.id;
    if (row) { away.set(id, "leaving"); draw(); }
    const motion = row && !reducedMotion() ? new Promise(resolve => setTimeout(resolve, AWAY_MS)) : null;
    try {
      const { task } = await api.core<{ task?: ProactiveTask }>("proactive.proposal_start", { id });
      if (task && !taskById(task.id)) extra.set(task.id, task);
      if (row) {
        await motion;
        if (overview) overview.proposals = overview.proposals.filter(other => other.id !== id);
      }
    } finally {
      if (row) { away.delete(id); draw(); host.redraw(); }
    }
    await settled();
    return true;
  }

  const ideaHooks: PreviewHooks = {
    face: host.face,
    start,
    async like(item, liked) {
      const rated = await api.core<{ proposal: ProactiveProposal }>("proactive.proposal_like", { id: item.id, liked });
      await settled();
      return rated.proposal;
    },
    skip: item => putAway(item.id, "proactive.proposal_skip"),
    dismiss: item => putAway(item.id, "proactive.proposal_dismiss"),
  };

  const ideaOf = (id: number): ProactiveProposal | undefined => away.has(id) ? undefined : overview?.proposals.find(item => item.id === id);
  function proposalOf(id: number): ProposalStands {
    const open = ideaOf(id);
    return { away: away.get(id), start: open && startLabel(open), makes: open && newcomers(open), task: open ? undefined : allTasks().find(task => task.proposal_id === id) };
  }

  const picking = new Set<number>();
  const pick = (id: number) => (work: () => Promise<boolean>) => () => {
    closeMenu();
    if (picking.has(id) || away.has(id)) return;
    picking.add(id);
    void work().catch(error => { toaster.info(describeError(error)); }).finally(() => { picking.delete(id); });
  };
  function ideaMenu(button: HTMLElement, id: number): void {
    const proposal = ideaOf(id);
    if (proposal) openMenu(button, [], "", () => {}, undefined, ideaActions(proposal, ideaHooks, pick(id)));
  }

  async function removeTask(task: ProactiveTask): Promise<void> {
    if (!(await confirmDelete(task.title))) return;
    plans.delete(task.conversation_id); extra.delete(task.id);
    await act(`task:${task.id}`, () => api.core("proactive.task_delete", { task_id: task.id }));
    host.reread();
  }

  function answerQuestion(button: HTMLElement, holder: HTMLElement): void {
    const local = button.closest<HTMLElement>(".permission-card [data-act]");
    const task = Number((local ? local.closest<HTMLElement>("[data-task]") : button)?.dataset.task);
    const id = local ? local.closest<HTMLElement>("[data-bgq-card]")?.dataset.bgqCard ?? "" : button.dataset.id ?? "";
    if (!Number.isInteger(task) || !id) return;
    const choice = local?.dataset.act;
    const approved = local ? choice === "perm-always" || choice === "perm-once" : button.dataset.bgq === "yes";
    const digest = holder.querySelector<HTMLElement>("[data-digest]")?.dataset.digest;
    void act(holder.dataset.rzKey ?? `question:${id}`, async () => {
      const reply = await api.core<{ status: string }>("background.answer", { task_id: task, question_id: id, approved,
        ...(local && digest ? { digest, always: choice === "perm-always", never: choice === "perm-never" } : {}) });
      if (reply.status === "approved_not_saved") toaster.info(t("perm.notSaved"));
      else if (reply.status !== "approved" && reply.status !== "denied") toaster.info(t("bgq.gone"));
    }, button);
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
    if (control.closest(".rz-row.is-away")) return true;
    const taskId = Number(control.dataset.task), stepId = Number(control.dataset.step);
    const step = (method: string, more: object): void => { void act(`${taskId}:${stepId}`, () => api.core(method, { task_id: taskId, ...more }), control); };
    switch (control.dataset.rz) {
      case "view": go(control.dataset.view as ProactiveView); break;
      case "back": go(from); break;
      case "idea-more": ideaMenu(control, Number(control.dataset.idea)); break;
      case "idea": case "open-ideas": {
        const proposal = ideaOf(Number(control.dataset.idea ?? control.dataset.proposal));
        if (proposal) openPreview(proposal, ideaHooks);
        else go("ideas");
        break;
      }
      case "idea-start": case "start-idea": {
        const proposal = ideaOf(Number(control.dataset.idea ?? control.dataset.proposal));
        if (proposal) pick(proposal.id)(() => start(proposal, control.dataset.rz === "idea-start"))();
        break;
      }
      case "task": { const task = taskById(taskId); if (task) openTask(task, "tasks"); break; }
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
      case "task-finish": void act(`task:${taskId}`, () => api.core("proactive.task_finish", { task_id: taskId })); break;
      case "task-delete": { const task = taskById(taskId); if (task) void removeTask(task); break; }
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

  tabs.addEventListener("keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing ||
        !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const items = [...tabs.querySelectorAll<HTMLElement>('[role="tab"]')], at = items.indexOf(event.target as HTMLElement);
    if (at < 0) return;
    event.preventDefault();
    event.stopPropagation();
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (at + (event.key === "ArrowRight" ? 1 : -1) + items.length) % items.length;
    go(items[next].dataset.view as ProactiveView);
  });
  for (const pane of Object.values(panes)) pane.addEventListener("keydown", event => {
    const row = (event.target as Element).closest<HTMLElement>('.rz-row[role="button"]');
    if (row && event.target === row && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); row.click(); }
  });
  entry.addEventListener("click", () => host.openRaphael());
  onLocaleChange(draw);

  return {
    view: () => view, go, draw, drawEntry, load, follow, overview: () => overview, taskOf, outIn: member => overview?.active.find(task => task.out === member && task.state === "running"), taskById, proposalOf, click,
    answering: key => busy.has(key),
    stamp: (turn, cardTurn) => feedCardsHTML(turn, taskById, proposalOf, cardTurn),
    keepPlan: (conversation, plan) => {
      if (conversation === undefined || !plan) return;
      const before = plans.get(conversation);
      plans.set(conversation, plan);
      if (before && before.total > 1 && livePlan(before) && !livePlan(plan) && shownTask()?.id === plan.id) { foldPlan(plan); pill.classList.add("is-took"); }
      drawPlan();
    },
    planOf: conversation => conversation === undefined ? undefined : plans.get(conversation),
    leavePane: () => { if (view !== "feed" && host.inRaphael() && !shownTask()) { view = "feed"; draw(); } },
  };
}
