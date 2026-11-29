import * as api from "./api";
import type { BrainSettings } from "./types";

const windowsPath = /^(?:[a-z]:[\\/]|\\\\|\/\/)/i;

export function folderName(path: string): string {
  const separator = windowsPath.test(path) ? /[\\/]/ : "/";
  const parts = path.split(separator).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

let writes = Promise.resolve();
export function editProjectFolders(edit: (settings: BrainSettings) => Promise<BrainSettings>): Promise<BrainSettings> {
  const result = writes.then(async () => edit((await api.settingsGet()).settings));
  writes = result.then(() => {}, () => {});
  return result;
}

export async function rememberProject(settings: BrainSettings, path: string): Promise<BrainSettings> {
  const projects = settings.project_folders ?? [];
  if (rememberedPath(projects, path)) return settings;
  return (await api.settingsSet("project_folders", [...projects, path])).settings;
}

function rememberedPath(projects: readonly string[], path: string): string | undefined {
  function key(value: string): string {
    const trimmed = value.trim();
    if (windowsPath.test(trimmed)) {
      return trimmed.replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase();
    }
    return trimmed.replace(/\/+$/, "");
  }
  const requested = key(path);
  return projects.find(project => key(project) === requested);
}

export async function chooseProject(settings: BrainSettings, member: number, path: string | null): Promise<BrainSettings> {
  const choices = { ...settings.member_work_folder };
  const remembered = path === null ? null : rememberedPath(settings.project_folders ?? [], path);
  if (remembered === undefined || (choices[member] ?? null) === remembered) return settings;
  if (remembered === null) delete choices[member];
  else choices[member] = remembered;
  return (await api.settingsSet("member_work_folder", choices)).settings;
}
