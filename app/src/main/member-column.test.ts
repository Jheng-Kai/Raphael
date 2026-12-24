// @vitest-environment happy-dom
import { startComposition } from "./test-support/composition";
import { type Mock, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type ColumnHost, columnHTML, createMemberColumn, memberRowHTML, openActions } from "./member-column";
import { openNewGroupChat } from "./group-chats";
import { installContextMenus } from "./context-menu";
import { setLocale, t } from "./i18n";
import { writeDraftWords } from "./composer-drafts";
import { railCard } from "./rail-card";
import { closeMenu, openMenu } from "./ui";
import { core } from "./api";
vi.mock("./api", async original => ({ ...(await original<typeof import("./api")>()), core: vi.fn(async () => ({ turns: [] })) }));
vi.mock("./group-chats", () => ({ createRoomsSection: () => document.createElement("section"), openNewGroupChat: vi.fn() }));
import type { Member, MembersList } from "./types";

const member = (id: number, more: Partial<Member> = {}): Member => ({
  id, name: `成員${id}`, role: "", instructions: "", avatar: "", group_id: null, model: "", tools: null, position: id, created: 0, unread: false, waiting: false, preview: "", last_at: null, ...more,
});

const LIST: MembersList = {
  members: [
    member(0, { name: "拉斐爾", raphael: true }),
    member(1, { name: "進度官", role: "Raphael 專案", group_id: 10 }),
    member(2, { name: "文書", role: "資料整理", group_id: 10, waiting: true, preview: "移動 12 個檔案" }),
    member(3, { name: "日文老師", role: "N2 嚴格版", group_id: 20 }),
    member(4, { name: "行程管家", role: "信箱與行事曆", unread: true }),
  ],
  groups: [
    { id: 10, name: "專案", position: 0, sources: [] },
    { id: 20, name: "學習", position: 1, sources: [] },
  ],
};
const previews = new Map([[1, "第 17 號工單已開"], [2, "移動 12 個檔案"], [3, "今天的 10 題單字已送出"], [4, "明天 10:00 有會議"]]);
const view = (over: Partial<Parameters<typeof columnHTML>[0]> = {}) => ({
  list: LIST, current: 1, previews, folded: new Set<number>(), fresh: new Set<number>(), ...over,
});
const dom = (html: string): HTMLElement => {
  const div = document.createElement("div");
  div.innerHTML = html;
  return div;
};

describe("the column, drawn", () => {
  test("hidden members wait in the last folder and are brought back from their own menu", () => {
    const list = { ...LIST, members: LIST.members.map(m => m.id === 3 ? { ...m, hidden: true } : m) };
    const el = dom(columnHTML(view({ list })));
    const sections = [...el.querySelectorAll(".mb-sec")];
    const folder = sections[sections.length - 1]!;
    expect(folder.classList.contains("mb-hidden")).toBe(true);
    expect(folder.hasAttribute("data-empty")).toBe(false);
    expect(folder.querySelector(".mb-gname")?.textContent).toBe("已隱藏");
    expect([...folder.querySelectorAll("[data-member]")].map(row => row.getAttribute("data-member"))).toEqual(["3"]);
    expect(el.querySelectorAll('[data-member="3"]')).toHaveLength(1);
    expect(folder.querySelector("[data-hidden-rooms]")).not.toBeNull();
    expect((folder as HTMLElement).dataset.open).toBe("false");
    expect(folder.querySelector(".mb-gbody")!.hasAttribute("inert")).toBe(true);
    expect(folder.querySelector("[data-group-fold]")!.getAttribute("aria-expanded")).toBe("false");
    expect(dom(columnHTML(view())).querySelector(".mb-hidden")?.hasAttribute("data-empty")).toBe(true);
  });

  test("remembering a conversation never selects it while another page is visible", () => {
    const el = dom(columnHTML(view({active:false})));
    expect(el.querySelector('[aria-current="true"]')).toBeNull();
    expect(dom(columnHTML(view({active:true}))).querySelector('[aria-current="true"]')?.getAttribute('data-member')).toBe('1');
  });
  test("rows show no time, whatever the last message's timestamp", () => {
    for (const last_at of [new Date(2026, 9, 24, 13, 45).getTime(), null, NaN, 1e20]) expect(dom(memberRowHTML(member(1, { last_at }), view())).querySelector("time")).toBeNull();
  });

  test("the column lists slimes only: Raphael is in the list but never in the column", () => {
    const el = dom(columnHTML(view()));
    expect(el.querySelector('[data-member="0"], [data-member-more="0"], [data-member-item="0"]')).toBeNull();
    expect(el.querySelector(".mb-chief")).toBeNull();
    expect([...el.querySelectorAll<HTMLElement>("[data-member]")].map(row => Number(row.dataset.member))).toEqual([1, 2, 3, 4]);
    expect(dom(columnHTML(view({ list: { members: [member(0, { name: "拉斐爾", raphael: true })], groups: [] } }))).querySelector("[data-member]")).toBeNull();
  });

  test("the chief of staff leads the column as an ordinary row with its slime, once, and defaults and missing choices lead no one", () => {
    const ids = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>("[data-member]")].map(row => Number(row.dataset.member));
    const roster = (primary_id: number | null): MembersList => ({ ...LIST, team_context: { primary_id } as MembersList["team_context"] });
    for (const primary of [null, 0, 99]) expect(ids(dom(columnHTML(view({ list: roster(primary) }))))).toEqual([1, 2, 3, 4]);
    const el = dom(columnHTML(view({ list: roster(3) })));
    expect(ids(el)).toEqual([3, 1, 2, 4]);
    const chief = el.querySelector<HTMLElement>(".mb-chief")!;
    expect(el.firstElementChild?.querySelector(".mb-chief")).toBe(chief);
    expect(chief.classList.contains("mb-row")).toBe(true);
    expect(chief.dataset.member).toBe("3");
    expect(chief.querySelector("b")?.textContent).toBe("日文老師");
    expect(chief.querySelector(".av")!.getAttribute("style")).toBe("--av:40px");
    expect(chief.querySelector('.av.mb-av-slime')).not.toBeNull();
    expect(chief.querySelector(".mb-pin, time")).toBeNull();
    expect(el.querySelector('[data-member-more="3"]')).not.toBeNull();
    expect(el.querySelector('[data-group="20"] [data-member="3"]')).toBeNull();
    expect(el.querySelector('.mb-star')).toBeNull();
    expect(LIST.members[3].group_id).toBe(20);
  });

  test("a pinned chief is a tile and stands once", () => {
    const list = { ...LIST, members: LIST.members.map(m => m.id === 1 ? { ...m, pinned: true } : m), team_context: { primary_id: 1 } } as MembersList;
    const el = dom(columnHTML(view({ list })));
    expect(el.querySelector('.mb-pinned [data-member="1"]')).not.toBeNull();
    expect(el.querySelector('.mb-chief')?.getAttribute('data-member')).toBe('1');
    expect(el.querySelectorAll('[data-member="1"]')).toHaveLength(1);
    expect(el.querySelector('[data-member="0"]')).toBeNull();
  });

  test("each folder heading counts its members, and members in no folder get a heading once a folder exists", () => {
    const el = dom(columnHTML(view()));
    expect([...el.querySelectorAll(".mb-sec:not([data-empty]) .mb-gname")].map((n) => n.textContent)).toEqual(["專案", "學習", t("members.ungrouped")]);
    expect([...el.querySelectorAll(".mb-sec[draggable] .mb-gcount")].map((n) => n.textContent)).toEqual(["2", "1"]);
    expect(el.querySelector('[data-group="none"] .mb-gcount')).toBeNull();
    const loose = { members: LIST.members.map(m => ({ ...m, group_id: null })), groups: [] };
    expect(dom(columnHTML(view({ list: loose, folded: new Set([0]) }))).querySelector('[data-group="none"]')!.outerHTML).not.toMatch(/mb-ghead|data-open="false"/);
    const ids = (group: string) => [...el.querySelectorAll(`[data-group="${group}"] .mb-row`)].map((n) => (n as HTMLElement).dataset.member);
    expect(ids("10")).toEqual(["1", "2"]);
    expect(ids("20")).toEqual(["3"]);
    expect(ids("none")).toEqual(["4"]);
    expect(el.querySelector('[data-group="none"] [data-group-more]')).toBeNull();
    expect(el.querySelector('[data-group="10"] [data-group-more]')).not.toBeNull();
  });

  test("a row: the picture, the name, the reserved time and the last line", () => {
    const row = dom(columnHTML(view())).querySelector<HTMLElement>('[data-member="1"]')!;
    expect(row.querySelector(".mb-row-t b")!.textContent).toBe("進度官");
    expect(row.querySelector(".mb-row-t i")).toBeNull();
    expect(row.querySelector(".mb-row-p")!.textContent).toBe("第 17 號工單已開");
    expect(row.querySelector(".mb-row-p")!.classList.contains("is-wait")).toBe(false);
    expect(row.querySelector(".mb-dot")).toBeNull();
    expect(row.querySelector(".mb-av-slime svg.slime")).not.toBeNull();
  });

  test("a question that waits: the line in gold, 「等你處理：…」, and a gold dot", () => {
    const row = dom(columnHTML(view())).querySelector<HTMLElement>('[data-member="2"]')!;
    const line = row.querySelector(".mb-row-p")!;
    expect(line.textContent).toBe("等你處理：移動 12 個檔案");
    expect(line.classList.contains("is-wait")).toBe(true);
    expect(row.querySelector('.mb-dot.is-wait[aria-hidden="true"]')).not.toBeNull();
    expect(row.querySelector(".mb-dot[aria-label]")).toBeNull();
  });

  test("a waiting light speaks only when the member row has no waiting words", () => {
    const row = () => dom(columnHTML(view({ previews: new Map() }))).querySelector('[data-member="2"]')!;
    expect(row().querySelector(".mb-row-p")?.textContent).toBe(t("members.waitingShort"));
    expect(row().querySelector('.mb-dot[aria-hidden="true"]')).not.toBeNull();
    writeDraftWords("member:2:main", { text: "Tomorrow" });
    try {
      expect(row().querySelector(".mb-dot")?.getAttribute("aria-label")).toBe(t("members.waitingShort"));
    } finally { writeDraftWords("member:2:main"); }
  });

  test("a thread with news: a dot of the accent", () => {
    const row = dom(columnHTML(view())).querySelector<HTMLElement>('[data-member="4"]')!;
    expect(row.querySelector(".mb-dot.is-unread")!.getAttribute("aria-label")).toBe("有新訊息");
    expect(row.querySelector(".mb-row-p")!.classList.contains("is-wait")).toBe(false);
  });

  test("the open member's row is the current one; a new member's row fades in", () => {
    const el = dom(columnHTML(view({ current: 3, fresh: new Set([3]) })));
    expect(el.querySelector('[data-member="3"]')!.getAttribute("aria-current")).toBe("true");
    expect(el.querySelector('[data-member="1"]')!.getAttribute("aria-current")).toBe("false");
    expect(el.querySelector('[data-member-item="3"]')!.classList.contains("is-new")).toBe(true);
    expect(el.querySelector('[data-member-item="1"]')!.classList.contains("is-new")).toBe(false);
  });

  test("a folded group keeps its header, its body folded and out of the keyboard's way", () => {
    const el = dom(columnHTML(view({ folded: new Set([10]) })));
    const section = el.querySelector<HTMLElement>('[data-group="10"]')!;
    expect(section.dataset.open).toBe("false");
    expect(section.querySelector(".mb-gbody")!.hasAttribute("inert")).toBe(true);
    expect(section.querySelector("[data-group-fold]")!.getAttribute("aria-expanded")).toBe("false");
    expect(dom(columnHTML(view({ folded: new Set([0]) }))).querySelector<HTMLElement>('[data-group="none"]')!.dataset.open).toBe("false");
  });

});

describe("the column, used", () => {
  let host: ColumnHost & Record<string, ReturnType<typeof vi.fn>>;
  let stopContextMenus: () => void;
  beforeEach(() => {
    stopContextMenus = installContextMenus(document);
    document.body.innerHTML = "";
    localStorage.clear();
    host = {
      view: () => ({ list: LIST, current: 0, previews, fresh: new Set() }),
      select: vi.fn(), newMember: vi.fn(), newGroup: vi.fn(), moveMember: vi.fn(), deleteMember: vi.fn(),
      renameGroup: vi.fn(), editSources: vi.fn(), deleteGroup: vi.fn(), memberAction: vi.fn(),
    } as never;
  });
  afterEach(() => stopContextMenus());
  const mount = () => {
    const column = createMemberColumn(host);
    document.body.append(column.el);
    column.draw();
    return column;
  };

  test("a folder folded in the list stays folded in the rail", () => {
    localStorage.setItem("raphael.sidebar.folders", "[10]");
    document.documentElement.setAttribute("data-sidebar-collapsed", "");
    const column = mount();
    document.documentElement.removeAttribute("data-sidebar-collapsed");
    const folder = column.el.querySelector<HTMLElement>('.mb-sec[data-group="10"]')!;
    expect(folder.dataset.open).toBe("false");
    expect(folder.querySelector(".mb-gbody")!.hasAttribute("inert")).toBe(true);
    expect(column.el.querySelector<HTMLElement>('.mb-sec[data-group="20"]')!.dataset.open).toBe("true");
  });

  test("the hidden folder starts closed every time, opens on its header for the session, and is never stored open", () => {
    host.view = () => ({ list: { ...LIST, members: LIST.members.map(m => m.id === 3 ? { ...m, hidden: true } : m) }, current: 0, previews, fresh: new Set() });
    localStorage.setItem("raphael.sidebar.folders", "[-1,10]");
    const column = mount();
    const folder = (): HTMLElement => column.el.querySelector<HTMLElement>(".mb-hidden")!;
    expect(folder().dataset.open).toBe("false");
    expect(folder().querySelector(".mb-gbody")!.hasAttribute("inert")).toBe(true);
    folder().querySelector<HTMLElement>(".mb-gname")!.click();
    expect(folder().dataset.open).toBe("true");
    expect(folder().querySelector(".mb-gbody")!.hasAttribute("inert")).toBe(false);
    column.draw();
    expect(folder().dataset.open).toBe("true");
    folder().querySelector<HTMLElement>("[data-group-fold]")!.click();
    expect(folder().dataset.open).toBe("false");
    folder().querySelector<HTMLElement>("[data-group-fold]")!.click();
    document.body.innerHTML = "";
    const next = createMemberColumn(host);
    document.body.append(next.el);
    next.draw();
    expect(next.el.querySelector<HTMLElement>(".mb-hidden")!.dataset.open).toBe("false");
    expect(localStorage.getItem("raphael.sidebar.folders")).toBe("[-1,10]");
    next.el.querySelector<HTMLElement>('[data-group-fold="20"]')!.click();
    expect(JSON.parse(localStorage.getItem("raphael.sidebar.folders")!)).toEqual([10, 20]);
  });

  test("a click on a row opens that member's thread", () => {
    const column = mount();
    column.el.querySelector<HTMLElement>('[data-member="3"] .mb-row-t')!.click();
    expect(host.select).toHaveBeenCalledWith(3);
    column.el.querySelector<HTMLElement>('[data-member="4"]')!.click();
    expect(host.select).toHaveBeenLastCalledWith(4);
  });

  test("a member opened from elsewhere opens the folder that holds it and stands in the middle of the list, and a row already in view does not move", () => {
    localStorage.setItem("raphael.sidebar.folders", "[20]");
    const column = mount();
    const nav = column.el.querySelector<HTMLElement>(".mb-scroll")!;
    const box = (top: number, height: number): DOMRect => ({ top, bottom: top + height, height, left: 0, right: 240, width: 240, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    const tops: Record<string, number> = { "3": 900, "4": 800 };
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("mb-scroll")) return box(0, 400);
      const top = tops[this.dataset.member ?? ""];
      return top === undefined ? box(0, 0) : box(top - nav.scrollTop, 48);
    });
    expect(column.el.querySelector<HTMLElement>('.mb-sec[data-group="20"]')!.dataset.open).toBe("false");
    column.reveal(3);
    const folder = column.el.querySelector<HTMLElement>('.mb-sec[data-group="20"]')!;
    expect(folder.dataset.open).toBe("true");
    expect(folder.querySelector(".mb-gbody")!.hasAttribute("inert")).toBe(false);
    expect(folder.querySelector("[data-group-fold]")!.getAttribute("aria-expanded")).toBe("true");
    expect(JSON.parse(localStorage.getItem("raphael.sidebar.folders")!)).toEqual([]);
    expect(nav.scrollTop).toBe(900 + 24 - 200);
    column.reveal(4);
    expect(nav.scrollTop).toBe(900 + 24 - 200);
    rect.mockRestore();
  });

  test("a member opened whose row the list does not show leaves the list where it stands, and its folder opens", () => {
    localStorage.setItem("raphael.sidebar.folders", "[20]");
    const column = mount();
    const nav = column.el.querySelector<HTMLElement>(".mb-scroll")!;
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const height = this.classList.contains("mb-scroll") ? 400 : 0;
      return { top: height ? 100 : 0, bottom: height ? 500 : 0, height, left: 0, right: 0, width: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
    nav.scrollTop = 226;
    column.reveal(3);
    expect(nav.scrollTop).toBe(226);
    expect(column.el.querySelector<HTMLElement>('.mb-sec[data-group="20"]')!.dataset.open).toBe("true");
    rect.mockRestore();
  });

  test("search and plus stand side by side at the top, and search opens a card of every member and then 新增角色, each under its group's name", async () => {
    const column = mount();
    expect([...column.el.querySelectorAll(".mb-top [data-col]")].map(button => button.getAttribute("data-col"))).toEqual(["search", "add"]);
    expect(column.el.querySelector("input")).toBeNull();
    column.el.querySelector<HTMLElement>('[data-col="search"]')!.click();
    const card = document.querySelector<HTMLElement>("#app-popover.side-search")!;
    const input = card.querySelector<HTMLInputElement>(".side-search-input")!;
    expect(document.activeElement).toBe(input);
    const rows = () => [...card.querySelectorAll<HTMLElement>(".side-search-row")].map(row => row.dataset.member ?? (row.hasAttribute("data-search-new") ? "new" : ""));
    const names = () => [...card.querySelectorAll(".side-search-label")].map(label => label.textContent);
    expect(rows()).toEqual(["1", "2", "3", "4", "new"]);
    expect(names()).toEqual(["團隊", "指令"]);
    expect(card.querySelector('[data-member="1"] .side-search-main span')!.textContent).toBe("第 17 號工單已開");
    const commit = startComposition(input, "信箱");
    expect(rows()).toEqual(["1", "2", "3", "4", "new"]);
    expect(host.select).not.toHaveBeenCalled();
    commit();
    expect(rows()).toEqual(["4"]);
    expect(names()).toEqual(["團隊"]);
    input.value = "新增"; input.dispatchEvent(new Event("input"));
    expect(rows()).toEqual(["new"]);
    input.value = "沒有這個人"; input.dispatchEvent(new Event("input"));
    expect(rows()).toEqual([]);
    await vi.waitFor(() => expect(card.querySelector(".mb-none:only-child")?.textContent).toBe("沒有相符項目"));
    input.value = ""; input.dispatchEvent(new Event("input"));
    const lit = () => [...card.querySelectorAll<HTMLElement>(".side-search-row[data-lit]")].map(row => row.dataset.member ?? "new");
    expect(lit()).toEqual(["1"]);
    card.querySelector('[data-member="2"]')!.dispatchEvent(Object.assign(new Event("pointermove", { bubbles: true }), { movementX: 2, movementY: 0 }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(lit()).toEqual(["3"]);
    input.value = "老師"; input.dispatchEvent(new Event("input"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(host.select).toHaveBeenCalledWith(3);
    expect(document.getElementById("app-popover")).toBeNull();
    column.el.querySelector<HTMLElement>('[data-col="search"]')!.click();
    document.querySelector<HTMLElement>("#app-popover [data-search-new]")!.click();
    expect(host.newMember).toHaveBeenCalledWith(null);
    expect(document.getElementById("app-popover")).toBeNull();
  });

  test("the persistent plus tooltip follows language changes with its accessible label", () => {
    const column = mount();
    try {
      for (const locale of ["en", "ja", "zh-TW"]) {
        setLocale(locale); column.draw();
        const add = column.el.querySelector<HTMLElement>('[data-col="add"]')!;
        expect(add.title).toBe(t("members.add"));
        expect(add.getAttribute("aria-label")).toBe(add.title);
      }
    } finally { setLocale("zh-TW"); }
  });

  test("the search card from Ctrl+Shift+F opens a member and closes", () => {
    const column = mount(), anchor = document.createElement("button");
    document.body.append(anchor); column.openSearch(anchor);
    expect(document.activeElement).toBe(document.querySelector("#app-popover input"));
    expect(document.querySelector<HTMLElement>("#app-popover.side-search")!.style.left).not.toBe("");
    document.querySelector<HTMLButtonElement>('#app-popover [data-member="3"]')!.click();
    expect(host.select).toHaveBeenCalledWith(3);
    expect(document.getElementById("app-popover")).toBeNull();
  });

  test("＋ offers 新增角色 and 新增分組, and a group chat only once a chief of staff is there to be in it", () => {
    host.view = () => ({ list: { ...LIST, team_context: { primary_id: 1 } } as MembersList, current: 1, previews, fresh: new Set() });
    let column = mount();
    column.el.querySelector<HTMLElement>('[data-col="add"]')!.click();
    const items = [...document.querySelectorAll<HTMLElement>("#app-popover [data-pick]")];
    expect(items.map(b => b.dataset.pick)).toEqual(["member", "group", "group-chat", "member-store"]);
    items[0].click();
    expect(host.newMember).toHaveBeenCalled();
    column.el.remove(); closeMenu();
    host.view = () => ({ list: { members: [member(0, { name: "拉斐爾", raphael: true })], groups: [] }, current: 0, previews, fresh: new Set() });
    column = mount();
    column.el.querySelector<HTMLElement>('[data-col="add"]')!.click();
    expect([...document.querySelectorAll<HTMLElement>("#app-popover [data-pick]")].map(b => b.dataset.pick)).toEqual(["member", "group", "member-store"]);
  });

  test("every row of the plus menu has a mark of its own: the store is not drawn with the plus of 新增角色", () => {
    const column = mount();
    column.el.querySelector<HTMLElement>('[data-col="add"]')!.click();
    const drawings = [...document.querySelectorAll<HTMLElement>("#app-popover [data-pick]")].map(item => item.querySelector(".ck svg")?.innerHTML ?? "");
    expect(drawings.every(Boolean)).toBe(true);
    expect(new Set(drawings).size).toBe(drawings.length);
  });

  test("the plus menu retains group creation and opens the shared group chat creator", () => {
    host.view = () => ({ list: { ...LIST, team_context: { primary_id: 1 } } as MembersList, current: 1, previews, fresh: new Set() });
    const column = mount();
    column.el.querySelector<HTMLElement>('[data-col="add"]')!.click();
    document.querySelector<HTMLElement>('#app-popover [data-pick="group"]')!.click();
    expect(host.newGroup).toHaveBeenCalled();
    column.el.querySelector<HTMLElement>('[data-col="add"]')!.click();
    document.querySelector<HTMLElement>('#app-popover [data-pick="group-chat"]')!.click();
    expect(openNewGroupChat).toHaveBeenCalled();
  });

  test("a redrawn member keeps the menu and its submenu linked until close", () => {
    const column = mount(), trigger = column.el.querySelector<HTMLElement>('[data-member-more="1"]')!;
    const visible = column.el.querySelector<HTMLElement>('[data-member="1"]')!;
    visible.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2 }));
    const move = document.querySelector<HTMLElement>('#app-popover [data-pick="move"]')!;
    openMenu(move, [{ value: "other", label: "Other" }], "", vi.fn(), undefined, [], { placement: "beside" });
    writeDraftWords("member:1:main", { text: "New preview" });
    column.draw();
    expect(column.el.querySelector('[data-member="1"] .mb-row-p')?.textContent).toContain("New preview");
    expect(column.el.querySelector('[data-member-more="1"]')).toBe(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(trigger.getAttribute("aria-controls")).toBe("app-popover");
    expect(move.getAttribute("aria-controls")).toBe("app-submenu");
    host.view = () => ({ ...view(), list: { ...LIST, members: LIST.members.map(m => m.id === 1 ? { ...m, group_id: 20 } : m) } });
    column.draw();
    const moved = column.el.querySelector<HTMLElement>('[data-group="20"] [data-member-more="1"]')!;
    expect(moved.getAttribute("aria-expanded")).toBe("true");
    expect(moved.getAttribute("aria-controls")).toBe("app-popover");
    const row = column.el.querySelector<HTMLElement>('[data-group="20"] [data-member="1"]')!;
    expect(row).not.toBe(visible);
    expect(row.matches("[aria-expanded], [aria-controls]")).toBe(false);
    const escape = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    escape();
    expect(document.activeElement).toBe(move);
    escape();
    expect(document.activeElement).toBe(row);
    expect(moved.getAttribute("aria-expanded")).toBe("false");
    expect(moved.hasAttribute("aria-controls")).toBe(false);
  });

  test("a folder keeps its own fold state while its context menu is open", () => {
    localStorage.setItem("raphael.sidebar.folders", "[10]");
    const column = mount();
    const fold = column.el.querySelector<HTMLElement>('[data-group-fold="10"]')!;
    fold.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2 }));
    column.draw();
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(fold.hasAttribute("aria-controls")).toBe(false);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(document.activeElement).toBe(fold);
  });

  test("arrows keep the focused member as messages arrive and then reach the message", async () => {
    const column = mount();
    vi.mocked(core).mockResolvedValue({ turns: [{ id: 8, member_id: 1, question: "Raphael", text: "", created_at_ms: 1 }] });
    column.el.querySelector<HTMLElement>('[data-col="search"]')!.click();
    const card = document.querySelector<HTMLElement>("#app-popover")!, input = card.querySelector("input")!;
    input.value = "Raphael";
    input.dispatchEvent(new Event("input"));
    const chosen = card.querySelector<HTMLElement>('[data-member="1"]')!;
    const down = () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    Object.defineProperty(chosen, "offsetParent", { value: card });
    down();
    expect(document.activeElement).toBe(chosen);
    await vi.waitFor(() => expect(card.querySelector("[data-message-result]")).not.toBeNull());
    expect(document.activeElement).toBe(chosen);
    const message = card.querySelector<HTMLElement>('[data-message-result="8"]')!;
    Object.defineProperty(message, "offsetParent", { value: card });
    down();
    expect(document.activeElement).toBe(message);
    vi.mocked(core).mockResolvedValue({ turns: [] });
    closeMenu();
  });

  test("a row's menu is grouped into sections, ending with 刪除, and a right click gives the same", () => {
    const column = mount();
    column.el.querySelector<HTMLElement>('[data-member-more="2"]')!.click();
    const menu = document.querySelector<HTMLElement>("#app-popover")!;
    expect([...menu.children].map(node => node.matches('[role="separator"]') ? "|" : (node as HTMLElement).dataset.pick)).toEqual(["pin", "move", "unread", "|", "edit", "|", "export-template", "|", "hide", "delete"]);
    expect(menu.querySelector('[data-pick="delete"]')!.classList.contains("danger")).toBe(true);
    closeMenu();
    column.el.querySelector<HTMLElement>('[data-member-more="2"]')!.click();
    document.querySelector<HTMLElement>('#app-popover [data-pick="delete"]')!.click();
    expect(host.deleteMember).toHaveBeenCalledWith(2);
    column.el.querySelector<HTMLElement>('[data-member-more="2"]')!.click();
    document.querySelector<HTMLElement>('#app-popover [data-pick="hide"]')!.click();
    expect(host.memberAction).toHaveBeenCalledWith(2, "hide");
    column.el.querySelector('[data-member="1"]')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 40, clientY: 50 }));
    document.querySelector<HTMLElement>('#app-popover [data-pick="move"]')!.click();
    expect(host.moveMember).toHaveBeenCalledWith(1, null, document.querySelector('#app-popover [data-pick="move"]'));
  });

  test("only the chief's menu hands the role on, with 換成其他角色 last, it is a slime's menu otherwise, and Raphael has none", () => {
    const shape = () => [...document.querySelector("#app-popover")!.children].map(node => node.matches('[role="separator"]') ? "|" : (node as HTMLElement).dataset.pick);
    host.view = () => ({ list: { ...LIST, team_context: { primary_id: 1 } } as MembersList, current: 1, previews, fresh: new Set() });
    const column = mount();
    column.el.querySelector<HTMLElement>('[data-member-more="1"]')!.click();
    expect(shape()).toEqual(["pin", "unread", "|", "edit", "|", "export-template", "|", "hide", "delete", "|", "primary"]);
    expect(document.querySelector('#app-popover [data-pick="primary"]')!.textContent).toBe("換成其他角色");
    document.querySelector<HTMLElement>('#app-popover [data-pick="primary"]')!.click();
    expect(host.memberAction).toHaveBeenCalledWith(1, "primary");
    closeMenu();
    column.el.querySelector<HTMLElement>('[data-member-more="2"]')!.click();
    expect(shape()).not.toContain("primary");
    closeMenu();
    expect(column.el.querySelector('[data-member-more="0"]')).toBeNull();
    expect(column.menu(0, column.el)).toBeUndefined();
    expect(document.getElementById("app-popover")).toBeNull();
    column.el.remove();
    host.view = () => ({ list: { members: [member(0, { raphael: true }), member(1, { name: "進度官" })], groups: [], team_context: { primary_id: 1 } } as unknown as MembersList, current: 1, previews, fresh: new Set() });
    mount().el.querySelector<HTMLElement>('[data-member-more="1"]')!.click();
    expect(shape()).not.toContain("primary");
  });

  describe("a pinned tile's menu", () => {
    const shape = () => [...document.querySelector("#app-popover")!.children].map(node => node.matches('[role="separator"]') ? "|" : (node as HTMLElement).dataset.pick);
    const pinned = (...ids: number[]) => { host.view = () => ({ list: { ...LIST, members: LIST.members.map(m => ids.includes(m.id) ? { ...m, pinned: true } : m) }, current: 0, previews, fresh: new Set() }); };

    test("the pinned member's menu reads 取消釘選, 標為未讀, a line, then 換成其他角色 last, each with its own icon", () => {
      pinned(3);
      const column = mount();
      column.el.querySelector<HTMLElement>('.mb-pinned [data-member-more="3"]')!.click();
      expect(shape()).toEqual(["pin", "unread", "|", "edit", "|", "export-template", "|", "hide", "delete", "|", "replace-pinned"]);
      const items = [...document.querySelectorAll<HTMLElement>("#app-popover [data-pick]")];
      expect(items.map(item => item.textContent!.trim())).toEqual(["取消釘選", "標為未讀", "編輯", "分享為範本", "隱藏", "刪除", "換成其他角色"]);
      expect(items.every(item => item.querySelector(".ck svg.i"))).toBe(true);
      expect(shape()).not.toContain("move");
      expect(document.querySelector("#app-popover")!.textContent).not.toMatch(/ID|id/);
      document.querySelector<HTMLElement>('#app-popover [data-pick="replace-pinned"]')!.click();
      expect(host.memberAction).toHaveBeenCalledWith(3, "replace-pinned");
    });

    test("a row in a folder says 釘選 where the tile says 取消釘選, with the same family of icons", () => {
      pinned(3);
      const column = mount();
      column.el.querySelector<HTMLElement>('[data-member-more="2"]')!.click();
      const row = [...document.querySelectorAll<HTMLElement>("#app-popover [data-pick]")];
      expect(row.slice(0, 3).map(item => item.textContent!.trim())).toEqual(["釘選", "移到分組", "標為未讀"]);
      const unreadIcon = row[2].querySelector(".ck")!.innerHTML;
      closeMenu();
      column.el.querySelector<HTMLElement>('.mb-pinned [data-member-more="3"]')!.click();
      const tile = [...document.querySelectorAll<HTMLElement>("#app-popover [data-pick]")];
      expect(tile[1].querySelector(".ck")!.innerHTML).toBe(unreadIcon);
      expect(tile[0].querySelector(".ck")!.innerHTML).not.toBe(row[0].querySelector(".ck")!.innerHTML);
    });

    test("without a member to put in its place the tile does not offer 換成其他角色, and the primary's own tile keeps handing the primary on", () => {
      host.view = () => ({ list: { members: [member(0, { name: "拉斐爾", raphael: true }), member(1, { pinned: true }), member(2, { pinned: true })], groups: [] }, current: 1, previews, fresh: new Set() });
      let column = mount();
      column.el.querySelector<HTMLElement>('.mb-pinned [data-member-more="2"]')!.click();
      expect(shape()).not.toContain("replace-pinned");
      column.el.remove(); closeMenu();
      host.view = () => ({ list: { ...LIST, team_context: { primary_id: 1 }, members: LIST.members.map(m => m.id === 1 ? { ...m, pinned: true } : m) } as MembersList, current: 0, previews, fresh: new Set() });
      column = mount();
      column.el.querySelector<HTMLElement>('.mb-pinned [data-member-more="1"]')!.click();
      expect(shape().slice(-2)).toEqual(["|", "primary"]);
      expect(shape()).not.toContain("replace-pinned");
    });

    test("a hidden pinned member is a row of the hidden folder, not a tile, and keeps the row's menu", () => {
      host.view = () => ({ list: { ...LIST, members: LIST.members.map(m => m.id === 3 ? { ...m, pinned: true, hidden: true } : m) }, current: 0, previews, fresh: new Set() });
      const column = mount();
      expect(column.el.querySelector(".mb-tile")).toBeNull();
      column.el.querySelector<HTMLElement>('[data-member-more="3"]')!.click();
      expect(shape()).not.toContain("replace-pinned");
    });
  });

  test("a group's menu gives 重新命名, 進度來源 and 刪除", () => {
    const column = mount();
    column.el.querySelector<HTMLElement>('[data-group-more="10"]')!.click();
    expect([...document.querySelectorAll("#app-popover [data-pick]")].map((b) => b.textContent)).toEqual(["重新命名", "進度來源", "刪除"]);
    document.querySelector<HTMLElement>('#app-popover [data-pick="rename"]')!.click();
    expect(host.renameGroup).toHaveBeenCalledWith(10);
  });

  test("a group folds and opens where it is", () => {
    const column = mount();
    const fold = column.el.querySelector<HTMLElement>('[data-group-fold="10"]')!;
    fold.click();
    expect(column.el.querySelector<HTMLElement>('[data-group="10"]')!.dataset.open).toBe("false");
    column.draw();
    expect(column.el.querySelector<HTMLElement>('[data-group="10"]')!.dataset.open).toBe("false");
    column.el.querySelector<HTMLElement>('[data-group-fold="10"]')!.click();
    expect(column.el.querySelector<HTMLElement>('[data-group="10"]')!.dataset.open).toBe("true");
  });

  test("the whole group heading folds except its menu and a completed drag", () => {
    const column = mount();
    const section = column.el.querySelector<HTMLElement>('[data-group="10"]')!;
    const name = section.querySelector<HTMLElement>('.mb-gname')!;
    name.click(); expect(section.dataset.open).toBe('false');
    section.querySelector<HTMLElement>('[data-group-more]')!.click();
    expect(section.dataset.open).toBe('false');
    document.querySelector<HTMLElement>('#app-popover [data-pick=rename]')!.click();
    name.click(); expect(section.dataset.open).toBe('true');
    name.dispatchEvent(new Event('dragstart', { bubbles: true, cancelable: true }));
    name.dispatchEvent(new Event('dragend', { bubbles: true }));
    name.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); expect(section.dataset.open).toBe('true');
    name.dispatchEvent(new Event('dragstart', { bubbles: true, cancelable: true }));
    name.dispatchEvent(new Event('dragend', { bubbles: true }));
    section.querySelector<HTMLElement>('[data-group-fold]')!.click(); expect(section.dataset.open).toBe('false');
  });

  test("a row drag closes the rail card before the column takes the drag", () => {
    const column = mount(), nav = document.createElement("nav");
    document.body.append(nav); nav.append(column.el);
    const hide = railCard(nav), root = document.documentElement;
    root.setAttribute("data-sidebar-collapsed", "");
    root.setAttribute("data-keys", "");
    const row = nav.querySelector<HTMLElement>('[data-member="1"]')!, card = nav.querySelector<HTMLElement>(".rail-card")!;
    row.querySelector(".av")!.getBoundingClientRect = () => new DOMRect(26, 129, 36, 36);
    nav.querySelector(".mb-scroll")!.getBoundingClientRect = () => new DOMRect(0, 100, 88, 400);
    try {
      row.focus();
      expect(card.hidden).toBe(false);
      row.dispatchEvent(new Event("dragstart", { bubbles: true, cancelable: true }));
      expect(row.closest(".is-dragged")).not.toBeNull();
      expect(card.hidden).toBe(true);
      row.dispatchEvent(new Event("dragend", { bubbles: true }));
    } finally {
      hide();
      root.removeAttribute("data-sidebar-collapsed");
      root.removeAttribute("data-keys");
    }
  });

  test("member drops and folder reorder use the shared persistence callbacks", () => {
    const column = mount();
    host.dropMember = vi.fn().mockResolvedValue(undefined);
    host.reorderGroup = vi.fn().mockResolvedValue(undefined);
    const place = (selector: string, top: number, height: number): void => {
      column.el.querySelector<HTMLElement>(selector)!.getBoundingClientRect = () => ({ top, bottom: top + height, height, left: 0, right: 240, width: 240, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    };
    place('[data-group="10"] [data-member-item="1"]', 100, 40);
    place('[data-group="10"]', 60, 160);
    place('[data-group="20"]', 240, 120);
    const drag = (source: string, destination: string, clientY: number): void => {
      column.el.querySelector(source)!.dispatchEvent(new Event("dragstart", { bubbles: true, cancelable: true }));
      column.el.querySelector(destination)!.dispatchEvent(new MouseEvent("dragover", { bubbles: true, cancelable: true, clientY }));
      expect(column.el.querySelector<HTMLElement>(".mb-drop-line")?.hidden).toBe(false);
      expect(column.el.querySelector(".is-drop-target")).toBeNull();
      column.el.querySelector(destination)!.dispatchEvent(new MouseEvent("drop", { bubbles: true, cancelable: true, clientY }));
    };
    drag('[data-member-item="3"]', '[data-group="10"] [data-member-item="1"]', 105);
    expect(host.dropMember).toHaveBeenCalledWith(3, 10, 1);
    drag('[data-group="20"] .mb-gname', '[data-group="10"] .mb-gname', 70);
    expect(host.reorderGroup).toHaveBeenCalledWith(20, 10);
    expect(column.el.querySelector(".is-dragged")).toBeNull();
  });
});

describe("the line that says where a dragged row lands", () => {
  let host: ColumnHost & Record<string, ReturnType<typeof vi.fn>>;
  let stopContextMenus: () => void;
  beforeEach(() => {
    stopContextMenus = installContextMenus(document);
    document.body.innerHTML = "";
    localStorage.clear();
    host = {
      view: () => ({ list: LIST, current: 0, previews, fresh: new Set() }),
      select: vi.fn(), newMember: vi.fn(), newGroup: vi.fn(), moveMember: vi.fn(), deleteMember: vi.fn(),
      renameGroup: vi.fn(), editSources: vi.fn(), deleteGroup: vi.fn(), memberAction: vi.fn(),
      dropMember: vi.fn().mockResolvedValue(undefined), reorderGroup: vi.fn().mockResolvedValue(undefined),
    } as never;
  });
  afterEach(() => stopContextMenus());
  const mount = () => {
    const column = createMemberColumn(host);
    document.body.append(column.el);
    column.draw();
    const place = (selector: string, top: number, height: number): void => {
      column.el.querySelector<HTMLElement>(selector)!.getBoundingClientRect = () => ({ top, bottom: top + height, height, left: 0, right: 240, width: 240, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    };
    place('[data-group="10"]', 60, 110); place('[data-group="10"] [data-member-item="1"]', 90, 40); place('[data-group="10"] [data-member-item="2"]', 130, 40);
    place('[data-group="20"]', 180, 70); place('[data-group="20"] [data-member-item="3"]', 210, 40);
    place('[data-group="none"]', 260, 70); place('[data-group="none"] [data-member-item="4"]', 290, 40);
    return column;
  };
  const carry = (column: ReturnType<typeof mount>, source: string, destination: string, clientY: number) => {
    column.el.querySelector(source)!.dispatchEvent(new Event("dragstart", { bubbles: true, cancelable: true }));
    const over = new MouseEvent("dragover", { bubbles: true, cancelable: true, clientY });
    column.el.querySelector(destination)!.dispatchEvent(over);
    const line = column.el.querySelector<HTMLElement>(".mb-drop-line");
    const shown = !!line && !line.hidden;
    column.el.querySelector(destination)!.dispatchEvent(new MouseEvent("drop", { bubbles: true, cancelable: true, clientY }));
    return { shown, allowed: over.defaultPrevented };
  };

  test("is drawn only where a drop changes something: the row's own place draws none and lets nothing land", () => {
    const column = mount();
    expect(carry(column, '[data-member-item="1"]', '[data-group="10"] [data-member-item="2"]', 135)).toEqual({ shown: false, allowed: false });
    expect(host.dropMember).not.toHaveBeenCalled();
    expect(carry(column, '[data-member-item="1"]', '[data-group="10"] [data-member-item="2"]', 165)).toEqual({ shown: true, allowed: true });
    expect(host.dropMember).toHaveBeenCalledWith(1, 10, undefined);
  });

  test("is drawn wherever a member goes to another folder, and the drop there is the one the line shows", () => {
    const column = mount();
    expect(carry(column, '[data-member-item="1"]', '[data-group="20"] [data-member-item="3"]', 215)).toEqual({ shown: true, allowed: true });
    expect(host.dropMember).toHaveBeenLastCalledWith(1, 20, 3);
    expect(carry(column, '[data-member-item="2"]', '[data-group="none"] [data-member-item="4"]', 330)).toEqual({ shown: true, allowed: true });
    expect(host.dropMember).toHaveBeenLastCalledWith(2, null, undefined);
  });

  test("a folder is drawn a line only where it would stand elsewhere", () => {
    const column = mount();
    expect(carry(column, '[data-group="10"] .mb-gname', '[data-group="20"]', 185)).toEqual({ shown: false, allowed: false });
    expect(host.reorderGroup).not.toHaveBeenCalled();
    expect(carry(column, '[data-group="10"] .mb-gname', '[data-group="20"]', 240)).toEqual({ shown: true, allowed: true });
    expect(host.reorderGroup).toHaveBeenCalledWith(10, null);
  });
});

describe("words not yet sent (R-SIDE-05)", () => {
  beforeEach(() => { localStorage.clear(); setLocale("zh-TW"); });

  test("a member's row shows the words waiting in its composer, then its last line again once they go", () => {
    writeDraftWords("member:1:main", { text: "還沒送出的\n  第二行" });
    const line = dom(memberRowHTML(member(1), view())).querySelector(".mb-row-p")!;
    expect(line.textContent).toBe(t("members.draft", { p0: "還沒送出的 第二行" }));
    expect(line.classList.contains("is-draft")).toBe(true);
    writeDraftWords("member:1:main");
    const back = dom(memberRowHTML(member(1), view())).querySelector(".mb-row-p")!;
    expect(back.textContent).toBe("第 17 號工單已開");
    expect(back.classList.contains("is-draft")).toBe(false);
  });

  test("a draft stands in place of a waiting question's line, and a quote alone or spaces are no words", () => {
    writeDraftWords("member:2:main", { text: "   ", quote: { text: "引用" } });
    expect(dom(memberRowHTML(LIST.members[2], view())).querySelector(".mb-row-p")!.classList.contains("is-wait")).toBe(true);
    writeDraftWords("member:2:main", { text: "回覆它" });
    const line = dom(memberRowHTML(LIST.members[2], view())).querySelector(".mb-row-p")!;
    expect(line.textContent).toBe(t("members.draft", { p0: "回覆它" }));
    expect(line.classList.contains("is-wait")).toBe(false);
  });

  test("a pinned tile keeps the line a row would show, for the rail's card (R-SIDE-10)", () => {
    const tile = (more: Partial<Member> = {}, last = ""): string => {
      const list = { members: [member(0, { raphael: true }), member(1, { pinned: true, ...more })], groups: [] };
      return dom(columnHTML(view({ list, previews: new Map([[1, last]]) }))).querySelector<HTMLElement>(".mb-tile")!.dataset.line!;
    };
    expect(tile()).toBe("");
    expect(tile({}, '回他\n"OK" & 明天見')).toBe('回他 "OK" & 明天見');
    expect(tile({ waiting: true }, "移動 12 個檔案")).toBe(t("members.waiting", { p0: "移動 12 個檔案" }));
    writeDraftWords("member:1:main", { text: "還沒送出" });
    expect(tile({ waiting: true }, "移動 12 個檔案")).toBe(t("members.draft", { p0: "還沒送出" }));
  });

  test("typing in a composer redraws only its row's line in the mounted column", () => {
    const host = { view: () => ({ list: LIST, current: 1, previews, fresh: new Set() }), select: vi.fn(), newMember: vi.fn(), newGroup: vi.fn(),
      moveMember: vi.fn(), deleteMember: vi.fn(), renameGroup: vi.fn(), editSources: vi.fn(), deleteGroup: vi.fn(), memberAction: vi.fn() } as never;
    const column = createMemberColumn(host);
    document.body.append(column.el);
    column.draw();
    const row = column.el.querySelector<HTMLElement>('.mb-row[data-member="1"]')!;
    const other = column.el.querySelector<HTMLElement>('.mb-row[data-member="3"]')!;
    writeDraftWords("member:1:main", { text: "打字中" });
    expect(column.el.querySelector('.mb-row[data-member="1"]')).toBe(row);
    expect(column.el.querySelector('.mb-row[data-member="3"]')).toBe(other);
    expect(row.querySelector(".mb-row-p")!.textContent).toBe(t("members.draft", { p0: "打字中" }));
    writeDraftWords("member:1:main");
    expect(row.querySelector(".mb-row-p")!.textContent).toBe("第 17 號工單已開");
    column.el.remove();
  });
});

describe("a menu item that destroys", () => {
  const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve));
  const words = { title: "移除「pstack」？", hint: "移除後就不能再用它，也無法復原。", action: "移除" };
  const opened = (): { anchor: HTMLButtonElement; picked: Mock<(id: string, row: HTMLElement) => void> } => {
    const anchor = document.createElement("button");
    anchor.setAttribute("aria-label", "更多");
    document.body.append(anchor);
    anchor.focus();
    const picked = vi.fn<(id: string, row: HTMLElement) => void>();
    openActions(anchor, [{ id: "refresh", label: "更新" }, { id: "delete", label: "移除", icon: "trash", ask: words, danger: true }], picked);
    return { anchor, picked };
  };
  const item = (id: string): HTMLElement => document.querySelector<HTMLElement>(`#app-popover [data-pick="${id}"]`)!;
  const dialog = (): HTMLElement | null => document.querySelector<HTMLElement>(".mb-dialog.mb-delete");
  afterEach(() => { closeMenu(); document.body.innerHTML = ""; });

  test("its press closes the menu and opens the confirmation, asks nowhere in the menu and does nothing yet", () => {
    const { picked } = opened();
    expect(item("delete").textContent).toBe("移除");
    expect(item("delete").classList.contains("danger")).toBe(true);
    item("delete").click();
    expect(document.getElementById("app-popover")).toBeNull();
    expect(dialog()?.querySelector("h2")?.textContent).toBe("移除「pstack」？");
    expect(dialog()?.querySelector(".mb-dlg-body")?.textContent).toBe("移除後就不能再用它，也無法復原。");
    expect(dialog()?.querySelector('[data-dlg="delete"]')?.textContent).toBe("移除");
    expect(dialog()?.querySelector('[data-dlg="cancel"]')?.textContent).toBe("取消");
    expect(document.querySelector("[data-asking], [data-ask]")).toBeNull();
    expect(picked).not.toHaveBeenCalled();
  });

  test("Cancel and Escape leave everything as it was, and the focus goes back to what opened the menu", async () => {
    const { anchor, picked } = opened();
    item("delete").click();
    dialog()!.querySelector<HTMLElement>('[data-dlg="cancel"]')!.click();
    await settle();
    expect(dialog()).toBeNull();
    expect(picked).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(anchor);
    openActions(anchor, [{ id: "delete", label: "移除", icon: "trash", ask: words }], picked);
    item("delete").click();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await settle();
    expect(dialog()).toBeNull();
    expect(picked).not.toHaveBeenCalled();
  });

  test("only the confirmation picks the item, once", async () => {
    const { picked } = opened();
    item("delete").click();
    dialog()!.querySelector<HTMLElement>('[data-dlg="delete"]')!.click();
    await settle();
    expect(picked).toHaveBeenCalledTimes(1);
    expect(picked.mock.calls[0]![0]).toBe("delete");
    expect(dialog()).toBeNull();
  });

  test("an item without words is picked by its own press, as before", () => {
    const { picked } = opened();
    item("refresh").click();
    expect(picked).toHaveBeenCalledTimes(1);
    expect(picked.mock.calls[0]![0]).toBe("refresh");
    expect(dialog()).toBeNull();
  });
});

describe("a destroying menu item", () => {
  const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve));
  afterEach(() => { closeMenu(); document.body.innerHTML = ""; });

  test("opens a red confirmation from one destructive item and only runs after confirmation", async () => {
    const anchor = document.createElement("button");
    document.body.append(anchor);
    const run = vi.fn();
    openActions(anchor, [{ id: "confirm", label: "刪除", icon: "trash", ask: { title: "刪除「午餐」？", hint: "此操作無法復原。", action: "刪除" }, danger: true }], () => run());
    const item = document.querySelector<HTMLElement>("#app-popover [data-pick]")!;
    expect(item.textContent).toBe("刪除");
    expect(item.classList.contains("danger")).toBe(true);
    item.click();
    expect(document.getElementById("app-popover")).toBeNull();
    expect(document.querySelector(".mb-delete h2")?.textContent).toBe("刪除「午餐」？");
    expect(run).not.toHaveBeenCalled();
    document.querySelector<HTMLElement>('.mb-delete [data-dlg="cancel"]')!.click();
    await settle();
    expect(run).not.toHaveBeenCalled();
    openActions(anchor, [{ id: "confirm", label: "刪除", icon: "trash", ask: { title: "刪除「午餐」？", hint: "此操作無法復原。", action: "刪除" }, danger: true }], () => run());
    document.querySelector<HTMLElement>("#app-popover [data-pick]")!.click();
    document.querySelector<HTMLElement>('.mb-delete [data-dlg="delete"]')!.click();
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
