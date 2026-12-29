import { cardHTML, cardPromptText, cardToggleHTML } from "./card";
import { isComposioTool } from "./composio-result";
import { getLocale, t } from "./i18n";
import type { MessageKey } from "./i18n/zh-TW";
import { linkedText } from "./message-content";
import { connectionMarkHTML } from "./secret-card";
import { serviceIconOf } from "./service-icons";
import type { ApprovalFacts, ApprovalField, PermissionCard } from "./types";
import { btn, esc, ico, iconButton, type IconName } from "./ui";

const areas = {
  computer: ["card.pcTitle", "monitor"],
  files: ["members.libraryFiles", "file"],
  members: ["approval.members", "person"],
  groups: ["approval.groups", "chat"],
  changes: ["approval.changes", "sliders"],
  tasks: ["forms.board", "tasks"],
  skills: ["completion.skills", "book"],
  routines: ["members.routines", "clock"],
  settings: ["nav.settings", "gear"],
  connections: ["approval.connections", "plug"],
  payments: ["vault.card", "wallet"],
  web: ["approval.web", "globe"],
} as const satisfies Record<string, [MessageKey, IconName]>;

const labels = {
  account: "conn.account", to: "mail.to", cc: "mail.cc", subject: "mail.subject", workspace: "cards.workspace", thread: "cards.thread",
  url: "conn.form.url", command: "conn.form.command", title: "approval.title", amount: "approval.amount",
  date: "approval.date", path: "approval.path", content: "approval.content", text: "approval.content",
  old_string: "approval.old", new_string: "approval.new", query: "approval.query", request: "approval.request",
  description: "approval.description", change: "approval.change", action: "approval.action", targets: "approval.targets",
  owner_name: "members.name", owner_about: "settings.ownerSection", agent_city: "agent.tool.weather",
  history_retention_days: "data.retention", languages: "transcription.title", agent_model: "speech.model",
  quick_model: "settings.quickModel", quick_effort: "chooser.effort", image_model: "media.image", video_model: "media.video",
  model_favorites: "chooser.favorites", first_bot_profile: "members.personality", raphael_draft_first: "mail.title",
  cleanup_model: "settings.035", stt_cloud_model: "settings.031", vision_model: "services.vision",
  web_search_enabled: "services.search", web_search_service: "services.search", web_read_enabled: "services.read",
  web_read_service: "services.read", pdf_service: "services.pdf", pdf_enabled: "services.pdf", vision_enabled: "services.vision",
  removes: "approval.removes", card: "approval.card", payment: "vault.card", outside: "approval.shared",
} as const;

const warnings = {
  irreversible: "approval.irreversible", delete: "approval.delete", security: "approval.security",
  replace: "approval.replace", outside: "approval.outside",
} as const;

interface Approval {
  id: string;
  actor: string;
  summary: string;
  facts?: ApprovalFacts;
  card?: PermissionCard;
  outcome?: string;
  actions: string;
  cls: string;
  attrs?: string;
}

function savedFacts({ card, summary }: Approval): ApprovalFacts {
  const local = card?.kind === "local_command" || card?.kind === "local_access";
  const service = card?.kind === "tool" || card?.kind === "tool_descriptor" ? card.service : "";
  const machine = card?.kind === "app" || card?.kind === "step";
  const description = card?.source === "routine" ? card.summary : card?.explain?.split("\n")[0];
  if (local) return { area: "computer", action: "command", description, command: summary, place: card.reason || "" };
  const fields: ApprovalField[] = [];
  if (card?.source === "routine" && card.reason) fields.push({ label: "content", value: card.reason });
  if (card?.message) {
    for (const [label, value] of Object.entries(card.message)) {
      if (value) fields.push({ label: label === "body" ? "content" : label, value });
    }
  }
  if (summary !== description || !fields.length) fields.push({ label: "action", value: summary });
  if (card?.source !== "routine" && card?.reason && card.reason !== summary && card.reason !== description) {
    fields.push({ name: t("card.details"), value: card.reason });
  }
  return { area: machine ? "computer" : service || isComposioTool(card?.service, card?.tool) ? "service" : "changes",
    action: machine ? "computer" : card?.kind === "tool_descriptor" ? "descriptor" : "saved",
    service, description, fields, target: card?.tool };
}

const memberActions = {
  member_delete: "approval.removeMember", member_create: "approval.createMember", create_member: "approval.createMember",
  member_update: "approval.updateMember",
} as const;

function memberAction(action: string | undefined, name: string): string | undefined {
  const key = memberActions[action as keyof typeof memberActions];
  return key && t(key, { p0: name }).replace(/\s+/g, " ").trim();
}

function actionText(facts: ApprovalFacts, area: string): string {
  const { action, target = "", count, verb = "" } = facts;
  const quoted = target ? t("chat.quoted", { p0: target }) : "";
  switch (action) {
    case "member_delete": return count ? t("approval.removeMany", { p0: count }) : memberAction(action, quoted)!;
    case "member_create": case "create_member": case "member_update": if (!count) return memberAction(action, quoted)!; break;
    case "changes": return t("approval.batch", { p0: count ?? 0 });
    case "save": case "edit": case "read": case "find": case "use": case "open":
      return t(`approval.${action}`, { p0: quoted }).trim();
    case "delete_file": return t("approval.removeFile", { p0: quoted });
    case "command": return t("approval.runCommand");
    case "web_read": return t("approval.readPage", { p0: target }).trim();
    case "web_search": return t("approval.search", { p0: quoted });
    case "search_flights": return t("approval.flights", { p0: area });
    case "search_hotels": return t("approval.hotels", { p0: area });
    case "descriptor": return t("approval.descriptor", { p0: quoted, p1: area });
    case "service": return t("approval.run", { p0: target, p1: area });
    case "payment": return t("approval.payment", { p0: target }).trim();
    case "computer": return target ? t("approval.use", { p0: quoted }) : t("approval.computer");
  }
  if (!verb) return facts.service ? t("approval.use", { p0: area }) : t("approval.changeSettings");
  const change = count ? memberAction(action, "") ?? verb : verb;
  const words = getLocale() === "en" ? change.slice(0, 1).toLowerCase() + change.slice(1) : change;
  if (count) return t("approval.multiple", { p0: words, p1: count });
  const key = labels[facts.setting as keyof typeof labels];
  const subject = key ? t("chat.quoted", { p0: t(key) }) : quoted;
  return [words, subject].filter(Boolean).join(getLocale().startsWith("zh") ? "" : " ");
}

function fieldHTML(row: ApprovalField, extra = false): string {
  const key = labels[row.label as keyof typeof labels];
  const label = [row.group, memberAction(row.action, "") ?? row.name ?? (key ? t(key) : "")].filter(Boolean).join(" · ");
  const value = row.value_key === "memberData" ? t("approval.memberData")
    : row.value_key === "paymentNotice" ? t("vault.cardNotice")
    : row.value_key === "notShown" ? t("approval.notShown") : row.value ?? "";
  return `<div class="card-field"${extra ? " data-extra" : ""}>${label ? `<span>${esc(label)}</span>` : ""}<span class="approval-value">${linkedText(value)}</span></div>`;
}

const commandHTML = (command: string): string =>
  command.split(/(\s+)/).map(piece => piece.includes("-") ? `<span>${esc(piece)}</span>` : esc(piece)).join("");

function wellHTML(id: string, { fields = [], more = [], command }: ApprovalFacts): string {
  const contents = command ? `<div class="approval-command"><pre class="local-command approval-value">${commandHTML(command)}</pre>${iconButton("copy", t("setup.copy"), " data-copy-command")}</div>`
    : fields.map(row => fieldHTML(row)).join("") + more.map(row => fieldHTML(row, true)).join("");
  if (!contents) return "";
  const key = `values-${id}`;
  return `<approval-values><div class="card-well" id="card-detail-${esc(key)}">${contents}</div>${cardToggleHTML(key, { hidden: !more.length && typeof ResizeObserver !== "undefined" })}</approval-values>`;
}

if (typeof customElements !== "undefined" && !customElements.get("approval-values")) {
  customElements.define("approval-values", class extends HTMLElement {
    private size?: ResizeObserver;

    connectedCallback(): void {
      if (typeof ResizeObserver === "undefined") return;
      this.size = new ResizeObserver(() => {
        const toggle = this.querySelector<HTMLButtonElement>("[data-card-disclosure]");
        if (!toggle || !this.clientWidth || toggle.getAttribute("aria-expanded") === "true") return;
        toggle.hidden = !this.querySelector("[data-extra]") &&
          !Array.from(this.querySelectorAll<HTMLElement>(".approval-value")).some(el => el.scrollHeight > el.clientHeight);
      });
      this.size.observe(this);
    }

    disconnectedCallback(): void {
      this.size?.disconnect();
    }
  });
}

export function approvalHTML(input: Approval): string {
  const { id, actor, card, outcome, actions, cls, attrs } = input;
  const facts = input.facts ?? savedFacts(input);
  const { area, description, service, machine } = facts;
  const [word, icon] = areas[area as keyof typeof areas] ?? areas.connections;
  const app = area === "service";
  const name = app ? service || card?.service || t("cards.connectedApps") : t(word);
  const logo = app && !serviceIconOf({ name }) && card?.tool ? card.tool.replace(/_/g, " ") : name;
  const mark = app ? connectionMarkHTML(logo) : `<span class="mono md" aria-hidden="true">${ico(icon)}</span>`;
  const action = description || actionText(facts, name);
  const memberWords = description && !getLocale().startsWith("zh");
  const title = !description && facts.action === "saved" && app ? t("cards.useApp", { p0: actor, p1: name })
    : t(memberWords ? "approval.says" : "approval.wants", { p0: actor, p1: action });
  const computer = machine === "local" ? t("agent.thisPc") : machine === "member" ? t("approval.memberComputer", { p0: actor }) : "";
  const underHome = facts.home_relative;
  const desktop = underHome?.length === 1 && underHome[0] === "Desktop";
  const folder = desktop ? t("approval.desktop") : underHome?.join(" / ") || facts.place;
  const place = [computer, folder].filter(Boolean).join(" · ");
  const details = `<div class="approval-action"><b class="card-title cc-name">${esc(title)}</b>` +
    (place ? `<div class="approval-place"${underHome ? ` title="${esc(facts.place ?? "")}"` : ""}>${esc(place)}</div>` : "") + `</div>` + wellHTML(id, facts);
  const settled = outcome !== undefined;
  const status = settled ? outcome : cardPromptText("permission");
  const state = settled ? "ready" : "waiting";
  const line = mark + `<span class="approval-line"><b>${esc(name)}</b>` +
    (status ? ` <span class="card-status is-${state}" role="status"><span data-card-status-text>${esc(status)}</span></span>` : "") +
    (settled ? ` · ${esc(action)}` : "") + "</span>";
  const header = settled ? btn(line, "approval-head card-heading", ` data-card-disclosure aria-expanded="false" aria-controls="card-detail-${esc(id)}"`)
    : `<header class="card-head"><div class="approval-head card-heading">${line}</div></header>`;
  const caution = (facts.warnings ?? []).map(code => {
    const key = code === "irreversible" && facts.action === "member_delete" ? "approval.removeWarning"
      : code === "replace" && desktop ? "approval.replaceDesktop" : warnings[code as keyof typeof warnings];
    return key ? `<p class="card-shield">${ico("warning")}${esc(t(key))}</p>` : "";
  }).join("");
  return cardHTML({ title, header, status: state, cls: `approval-card ${cls}`, attrs, actions,
    content: settled ? `<div class="card-detail" id="card-detail-${esc(id)}" hidden>${details}</div>` : details + caution });
}
