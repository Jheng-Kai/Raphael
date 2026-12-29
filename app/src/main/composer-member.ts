import { runAppCommand, type AppCommand, type AppCommandRunner } from "./app-commands";
import { bindActionMode } from "./chat-composer";
import { mountComposerBrain } from "./composer-brain";
import { mountComposerFolder } from "./composer-folder";
import { mountComposerPlus } from "./composer-plus";
import { mountSlashMenu } from "./slash-menu";
import type { AppContext, Member, MemberPatch, PageArgument } from "./types";

const SKILLS_CHANGED = "raphael:member-skills";

export interface MemberToolsHost {
  member(): Member;
  update(id: number, patch: MemberPatch, origin?: HTMLElement): Promise<boolean>;
  app: { go(page: "settings", argument: PageArgument): void; onEvent: AppContext["onEvent"] };
  manage(tab: "tools" | "skills"): void;
  commands: AppCommandRunner;
  appCommands?: readonly AppCommand[];
  scope?: object;
  skillsRead(): void;
  brainChanged?(): void;
}

export function mountMemberTools(form: HTMLElement, input: HTMLTextAreaElement, host: MemberToolsHost, pickFiles: () => void) {
  const onEvent: AppContext["onEvent"] = handler => host.app.onEvent?.(handler) ?? (() => {});
  const slash = mountSlashMenu(input, { memberId: () => host.member().id, scope: host.scope, changed: host.skillsRead,
    appCommand: command => runAppCommand(command, host.commands), appCommands: host.appCommands });
  const stale = (): void => slash.invalidate();
  window.addEventListener(SKILLS_CHANGED, stale);
  const stopMode = bindActionMode(form.querySelector<HTMLElement>(".cmp-mode")!);
  const folder = mountComposerFolder(form.querySelector<HTMLElement>(".cmp-folder")!, () => host.member(), { onEvent });
  const brain = mountComposerBrain(form.querySelector<HTMLElement>(".cmp-model")!, () => host.member(), { onEvent, changed: host.brainChanged });
  const plus = mountComposerPlus(form.querySelector<HTMLElement>(".cmp-attach")!, {
    input, member: () => host.member(), update: (id, patch, origin) => host.update(id, patch, origin), pickFiles,
    browseApps: () => host.app.go("settings", "connections"),
    manage: tab => host.manage(tab),
    skillsChanged: () => window.dispatchEvent(new Event(SKILLS_CHANGED)),
    onEvent,
  });
  return {
    slash, folder, brain,
    dispose(): void {
      window.removeEventListener(SKILLS_CHANGED, stale);
      slash.destroy(); stopMode(); folder.destroy(); brain.destroy(); plus.destroy();
    },
  };
}
