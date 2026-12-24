// @vitest-environment happy-dom
/// <reference types="node" />
import { startComposition } from "./test-support/composition";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import { previewTemplate, previewTemplateFile, starterTemplate, templateContents } from "./member-templates";
import { stepOpenLayer } from "./dismissals";
import { openMemberStore } from "./member-store";
import { setLive } from "./live-size";
import type { Member } from "./types";
import { catalogs, t } from "./i18n";

const api = vi.hoisted(() => ({core: vi.fn(), memberTemplateFile: vi.fn(), connectorsConnect: vi.fn(), membersUpdate: vi.fn(), toolsetsList: vi.fn(), integrationsCatalog: vi.fn(), openExternalUrl: vi.fn()}));
vi.mock("./api", () => api);
beforeEach(() => {document.body.innerHTML = ""; vi.clearAllMocks(); api.core.mockImplementation(async (_method, params) => params.action === "catalog" ? {entries: [], offline: false} : {template: params.template});});
const catalogOnly = (): boolean => api.core.mock.calls.every(([, params]) => params.action === "catalog");

test("the store's scrim starts where the list ends, wherever the list was dragged to", () => {
  setLive("--side-live", "320px");
  const store = openMemberStore({groupId: null, create: vi.fn()});
  expect(store.el.closest<HTMLElement>(".mb-scrim")!.style.getPropertyValue("--side-live")).toBe("320px");
  setLive("--side-live", "260px");
  expect(store.el.closest<HTMLElement>(".mb-scrim")!.style.getPropertyValue("--side-live")).toBe("260px");
  setLive("--side-live", null);
  expect(store.el.closest<HTMLElement>(".mb-scrim")!.style.getPropertyValue("--side-live")).toBe("");
});

test("the store releases its width when detached and takes the current width on Forward", () => {
  setLive("--side-live", "320px");
  const store = openMemberStore({ groupId: null, create: vi.fn() });
  const scrim = store.el.closest<HTMLElement>(".mb-scrim")!;
  const width = () => scrim.style.getPropertyValue("--side-live");
  try {
    expect(stepOpenLayer("back")).toBe(true);
    expect(scrim.isConnected).toBe(false);
    setLive("--side-live", "276px");
    expect(stepOpenLayer("forward")).toBe(true);
    expect(width()).toBe("276px");
    setLive("--side-live", "256px");
    expect(width()).toBe("256px");
    store.close();
    document.body.append(scrim);
    setLive("--side-live", "312px");
    expect(width()).toBe("256px");
  } finally {
    store.close();
    scrim.remove();
    setLive("--side-live", null);
  }
});

test("the store's template button opens eight local slime recipes without installing anything", () => {
  const create = vi.fn();
  const store = openMemberStore({groupId: null, create});
  store.el.querySelector<HTMLButtonElement>('[data-dlg="templates"]')!.click();
  expect(document.querySelectorAll(".template-gallery [data-index]")).toHaveLength(8);
  expect(document.querySelectorAll(".template-gallery svg.slime")).toHaveLength(8);
  expect(catalogOnly()).toBe(true); expect(create).not.toHaveBeenCalled();
});

test("preview shows skills, paused routines and a disabled row per requested connection until import", async () => {
  const create = vi.fn(async () => ({id: 9, name: "Developer", tools: []}) as unknown as Member);
  await previewTemplate(starterTemplate(3), "slime:streaks-charcoal", create, null, vi.fn());
  expect(api.core).toHaveBeenCalledWith("members.template", expect.objectContaining({action: "preview"}));
  expect(document.querySelector<HTMLButtonElement>('[data-dlg="connect"]')!.disabled).toBe(true);
  const dialog = document.querySelector(".template-preview")!;
  expect(dialog.textContent!.split(t("template.noGrants"))).toHaveLength(2);
  expect(dialog.querySelectorAll(".tpl-hero > .tpl-face svg.slime")).toHaveLength(1);
  expect(dialog.querySelector(".mb-dlg-act")!.firstElementChild!.matches("[data-template-notice]")).toBe(true);
  expect(dialog.querySelectorAll(".card-status, .card-well")).toHaveLength(0);
  const rows = dialog.querySelectorAll(".tpl-row:not([data-template-connection])");
  expect(rows).toHaveLength(2);
  expect(rows[0].querySelector(".tpl-row-t > span")!.textContent).toBe(t("template.developerGoal"));
  expect(rows[1].textContent).toContain(t("computer.routinePaused"));
  expect(create).not.toHaveBeenCalled(); expect(api.connectorsConnect).not.toHaveBeenCalled();
  document.querySelector<HTMLButtonElement>('[data-dlg="import"]')!.click();
  for (let i=0;i<12;i++) await Promise.resolve();
  expect(create).toHaveBeenCalledWith(expect.objectContaining({template: starterTemplate(3), avatar:"slime:streaks-charcoal"}));
  expect(document.querySelector<HTMLButtonElement>('[data-dlg="connect"]')!.disabled).toBe(false);
  expect(api.connectorsConnect).not.toHaveBeenCalled();
  api.toolsetsList.mockResolvedValue({groups:[{id:"composio:github",name:"GitHub",enabled:true,status:"ready"}]});
  api.membersUpdate.mockResolvedValue({});
  document.querySelector<HTMLButtonElement>('[data-dlg="connect"]')!.click();
  for (let i=0;i<12;i++) await Promise.resolve();
  expect(api.membersUpdate).toHaveBeenCalledWith(9,{tools:["composio:github"]});
  expect(dialog.querySelectorAll('[data-template-connection][data-connected="true"]')).toHaveLength(1);
  expect(dialog.querySelector('[data-connected="true"] [data-dlg="connect"]')!.textContent).toBe(t("conn.signedIn"));
  expect(api.connectorsConnect).not.toHaveBeenCalled();
});

test("preview uses catalogue brand names and preserves unknown custom connection ids", async () => {
  const template = {...starterTemplate(0), connections:["gmail", "github", "composio:googlecalendar", "my-private-server", "constructor"]};
  await previewTemplate(template, "slime:blue-plain", vi.fn(), null, vi.fn());
  expect([...document.querySelectorAll('[data-template-connection] .tpl-row-t > b')].map(el => el.textContent)).toEqual(["Gmail", "GitHub", "Google Calendar", "my-private-server", "constructor"]);
  expect(document.querySelectorAll('.conversation-card')).toHaveLength(0);
  expect(document.querySelectorAll('.tpl-card > [data-template-connection] > [data-dlg="connect"]')).toHaveLength(template.connections.length);
  expect([...document.querySelectorAll('[data-dlg="connect"]')].map(el => (el as HTMLElement).dataset.app)).toEqual(template.connections);
});

test.each(["\n", "\r\n"])("skill preview separates quoted and folded metadata from expandable body (%j)", newline => {
  const text = ["---", 'name: "Check sources"', "description: >-", "  Check sources", "  before publishing.", "---", "# Method", "Keep this body.", "---", "name: body example"].join(newline);
  const template = {...starterTemplate(0), skills:[{text,files:{"scripts/check.py":"print('<checked>')"}}]};
  document.body.innerHTML = templateContents(template);
  const skill = document.querySelector('.tpl-row')!;
  expect(skill.querySelector('.tpl-row-t > b')!.textContent).toBe("Check sources");
  expect(skill.querySelector('.tpl-row-t > span')!.textContent).toBe("Check sources before publishing.");
  const detail = skill.querySelector<HTMLElement>('.card-detail')!;
  expect(detail.hidden).toBe(true);
  expect(detail.querySelector('.template-text')!.textContent).toBe(["# Method", "Keep this body.", "---", "name: body example"].join(newline));
  expect(detail.textContent).toContain("print('<checked>')");
  const toggle = skill.querySelector<HTMLButtonElement>('[data-card-disclosure]')!;
  toggle.click();
  expect(detail.hidden).toBe(false); expect(toggle.getAttribute('aria-expanded')).toBe("true");
  toggle.click(); expect(detail.hidden).toBe(true);
  expect(template.skills[0].text).toBe(text);
});

test("a skill row is [data-tpl-skill] and holds the one disclosure that opens its full text (the look scene template-skill-expanded presses it)", () => {
  document.body.innerHTML = templateContents({...starterTemplate(0),skills:[{text:["---", "name: Check sources", "description: Check", "---", "Keep this body."].join("\n")}]});
  expect(document.querySelector('.template-skill')).toBeNull();
  const disclosures = document.querySelectorAll('[data-tpl-skill] [data-card-disclosure]');
  expect(disclosures).toHaveLength(1);
  expect(disclosures[0]!.closest('[data-tpl-skill]')!.querySelector<HTMLElement>('.card-detail')!.hidden).toBe(true);
});

test("skill text without a complete frontmatter block stays intact", () => {
  for (const text of ["# Plain method\nname: body example", "---\nname: Unclosed\nKeep every line."]) {
    document.body.innerHTML = templateContents({...starterTemplate(0),skills:[{text}]});
    expect(document.querySelector('.tpl-row .tpl-row-t > b')!.textContent).toBe(t("template.skill"));
    expect(document.querySelector('.tpl-row .template-text')!.textContent).toBe(text);
  }
});

test("skill delimiters accept the whitespace allowed by the skill store", () => {
  const text = ' \t--- \t\nname: Check sources\ndescription: Check before publishing\n \t--- \t\nKeep this body.';
  document.body.innerHTML = templateContents({...starterTemplate(0),skills:[{text}]});
  expect(document.querySelector('.tpl-row .tpl-row-t > b')!.textContent).toBe('Check sources');
  expect(document.querySelector('.tpl-row .template-text')!.textContent).toBe('Keep this body.');
});

test.each([[false, "store.empty"], [true, "store.empty"]] as const)("an empty catalogue (offline %s) is one quiet line in a card", async (offline, key) => {
  api.core.mockImplementation(async () => ({entries:[], offline}));
  const store = openMemberStore({groupId:null, create: vi.fn(async () => null)});
  for (let i=0;i<6;i++) await Promise.resolve();
  expect(store.el.querySelector(".store-results > .slist > .store-empty")!.textContent).toBe(t(key));
  expect(store.el.querySelector(".store-results > .note")).toBeNull();
});

test("store filtering stays local and install carries catalogue identity", async () => {
  const create = vi.fn(async () => null);
  api.core.mockImplementation(async (_method, p) => p.action === "catalog" ? {entries:[
    {id:"research",name:"Research",creator:"Example",summary:"Check sources",category:"engineering",avatar:"horn-sash-blue",featured:true},
    {id:"writer",name:"Writer",creator:"Example",summary:"Clear articles",category:"marketing",avatar:"small-horns-pink",featured:false},
  ],offline:false} : {template:starterTemplate(3),findings:[]});
  const store = openMemberStore({groupId:null, create});
  for (let i=0;i<6;i++) await Promise.resolve();
  const input = document.querySelector<HTMLInputElement>("[data-store-search]")!;
  const commit = startComposition(input, "Writer");
  expect(document.querySelectorAll(".store-grid .store-entry")).toHaveLength(2);
  commit();
  expect(document.querySelectorAll(".store-entry")).toHaveLength(1);
  expect(api.core).toHaveBeenCalledTimes(1);
  expect(store.el.querySelector(".mb-dlg-head h2")!.textContent).toBe(t("store.title"));
  expect(store.el.querySelector('.tabs, [role="tab"], #mb-new-name')).toBeNull();
  expect(store.el.closest(".mb-scrim")!.classList.contains("store-scrim")).toBe(true);
  expect(document.querySelectorAll(".store-dialog")).toHaveLength(1);
  expect(store.el.querySelector(".mb-dlg-head")!.hasAttribute("data-window-drag")).toBe(true);
  expect(document.activeElement).toBe(input);
  input.value = ""; input.dispatchEvent(new Event("input"));
  document.querySelector<HTMLButtonElement>('[data-category="engineering"]')!.click();
  expect(document.querySelectorAll(".store-entry")).toHaveLength(1);
  document.querySelector<HTMLButtonElement>('[data-dlg="store-preview"]')!.click();
  for (let i=0;i<8;i++) await Promise.resolve();
  expect(create).not.toHaveBeenCalled();
  expect(api.core).toHaveBeenLastCalledWith("members.template", {action:"catalog-preview",catalog_id:"research"});
  document.querySelector<HTMLButtonElement>('[data-dlg="import"]')!.click();
  for (let i=0;i<8;i++) await Promise.resolve();
  expect(create).toHaveBeenCalledWith(expect.objectContaining({catalog_id:"research"}));
});

test("scan warnings name the visible section without exposing internal translation-like paths", async () => {
  const template = starterTemplate(3);
  api.core.mockResolvedValue({template,findings:[{kind:"injection",path:"template.instructions"}]});
  await previewTemplate(template, "slime:streaks-charcoal", vi.fn(), null, vi.fn());
  const warning = document.querySelector('.template-preview .tpl-alert[role="status"]')!;
  expect(warning).not.toBeNull();
  expect(warning.textContent).not.toContain("template.");
  expect(warning.textContent).not.toMatch(/[。.]\s*·/);
  expect(warning.textContent).toContain(t("store.injection", {p0:t("members.instructions")}));
  expect(warning.querySelectorAll("p")).toHaveLength(2);
  expect(warning.compareDocumentPosition(document.querySelector(".tpl-sec")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

const flush = async (): Promise<void> => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const BOM = String.fromCharCode(0xfeff);
const said = (): string => document.body.textContent ?? "";

test("the name field takes a name of any length, as the core does (R-LIMIT-01)", async () => {
  await previewTemplate(starterTemplate(0), "slime:blue-plain", vi.fn(), null, vi.fn());
  expect(document.querySelector<HTMLInputElement>("[data-template-name]")!.hasAttribute("maxlength")).toBe(false);
});

test("an empty name is refused in the field, nothing is added, and typing again takes the complaint back", async () => {
  const create = vi.fn(async () => ({id: 9, name: "Developer", tools: []}) as unknown as Member);
  await previewTemplate(starterTemplate(3), "slime:streaks-charcoal", create, null, vi.fn());
  const field = document.querySelector<HTMLInputElement>("[data-template-name]")!;
  const reveal = vi.spyOn(field, "scrollIntoView");
  field.value = "   ";
  document.querySelector<HTMLButtonElement>('[data-dlg="import"]')!.focus();
  document.querySelector<HTMLButtonElement>('[data-dlg="import"]')!.click();
  await flush();
  expect(create).not.toHaveBeenCalled();
  const again = document.querySelector<HTMLInputElement>("[data-template-name]")!;
  expect(again.getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(again);
  expect(reveal).toHaveBeenCalledWith(expect.objectContaining({block: "center"}));
  expect(document.querySelector(".field-error")!.textContent).toBe(t("members.nameEmpty"));
  expect(document.querySelector<HTMLButtonElement>('[data-dlg="import"]')!.disabled).toBe(false);
  again.value = "Dev";
  again.dispatchEvent(new Event("input", {bubbles: true}));
  expect(again.hasAttribute("aria-invalid")).toBe(false);
  expect(document.querySelector(".field-error")).toBeNull();
});

test("a name the owner typed stays in the field when adding it was refused", async () => {
  const create = vi.fn(async () => null);
  await previewTemplate(starterTemplate(3), "slime:streaks-charcoal", create, null, vi.fn());
  document.querySelector<HTMLInputElement>("[data-template-name]")!.value = "我的開發者";
  document.querySelector<HTMLButtonElement>('[data-dlg="import"]')!.click();
  await flush();
  expect(create).toHaveBeenCalledWith(expect.objectContaining({name: "我的開發者"}));
  expect(document.querySelector<HTMLInputElement>("[data-template-name]")!.value).toBe("我的開發者");
});

test("a template file the owner opens is read with or without a byte-order mark", async () => {
  const text = JSON.stringify({...starterTemplate(0), description: "x"});
  for (const file of [text, BOM + text]) {
    document.body.innerHTML = "";
    api.core.mockClear();
    await previewTemplateFile(file, vi.fn(), null, vi.fn());
    expect(api.core).toHaveBeenCalledWith("members.template", {action: "preview", template: JSON.parse(text)});
    expect(document.querySelector(".template-preview")).not.toBeNull();
  }
});

test.each([
  ["not json at all", "template.file.notTemplate"],
  ["{\"format\":\"something-else\",\"version\":1}", "template.file.notTemplate"],
  ["{\"format\":\"raphael-member\",\"version\":2}", "template.file.newer"],
  ["{\"format\":\"raphael-member\",\"version\":1,\"name\":\"cut off", "template.file.damaged"],
] as const)("a file that cannot be a template says what is wrong in the owner's words (%s)", async (file, key) => {
  await previewTemplateFile(file, vi.fn(), null, vi.fn());
  expect(api.core).not.toHaveBeenCalled();
  expect(document.querySelector(".template-preview")).toBeNull();
  expect(said()).toContain(t(key));
  expect(said()).not.toMatch(/JSON|Unexpected|SyntaxError|Invalid params/);
});

test.each([
  ["[-32602] Invalid params: Invalid member template fields", "template.file.damaged"],
  ["[-32602] Invalid params: Remove private credentials from the member recipe first", "template.file.secret"],
  ["[-32602] Invalid params: Member template is too large", "template.file.tooLarge"],
] as const)("a template the core refuses is told in the owner's words, never the core's (%s)", async (refusal, key) => {
  api.core.mockRejectedValue(new Error(refusal));
  await previewTemplateFile(JSON.stringify(starterTemplate(0)), vi.fn(), null, vi.fn());
  expect(said()).toContain(t(key));
  expect(said()).not.toContain("Invalid params");
});

test("the gallery's 開啟 button reads a Notepad file with a mark and shows a bad one plainly", async () => {
  const store = openMemberStore({groupId: null, create: vi.fn()});
  store.el.querySelector<HTMLButtonElement>('[data-dlg="templates"]')!.click();
  api.memberTemplateFile.mockResolvedValueOnce(BOM + JSON.stringify(starterTemplate(0)));
  document.querySelector<HTMLButtonElement>('[data-dlg="open"]')!.click();
  await flush();
  expect(document.querySelector(".template-preview")).not.toBeNull();
  document.querySelector<HTMLElement>(".template-preview .mb-dlg-head [data-dlg=close]")?.click();
  api.memberTemplateFile.mockResolvedValueOnce("{broken");
  document.querySelector<HTMLButtonElement>('[data-dlg="open"]')!.click();
  await flush();
  expect(said()).toContain(t("template.file.damaged"));
});

test("a store that is not open says so plainly, asks nothing of any entry and shows no search", async () => {
  api.core.mockImplementation(async () => ({entries: [], offline: false, open: false}));
  const store = openMemberStore({groupId: null, create: vi.fn()});
  await flush();
  expect(store.el.querySelector("[data-store-closed]")!.textContent).toBe(t("store.notOpen"));
  expect(store.el.querySelector<HTMLElement>(".store-categories")!.hidden).toBe(true);
  expect(store.el.querySelector<HTMLElement>("[data-store-search]")!.closest<HTMLElement>(".field.search")!.hidden).toBe(true);
  const templates = store.el.querySelector<HTMLElement>('[data-dlg="templates"]')!;
  expect(templates.hidden).toBe(false);
  expect(templates.previousElementSibling).toBe(store.el.querySelector(".mb-dlg-head h2"));
  expect(store.el.querySelector<HTMLElement>(".store-bar")!.hidden).toBe(true);
  expect(document.activeElement).toBe(templates);
  const css = readFileSync(join(__dirname, "member-store.css"), "utf8");
  expect(css).toContain('.store-dialog .mb-dlg-head > [data-dlg="templates"] { flex: none; min-height: var(--h-field); margin-left: auto; }');
  expect(css).toContain(".member-store[data-closed] .store-results { margin-top: var(--sp-1); }");
  templates.click();
  expect(document.querySelectorAll(".template-starters")).toHaveLength(1);
  expect(store.el.querySelectorAll(".store-entry")).toHaveLength(0);
  expect(api.core).toHaveBeenCalledTimes(1);
});

test("an entry the store cannot give says so in the owner's words", async () => {
  api.core.mockRejectedValue(new Error("[-32602] Invalid params: The store is not open yet"));
  await previewTemplate(null, "slime:horn-sash-blue", vi.fn(), null, vi.fn(), "research");
  expect(said()).toContain(t("store.notOpen"));
  document.body.innerHTML = "";
  api.core.mockRejectedValue(new Error("[-32602] Invalid params: Template unavailable offline"));
  await previewTemplate(null, "slime:horn-sash-blue", vi.fn(), null, vi.fn(), "research");
  expect(said()).toContain(t("store.unavailable"));
});

test("every starter's name, in every language, is a name the core takes: not empty", () => {
  const empty: string[] = [];
  for (const [locale, messages] of Object.entries(catalogs)) {
    for (const key of ["coordinator", "researcher", "writer", "developer", "planner", "analyst", "editor", "inbox"] as const) {
      if (!messages[`template.${key}` as const].trim()) empty.push(`${locale} ${key}`);
    }
  }
  expect(empty).toEqual([]);
});

test("the preview's refused name reads as the maker's: as close under its field and no larger", () => {
  const read = (file: string): string => readFileSync(join(__dirname, file), "utf8");
  expect(read("member-store.css")).toContain(".tpl-import > .field-error { margin-top: calc(var(--sp-3) - var(--sp-5)); font-size: var(--fs-sm); line-height: 20px; }");
  expect(read("member-creator.css")).toContain(".cr-dialog .field-error { text-align: center; font-size: var(--fs-sm); }");
});

test.each(["en", "zh-TW", "zh-CN", "ja", "ko", "de", "es", "fr", "it", "pt-BR", "ru", "tr", "th", "vi", "id"] as const)("%s names the same thing when a disclosure is shut and open", locale => {
  const noun = { en: "details", "zh-TW": "內容", "zh-CN": "内容", ja: "内容", ko: "세부 정보", de: "Details", es: "detalles", fr: "détails", it: "dettagli", "pt-BR": "detalhes", ru: "подробности", tr: "Ayrıntıları", th: "รายละเอียด", vi: "chi tiết", id: "detail" }[locale];
  expect(catalogs[locale]["cards.show"]).toContain(noun);
  expect(catalogs[locale]["cards.hide"]).toContain(noun);
});

test("the opened words of a skill start on the row's own line", () => {
  expect(readFileSync(join(__dirname, "member-store.css"), "utf8")).toContain(".tpl-row-t .card-detail pre { padding-inline: 0; }");
});

test("the preview and the review are the wider dialog, their cards keep the hairline and a warning keeps its tint under the shared sheet", () => {
  const plain: Record<string, string> = { "min(563px, 100%)": "563px", "min(442px, 100%)": "442px", "var(--hair)": "0.5px", "var(--chip-edge)": "teal", "var(--float-edge)": "gray", "var(--warn-soft)": "olive", "var(--panel)": "navy" };
  const style = document.createElement("style");
  style.textContent = Object.entries(plain).reduce((css, [from, to]) => css.split(from).join(to), ["member-store.css", "styles.css"].map(file => readFileSync(join(__dirname, file), "utf8").replace(/\r\n/g, "\n")).join("\n"));
  document.head.append(style);
  document.body.innerHTML = `<div class="mb-dialog template-preview"><div class="mb-dlg-body"><div class="tpl-alert is-risk"></div><div class="tpl-card"></div><div class="tpr-list"></div><div class="tpr-box"></div></div></div>`;
  const of = (selector: string): CSSStyleDeclaration => getComputedStyle(document.querySelector(selector)!);
  expect(of(".template-preview").width).toBe("563px");
  expect(of(".template-preview").maxHeight).toBe("min(704px, 100%)");
  expect(of(".tpl-alert").backgroundColor || of(".tpl-alert").background).toContain("olive");
  for (const card of [".tpl-alert", ".tpl-card", ".tpr-list", ".tpr-box"]) expect([of(card).borderTopWidth, of(card).borderTopColor], card).toEqual(["0.5px", "teal"]);
  style.remove();
});

test("the store's columns follow the store's own width, so no card is narrower than 256 px", () => {
  const css = readFileSync(join(__dirname, "member-store.css"), "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain("\n.member-store { width: min(840px, 100%); min-width: 0; container: member-store / inline-size; }\n");
  expect(css).toContain(".store-grid, .store-featured { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 2px var(--sp-6); }");
  expect(css).toContain("\n@container member-store (width < 544px) { .store-grid, .store-featured { grid-template-columns: minmax(0, 1fr); } }\n");
  expect(css).not.toContain("@media (max-width");
});

test("a long word without spaces breaks inside the preview and the review", () => {
  const css = readFileSync(join(__dirname, "member-store.css"), "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain("\n.tpl-hero, .tpr-hero, .tpl-apps, .tpr-app { overflow-wrap: anywhere; }\n.tpl-app > span, .tpr-app > b { min-width: 0; }\n");
  expect(css).toContain("\n.tpl-row-t > span[data-open] { display: block; -webkit-line-clamp: unset; overflow-wrap: anywhere; }\n");
});

test("each clipped instruction, personality, skill and schedule can be read at every width", async () => {
  let resize!: () => void;
  const disconnect = vi.fn();
  vi.stubGlobal("ResizeObserver", class {
    constructor(measure: () => void) { resize = measure; }
    observe() {}
    disconnect = disconnect;
  });
  try {
    const sample = starterTemplate(0);
    const template = {...sample, instructions: "字".repeat(180), personality: "i".repeat(225),
      skills: [...sample.skills, ...sample.skills], routines: [...sample.routines, ...sample.routines]};
    await previewTemplate(template, "slime:blue-plain", vi.fn(), null, vi.fn());
    const fields = [...document.querySelectorAll<HTMLElement>("[data-tpl-text]")];
    expect(fields).toHaveLength(6);
    let narrow = true;
    for (const [index, field] of fields.entries()) {
      Object.defineProperties(field, {clientHeight: {value: 40}, scrollHeight: {get: () => narrow && index !== 1 ? 60 : 40}});
    }
    const buttons = fields.map(field => field.nextElementSibling as HTMLButtonElement);
    resize();
    expect(buttons.map(button => button.hidden)).toEqual([false, true, false, false, false, false]);
    for (const [index, button] of buttons.entries()) {
      if (button.hidden) continue;
      button.click();
      expect(fields[index].hasAttribute("data-open")).toBe(true);
      expect(fields[index].getAttribute("style")).toBeNull();
      expect(button.getAttribute("aria-expanded")).toBe("true");
      expect(button.textContent).toBe(t("chat.showLess"));
      if (index !== 0) button.click();
    }
    narrow = false;
    resize();
    expect(buttons.map(button => button.hidden)).toEqual([false, true, true, true, true, true]);
    buttons[0].click();
    expect(buttons.every(button => button.hidden)).toBe(true);
    narrow = true;
    resize();
    expect(buttons[0].hidden).toBe(false);
    document.querySelector<HTMLButtonElement>('.template-preview [data-dlg="close"]')!.click();
    expect(disconnect).toHaveBeenCalledOnce();
  } finally { vi.unstubAllGlobals(); }
});

function gallery(): HTMLElement {
  const store = openMemberStore({groupId: null, create: vi.fn()});
  store.el.querySelector<HTMLButtonElement>('[data-dlg="templates"]')!.click();
  return document.querySelector(".template-starters")!;
}

test("only the latest starter opens once and a local starter keeps scan findings without a third party notice", async () => {
  const root = gallery();
  const [first, second] = root.querySelectorAll<HTMLButtonElement>('[data-dlg="starter"]');
  let finish!: (value: unknown) => void;
  api.core.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  first.click();
  first.click();
  expect(first.disabled).toBe(true);
  expect(api.core).toHaveBeenCalledTimes(2);
  api.core.mockResolvedValueOnce({template: starterTemplate(1), findings: [{kind:"injection", path:"template.instructions"}]});
  second.click();
  await flush();
  finish({template: starterTemplate(0)});
  await flush();
  expect(document.querySelectorAll(".template-preview")).toHaveLength(1);
  expect(document.querySelector<HTMLInputElement>("[data-template-name]")!.value).toBe(starterTemplate(1).name);
  expect(said()).not.toContain(t("store.thirdParty"));
  expect(said()).toContain(t("store.injection", {p0:t("members.instructions")}));
});

test("a closed gallery discards both the file chooser and a pending preview", async () => {
  for (const action of ["open", "starter"]) {
    const root = gallery();
    const request = action === "open" ? api.memberTemplateFile : api.core;
    let finish!: (value: unknown) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const button = root.querySelector<HTMLButtonElement>(`[data-dlg="${action}"]`)!;
    button.click();
    button.click();
    expect(button.disabled).toBe(true);
    root.querySelector<HTMLButtonElement>('[data-dlg="close"]')!.click();
    const reads = api.core.mock.calls.length;
    finish(action === "open" ? JSON.stringify(starterTemplate(0)) : {template: starterTemplate(0)});
    await flush();
    expect(api.core.mock.calls).toHaveLength(reads);
    expect(document.querySelector(".template-preview")).toBeNull();
  }
});

test("Forward shows the catalogue received while away and never revives an old preview", async () => {
  let finish!: (value: unknown) => void;
  api.core.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const store = openMemberStore({groupId: null, create: vi.fn()});
  expect(stepOpenLayer("back")).toBe(true);
  expect(store.el.isConnected).toBe(false);
  finish({entries: [{id:"writer",name:"Writer",creator:"Example",summary:"Text",category:"marketing",avatar:"small-horns-pink",featured:true}]});
  await flush();
  expect(stepOpenLayer("forward")).toBe(true);
  const entries = [...store.el.querySelectorAll<HTMLButtonElement>('[data-dlg="store-preview"]')];
  expect(entries).toHaveLength(2);
  api.core.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  entries.forEach(button => button.click());
  expect(entries.every(button => button.disabled)).toBe(true);
  expect(api.core).toHaveBeenCalledTimes(2);
  stepOpenLayer("back");
  stepOpenLayer("forward");
  finish({template: starterTemplate(1)});
  await flush();
  expect(document.querySelector(".template-preview")).toBeNull();
  expect(entries.every(button => !button.disabled)).toBe(true);
  api.core.mockResolvedValueOnce({template: starterTemplate(1)});
  entries[0].click();
  await flush();
  expect(document.querySelector(".template-preview")!.textContent).toContain(t("store.thirdParty"));
});

test("import holds the submitted name and restores the same open review on failure", async () => {
  let finish!: (member: null) => void;
  const create = vi.fn(() => new Promise<null>(resolve => { finish = resolve; }));
  await previewTemplate(starterTemplate(3), "slime:blue-plain", create, null, vi.fn());
  const field = document.querySelector<HTMLInputElement>("[data-template-name]")!;
  field.value = "Draft";
  const submit = document.querySelector<HTMLButtonElement>('[data-dlg="import"]')!;
  document.querySelector<HTMLButtonElement>("[data-card-disclosure]")!.click();
  submit.click();
  submit.click();
  expect(create).toHaveBeenCalledOnce();
  expect(field.readOnly).toBe(true);
  expect(submit.disabled).toBe(true);
  expect(document.querySelector<HTMLButtonElement>('[data-dlg="close"]')!.disabled).toBe(true);
  finish(null);
  await flush();
  expect(field.isConnected).toBe(true);
  expect(field.value).toBe("Draft");
  expect(field.readOnly).toBe(false);
  expect(submit.disabled).toBe(false);
  expect(document.querySelector<HTMLElement>(".card-detail")!.hidden).toBe(false);
  expect(document.querySelector<HTMLButtonElement>('[data-dlg="connect"]')!.disabled).toBe(true);
});

test("template preview, cancellation and failure return focus to the activating button unless focus moved", async () => {
  const root = gallery();
  const file = root.querySelector<HTMLButtonElement>('[data-dlg="open"]')!;
  const starter = root.querySelector<HTMLButtonElement>('[data-dlg="starter"]')!;
  const begin = (button: HTMLButtonElement) => {
    button.focus();
    button.click();
    expect(button.disabled).toBe(true);
    button.blur();
  };
  for (const button of [file, starter]) {
    api.memberTemplateFile.mockResolvedValue(JSON.stringify(starterTemplate(0)));
    begin(button);
    await flush();
    const preview = document.querySelector<HTMLElement>(".template-preview")!;
    expect(preview.contains(document.activeElement)).toBe(true);
    preview.querySelector<HTMLButtonElement>('[data-dlg="close"]')!.click();
    expect(document.activeElement).toBe(button);
  }
  api.memberTemplateFile.mockResolvedValue(null);
  begin(file); await flush();
  expect(document.activeElement).toBe(file);
  api.core.mockRejectedValueOnce(new Error("unavailable"));
  begin(starter); await flush();
  expect(document.activeElement).toBe(starter);
  begin(file); starter.focus(); await flush();
  expect(document.activeElement).toBe(starter);
});

test("the starter tiles of a row keep their faces level when a neighbour's name takes two lines", () => {
  const css = readFileSync(join(__dirname, "member-creator.css"), "utf8").replace(/\r\n/g, "\n");
  expect(css).toMatch(/\.btn\.template-starter \{ display: flex; flex-direction: column; justify-content: flex-start;/);
});
