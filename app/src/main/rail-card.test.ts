// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as api from "./api";
import { writeDraftWords } from "./composer-drafts";
import { createRoomsSection } from "./group-chats";
import { setLocale, t } from "./i18n";
import { columnHTML, type ColumnView } from "./member-column";
import { messageTooltip } from "./message-tooltip";
import { ownerName } from "./owner-avatar";
import { createSidebar } from "./sidebar";
import { followSlimeRoster } from "./slime";
import type { Member, MembersList } from "./types";
import { closeMenu, openMenu, openPopover } from "./ui";

const root = document.documentElement;
const member = (id: number, more: Partial<Member> = {}): Member => ({
  id, name: `Sample ${id}`, role: "", instructions: "", avatar: "", group_id: null, model: "", tools: null, position: id, created: 0, unread: false, waiting: false, preview: "", last_at: null, ...more,
});
const LIST: MembersList = {
  members: [
    member(1, { name: "Ada", preview: "The draft is ready" }),
    member(2, { name: "Bo", preview: "Which day suits you?", waiting: true }),
    member(3, { name: "Cy" }),
    member(4, { name: "Dee", preview: "Notes are filed", pinned: true }),
  ],
  groups: [],
};
const view = (list = LIST): ColumnView => ({ list, current: 0, previews: new Map(list.members.map(m => [m.id, m.preview ?? ""])), folded: new Set(), fresh: new Set() });
const ENTRY = '<button type="button" class="rz-entry" aria-label="Raphael · New message" data-name="Raphael" data-line="Three things for today"><span class="av" data-presence-member="0" aria-hidden="true"></span></button>';

const nav = (): HTMLElement => document.getElementById("nav")!;
const card = (): HTMLElement => document.getElementById("rail-card")!;
const words = (): string[] | null => card().hidden ? null : [...card().children].map(part => part.textContent!).filter(Boolean);
const row = (id: number): HTMLElement => document.querySelector<HTMLElement>(`.mb-row[data-member="${id}"]`)!;
const room = (): HTMLElement => document.querySelector<HTMLElement>('.mb-row[data-room="7"]')!;
const entry = (): HTMLElement => document.querySelector<HTMLElement>(".rz-entry")!;
const point = (at: Element, type = "pointerover", more: PointerEventInit = {}): void => { at.dispatchEvent(new PointerEvent(type, { bubbles: type !== "pointerleave", ...more })); };
const pass = async (ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms); };
const see = async (at: Element): Promise<string[] | null> => { point(nav(), "pointerleave"); await pass(400); point(at); await pass(150); return words(); };
const tab = (at: HTMLElement): void => { root.setAttribute("data-keys", ""); at.focus(); };

async function mount(folded = true, list = LIST): Promise<void> {
  localStorage.setItem("raphael.sidebar.collapsed", String(folded));
  document.body.innerHTML = '<div class="window-chrome"></div><nav id="nav" class="side"></nav><main id="main"><textarea></textarea></main>';
  const column = document.createElement("aside");
  column.innerHTML = `<div class="mb-top">${ENTRY}<button data-col="search"></button><button data-col="add"></button></div><div class="mb-scroll"><div class="mb-list">${columnHTML(view(list))}</div></div>`;
  column.querySelector(".mb-list")!.append(createRoomsSection());
  createSidebar(nav(), column);
  await pass(0);
  for (const face of nav().querySelectorAll<HTMLElement>(".mb-row, .rz-entry, .sidebar-account")) {
    vi.spyOn(face, "getBoundingClientRect").mockReturnValue(new DOMRect(17, 110, 54, 54));
    vi.spyOn(face.querySelector(".av, .room-avatar, .owner-face")!, "getBoundingClientRect").mockImplementation(() =>
      new DOMRect(26, face.getBoundingClientRect().top + 9, 36, 36));
  }
  vi.spyOn(column.querySelector(".mb-scroll")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 88, innerHeight));
}

beforeEach(async () => {
  vi.useFakeTimers();
  localStorage.clear(); setLocale("en"); root.removeAttribute("data-keys");
  vi.spyOn(api, "integrationsInventory").mockResolvedValue({ state: "complete", count: 0, apps: [] } as never);
  vi.spyOn(api, "membersList").mockResolvedValue(LIST);
  vi.spyOn(api, "roomsList").mockResolvedValue({ rooms: [{ id: 7, name: "Launch", member_ids: [1, 3], group_id: null, created: 1, is_team: 0, preview: "Pages are up", preview_member_id: 1 }] } as never);
  followSlimeRoster([0, 1, 2, 3, 4].map(id => ({ id, activity: "idle", activity_label: "" })));
  await mount();
});
afterEach(() => { closeMenu(); vi.useRealTimers(); vi.restoreAllMocks(); root.removeAttribute("data-sidebar-collapsed"); root.removeAttribute("data-keys"); document.body.replaceChildren(); });

describe("the rail's card (R-SIDE-10)", () => {
  test("says the name and the latest line of every kind of face, in the words of the open list, and only the name where nothing was said yet", async () => {
    expect(await see(row(1).querySelector(".av")!)).toEqual(["Ada", "The draft is ready"]);
    expect(await see(row(2))).toEqual(["Bo", t("members.waiting", { p0: "Which day suits you?" })]);
    expect(await see(row(3))).toEqual(["Cy"]);
    expect(await see(row(4))).toEqual(["Dee", "Notes are filed"]);
    expect(await see(room().querySelector(".room-avatar")!)).toEqual(["Launch", "Ada：Pages are up"]);
    expect(await see(entry())).toEqual(["Raphael", "Three things for today"]);
    expect(await see(document.querySelector(".sidebar-account")!)).toEqual([ownerName()]);
    for (const at of [row(1), row(2), room()]) { await see(at); expect(words()![1]).toBe(at.querySelector(".mb-row-p")!.textContent); }
  });

  test("words not yet sent stand in for the last line, on a tile as on a row", async () => {
    for (const id of [1, 4]) writeDraftWords(`member:${id}:main`, { text: "See you" });
    await mount();
    for (const id of [1, 4]) expect((await see(row(id)))![1]).toBe(t("members.draft", { p0: "See you" }));
  });

  test("a waiting row or tile keeps its light and shows only the draft under its name", async () => {
    const list = { ...LIST, members: LIST.members.map(m => ({ ...m, waiting: true })) };
    for (const id of [2, 4]) {
      writeDraftWords(`member:${id}:main`, { text: "Tomorrow" });
      followSlimeRoster([{ id, activity: "blocked", activity_label: t("members.waitingShort") }]);
    }
    await mount(true, list);
    for (const id of [2, 4]) {
      expect(row(id).querySelector('[data-light="waiting"]')).not.toBeNull();
      expect(await see(row(id))).toEqual([row(id).querySelector("b")!.textContent, t("members.draft", { p0: "Tomorrow" })]);
    }
  });

  test("a pinned waiting face says the state once and describes just its question", async () => {
    const list = { ...LIST, members: [member(4, { pinned: true, waiting: true, preview: "Which day?" })] };
    await mount(true, list);
    const tile = row(4);
    expect(tile.getAttribute("aria-label")).toContain(t("members.waitingShort"));
    expect(tile.querySelector('.mb-dot[aria-hidden="true"]')).not.toBeNull();
    expect(await see(tile)).toEqual(["Sample 4", t("members.waiting", { p0: "Which day?" })]);
    expect(card().getAttribute("aria-label")).toBe("Which day?");
    expect(tile.getAttribute("aria-describedby")).toBe(card().id);
    await see(entry());
    expect(card().hasAttribute("aria-label")).toBe(false);
  });

  test("the rail omits an activity already named by the light", async () => {
    const list = { ...LIST, members: [member(1, { unread: true, unread_kind: "failed" })] };
    followSlimeRoster([{ id: 1, activity: "error", activity_label: t("members.lightFailed") }]);
    await mount(true, list);
    expect(row(1).querySelector(".mb-dot")?.getAttribute("aria-label")).toBe(t("members.lightFailed"));
    expect(await see(row(1))).toEqual(["Sample 1"]);
    expect(row(1).hasAttribute("aria-describedby")).toBe(false);
  });

  test("a photograph starts with the cached action and follows changes to it", async () => {
    const label = 'Looking up "A & B" <sample>';
    followSlimeRoster([{ id: 1, activity: "searching", activity_label: label }]);
    await mount(true, { ...LIST, members: [member(1, { avatar: "file:sample", avatar_url: "data:image/png;base64,AA==" })] });
    expect(await see(row(1).querySelector("img")!)).toEqual(["Sample 1", label]);
    followSlimeRoster([{ id: 1, activity: "idle", activity_label: "" }]);
    await pass(1);
    expect(words()).toEqual(["Sample 1"]);
  });

  test("waits a moment on the first face, none on the next, and waits again once it has been away", async () => {
    point(row(1)); await pass(149);
    expect(words()).toBeNull();
    await pass(1);
    expect(words()).toEqual(["Ada", "The draft is ready"]);
    point(row(3));
    expect(words()).toEqual(["Cy"]);
    point(nav(), "pointerleave");
    expect(words()).toBeNull();
    await pass(299); point(row(1));
    expect(words()![0]).toBe("Ada");
    point(nav(), "pointerleave"); await pass(300); point(row(1));
    expect(words()).toBeNull();
  });

  test("a pointer that only passes over a face opens nothing, moving within a face does not start the wait again, and the space between two sections closes it", async () => {
    point(row(1)); await pass(100); point(nav(), "pointerleave"); await pass(1000);
    expect(words()).toBeNull();
    point(row(1)); await pass(100); point(row(1).querySelector("b")!, "pointermove", { movementX: 2 }); await pass(50);
    expect(words()).not.toBeNull();
    point(document.querySelector(".mb-list")!);
    expect(words()).toBeNull();
  });

  test("a member at work has its action on a line of its own; a question to the owner and a group's faces show none", async () => {
    followSlimeRoster([0, 1, 2].map(id => ({ id, activity: "searching", activity_label: "Searching the web" })));
    expect(await see(row(1))).toEqual(["Ada", "Searching the web", "The draft is ready"]);
    expect(await see(entry())).toEqual(["Raphael", "Searching the web", "Three things for today"]);
    expect(await see(row(2))).toEqual(["Bo", t("members.waiting", { p0: "Which day suits you?" })]);
    expect(room().querySelector("[data-tooltip]")).not.toBeNull();
    expect(await see(room())).toEqual(["Launch", "Ada：Pages are up"]);
  });

  test("follows what the face says while it is open, and leaves with a face that goes", async () => {
    await see(row(1));
    (row(1).querySelector(".mb-row-p")!.firstChild as Text).data = "Two lines left";
    await pass(1);
    expect(words()).toEqual(["Ada", "Two lines left"]);
    followSlimeRoster([{ id: 1, activity: "typing", activity_label: "Writing" }]);
    await pass(1);
    expect(words()).toEqual(["Ada", "Writing", "Two lines left"]);
    await see(row(4));
    row(4).dataset.line = "Filed again";
    await pass(1);
    expect(words()).toEqual(["Dee", "Filed again"]);
    row(4).closest(".mb-item")!.remove();
    await pass(1);
    expect(words()).toBeNull();
  });

  test.each([
    ["a press", () => point(document.body, "pointerdown")],
    ["a key", () => document.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }))],
    ["Escape", () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))],
    ["a drag", () => row(1).dispatchEvent(new Event("dragstart", { bubbles: true }))],
  ])("%s puts it away until the pointer comes to another face", async (_, act) => {
    await see(row(1)); act();
    expect(words()).toBeNull();
    point(row(1), "pointermove", { movementX: 2 }); point(row(1).querySelector("b")!); await pass(1000);
    expect(words()).toBeNull();
    point(row(3), "pointermove", { movementX: 2 }); await pass(150);
    expect(words()).toEqual(["Cy"]);
    act(); point(nav(), "pointerleave"); await pass(1000);
    point(row(3), "pointermove", { movementX: 2 }); await pass(150);
    expect(words()).toEqual(["Cy"]);
  });

  test("touch and held buttons never open a card, even during the warm period", async () => {
    for (const input of [{ pointerType: "touch" }, { pointerType: "mouse", buttons: 1 }, { pointerType: "pen", buttons: 2 }]) {
      await see(row(1));
      point(nav(), "pointerleave");
      point(row(3), "pointerover", input);
      expect(words()).toBeNull();
      point(row(3), "pointermove", { ...input, movementY: 8 });
      await pass(500);
      expect(words()).toBeNull();
    }
    point(row(1), "pointerover", { pointerType: "pen" });
    await pass(150);
    expect(words()![0]).toBe("Ada");
  });

  test("while the owner types, a list that moves under a resting pointer opens nothing", async () => {
    document.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    expect(await see(row(3))).toBeNull();
    point(row(3), "pointermove", { movementX: 2 }); await pass(150);
    expect(words()).toEqual(["Cy"]);
  });

  test("Escape stays free for whatever else it closes, and a modifier alone changes nothing", async () => {
    await see(row(1));
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
    expect(words()).not.toBeNull();
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }), after = vi.fn();
    document.addEventListener("keydown", after, { once: true });
    document.body.dispatchEvent(escape);
    expect([words(), escape.defaultPrevented]).toEqual([null, false]);
    expect(after).toHaveBeenCalledOnce();
  });

  test("a scroll closes it and the first face after it waits again", async () => {
    await see(row(1));
    document.querySelector(".mb-scroll")!.dispatchEvent(new Event("scroll"));
    expect(words()).toBeNull();
    point(row(3)); await pass(149);
    expect(words()).toBeNull();
    await pass(1);
    expect(words()).toEqual(["Cy"]);
  });

  test("the window losing its focus or changing its size closes it", async () => {
    for (const type of ["blur", "resize"]) {
      expect(await see(row(1)), type).not.toBeNull();
      window.dispatchEvent(new Event(type));
      expect(words(), type).toBeNull();
    }
  });

  test("the open list has none, and unfolding the rail closes it", async () => {
    await see(row(1));
    window.dispatchEvent(new Event("raphael:toggle-sidebar"));
    expect(root.hasAttribute("data-sidebar-collapsed")).toBe(false);
    expect(words()).toBeNull();
    expect(await see(row(3))).toBeNull();
    tab(row(1)); await pass(1000);
    expect(words()).toBeNull();
  });

  test.each([100, 160])("a menu cancels an open or pending card at %i ms", async ms => {
    point(row(4)); await pass(ms);
    expect(card().hidden).toBe(ms < 150);
    openMenu(row(4), [{ value: "one", label: "One" }], "one", () => undefined);
    expect(words()).toBeNull();
    expect(row(4).hasAttribute("aria-describedby")).toBe(false);
    closeMenu(); await pass(500);
    expect(words()).toBeNull();
  });

  test("a tooltip and a rail card replace one another and leave an open popover alone", async () => {
    const host = document.querySelector("main")!, control = document.createElement("button");
    host.append(control); control.dataset.tooltip = "Copy";
    messageTooltip(host);
    const tips = () => [...document.querySelectorAll('[role="tooltip"]:not([hidden])')];
    point(row(4)); await pass(100);
    point(control); await pass(100);
    expect(tips()).toEqual([host.querySelector('[role="tooltip"]')]);
    tab(row(4));
    expect(tips()).toEqual([card()]);
    expect(control.hasAttribute("aria-describedby")).toBe(false);
    point(control, "pointermove", { movementX: 2 });
    expect(tips()).toEqual([host.querySelector('[role="tooltip"]')]);
    openPopover(control, "", { className: "menu", role: "dialog" });
    expect(tips()).toEqual([]);
    point(control); point(row(1)); await pass(500);
    expect(tips()).toEqual([]);
    expect(control.getAttribute("aria-expanded")).toBe("true");
  });

  test("folding clears the open list's activity tip even when focus is elsewhere", async () => {
    await mount(false);
    followSlimeRoster([{ id: 1, activity: "working", activity_label: "Reading" }]);
    document.querySelector("textarea")!.focus();
    const face = row(1).querySelector("[data-tooltip]")!;
    point(face);
    expect(face.hasAttribute("aria-describedby")).toBe(true);
    window.dispatchEvent(new Event("raphael:toggle-sidebar"));
    expect(face.hasAttribute("aria-describedby")).toBe(false);
    expect(nav().querySelector('[role="tooltip"]:not([hidden])')).toBeNull();
    point(face, "pointermove", { movementX: 1 }); await pass(150);
    expect([...nav().querySelectorAll('[role="tooltip"]:not([hidden])')]).toEqual([card()]);
  });

  test("an open menu keeps it away", async () => {
    openMenu(row(1), [{ value: "one", label: "One" }], "one", () => undefined);
    expect(document.getElementById("app-popover")).not.toBeNull();
    expect(await see(row(3))).toBeNull();
    closeMenu();
    expect(await see(row(1))).not.toBeNull();
  });
});

describe("the rail's card by keyboard and to a screen reader (R-SIDE-10)", () => {
  test("Tab opens it at once, a script's focus never does, and it leaves with the focus", async () => {
    row(1).focus(); await pass(1000);
    expect(words()).toBeNull();
    tab(row(3));
    expect(words()).toEqual(["Cy"]);
    tab(row(1));
    expect(words()![0]).toBe("Ada");
    document.querySelector("textarea")!.focus(); await pass(1000);
    expect(words()).toBeNull();
  });

  test("a resting pointer does not take it from the face the keyboard is on, moving it does", async () => {
    tab(row(1));
    point(row(3)); point(row(3), "pointermove"); point(nav(), "pointerleave"); await pass(1000);
    expect(words()![0]).toBe("Ada");
    point(row(3), "pointermove", { movementX: 2 }); await pass(150);
    expect(words()).toEqual(["Cy"]);
  });

  test("real pointer movement anywhere releases keyboard ownership without moving the focus", async () => {
    const away = document.querySelector("main")!;
    away.addEventListener("pointermove", event => event.stopPropagation());
    tab(row(4));
    point(away, "pointermove");
    expect(words()![0]).toBe("Dee");
    point(away, "pointermove", { movementY: 1 });
    expect(document.activeElement).toBe(row(4));
    expect(words()).toBeNull();
    expect(row(4).hasAttribute("aria-describedby")).toBe(false);
    document.querySelector(".mb-scroll")!.dispatchEvent(new Event("scroll"));
    await pass(200);
    expect(words()).toBeNull();
    tab(row(1));
    point(row(1), "pointermove", { movementX: 3 });
    await pass(300);
    expect(words()).toBeNull();
    point(row(3), "pointerover");
    await pass(150);
    expect(words()).toEqual(["Cy"]);
  });

  test("pointer motion cancels the delayed return of a keyboard card", async () => {
    tab(row(4));
    document.querySelector(".mb-scroll")!.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new PointerEvent("pointermove", { movementX: 2 }));
    await pass(200);
    expect(words()).toBeNull();
  });

  test("a focus that starts offscreen waits for the scroll to reveal its face", async () => {
    vi.mocked(row(4).getBoundingClientRect).mockReturnValue(new DOMRect(17, -200, 54, 54));
    tab(row(4));
    expect(words()).toBeNull();
    vi.mocked(row(4).getBoundingClientRect).mockReturnValue(new DOMRect(17, 20, 54, 54));
    document.querySelector(".mb-scroll")!.dispatchEvent(new Event("scroll"));
    await pass(150);
    expect(words()![0]).toBe("Dee");
  });

  test("a scroll that brings the focused face into view shows it again where the face came to rest", async () => {
    tab(row(1));
    document.querySelector(".mb-scroll")!.dispatchEvent(new Event("scroll"));
    expect(words()).toBeNull();
    await pass(150);
    expect(words()![0]).toBe("Ada");
  });

  test("a focused face that scrolls past either edge cannot reopen over another face", async () => {
    const scroll = document.querySelector(".mb-scroll")!;
    vi.mocked(scroll.getBoundingClientRect).mockReturnValue(new DOMRect(0, 100, 88, 300));
    for (const top of [-200, 46, 51, 395, 400]) {
      vi.mocked(row(1).getBoundingClientRect).mockReturnValue(new DOMRect(17, 110, 54, 54));
      tab(row(1));
      expect(words()).not.toBeNull();
      vi.mocked(row(1).getBoundingClientRect).mockReturnValue(new DOMRect(17, top, 54, 54));
      scroll.dispatchEvent(new Event("scroll"));
      await pass(200);
      expect(words()).toBeNull();
      expect(row(1).hasAttribute("aria-describedby")).toBe(false);
      row(1).blur();
    }
  });

  test("the name is never said twice: the face is described only by what it does not say itself", async () => {
    followSlimeRoster([{ id: 1, activity: "searching", activity_label: "Searching the web" }]);
    const said = (): string[] => [...card().children].filter(part => part.getAttribute("aria-hidden") !== "true").map(part => part.textContent!).filter(Boolean);
    for (const [at, more] of [[row(1), ["Searching the web"]], [row(2), []], [row(3), []], [room(), []], [row(4), ["Notes are filed"]], [entry(), ["Three things for today"]]] as const) {
      await see(at);
      expect(at.getAttribute("aria-describedby"), words()![0]).toBe(more.length ? "rail-card" : null);
      expect(said(), words()![0]).toEqual(more.length ? more : []);
      point(nav(), "pointerleave");
      expect(at.hasAttribute("aria-describedby")).toBe(false);
    }
    expect(card().getAttribute("role")).toBe("tooltip");
  });

  test("a redraw that drops the description puts it back", async () => {
    await see(row(4));
    row(4).removeAttribute("aria-describedby");
    await pass(1);
    expect(row(4).getAttribute("aria-describedby")).toBe("rail-card");
  });
});

describe("where the rail's card stands (R-SIDE-10)", () => {
  test("level with its face and 8 px inside the window at both ends", async () => {
    vi.spyOn(card(), "getBoundingClientRect").mockReturnValue(new DOMRect(100, 0, 200, 74));
    for (const [top, want] of [[300, 290], [4, 8], [innerHeight - 30, innerHeight - 82]] as const) {
      vi.mocked(row(1).getBoundingClientRect).mockReturnValue(new DOMRect(17, top, 54, 54));
      await see(row(1));
      expect(card().style.top, String(top)).toBe(`${want}px`);
    }
  });

  test("a focused card follows its face across insertions and leaves when only the button is visible", async () => {
    const tile = row(4), item = tile.closest(".mb-item")!, above = document.createElement("div");
    const face = vi.mocked(tile.querySelector(".av")!.getBoundingClientRect);
    face.mockReturnValue(new DOMRect(26, 130, 36, 36));
    vi.spyOn(card(), "getBoundingClientRect").mockReturnValue(new DOMRect(100, 0, 200, 74));
    tab(tile);
    expect(card().style.top).toBe("111px");
    face.mockReturnValue(new DOMRect(26, 188, 36, 36));
    item.before(above);
    await pass(1);
    expect(card().style.top).toBe("169px");
    face.mockReturnValue(new DOMRect(26, -36, 36, 36));
    above.remove();
    await pass(1);
    expect(words()).toBeNull();
    expect(tile.hasAttribute("aria-describedby")).toBe(false);
    face.mockReturnValue(new DOMRect(26, 130, 36, 36));
    item.before(above);
    await pass(1);
    expect(card().style.top).toBe("111px");
    expect(tile.getAttribute("aria-describedby")).toBe(card().id);
  });

  test("one measurement for the preview, one placement and no work for another face", async () => {
    const range = vi.spyOn(Range.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 101.2, 36));
    const size = vi.spyOn(card(), "getBoundingClientRect").mockReturnValue(new DOMRect(100, 0, 128, 76));
    const place = vi.spyOn(card().style, "cssText", "set");
    await see(row(4));
    expect(card().style.getPropertyValue("--rail-words")).toBe("102px");
    const reads = [row(4).getBoundingClientRect, size, range];
    for (const read of reads) {
      expect(read).toHaveBeenCalledOnce();
      expect(read).toHaveBeenCalledBefore(place);
    }
    expect(place).toHaveBeenCalledOnce();
    const inspect = vi.spyOn(row(4), "querySelector");
    row(1).querySelector(".mb-row-p")!.textContent = "A different report";
    row(2).setAttribute("aria-label", "New name");
    await pass(1);
    expect(inspect).not.toHaveBeenCalled();
    row(4).removeAttribute("aria-describedby");
    await pass(1);
    expect(row(4).getAttribute("aria-describedby")).toBe(card().id);
    for (const read of [...reads, place]) expect(read).toHaveBeenCalledOnce();
    followSlimeRoster([{ id: 4, activity: "working", activity_label: "Reading" }]);
    await pass(1);
    expect(words()).toEqual(["Dee", "Reading", "Notes are filed"]);
    expect(range).toHaveBeenCalledOnce();
    expect(place).toHaveBeenCalledTimes(2);
  });

  test("counts and rows below the open face leave its rail card in place", async () => {
    const tile = row(4), count = nav().querySelector(".mb-hidden .mb-gcount")!;
    const place = vi.spyOn(card().style, "cssText", "set");
    const face = vi.mocked(tile.querySelector(".av")!.getBoundingClientRect);
    tab(tile);
    expect(place).toHaveBeenCalledOnce();
    count.textContent = "3";
    tile.closest(".mb-item")!.after(document.createElement("div"));
    await pass(1);
    expect(face).toHaveBeenCalledOnce();
    expect(place).toHaveBeenCalledOnce();
    expect(tile.getAttribute("aria-describedby")).toBe(card().id);
    expect(words()).toEqual(["Dee", "Notes are filed"]);
  });

  test("an unchanged label and preview do not redraw an open card", async () => {
    const face = entry();
    await see(face);
    const inspect = vi.spyOn(face, "querySelector");
    face.setAttribute("aria-label", face.getAttribute("aria-label")!);
    face.dataset.line = face.dataset.line!;
    await pass(1);
    expect(inspect).not.toHaveBeenCalled();
    face.dataset.line = "A new plan";
    await pass(1);
    expect(words()).toEqual(["Raphael", "A new plan"]);
  });

  test("a live edit while the focused face is out of view removes its description until it returns", async () => {
    const tile = row(4);
    tab(tile);
    expect(tile.getAttribute("aria-describedby")).toBe(card().id);
    vi.mocked(tile.getBoundingClientRect).mockReturnValue(new DOMRect(17, -60, 54, 54));
    tile.dataset.line = "An update";
    await pass(1);
    expect(words()).toBeNull();
    expect(tile.hasAttribute("aria-describedby")).toBe(false);
    vi.mocked(tile.getBoundingClientRect).mockReturnValue(new DOMRect(17, 20, 54, 54));
    document.querySelector(".mb-scroll")!.dispatchEvent(new Event("scroll"));
    await pass(150);
    expect(words()).toEqual(["Dee", "An update"]);
    expect(tile.getAttribute("aria-describedby")).toBe(card().id);
  });

  test("a folder closing around a face puts its card away", async () => {
    await see(row(2));
    row(2).closest<HTMLElement>(".mb-sec")!.dataset.open = "false";
    await pass(1);
    expect(words()).toBeNull();
  });

  test("one tip at a time: the ordinary tip leaves every face of the rail to the card, and keeps the open list", async () => {
    const open = (): Element[] => [...document.querySelectorAll('[role="tooltip"]:not([hidden])')];
    followSlimeRoster([0, 1, 3].map(id => ({ id, activity: "searching", activity_label: "Searching the web" })));
    for (const at of [row(1), entry(), room()]) {
      await see(at.querySelector("[data-tooltip]")!);
      expect(open()).toEqual([card()]);
      expect(at.querySelector("[aria-describedby]")).toBeNull();
    }
    window.dispatchEvent(new Event("raphael:toggle-sidebar"));
    point(row(1).querySelector("[data-tooltip]")!);
    expect(open().map(tip => tip.textContent)).toEqual(["Searching the web"]);
  });

  test("a small surface of the app's own tips: hugs short words, one line for the name, two for the last line, out of the pointer's way and still", () => {
    const css = readFileSync("src/main/sidebar.css", "utf8").replace(/\r\n/g, "\n"), tips = readFileSync("src/main/agent.css", "utf8"), chrome = readFileSync("src/main/styles.css", "utf8");
    const rule = (selector: string): string => css.split("\n").find(line => line.startsWith(`${selector} {`))!;
    expect(card().classList.contains("message-tooltip")).toBe(true);
    expect(tips).toMatch(/\.message-tooltip \{[^}]*position: fixed;[^}]*pointer-events: none;[^}]*background: var\(--float\);[^}]*box-shadow: var\(--pop\);/);
    const outer = rule(".message-tooltip.rail-card");
    expect(outer).toContain("box-sizing: border-box");
    expect(outer).toContain("--rail-left: calc(var(--sidebar-width) + var(--sp-3)); left: var(--rail-left)");
    expect(outer).toContain("width: max-content; max-width: min(264px, 100vw - var(--rail-left) - var(--sp-2))");
    expect(outer).toContain("max-height: calc(100vh - 2 * var(--sp-2)); overflow: hidden");
    expect(rule(".rail-card > i")).toContain("text-overflow: ellipsis; white-space: nowrap");
    expect(rule(".rail-card > b")).toMatch(/font-size: var\(--fs-sm\); font-weight: var\(--weight-medium\);.*text-overflow: ellipsis; white-space: nowrap;/);
    expect(rule(".rail-card > *")).toContain("overflow: hidden; font-size: var(--fs-xs);");
    expect(rule(".rail-card > span")).toMatch(/-webkit-line-clamp: 2; color: var\(--text-2\); text-wrap: balance;/);
    expect(css.match(/^.*rail-card.*$/gm)!.join("\n")).not.toMatch(/transition|animation|#[0-9a-f]{3}|rgb/);
    const layer = (sheet: string, selector: string): number => Number(new RegExp(`${selector.replace(/\./g, "\\.")} \\{[^}]*z-index: (\\d+)`).exec(sheet)?.[1]);
    expect(layer(css, ".message-tooltip.rail-card")).toBeGreaterThan(layer(chrome, ".window-chrome"));
  });
});
