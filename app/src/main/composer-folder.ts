import * as api from "./api";
import { describeError } from "./format";
import { onLocaleChange, t } from "./i18n";
import { confirmDelete } from "./member-dialogs";
import { chooseProject, editProjectFolders, folderName, rememberProject } from "./project-folders";
import type { BrainSettings, FolderInfo, MainEvent } from "./types";
import { closeMenu, closeSubmenus, menuIsOpenFor, openMenu, toaster, type Choice, type MenuAction } from "./ui";

const FOLDERS_CHANGED = "raphael:project-folders";

function switchFailure(message: string): string | null {
  if (message === "Git did not finish switching branches in time") return t("projectFolders.switchSlow");
  if (message === "This repository runs its own Git filters. Switch branches in your own terminal.") return t("projectFolders.switchFilters");
  const worktree = /^fatal: '.+' is already (?:used by worktree|checked out) at '(.+)'$/.exec(message)?.[1];
  if (worktree) return t("projectFolders.switchInWorktree", { p0: worktree.split(/[\\/]/).filter(Boolean).pop() ?? worktree });
  return null;
}

export function mountComposerFolder(
  button: HTMLElement, member: () => { id: number },
  host: { onEvent?(handler: (event: MainEvent) => void): unknown } = {},
): { draw(): void; add(): void; shown(): boolean; destroy(): void } {
  let settings: BrainSettings | null = null, generation = 0;
  let branchRow: HTMLElement | null = null;
  const details = new Map<string, FolderInfo>();
  const switching = new Set<string>();
  const paths = (): string[] => settings?.project_folders ?? [];
  const selected = (): string | null => {
    const chosen = settings?.member_work_folder?.[member().id];
    return chosen && paths().includes(chosen) ? chosen : null;
  };
  const branchName = (info?: FolderInfo): string => info?.git ? info.branch || t("projectFolders.detached") : "";

  function draw(): void {
    const path = selected();
    const label = path ? folderName(path) : t("composerFolder.pick");
    button.hidden = settings === null;
    button.querySelector("span")!.textContent = label;
    button.setAttribute("aria-label", path ? t("composerFolder.label", { p0: path }) : label);
  }

  function updateDetails(path: string, info: FolderInfo): void {
    const previous = details.get(path);
    details.set(path, info);
    if (selected() !== path) return;
    const caption = branchName(info);
    const changed = caption !== branchName(previous);
    if (!branchRow || !menuIsOpenFor(branchRow)) {
      if (menuIsOpenFor(button) && changed) showMenu();
      return;
    }
    if (!caption) { showMenu(); return; }
    if (changed) {
      const detail = branchRow.querySelector<HTMLElement>(".menu-action-detail")!;
      detail.textContent = caption;
      detail.title = caption;
    }
    if (changed || previous?.branches.join("\0") !== info.branches.join("\0")) showBranches(path, branchRow, info);
  }

  async function refreshProject(): Promise<void> {
    const path = selected(), asked = ++generation;
    if (!path) return;
    try {
      const info = await api.folderInfo(path);
      if (asked === generation && path === selected()) updateDetails(path, info);
    } catch { }
  }

  function take(next: BrainSettings): void {
    const before = paths().join("\0"), chosen = selected();
    settings = next;
    draw();
    if ((before !== paths().join("\0") || chosen !== selected()) &&
      menuIsOpenFor(button)) showMenu();
    void refreshProject();
  }

  function save(edit: (settings: BrainSettings) => Promise<BrainSettings>): void {
    void editProjectFolders(edit).then(next => window.dispatchEvent(new CustomEvent(FOLDERS_CHANGED, { detail: next }))).catch(error => toaster.info(describeError(error), button.closest<HTMLElement>(".composer") ?? undefined));
  }

  function add(): void {
    const id = member().id;
    void api.pickOutputFolder().then(path => {
      if (path !== null) save(async current => chooseProject(await rememberProject(current, path), id, path));
    }).catch(error => toaster.info(describeError(error), button.closest<HTMLElement>(".composer") ?? undefined));
  }

  async function remove(path: string, name: string): Promise<void> {
    const yes = await confirmDelete(name, { words: {
      title: t("confirm.removeTitle", { p0: name }),
      hint: t("projectFolders.removeHint"),
      action: t("projectFolders.remove"),
    } });
    if (!yes) return;
    save(async current => {
      const projects = current.project_folders ?? [];
      if (!projects.includes(path)) return current;
      return (await api.settingsSet("project_folders", projects.filter(project => project !== path))).settings;
    });
  }

  function showBranches(path: string, anchor: HTMLElement, info: FolderInfo): void {
    openMenu(anchor, info.branches.map(name => ({ value: name, label: name, ownerData: true })), info.branch, next => {
      if (next === info.branch || switching.has(path)) return;
      switching.add(path);
      void api.switchBranch(path, next).then(result => {
        if (path === selected()) generation++;
        updateDetails(path, result);
      }).catch(error => {
        const message = (error instanceof Error ? error.message : String(error)).replace(/^\[-?\d+\] /, "");
        toaster.info(switchFailure(message) ?? (/^(error|fatal): /.test(message) ? message : describeError(error)), button.closest<HTMLElement>(".composer") ?? undefined);
        if (path === selected()) void refreshProject();
      }).finally(() => switching.delete(path));
    }, undefined, [], { placement: "beside", scroll: true, className: "composer-branch-menu" });
  }

  function showMenu(): void {
    const id = member().id, path = selected(), info = path ? details.get(path) : undefined;
    const recent = t("composerFolder.recent");
    branchRow = null;
    const actions: MenuAction[] = [{
      label: t("composerFolder.open"), icon: "folder",
      run: () => { closeMenu(); button.focus(); add(); },
    }];
    if (path && info?.git) actions.push({
      label: t("projectFolders.branches"), detail: branchName(info), icon: "gitBranch", ownerData: true, submenu: true,
      run: anchor => {
        if (menuIsOpenFor(anchor)) { closeSubmenus(); anchor.focus(); return; }
        branchRow = anchor;
        showBranches(path, anchor, details.get(path) ?? info);
      },
    });
    openMenu(button, [
      { value: "", label: t("composerFolder.none") },
      ...paths().map<Choice>(project => {
        const name = folderName(project);
        return { value: project, label: name, title: project, group: recent, ownerData: true,
          secondary: { label: `${t("projectFolders.remove")} ${name}`, icon: "x", run: () => void remove(project, name) } };
      }),
    ], path ?? "", next => save(current => chooseProject(current, id, next || null)),
    undefined, actions, { placement: "start", scrollGroup: recent, className: "composer-folder-menu" });
  }

  button.addEventListener("click", event => {
    event.stopPropagation();
    if (button.getAttribute("aria-expanded") === "true") { closeMenu(); return; }
    showMenu();
    void refreshProject();
  });

  let reads = 0, retry = 0, retryTimer: ReturnType<typeof setTimeout> | undefined;
  const retryDelays = [100, 250, 500, 1000, 2000];

  async function read(): Promise<void> {
    clearTimeout(retryTimer); retryTimer = undefined;
    const asked = ++reads;
    try {
      const answer = await api.settingsGet();
      if (asked === reads && answer?.settings) take(answer.settings);
    } catch {
      if (asked !== reads || settings !== null) return;
      retryTimer = setTimeout(() => void read(), retryDelays[Math.min(retry++, retryDelays.length - 1)]);
    }
  }

  const stopEvents = host.onEvent?.(event => { if (event.type === "SettingsChanged" || event.type === "CoreReady") void read(); });
  const saved = (event: Event): void => take((event as CustomEvent<BrainSettings>).detail);
  window.addEventListener(FOLDERS_CHANGED, saved);
  const stopLocale = onLocaleChange(draw);
  draw();
  void read();
  const destroy = (): void => {
    reads++; generation++;
    clearTimeout(retryTimer);
    if (typeof stopEvents === "function") stopEvents();
    window.removeEventListener(FOLDERS_CHANGED, saved);
    stopLocale();
    if (menuIsOpenFor(button)) closeMenu();
  };
  return { draw, add, shown: () => !button.hidden, destroy };
}
