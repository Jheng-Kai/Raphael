// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { composerEdge } from "./composer-edge";
import { mountPendingQuestions } from "./pending-questions";
import { mountSlashMenu } from "./slash-menu";
import { bindTeamMentions } from "./team-mentions";
import type { MembersList, OwnerQuestion } from "./types";
import { closeMenu, menuPlacement, openPopover } from "./ui";

vi.mock("./api", () => ({
  membersCommandsList: async () => ({ commands: [{ id: 1, member_id: 0, name: "review", description: "Words", template: "Words" }] }),
  membersSkillsList: async () => ({ skills: [] }),
}));

afterEach(() => { closeMenu(); vi.restoreAllMocks(); document.body.replaceChildren(); });

const box = (width: number): { form: HTMLFormElement; input: HTMLTextAreaElement } => {
  document.body.innerHTML = `<form class="composer"><div class="cmp-field"><textarea></textarea></div></form>`;
  const form = document.querySelector("form")!, input = document.querySelector("textarea")!;
  form.getBoundingClientRect = () => new DOMRect(400, 600, width, 76);
  input.getBoundingClientRect = () => new DOMRect(412, 610, width - 24, 28);
  return { form, input };
};
const type = (input: HTMLTextAreaElement, value: string): void => {
  input.value = value; input.setSelectionRange(value.length, value.length);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

test("the box's edge is the message box's outer left edge, 8 px under a list", () => {
  const { input } = box(700);
  const rect = composerEdge(input);
  const placed = menuPlacement(rect, { width: 360, height: 180 }, { width: 1400, height: 800, headerBottom: 32 }, "start");
  expect([placed.left, placed.top + 180]).toEqual([400, 600 - 8]);
});

test("the lists after / and @ begin at the message box's left edge after other words and are never wider than it", async () => {
  for (const [width, wide] of [[700, 360], [320, 320]] as const) {
    const slash = box(width);
    const menu = mountSlashMenu(slash.input, { memberId: () => 1 });
    slash.input.focus(); type(slash.input, "some words before /");
    await vi.waitFor(() => expect(document.querySelector("#app-popover.slash-menu")).not.toBeNull());
    const listed = document.getElementById("app-popover")!;
    expect([listed.style.left, listed.style.minWidth, listed.style.maxWidth]).toEqual(["400px", `${wide}px`, `${wide}px`]);
    menu.destroy();
    const mention = box(width);
    bindTeamMentions(mention.input, () => ({ list: { members: [{ id: 0, name: "Sample" }], groups: [], team_context: { apps: [] } } as unknown as MembersList }));
    mention.input.focus(); type(mention.input, "some words before @");
    const named = document.getElementById("app-popover")!;
    expect([named.style.left, named.style.maxWidth]).toEqual(["400px", `${wide}px`]);
    closeMenu();
  }
});

test("what a strip as wide as the box opens ends on the box's right edge, its hairline included", async () => {
  vi.spyOn(HTMLElement.prototype, "clientLeft", "get").mockReturnValue(1);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(302);
  document.head.innerHTML = "<style>.menu { width: 302.4px; }</style>";
  document.body.innerHTML = `<div class="ra-stage"><div class="thread-scroll"><ol></ol></div></div>`;
  const scroll = document.querySelector<HTMLElement>(".thread-scroll")!;
  mountPendingQuestions(scroll.querySelector("ol")!, scroll, async () => {}, () => ["a", "b"].map(id => ({ id, question: id, state: "asked", kind: "ask_owner" }) as OwnerQuestion));
  await vi.waitFor(() => expect(document.querySelector(".pending-question")).not.toBeNull());
  const strip = document.querySelector<HTMLElement>(".pending-question")!;
  strip.getBoundingClientRect = () => new DOMRect(101, 40, 768, 32);
  strip.click();
  expect(parseFloat(document.getElementById("app-popover")!.style.left) + 302.4).toBeCloseTo(869, 5);
  document.head.replaceChildren();
});

test("a menu hung on a control in the message box moves only as far as the box's edge, and keeps the window's margins when wider", () => {
  vi.spyOn(HTMLElement.prototype, "clientLeft", "get").mockReturnValue(1);
  let width = 302;
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(() => width);
  const { form } = box(360);
  const chip = form.appendChild(document.createElement("button"));
  const placed = (at: number, placement: "start" | "above" | "pointer"): number => {
    chip.getBoundingClientRect = () => new DOMRect(at, 640, 60, 28);
    openPopover(chip, "", { className: "menu", role: "dialog", ...(placement === "pointer" ? {} : { placement }) });
    const left = parseFloat(document.getElementById("app-popover")!.style.left);
    closeMenu();
    return left;
  };
  expect(placed(420, "start")).toBe(419);
  expect(placed(600, "start")).toBe(760 - 302);
  expect(placed(420, "above")).toBe(400);
  width = 380;
  expect(placed(600, "start")).toBe(599);
});
