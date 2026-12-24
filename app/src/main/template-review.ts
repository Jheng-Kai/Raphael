import { clearLayerForward, rememberLayerBack } from "./nav-history";
import { bindNavLayer } from "./nav-layers";
import { t } from "./i18n";
import type { Dialog } from "./member-dialogs";
import { linkedText } from "./message-content";
import { skillContents, type MemberTemplate } from "./member-templates";
import { connectionName, routineSentenceHTML } from "./members";
import { appMarkHTML } from "./connector-card";
import { esc, ico, backButton } from "./ui";

export type ReviewPage = { kind: "main" } | { kind: "context" } | { kind: "skill"; index: number } | { kind: "routines" } | { kind: "routine"; index: number } | { kind: "integrations" };

export interface ReviewOptions {
  face?: string;
  notes?: { text: string; risk: boolean }[];
}

const box = (label: string, text: string): string => text.trim()
  ? `<section class="tpr-field"><h4>${esc(label)}</h4><div class="tpr-box">${linkedText(text.trim())}</div></section>` : "";
const row = (go: string, title: string, hint = "", attrs = ""): string =>
  `<button type="button" class="btn tpr-row" data-tpl-go="${esc(go)}"${attrs}><span class="tpr-row-t"><b>${esc(title)}</b>${hint ? `<span>${esc(hint)}</span>` : ""}</span>${ico("right")}</button>`;
const list = (rows: string[]): string => rows.length ? `<div class="tpr-list">${rows.join("")}</div>` : "";
const smallFace = (o: ReviewOptions): string => o.face ? `<span class="tpr-face is-small" aria-hidden="true">${o.face}</span>` : "";

export function reviewPageHTML(template: MemberTemplate, page: ReviewPage, o: ReviewOptions = {}): { title: string; body: string } {
  const skills = template.skills.map((skill) => skillContents(skill.text)).map((skill) => ({ ...skill, name: skill.name || t("template.review.skill") }));
  const fields = [
    [t("members.role"), template.role],
    [t("members.instructions"), template.instructions],
    [t("members.personality"), template.personality],
  ].filter(([, value]) => value.trim());
  if (page.kind === "context") {
    return { title: t("template.review.context"), body: smallFace(o) + fields.map(([label, value]) => box(label, value)).join("") +
      box(t("members.profile.replyStyle"), t(template.reply_style === "full" ? "members.profile.full" : "members.profile.conversational")) +
      (skills.length ? `<section class="tpr-field"><h4>${esc(t("template.review.skills"))}</h4>${list(skills.map((skill, index) => row(`skill:${index}`, skill.name)))}</section>` : "") };
  }
  if (page.kind === "skill") {
    const skill = skills[page.index], files = template.skills[page.index]?.files ?? {};
    if (!skill) return reviewPageHTML(template, { kind: "context" }, o);
    return { title: skill.name, body: box(t("template.review.description"), skill.description) + box(t("template.review.content"), skill.body) +
      Object.entries(files).map(([path, content]) => box(path, content)).join("") };
  }
  if (page.kind === "routines") {
    return { title: t("template.review.routines"), body: smallFace(o) + list(template.routines.map((routine, index) => row(`routine:${index}`, routine.title))) };
  }
  if (page.kind === "routine") {
    const routine = template.routines[page.index];
    if (!routine) return reviewPageHTML(template, { kind: "routines" }, o);
    return { title: routine.title, body: box(t("template.review.content"), routine.prompt) +
      box(t("template.review.firesOn"), `${routineSentence(routine)}\n${t("template.review.startsPaused")}`) };
  }
  if (page.kind === "integrations") {
    return { title: t("template.review.integrations"), body: smallFace(o) + `<div class="tpr-list">` + template.connections.map((app) =>
      `<div class="tpr-app">${appMarkHTML(app)}<b>${esc(connectionName(app))}</b></div>`).join("") + `</div>` };
  }
  const parts = fields.map(([label]) => label);
  if (skills.length) parts.push(t("template.review.skills"));
  const routines = template.routines.length === 0 ? "" : template.routines.length === 1 ? template.routines[0]!.title
    : t(template.routines.length === 2 ? "template.review.routinesMoreOne" : "template.review.routinesMore", { p0: template.routines[0]!.title, p1: template.routines.length - 1 });
  const about = (template.description || template.role || "").trim();
  const notes = (o.notes ?? []).length ? `<div class="tpl-alert${o.notes!.some((note) => note.risk) ? " is-risk" : ""}" role="status">${ico("shield")}<div>${o.notes!.map((note) => `<p>${esc(note.text)}</p>`).join("")}</div></div>` : "";
  return { title: t("store.review"), body: `<div class="tpr-hero">${o.face ? `<span class="tpr-face" aria-hidden="true">${o.face}</span>` : ""}<b>${esc(template.name)}</b>` +
    (about && about !== template.name ? `<p>${esc(about)}</p>` : "") + `</div>` + notes +
    list([
      parts.length ? row("context", t("template.review.context"), parts.join(t("home.listJoin"))) : "",
      routines ? row("routines", t("template.review.routines"), routines) : "",
      template.connections.length ? row("integrations", t("template.review.integrations"), template.connections.map(connectionName).join(t("home.listJoin"))) : "",
    ].filter(Boolean)) };
}

function routineSentence(routine: MemberTemplate["routines"][number]): string {
  const host = document.createElement("span");
  host.innerHTML = routineSentenceHTML(routine);
  return host.textContent ?? "";
}

const pageOf = (go: string): ReviewPage => {
  const [kind, index] = go.split(":");
  return kind === "skill" || kind === "routine" ? { kind, index: Number(index) } as ReviewPage : { kind } as ReviewPage;
};

export function mountTemplateReview(dialog: Dialog, template: MemberTemplate, o: ReviewOptions = {}): void {
  const head = dialog.el.querySelector<HTMLElement>(".mb-dlg-head")!, title = head.querySelector("h2")!, body = dialog.el.querySelector<HTMLElement>(".mb-dlg-body")!;
  dialog.el.classList.add("tpr");
  type Visit = { page: ReviewPage; row?: string; top?: number };
  const parents: Visit[] = [];
  let page: ReviewPage = { kind: "main" };
  const show = (next: Visit, focus = true): void => {
    page = next.page;
    const { title: words, body: html } = reviewPageHTML(template, page, o);
    dialog.el.dataset.page = page.kind;
    title.textContent = words;
    head.querySelector("[data-tpl-back]")?.remove();
    if (page.kind !== "main") head.insertAdjacentHTML("afterbegin", backButton(t("template.review.back"), " data-tpl-back"));
    body.innerHTML = html;
    body.scrollTop = next.top ?? 0;
    if (!focus) return;
    const row = next.row && body.querySelector<HTMLElement>(`[data-tpl-go="${next.row}"]`);
    if (row) row.focus();
    else head.querySelector<HTMLElement>("[data-tpl-back]")?.focus({ preventScroll: true });
  };
  const back = (): void => {
    const parent = parents.pop();
    if (!parent) return;
    const opened = { page, top: body.scrollTop, row: body.querySelector<HTMLElement>("[data-tpl-go]:focus")?.dataset.tplGo };
    rememberLayerBack(() => show(parent), () => {
      parents.push({ ...parent, top: body.scrollTop });
      show(opened);
    });
  };
  bindNavLayer(body, back, { active: () => page.kind !== "main" });
  dialog.el.addEventListener("click", (event) => {
    const target = event.target as Element;
    if (target.closest("[data-tpl-back]")) { back(); return; }
    const go = target.closest<HTMLElement>("[data-tpl-go]");
    const row = go?.dataset.tplGo;
    if (!row) return;
    clearLayerForward();
    parents.push({ page, row, top: body.scrollTop });
    show({ page: pageOf(row) });
  });
  show({ page }, false);
}
