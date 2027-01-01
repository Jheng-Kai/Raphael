import { formatBytes, listText } from "./format";
import { fromIme } from "../shared/ime";
import { searchOnCommit } from "./composition";
import { core, membersList, pickImportSource } from "./api";
import type { MainEvent, WireAttachment } from "./types";
import { t } from "./i18n";
import type { MessageKey } from "./i18n/zh-TW";
import { isTopLayer } from "./dismissals";
import { confirmDelete, openDialog, type Dialog } from "./member-dialogs";
import { findsName } from "./find-match";
import { faceHTML, groupFacesHTML, RAPHAEL_ID } from "./members";
import { raphaelName } from "./raphael";
import { replyContentHTML } from "./message-content";
import { rememberLayerBack } from "./nav-history";
import { bindNavLayer, keepEditedField } from "./nav-layers";
import { actionRow, backButton, btn, closeMenu, esc, fieldHTML, ico, iconBtn, menuIsOpenFor, openPopover, pageBar, tg, toaster } from "./ui";
import "./skill-library.css";

export type Access = "all" | number[];
export interface LibrarySkill { id: number; name: string; description: string; enabled: boolean; update_waiting?: boolean; revision?: string }
export interface LibraryPackage {
  key: string; name: string; kind: "plugin" | "pack" | "single"; source: string; description: string; version: string;
  enabled: boolean; access: Access; updatable: boolean; latest?: boolean | null; skills: LibrarySkill[];
}
export interface LibraryMember { id: number; name: string }
export interface SkippedSkill { name: string; held_by: string }
type Face = Parameters<typeof faceHTML>[0];
export interface ImportStep { kind: "fetch" | "read" | "install"; done: number; total: number }
export interface SkillLibraryView {
  packages: LibraryPackage[]; members: LibraryMember[]; loaded: boolean; failed: boolean;
  page: string | null; busy: boolean; refreshing: Set<string>; replacing: Map<string, number>; error: string;
  draft: string;
  importId: string;
  source: string;
  step: ImportStep;
  stopping: boolean;
  notSkill: { found: HandOff; held: Held } | null;
  alone: Record<string, unknown> | null;
  skill: number | null; doc: { id: number; text: string } | null; docFailed: boolean;
  skipped: { key: string; items: SkippedSkill[] } | null;
  renaming: { id: number; name: string } | null;
}
export const emptySkillLibraryView = (): SkillLibraryView => ({
  packages: [], members: [], loaded: false, failed: false, page: null, busy: false, refreshing: new Set(), replacing: new Map(), error: "",
  draft: "", importId: "", source: "", step: { kind: "fetch", done: 0, total: 0 }, stopping: false, notSkill: null, alone: null,
  skill: null, doc: null, docFailed: false, skipped: null, renaming: null,
});

const CAUSES = {
  archive: "skillLib.badArchive", file: "skillLib.badArchive", size: "skillLib.tooLarge", not_found: "skillLib.noSkill",
  name: "skillLib.badName", skill: "skillLib.invalidDocument", source: "skillLib.unsupported", unsupported: "skillLib.unsupported",
} as const satisfies Record<string, MessageKey>;
const MAX_FILE = 128 * 1024 * 1024;
const tooLarge = (name: string, size: number): string => t("skillLib.sizeUpload", { p0: name, p1: formatBytes(size), p2: formatBytes(MAX_FILE) });
const SKIPPED_FOLDERS = new Set(["node_modules", ".git", "__pycache__", "__MACOSX"]);
const leftover = (name: string): boolean => name === ".DS_Store" || name.startsWith("._");
const ACCESS_SEARCH_FROM = 6;
const INLINE_TEXT = 1500;

export function accessText(access: Access, members: LibraryMember[]): string {
  if (access === "all") return t("vault.everyone");
  if (!access.length) return t("skillLib.nobody");
  const names = access.map(id => members.find(m => m.id === id)?.name).filter((name): name is string => !!name);
  return names.length <= 2 ? listText(names) : t("skillLib.people", { count: names.length });
}

const busyAttr = (p: LibraryPackage, v: SkillLibraryView): string => v.refreshing.has(p.key) ? " disabled" : "";

const accessHTML = (p: LibraryPackage, v: SkillLibraryView): string =>
  `<button type="button" class="sel skl-access" data-skl="access" data-key="${esc(p.key)}" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(t("vault.access"))}"${busyAttr(p, v)}>` +
  `<span>${esc(accessText(p.access, v.members))}</span>${ico("down")}</button>`;

const switchHTML = (p: LibraryPackage, v: SkillLibraryView): string =>
  tg(p.enabled, `${t("members.profile.enable")} ${p.name}`, ` data-skl="toggle" data-key="${esc(p.key)}"${busyAttr(p, v)}`);

const controlsHTML = (p: LibraryPackage, v: SkillLibraryView): string => `<div class="ctl">${accessHTML(p, v)}${switchHTML(p, v)}</div>`;

function updateHTML(p: LibraryPackage, v: SkillLibraryView): string {
  if (!p.updatable || v.replacing.has(p.key)) return "";
  const busy = v.refreshing.has(p.key);
  if (p.latest === true && !busy && p.skills.some(skill => skill.update_waiting)) return "";
  if (p.latest === true && !busy) return `<span class="skl-latest">${ico("check")}${esc(t("skillLib.latest"))}</span>`;
  return btn((busy ? `<span class="spin" aria-hidden="true"></span>` : "") + esc(t("skillLib.update")), "sm skl-update",
    ` data-skl="refresh" data-key="${esc(p.key)}"${busy ? ' disabled aria-busy="true"' : ""}`);
}

const removeHTML = (p: LibraryPackage, v: SkillLibraryView): string =>
  `<div class="ctl">${iconBtn("trash", t(isPlugin(p) ? "skillLib.removePlugin" : "skillLib.removeSkill"), ` data-skl="remove" data-key="${esc(p.key)}"${busyAttr(p, v)}`, "", { danger: true })}</div>`;

const isPlugin = (p: LibraryPackage): boolean => p.kind === "plugin" || p.skills.length > 1;
const hasPage = (p: LibraryPackage | undefined): p is LibraryPackage => !!p && isPlugin(p);

const descriptionOf = (p: LibraryPackage): string =>
  p.description || (isPlugin(p) ? "" : p.skills[0]?.description ?? "");

function packageHTML(p: LibraryPackage, v: SkillLibraryView): string {
  const plugin = isPlugin(p);
  const count = plugin ? '<span class="skl-count">' + esc(t(p.skills.length === 1 ? "skillLib.countOne" : "skillLib.count", { count: p.skills.length })) + ico("right") + '</span>' : "";
  const words = libraryLabelHTML(p.name, p.skills.some(s => s.update_waiting) ? t("skillLib.updateWaiting") : descriptionOf(p), count);
  const name = plugin
    ? '<button type="button" class="btn skl-open" data-skl="open" data-key="' + esc(p.key) + '">' + words + '</button>'
    : '<button type="button" class="btn skl-single skl-doc-open" data-skl="open-skill" data-key="' + esc(p.key) + '" data-id="' + (p.skills[0]?.id ?? "") + '" data-library-skill="' + (p.skills[0]?.id ?? "") + '">' + words + '</button>';
  return libraryRowHTML("skl-pack", `data-skl-pack="${esc(p.key)}"`, name, controlsHTML(p, v));
}

export function libraryLabelHTML(name: string, description: string, count = ""): string {
  return `<span class="lbl skl-label"><span class="t skl-title"><span class="skl-name">${esc(name)}</span>${count}</span>` +
    (description ? `<span class="d skl-description">${esc(description)}</span>` : "") + "</span>";
}

function libraryRowHTML(className: string, attrs: string, label: string, controls: string): string {
  return `<div class="row row-open skl-entry ${className}" ${attrs}>${label}${controls}</div>`;
}

const skillToggleHTML = (p: LibraryPackage, skill: LibrarySkill, v: SkillLibraryView): string =>
  tg(skill.enabled, `${t("members.profile.enable")} ${skill.name}`, ` data-skl="skill" data-key="${esc(p.key)}" data-id="${skill.id}"${p.enabled && !v.refreshing.has(p.key) ? "" : " disabled"}`);

const skillRenameHTML = (p: LibraryPackage, skill: LibrarySkill, v: SkillLibraryView): string =>
  p.key.startsWith("set:") ? "" : iconBtn("pencil", t("skillLib.rename"), ` data-skl="skill-rename" data-key="${esc(p.key)}" data-id="${skill.id}"${v.refreshing.has(p.key) ? " disabled" : ""}`);

const skillRemoveHTML = (p: LibraryPackage, skill: LibrarySkill, v: SkillLibraryView): string =>
  iconBtn("trash", t("skillLib.remove"), ` data-skl="skill-remove" data-key="${esc(p.key)}" data-id="${skill.id}"${v.refreshing.has(p.key) ? " disabled" : ""}`, "", { danger: true });

function pluginSkillHTML(p: LibraryPackage, skill: LibrarySkill, v: SkillLibraryView): string {
  const label = `<button type="button" class="btn skl-single skl-doc-open" data-skl="open-skill" data-key="${esc(p.key)}" data-id="${skill.id}">${libraryLabelHTML(skill.name, skill.description)}</button>`;
  return libraryRowHTML("skl-skill", `data-library-skill="${skill.id}"`, label, `<div class="ctl">${skillToggleHTML(p, skill, v)}</div>`);
}

const headingHTML = (kind: "plugins" | "skills", action: string): string => {
  const words = '<h2 id="skl-' + kind + '">' + esc(t(kind === "plugins" ? "skillLib.plugins" : "skillLib.skills")) + '</h2>';
  return action ? '<div class="data-heading">' + words + action + '</div>' : words;
};

function packageSectionHTML(kind: "plugins" | "skills", packages: LibraryPackage[], v: SkillLibraryView, action: string): string {
  if (!packages.length) return "";
  return '<section class="sgroup skl-section" data-skl-section="' + kind + '" aria-labelledby="skl-' + kind + '">' +
    headingHTML(kind, action) + '<div class="slist skl-list">' + packages.map(p => packageHTML(p, v)).join("") + '</div></section>';
}

const tileHTML = (size: "lg" | "sm"): string => `<span class="cs-tile ${size} skl-tile" aria-hidden="true">${ico("sparkle")}</span>`;

const sourceHTML = (p: LibraryPackage): string => p.source || p.version
  ? `<span class="skl-source">${p.source ? `<span>${esc(p.source)}</span>` : ""}${p.version ? `<span>${esc(p.version)}</span>` : ""}</span>` : "";

const pageHeadHTML = (title: string, words: string, actions: string, attrs = "", renaming = false): string => pageBar(
  backButton(t("chooser.back"), ' data-skl="back" data-k="skl-back"'),
  `${tileHTML("sm")}<span>${esc(title)}</span>`, "", " data-late-title") +
  `<div class="cs-app skl-head"${attrs}>${tileHTML("lg")}<div class="skl-head-words">` +
  (renaming
    ? `<span class="skl-rename" id="set-title">${fieldHTML(t("skillLib.rename"), title, { id: "skl-rename", max: 100 })}</span>`
    : `<h1 class="skl-page-name" id="set-title" tabindex="-1">${esc(title)}</h1>`) +
  `${words ? `<p class="skl-line">${words}</p>` : ""}</div><div class="cs-join">${actions}</div></div>`;

const packageHeadHTML = (p: LibraryPackage, v: SkillLibraryView, title = p.name, kind = ""): string =>
  pageHeadHTML(title, kind + sourceHTML(p), updateHTML(p, v) + removeHTML(p, v), ` data-skl-pack="${esc(p.key)}"`);

const aboutHTML = (description: string): string => description ? `<p class="cs-desc skl-about">${esc(description)}</p>` : "";

function skippedHTML(v: SkillLibraryView, key?: string): string {
  const skipped = v.skipped;
  if (!skipped?.items.length || (key !== undefined && skipped.key !== key)) return "";
  const items = skipped.items.map(item => `<li>${esc(item.held_by ? t("skillLib.leftOutIn", { p0: item.name, p1: item.held_by }) : item.name)}</li>`).join("");
  return `<div class="skl-skipped" role="status"><p>${esc(t(skipped.items.length === 1 ? "skillLib.leftOutOne" : "skillLib.leftOut", { count: skipped.items.length }))}</p><ul>${items}</ul></div>`;
}

function waitingHTML(p: LibraryPackage, v: SkillLibraryView, skills = p.skills): string {
  return skills.filter(skill => skill.update_waiting).map(skill => {
    const busy = v.replacing.get(p.key) === skill.id;
    const warning = `skl-replace-${skill.id}`;
    const button = actionRow({ destructive: {
      label: (busy ? '<span class="spin" aria-hidden="true"></span>' : "") + esc(t("skillLib.replaceVersion")), kind: "sm",
      attrs: ` data-skl="replace" data-id="${skill.id}" data-key="${esc(p.key)}" aria-describedby="${warning}"` +
        busyAttr(p, v) + (busy ? ' aria-busy="true"' : ""),
    } });
    return `<div class="skl-about"><p role="status" id="${warning}">${esc(t("skillLib.replaceWarning", { p0: skill.name }))}</p>${button}</div>`;
  }).join("");
}

function packagePageHTML(p: LibraryPackage, v: SkillLibraryView, notice: string): string {
  const skills = p.skills.map(skill => pluginSkillHTML(p, skill, v)).join("");
  return `<section class="skl skl-page" data-skl-page="${esc(p.key)}" aria-labelledby="set-title">` +
    packageHeadHTML(p, v) + notice + skippedHTML(v, p.key) + waitingHTML(p, v) +
    aboutHTML(p.description) + `<div class="slist skl-skills">${skills}</div></section>`;
}

export const documentBody = (text: string): string => text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "").trim();

function skillPageHTML(p: LibraryPackage, skill: LibrarySkill, v: SkillLibraryView, notice: string): string {
  const alone = !isPlugin(p), renaming = v.renaming?.id === skill.id ? v.renaming : null;
  const head = alone ? packageHeadHTML(p, v, skill.name, `<span>${esc(t("template.review.skill"))}</span>`)
    : pageHeadHTML(renaming?.name ?? skill.name, `<span>${esc(p.name)}</span>`, skillRenameHTML(p, skill, v) + skillRemoveHTML(p, skill, v), "", !!renaming);
  const doc = v.doc?.id === skill.id ? documentBody(v.doc.text) : null;
  const body = doc !== null ? (doc ? replyContentHTML(doc) : "")
    : v.docFailed ? `<p class="d skl-empty" role="alert">${esc(t("skillLib.failed"))}</p>` : `<p class="d skl-empty">${esc(t("vault.busy"))}</p>`;
  return `<section class="skl skl-page skl-doc-page" data-skl-page="${esc(p.key)}" data-skl-doc="${skill.id}" aria-labelledby="set-title">` +
    head + notice + waitingHTML(p, v, [skill]) + aboutHTML(skill.description) + `<div class="skl-doc">${body}</div></section>`;
}

const importButtonHTML = (): string => btn(esc(t("skillLib.import")), "sm skl-add", ' data-skl="import-open"');

export function stepWords(step: ImportStep): string {
  if (step.kind === "install") return t("skillLib.stepInstall");
  if (step.kind === "fetch") return t("skillLib.stepFetch");
  return step.total ? t("skillLib.stepRead", { p0: String(step.done), p1: String(step.total) }) : t("skillLib.stepReadBare");
}

export const importPercent = (step: ImportStep): number =>
  step.kind === "fetch" ? 10 : step.kind === "install" ? 95 : step.total ? Math.round(15 + 75 * Math.min(1, step.done / step.total)) : 50;

export const importTitle = (v: SkillLibraryView): string =>
  v.busy ? (v.source ? t("skillLib.importingTitle", { p0: v.source }) : t("skillLib.importingBare")) : t("skillLib.importTitle");

const NOT_SKILL = {
  text: "skillLib.notSkillText", file: "skillLib.notSkillFile", path: "skillLib.notSkillFile", link: "skillLib.notSkillLink",
  folder: "skillLib.notSkillFolder",
} as const satisfies Record<string, MessageKey>;

function importBodyHTML(v: SkillLibraryView): string {
  if (v.busy) {
    const percent = importPercent(v.step);
    return `<div class="skl-import is-busy">` +
      `<div class="bar skl-bar" role="progressbar" aria-label="${esc(importTitle(v))}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><i style="width:${percent}%"></i></div>` +
      `<p class="d skl-step" role="status">${esc(stepWords(v.step))}</p>` +
      actionRow({ secondary: btn(esc(t("common.cancel")), "", ` data-skl="import-cancel"${v.stopping || v.step.kind === "install" ? " disabled" : ""}`), cls: "skl-actions" }) +
      `</div>`;
  }
  if (v.notSkill) {
    return `<div class="skl-import">` +
      `<p class="skl-notice" role="status">${esc(t(NOT_SKILL[v.notSkill.found.kind]))}</p>` +
      actionRow({ secondary: btn(esc(t("skillLib.another")), "", ' data-skl="import-another"'),
        primary: { label: esc(t("skillLib.askRaphael")), attrs: ' data-skl="import-ask"' }, cls: "skl-actions" }) +
      `</div>`;
  }
  const address = t("skillLib.addressHint");
  return `<div class="skl-import" data-skl-drop>` +
    `<div class="skl-zone"><span class="skl-zone-icon" aria-hidden="true">${ico("upload")}</span>` +
    `<p class="skl-zone-words">${esc(t("skillLib.dropWords"))}</p>` +
    btn(esc(t("skillLib.choose")), "sm", ' data-skl="pick"') + `</div>` +
    `<div class="skl-url">${fieldHTML(address, v.draft, { id: "skl-input", icon: "link", label: address,
      end: iconBtn("arrowRight", t("skillLib.import"), ` data-skl="import-go"${v.draft.trim() ? "" : " disabled"}`, "field-go") })}</div>` +
    (v.error ? `<p class="skl-error" role="alert">${esc(v.error)}</p>` : "") +
    (v.error && v.alone ? btn(esc(t("skillLib.alone")), "sm skl-alone", ' data-skl="import-alone"') : "") +
    `</div>`;
}

export function skillLibraryHTML(v: SkillLibraryView, { listHeader = "", notice = "" }:
  { listHeader?: string; notice?: string } = {}): string {
  const page = v.page ? v.packages.find(p => p.key === v.page) : undefined;
  const skill = v.skill === null ? undefined : page?.skills.find(item => item.id === v.skill);
  if (page && skill) return skillPageHTML(page, skill, v, notice);
  if (hasPage(page)) return packagePageHTML(page, v, notice);
  const quiet = (words: string, attrs = ""): string => headingHTML("skills", importButtonHTML()) + `<div class="slist skl-list"><p class="skl-empty"${attrs}>${esc(words)}</p></div>`;
  const plugins = v.packages.filter(isPlugin), alone = v.packages.filter(p => !isPlugin(p));
  const list = v.failed ? quiet(t("skillLib.loadFailed"), ' role="alert"')
    : !v.loaded ? quiet(t("vault.busy"))
    : v.packages.length ? packageSectionHTML("plugins", plugins, v, importButtonHTML()) +
      packageSectionHTML("skills", alone, v, plugins.length ? "" : importButtonHTML())
    : quiet(t("skillLib.empty"));
  return listHeader + notice + `<section class="sgroup skl" aria-label="${esc(t("settings.paneSkills"))}">` +
    skippedHTML(v) + list + `</section>`;
}

const base64 = (bytes: ArrayBuffer): string => {
  let binary = "";
  const view = new Uint8Array(bytes);
  for (let at = 0; at < view.length; at += 0x8000) binary += String.fromCharCode(...view.subarray(at, at + 0x8000));
  return btoa(binary);
};

interface Detail {
  reason?: string; file?: string; size?: number; limit?: number; line?: number; status?: number; repo?: string; name?: string;
  host?: string; skill?: string; held_by?: string; incoming?: string; why?: string; files?: string[];
}

function reasonText(kind: string, d: Detail): string | null {
  const file = d.file ?? "";
  switch (`${kind}.${d.reason ?? ""}`) {
    case "size.file": return t("skillLib.sizeFile", { p0: file || "SKILL.md", p1: formatBytes(d.size ?? 0), p2: formatBytes(d.limit ?? 0) });
    case "size.package": return t("skillLib.sizePackage", { p0: file, p2: formatBytes(d.limit ?? 0) });
    case "size.files": return t("skillLib.sizeFiles", { p0: String(d.limit ?? "") });
    case "size.upload": return t("skillLib.sizeUpload", { p0: file, p1: formatBytes(d.size ?? 0), p2: formatBytes(d.limit ?? 0) });
    case "size.listing": case "size.scan": case "size.depth": return t("skillLib.sizeListing");
    case "download.network": return t("skillLib.downNetwork");
    case "download.timeout": return t("skillLib.downTimeout");
    case "download.rate_limit": return t("skillLib.downLimit");
    case "download.status": return t("skillLib.downStatus", { p0: String(d.status || "?") });
    case "download.changed": return t("skillLib.downChanged", { p0: file });
    case "not_found.repo": return t("skillLib.notFoundRepo", { p0: d.repo ?? "" });
    case "not_found.no_skill": return t("skillLib.noSkill");
    case "not_found.ref": case "not_found.path": case "not_found.source": case "not_found.skill":
      return t("skillLib.notFoundPath", { p0: d.name ?? file });
    case "skill.front_matter": return t("skillLib.frontMatter", { p0: file || "SKILL.md", p1: String(d.line ?? 1) });
    case "skill.encoding": return t("skillLib.encoding", { p0: file || "SKILL.md" });
    case "archive.path": case "archive.entry": return t("skillLib.badEntry", { p0: file });
    case "archive.unreadable": return t("skillLib.badArchive");
    case "source.host": return t("skillLib.sourceHost", { p0: d.host ?? "" });
    case "source.git_missing": return t("skillLib.gitMissing");
    case "source.git_sign_in": return t("skillLib.gitSignIn", { p0: d.host ?? "" });
    case "source.git_host_key": return t("skillLib.gitHostKey", { p0: d.host ?? "" });
    case "source.git_credentials": return t("skillLib.gitCredentials");
    case "download.git_network": return t("skillLib.gitNetwork", { p0: d.host ?? "" });
    case "download.git_failed": return t("skillLib.gitFailed", { p0: d.why ?? "" });
    case "source.linked": return t("skillLib.linkRefused", { p0: file });
    case "source.path": case "source.unreadable": case "io.disk": return t("skillLib.unreadable", { p0: file });
    case "source.redirect": case "source.insecure": case "source.invalid": case "source.empty": case "source.not_skill_file":
    case "source.file_type": return t("skillLib.unsupported");
    case "source.needs_files": return t("skillLib.needsFiles", { p0: listText((d.files?.length ? d.files : [file]).slice(0, 3).map(String)) });
    default: return null;
  }
}

export function failureText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const kind = /Invalid params: ([a-z_]+): (.*)$/s.exec(raw);
  let detail: Detail = {};
  let message = kind?.[2] ?? "";
  const tail = /\s*\[\[(\{.*\})\]\]\s*$/s.exec(message);
  if (tail) {
    message = message.slice(0, tail.index);
    try { detail = JSON.parse(tail[1]!) as Detail; } catch { }
  }
  if (kind?.[1] === "taken") {
    if (detail.reason === "clash" && detail.held_by) {
      const names = { p0: detail.skill ?? "", p1: detail.held_by };
      return detail.incoming ? t("skillLib.duplicateBoth", { ...names, p2: detail.incoming }) : t("skillLib.duplicateIn", names);
    }
    const held = /named (\S+) already exists in the package "(.*)"(?: \(switched off\))?$/s.exec(message);
    if (held) return t("skillLib.duplicateIn", { p0: held[1], p1: held[2] });
    return t("skillLib.duplicate", { p0: /named (\S+)/.exec(message)?.[1] ?? message });
  }
  if (kind) {
    const cause = reasonText(kind[1]!, detail);
    if (cause) return cause;
  }
  return kind && kind[1] in CAUSES ? t(CAUSES[kind[1] as keyof typeof CAUSES]) : t("skillLib.failed");
}

interface Picked { path: string; file: File }

interface HandOff { kind: "text" | "file" | "link" | "path" | "folder"; label: string; address?: string; path?: string }
interface Held { text?: string; file?: File }

export function gitHost(text: string): string {
  const one = text.trim().replace(/^([\w.-]+@[A-Za-z0-9.-]+):\s+/, "$1:");
  const found = /^(?:ssh:\/\/(?:[^@/\s]+@)?|[\w.-]+@)([A-Za-z0-9][A-Za-z0-9.-]*)(?::\s*[\w.~+%/-]|:\d+\/|\/)/.exec(one)
    ?? /^https:\/\/(?:[^@/\s]+@)?([A-Za-z0-9][A-Za-z0-9.-]*)\//.exec(one);
  const host = found?.[1]?.toLowerCase() ?? "";
  return host && !/^(?:www\.)?(?:github\.com|skills\.sh)$|^raw\.githubusercontent\.com$/.test(host) && !/\s/.test(one) ? host : "";
}

export function sourceName(params: Record<string, unknown>): string {
  const file = params.file as { name?: string } | undefined;
  if (file?.name) return file.name;
  if (Array.isArray(params.files)) {
    const first = String((params.files[0] as { path?: string } | undefined)?.path ?? "").split("/")[0] ?? "";
    return params.files.length > 1 && first && params.files.some(item => String((item as { path?: string }).path ?? "").includes("/")) ? first : "";
  }
  const where = typeof params.source === "string" ? params.source : typeof params.text === "string" ? params.text.trim() : "";
  if (!where) return "";
  if (/^local:/.test(where)) {
    const parts = where.slice(6).split(/[\\/]/).filter(Boolean);
    return (/^SKILL\.md$/i.test(parts[parts.length - 1] ?? "") ? parts[parts.length - 2] : parts[parts.length - 1]) ?? "";
  }
  if (/\n/.test(where)) return /^name:[ \t]*["']?([^"'\n]+)/m.exec(where)?.[1]?.trim() ?? "";
  const git = /^(?:[\w.-]+@[\w.-]+:[ \t]*|ssh:\/\/[^/]+\/|https?:\/\/[^/]+\/)?((?:[\w.~+%-]+\/)*[\w.~+%-]+)/.exec(where.replace(/^(?:https?:\/\/)?(?:www\.)?(?:github\.com|skills\.sh)\//, ""))?.[1] ?? "";
  const repository = git.split("/").filter(Boolean);
  const named = gitHost(where) ? repository[repository.length - 1] : repository[Math.min(1, repository.length - 1)];
  return (named ?? "").replace(/\.git$/, "");
}

const newImportId = (): string => (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`).slice(0, 40);

async function droppedFiles(data: DataTransfer): Promise<Picked[]> {
  const entries = [...(data.items ?? [])].map(item => item.webkitGetAsEntry?.() ?? null);
  if (!entries.length || entries.some(entry => !entry)) return [...(data.files ?? [])].map(file => ({ path: file.name, file }));
  const found: Picked[] = [];
  const read = async (entry: FileSystemEntry, base: string): Promise<void> => {
    if (entry.isFile && leftover(entry.name)) return;
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      found.push({ path: base + entry.name, file });
    } else if (entry.isDirectory && !SKIPPED_FOLDERS.has(entry.name)) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        for (const child of batch) await read(child, base + entry.name + "/");
      }
    }
  };
  for (const entry of entries) await read(entry!, "");
  return found;
}

export function openAccessMenu(anchor: HTMLElement, members: Face[], current: () => Access, set: (access: Access) => void): void {
    const team = (): string => groupFacesHTML(members.filter(m => m.id !== RAPHAEL_ID), 20);
    const parts = (lead: string, name: string, on: boolean): string =>
      `<span class="mlead" aria-hidden="true">${lead}</span><span class="mt">${esc(name)}</span><span class="ck">${on ? ico("check") : ""}</span>`;
    const searchable = members.length > ACCESS_SEARCH_FROM;
    let query = "";
    const top = (access: Access): string =>
      `<button type="button" role="menuitemradio" tabindex="-1" data-access="all" aria-checked="${access === "all"}">${parts(team(), t("vault.everyone"), access === "all")}</button>`;
    const rows = (access: Access): string => {
      const shown = members.filter(m => !query.trim() || findsName([m.name], query.trim()));
      return shown.length ? shown.map(m => {
        const on = access === "all" || access.includes(m.id);
        return `<button type="button" role="menuitemcheckbox" tabindex="-1" data-member="${m.id}" aria-checked="${on}">${parts(faceHTML(m, 20), m.name, on)}</button>`;
      }).join("") : `<p class="lang-none">${esc(t("skillLib.accessNone"))}</p>`;
    };
    const none = (access: Access): string =>
      `<button type="button" role="menuitem" tabindex="-1" data-access="none" aria-disabled="${Array.isArray(access) && access.length === 0}">` +
      `<span class="mt">${esc(t("skillLib.accessClear"))}</span></button>`;
    const find = searchable
      ? `<label class="lang-search skl-access-search">${ico("search")}<input type="search" data-skl-search autocomplete="off" spellcheck="false" placeholder="${esc(t("skillLib.accessSearch"))}" aria-label="${esc(t("skillLib.accessSearch"))}"></label>`
      : "";
    const access0 = current();
    const menu = openPopover(anchor,
      `<div class="skl-access-top">${top(access0)}</div><div class="menu-sep" role="separator"></div>${find}` +
      `<div class="skl-access-list" role="group" aria-label="${esc(t("vault.access"))}">${rows(access0)}</div>` +
      `<div class="menu-sep" role="separator"></div><div class="skl-access-foot">${none(access0)}</div>`,
      { className: "menu skl-access-menu", role: "menu", label: t("vault.access") });
    const paint = (access: Access): void => {
      menu.querySelector(".skl-access-top")!.innerHTML = top(access);
      menu.querySelector(".skl-access-list")!.innerHTML = rows(access);
      menu.querySelector(".skl-access-foot")!.innerHTML = none(access);
    };
    const search = menu.querySelector<HTMLInputElement>("[data-skl-search]");
    if (search) searchOnCommit(search, () => { query = search.value; paint(current()); });
    search?.addEventListener("keydown", event => {
      if (event.key !== "Enter" || fromIme(event)) return;
      const first = menu.querySelector<HTMLElement>("[data-member]");
      if (first) { event.preventDefault(); first.click(); }
    });
    menu.addEventListener("click", event => {
      const pick = (event.target as Element).closest<HTMLElement>("[data-access], [data-member]");
      if (!pick) return;
      let access: Access;
      if (pick.dataset.access === "all") access = "all";
      else if (pick.dataset.access === "none") {
        if (pick.getAttribute("aria-disabled") === "true") return;
        access = [];
      } else {
        const id = Number(pick.dataset.member);
        const was = current(), now = was === "all" ? members.map(m => m.id) : was;
        access = now.includes(id) ? now.filter(other => other !== id) : [...now, id];
        if (members.length && access.length === members.length) access = "all";
      }
      set(access);
      paint(access);
      const again = pick.dataset.access ? `[data-access="${pick.dataset.access}"]` : `[data-member="${pick.dataset.member}"]`;
      menu.querySelector<HTMLElement>(again)?.focus();
      const label = anchor.querySelector("span");
      if (label) label.textContent = accessText(access, members);
      if (access === "all") { closeMenu(); anchor.focus({ preventScroll: true }); }
    });
    (search ?? menu.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu).focus({ preventScroll: true });
}

export function createSkillLibrary(root: HTMLElement, redrawTab: () => void, scroller: () => HTMLElement | null = () => root,
  handOff: (words: string, attachments: WireAttachment[]) => boolean = () => false) {
  const state = emptySkillLibraryView();
  let dlg: Dialog | null = null;
  const field = (): HTMLInputElement | null => dlg?.el.querySelector<HTMLInputElement>("#skl-input") ?? null;
  const redraw = (): void => {
    const focused = root.querySelector<HTMLElement>('[data-skl="open-skill"]:focus')?.dataset.id;
    redrawTab();
    if (focused && document.activeElement === document.body) skillButton(focused)?.focus({ preventScroll: true });
    const el = dlg?.el;
    if (!el) return;
    const before = el.querySelector<HTMLElement>(".skl-import")?.className;
    const typing = document.activeElement === field();
    el.querySelector(".mb-dlg-body")!.innerHTML = importBodyHTML(state);
    el.querySelector(".mb-dlg-head h2")!.textContent = importTitle(state);
    el.classList.toggle("is-working", state.busy);
    if (typing && field()) field()!.focus({ preventScroll: true });
    else if (before !== el.querySelector<HTMLElement>(".skl-import")?.className && !el.contains(document.activeElement)) {
      el.querySelector<HTMLElement>(state.busy ? '[data-skl="import-cancel"]' : state.notSkill ? '[data-skl="import-ask"]' : "#skl-input")?.focus({ preventScroll: true });
    }
  };
  let epoch = 0, documentRead = 0;
  const readDocument = async (id: number, reread = false): Promise<void> => {
    const request = ++documentRead;
    if (!reread || state.doc?.id !== id) state.doc = null;
    state.docFailed = false;
    try {
      const answer = await core<{ text: string }>("members.skills.read", { member_id: 0, shared: true, id });
      if (request !== documentRead || state.skill !== id) return;
      state.doc = { id, text: typeof answer?.text === "string" ? answer.text : "" };
    } catch {
      if (request !== documentRead || state.skill !== id) return;
      state.doc = null;
      state.docFailed = true;
    }
    redraw();
  };
  let listScroll = 0, pageScroll = 0;
  let faces = new Map<number, Face>();
  let checking = 0;
  const fresh = new Set<string>();
  const check = async (): Promise<void> => {
    const request = ++checking;
    fresh.clear();
    try {
      const { packages: found } = await core<{ packages: LibraryPackage[] }>("skills.library.list", { check: true });
      if (request !== checking) return;
      for (const latest of found) {
        const p = byKey(latest.key);
        if (p && !fresh.has(p.key) && !state.refreshing.has(p.key)) p.latest = latest.latest;
      }
      redraw();
    } catch { return; }
  };
  const skillButton = (id: number | string): HTMLElement | null => root.querySelector<HTMLElement>(`[data-skl="open-skill"][data-id="${id}"]`);
  const focusSkill = (id: number | string): void => {
    const button = skillButton(id);
    button?.scrollIntoView({ block: "nearest" });
    button?.focus({ preventScroll: true });
  };
  const reload = async (skillId: number | null = null): Promise<void> => {
    const request = ++epoch;
    const roster = Promise.resolve().then(() => membersList()).then(list => list.members, () => null);
    try {
      const result = await core<{ packages: LibraryPackage[]; members: LibraryMember[] }>("skills.library.list", {});
      const team = await roster;
      if (request !== epoch) return;
      const known = new Map(state.packages.map(p => [p.key, p.latest]));
      state.packages = result.packages.map(p => ({ latest: known.get(p.key), ...p })); state.members = result.members.map(m => m.id === RAPHAEL_ID ? { ...m, name: raphaelName() } : m); state.loaded = true; state.failed = false;
      if (team) faces = new Map(team.map(member => [member.id, member]));
    } catch { if (request === epoch) state.failed = true; }
    if (request !== epoch) return;
    redraw();
    if (skillId === null) return;
    const selected = state.packages.find(pkg => pkg.skills.some(skill => skill.id === skillId));
    if (hasPage(selected)) open(selected.key);
    focusSkill(skillId);
  };
  const load = async (skillId: number | null = null): Promise<void> => {
    await reload(skillId);
    void check();
  };
  const byKey = (key: string): LibraryPackage | undefined => state.packages.find(p => p.key === key);
  const replace = (p: LibraryPackage): void => {
    const at = state.packages.findIndex(other => other.key === p.key);
    if (at >= 0) state.packages[at] = { latest: state.packages[at]!.latest, ...p }; else state.packages.push(p);
  };
  const saving = new Map<unknown, number>();
  const change = async (params: Record<string, unknown>): Promise<boolean> => {
    const turn = (saving.get(params.key) ?? 0) + 1;
    saving.set(params.key, turn);
    try {
      const { package: saved } = await core<{ package: LibraryPackage }>("skills.library.update", params);
      if (saving.get(params.key) === turn) replace(saved);
    }
    catch (error) { toaster.info(failureText(error)); await reload(); return false; }
    redraw();
    return true;
  };
  const refresh = async (key: string): Promise<void> => {
    state.refreshing.add(key);
    redraw();
    try {
      replace({ ...(await core<{ package: LibraryPackage }>("skills.library.update", { key, refresh: true })).package, latest: true });
      fresh.add(key);
      if (state.page === key && state.skill !== null) void readDocument(state.skill, true);
    }
    catch (error) { toaster.info(failureText(error)); }
    finally { state.refreshing.delete(key); redraw(); }
  };
  const replaceVersion = async (key: string, id: number): Promise<void> => {
    const known = byKey(key)?.skills.find(skill => skill.id === id);
    if (!known?.update_waiting || !known.revision || state.refreshing.has(key)) return;
    const scope = { member_id: 0, shared: true, id };
    state.refreshing.add(key);
    state.replacing.set(key, id);
    redraw();
    try {
      const { skill } = await core<{ skill: { update_text?: string; revision: string } }>("members.skills.read", scope);
      if (!skill.update_text || skill.revision !== known.revision) throw new Error();
      await core("members.skills.update", { ...scope, text: skill.update_text, expected_hash: known.revision });
    } catch (error) {
      toaster.info(failureText(error));
    } finally {
      await reload();
      state.replacing.delete(key);
      state.refreshing.delete(key);
      if (state.page === key && state.skill === id) void readDocument(id, true);
      redraw();
    }
  };
  const arrived = async (made: LibraryPackage, skipped: SkippedSkill[] | undefined): Promise<void> => {
    state.draft = "";
    dlg?.close();
    state.skipped = skipped?.length ? { key: made.key, items: skipped } : null;
    await reload();
    state.busy = false; state.importId = "";
    if (hasPage(byKey(made.key))) open(made.key); else redraw();
  };
  const handOffWords = (found: HandOff, held: Held): { words: string; attachments: WireAttachment[] } | null => {
    const attachments: WireAttachment[] = [];
    switch (found.kind) {
      case "link": return { words: t("skillLib.handoffLink", { p0: found.address ?? found.label }), attachments };
      case "path": return { words: t("skillLib.handoffPath", { p0: found.path ?? found.label }), attachments };
      case "folder":
        return { words: found.address ? t("skillLib.handoffRepo", { p0: found.address, p1: found.path ?? "" })
          : t("skillLib.handoffFolder", { p0: found.label, p1: found.path ?? "" }), attachments };
      case "file": return held.file ? { words: t("skillLib.handoffFile", { p0: found.label }), attachments: [] } : null;
      case "text": {
        const text = held.text ?? "";
        if (!text.trim()) return null;
        if (text.length <= INLINE_TEXT) return { words: t("skillLib.handoffText", { p0: text.trim() }), attachments };
        return { words: t("skillLib.handoffTextFile"), attachments };
      }
    }
  };
  const handOver = async (found: HandOff, held: Held): Promise<void> => {
    const said = handOffWords(found, held);
    if (!said) { state.error = t("skillLib.failed"); state.notSkill = null; redraw(); return; }
    if (found.kind === "file" && held.file) {
      said.attachments.push({ name: found.label, mime: held.file.type || "application/octet-stream", data: base64(await held.file.arrayBuffer()) });
    } else if (found.kind === "text" && (held.text ?? "").length > INLINE_TEXT) {
      said.attachments.push({ name: "pasted-text.md", mime: "text/markdown", data: base64(new TextEncoder().encode(held.text).buffer as ArrayBuffer) });
    }
    if (!handOff(said.words, said.attachments)) {
      state.error = t("skillLib.handoffBusy"); state.notSkill = null; redraw();
      return;
    }
    state.draft = ""; state.notSkill = null;
    dlg?.close();
  };
  const idle = (): void => {
    state.busy = false; state.importId = ""; state.stopping = false; state.notSkill = null;
    state.step = { kind: "fetch", done: 0, total: 0 };
  };
  const bring = async (params: Record<string, unknown>, held: Held = {}): Promise<void> => {
    const id = newImportId();
    state.busy = true; state.error = ""; state.skipped = null; state.alone = null; state.notSkill = null; state.stopping = false;
    state.importId = id; state.source = sourceName(params); state.step = { kind: "fetch", done: 0, total: 0 };
    redraw();
    try {
      const answer = await core<{ package?: LibraryPackage; skipped?: SkippedSkill[]; handoff?: HandOff }>("skills.library.import", { ...params, import_id: id });
      if (state.importId !== id) return;
      if (answer.handoff) { state.busy = false; state.importId = ""; state.notSkill = { found: answer.handoff, held }; redraw(); return; }
      await arrived(answer.package!, answer.skipped);
    } catch (error) {
      if (state.importId !== id || /Invalid params: cancelled:/.test(error instanceof Error ? error.message : String(error ?? ""))) return;
      state.error = failureText(error);
      state.alone = /"reason":"needs_files"/.test(error instanceof Error ? error.message : "") ? params : null;
      idle(); redraw();
    }
  };
  const cancelImport = async (): Promise<void> => {
    const id = state.importId;
    if (!id || state.stopping) return;
    state.stopping = true; redraw();
    const answer = await core<{ cancelled: boolean }>("skills.library.cancel_import", { import_id: id }).catch(() => ({ cancelled: false }));
    if (state.importId !== id) return;
    state.stopping = false;
    if (answer.cancelled) idle();
    redraw();
  };
  const follow = (event: MainEvent): void => {
    if (event.type !== "SkillImportProgress" || !state.busy || event.import_id !== state.importId) return;
    state.step = { kind: event.step, done: event.done ?? 0, total: event.total ?? 0 };
    const el = dlg?.el;
    if (!el) return;
    const percent = importPercent(state.step);
    const bar = el.querySelector<HTMLElement>(".skl-bar");
    bar?.setAttribute("aria-valuenow", String(percent));
    bar?.querySelector<HTMLElement>("i")?.style.setProperty("width", `${percent}%`);
    const words = el.querySelector(".skl-step");
    if (words) words.textContent = stepWords(state.step);
    el.querySelector<HTMLButtonElement>('[data-skl="import-cancel"]')?.toggleAttribute("disabled", state.step.kind === "install");
  };
  const open = (key: string): void => {
    closeMenu();
    if (state.skipped && state.skipped.key !== key) state.skipped = null;
    listScroll = scroller()?.scrollTop ?? 0;
    state.page = key; state.skill = null;
    redraw();
    const box = scroller();
    if (box) box.scrollTop = 0;
    root.querySelector<HTMLElement>('[data-skl="back"]')?.focus({ preventScroll: true });
  };
  const backToList = (): void => {
    const key = state.page;
    if (!key) return;
    closeMenu();
    state.page = null; state.skill = null;
    redraw();
    const box = scroller();
    if (box) box.scrollTop = listScroll;
    root.querySelector<HTMLElement>(`[data-skl="open"][data-key="${CSS.escape(key)}"], [data-skl="open-skill"][data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  };
  const openSkill = (key: string, id: number): void => {
    const p = byKey(key);
    if (!p?.skills.some(skill => skill.id === id)) return;
    closeMenu();
    if (hasPage(p) && state.page === key) pageScroll = scroller()?.scrollTop ?? 0;
    else if (!state.page) listScroll = scroller()?.scrollTop ?? 0;
    state.page = key; state.skill = id;
    void readDocument(id);
    redraw();
    const box = scroller();
    if (box) box.scrollTop = 0;
    root.querySelector<HTMLElement>('[data-skl="back"]')?.focus({ preventScroll: true });
  };
  const backFromSkill = (): void => {
    const key = state.page, id = state.skill;
    if (!key || id === null) return;
    if (!hasPage(byKey(key))) { backToList(); return; }
    closeMenu();
    state.skill = null;
    redraw();
    const box = scroller();
    if (box) box.scrollTop = pageScroll;
    root.querySelector<HTMLElement>(`[data-skl="open-skill"][data-id="${id}"]`)?.focus({ preventScroll: true });
  };
  const back = (): void => {
    const key = state.page, id = state.skill;
    if (!key) return;
    if (id !== null) rememberLayerBack(backFromSkill, () => openSkill(key, id));
    else rememberLayerBack(backToList, () => { if (hasPage(byKey(key))) open(key); });
  };
  const bringFile = async (file: File): Promise<void> => {
    if (file.size > MAX_FILE) { state.error = tooLarge(file.name, file.size); redraw(); return; }
    await bring({ file: { name: file.name, data: base64(await file.arrayBuffer()) } }, { file });
  };
  const chooseAccess = (anchor: HTMLElement, key: string): void => {
    if (byKey(key)) openAccessMenu(anchor, state.members.map(m => ({ ...faces.get(m.id), ...m })), () => byKey(key)?.access ?? "all", access => {
      const p = byKey(key);
      if (p) p.access = access;
      void change({ key, access }).then(saved => {
        if (saved || !menuIsOpenFor(anchor)) return;
        const trigger = root.querySelector<HTMLElement>(`[data-skl="access"][data-key="${CSS.escape(key)}"]`);
        closeMenu();
        (trigger ?? anchor).focus({ preventScroll: true });
      });
    });
  };
  const removePackage = async (key: string): Promise<void> => {
    const p = byKey(key);
    if (!p || !(await confirmDelete(p.name, { words: { title: t("confirm.removeTitle", { p0: p.name }), hint: t("skillLib.removeHint"), action: t("skillLib.remove") } }))) return;
    await core("skills.library.delete", { key })
      .then(() => {
        state.packages = state.packages.filter(other => other.key !== key);
        if (state.page === key) backToList(); else redraw();
      })
      .catch(error => toaster.info(failureText(error)));
  };
  const settle = (): void => {
    const key = state.page;
    if (key && !hasPage(byKey(key))) backToList();
    else if (key && state.skill !== null && !byKey(key)?.skills.some(skill => skill.id === state.skill)) backFromSkill();
    else redraw();
  };
  const renameSkill = async (key: string, id: number, name: string): Promise<void> => {
    const known = byKey(key)?.skills.find(skill => skill.id === id);
    state.renaming = null;
    if (!known || !name.trim() || name.trim() === known.name) { redraw(); return; }
    await change({ key, rename: { id, name: name.trim() } });
    root.querySelector<HTMLElement>('[data-skl="skill-rename"]')?.focus({ preventScroll: true });
  };
  const removeSkill = async (key: string, id: number): Promise<void> => {
    const known = byKey(key)?.skills.find(skill => skill.id === id);
    if (!known || !(await confirmDelete(known.name, { words: { title: t("confirm.removeTitle", { p0: known.name }), hint: t("skillLib.removeHint"), action: t("skillLib.remove") } }))) return;
    await core<{ package?: LibraryPackage }>("skills.library.delete", { key, skill: id })
      .then(answer => {
        if (answer?.package) replace(answer.package);
        else state.packages = state.packages.filter(other => other.key !== key);
        settle();
      })
      .catch(error => { toaster.info(failureText(error)); void reload(); });
  };
  root.addEventListener("click", event => {
    const target = (event.target as Element).closest<HTMLElement>("[data-skl]");
    if (target?.dataset.skl === "import-open" && root.contains(target)) { openImport(); return; }
    if (!target?.closest(".skl") || !root.contains(target)) return;
    const key = target.dataset.key ?? "";
    switch (target.dataset.skl) {
      case "open": if (hasPage(byKey(key))) open(key); break;
      case "open-skill": openSkill(key, Number(target.dataset.id)); break;
      case "refresh": void refresh(key); break;
      case "replace": void replaceVersion(key, Number(target.dataset.id)); break;
      case "back": back(); break;
      case "toggle": {
        const p = byKey(key);
        if (p) { p.enabled = !p.enabled; redraw(); void change({ key, enabled: p.enabled }); }
        break;
      }
      case "skill": {
        const skill = byKey(key)?.skills.find(item => item.id === Number(target.dataset.id));
        if (skill) { skill.enabled = !skill.enabled; redraw(); void change({ key, skill: { id: skill.id, enabled: skill.enabled } }); }
        break;
      }
      case "access": chooseAccess(target, key); break;
      case "remove": void removePackage(key); break;
      case "skill-remove": void removeSkill(key, Number(target.dataset.id)); break;
      case "skill-rename": {
        const id = Number(target.dataset.id);
        state.renaming = { id, name: byKey(key)?.skills.find(skill => skill.id === id)?.name ?? "" };
        redraw();
        const field = root.querySelector<HTMLInputElement>("#skl-rename");
        field?.focus();
        field?.select();
        break;
      }
    }
  });
  const bringPath = (pick: Promise<string | null>): void => {
    void pick.then(path => { if (path) void bring({ source: `local:${path}` }); }).catch(error => { state.error = failureText(error); redraw(); });
  };
  const choose = (): void => bringPath(pickImportSource());
  const bringPicked = async (picked: Picked[]): Promise<void> => {
    if (!picked.length) return;
    const total = picked.reduce((sum, item) => sum + item.file.size, 0);
    if (total > MAX_FILE) { state.error = tooLarge(picked.length > 1 ? `${picked[0]!.path} …` : picked[0]!.path, total); redraw(); return; }
    if (picked.length === 1 && !picked[0]!.path.includes("/")) { await bringFile(picked[0]!.file); return; }
    try {
      const files = await Promise.all(picked.map(async item => ({ path: item.path, data: base64(await item.file.arrayBuffer()) })));
      await bring({ files });
    } catch (error) { state.error = failureText(error); idle(); redraw(); }
  };
  root.addEventListener("keydown", event => {
    const input = event.target as HTMLElement;
    if (input.id === "skl-rename" && !event.isComposing && (event.key === "Enter" || event.key === "Escape")) {
      event.preventDefault();
      const page = root.querySelector<HTMLElement>("[data-skl-doc]");
      const key = page?.dataset.sklPage ?? "", id = Number(page?.dataset.sklDoc);
      if (event.key === "Enter") void renameSkill(key, id, (input as HTMLInputElement).value);
      else { state.renaming = null; redraw(); root.querySelector<HTMLElement>('[data-skl="skill-rename"]')?.focus({ preventScroll: true }); }
      return;
    }
    const page = root.querySelector<HTMLElement>(".skl-page");
    const dialog = page?.closest<HTMLElement>(".modal");
    if (event.key === "Escape" && page && !event.defaultPrevented && (!dialog || isTopLayer(dialog))) {
      event.preventDefault();
      back();
    }
  });
  root.addEventListener("input", event => {
    const input = event.target as HTMLInputElement;
    if (input.id === "skl-rename" && state.renaming) state.renaming.name = input.value;
  });
  root.addEventListener("focusout", event => {
    const renaming = state.renaming, key = root.querySelector<HTMLElement>("[data-skl-doc]")?.dataset.sklPage;
    if ((event.target as HTMLElement).id === "skl-rename" && renaming && key && root.contains(event.target as Node)) void renameSkill(key, renaming.id, renaming.name);
  });
  const importEvents = (el: HTMLElement): void => {
    const zone = (): Element | null => el.querySelector(".skl-zone");
    const lit = (on: boolean): void => { zone()?.classList.toggle("is-over", on); };
    el.addEventListener("click", event => {
      const target = (event.target as Element).closest<HTMLElement>("[data-skl]");
      if (!target || (target as HTMLButtonElement).disabled) return;
      switch (target.dataset.skl) {
        case "import-go": {
          const text = field()?.value ?? "";
          state.draft = text;
          if (text.trim()) void bring({ text }, { text });
          break;
        }
        case "pick": choose(); break;
        case "import-cancel": void cancelImport(); break;
        case "import-another": state.notSkill = null; redraw(); break;
        case "import-ask": if (state.notSkill) void handOver(state.notSkill.found, state.notSkill.held); break;
        case "import-alone": if (state.alone) void bring({ ...state.alone, alone: true }, { text: String(state.alone.text ?? "") }); break;
      }
    });
    el.addEventListener("keydown", event => {
      if ((event.target as HTMLElement).id === "skl-input" && event.key === "Enter" && !event.isComposing && !event.shiftKey) {
        event.preventDefault();
        el.querySelector<HTMLElement>('[data-skl="import-go"]')?.click();
      }
    });
    el.addEventListener("input", event => {
      if ((event.target as HTMLElement).id !== "skl-input") return;
      state.draft = (event.target as HTMLInputElement).value;
      el.querySelector<HTMLButtonElement>('[data-skl="import-go"]')?.toggleAttribute("disabled", !state.draft.trim());
    });
    el.addEventListener("paste", event => {
      if ((event.target as HTMLElement).id !== "skl-input") return;
      const text = event.clipboardData?.getData("text/plain") ?? "";
      if (!/\n/.test(text.trim())) return;
      event.preventDefault();
      void bring({ text }, { text });
    });
    el.addEventListener("dragover", event => {
      const types = event.dataTransfer?.types;
      if ((event.target as Element).closest?.("[data-skl-drop]") && (types?.includes("Files") || types?.includes("text/uri-list") || types?.includes("text/plain"))) {
        event.preventDefault();
        if (!state.busy) lit(true);
      }
    });
    el.addEventListener("dragleave", event => {
      const next = (event as DragEvent).relatedTarget as Node | null;
      if (!next || !el.querySelector(".skl-import")?.contains(next)) lit(false);
    });
    el.addEventListener("drop", event => {
      lit(false);
      if (!(event.target as Element).closest?.("[data-skl-drop]") || state.busy) return;
      const data = event.dataTransfer;
      if (!data) return;
      const words = data.types?.includes("Files") ? "" : (data.getData("text/uri-list") || data.getData("text/plain")).trim();
      event.preventDefault();
      if (words) { state.draft = words; void bring({ text: words }, { text: words }); return; }
      void droppedFiles(data).then(bringPicked);
    });
  };
  const openImport = (): void => {
    if (dlg) return;
    closeMenu();
    state.error = "";
    if (!state.busy) { state.notSkill = null; state.alone = null; }
    dlg = openDialog({
      title: importTitle(state), body: importBodyHTML(state), actions: {}, cls: `skl-dlg${state.busy ? " is-working" : ""}`,
      canClose: () => !state.busy, onAct: () => {}, onClose: () => { dlg = null; },
    });
    importEvents(dlg.el);
  };
  return {
    view: (): SkillLibraryView => state,
    load,
    follow,
    painted(): void {
      const page = root.querySelector<HTMLElement>(".skl-page");
      if (page) bindNavLayer(page, back, { step: direction => state.busy || direction === "back" && keepEditedField(page) });
    },
    reset: (): void => {
      dlg?.close();
      epoch++; checking++; state.skipped = null; state.error = ""; state.draft = ""; state.notSkill = null; state.alone = null;
      state.page = null; state.skill = null; state.doc = null; state.renaming = null;
    },
  };
}
