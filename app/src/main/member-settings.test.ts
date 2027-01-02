// @vitest-environment happy-dom
import { type Mock, beforeEach, describe, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AppContext, Member, MemberPatch, MembersList } from "./types";

const api = vi.hoisted(() => ({
  core: vi.fn(),
  membersSkillsList: vi.fn(),
  membersSkillsRead: vi.fn(),
  membersSkillsUpdate: vi.fn(),
  membersSkillsImport: vi.fn(),
  membersSkillsDelete: vi.fn(),
  membersCommandsList: vi.fn(),
  membersCommandsSave: vi.fn(),
  membersCommandsDelete: vi.fn(),
  membersToolChoices: vi.fn(),
  membersSetAvatar: vi.fn(),
  membersSetCover: vi.fn(async () => ({})),
  memberFolder: vi.fn(),
  openMemberFolder: vi.fn(),
  avatarPick: vi.fn(),
  desktopStatus: vi.fn(),
  agentAskText: vi.fn(),
}));
vi.mock("./api", () => api);

import { createMemberSettings, type MemberSettings } from "./member-settings";
import { setLocale, t } from "./i18n";
import { describeError } from "./format";
import { stepOpenLayer } from "./dismissals";
import { resetAsks } from "./chat-ask";

const member = (id: number, more: Partial<Member> = {}): Member => ({
  id, name: `成員${id}`, role: "", instructions: "", avatar: "", group_id: null, model: "", tools: null, position: id, created: 0, unread: false, waiting: false, preview: "", last_at: null, ...more,
});
const LIST: MembersList = {
  members: [member(0, { name: "拉斐爾" }), member(3, { name: "日文老師", role: "N2 嚴格版", group_id: 20, instructions: "每天出 10 題\n第二行", personality: "嚴厲但耐心" }), member(4, { name: "行程管家" })],
  groups: [{ id: 20, name: "學習", position: 0, sources: [] }, { id: 21, name: "專案", position: 1, sources: [] }],
};
const SKILLS = [
  { id: 1, member_id: 3, name: "research-summary", description: "整理來源", enabled: true, source: "learned", provenance: "learned", learned_at: "2026-10-29T10:00:00" },
  { id: 2, member_id: -1, name: "shared-skill", description: "", enabled: false, source: "local:C:/x/skill", shared: true },
];
const flush = async (): Promise<void> => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

let current = 3;
let list = LIST;
let host: { update: Mock<(id: number, patch: MemberPatch) => Promise<boolean>>; back: Mock<() => void>; refreshList: Mock<() => void> };
let page: MemberSettings;
const appGo = vi.fn();

async function open(id = 3): Promise<HTMLElement> {
  current = id;
  host = { update: vi.fn(async (_id: number, _patch: MemberPatch) => true), back: vi.fn<() => void>(), refreshList: vi.fn<() => void>() };
  page = createMemberSettings({
    app: { onEvent: vi.fn(), go: appGo } as unknown as AppContext,
    member: () => list.members.find((m) => m.id === current)!,
    list: () => list,
    update: host.update,
    refreshList: host.refreshList,
    back: host.back,
  });
  document.body.append(page.el);
  page.open();
  await flush();
  return page.el;
}
const $ = <T extends HTMLElement = HTMLElement>(selector: string): T => page.el.querySelector<T>(selector)!;
const press = async (selector: string): Promise<void> => { $(selector).click(); await flush(); };
const blur = (field: HTMLElement): void => { field.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); };
const cat = (id: string): Promise<void> => press(`[data-ms="cat"][data-cat="${id}"]`);
const kinds = (): string[] => [...page.el.querySelectorAll<HTMLElement>('.ms-nav [data-ms="cat"]')].map((b) => b.dataset.cat!);
const sections = (): string[] => [...page.el.querySelectorAll<HTMLElement>(".ms-section[data-k]")].map((s) => s.dataset.k!);

test.each([3, 0])("Computer comes first and holds the live computer settings for member %s", async id => {
  await open(id);
  const computer = document.createElement("div");
  computer.innerHTML = '<button type="button" data-computer-choice data-k="computer-choice">This computer</button>';
  const shown = vi.fn();
  page.attachComputerSettings(computer, shown);

  expect(kinds()).toEqual(["computer", "tools", "skills", "soul", "notify"]);
  const tab = $('.ms-nav [data-cat="computer"]');
  expect(tab.textContent).toBe(t("members.panelTab.computer"));
  expect(tab.querySelector("svg.i")).toBeNull();
  expect(tab.getAttribute("aria-current")).toBe("page");
  expect($('.ms-content[data-cat="computer"]').firstElementChild).toBe(computer);
  expect(shown).toHaveBeenCalledTimes(1);

  const button = computer.querySelector("button")!;
  button.focus();
  setLocale("en");
  expect(document.activeElement).toBe(button);
  await cat("tools");
  expect(page.el.contains(computer)).toBe(false);
});

beforeEach(() => {
  resetAsks();
  document.body.innerHTML = "";
  setLocale("zh-TW");
  current = 3;
  list = LIST;
  for (const fn of Object.values(api)) fn.mockReset();
  api.membersSkillsList.mockResolvedValue({ skills: SKILLS });
  api.membersSkillsRead.mockResolvedValue({ skill: { ...SKILLS[0], revision: "h1" }, text: "---\nname: research-summary\n---\n整理來源。" });
  api.membersSkillsUpdate.mockResolvedValue({});
  api.membersSkillsImport.mockResolvedValue({ skill: SKILLS[0] });
  api.membersSkillsDelete.mockResolvedValue({});
  api.membersCommandsList.mockResolvedValue({ commands: [{ id: 5, name: "weekly", description: "每週整理", template: "整理本週：{input}" }] });
  api.membersCommandsSave.mockResolvedValue({});
  api.membersCommandsDelete.mockResolvedValue({});
  api.membersToolChoices.mockResolvedValue({ tools: ["read_file"], connections: [{ id: "gmail", name: "Gmail", enabled: true }, { id: "notion", name: "Notion", enabled: true }, { id: "slack", name: "Slack", enabled: false }] });
  api.core.mockResolvedValue({});
  api.memberFolder.mockResolvedValue({ path: "C:\\Raphael\\members\\3" });
  api.openMemberFolder.mockResolvedValue(undefined);
});

describe("the page of a member", () => {
  test("a cover, the face across its edge, the name and the role in place, then the kinds in a row and one kind shown", async () => {
    await open();
    expect(page.isOpen()).toBe(true);
    expect($(".ms-cover").dataset.pattern).toBe("dots");
    expect($('.ms-cover > [data-ms="cover"]').classList.contains("icon")).toBe(true);
    expect(page.el.style.getPropertyValue("--ms-tint")).not.toBe("");
    expect(page.el.getAttribute("aria-label")).toBe(t("computer.settings"));
    const face = $(".ms-id > .mb-face-edit");
    expect(face.dataset.ms).toBe("avatar");
    expect(face.querySelector('.mb-face-pencil[aria-hidden="true"] svg.i')).not.toBeNull();
    expect($<HTMLInputElement>("#ms-name").value).toBe("日文老師");
    expect($<HTMLInputElement>("#ms-role").value).toBe("N2 嚴格版");
    expect(kinds()).toEqual(["computer", "tools", "skills", "soul", "notify"]);
    expect($('[data-cat="computer"]').getAttribute("aria-current")).toBe("page");
    await cat("soul");
    expect(sections()).toEqual(["ms-personality", "ms-instructions"]);
    for (const section of page.el.querySelectorAll(".ms-section[data-k]")) expect(section.querySelector(":scope > .ms-head > h2")!.textContent!.length, section.getAttribute("data-k")!).toBeGreaterThan(0);
    expect(page.el.querySelector('[data-cat="routines"], [data-cat="messaging"], .member-msg, [data-cat="model"], [data-cat="voice"], [data-cat="general"], [data-slot="model"]')).toBeNull();
  });

  test("member settings never show or open the member's own folder", async () => {
    await open(3);
    expect(page.el.querySelector('[data-k="ms-folder"], [data-ms="folder-open"]')).toBeNull();
    expect(page.el.textContent).not.toContain("C:\\Raphael\\members\\3");
    expect(api.memberFolder).not.toHaveBeenCalled();
  });

  test("Raphael has the same kinds as every member: its name and role are fixed, its words are the owner's to write", async () => {
    await open(0);
    expect(page.el.querySelector("#ms-role, #ms-name")).toBeNull();
    expect($(".ms-name").textContent).toBe("拉斐爾");
    expect(page.el.style.getPropertyValue("--ms-tint")).toBe("var(--raphael-color)");
    expect(host.update).not.toHaveBeenCalled();
    expect(kinds()).toEqual(["computer", "tools", "skills", "soul", "notify"]);
    expect(api.membersToolChoices).toHaveBeenCalled();
    expect(api.membersSkillsList).toHaveBeenCalledWith(0);
    expect(api.membersCommandsList).toHaveBeenCalledWith(0);
    await cat("soul");
    await press('[data-ms="edit"][data-field="personality"]');
    const box = $<HTMLTextAreaElement>("#ms-personality");
    box.value = "沉著";
    blur(box); await flush();
    expect(host.update).toHaveBeenCalledWith(0, { personality: "沉著", expected: { personality: "" } });
    await cat("notify");
    await press('[data-ms="notify"]');
    expect(host.update).toHaveBeenLastCalledWith(0, { notify: true });
  });

  test("it holds no word-button where an icon says it, in any kind: edits are pencils, adds are pluses", async () => {
    await open();
    for (const kind of kinds()) {
      await cat(kind);
      for (const button of page.el.querySelectorAll<HTMLElement>(".ms-section button.btn")) {
        if (button.matches(".icon, .ms-open")) continue;
        throw new Error(`a text button in ${kind}: ${button.textContent}`);
      }
      expect([...page.el.querySelectorAll<HTMLElement>("button")].some(button => /^(編輯|Edit)$/.test(button.textContent ?? ""))).toBe(false);
      expect(page.el.textContent).not.toContain("從側欄隱藏");
    }
    await cat("soul");
    expect([...page.el.querySelectorAll<HTMLElement>('[data-ms="edit"]')].every(button => button.querySelector("svg.i") !== null)).toBe(true);
    await cat("skills");
    expect($('[data-ms="skill-add"]').classList.contains("icon")).toBe(true);
    expect($('[data-ms="command-add"]').classList.contains("icon")).toBe(true);
  });

  test("the cover's round button offers its patterns and a picture from this PC, and a pattern or no cover is one update", async () => {
    await open();
    await press('[data-ms="cover"]');
    const swatches = [...document.querySelectorAll<HTMLElement>("#app-popover .ms-swatch")];
    expect(swatches.map((swatch) => swatch.dataset.cover)).toEqual(["dots", "grid", "lines", "glow", "plain"]);
    expect(swatches[0]!.getAttribute("aria-checked")).toBe("true");
    expect(swatches.every((swatch) => (swatch.getAttribute("aria-label") ?? "").length > 0)).toBe(true);
    expect(document.querySelector('#app-popover [data-cover-act="upload"]')).not.toBeNull();
    expect(document.querySelector('#app-popover [data-cover-act="remove"]')).toBeNull();
    swatches[1]!.click();
    expect(host.update).toHaveBeenCalledWith(3, { cover: "pattern:grid" });
    list = { ...LIST, members: LIST.members.map(m => m.id === 3 ? { ...m, cover: { kind: "image" as const, url: "data:image/png;base64,AAAA" } } : m) };
    page.draw();
    expect($(".ms-cover").dataset.pattern).toBe("image");
    expect($<HTMLImageElement>(".ms-cover > img.ms-cover-img").getAttribute("src")).toBe("data:image/png;base64,AAAA");
    await press('[data-ms="cover"]');
    document.querySelector<HTMLElement>('#app-popover [data-cover-act="remove"]')!.click();
    expect(host.update).toHaveBeenLastCalledWith(3, { cover: null });
  });

  test("a cover picture is shown where the owner put it, and 調整位置 moves it with 取消 and 儲存位置", async () => {
    list = { ...LIST, members: LIST.members.map(m => m.id === 3 ? { ...m, cover: { kind: "image" as const, url: "data:image/png;base64,AAAA", position: 30 } } : m) };
    await open();
    expect($<HTMLImageElement>(".ms-cover-img").style.objectPosition).toBe("50% 30%");
    await press('[data-ms="cover"]');
    document.querySelector<HTMLElement>('#app-popover [data-cover-act="reposition"]')!.click();
    await flush();
    expect($(".ms-cover").hasAttribute("data-repositioning")).toBe(true);
    expect(page.el.querySelector('[data-ms="cover"]')).toBeNull();
    expect($('[data-ms="cover-save"]').textContent).toBe(t("memberSettings.savePosition"));
    await press('[data-ms="cover-save"]');
    expect(host.update).not.toHaveBeenCalled();
    expect($(".ms-cover").hasAttribute("data-repositioning")).toBe(false);
    await press('[data-ms="cover"]');
    document.querySelector<HTMLElement>('#app-popover [data-cover-act="reposition"]')!.click();
    await flush();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flush();
    expect($(".ms-cover").hasAttribute("data-repositioning")).toBe(false);
    expect(host.back).not.toHaveBeenCalled();
    expect($<HTMLImageElement>(".ms-cover-img").style.objectPosition).toBe("50% 30%");
  });

  test("a cover picture from this PC is placed before it is kept: 取消 sends nothing and leaves the old cover, 儲存位置 sends the picture and its place", async () => {
    list = LIST;
    await open();
    const choose = async (): Promise<void> => {
      await press('[data-ms="cover"]');
      document.querySelector<HTMLElement>('#app-popover [data-cover-act="upload"]')!.click();
      vi.spyOn(HTMLImageElement.prototype, "decode").mockImplementationOnce(async function (this: HTMLImageElement) {
        Object.defineProperties(this, {naturalWidth: {value: 320}, naturalHeight: {value: 240}});
      });
      const picker = document.querySelector<HTMLInputElement>("input.mb-picker")!;
      Object.defineProperty(picker, "files", { value: [new File([new Uint8Array([137, 80, 78, 71])], "sea.png", { type: "image/png" })], configurable: true });
      picker.dispatchEvent(new Event("change"));
      await flush();
    };
    await choose();
    expect(api.membersSetCover).not.toHaveBeenCalled();
    expect($(".ms-cover").hasAttribute("data-repositioning")).toBe(true);
    expect($<HTMLImageElement>(".ms-cover-img").getAttribute("src")).toBe("data:image/png;base64,iVBORw==");
    expect(document.activeElement).toBe($('[data-ms="cover-save"]'));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flush();
    expect($(".ms-cover").hasAttribute("data-repositioning")).toBe(false);
    expect(page.el.querySelector(".ms-cover-img")).toBeNull();
    await choose();
    await press('[data-ms="cover-cancel"]');
    expect(api.membersSetCover).not.toHaveBeenCalled();
    expect(page.el.querySelector(".ms-cover-img")).toBeNull();
    expect($(".ms-cover").dataset.pattern).toBe("dots");
    expect(host.back).not.toHaveBeenCalled();
    await choose();
    const refusal = new Error("Picture refused");
    api.membersSetCover.mockRejectedValueOnce(refusal);
    await press('[data-ms="cover-save"]');
    expect(document.body.textContent).toContain(describeError(refusal));
    expect(host.update).not.toHaveBeenCalled();
    await press('[data-ms="cover-save"]');
    expect(api.membersSetCover).toHaveBeenCalledTimes(2);
    expect(api.membersSetCover).toHaveBeenCalledWith(3, { name: "sea.png", mime: "image/png", data: "iVBORw==" });
    expect(host.update).toHaveBeenCalledWith(3, { cover_position: 50 }, undefined, t("memberSettings.positionNotSaved"));
    expect($(".ms-cover").hasAttribute("data-repositioning")).toBe(false);
  });

  test("a new cover picture whose place cannot be saved ends the placing with the picture the core has and says so", async () => {
    list = LIST;
    await open();
    await press('[data-ms="cover"]');
    document.querySelector<HTMLElement>('#app-popover [data-cover-act="upload"]')!.click();
    vi.spyOn(HTMLImageElement.prototype, "decode").mockImplementationOnce(async function (this: HTMLImageElement) {
      Object.defineProperties(this, {naturalWidth: {value: 320}, naturalHeight: {value: 240}});
    });
    const picker = document.querySelector<HTMLInputElement>("input.mb-picker")!;
    Object.defineProperty(picker, "files", { value: [new File([new Uint8Array([137, 80, 78, 71])], "sea.png", { type: "image/png" })], configurable: true });
    picker.dispatchEvent(new Event("change"));
    await flush();
    host.update.mockImplementationOnce(async () => {
      list = { ...LIST, members: LIST.members.map(m => m.id === 3 ? { ...m, cover: { kind: "image" as const, url: "data:image/png;base64,iVBORw==" } } : m) };
      return false;
    });
    await press('[data-ms="cover-save"]');
    expect(api.membersSetCover).toHaveBeenCalledTimes(1);
    expect(host.update).toHaveBeenCalledWith(3, { cover_position: 50 }, undefined, t("memberSettings.positionNotSaved"));
    expect($(".ms-cover").hasAttribute("data-repositioning")).toBe(false);
    expect(page.el.querySelector('[data-ms="cover-cancel"]')).toBeNull();
    expect($<HTMLImageElement>(".ms-cover-img").getAttribute("src")).toBe("data:image/png;base64,iVBORw==");
  });

  test("personality and instructions are one kind of row, whole: a press opens a field in place, as tall as its words, and leaving it saves", async () => {
    await open();
    await cat("soul");
    expect($('[data-ms="edit"][data-field="personality"]').textContent).toContain("嚴厲但耐心");
    const instructions = $('[data-ms="edit"][data-field="instructions"]');
    expect(instructions.querySelector(".ms-label")!.textContent).toBe("每天出 10 題\n第二行");
    expect(page.el.querySelectorAll('.slist > .row.row-open.ms-value[data-ms="edit"]')).toHaveLength(2);
    expect(page.el.querySelector("textarea")).toBeNull();
    await press('[data-ms="edit"][data-field="personality"]');
    const box = $<HTMLTextAreaElement>("#ms-personality");
    expect(box.maxLength).toBe(2000);
    expect(document.activeElement).toBe(box);
    expect([box.selectionStart, box.selectionEnd]).toEqual([box.value.length, box.value.length]);
    expect(box.getAttribute("rows")).toBe("1");
    expect(box.closest(".ms-list")).not.toBeNull();
    box.value = "  親切。\n直接稱呼你。  ";
    blur(box); await flush();
    expect(host.update).toHaveBeenCalledWith(3, { personality: "親切。\n直接稱呼你。", expected: { personality: "嚴厲但耐心" } });
    expect(page.el.querySelector("#ms-personality")).toBeNull();
    host.update.mockClear();
    await press('[data-ms="edit"][data-field="instructions"]');
    blur($("#ms-instructions")); await flush();
    expect(host.update).not.toHaveBeenCalled();
    await press('[data-ms="edit"][data-field="instructions"]');
    $<HTMLTextAreaElement>("#ms-instructions").value = "每天出 20 題";
    blur($("#ms-instructions")); await flush();
    expect(host.update).toHaveBeenCalledWith(3, { instructions: "每天出 20 題", expected: { instructions: "每天出 10 題\n第二行" } });
  });

  test("the row keeps its frame while editing and the placeholder starts after the caret", async () => {
    const style = document.createElement("style");
    style.textContent = ["styles.css", "members.css", "member-settings.css"]
      .map(file => readFileSync(join(__dirname, file), "utf8").replace(/@import[^;]+;/g, "")).join("\n");
    document.body.append(style);
    for (const id of [3, 4]) {
      await open(id);
      await cat("soul");
      for (const field of ["personality", "instructions"] as const) {
        const button = $(`[data-ms="edit"][data-field="${field}"]`);
        const card = button.parentElement!;
        const edge = getComputedStyle(card).borderTopWidth;
        expect(edge).toBe("0.5px");
        document.documentElement.setAttribute("data-keys", "");
        await press(`[data-ms="edit"][data-field="${field}"]`);
        const box = $<HTMLTextAreaElement>(`#ms-${field}`);
        expect(document.activeElement).toBe(box);
        expect(box.parentElement).toBe(card);
        expect(getComputedStyle(card).borderTopWidth).toBe(edge);
        expect.soft(getComputedStyle(box).borderTopWidth, field).toBe("0px");
        expect.soft(getComputedStyle(card).outlineStyle, field).toBe("solid");
        expect.soft(getComputedStyle(card).outlineOffset, field).toBe("-2px");
        document.documentElement.removeAttribute("data-keys");
        const end = (list.members.find(m => m.id === id)![field] ?? "").length;
        expect([box.selectionStart, box.selectionEnd]).toEqual([end, end]);
        blur(box); await flush();
      }
      page.el.remove();
    }
    expect(style.textContent).not.toContain(".ms-field::placeholder");
  });

  test("a save names the words the typing began from, until they are saved or put back", async () => {
    await open();
    await cat("soul");
    const write = (value: string): void => {
      const box = $<HTMLTextAreaElement>("#ms-instructions");
      box.value = value; box.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const arrive = (instructions: string): void => {
      list = { ...list, members: list.members.map(item => item.id === 3 ? { ...item, instructions } : item) };
      page.draw();
    };
    const first = LIST.members[1]!.instructions;
    await press('[data-ms="edit"][data-field="instructions"]');
    write("mine");
    arrive("theirs");
    write("mine, longer");
    host.update.mockResolvedValueOnce(false);
    blur($("#ms-instructions")); await flush();
    expect(host.update).toHaveBeenLastCalledWith(3, { instructions: "mine, longer", expected: { instructions: first } });
    blur($("#ms-instructions")); await flush();
    expect(host.update).toHaveBeenLastCalledWith(3, { instructions: "mine, longer", expected: { instructions: first } });
    expect(host.update).toHaveBeenCalledTimes(2);

    await press('[data-ms="edit"][data-field="instructions"]');
    arrive("newest");
    expect($<HTMLTextAreaElement>("#ms-instructions").value).toBe("newest");
    write("newest and mine");
    blur($("#ms-instructions")); await flush();
    expect(host.update).toHaveBeenLastCalledWith(3, { instructions: "newest and mine", expected: { instructions: "newest" } });

    await press('[data-ms="edit"][data-field="instructions"]');
    write("typed");
    arrive("after");
    $("#ms-instructions").focus();
    $("#ms-instructions").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); await flush();
    expect(host.update).toHaveBeenCalledTimes(3);
    expect($('[data-ms="edit"][data-field="instructions"] .ms-label').textContent).toBe("after");
  });

  test("saving shows the words with the page's spinner for the pencil until the core answers, and says nothing when it has, as the name and the role beside it do", async () => {
    await open();
    await cat("soul");
    let answer!: (saved: boolean) => void;
    host.update.mockImplementationOnce(() => new Promise<boolean>(resolve => { answer = resolve; }));
    await press('[data-ms="edit"][data-field="instructions"]');
    $<HTMLTextAreaElement>("#ms-instructions").value = "每天出 20 題";
    blur($("#ms-instructions")); await flush();
    const row = $('[data-ms="edit"][data-field="instructions"]');
    expect(row.getAttribute("aria-busy")).toBe("true");
    expect(row.querySelector(".ms-label")!.textContent).toBe("每天出 20 題");
    expect(row.querySelector(".spin")).not.toBeNull();
    expect(row.querySelector("svg.i")).toBeNull();
    await press('[data-ms="edit"][data-field="instructions"]');
    expect(page.el.querySelector("#ms-instructions")).toBeNull();
    expect(document.querySelector(".toast")).toBeNull();
    answer(true); await flush();
    expect(document.querySelector(".toast")).toBeNull();
    expect($('[data-ms="edit"][data-field="instructions"]').querySelector("svg.i")).not.toBeNull();
    expect(page.el.querySelector(".spin")).toBeNull();
    host.update.mockResolvedValueOnce(false);
    await press('[data-ms="edit"][data-field="personality"]');
    $<HTMLTextAreaElement>("#ms-personality").value = "輕鬆";
    blur($("#ms-personality")); await flush();
    expect(document.querySelector(".toast")).toBeNull();
    expect($<HTMLTextAreaElement>("#ms-personality").value).toBe("輕鬆");
    page.close(); page.open("soul"); await flush();
    expect($<HTMLTextAreaElement>("#ms-personality").value).toBe("輕鬆");
    $("#ms-personality").focus();
    $("#ms-personality").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); await flush();
    expect($('[data-ms="edit"][data-field="personality"] .ms-label')!.textContent).toBe("嚴厲但耐心");
  });

  test("Enter saves a value of one line, Ctrl+Enter saves any value, and Shift+Enter or Enter in several lines writes a new line", async () => {
    await open();
    await cat("soul");
    const press_ = (target: HTMLElement, init: KeyboardEventInit): KeyboardEvent => {
      const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init });
      target.dispatchEvent(event);
      return event;
    };
    await press('[data-ms="edit"][data-field="personality"]');
    let box = $<HTMLTextAreaElement>("#ms-personality");
    box.value = "沉著";
    expect(press_(box, {}).defaultPrevented).toBe(true);
    expect(document.activeElement).not.toBe(box);
    await flush();
    expect(host.update).toHaveBeenCalledWith(3, { personality: "沉著", expected: { personality: "嚴厲但耐心" } });
    await press('[data-ms="edit"][data-field="personality"]');
    box = $<HTMLTextAreaElement>("#ms-personality");
    box.value = "沉著";
    expect(press_(box, { shiftKey: true }).defaultPrevented).toBe(false);
    expect(press_(box, { isComposing: true }).defaultPrevented).toBe(false);
    box.value = "沉著\n直接";
    expect(press_(box, {}).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(box);
    expect(press_(box, { ctrlKey: true }).defaultPrevented).toBe(true);
    await flush();
    expect(host.update).toHaveBeenCalledWith(3, { personality: "沉著\n直接", expected: { personality: "嚴厲但耐心" } });
  });

  test("an empty long field is one quiet line of what could stand there, with no box, stored text is escaped, and Escape in the field puts the old text back", async () => {
    list = { ...LIST, members: LIST.members.map(m => m.id === 3 ? { ...m, personality: "", instructions: "</textarea><script>x()</script>" } : m) };
    await open();
    await cat("soul");
    const quiet = $('[data-ms="edit"][data-field="personality"] .ms-label');
    expect(quiet.textContent).toBe(t("members.personalityHint"));
    expect(quiet.classList.contains("is-empty")).toBe(true);
    expect($('[data-ms="edit"][data-field="personality"]').querySelector("svg.i")).not.toBeNull();
    expect(page.el.querySelector("textarea")).toBeNull();
    await press('[data-ms="edit"][data-field="personality"]');
    expect($<HTMLTextAreaElement>("#ms-personality").placeholder).toBe(t("members.personalityHint"));
    expect($<HTMLTextAreaElement>("#ms-personality").value).toBe("");
    $("#ms-personality").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flush();
    expect(page.el.querySelector("textarea")).toBeNull();
    expect(page.el.querySelector("script")).toBeNull();
    await press('[data-ms="edit"][data-field="instructions"]');
    const box = $<HTMLTextAreaElement>("#ms-instructions");
    expect(box.value).toBe("</textarea><script>x()</script>");
    box.value = "changed";
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(box.value).toBe("</textarea><script>x()</script>");
    expect(host.back).not.toHaveBeenCalled();
  });

  test("the name saves on blur; a blank or a taken one goes back; the role saves too", async () => {
    await open();
    const name = $<HTMLInputElement>("#ms-name");
    name.value = "老師";
    blur(name); await flush();
    expect(host.update).toHaveBeenCalledWith(3, { name: "老師" });
    host.update.mockClear();
    name.value = "行程管家"; blur(name); await flush();
    name.value = " "; blur(name); await flush();
    expect(host.update).not.toHaveBeenCalled();
    expect(name.value).toBe("日文老師");
    const role = $<HTMLInputElement>("#ms-role");
    role.value = "N1 寬鬆版"; blur(role); await flush();
    expect(host.update).toHaveBeenCalledWith(3, { role: "N1 寬鬆版" });
  });

  test("a focused name keeps its draft and caret while the remote role updates", async () => {
    await open();
    const name = $<HTMLInputElement>("#ms-name");
    name.focus(); name.value = "Draft name"; name.setSelectionRange(2, 4);
    list = { ...LIST, members: LIST.members.map(m => m.id === 3 ? { ...m, role: "New remote role" } : m) };
    page.draw();
    expect($<HTMLInputElement>("#ms-role").value).toBe("New remote role");
    expect(document.activeElement).toBe(name);
    expect(name.value).toBe("Draft name");
    expect(name.selectionStart).toBe(2);
  });

  test("the draft switch precedes the final connectors card and writes draft_first for every member", async () => {
    await open();
    await cat("tools");
    expect(sections()).toEqual(["ms-draft", "ms-tools"]);
    const tools = $('[data-k="ms-tools"]');
    expect(tools.nextElementSibling).toBeNull();
    expect(tools.querySelectorAll('[data-ms="tool"]')).toHaveLength(2);
    const draft = $('[data-k="ms-draft"] [data-ms="draft"]');
    expect(draft.getAttribute("aria-checked")).toBe("true");
    draft.click();
    expect(host.update).toHaveBeenLastCalledWith(3, { draft_first: false });
    page.close();
    await open(0);
    await cat("tools");
    await press('[data-ms="draft"]');
    expect(host.update).toHaveBeenCalledWith(0, { draft_first: false });
  });
});

describe("no memory", () => {
  test("the page draws no memory in any kind, for a member or for Raphael, and reads none", async () => {
    for (const id of [3, 0]) {
      await open(id);
      for (const kind of kinds()) {
        await cat(kind);
        expect(page.el.querySelector('[data-mem-section], [data-mem-space], [data-mem], .mem-entry, .ms-memory, [data-k="ms-memory"]'), `${id} ${kind}`).toBeNull();
        expect(page.el.textContent, `${id} ${kind}`).not.toContain("記憶");
      }
      expect(api.core.mock.calls.map((call) => String(call[0])).filter((method) => method.startsWith("memory."))).toEqual([]);
    }
  });
});

describe("skills and commands", () => {
  test("skills are names with switches; the switch calls the core and a press opens the skill's own view", async () => {
    await open();
    await cat("skills");
    const rows = [...page.el.querySelectorAll<HTMLElement>('[data-k^="ms-skill:"]')];
    expect(rows.map((row) => row.querySelector(".ms-label")!.textContent)).toEqual(["research-summary"]);
    expect(rows.map((row) => row.querySelector('[role="switch"]')!.getAttribute("aria-checked"))).toEqual(["true"]);
    expect(rows[0]!.textContent).not.toContain("整理來源");
    await press('[data-ms="skill-toggle"][data-id="1"]');
    expect(api.membersSkillsUpdate).toHaveBeenCalledWith(3, 1, false);
    await press('[data-ms="skill-open"][data-id="1"]');
    expect(api.membersSkillsRead).toHaveBeenCalledWith(3, 1);
    expect(page.el.dataset.view).toBe("skill");
    const text = $<HTMLTextAreaElement>("#ms-skill-text");
    expect(text.value).toContain("整理來源。");
    expect($(".ms-meta").textContent).toContain("整理來源");
    text.value = "---\nname: research-summary\n---\n改過。";
    text.dispatchEvent(new Event("input", { bubbles: true }));
    await press('[data-ms="skill-save"]');
    expect(api.core).toHaveBeenCalledWith("members.skills.update", { member_id: 3, id: 1, text: "---\nname: research-summary\n---\n改過。", expected_hash: "h1" });
    expect(page.el.dataset.view).toBe("main");
  });

  test("Team skills are read-only here with a link to Settings; deleting a private skill asks in the red dialog", async () => {
    api.membersSkillsList.mockResolvedValue({ skills: SKILLS, library: [{ key: "pack:2", name: "研究工具", skills: 2 }, { key: "skill:3", name: "會議紀錄", skills: 1 }] });
    await open();
    await cat("skills");
    const library = $('[data-k="ms-library"]');
    expect(library.querySelector(".ms-head h2")?.textContent).toBe("來自團隊技能");
    expect(library.querySelector('[data-ms="open-library"]')?.textContent).toBe("開啟團隊技能");
    expect([...library.querySelectorAll(".ms-lib-row .ms-label")].map((row) => row.textContent)).toEqual(["研究工具", "會議紀錄"]);
    expect([...library.querySelectorAll(".ms-lib-count")].map((row) => row.textContent)).toEqual(["2 個技能"]);
    expect(library.querySelector('.ms-list [role="switch"], [data-ms="skill-open"]')).toBeNull();
    expect(page.el.querySelector('[data-ms="skill-open"][data-id="2"]')).toBeNull();
    await press('[data-ms="open-library"]');
    expect(appGo).toHaveBeenCalledWith("settings", "skills");
    await press('[data-ms="skill-open"][data-id="1"]');
    expect(page.el.querySelector('[data-ms="skill-more"], [aria-haspopup="menu"][data-ms$="-more"]')).toBeNull();
    expect(page.el.querySelector('[data-ms="skill-delete"]')?.getAttribute("aria-label")).toBe("刪除");
    await press('[data-ms="skill-delete"]');
    expect(document.getElementById("app-popover")).toBeNull();
    expect(document.querySelector(".mb-delete h2")?.textContent).toBe(`刪除「${SKILLS[0].name}」？`);
    expect(document.querySelector('.mb-delete [data-dlg="delete"]')?.textContent).toBe("刪除");
    expect(document.querySelector('.mb-confirm.mb-delete:not(.mb-ask) [data-dlg="delete"]'), "the red delete of Team skills, rules and saved entries").not.toBeNull();
    expect(api.membersSkillsDelete).not.toHaveBeenCalled();
    document.querySelector<HTMLElement>('.mb-delete [data-dlg="cancel"]')!.click(); await flush();
    expect(api.membersSkillsDelete).not.toHaveBeenCalled();
    await press('[data-ms="skill-delete"]');
    document.querySelector<HTMLElement>('.mb-delete [data-dlg="delete"]')!.click(); await flush();
    expect(api.membersSkillsDelete).toHaveBeenCalledWith(3, 1);
  });

  test("the skills list offers no way to restore a change, even when the core still answers an undo revision", async () => {
    api.membersSkillsList.mockResolvedValue({ skills: SKILLS, undo: "undo-1" } as never);
    await open();
    await cat("skills");
    expect($("[data-k='ms-skills']").textContent).toContain(SKILLS[0].name);
    expect(page.el.querySelector('[data-ms="skill-undo"]')).toBeNull();
    expect(page.el.textContent).not.toContain("復原上次變更");
  });

  test("a skill is added from a link under the plus, and an empty list says so in one line", async () => {
    api.membersSkillsList.mockResolvedValue({ skills: [] });
    await open();
    await cat("skills");
    expect($("[data-k='ms-skills'] .ms-empty").textContent).toBe(t("members.profile.noSkills"));
    await press('[data-ms="skill-add"]');
    const source = $<HTMLInputElement>("#ms-skill-source");
    expect(document.activeElement).toBe(source);
    source.value = "https://github.com/example/skills";
    source.dispatchEvent(new Event("input", { bubbles: true }));
    await press('[data-ms="skill-import"]');
    expect(api.membersSkillsImport).toHaveBeenCalledWith(3, "https://github.com/example/skills");
  });

  test("deleting a command names the saved command, not an unsaved new name in its field", async () => {
    await open();
    await cat("skills");
    await press('[data-ms="command-open"]');
    const name = $<HTMLInputElement>("#ms-command-name");
    name.value = "daily";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    await press('[data-ms="command-delete"]');
    const dialog = document.querySelector<HTMLElement>(".mb-confirm.mb-delete")!;
    expect(dialog.textContent).toContain("weekly");
    expect(dialog.textContent).not.toContain("daily");
    dialog.querySelector<HTMLElement>('[data-dlg="delete"]')!.click(); await flush();
    expect(api.membersCommandsDelete).toHaveBeenCalledWith(3, 5);
  });

  test("a command opens its own view; a new one needs a name and {input}", async () => {
    await open();
    await cat("skills");
    expect($('[data-ms="command-open"]').textContent).toContain("/weekly");
    await press('[data-ms="command-open"]');
    expect(page.el.dataset.view).toBe("command");
    expect($<HTMLInputElement>("#ms-command-name").value).toBe("weekly");
    await press('[data-ms="command-delete"]');
    expect(document.querySelector('.mb-confirm.mb-delete:not(.mb-ask) [data-dlg="delete"]'), "the red delete of Team skills, rules and saved entries").not.toBeNull();
    document.querySelector<HTMLElement>('.mb-delete [data-dlg="cancel"]')!.click(); await flush();
    expect(api.membersCommandsDelete).not.toHaveBeenCalled();
    await press('[data-ms="back"]');
    await press('[data-ms="command-add"]');
    const field = (id: string, value: string): void => { const el = $<HTMLInputElement>(id); el.value = value; el.dispatchEvent(new Event("input", { bubbles: true })); };
    field("#ms-command-name", "Daily");
    field("#ms-command-template", "no placeholder");
    await press('[data-ms="command-save"]');
    expect(api.membersCommandsSave).not.toHaveBeenCalled();
    field("#ms-command-template", "每日：{input}");
    field("#ms-command-description", "每天");
    await press('[data-ms="command-save"]');
    expect(api.membersCommandsSave).toHaveBeenCalledWith(3, { name: "daily", description: "每天", template: "每日：{input}" });
    expect(page.el.dataset.view).toBe("main");
  });
});

describe("tools and notifications", () => {
  test("the apps that are on are rows with their own mark and a switch, and turning one off from 「all」 lists the rest", async () => {
    await open();
    await cat("tools");
    expect([...page.el.querySelectorAll<HTMLElement>('[data-ms="tool"]')].map((s) => [s.dataset.id, s.getAttribute("aria-checked")])).toEqual([["gmail", "true"], ["notion", "true"]]);
    for (const row of page.el.querySelectorAll<HTMLElement>(".ms-row.ms-app")) expect(row.firstElementChild!.classList.contains("mono"), row.textContent!).toBe(true);
    await press('[data-ms="tool"][data-id="gmail"]');
    expect(host.update).toHaveBeenCalledWith(3, { tools: ["read_file", "notion"] });
  });

  test("an app we draw no mark for shows the catalogue's picture of it, the one source every place draws from", async () => {
    const logo = "https://logos.composio.dev/api/outlook";
    api.membersToolChoices.mockResolvedValue({ tools: [], connections: [{ id: "composio:outlook", name: "Outlook", enabled: true, logo }] });
    await open();
    await cat("tools");
    const row = page.el.querySelector<HTMLElement>('.ms-row.ms-app[data-k="ms-app:composio:outlook"]')!;
    expect(row.querySelector<HTMLImageElement>(".mono.logo-art img.logo")!.getAttribute("src")).toBe(logo);
    expect(row.querySelector("svg.i")).toBeNull();
  });

  test("a member limited to some apps shows only those on, and all on again is the default (null)", async () => {
    list = { ...LIST, members: LIST.members.map(m => m.id === 3 ? { ...m, tools: ["read_file", "notion"] } : m) };
    await open();
    await cat("tools");
    expect([...page.el.querySelectorAll<HTMLElement>('[data-ms="tool"]')].map((s) => s.getAttribute("aria-checked"))).toEqual(["false", "true"]);
    await press('[data-ms="tool"][data-id="gmail"]');
    expect(host.update).toHaveBeenCalledWith(3, { tools: null });
  });

  test("no connected app is one quiet line", async () => {
    api.membersToolChoices.mockResolvedValue({ tools: [], connections: [] });
    await open();
    await cat("tools");
    expect($("[data-k='ms-tools'] .ms-empty").textContent).toBe(t("memberSettings.noTools"));
  });

  test("notifications are one switch, and no member has a voice to choose", async () => {
    await open();
    await cat("notify");
    expect(sections()).toEqual(["ms-notify"]);
    const row = $("[data-k='ms-notify'] .ms-row");
    expect(row.querySelector(".ms-label")!.textContent).toBe(t("members.profile.notify"));
    expect(row.querySelector('[data-ms="notify"]')!.getAttribute("role")).toBe("switch");
    await press('[data-ms="notify"]');
    expect(host.update).toHaveBeenLastCalledWith(3, { notify: true });
    for (const kind of kinds()) {
      await cat(kind);
      expect(page.el.querySelector('[data-ms="voice"]'), kind).toBeNull();
    }
  });
});

test("the page is one column of 859 px under a 125 px cover: a 26 px name, a row of 28 px pills, and cards as wide as the column whose rows are 56 px", () => {
  const css = readFileSync(join(__dirname, "member-settings.css"), "utf8").replace(/\r\n/g, "\n");
  const rule = (selector: string): string => css.split("\n").find((line) => line.startsWith(`${selector} {`)) ?? "";
  expect(readFileSync(join(__dirname, "agent.css"), "utf8")).toMatch(/--pa-page-w: 859px;\s+--pa-page-name: 26px;/);
  expect(rule(".ms-body")).toContain("max-width: calc(var(--pa-page-w) + 2 * var(--sp-5)); margin-inline: auto; padding: 0 var(--sp-5) var(--sp-6);");
  expect(css).toMatch(/\.ms-cover \{[^}]*position: relative; height: 125px;/);
  expect(rule(".ms-name")).toContain("font-size: var(--pa-page-name); font-weight: var(--weight-regular); line-height: 32px;");
  expect(rule(".ms-nav")).toContain("flex-wrap: wrap; gap: 2px;");
  expect(rule(".ms-nav > .nav")).toContain("min-height: var(--h-tab); padding: 0 var(--sp-3); border-radius: var(--r-pill); font-size: var(--fs-sm);");
  expect(rule(".ms-layout")).toContain("gap: calc(var(--sp-5) + var(--sp-1));");
  expect(rule(".ms-pane .slist")).toBe(".ms-pane .slist { max-width: none; }");
  expect(rule(".ms-list")).toContain("--ms-row: 56px;");
  expect(css).not.toContain("@container");
});

describe("going back", () => {
  test("a scrolled page fades out under the strip that drags the window", async () => {
    await open();
    const scroll = $<HTMLElement>(".ms-scroll"), pane = scroll.parentElement!;
    expect(pane.hasAttribute("data-scrolled")).toBe(false);
    scroll.scrollTop = 40;
    scroll.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(pane.hasAttribute("data-scrolled")).toBe(true));
    const css = readFileSync(join(__dirname, "member-settings.css"), "utf8").replace(/\r\n/g, "\n");
    expect(css).toContain("\n.ms-pane[data-scrolled] > .ms-scroll { mask-image: linear-gradient(to bottom, transparent calc(var(--pa-top) - var(--sp-5)), var(--text) var(--pa-top)); }\n");
  });

  test("the round × at the header's top right and Escape go back to the conversation, in a view the arrow and Escape step out to the page first", async () => {
    await open();
    const close = $('.ms-bar > .close-button[data-ms="close"]');
    expect(close.getAttribute("aria-label")).toBe(t("common.close"));
    expect(close.parentElement!.hasAttribute("data-window-drag")).toBe(true);
    const css = readFileSync(join(__dirname, "member-settings.css"), "utf8");
    expect(css).toContain("align-items: center; box-sizing: border-box; height: var(--pa-top); padding: 0 var(--pa-top-end) 0 max(var(--sp-3), var(--pa-top-start)); }");
    expect(css).toContain('.ms-pane[data-view="main"] .ms-bar { justify-content: flex-end; }');
    expect(css).not.toMatch(/\.ms-bar[^{]*\{[^}]*background/);
    expect(css).toContain('.ms-pane[data-view="main"] .ms-back, .ms-pane:not([data-view="main"]) .ms-close { display: none; }');
    expect(css).not.toMatch(/.ms-bar {[^}]*pointer-events: none/);
    expect(css).toMatch(/\.page-agent > \.ms-pane \{ position: absolute; inset: 0; z-index: 21; display: grid;/);
    expect(css).not.toMatch(/\.page-agent > \.ms-pane \{[^}]*grid-(?:column|row|area)/);
    expect(css).toContain(".page-agent[data-member-settings-open] > :is(.mb-det, .mb-det-scrim) { visibility: hidden; }");
    await press('[data-ms="close"]');
    expect(host.back).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(host.back).toHaveBeenCalledTimes(2);
    await cat("skills");
    await press('[data-ms="command-open"]');
    expect(page.el.dataset.view).toBe("command");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(page.el.dataset.view).toBe("main");
    expect($('[data-cat="skills"]').getAttribute("aria-current")).toBe("page");
    expect(host.back).toHaveBeenCalledTimes(2);
  });

  test("Escape leaves a field with its old text and keeps the page; a shown menu keeps its own Escape", async () => {
    await open();
    const name = $<HTMLInputElement>("#ms-name");
    name.focus(); name.value = "typing";
    name.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(name.value).toBe("日文老師");
    expect(host.back).not.toHaveBeenCalled();
    await press('[data-ms="cover"]');
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(host.back).not.toHaveBeenCalled();
  });

  test("close() hides it at once without a step back, and it opens fresh for the next member", async () => {
    await open();
    await cat("skills");
    page.close();
    expect(page.isOpen()).toBe(false);
    expect(page.el.hidden).toBe(true);
    current = 4;
    page.open(); await flush();
    expect(page.el.dataset.view).toBe("main");
    expect($('[data-cat="computer"]').getAttribute("aria-current")).toBe("page");
    expect($<HTMLInputElement>("#ms-name").value).toBe("行程管家");
    expect(host.back).not.toHaveBeenCalled();
  });

  test("an explicit settings tab wins and an invalid navigation tab opens Computer", async () => {
    await open();
    page.close();
    page.open("tools"); await flush();
    expect($('[data-cat="tools"]').getAttribute("aria-current")).toBe("page");

    page.showNavView("tools/skill:1"); await flush();
    expect(page.el.dataset.view).toBe("skill");
    expect(page.navView()).toBe("tools/skill:1");

    for (const key of ["", "unknown/skill:1"]) {
      page.showNavView("skills");
      page.showNavView(key);
      expect(page.el.dataset.view).toBe("main");
      expect($('[data-cat="computer"]').getAttribute("aria-current")).toBe("page");
    }
  });

  test("a late read for the member left cannot fill the next member's page", async () => {
    let finish!: (value: unknown) => void;
    api.membersSkillsList.mockReturnValueOnce(new Promise((done) => { finish = done; }));
    await open();
    current = 4; page.close(); page.open(); await flush();
    finish({ skills: [{ id: 99, member_id: 3, name: "stale-skill", description: "", enabled: true, source: "owner" }] });
    await flush();
    expect(page.el.textContent).not.toContain("stale-skill");
  });
});

describe("words", () => {
  test("in English the page has no Chinese outside the member's own words", async () => {
    setLocale("en");
    list = { groups: [{ id: 20, name: "Study", position: 0, sources: [] }], members: LIST.members.map(m => m.id === 3 ? { ...m, name: "Teacher", role: "Strict", personality: "", instructions: "" } : m) };
    api.membersSkillsList.mockResolvedValue({ skills: [{ id: 1, member_id: 3, name: "summary", description: "", enabled: true, source: "owner" }] });
    api.membersCommandsList.mockResolvedValue({ commands: [] });
    await open();
    for (const kind of kinds()) {
      await cat(kind);
      expect(page.el.textContent, kind).not.toMatch(/[\u3400-\u9fff]/);
      expect(page.el.innerHTML, kind).not.toMatch(/(?:aria-label|title|placeholder)="[^"]*[\u3400-\u9fff]/);
    }
  });
});

describe("Raphael's page and the chief slime's", () => {
  test("Raphael's name is shown, not edited, with no role, no picture to change and no way to hide, delete or pin it", async () => {
    list = { ...LIST, members: LIST.members.map(m => m.id === 0 ? { ...m, raphael: true, avatar: "" } : m) };
    await open(0);
    expect($(".ms-name").textContent).toBe("拉斐爾");
    expect(page.el.querySelector("#ms-name, #ms-role, .ms-role, [data-ms=\"avatar\"]")).toBeNull();
    expect($(".ms-id .mb-av-slime")).not.toBeNull();
    expect(page.el.querySelector(".ms-id img")).toBeNull();
    expect(kinds()).toEqual(["computer", "tools", "skills", "soul", "notify"]);
    await cat("soul");
    expect(sections()).toEqual(["ms-personality", "ms-instructions"]);
  });

  test("the chief's page is a normal slime's: its name, role and picture change, and nothing marks it but its label elsewhere", async () => {
    list = { ...LIST, members: LIST.members.map(m => m.id === 3 ? { ...m, chief: true } : m), team_context: { primary_id: 3 } as MembersList["team_context"] };
    await open(3);
    expect($<HTMLInputElement>("#ms-name").value).toBe("日文老師");
    expect($<HTMLInputElement>("#ms-role").value).toBe("N2 嚴格版");
    expect($('[data-ms="avatar"]')).not.toBeNull();
    expect(kinds()).toEqual(["computer", "tools", "skills", "soul", "notify"]);
    list = LIST;
  });
});

test("a cover with no decoded pixels cannot be positioned or saved", async () => {
  await open();
  await press('[data-ms="cover"]');
  document.querySelector<HTMLElement>('#app-popover [data-cover-act="upload"]')!.click();
  const picker = document.querySelector<HTMLInputElement>("input.mb-picker")!;
  Object.defineProperty(picker, "files", { value: [new File(["bad"], "broken.png", { type: "image/png" })], configurable: true });
  picker.dispatchEvent(new Event("change"));
  await flush();
  expect(document.body.textContent).toContain(t("agent.attachUnreadable", {p0: "broken.png"}));
  expect(page.el.querySelector('[data-ms="cover-save"]')).toBeNull();
  expect(api.membersSetCover).not.toHaveBeenCalled();
});

test("a cover follows only its captured pointer and stops on capture loss", async () => {
  list = {...LIST, members: LIST.members.map(m => m.id === 3 ? {...m, cover: {kind: "image" as const, url: "data:image/png;base64,AAAA", position: 30}} : m)};
  await open();
  await press('[data-ms="cover"]');
  document.querySelector<HTMLElement>('#app-popover [data-cover-act="reposition"]')!.click();
  await flush();
  const image = $<HTMLImageElement>(".ms-cover-img");
  Object.defineProperties(image, {naturalWidth: {value: 200}, naturalHeight: {value: 200}});
  $(".ms-cover").getBoundingClientRect = () => ({width: 200, height: 100}) as DOMRect;
  const move = (type: string, pointerId: number, clientY: number) =>
    image.dispatchEvent(new PointerEvent(type, {pointerId, clientY, button: 0, bubbles: true}));
  move("pointerdown", 1, 60);
  move("pointerdown", 2, 40);
  move("pointermove", 2, 20);
  move("pointercancel", 2, 20);
  expect(image.style.objectPosition).toBe("50% 30%");
  move("pointermove", 1, 50);
  expect(image.style.objectPosition).toBe("50% 40%");
  move("lostpointercapture", 1, 50);
  move("pointermove", 1, 0);
  expect(image.style.objectPosition).toBe("50% 40%");
  move("pointerdown", 3, 60);
  move("pointermove", 3, 70);
  move("pointerup", 3, 70);
  expect(image.style.objectPosition).toBe("50% 30%");
  await press('[data-ms="cover-cancel"]');
});

test("a cover waits for its position to save and keeps the moved picture on failure", async () => {
  list = {...LIST, members: LIST.members.map(m => m.id === 3 ? {...m, cover: {kind: "image" as const, url: "data:image/png;base64,AAAA", position: 30}} : m)};
  await open();
  await press('[data-ms="cover"]');
  document.querySelector<HTMLElement>('#app-popover [data-cover-act="reposition"]')!.click();
  await flush();
  const image = $<HTMLImageElement>(".ms-cover-img");
  Object.defineProperties(image, {naturalWidth: {value: 200}, naturalHeight: {value: 200}});
  $(".ms-cover").getBoundingClientRect = () => ({width: 200, height: 100}) as DOMRect;
  const move = (type: string, pointerId: number, clientY: number) =>
    image.dispatchEvent(new PointerEvent(type, {pointerId, clientY, button: 0, bubbles: true}));
  move("pointerdown", 1, 60);
  move("pointermove", 1, 50);
  move("pointerup", 1, 50);
  let finish!: (saved: boolean) => void;
  host.update.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await press('[data-ms="cover-save"]');
  for (const action of ["cover-save", "cover-cancel", "back", "close"]) {
    expect($<HTMLButtonElement>(`[data-ms="${action}"]`).disabled).toBe(true);
  }
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(stepOpenLayer("back")).toBe(true);
  expect(host.back).not.toHaveBeenCalled();
  expect($(".ms-cover").hasAttribute("data-repositioning")).toBe(true);
  expect(host.update).toHaveBeenCalledExactlyOnceWith(3, { cover_position: 40 });
  finish(false);
  await flush();
  expect($(".ms-cover-img").style.objectPosition).toBe("50% 40%");
  expect($<HTMLButtonElement>('[data-ms="cover-cancel"]').disabled).toBe(false);
  await press('[data-ms="cover-save"]');
  expect(host.update).toHaveBeenCalledTimes(2);
  expect(host.update).toHaveBeenLastCalledWith(3, { cover_position: 40 });
  expect($(".ms-cover").hasAttribute("data-repositioning")).toBe(false);
  expect($<HTMLButtonElement>('[data-ms="back"]').disabled).toBe(false);
});
