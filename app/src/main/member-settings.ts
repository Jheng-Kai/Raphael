import { rememberLayerBack } from "./nav-history";
import { bindNavLayer } from "./nav-layers";
import "./member-panel.css";
import "./member-settings.css";
import * as api from "./api";
import { describeError } from "./format";
import { onLocaleChange, getLocale, t } from "./i18n";
import { openMemberAvatarMenu } from "./member-avatar-menu";
import { markScrolled } from "./scroll-marks";
import type { MessageKey } from "./i18n/zh-TW";
import { decodedPicture, pictureDrag } from "./picture-edit";
import { confirmDelete, pickPicture, readPicture } from "./member-dialogs";
import { PERSONALITY_MAX, RAPHAEL_ID, ROLE_MAX, cleanName, faceHTML, isMemberNameTaken, memberSlime, stableMember } from "./members";
import { entryIcon } from "./service-mark";
import { rememberAppLogos } from "./app-logos";
import { connectedApps, createToolSwitches, toolOn, type ToolChoices } from "./member-tools";
import { skillOriginLabel } from "./skill-source";
import { slimeColorOf } from "./slime";
import type { AppContext, LibraryRef, Member, MemberCommand, MemberPatch, MemberSkill, MembersList, WireAttachment } from "./types";
import { actionRow, btn, closeMenu, esc, ico, iconBtn, backButton as roundBackButton, headerCloseButton, iconButton, openMenuOnArrow, openPopover, patchHTML, tg, toaster } from "./ui";

function memberTint(member: Member): string {
  return member.id === RAPHAEL_ID ? "var(--raphael-color)" : slimeColorOf({ id: member.id, avatar: memberSlime(member) });
}

export interface MemberSettingsHost {
  app: AppContext;
  member(): Member;
  list(): MembersList | null;
  update(id: number, patch: MemberPatch, origin?: HTMLElement, failure?: string): Promise<boolean>;
  refreshList(): void;
  back(): void;
  reopen?(): void;
}

export interface MemberSettings {
  readonly el: HTMLElement;
  isOpen(): boolean;
  open(category?: Category): void;
  close(): void;
  draw(): void;
  refresh(): void;
  navView(): string;
  showNavView(key: string): void;
  attachComputerSettings(element: HTMLElement, shown: () => void): void;
}

type View = { kind: "main" } | { kind: "skill"; id: number } | { kind: "command"; id: number | null };
type Field = "personality" | "instructions";
type Loaded<T> = T | "loading" | "failed";

type Category = "computer" | "tools" | "skills" | "soul" | "notify";
const CATEGORIES = [
  { id: "computer", label: "members.panelTab.computer" },
  { id: "tools", label: "settings.paneTools" },
  { id: "skills", label: "members.profile.skills" },
  { id: "soul", label: "members.profile.soul" },
  { id: "notify", label: "memberSettings.notify" },
] as const satisfies readonly { id: Category; label: MessageKey }[];
const DEFAULT_CATEGORY = CATEGORIES[0].id;
const FACE = 64;
const tr = t as unknown as (key: MessageKey) => string;

export const coverPosition = (member: Member): number =>
  member.cover?.kind === "image" && typeof member.cover.position === "number" ? Math.min(100, Math.max(0, member.cover.position)) : 50;

export const COVER_PATTERNS = ["dots", "grid", "lines", "glow", "plain"] as const;
export function coverPattern(member: Member): string {
  const cover = member.cover;
  if (cover?.kind === "image") return "image";
  return cover?.kind === "pattern" && (COVER_PATTERNS as readonly string[]).includes(cover.id) ? cover.id : COVER_PATTERNS[0];
}

const COMMAND_NAME = /^[a-z][a-z0-9_-]{0,31}$/;
interface SkillText { id: number; skill: MemberSkill; text: string; original: string; revision?: string }
interface CommandDraft { id: number | null; name: string; description: string; template: string }
const noCommand = (): CommandDraft => ({ id: null, name: "", description: "", template: "" });

export function createMemberSettings(host: MemberSettingsHost): MemberSettings {
  const el = document.createElement("section");
  el.className = "ms-pane";
  el.hidden = true;
  el.tabIndex = -1;
  el.dataset.memberSettings = "";
  el.innerHTML =
    `<div class="ms-bar" data-window-drag>${roundBackButton(t("chooser.back"), ' data-ms="back" data-k="ms-back"', "ms-back")}${headerCloseButton(t("common.close"), ' data-ms="close" data-k="ms-close"', "ms-close")}</div>` +
    `<div class="ms-scroll"><div class="ms-cover"></div><div class="ms-body"><div class="ms-id"></div><div class="ms-main"></div></div></div>`;
  const backButton = el.querySelector<HTMLElement>('[data-ms="back"]')!;
  const closeButton = el.querySelector<HTMLElement>('[data-ms="close"]')!;
  const scroll = el.querySelector<HTMLElement>(".ms-scroll")!;
  const cover = el.querySelector<HTMLElement>(".ms-cover")!;
  const idSlot = el.querySelector<HTMLElement>(".ms-id")!;
  const main = el.querySelector<HTMLElement>(".ms-main")!;
  markScrolled(scroll, el);

  let view: View = { kind: "main" };
  let category: Category = DEFAULT_CATEGORY;
  let reposition: { from: number; at: number; picture?: WireAttachment; uploaded?: boolean; saving?: boolean } | null = null;
  const editing = new Set<Field>();
  const saving = new Map<string, string>(), refused = new Map<string, string>(), started = new Map<string, string>();
  const switches = createToolSwitches((id, patch) => host.update(id, patch));
  let adding = false;
  let skills: Loaded<MemberSkill[]> = "loading";
  let library: LibraryRef[] = [];
  let commands: Loaded<MemberCommand[]> = "loading";
  let toolChoices: Loaded<ToolChoices> = "loading";
  let skillText: SkillText | "loading" | null = null;
  let skillBusy = false;
  let command = noCommand();
  let source = "";
  let computerSettings: { element: HTMLElement; shown: () => void } | null = null;
  let epoch = 0;
  let drawn = "";
  let drawnFor: number | null = null;
  const left = new Map<number, { view: View; category: Category; skillText: SkillText | "loading" | null; command: CommandDraft; adding: boolean; source: string }>();
  let openFor = RAPHAEL_ID;

  function unsaved(): string | undefined {
    if (view.kind === "skill") return skillText && skillText !== "loading" && (skillBusy || skillText.text !== skillText.original) ? "#ms-skill-text" : undefined;
    if (view.kind === "main") return adding && source ? "#ms-skill-source" : undefined;
    const saved = Array.isArray(commands) ? commands.find(item => item.id === command.id) : undefined;
    const changed = (["name", "description", "template"] as const).find(key => command[key] !== (saved?.[key] ?? ""));
    return changed && `#ms-command-${changed}`;
  }

  async function load(): Promise<void> {
    if (el.hidden) return;
    const mine = ++epoch, id = host.member().id;
    const read = <T>(call: () => Promise<T>): Promise<T> => Promise.resolve().then(call);
    const [skillList, commandList, tools] = await Promise.allSettled([
      read(() => api.membersSkillsList(id)),
      read(() => api.membersCommandsList(id)),
      read(() => api.membersToolChoices()),
    ]);
    if (mine !== epoch || id !== host.member().id || el.hidden) return;
    if (skillList.status === "fulfilled") { skills = skillList.value?.skills ?? []; library = skillList.value?.library ?? []; }
    else if (!Array.isArray(skills)) skills = "failed";
    if (commandList.status === "fulfilled") commands = commandList.value?.commands ?? []; else if (!Array.isArray(commands)) commands = "failed";
    if (tools.status === "fulfilled" && tools.value) { toolChoices = tools.value; rememberAppLogos(tools.value.connections); } else if (typeof toolChoices !== "object") toolChoices = "failed";
    draw();
  }

  const spinner = (): string => `<span class="spin" role="status" aria-label="${esc(t("common.loading"))}"></span>`;
  const section = (title: string, rows: string, tool = "", key = ""): string =>
    `<section class="ms-section"${key ? ` data-k="${key}"` : ""}>${title || tool ? `<div class="ms-head">${title ? `<h2>${esc(title)}</h2>` : ""}${tool}</div>` : ""}<div class="slist ms-list">${rows}</div></section>`;
  const muted = (text: string): string => `<p class="ms-empty">${esc(text)}</p>`;
  const row = (label: string, control: string, key = ""): string =>
    `<div class="row ms-row"${key ? ` data-k="${key}"` : ""}><span class="ms-label">${esc(label)}</span>${control}</div>`;

  function idHTML(member: Member): string {
    if (member.id === RAPHAEL_ID) return `<span class="ms-face">${faceHTML(member, FACE)}</span><h1 class="ms-name">${esc(member.name)}</h1>`;
    const face = `<button type="button" class="btn mb-face-edit ms-face" data-ms="avatar" data-k="ms-face" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(t("members.changeAvatar"))}">${faceHTML(member, FACE)}<span class="mb-face-pencil" aria-hidden="true">${ico("pencil")}</span></button>`;
    const name = `<input class="mb-edit ms-name" id="ms-name" data-member="${member.id}" type="text" value="${esc(member.name)}" aria-label="${esc(t("members.name"))}" autocomplete="off" spellcheck="false">`;
    return face + name +
      `<input class="mb-edit ms-role" id="ms-role" data-member="${member.id}" type="text" maxlength="${ROLE_MAX}" value="${esc(member.role)}" placeholder="${esc(t("members.role"))}" aria-label="${esc(t("members.role"))}" autocomplete="off" spellcheck="false">`;
  }

  function fieldHTML(member: Member, field: Field): string {
    const label = t(field === "personality" ? "members.personality" : "members.instructions");
    const hint = t(field === "personality" ? "members.personalityHint" : "members.instructionsHint");
    const pending = saving.get(`${member.id}:${field}`);
    const value = pending ?? refused.get(`${member.id}:${field}`) ?? member[field] ?? "";
    if (editing.has(field)) {
      return `<textarea id="ms-${field}" data-member="${member.id}" data-field="${field}" class="mb-fin mb-ta ms-field" rows="1" ${field === "personality" ? `maxlength="${PERSONALITY_MAX}"` : ""} aria-label="${esc(label)}" placeholder="${esc(hint)}" spellcheck="false">${esc(value)}</textarea>`;
    }
    const words = value.trim();
    const mark = pending === undefined ? ico("pencil") : `<span class="spin" aria-hidden="true"></span>`;
    return `<button type="button" class="btn row row-open ms-open ms-value" data-ms="edit" data-field="${field}" data-k="ms-edit:${field}" aria-label="${esc(t("mem.editLabel", { p0: label }))}"${pending === undefined ? "" : ' aria-busy="true"'}><span class="ms-label${words ? "" : " is-empty"}">${esc(words || hint)}</span>${mark}</button>`;
  }

  function skillsHTML(): string {
    const title = t("members.panelSkills");
    const tool = iconBtn("plus", t("memberSettings.add", { p0: title }), ' data-ms="skill-add" data-k="ms-skill-add"');
    let rows: string;
    if (skills === "loading") rows = spinner();
    else if (skills === "failed") rows = muted(t("mem.loadFailed"));
    else {
      rows = (adding
        ? `<div class="ms-add"><input id="ms-skill-source" class="mb-fin" value="${esc(source)}" placeholder="${esc(t("members.profile.source"))}" aria-label="${esc(t("members.profile.source"))}" autocomplete="off">${btn(esc(t("members.profile.import")), "sm", ' data-ms="skill-import" data-k="ms-skill-import"')}</div>` : "") +
        skills.filter(skill => !skill.shared).map(skill =>
          `<div class="row row-open ms-row" data-k="ms-skill:${skill.id}"><button type="button" class="btn ms-open" data-ms="skill-open" data-id="${skill.id}" data-k="ms-skill-open:${skill.id}"><span class="ms-label">${esc(skill.name)}</span></button>` +
          `${tg(skill.enabled, `${t("members.profile.enable")} ${skill.name}`, ` data-ms="skill-toggle" data-id="${skill.id}" data-k="ms-skill-toggle:${skill.id}"`)}</div>`).join("") +
        (skills.some(skill => !skill.shared) || adding ? "" : muted(t("members.profile.noSkills")));
    }
    return section(title, rows, tool, "ms-skills") + libraryHTML();
  }

  function libraryHTML(): string {
    if (!library.length) return "";
    const open = btn(esc(t("skillLib.openLibrary")), "sm", ' data-ms="open-library" data-k="ms-open-library"');
    return section(t("skillLib.fromLibrary"), library.map(item => `<div class="row ms-row ms-lib-row" data-k="ms-lib:${esc(item.key)}"><span class="ms-label">${esc(item.name)}</span>` +
      (item.skills > 1 ? `<small class="ms-lib-count">${esc(t("skillLib.count", { count: item.skills }))}</small>` : "") + `</div>`).join(""), open, "ms-library");
  }

  function commandsHTML(): string {
    const title = t("members.panelCommands");
    const tool = iconBtn("plus", t("memberSettings.add", { p0: title }), ' data-ms="command-add" data-k="ms-command-add"');
    let rows: string;
    if (commands === "loading") rows = spinner();
    else if (commands === "failed") rows = muted(t("mem.loadFailed"));
    else rows = commands.map(item =>
      `<div class="row row-open ms-row" data-k="ms-command:${item.id}"><button type="button" class="btn ms-open" data-ms="command-open" data-id="${item.id}" data-k="ms-command-open:${item.id}"><span class="ms-label">/${esc(item.name)}</span>${item.description ? `<small>${esc(item.description)}</small>` : ""}</button></div>`).join("") ||
      muted(t("members.profile.noCommands"));
    return section(title, rows, tool, "ms-commands");
  }

  function toolsHTML(member: Member): string {
    let rows: string;
    if (toolChoices === "loading") rows = spinner();
    else if (toolChoices === "failed") rows = muted(t("mem.loadFailed"));
    else {
      const apps = connectedApps(toolChoices);
      rows = apps.map(app =>
        `<div class="row ms-row ms-app" data-k="ms-app:${esc(app.id)}">${entryIcon({ name: app.name, icon: app.id, logo: app.logo }, "md")}<span class="ms-label">${esc(app.name)}</span>` +
        `${tg(toolOn(switches.now(member), app.id), app.name, ` data-ms="tool" data-id="${esc(app.id)}" data-k="ms-tool:${esc(app.id)}"`)}</div>`).join("") || muted(t("memberSettings.noTools"));
    }
    return section("", row(t("members.profile.draft"), tg(member.draft_first ?? true, t("members.profile.draft"), ' data-ms="draft" data-k="ms-draft"')), "", "ms-draft") +
      section("", rows, "", "ms-tools");
  }

  function categoryHTML(member: Member): string {
    switch (category) {
      case "computer":
        return "";
      case "tools":
        return toolsHTML(member);
      case "skills":
        return skillsHTML() + commandsHTML();
      case "soul":
        return section(t("members.personality"), fieldHTML(member, "personality"), "", "ms-personality") + section(t("members.instructions"), fieldHTML(member, "instructions"), "", "ms-instructions");
      case "notify":
        return section("", row(t("members.profile.notify"), tg(member.notify ?? false, t("members.profile.notify"), ' data-ms="notify" data-k="ms-notify"')), "", "ms-notify");
    }
  }

  function mainHTML(member: Member): string {
    const nav = CATEGORIES.map(item =>
      `<button type="button" class="nav" data-ms="cat" data-cat="${item.id}" data-k="ms-cat:${item.id}" aria-current="${item.id === category ? "page" : "false"}"><span>${esc(tr(item.label))}</span></button>`).join("");
    return `<div class="ms-layout"><nav class="ms-nav" aria-label="${esc(t("computer.settings"))}">${nav}</nav>` +
      `<div class="ms-content" data-cat="${category}">${categoryHTML(member)}</div></div>`;
  }

  function coverHTML(member: Member): string {
    const menu = iconButton("image", t("memberSettings.cover"), ' data-ms="cover" data-k="ms-cover" aria-haspopup="menu" aria-expanded="false"', "ms-cover-btn");
    const picked = reposition?.picture;
    const url = picked ? `data:${picked.mime};base64,${picked.data}` : member.cover?.kind === "image" ? member.cover.url : null;
    if (url === null) return menu;
    const at = reposition ? reposition.at : coverPosition(member);
    const image = `<img class="ms-cover-img" src="${esc(url)}" alt="" style="object-position: 50% ${at}%">`;
    if (!reposition) return image + menu;
    return image + `<span class="ms-cover-hint" aria-hidden="true">${esc(t("memberSettings.dragToReposition"))}</span>` +
      actionRow({ cls: "ms-cover-actions", secondary: btn(esc(t("common.cancel")), "sm", ' data-ms="cover-cancel" data-k="ms-cover-cancel"'), primary: { label: esc(t("memberSettings.savePosition")), kind: "sm", attrs: ' data-ms="cover-save" data-k="ms-cover-save"' } });
  }

  function coverOverflow(): number {
    const img = cover.querySelector<HTMLImageElement>(".ms-cover-img");
    if (!img || !img.naturalWidth || !img.naturalHeight) return 0;
    const box = cover.getBoundingClientRect();
    const scale = Math.max(box.width / img.naturalWidth, box.height / img.naturalHeight);
    return Math.max(0, img.naturalHeight * scale - box.height);
  }

  bindNavLayer(cover, goBack, { active: () => reposition !== null });

  const coverDrag = pictureDrag();
  async function endReposition(save: boolean): Promise<void> {
    const moved = reposition;
    if (!moved || moved.saving) return;
    coverDrag.cancel();
    const focused = document.activeElement;
    const restore = cover.contains(focused);
    let done = true;
    if (save && (moved.picture || Math.abs(moved.at - moved.from) >= 0.1)) {
      const id = host.member().id;
      moved.saving = true;
      draw();
      try {
        if (moved.picture && !moved.uploaded) {
          await api.membersSetCover(id, moved.picture);
          moved.uploaded = true;
        }
        const place = { cover_position: Math.round(moved.at * 10) / 10 };
        if (moved.uploaded) await host.update(id, place, undefined, t("memberSettings.positionNotSaved"));
        else done = await host.update(id, place);
      } catch (error) {
        toaster.info(describeError(error));
        done = false;
      }
      if (reposition !== moved) return;
      moved.saving = false;
    }
    if (done) {
      reposition = null;
      delete cover.dataset.repositioning;
    }
    draw();
    if (restore && (document.activeElement === document.body || document.activeElement === focused)) {
      cover.querySelector<HTMLElement>(done ? '[data-ms="cover"]' : '[data-ms="cover-save"]')?.focus();
    }
  }

  cover.addEventListener("pointerdown", (event) => {
    const img = (event.target as Element).closest<HTMLImageElement>(".ms-cover-img");
    if (!reposition || reposition.saving || !img || event.button !== 0) return;
    const overflow = coverOverflow();
    if (!overflow) return;
    const startY = event.clientY, from = reposition.at;
    coverDrag.start(img, event, next => {
      if (!reposition) return;
      reposition.at = Math.min(100, Math.max(0, from - (next.clientY - startY) / overflow * 100));
      img.style.objectPosition = `50% ${reposition.at}%`;
    });
  });

  function openCoverMenu(anchor: HTMLElement, member: Member): void {
    const current = coverPattern(member);
    const tint = memberTint(member);
    const swatches = COVER_PATTERNS.map((id, at) =>
      `<button type="button" role="menuitemradio" aria-checked="${id === current}" tabindex="-1" class="ms-swatch" data-cover="${id}" aria-label="${esc(t("memberSettings.coverPattern", { p0: at + 1 }))}"><span class="ms-cover" data-pattern="${id}"></span></button>`).join("");
    const action = (act: string, label: string, cls = ""): string => `<button type="button" role="menuitem" tabindex="-1" class="menu-action${cls ? " " + cls : ""}" data-cover-act="${act}"><span class="mt">${esc(label)}</span></button>`;
    const pop = openPopover(anchor,
      `<div class="ms-swatches">${swatches}</div>` + action("upload", t("members.fromPc")) +
      (current === "image" ? action("reposition", t("memberSettings.reposition")) + action("remove", t("providers.remove"), "danger") : ""),
      { className: "menu ms-cover-menu", role: "menu", label: t("memberSettings.cover") });
    pop.querySelector<HTMLElement>(".ms-swatches")?.style.setProperty("--ms-tint", tint);
    pop.addEventListener("click", (event) => {
      const target = (event.target as Element).closest<HTMLElement>("button");
      if (!target) return;
      const id = member.id;
      if (target.dataset.cover) {
        closeMenu();
        void host.update(id, { cover: target.dataset.cover === COVER_PATTERNS[0] ? null : `pattern:${target.dataset.cover}` });
      } else if (target.dataset.coverAct === "upload") {
        closeMenu();
        pickPicture(async (file) => {
          const picture = await readPicture(file);
          if (!picture || el.hidden || host.member().id !== id) return;
          const image = await decodedPicture(`data:${picture.mime};base64,${picture.data}`, picture.name);
          if (!image || el.hidden || host.member().id !== id) return;
          reposition = { from: 50, at: 50, picture };
          cover.dataset.repositioning = "";
          draw();
          el.querySelector<HTMLElement>('[data-ms="cover-save"]')?.focus({ preventScroll: true });
        });
      } else if (target.dataset.coverAct === "reposition") {
        closeMenu();
        const at = coverPosition(member);
        reposition = { from: at, at };
        cover.dataset.repositioning = "";
        draw();
        el.querySelector<HTMLElement>('[data-ms="cover-save"]')?.focus({ preventScroll: true });
      } else if (target.dataset.coverAct === "remove") {
        closeMenu();
        void host.update(id, { cover: null });
      }
    });
  }

  const subHead = (title: string, more = ""): string => `<div class="ms-subhead"><h2 class="ms-title">${esc(title)}</h2>${more}</div>`;

  function skillHTML(id: number): string {
    const known = Array.isArray(skills) ? skills.find(skill => skill.id === id) : undefined;
    if (skillText === "loading" || skillText === null) return subHead(known?.name ?? "") + spinner();
    const { skill, text } = skillText;
    const shared = !!skill.shared;
    const meta = [skill.description, skillOriginLabel(skill)].filter(Boolean).join(" · ");
    return subHead(skill.name, shared ? "" : iconBtn("trash", t("members.profile.delete"), ' data-ms="skill-delete"', "", { danger: true })) +
      `<p class="ms-meta">${esc(meta)}</p>` +
      `<div class="ms-fields"><label for="ms-skill-text"><span>${esc(t("skills.instructions"))}</span><textarea id="ms-skill-text" class="mb-fin mb-ta ms-text" rows="14" spellcheck="false"${shared || skillBusy ? " disabled" : ""}>${esc(text)}</textarea></label></div>` +
      (shared ? "" : actionRow({ cls: "ms-actions", primary: { label: esc(t("skills.save")), attrs: ` data-ms="skill-save" data-k="ms-skill-save"${skillBusy ? " disabled" : ""}` } }));
  }

  function commandHTML(): string {
    const field = (id: string, value: string, label: string, max: number): string => `<label for="${id}"><span>${esc(label)}</span><input id="${id}" class="mb-fin" maxlength="${max}" value="${esc(value)}" autocomplete="off"></label>`;
    return subHead(command.id === null ? t("memberSettings.add", { p0: t("members.panelCommands") }) : `/${command.name}`,
      command.id === null ? "" : iconBtn("trash", t("members.profile.delete"), ' data-ms="command-delete"', "", { danger: true })) +
      `<div class="ms-fields">${field("ms-command-name", command.name, t("members.profile.commandName"), 32)}${field("ms-command-description", command.description, t("members.profile.commandDescription"), 200)}` +
      `<label for="ms-command-template"><span>${esc(t("members.profile.commandTemplate", { input: "{input}" }))}</span><textarea id="ms-command-template" class="mb-fin mb-ta" rows="6" maxlength="8000">${esc(command.template)}</textarea></label></div>` +
      actionRow({ cls: "ms-actions", primary: { label: esc(t("members.profile.saveCommand")), attrs: ' data-ms="command-save" data-k="ms-command-save"' } });
  }

  function viewHTML(member: Member): string {
    if (view.kind === "skill") return skillHTML(view.id);
    if (view.kind === "command") return commandHTML();
    return mainHTML(member);
  }

  function draw(): void {
    if (el.hidden) return;
    const member = host.member();
    const sameMember = drawnFor === member.id;
    if (reposition && (!sameMember || (member.cover?.kind !== "image" && !reposition.picture))) { coverDrag.cancel(); reposition = null; delete cover.dataset.repositioning; }
    const face = faceHTML(member, FACE).replace(/--slime-(?:delay|since):[^;"\s]+;?| data-slime-mounted="[\d.]+"/g, "");
    const signature = JSON.stringify([stableMember(member), face, view, category, [...editing], [...saving], switches.now(member), adding, skills, library, commands, toolChoices, skillText, skillBusy, command, getLocale(),
      reposition ? [reposition.from, !!reposition.picture, !!reposition.saving] : null]);
    if (drawn === signature) return;
    drawn = signature;
    el.dataset.view = view.kind;
    el.setAttribute("aria-label", t("computer.settings"));
    backButton.title = t("chooser.back"); backButton.setAttribute("aria-label", backButton.title);
    closeButton.title = t("common.close"); closeButton.setAttribute("aria-label", closeButton.title);
    el.style.setProperty("--ms-tint", memberTint(member));
    cover.dataset.pattern = coverPattern(member);
    patchHTML(cover, coverHTML(member));
    for (const button of [backButton, closeButton, ...cover.querySelectorAll("button")]) button.toggleAttribute("disabled", !!reposition?.saving);
    const focused = document.activeElement as HTMLElement | null;
    const inside = !!focused && el.contains(focused);
    const typingIn = inside && focused!.matches("input, textarea") ? focused!.id : "";
    const focusKey = inside ? focused!.closest<HTMLElement>("[data-k]")?.dataset.k : undefined;
    const textField = typingIn ? focused as HTMLInputElement | HTMLTextAreaElement : null;
    const selection = textField && typeof textField.selectionStart === "number" ? [textField.selectionStart, textField.selectionEnd!, textField.selectionDirection] as const : null;
    const top = scroll.scrollTop;
    if (!sameMember || !(typingIn === "ms-name" || typingIn === "ms-role")) patchHTML(idSlot, view.kind === "main" ? idHTML(member) : "");
    else patchHTML(idSlot.querySelector<HTMLElement>(".ms-face")!, faceHTML(member, FACE) + `<span class="mb-face-pencil" aria-hidden="true">${ico("pencil")}</span>`);
    for (const [id, value] of [["ms-name", member.name], ["ms-role", member.role]]) {
      const input = idSlot.querySelector<HTMLInputElement>(`#${id}`);
      if (input && (!sameMember || id !== typingIn) && input.value !== value) input.value = value;
    }
    drawnFor = member.id;
    const computerWasMounted = computerSettings?.element.isConnected;
    patchHTML(main, viewHTML(member));
    const slot = main.querySelector<HTMLElement>('.ms-content[data-cat="computer"]');
    if (slot && computerSettings) {
      slot.append(computerSettings.element);
      if (!computerWasMounted) computerSettings.shown();
    }
    if (sameMember && typingIn) {
      const field = el.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${CSS.escape(typingIn)}`);
      if (field && document.activeElement !== field) field.focus({ preventScroll: true });
      if (field && selection) field.setSelectionRange(selection[0], selection[1], selection[2] ?? undefined);
    } else if (sameMember && focusKey) el.querySelector<HTMLElement>(`[data-k="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
    if (sameMember && scroll.scrollTop !== top) scroll.scrollTop = top;
  }

  async function reloadSkills(): Promise<void> {
    const id = host.member().id;
    try {
      const answer = await api.membersSkillsList(id);
      if (id !== host.member().id) return;
      skills = answer.skills ?? [];
    } catch (error) { toaster.info(describeError(error)); }
    draw();
  }
  async function reloadCommands(): Promise<void> {
    const id = host.member().id;
    try {
      const answer = await api.membersCommandsList(id);
      if (id !== host.member().id) return;
      commands = answer.commands ?? [];
    } catch (error) { toaster.info(describeError(error)); }
    draw();
  }
  const back = (): void => { view = { kind: "main" }; draw(); scroll.scrollTop = 0; };

  function goBack(): void {
    if (reposition) {
      if (reposition.saving) return;
      if (reposition.at === reposition.from && !reposition.picture) endReposition(false);
      else cover.querySelector<HTMLElement>('[data-ms="cover-save"]')?.focus();
      return;
    }
    const field = unsaved();
    if (field) { el.querySelector<HTMLElement>(field)?.focus(); return; }
    if (view.kind === "main") {
      if (document.activeElement instanceof HTMLElement && el.contains(document.activeElement)) document.activeElement.blur();
      const tab = category;
      rememberLayerBack(host.back, () => { host.reopen?.(); category = tab; draw(); });
    } else {
      const current = view;
      const draft = { ...command };
      rememberLayerBack(back, () => {
        if (current.kind === "skill") void openSkill(current.id);
        if (current.kind === "command") { command = draft; view = current; draw(); scroll.scrollTop = 0; }
      });
    }
  }

  async function openSkill(id: number): Promise<void> {
    const memberId = host.member().id;
    view = { kind: "skill", id }; skillText = "loading"; draw(); scroll.scrollTop = 0;
    try {
      const answer = await api.membersSkillsRead(memberId, id);
      if (view.kind !== "skill" || view.id !== id || memberId !== host.member().id) return;
      const known = Array.isArray(skills) ? skills.find(item => item.id === id) : undefined;
      skillText = { id, skill: { ...known, ...answer.skill }, text: answer.text, original: answer.text, revision: answer.skill?.revision ?? undefined };
    } catch (error) { toaster.info(describeError(error)); back(); return; }
    draw();
  }
  async function saveSkill(): Promise<void> {
    if (view.kind !== "skill" || !skillText || skillText === "loading" || skillBusy) return;
    const id = view.id, current = skillText, member = host.member().id;
    skillBusy = true; draw();
    const saved = await api.core("members.skills.update", { member_id: member, id, text: current.text, expected_hash: current.revision })
      .then(() => true, error => { toaster.info(describeError(error)); return false; });
    if (saved && left.get(member)?.skillText === current) left.delete(member);
    if (skillText !== current) return;
    skillBusy = false;
    if (saved) { back(); await reloadSkills(); } else draw();
  }
  async function importSkills(): Promise<void> {
    const value = source.trim();
    if (!value) return;
    try {
      await api.membersSkillsImport(host.member().id, value);
      source = ""; adding = false;
      await reloadSkills();
    } catch (error) { toaster.info(describeError(error)); }
  }
  async function toggleSkill(id: number): Promise<void> {
    const skill = Array.isArray(skills) ? skills.find(item => item.id === id) : undefined;
    if (!skill) return;
    const enabled = !skill.enabled;
    skill.enabled = enabled;
    try { await api.membersSkillsUpdate(host.member().id, id, enabled); } catch (error) { skill.enabled = !enabled; toaster.info(describeError(error)); }
    await reloadSkills();
  }
  async function saveCommand(): Promise<void> {
    const name = command.name.trim().replace(/^\//, "").toLowerCase();
    if (!COMMAND_NAME.test(name) || !command.template.includes("{input}")) { toaster.info(t("members.profile.badCommand", { input: "{input}" })); return; }
    const current = command, member = host.member().id;
    try {
      await api.membersCommandsSave(member, { ...(command.id === null ? {} : { id: command.id }), name, description: command.description.trim(), template: command.template.trim() });
      if (left.get(member)?.command === current) left.delete(member);
      if (command === current) { back(); await reloadCommands(); }
    } catch (error) { toaster.info(describeError(error)); }
  }
  async function toggleTool(id: string): Promise<void> {
    if (typeof toolChoices !== "object") return;
    const done = switches.toggle(host.member(), toolChoices, id);
    draw();
    await done;
    draw();
  }

  async function saveField(input: HTMLInputElement | HTMLTextAreaElement): Promise<void> {
    const member = host.list()?.members.find(item => item.id === Number(input.dataset.member)) ?? (host.member().id === Number(input.dataset.member) ? host.member() : null);
    if (!member) return;
    if (member.id === RAPHAEL_ID && (input.id === "ms-role" || input.id === "ms-name")) return;
    if (input.id === "ms-name") {
      const value = cleanName(input.value);
      if (value === member.name) { input.value = member.name; return; }
      const others = (host.list()?.members ?? []).filter(other => other.id !== member.id).map(other => other.name);
      const taken = value !== "" && isMemberNameTaken(value, others);
      if (value === "" || taken) {
        if (taken) toaster.info(t("members.nameTaken", { p0: value }));
        input.value = member.name;
        return;
      }
      input.value = value;
      await host.update(member.id, { name: value });
    } else if (input.id === "ms-role") {
      const value = cleanName(input.value);
      input.value = value;
      if (value !== member.role) await host.update(member.id, { role: value });
    } else if (input instanceof HTMLTextAreaElement && (input.dataset.field === "personality" || input.dataset.field === "instructions")) {
      const field = input.dataset.field;
      const key = `${member.id}:${field}`;
      if (saving.has(key)) return;
      const value = input.value.trim();
      const stored = member[field] ?? "", before = started.get(key) ?? stored;
      editing.delete(field); refused.delete(key);
      if (value === stored.trim() || value === before.trim()) { started.delete(key); draw(); return; }
      saving.set(key, value); draw();
      let saved = false;
      try { saved = await host.update(member.id, { [field]: value, expected: { [field]: before } }); } finally { saving.delete(key); }
      if (saved) started.delete(key);
      else { started.set(key, before); refused.set(key, value); if (host.member().id === member.id) editing.add(field); }
      draw();
    }
  }

  el.addEventListener("click", (event) => {
    const target = event.target as Element;
    const act = target.closest<HTMLElement>("[data-ms]");
    if (!act || (act as HTMLButtonElement).disabled) return;
    const member = host.member();
    switch (act.dataset.ms) {
      case "back": case "close": goBack(); break;
      case "avatar": openMemberAvatarMenu(act, member, host.update); break;
      case "edit": {
        const field = act.dataset.field as Field;
        if (saving.has(`${member.id}:${field}`)) break;
        editing.add(field); draw();
        const box = el.querySelector<HTMLTextAreaElement>(`#ms-${field}`);
        box?.focus({ preventScroll: true });
        box?.setSelectionRange(box.value.length, box.value.length);
        break;
      }
      case "skill-add": adding = !adding; draw(); if (adding) el.querySelector<HTMLInputElement>("#ms-skill-source")?.focus({ preventScroll: true }); break;
      case "skill-import": void importSkills(); break;
      case "skill-open": void openSkill(Number(act.dataset.id)); break;
      case "skill-toggle": void toggleSkill(Number(act.dataset.id)); break;
      case "open-library": host.app.go("settings", "skills"); break;
      case "skill-save": void saveSkill(); break;
      case "skill-delete": {
        const id = view.kind === "skill" ? view.id : -1;
        const name = (skillText !== "loading" && skillText !== null ? skillText.skill.name : Array.isArray(skills) ? skills.find(item => item.id === id)?.name : "") ?? "";
        void confirmDelete(name, { words: { title: t("confirm.deleteTitle", { p0: name }), hint: t("members.deleteHint"), action: t("members.profile.delete") } }).then(yes => { if (yes) void api.membersSkillsDelete(member.id, id).then(() => { back(); return reloadSkills(); }).catch(error => toaster.info(describeError(error))); });
        break;
      }
      case "command-add": command = noCommand(); view = { kind: "command", id: null }; draw(); scroll.scrollTop = 0; break;
      case "command-open": {
        const found = Array.isArray(commands) ? commands.find(item => item.id === Number(act.dataset.id)) : undefined;
        if (!found) break;
        command = { id: found.id, name: found.name, description: found.description, template: found.template };
        view = { kind: "command", id: found.id }; draw(); scroll.scrollTop = 0;
        break;
      }
      case "command-save": void saveCommand(); break;
      case "command-delete": {
        const saved = Array.isArray(commands) ? commands.find(item => item.id === command.id) : undefined;
        if (!saved) break;
        const { id, name } = saved;
        void confirmDelete(name, { words: { title: t("confirm.deleteTitle", { p0: name }), hint: t("members.deleteHint"), action: t("members.profile.delete") } }).then(yes => { if (yes) void api.membersCommandsDelete(member.id, id).then(() => { back(); return reloadCommands(); }).catch(error => toaster.info(describeError(error))); });
        break;
      }
      case "cat": {
        category = act.dataset.cat as Category;
        draw();
        break;
      }
      case "cover": openCoverMenu(act, member); break;
      case "cover-save": endReposition(true); break;
      case "cover-cancel": endReposition(false); break;
      case "draft": void host.update(member.id, { draft_first: !(member.draft_first ?? true) }); break;
      case "notify": void host.update(member.id, { notify: !(member.notify ?? false) }); break;
      case "tool": void toggleTool(act.dataset.id ?? ""); break;
    }
  });

  el.addEventListener("input", (event) => {
    const target = event.target as HTMLInputElement | HTMLTextAreaElement;
    if (target.id === "ms-skill-source") source = target.value;
    else if (target.id === "ms-skill-text" && skillText && skillText !== "loading") skillText.text = target.value;
    else if (target.id === "ms-command-name") command.name = target.value;
    else if (target.id === "ms-command-description") command.description = target.value;
    else if (target.id === "ms-command-template") command.template = target.value;
    else if (target instanceof HTMLTextAreaElement && target.dataset.field) {
      const key = `${target.dataset.member}:${target.dataset.field}`;
      if (!started.has(key)) started.set(key, host.member()[target.dataset.field as Field] ?? "");
    }
  });

  function cancelField(target: HTMLInputElement | HTMLTextAreaElement): void {
    const member = host.member();
    target.value = target instanceof HTMLInputElement ? (target.id === "ms-name" ? member.name : member.role) : member[target.dataset.field as Field] ?? "";
    target.blur();
  }

  el.addEventListener("keydown", (event) => {
    if (openMenuOnArrow(event)) return;
    const target = event.target as HTMLElement;
    const field = target instanceof HTMLInputElement && (target.id === "ms-name" || target.id === "ms-role") || target instanceof HTMLTextAreaElement && !!target.dataset.field;
    if (event.key === "Enter" && !event.isComposing && target instanceof HTMLInputElement && (target.id === "ms-name" || target.id === "ms-role")) {
      event.preventDefault();
      target.blur();
    } else if (event.key === "Enter" && !event.isComposing && target.id === "ms-skill-source") {
      event.preventDefault();
      void importSkills();
    } else if (event.key === "Enter" && !event.isComposing && target instanceof HTMLTextAreaElement && target.dataset.field && (event.ctrlKey || event.metaKey || (!event.shiftKey && !target.value.includes("\n")))) {
      event.preventDefault();
      target.blur();
    } else if (event.key === "Escape" && field) {
      event.preventDefault();
      event.stopPropagation();
      cancelField(target as HTMLInputElement | HTMLTextAreaElement);
    }
  });
  el.addEventListener("focusout", (event) => {
    const target = event.target as HTMLElement;
    if (target instanceof HTMLInputElement && (target.id === "ms-name" || target.id === "ms-role") || target instanceof HTMLTextAreaElement && target.dataset.field) void saveField(target as HTMLInputElement | HTMLTextAreaElement);
  });
  document.addEventListener("keydown", (event) => {
    if (el.hidden || !el.isConnected || event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    if (document.querySelector("#app-popover, .mb-scrim:not([hidden]), .modal-scrim:not([hidden])")) return;
    const typing = document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement;
    if (typing && el.contains(document.activeElement)) return;
    event.preventDefault();
    if (reposition) endReposition(false);
    else goBack();
  });
  onLocaleChange(draw);

  return {
    el,
    isOpen: () => !el.hidden,
    open(initial: Category = DEFAULT_CATEGORY) {
      if (!el.hidden) { draw(); return; }
      el.hidden = false;
      el.closest(".page-agent")?.setAttribute("data-member-settings-open", "");
      bindNavLayer(el, goBack);
      openFor = host.member().id;
      const kept = left.get(openFor);
      view = kept?.view ?? { kind: "main" }; category = kept?.category ?? initial; adding = kept?.adding ?? false; source = kept?.source ?? "";
      skillText = kept?.skillText ?? null; command = kept?.command ?? noCommand(); skillBusy = false; editing.clear(); saving.clear();
      for (const field of ["personality", "instructions"] as const) if (refused.has(`${openFor}:${field}`)) editing.add(field);
      skills = "loading"; commands = "loading"; toolChoices = "loading"; reposition = null; delete cover.dataset.repositioning;
      drawn = ""; drawnFor = null;
      draw();
      scroll.scrollTop = 0;
      el.focus({ preventScroll: true });
      void load();
    },
    close() {
      if (el.hidden) return;
      if (unsaved()) left.set(openFor, { view, category, skillText, command, adding, source }); else left.delete(openFor);
      el.hidden = true;
      el.closest(".page-agent")?.removeAttribute("data-member-settings-open");
      epoch++;
      coverDrag.cancel();
      reposition = null; delete cover.dataset.repositioning;
    },
    draw,
    attachComputerSettings(element, shown) { computerSettings = { element, shown }; drawn = ""; draw(); },
    refresh() { void load(); },
    navView() {
      if (view.kind === "skill") return `${category}/skill:${view.id}`;
      if (view.kind === "command") return `${category}/command:${view.id ?? "new"}`;
      return category;
    },
    showNavView(key) {
      const [tab, detail = ""] = key.split("/");
      const selected = CATEGORIES.find(item => item.id === tab);
      const next = selected?.id ?? DEFAULT_CATEGORY;
      const inner = selected ? detail : "";
      const skill = /^skill:(\d+)$/.exec(inner), made = /^command:(\d+|new)$/.exec(inner);
      if (skill) {
        category = next;
        if (view.kind !== "skill" || view.id !== Number(skill[1])) void openSkill(Number(skill[1]));
        return;
      }
      if (made) {
        const found = made[1] === "new" ? null : Array.isArray(commands) ? commands.find(item => item.id === Number(made[1])) : undefined;
        if (found !== undefined) {
          category = next;
          command = found ? { id: found.id, name: found.name, description: found.description, template: found.template } : noCommand();
          view = { kind: "command", id: found ? found.id : null };
          draw(); scroll.scrollTop = 0;
          return;
        }
      }
      if (view.kind === "main" && category === next) return;
      category = next;
      view = { kind: "main" };
      draw(); scroll.scrollTop = 0;
    },
  };
}
