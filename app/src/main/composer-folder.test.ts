// @vitest-environment happy-dom
import { beforeEach, expect, test, vi } from "vitest";
import type { BrainSettings, FolderInfo, MainEvent } from "./types";

const api = vi.hoisted(() => ({
  settingsGet: vi.fn(), settingsSet: vi.fn(), folderInfo: vi.fn(), memberFolder: vi.fn(),
  switchBranch: vi.fn(), pickOutputFolder: vi.fn(),
}));
vi.mock("./api", () => api);

import { mountComposerFolder } from "./composer-folder";
import { setLocale } from "./i18n";
import { closeMenu } from "./ui";

const repo = "C:\\Example\\Repo", plain = "C:\\Example\\Notes", own = "C:\\Example\\Members\\3", added = "C:\\Example\\New";
const info = (path: string, branch = "main"): FolderInfo => ({
  path, name: path.split("\\").pop()!, exists: true, git: path === repo,
  branch: path === repo ? branch : "", branches: path === repo ? ["draft", "main"] : [],
});
let settings: Partial<BrainSettings>;
let gitBranch: string;
const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const find = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const rows = (menu = "#app-popover") => [...document.querySelectorAll<HTMLElement>(`${menu} [role="menuitemradio"]`)];
const branch = () => find("#app-popover [aria-haspopup='menu']");
const branchDetail = () => branch()?.querySelector(".menu-action-detail")?.textContent;
const choose = async (index: number, menu?: string) => { rows(menu)[index].click(); await flush(); };
const openFolder = async () => { find("#folder").click(); await flush(); };
const openBranch = async () => { await openFolder(); branch().click(); };

async function mount() {
  document.body.innerHTML = '<button id="folder" aria-expanded="false"><span></span></button>';
  mountComposerFolder(find("#folder"), () => ({ id: 3 }));
  await flush();
}

beforeEach(() => {
  closeMenu();
  setLocale("zh-TW");
  vi.resetAllMocks();
  gitBranch = "main";
  settings = { project_folders: [repo, plain], member_work_folder: { "7": plain } };
  api.settingsGet.mockImplementation(async () => ({ settings }));
  api.settingsSet.mockImplementation(async (key, value) => {
    settings = { ...settings, [key]: value };
    if (key === "project_folders") {
      settings.member_work_folder = Object.fromEntries(Object.entries(settings.member_work_folder ?? {}).filter(([, path]) => value.includes(path)));
    }
    return { settings };
  });
  api.folderInfo.mockImplementation(async path => info(path, gitBranch));
  api.switchBranch.mockImplementation(async (path, next) => { gitBranch = next; return info(path, next); });
  api.memberFolder.mockResolvedValue({ path: own });
  api.pickOutputFolder.mockResolvedValue(null);
});

test("the folder menu orders choices and actions and keeps the member's own folder private", async () => {
  await mount();
  expect(find("#folder").textContent).toBe("選擇資料夾");
  expect(find("#folder").getAttribute("aria-label")).toBe("選擇資料夾");
  await openFolder();
  expect([...find("#app-popover").children].map(row => row.textContent)).toEqual(
    ["不選資料夾", "最近", "RepoNotes", "", "開啟資料夾…"],
  );
  expect(find("#app-popover").textContent).not.toContain(own);
  expect(api.memberFolder).not.toHaveBeenCalled();
  expect(rows()[0].getAttribute("aria-checked")).toBe("true");
  await choose(1);
  expect(api.settingsSet).toHaveBeenLastCalledWith("member_work_folder", { "3": repo, "7": plain });
  await openFolder();
  expect(rows()[1].getAttribute("aria-checked")).toBe("true");
  expect(find("#app-popover").lastElementChild?.textContent).toBe("分支main");
  await choose(0);
  expect(api.settingsSet).toHaveBeenLastCalledWith("member_work_folder", { "7": plain });
  await openFolder();
  expect(branch()).toBeNull();
});

test("a refused folder choice keeps the saved button and menu selection", async () => {
  settings.member_work_folder = { "3": repo };
  await mount(); await openFolder();
  api.settingsSet.mockRejectedValueOnce(new Error("refused"));
  await choose(2);
  expect(api.settingsSet).toHaveBeenCalledWith("member_work_folder", { "3": plain });
  expect(find("#folder").textContent).toBe("Repo");
  await openFolder();
  expect(rows().map(row => row.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
});

test("the branch submenu switches local branches and shows Git's refusal", async () => {
  settings.member_work_folder = { "3": repo };
  await mount();
  await openBranch();
  expect(rows("#app-submenu").map(row => [row.textContent, row.getAttribute("aria-checked")])).toEqual([["draft", "false"], ["main", "true"]]);
  api.switchBranch.mockRejectedValueOnce(new Error("error: Your local changes would be overwritten"));
  await choose(0, "#app-submenu");
  expect(document.querySelector(".toast")?.textContent).toContain("error: Your local changes would be overwritten");
  await openBranch();
  await choose(0, "#app-submenu");
  expect(api.switchBranch).toHaveBeenLastCalledWith(repo, "draft");
  await openFolder();
  expect(branchDetail()).toBe("draft");
});

test("a switch whose answer failed shows the branch Git really left the folder on, in the owner's words", async () => {
  settings.member_work_folder = { "3": repo };
  await mount();
  await openBranch();
  gitBranch = "draft";
  api.switchBranch.mockRejectedValueOnce(new Error("[-32603] Git did not finish switching branches in time"));
  await choose(0, "#app-submenu");
  expect(document.querySelector(".toast")?.textContent).toContain("Git 太久沒有完成切換");
  await openBranch();
  expect(branchDetail()).toBe("draft");
  api.switchBranch.mockRejectedValueOnce(new Error("[-32602] This repository runs its own Git filters. Switch branches in your own terminal."));
  await choose(1, "#app-submenu");
  expect([...document.querySelectorAll(".toast")].map(toast => toast.textContent).join(" ")).toContain("自己的 Git 過濾器");
});

test("a branch another worktree holds is named by that folder in one short line, not Git's whole path", async () => {
  settings.member_work_folder = { "3": repo };
  await mount();
  for (const words of ["is already used by worktree at", "is already checked out at"]) {
    document.querySelectorAll(".toast").forEach(toast => toast.remove());
    await openBranch();
    api.switchBranch.mockRejectedValueOnce(new Error(`[-32602] fatal: 'draft' ${words} 'D:/Example/Repo/.worktrees/draft-work'`));
    await choose(0, "#app-submenu");
    expect(document.querySelector(".toast")?.textContent).toBe("這個分支已在「draft-work」資料夾使用中，不能在這裡切換。");
  }
});

test("a failed switch whose re-read also fails keeps the known branch to try again", async () => {
  settings.member_work_folder = { "3": repo };
  await mount();
  await openBranch();
  api.folderInfo.mockRejectedValue(new Error("[-32603] Git did not respond within five seconds"));
  api.switchBranch.mockRejectedValueOnce(new Error("[-32603] Git did not finish switching branches in time"));
  await choose(0, "#app-submenu");
  await openFolder();
  expect(branchDetail()).toBe("main");
});

test("a second branch press while Git still switches starts nothing", async () => {
  settings.member_work_folder = { "3": repo };
  await mount();
  let finish!: (value: FolderInfo) => void;
  api.switchBranch.mockReturnValueOnce(new Promise<FolderInfo>(resolve => { finish = resolve; }));
  await openBranch();
  await choose(0, "#app-submenu");
  await openBranch();
  await choose(0, "#app-submenu");
  expect(api.switchBranch).toHaveBeenCalledTimes(1);
  gitBranch = "draft";
  finish(info(repo, gitBranch));
  await flush();
  await openFolder();
  expect(branchDetail()).toBe("draft");
});

test("without the Git CLI the composer shows the branch with no choices", async () => {
  settings.member_work_folder = { "3": repo };
  api.folderInfo.mockImplementation(async path => ({ ...info(path), branches: [] }));
  await mount();
  await openBranch();
  expect(branchDetail()).toBe("main");
  expect(rows("#app-submenu")).toEqual([]);
});

test("a picked project is added and selected immediately and cancellation writes nothing", async () => {
  await mount();
  await openFolder();
  find('[data-action="0"]').click(); await flush();
  expect(api.settingsSet).not.toHaveBeenCalled();
  api.pickOutputFolder.mockResolvedValue(added);
  await openFolder();
  find('[data-action="0"]').click(); await flush();
  expect(api.settingsSet.mock.calls).toEqual([
    ["project_folders", [repo, plain, added]],
    ["member_work_folder", { "3": added, "7": plain }],
  ]);
  expect(find("#folder").textContent).toBe("New");
});

test("the ordinary remove icon asks before forgetting only its project", async () => {
  settings.member_work_folder = { "3": repo, "7": plain };
  await mount();
  await openFolder();
  const remove = () => find('.menu-choice-row .menu-secondary');
  expect(remove().classList.contains("danger")).toBe(false);
  expect(remove().getAttribute("aria-label")).toBe("移除 Repo");
  remove().click();
  expect(find("#app-popover")).toBeNull();
  expect(find(".mb-delete p").textContent).toBe("只會從清單移除，資料夾和裡面的檔案都不會刪除。");
  expect(find(".mb-delete [data-dlg='delete'].pri")).toBeTruthy();
  expect(document.activeElement).toBe(find(".mb-delete [data-dlg='cancel']"));
  expect(api.settingsSet).not.toHaveBeenCalled();
  find(".mb-delete [data-dlg='cancel']").click(); await flush();
  expect(api.settingsSet).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(find("#folder"));
  await openFolder();
  remove().click();
  find(".mb-delete [data-dlg='delete']").click(); await flush();
  expect(api.settingsSet.mock.calls).toEqual([["project_folders", [plain]]]);
  expect(settings.member_work_folder).toEqual({ "7": plain });
  expect(find("#folder").textContent).toBe("選擇資料夾");
});

test("the folder button comes back after a first read made while the core was restarting", async () => {
  vi.useFakeTimers();
  try {
    let send: (event: MainEvent) => void = () => {};
    api.settingsGet.mockRejectedValueOnce(new Error("[-32000] the core is not running"));
    document.body.innerHTML = '<button id="folder" aria-expanded="false"><span></span></button>';
    const folder = mountComposerFolder(find("#folder"), () => ({ id: 3 }), { onEvent: handler => { send = handler; } });
    await vi.advanceTimersByTimeAsync(0);
    expect(folder.shown()).toBe(false);
    await vi.advanceTimersByTimeAsync(3500);
    expect(folder.shown()).toBe(true);
    expect(find("#folder").textContent).toBe("選擇資料夾");
    const reads = api.settingsGet.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(api.settingsGet).toHaveBeenCalledTimes(reads);
    api.settingsGet.mockRejectedValueOnce(new Error("[-32000] the core is not running"));
    send({ type: "CoreReady" });
    await vi.advanceTimersByTimeAsync(10000);
    expect(api.settingsGet).toHaveBeenCalledTimes(reads + 1);
    expect(folder.shown()).toBe(true);
    settings = { ...settings, project_folders: [repo, plain, added] };
    send({ type: "CoreReady" });
    await vi.advanceTimersByTimeAsync(0);
    find("#folder").click();
    await vi.advanceTimersByTimeAsync(0);
    expect(find("#app-popover").textContent).toContain("New");
  } finally { vi.useRealTimers(); }
});
