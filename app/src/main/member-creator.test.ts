// @vitest-environment happy-dom
import { startComposition } from "./test-support/composition";
import { beforeEach, expect, test, vi } from "vitest";
import { openMemberCreator } from "./member-creator";
import { newMemberSlime, SLIME_GROUPS, slimeGroupOf } from "./slime";
import { t } from "./i18n";
import type { Member, NewMember } from "./types";

const made = { id: 7, name: "Mia" } as Member;
const flush = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

function open(over: Partial<Parameters<typeof openMemberCreator>[0]> = {}) {
  const create = vi.fn(async (_member: NewMember): Promise<Member | null> => made);
  const dialog = openMemberCreator({ groupId: null, taken: ["拉斐爾", "文書"], create, ...over });
  const $ = <T extends HTMLElement>(selector: string): T => dialog.el.querySelector<T>(selector)!;
  const type = (text: string): void => { const name = $<HTMLInputElement>("#mb-new-name"); name.value = text; name.dispatchEvent(new Event("input")); };
  return { dialog, create, $, type };
}

beforeEach(() => { document.body.innerHTML = ""; vi.clearAllMocks(); });

test("it is one small dialog: the head, the slime, the name, the shared picker, then 取消 and 建立, and nothing else", () => {
  const measure = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return new DOMRect(0, 0, this.textContent === t("members.name") ? 80 : 0, 0);
  });
  const { $, dialog } = open();
  measure.mockRestore();
  const order = [".mb-dlg-head", ".cr-face", "#mb-new-name", ".cr-picker .mb-slime-panels", ".cr-picker .mb-slime-tabs", ".mb-dlg-act"].map(selector => $(selector));
  order.slice(1).forEach((element, at) => expect(order[at]!.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy());
  expect($(".mb-dlg-head h2").textContent).toBe(t("members.newMember"));
  expect($(".mb-dlg-head").querySelector('[data-dlg="close"]')).not.toBeNull();
  expect($(".cr-face svg.slime")).not.toBeNull();
  expect([...dialog.el.querySelectorAll<HTMLElement>('.cr-picker [role="tab"]')].map(tab => tab.dataset.slimeTab)).toEqual([...SLIME_GROUPS]);
  expect($(".cr-name")).toBe($("#mb-new-name"));
  expect($("#mb-new-name").classList.contains("field-centred")).toBe(true);
  expect($("#mb-new-name").style.getPropertyValue("--ph-half")).toBe("40px");
  expect([...dialog.el.querySelectorAll(".mb-dlg-act .btn")].map(button => button.textContent)).toEqual([t("common.cancel"), t("members.create")]);
  expect(document.activeElement?.id).toBe("mb-new-name");
  expect(dialog.el.querySelector('input[type="file"], img, textarea, [data-dlg="templates"], [data-tab]')).toBeNull();
  expect(dialog.el.querySelectorAll("input")).toHaveLength(1);
  expect($<HTMLInputElement>("#mb-new-name").placeholder).toBe(t("members.name"));
});

test("it opens on the colour of the slime that is chosen, with that one marked", () => {
  const { $ } = open();
  const chosen = $<HTMLElement>('.cr-picker [role="tab"][aria-selected="true"]');
  expect(chosen.dataset.slimeTab).toBe(slimeGroupOf(newMemberSlime(2)));
  expect($(`.cr-picker [data-slime-group="${chosen.dataset.slimeTab}"]`).hasAttribute("data-active")).toBe(true);
  const marked = [...document.querySelectorAll<HTMLElement>('.cr-picker [aria-pressed="true"]')];
  expect(marked).toHaveLength(1);
  expect(`slime:${marked[0]!.dataset.slimeCharacter}`).toBe(newMemberSlime(2));
});

test("there is nothing to press until it has a name, and a taken name is not sent", async () => {
  const { $, type, create } = open({ taken: ["日文 老師"] });
  const start = $<HTMLButtonElement>('[data-dlg="create"]');
  expect(start.disabled).toBe(true);
  type("日文   老師");
  expect(start.disabled).toBe(false);
  start.click();
  await flush();
  expect(create).not.toHaveBeenCalled();
  expect($("#mb-new-name").getAttribute("aria-invalid")).toBe("true");
  expect($<HTMLElement>(".field-error").hidden).toBe(false);
  expect($(".field-error").textContent).toBe(t("members.nameTaken", { p0: "日文 老師" }));
  expect(document.querySelector(".mb-scrim")).not.toBeNull();
  type("日文 老師二");
  expect($("#mb-new-name").hasAttribute("aria-invalid")).toBe(false);
  expect($<HTMLElement>(".field-error").hidden).toBe(true);
});

test("a swatch shows its colour and moves nothing, a slime is drawn large and is the member's, and only one is chosen", async () => {
  const { $, dialog, type, create } = open({ groupId: 2 });
  const before = $(".cr-face").innerHTML, first = $<HTMLElement>('.cr-picker [role="tab"][aria-selected="true"]').dataset.slimeTab!;
  $<HTMLElement>('[role="tab"][data-slime-tab="purple"]').click();
  expect($('[data-slime-group="purple"]').hasAttribute("data-active")).toBe(true);
  expect($(`[data-slime-group="${first}"]`).hasAttribute("inert")).toBe(true);
  expect($(".cr-face").innerHTML).toBe(before);
  $('[data-slime-character="horn-lavender"]').click();
  expect($('[data-slime-character="horn-lavender"]').getAttribute("aria-pressed")).toBe("true");
  expect($(".cr-face").innerHTML).not.toBe(before);
  expect(dialog.el.querySelectorAll('.cr-picker [aria-pressed="true"]')).toHaveLength(1);
  type(" 小葵 ");
  $('[data-dlg="create"]').click();
  await flush();
  expect(create).toHaveBeenCalledWith({ name: "小葵", group_id: 2, avatar: "slime:horn-lavender", greet: true });
  expect(document.querySelector(".mb-scrim")).toBeNull();
});

test("Enter in the name makes it when there is a name, and does nothing before", async () => {
  const { $, type, create } = open();
  const press = (): void => { $("#mb-new-name").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); };
  press();
  await flush();
  expect(create).not.toHaveBeenCalled();
  type("Mia");
  press();
  await flush();
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0]![0].avatar).toMatch(/^slime:/);
});

test("while it is being made it says so and cannot be closed, and a failure leaves it open with the name to try again", async () => {
  let finish!: (member: Member | null) => void;
  const create = vi.fn(() => new Promise<Member | null>(resolve => { finish = resolve; }));
  const { $, type } = open({ create });
  type("Mia");
  $('[data-dlg="create"]').click();
  expect($('[data-dlg="create"]').textContent).toBe(t("members.creating"));
  expect($<HTMLInputElement>("#mb-new-name").readOnly).toBe(true);
  expect(document.querySelector(".cr-picker button:not(:disabled)")).toBeNull();
  expect($<HTMLButtonElement>('[data-dlg="cancel"]').disabled).toBe(true);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(document.querySelector(".mb-scrim")).not.toBeNull();
  finish(null);
  await flush();
  expect(document.querySelector(".mb-scrim")).not.toBeNull();
  expect($<HTMLButtonElement>('[data-dlg="create"]').disabled).toBe(false);
  expect($('[data-dlg="create"]').textContent).toBe(t("members.create"));
  expect($<HTMLInputElement>("#mb-new-name").value).toBe("Mia");
  expect($<HTMLInputElement>("#mb-new-name").readOnly).toBe(false);
  expect(document.querySelector(".cr-picker button:not(:disabled)")).not.toBeNull();
});

test("Escape, the × and 取消 close it", () => {
  for (const close of [
    () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    () => document.querySelector<HTMLElement>('.mb-dlg-head [data-dlg="close"]')!.click(),
    () => document.querySelector<HTMLElement>('.mb-dlg-act [data-dlg="cancel"]')!.click(),
  ]) {
    open();
    close();
    expect(document.querySelector(".mb-scrim")).toBeNull();
  }
});

test("composing a name cannot create a member or dismiss the dialog", async () => {
  const { create, $ } = open();
  const input = $<HTMLInputElement>("#mb-new-name");
  const commit = startComposition(input, "資料");
  expect(create).not.toHaveBeenCalled();
  commit();
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await flush();
  expect(create).toHaveBeenCalledOnce();
});

test("WebKit commits the member name before the next plain Enter submits it", async () => {
  const { create, $ } = open();
  const input = $<HTMLInputElement>("#mb-new-name");
  const keys: string[] = [];
  input.addEventListener("keydown", event => keys.push(event.key));
  input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Process", isComposing: true, bubbles: true }));
  input.value = "資料";
  input.dispatchEvent(new InputEvent("input", { data: input.value, isComposing: true, bubbles: true }));
  input.dispatchEvent(new CompositionEvent("compositionend", { data: input.value, bubbles: true }));
  const accept = new KeyboardEvent("keydown", { key: "Enter", isComposing: false, bubbles: true, cancelable: true });
  Object.defineProperty(accept, "keyCode", { value: 229 });
  expect(input.dispatchEvent(accept)).toBe(true);
  expect(keys).toEqual(["Process"]);
  expect(create).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(input);
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await flush();
  expect(create).toHaveBeenCalledOnce();
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: "資料" }));
});
