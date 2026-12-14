// @vitest-environment happy-dom
import { beforeEach, expect, test, vi, type Mock } from "vitest";
import { RECALL } from "./composer-history";
import { mentionRanges } from "./mention-text";
import { bindComposerMentions, bindTeamMentions, mentionTargets } from "./team-mentions";
import type { MembersList } from "./types";
import { closeMenu } from "./ui";

const list = { members: [{ id: 0, name: "拉斐爾" }, { id: 1, name: "小森" }, { id: 2, name: "小晴" }], groups: [{ id: 5, name: "研究組", position: 0 }],
  team_context: { apps: [{ name: "Notion", state: "ready" }] } } as unknown as MembersList;
let input: HTMLTextAreaElement, blurred: Mock<(event: FocusEvent) => void>;
const menu = (): HTMLElement | null => document.querySelector("#app-popover[data-team-mentions]");
const rows = (): string[] => [...document.querySelectorAll<HTMLElement>("#app-popover [data-value]")].map(row => row.dataset.value!);
const compose = (value: string): void => {
  input.value = value; input.setSelectionRange(value.length, value.length);
  input.dispatchEvent(Object.assign(new Event("input", { bubbles: true }), { isComposing: true }));
};

beforeEach(() => {
  closeMenu(); document.body.innerHTML = "";
  input = document.createElement("textarea"); document.body.append(input); input.focus();
  blurred = vi.fn<(event: FocusEvent) => void>(); input.addEventListener("blur", blurred);
});

test("an input method composing the @ keeps the focus while the menu is drawn, and the commit lands once", () => {
  bindTeamMentions(input, () => ({ list }));
  input.dispatchEvent(new Event("compositionstart"));
  compose("@");
  expect(menu()).not.toBeNull();
  expect(blurred).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(input);
  input.dispatchEvent(new Event("compositionend"));
  expect(menu()).not.toBeNull();
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("@");
});

test("a full-width at opens the menu during composition and completes without changing its prefix", () => {
  bindTeamMentions(input, () => ({ list }));
  compose("ask ＠小");
  expect(rows()).toEqual(["小森", "小晴"]);
  expect(blurred).not.toHaveBeenCalled();
  input.dispatchEvent(new Event("compositionend"));
  document.querySelector<HTMLElement>('#app-popover [data-value="小森"]')!.click();
  expect(input.value).toBe("ask ＠小森 ");
  expect(input.selectionStart).toBe(input.value.length);
});

test("a syllable composed after the @ never moves the focus, and the menu narrows to what is committed", () => {
  bindTeamMentions(input, () => ({ list }));
  compose("@");
  expect(rows()).toEqual(expect.arrayContaining(["小森", "小晴", "Notion"]));
  blurred.mockClear();
  compose("@ㄒ");
  expect(blurred).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(input);
  input.value = "@小"; input.setSelectionRange(2, 2);
  input.dispatchEvent(new Event("compositionend"));
  expect(rows()).toEqual(["小森", "小晴"]);
});
test("without an input method the menu follows every keystroke as before", () => {
  bindTeamMentions(input, () => ({ list }));
  input.value = "@"; input.setSelectionRange(1, 1); input.dispatchEvent(new Event("input", { bubbles: true }));
  expect(menu()).not.toBeNull();
  input.value = ""; input.dispatchEvent(new Event("input", { bubbles: true }));
  expect(menu()).toBeNull();
});

test("a typo or swapped letters still find the app or member, the plain matches first", () => {
  const roster = { ...list, team_context: { apps: [{ name: "Gmail", state: "ready" }, { name: "Google Calendar", state: "ready" }, { name: "Notion", state: "ready" }] } } as unknown as MembersList;
  bindTeamMentions(input, () => ({ list: roster }));
  for (const [typed, found] of [["@gamil", "Gmail"], ["@calender", "Google Calendar"], ["@notoin", "Notion"]] as const) {
    input.value = typed; input.setSelectionRange(typed.length, typed.length); input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(rows()[0]).toBe(found);
  }
  input.value = "@no"; input.setSelectionRange(3, 3); input.dispatchEvent(new Event("input", { bubbles: true }));
  expect(rows()).toEqual(["Notion"]);
});

test("an app in the @ menu wears the mark the connected list draws for it: its own logo, never a plug", () => {
  const roster = { ...list, team_context: { apps: [{ id: "composio:outlook", name: "Outlook", state: "ready", logo: "https://logos.composio.dev/api/outlook" }] } } as unknown as MembersList;
  bindTeamMentions(input, () => ({ list: roster }));
  input.value = "@outl"; input.setSelectionRange(5, 5); input.dispatchEvent(new Event("input", { bubbles: true }));
  const row = document.querySelector<HTMLElement>('#app-popover [data-value="Outlook"]')!;
  expect(row.querySelector("img.logo")?.getAttribute("src")).toBe("https://logos.composio.dev/api/outlook");
  expect(row.innerHTML).not.toContain("i-plug");
});

test("a recalled message ending in an @ is not typing: it opens no menu", () => {
  bindTeamMentions(input, () => ({ list }));
  input.value = "ask @小"; input.setSelectionRange(5, 5);
  input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: RECALL }));
  expect(menu()).toBeNull();
  input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
  expect(menu()).not.toBeNull();
});

test("the team is addressed by the names the menu writes and the names the core takes in every language", () => {
  const targets = mentionTargets(list);
  expect(targets.map(target => [target.kind, target.name])).toEqual([["everyone", expect.any(String)], ["member", "小森"], ["member", "小晴"], ["member", "拉斐爾"], ["group", "研究組"], ["app", "Notion"]]);
  const named = (text: string, among = targets): string[] => mentionRanges(text, among).map(range => range.target.name);
  expect(named("@Raphael @拉斐爾 @ラファエル")).toEqual(["拉斐爾", "拉斐爾", "拉斐爾"]);
  expect(named("@所有人 @研究組 @Notion ")).toEqual([targets[0].name, "研究組", "Notion"]);
  expect(named("@小森 @小晴 @研究組 @Notion ", mentionTargets(list, [0, 1]))).toEqual(["小森", "Notion"]);
});

test("a composer's field gets the menu and the chips together", () => {
  document.body.innerHTML = `<div class="cmp-field"><textarea class="cmp-input"></textarea><div class="cmp-mirror"></div></div>`;
  const field = document.querySelector<HTMLTextAreaElement>("textarea")!;
  const mentions = bindComposerMentions(field, () => ({ list }));
  field.value = "請 @小森 看看";
  expect(document.querySelectorAll(".cmp-mirror .mention-chip")).toHaveLength(1);
  mentions.refresh();
});

test.each([['ready', null], ['needs_sign_in', '需要登入'], ['needs_secret', '需要金鑰']])("service state %s only tags sign-in or key requirements", (state, tag) => {
  const roster = { ...list, team_context: { apps: [{ name: 'Notion', state }] } } as unknown as MembersList;
  bindTeamMentions(input, () => ({ list: roster }));
  input.value = '@'; input.setSelectionRange(1, 1); input.dispatchEvent(new Event('input'));
  expect(menu()!.querySelector('[data-value="Notion"] .mtag')?.textContent ?? null).toBe(tag);
});

test.each(['disabled', 'duplicate', 'no_tools', 'error', 'unchecked', 'unknown'])("an app that is %s is not offered: only the apps a member can use or sign in are", state => {
  const roster = { ...list, team_context: { apps: [{ name: 'Notion', state }, { name: 'Gmail', state: 'ready' }] } } as unknown as MembersList;
  bindTeamMentions(input, () => ({ list: roster }));
  input.value = '@'; input.setSelectionRange(1, 1); input.dispatchEvent(new Event('input'));
  expect(rows()).toEqual(['小森', '小晴', '拉斐爾', 'Gmail']);
});

test("the menu lists the other members, then the apps, each with what it is at the right, and no group, no everyone", () => {
  const roster = { ...list, team_context: { apps: [{ name: 'Gmail', state: 'ready' }, { name: 'Notion', state: 'needs_sign_in' }] } } as unknown as MembersList;
  bindTeamMentions(input, () => ({ list: roster, self: 1 }));
  input.value = '@'; input.setSelectionRange(1, 1); input.dispatchEvent(new Event('input'));
  expect(rows()).toEqual(['小晴', '拉斐爾', 'Gmail', 'Notion']);
  expect(menu()!.querySelector('.menu-head')).toBeNull();
  expect([...menu()!.querySelectorAll('.mtrail')].map(word => word.textContent)).toEqual(['角色', '角色', '應用程式', '應用程式']);
  expect([...menu()!.querySelectorAll('.mt')].map(name => name.textContent)).toEqual(['小晴', '拉斐爾', 'Gmail', 'Notion']);
  expect(menu()!.querySelector('[data-value="Notion"]')!.textContent).toBe('Notion需要登入應用程式');
  expect(menu()!.querySelector('[data-value="小森"]')).toBeNull();
  const targets = mentionTargets(roster);
  expect(mentionRanges('@研究組 @小森', targets).map(range => range.target.kind)).toEqual(['group', 'member']);
});

test("an app that is not signed in opens the place to sign it in instead of becoming an address", () => {
  const connect = vi.fn();
  const roster = { ...list, team_context: { apps: [{ name: 'Gmail', state: 'ready' }, { name: 'Notion', state: 'needs_sign_in' }] } } as unknown as MembersList;
  bindTeamMentions(input, () => ({ list: roster, connect }));
  input.value = '請用 @no'; input.setSelectionRange(6, 6); input.dispatchEvent(new Event('input'));
  expect(rows()).toEqual(['Notion']);
  document.querySelector<HTMLElement>('#app-popover [data-value="Notion"]')!.click();
  expect(connect).toHaveBeenCalledTimes(1);
  expect(input.value).toBe('請用 ');
  expect(menu()).toBeNull();
  input.value = '請用 @gm'; input.setSelectionRange(6, 6); input.dispatchEvent(new Event('input'));
  document.querySelector<HTMLElement>('#app-popover [data-value="Gmail"]')!.click();
  expect(connect).toHaveBeenCalledTimes(1);
  expect(input.value).toBe('請用 @Gmail ');
});

test("a member picked right after other words gets a space before its @, so it stands apart and becomes an address", () => {
  bindTeamMentions(input, () => ({ list }));
  const pick = (typed: string, name: string): void => {
    input.value = typed; input.setSelectionRange(typed.length, typed.length); input.dispatchEvent(new Event('input'));
    document.querySelector<HTMLElement>(`#app-popover [data-value="${name}"]`)!.click();
  };
  pick('請@小', '小森');
  expect(input.value).toBe('請 @小森 ');
  expect(input.selectionStart).toBe(input.value.length);
  expect(mentionRanges(input.value, mentionTargets(list)).map(range => range.target.name)).toEqual(['小森']);
  pick('請 @小', '小森');
  expect(input.value).toBe('請 @小森 ');
  pick('@小', '小晴');
  expect(input.value).toBe('@小晴 ');
  pick('第一行\n@小', '小森');
  expect(input.value).toBe('第一行\n@小森 ');
  input.value = '請@再看'; input.setSelectionRange(2, 2); input.dispatchEvent(new Event('input'));
  document.querySelector<HTMLElement>('#app-popover [data-value="小森"]')!.click();
  expect(input.value).toBe('請 @小森 再看');
  expect(input.selectionStart).toBe('請 @小森 '.length);
});

test("every other member and every offered app are one list that scrolls, with no show-all row and no pages", () => {
  const apps = Array.from({ length: 30 }, (_, index) => ({ id: `service-${index}`, name: `Service ${index}`, state: index === 0 ? 'needs_sign_in' : 'ready', last_used_at: index }));
  const many = { ...list, team_context: { apps } } as unknown as MembersList;
  bindTeamMentions(input, () => ({ list: many }));
  input.value = '@'; input.setSelectionRange(1, 1); input.dispatchEvent(new Event('input'));
  expect(menu()!.querySelector('.menu-head')).toBeNull();
  expect(menu()!.querySelector('.menu-action, .menu-sep')).toBeNull();
  expect(menu()!.textContent).not.toContain('顯示全部');
  expect(menu()!.classList.contains('menu-scroll')).toBe(true);
  expect(rows().filter(name => !name.startsWith('Service'))).toEqual(['小森', '小晴', '拉斐爾']);
  const services = rows().filter(name => name.startsWith('Service'));
  expect(services).toHaveLength(30);
  expect(services.slice(0, 3)).toEqual(['Service 29', 'Service 28', 'Service 27']);
  expect(services[services.length - 1]).toBe('Service 0');
  expect(menu()!.querySelector('[data-value="Service 29"] .mtag')).toBeNull();
  expect(menu()!.querySelector('[data-value="Service 0"] .mtag')!.textContent).toBe('需要登入');
  expect(menu()!.querySelector('.menu-head[role="option"]')).toBeNull();
});

test("the arrow keys carry the highlight through the whole scrolling list and its row comes into view", () => {
  const apps = Array.from({ length: 12 }, (_, index) => ({ id: `service-${index}`, name: `Service ${index}`, state: 'ready', last_used_at: index }));
  bindTeamMentions(input, () => ({ list: { ...list, team_context: { apps } } as unknown as MembersList }));
  input.value = '@'; input.setSelectionRange(1, 1); input.dispatchEvent(new Event('input'));
  const seen: string[] = [];
  const scrollIntoView = vi.fn(function (this: HTMLElement) { seen.push(this.dataset.value!); });
  (HTMLElement.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = scrollIntoView;
  try {
    const total = rows().length;
    for (let index = 0; index < total - 1; index++) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(document.getElementById(input.getAttribute('aria-activedescendant')!)!.dataset.value).toBe('Service 0');
    expect(seen).toEqual(rows().slice(1));
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(input.value).toBe('@Service 0 ');
  } finally {
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollIntoView;
  }
});

test("filtered mentions rank aliases within sections, cap results and honor group recipients", () => {
  const many = { ...list, team_context: { apps: Array.from({ length: 30 }, (_, index) => ({ name: `Service ${index}`, state: 'ready', aliases: ['notes'] })) } } as unknown as MembersList;
  bindTeamMentions(input, () => ({ list: many, allowed: [1] }));
  input.value = '@notes'; input.setSelectionRange(6, 6); input.dispatchEvent(new Event('input'));
  expect(rows()).toHaveLength(8);
  expect(menu()!.querySelector('.mtag')).toBeNull();
  expect(rows()).not.toContain('研究組');
  input.value = '@Raphael'; input.setSelectionRange(8, 8); input.dispatchEvent(new Event('input'));
  expect(menu()).toBeNull();
});

test("Arrow keys walk the rows and Tab picks without sending or interrupting an input method", () => {
  bindTeamMentions(input, () => ({ list }));
  input.value = '@'; input.setSelectionRange(1, 1); input.dispatchEvent(new Event('input'));
  const send = vi.fn(); input.addEventListener('keydown', send);
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', isComposing: true, bubbles: true, cancelable: true }));
  expect(input.value).toBe('@'); expect(send).toHaveBeenCalledTimes(1);
  for (let index = 0; index < 3; index++) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  expect(document.getElementById(input.getAttribute('aria-activedescendant')!)?.textContent).toContain('Notion');
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
  expect(input.value).toBe('@Notion '); expect(menu()).toBeNull(); expect(send).toHaveBeenCalledTimes(1);
});

test("legacy groups are addressed by their qualified names", () => {
  const groups = [1, 2].map(id => ({ id, name: "Ops", mention: `Ops#${id}`, position: id, sources: [] }));
  const roster = mentionTargets({ ...list, groups });
  expect(mentionRanges("@Ops @Ops#2", roster).map(hit => hit.target.name)).toEqual(["Ops#2"]);
});
