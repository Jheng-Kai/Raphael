import * as api from "./api";
import { cardDisclosureHTML } from "./card";
import { isTopLayer } from "./dismissals";
import { describeError } from "./format";
import { t } from "./i18n";
import { holdForSave, revealInvalid } from "./member-save";
import { openDialog } from "./member-dialogs";
import { linkedText } from "./message-content";
import { parseTemplateFile, templateErrorText } from "./template-file";
import { slimeFaceHTML } from "./slime";
import { cleanName, connectionName, routineSentenceHTML } from "./members";
import type { Member, NewMember, Routine } from "./types";
import { appMarkHTML } from "./connector-card";
import { clearFieldError, btn, esc, ico, toaster } from "./ui";

export interface TemplateSkill { text: string; files?: Record<string, string> }
export interface TemplateRoutine { title: string; prompt: string; schedule: Routine["schedule"]; when: Exclude<Routine["when"], undefined> }
export interface MemberTemplate {
  format: "raphael-member"; version: 1;
  name: string; role: string; personality: string; instructions: string; reply_style: "full" | "conversational";
  skills: TemplateSkill[];
  routines: TemplateRoutine[];
  connections: string[];
  description?: string;
}
const STARTERS = [
  ["coordinator", "blue-plain", ""], ["researcher", "horn-sash-blue", ""], ["writer", "small-horns-pink", ""], ["developer", "streaks-charcoal", "github"],
  ["planner", "horns-red", "googlecalendar"], ["analyst", "mustache-gray", ""], ["editor", "horn-lavender", ""], ["inbox", "goggles-green", "gmail"],
] as const;

export function starterTemplate(index: number): MemberTemplate {
  const [id, , app] = STARTERS[index];
  const keys = {
    coordinator: ["template.coordinator", "template.coordinatorGoal"], researcher: ["template.researcher", "template.researcherGoal"],
    writer: ["template.writer", "template.writerGoal"], developer: ["template.developer", "template.developerGoal"],
    planner: ["template.planner", "template.plannerGoal"], analyst: ["template.analyst", "template.analystGoal"],
    editor: ["template.editor", "template.editorGoal"], inbox: ["template.inbox", "template.inboxGoal"],
  } as const;
  const name = t(keys[id][0]), goal = t(keys[id][1]);
  return {format: "raphael-member", version: 1, name, role: name, personality: "", instructions: goal, reply_style: "full",
    skills: [{text: `---\nname: ${name}\ndescription: ${goal}\n---\n${t("template.method")}`}],
    routines: [{title: t("template.daily"), prompt: goal, schedule: {kind: "daily", time: "09:00"}, when: null}],
    connections: app ? [app] : []};
}

type PreviewRequest = { current?: () => boolean; opener?: () => HTMLElement | undefined; starter?: boolean };

export function templateRequests() {
  let pending: HTMLButtonElement[] = [];
  function cancel(): void {
    for (const button of pending) button.disabled = false;
    pending = [];
  }
  async function start(button: HTMLElement, load: (request: Required<Pick<PreviewRequest, "current" | "opener">>) => Promise<void>): Promise<void> {
    const dialog = button.closest<HTMLElement>(".mb-dialog");
    if (!dialog || !isTopLayer(dialog) || pending.some(item => item === button)) return;
    cancel();
    const buttons = [...dialog.querySelectorAll<HTMLButtonElement>("button[data-dlg]")].filter(item =>
      item === button || button.dataset.id && item.dataset.id === button.dataset.id && item.dataset.dlg === button.dataset.dlg);
    const focused = document.activeElement;
    const opener = () => document.activeElement === document.body || document.activeElement === focused ? button : undefined;
    pending = buttons;
    for (const item of buttons) item.disabled = true;
    const current = (): boolean => pending === buttons && button.isConnected && isTopLayer(dialog);
    try { await load({current, opener}); }
    catch (error) { if (current()) toaster.info(templateErrorText(error)); }
    finally {
      if (pending === buttons) {
        const restore = current() && focused === button && opener();
        cancel();
        if (restore) restore.focus({preventScroll: true});
      }
    }
  }
  return { start, cancel };
}

export function openTemplateGallery(create: (member: NewMember) => Promise<Member | null>, groupId: number | null, done: () => void): void {
  const previews = templateRequests();
  const finish = (): void => { dialog.close(); done(); };
  const dialog = openDialog({title: t("template.gallery"), onDetach: previews.cancel, cls: "template-starters", body: `<p>${esc(t("template.galleryHelp"))}</p><div class="template-gallery">` +
    STARTERS.map(([, avatar], index) => btn(slimeFaceHTML({id: -index - 1, avatar: `slime:${avatar}`}, 54) + `<span>${esc(starterTemplate(index).name)}</span>`, "template-starter", ` data-dlg="starter" data-index="${index}"`)).join("") + `</div>`,
    actions: {secondary: btn(esc(t("template.open")), "", ' data-dlg="open"')},
    onAct(action, button) {
      void previews.start(button, async request => {
        if (action === "starter") {
          const index = Number(button.dataset.index);
          await previewTemplate(starterTemplate(index), `slime:${STARTERS[index][1]}`, create, groupId, finish, undefined, {...request, starter: true});
        } else if (action === "open") {
          const text = await api.memberTemplateFile("open");
          if (request.current() && text !== null) await previewTemplateFile(text, create, groupId, finish, request);
        }
      });
    }});
}

export function previewTemplateFile(text: string, create: (member: NewMember) => Promise<Member | null>, groupId: number | null, done: () => void, request: PreviewRequest = {}): Promise<void> {
  let raw: unknown;
  try { raw = parseTemplateFile(text); }
  catch (error) { toaster.info(templateErrorText(error)); return Promise.resolve(); }
  return previewTemplate(raw, "slime:blue-plain", create, groupId, done, undefined, request);
}

export interface ScanFinding { kind: "secret" | "injection"; path: string }

function scanLocation(warning: ScanFinding): string {
  const field = warning.path.split(".")[1]?.split("[")[0] || "";
  const labels: Record<string, string> = {name:t("members.name"), role:t("members.role"), instructions:t("members.instructions"), personality:t("members.personality"), skills:t("store.skills"), routines:t("template.routines"), connections:t("template.connections")};
  const index = /\[(\d+)\]/.exec(warning.path);
  return (labels[field] || t("store.facts")) + (index ? ` ${Number(index[1]) + 1}` : "");
}

export function skillContents(text: string): { name: string; description: string; body: string } {
  const frontmatter = /^\uFEFF?[ \t]*---[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*---[ \t]*(?:\r?\n|$)/.exec(text);
  const values: Record<string, string> = {};
  let field = "";
  for (const line of (frontmatter?.[1] || "").split(/\r?\n/)) {
    if (field && /^\s/.test(line)) { values[field] += " " + line.trim(); continue; }
    field = "";
    const entry = /^(name|description):\s*(.*)$/.exec(line);
    if (!entry) continue;
    const [, key, value] = entry;
    if (/^[|>]-?$/.test(value)) { values[key] = ""; field = key; }
    else values[key] = value.replace(/^["']|["']$/g, "");
  }
  return {name: values.name?.trim() || t("template.skill"), description: values.description?.trim() || "", body: frontmatter ? text.slice(frontmatter[0].length) : text};
}

export function reviewNotes(warnings: ScanFinding[] = [], thirdParty = false): { text: string; risk: boolean }[] {
  const risks = [...new Set(warnings.map(w => t(w.kind === "secret" ? "store.secret" : "store.injection", {p0:scanLocation(w)})))];
  return [...(thirdParty ? [{ text: t("store.thirdParty"), risk: false }] : []), ...risks.map(text => ({ text, risk: true }))];
}

export function templateContents(template: MemberTemplate, warnings: ScanFinding[] = [], o: { thirdParty?: boolean; face?: string } = {}): string {
  const full = (text: string): string => `<pre class="template-text">${esc(text || t("template.none"))}</pre>`;
  const risks = [...new Set(warnings.map(w => t(w.kind === "secret" ? "store.secret" : "store.injection", {p0:scanLocation(w)})))];
  const notes = [...(o.thirdParty ? [t("store.thirdParty")] : []), ...risks];
  const alert = notes.length ? `<div class="tpl-alert${risks.length ? " is-risk" : ""}" role="status">${ico("shield")}<div>${notes.map(text => `<p>${esc(text)}</p>`).join("")}</div></div>` : "";
  const more = btn(esc(t("chat.showAll")), "tpl-more", ' data-tpl-more aria-expanded="false" hidden');
  const summary = (html: string): string => `<span data-tpl-text>${html}</span>${more}`;
  const text = (label: string, value: string): string => value.trim()
    ? `<section class="tpl-sec"><h4>${esc(label)}</h4><div class="tpl-card"><p class="tpl-quote" data-tpl-text>${linkedText(value.trim())}</p>${more}</div></section>`
    : "";
  const count = (label: string, n: number): string => `<h4>${esc(label)}<span class="tpl-count num">${n}</span></h4>`;
  const skills = template.skills.length ? `<section class="tpl-sec">${count(t("store.skills"), template.skills.length)}<div class="tpl-card">` +
    template.skills.map((skill, index) => {
      const {name, description, body} = skillContents(skill.text);
      return `<div class="tpl-row" data-tpl-skill><span class="tpl-ico">${ico("steps")}</span><div class="tpl-row-t"><b>${esc(name)}</b>${description ? summary(esc(description)) : ""}` +
        cardDisclosureHTML(`template-skill-${index}`, full(body) + Object.entries(skill.files || {}).map(([path, content]) => `<div class="template-field"><h4>${esc(path)}</h4>${full(content)}</div>`).join("")) + `</div></div>`;
    }).join("") + `</div><p class="tpl-foot">${esc(t("store.arriveOff"))}</p></section>` : "";
  const routines = template.routines.length ? `<section class="tpl-sec">${count(t("template.routines"), template.routines.length)}<div class="tpl-card">` +
    template.routines.map((r, index) => `<div class="tpl-row" data-tpl-routine><span class="tpl-ico">${ico("repeat")}</span><div class="tpl-row-t"><b>${esc(r.title)}</b>${summary(`${routineSentenceHTML(r)} ·\u00a0${esc(t("computer.routinePaused"))}`)}` +
      (r.prompt.trim() && r.prompt.trim() !== template.instructions.trim() ? cardDisclosureHTML(`template-routine-${index}`, full(r.prompt)) : "") + `</div></div>`).join("") + `</div></section>` : "";
  const apps = template.connections.length ? `<section class="tpl-sec"><h4>${esc(t("template.connections"))}</h4><div class="tpl-apps">` +
    template.connections.map(app => `<span class="tpl-app">${appMarkHTML(app)}<span>${esc(connectionName(app))}</span></span>`).join("") + `</div></section>` : "";
  return `<div class="tpl-hero">${o.face ? `<span class="tpl-face" aria-hidden="true">${o.face}</span>` : ""}<b>${esc(template.name)}</b>${template.role && template.role !== template.name ? `<span>${esc(template.role)}</span>` : ""}</div>` +
    alert + text(t("members.instructions"), template.instructions) + text(t("members.personality"), template.personality) + skills + routines + apps;
}

function observeTemplateText(root: HTMLElement) {
  function measure(): void {
    if (!root.isConnected) return;
    const states = [...root.querySelectorAll<HTMLElement>("[data-tpl-text]")].map(text => ({
      button: text.nextElementSibling as HTMLButtonElement,
      clipped: text.scrollHeight > text.clientHeight || text.scrollWidth > text.clientWidth,
    }));
    for (const { button, clipped } of states) button.hidden = !clipped && button.getAttribute("aria-expanded") !== "true";
  }
  const observer = new ResizeObserver(measure);
  for (const text of root.querySelectorAll("[data-tpl-text]")) observer.observe(text);
  root.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-tpl-more]");
    if (!button) return;
    const text = button.previousElementSibling as HTMLElement;
    const open = button.getAttribute("aria-expanded") !== "true";
    button.setAttribute("aria-expanded", String(open));
    button.textContent = t(open ? "chat.showLess" : "chat.showAll");
    text.toggleAttribute("data-open", open);
    if (!open) measure();
  });
  measure();
  return { stop: () => observer.disconnect() };
}

export async function previewTemplate(raw: unknown, avatar: string, create: (member: NewMember) => Promise<Member | null>, groupId: number | null, done: () => void, catalogId?: string, request: PreviewRequest = {}): Promise<void> {
  try {
    const {template, findings = []} = await api.core<{template: MemberTemplate; findings?: ScanFinding[]}>("members.template", catalogId ? {action: "catalog-preview", catalog_id: catalogId} : {action: "preview", template: raw});
    if (request.current && !request.current()) return;
    let made: Member | null = null, busy = false;
    const body = `<div class="tpl-import" data-member-template>` +
      `<label class="mp-label">${esc(t("members.name"))}<input class="mb-fin" data-template-name value="${esc(template.name)}"></label>` +
      templateContents({...template, connections: []}, findings, {thirdParty: !request.starter, face: slimeFaceHTML({id: -1, avatar}, 64)}) +
      (template.connections.length ? `<section class="tpl-sec"><h4>${esc(t("template.connections"))}</h4><div class="tpl-card">${template.connections.map(app => `<div class="tpl-row" data-template-connection="${esc(app)}" data-connected="false">${appMarkHTML(app)}<div class="tpl-row-t"><b>${esc(connectionName(app))}</b><span>${esc(t("template.connectHelp"))}</span></div>${btn(esc(t("template.connect")), "sm", ` data-dlg="connect" data-app="${esc(app)}" disabled`)}</div>`).join("")}</div></section>` : "") + `</div>`;
    const dialog = openDialog({opener: request.opener?.(), title: t("template.preview"), cls: "template-preview", body,
      navigationSuspend: true, onClosing: () => disclosure.stop(),
      actions: {secondary: `<p class="note" data-template-notice>${esc(t("template.noGrants"))}</p>`, primary: {label: esc(t("template.import")), attrs: ' data-dlg="import"'}}, canClose: () => !busy,
      onAct(action, button) {
        if (busy) return;
        const name = cleanName(field.value);
        if (action === "import" && !name) {
          if (!field.hasAttribute("aria-invalid")) {
            field.setAttribute("aria-invalid", "true");
            field.parentElement!.insertAdjacentHTML("afterend", `<p class="note field-error" role="alert">${esc(t("members.nameEmpty"))}</p>`);
          }
          revealInvalid(field);
          return;
        }
        busy = true;
        const release = holdForSave(dialog.el);
        const run = async (): Promise<void> => {
          if (action === "import" && !made) {
            made = await create({name, template, avatar, group_id: groupId, ...(catalogId ? {catalog_id: catalogId} : {})});
            if (!made) return;
            field.value = made.name;
            field.disabled = true;
            button.remove();
            dialog.el.querySelector("[data-template-notice]")!.textContent = t("template.imported");
            done();
          } else if (action === "connect" && made) {
            const app = button.dataset.app!;
            const id = await connectTemplateApp(app);
            const tools = [...new Set([...(made.tools || []), id])];
            await api.membersUpdate(made.id, {tools});
            made = {...made, tools};
            for (const item of connections) if (item.dataset.app === app) {
              item.closest<HTMLElement>("[data-template-connection]")!.dataset.connected = "true";
              item.textContent = t("conn.signedIn");
            }
          }
        };
        void run().catch(error => toaster.info(describeError(error))).finally(() => {
          busy = false;
          release();
          for (const item of connections) item.disabled = !made || !!item.closest('[data-connected="true"]');
        });
      }});
    const disclosure = observeTemplateText(dialog.el.querySelector<HTMLElement>(".mb-dlg-body")!);
    const connections = [...dialog.el.querySelectorAll<HTMLButtonElement>('[data-dlg="connect"]')];
    const field = dialog.el.querySelector<HTMLInputElement>("[data-template-name]")!;
    field.addEventListener("input", () => {
      clearFieldError(field, dialog.el.querySelector(".field-error"));
    });
  } catch (error) {
    if (!request.current || request.current()) toaster.info(templateErrorText(error, catalogId ? "store" : "file"));
  }
}

async function connectTemplateApp(name: string): Promise<string> {
  const same = (text: string): boolean => text.toLocaleLowerCase() === name.toLocaleLowerCase();
  const {groups} = await api.toolsetsList();
  const existing = groups.find(group => same(group.id) || same(group.name));
  if (existing?.enabled && existing.status === "ready") return existing.id;
  if (existing && !existing.source) {
    const result = await api.integrationsConnect({id: existing.id});
    if (!result.connected) throw new Error(result.error);
    return result.server.id;
  }
  if (existing?.source === "google" || name === "google") {
    const result = await api.connectorsGoogleConnect();
    if (!result.connected) throw new Error(result.error || t("plugins.connectFailed"));
    return "google";
  }
  const {services} = await api.integrationsCatalog();
  const service = services.find(item => same(item.id) || same(item.name));
  if (service && !service.source) {
    const result = await api.integrationsConnect({catalog_id:service.id});
    if (!result.connected) throw new Error(result.error);
    return result.server.id;
  }
  const slug = existing?.id.replace(/^composio:/, "") || service?.id || name.toLowerCase().replace(/^composio:/, "").replace(/\s+/g, "");
  const result = await api.connectorsConnect(slug);
  if (!result.connected) throw new Error(result.error || t("plugins.connectFailed"));
  return `composio:${slug}`;
}
