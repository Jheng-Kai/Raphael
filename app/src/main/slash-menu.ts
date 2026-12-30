import { membersCommandsList, membersSkillsList } from "./api";
import { eventRead } from './event-read';
import { RECALL } from "./composer-history";
import { getLocale, t } from "./i18n";
import type { MemberCommand, MemberSkill } from "./types";
import { composerEdge } from "./composer-edge";
import { closeMenu, matchingChoices, menuIsOpenFor, openMenu, type Choice } from "./ui";
import { findsName } from "./find-match";
import { slashTrigger, type SlashTrigger } from "./completion-trigger";
import { APP_COMMAND_VALUE, APP_COMMANDS, sentAsMessage, type AppCommand } from "./app-commands";

export interface SlashMenuOptions { memberId(): number; scope?: object; changed?(): void; appCommand?(command: AppCommand): void; appCommands?: readonly AppCommand[] }
export interface SlashMenu {
  refresh(fromEvent?: boolean): Promise<void>;
  invalidate(): void;
  skills(): readonly MemberSkill[];
  destroy(): void;
}
export const skillLinks = (skills: readonly MemberSkill[]): Map<string, number> =>
  new Map(skills.filter(skill => skill.enabled).map(skill => [(skill.slash_name ?? skill.name).toLowerCase(), skill.id]));

const triggerOf = (input: HTMLTextAreaElement | HTMLInputElement): SlashTrigger | undefined => slashTrigger(input.value, input.selectionStart ?? input.value.length);
export const matchingCommands = (commands: readonly MemberCommand[], text: string): MemberCommand[] => {
  const query = slashTrigger(text)?.query;
  return query === undefined ? [] : commands.filter(command => findsName([command.name], query));
};

export function mountSlashMenu(input: HTMLTextAreaElement | HTMLInputElement, options: SlashMenuOptions): SlashMenu {
  let alive = true, generation = 0;
  let loadedFor: number | null = null;
  let stale = false;
  let commands: MemberCommand[] = [], skills: MemberSkill[] = [];
  let projectSkills: Pick<MemberSkill, "name" | "description">[] = [];
  let choices: Choice[] = [], locale: string | undefined, loadingFor: number | null = null;
  function close(): void {
    if (menuIsOpenFor(input) && document.querySelector("#app-popover.slash-menu")) closeMenu();
  }
  function draw(): void {
    const trigger = triggerOf(input);
    if (!alive || document.activeElement !== input || loadedFor !== options.memberId() || !trigger) { close(); return; }
    const { query, start } = trigger;
    if (locale !== getLocale()) indexChoices();
    const shown = query ? matchingChoices(choices, query).slice(0, 8) : choices;
    if (!shown.length) { close(); return; }
    const caret = start + 1 + query.length;
    openMenu(input, shown, "", value => {
      const command = value.startsWith(APP_COMMAND_VALUE) ? value.slice(APP_COMMAND_VALUE.length) as AppCommand : null;
      if (command && options.appCommand) {
        const left = input.value.slice(0, start) + input.value.slice(caret).replace(/^\s/u, "");
        if (!sentAsMessage(command) || !left.trim()) {
          input.value = left;
          input.setSelectionRange(start, start);
          input.dispatchEvent(new Event("input", { bubbles: true }));
          options.appCommand(command);
          return;
        }
      }
      const name = command ?? value;
      const rest = input.value.slice(caret), gap = /^\s/u.test(rest) ? "" : " ", at = start + name.length + 2;
      input.value = `${input.value.slice(0, start)}/${name}${gap}${rest}`;
      input.setSelectionRange(at, at);
      input.focus();
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, undefined, [], { placement: "start", anchorRect: () => composerEdge(input), completion: true, className: "slash-menu" });
  }
  function indexChoices(): void {
    locale = getLocale();
    const commandGroup = t("completion.commands"), skillGroup = t("completion.skills");
    const app = options.appCommand ? options.appCommands ?? Object.keys(APP_COMMANDS) as AppCommand[] : [];
    const free = (name: string): boolean => !app.includes(name.toLowerCase() as AppCommand);
    choices = [
      ...app.map(command => ({ value: APP_COMMAND_VALUE + command, label: "/" + command, desc: t(APP_COMMANDS[command]), aliases: [command], group: t("completion.app") })),
      ...commands.filter(command => free(command.name)).map(command => ({ value: command.name, label: "/" + command.name, desc: command.description, group: commandGroup })),
      ...skills.filter(skill => skill.enabled && free(skill.slash_name ?? skill.name)).map(skill => ({ value: skill.slash_name ?? skill.name, label: "/" + (skill.slash_name ?? skill.name), desc: skill.description,
        aliases: [skill.name], source: skill.plugin, group: skillGroup })),
      ...projectSkills.filter(skill => free(skill.name) && !commands.some(command => command.name === skill.name))
        .map(skill => ({ value: skill.name, label: "/" + skill.name, desc: skill.description, group: skillGroup })),
    ];
  }
  async function refresh(fromEvent=false): Promise<void> {
    const mine = ++generation, memberId = options.memberId();
    stale = false;
    loadingFor = memberId;
    close();
    try {
      const [commandAnswer, skillAnswer] = await Promise.all(fromEvent ? [eventRead(`members.commands.list:${memberId}`,()=>membersCommandsList(memberId),options.scope ?? input),eventRead(`members.skills.list:${memberId}`,()=>membersSkillsList(memberId),options.scope ?? input)] : [membersCommandsList(memberId), membersSkillsList(memberId)]);
      if (!alive || mine !== generation || memberId !== options.memberId()) return;
      const previousSkills = skills;
      projectSkills = skillAnswer.project_skills ?? [];
      commands = commandAnswer.commands; skills = skillAnswer.skills.filter(skill => skill.user_invocable !== false);
      const stamp = (known: MemberSkill[]) => JSON.stringify(known.map(skill => [skill.id, skill.enabled, skill.slash_name ?? skill.name]));
      const changed = loadedFor !== memberId || stamp(previousSkills) !== stamp(skills);
      indexChoices();
      loadedFor = memberId; draw();
      if (changed) options.changed?.();
    } catch { if (mine === generation) { loadedFor = null; close(); } }
    finally { if (mine === generation) loadingFor = null; }
  }
  const onInput = (event?: Event): void => {
    if ((event as InputEvent | undefined)?.inputType === RECALL || !triggerOf(input)) { close(); return; }
    const memberId = options.memberId();
    if (loadingFor === memberId) return;
    if (loadedFor === memberId && !stale) draw(); else void refresh();
  };
  const onBlur = (): void => { generation++; loadingFor = null; close(); };
  input.addEventListener("input", onInput);
  input.addEventListener("focus", onInput);
  input.addEventListener("compositionend", onInput);
  input.addEventListener("blur", onBlur);
  return {
    refresh,
    skills: () => loadedFor === options.memberId() ? skills : [],
    invalidate() {
      if (alive && menuIsOpenFor(input) && document.querySelector("#app-popover.slash-menu")) void refresh(true);
      else stale = true;
    },
    destroy() { alive = false; generation++; close(); input.removeEventListener("input", onInput); input.removeEventListener("focus", onInput); input.removeEventListener("compositionend", onInput); input.removeEventListener("blur", onBlur); } };
}
