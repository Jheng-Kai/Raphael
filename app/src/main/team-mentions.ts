import { entryIcon, markLogo } from "./service-mark";
import { rememberAppLogos } from "./app-logos";
import { RECALL } from "./composer-history";
import { AT_TRIGGER } from "./completion-trigger";
import { catalogs, getLocale, t } from "./i18n";
import { chiefFirst, faceHTML, primaryIdOf, raphaelOf, RAPHAEL_ID } from "./members";
import { nameAccent } from "./owner-bubble";
import { bindMentionField, type MentionField } from "./mention-field";
import type { MentionTarget } from "./mention-text";
import { serviceIconOf } from "./service-icons";
import type { AppState, MembersList } from "./types";
import { closeMenu, ico, matchingChoices, menuIsOpenFor, openMenu, type Choice } from "./ui";
import { completionAnchor } from "./text-position";

const inEveryLanguage = (key: "team.everyone" | "agent.title"): string[] => Object.values(catalogs).map(catalog => catalog[key]);
const EVERYONE = inEveryLanguage("team.everyone");
const RAPHAEL = inEveryLanguage("agent.title");
type RosterEntry = MentionTarget & { tag?: string; source?: string; id?: number; state?: AppState };
type TargetRoster = RosterEntry[];
const targetRosters = new Map<string, TargetRoster>();

export function mentionTargets(list: MembersList, allowed?: number[]): TargetRoster {
  const people = [...chiefFirst<{ id: number; name: string }>(list.team_context?.members ?? list.members, primaryIdOf(list)), raphaelOf(list)];
  const version = JSON.stringify([getLocale(), people.map(person => [person.id, person.name, list.members.find(member => member.id === person.id)?.avatar]),
    list.groups.map(group => [group.id, group.mention ?? group.name]), list.team_context?.apps, allowed]);
  const known = targetRosters.get(version);
  if (known) return known;
  const team = (): string => ico("grid");
  rememberAppLogos(list.team_context?.apps ?? []);
  const targets: TargetRoster = [
    { name: t("team.everyone"), kind: "everyone", aliases: EVERYONE, mark: team },
    ...people.filter(m => !allowed || allowed.includes(m.id)).map(m => ({ id: m.id, name: m.name, kind: "member" as const, aliases: m.id === RAPHAEL_ID ? RAPHAEL : [],
      accent: nameAccent(list.members.find(other => other.id === m.id) ?? m),
      mark: (size: number) => faceHTML(list.members.find(other => other.id === m.id) ?? m, size) })),
    ...(!allowed ? list.groups.map(g => ({ name: g.mention ?? g.name, kind: "group" as const, mark: team })) : []),
    ...[...(list.team_context?.apps ?? [])].sort((a, b) => Number(b.state === "ready") - Number(a.state === "ready") || (b.last_used_at ?? 0) - (a.last_used_at ?? 0)).map(app => ({ name: app.name, kind: "app" as const, aliases: app.aliases, source: app.plugin, state: app.state, mark: () => entryIcon({ name: app.name, logo: markLogo(app), icon: app.id === "google" ? "google" : serviceIconOf({ name: app.name }) }, "md"),
      tag: app.state === "needs_sign_in" ? t("rooms.appSignIn") : app.state === "needs_secret" ? t("rooms.appKey") : undefined })),
  ];
  if (targetRosters.size >= 8) targetRosters.delete(targetRosters.keys().next().value!);
  targetRosters.set(version, targets);
  return targets;
}

export interface MentionMenuOptions {
  self?: number;
  connect?: () => void;
}

const waiting = (app: RosterEntry): boolean => app.state === "needs_sign_in" || app.state === "needs_secret";
const menuChoices = new WeakMap<TargetRoster, { people: { id?: number; choice: Choice }[]; apps: Choice[]; signIn: Set<string> }>();

function rosterChoices(targets: TargetRoster) {
  const cached = menuChoices.get(targets);
  if (cached) return cached;
  const memberLabel = t("completion.kindMember"), appLabel = t("completion.kindApp");
  const toChoice = (target: RosterEntry, trail: string): Choice => {
    let lead: string | undefined;
    return { value: target.name, label: target.name, get lead() { return lead ??= target.mark(16); }, tag: target.tag, aliases: target.aliases,
      trail };
  };
  const people = targets.filter(target => target.kind === "member").map(target => ({ id: target.id, choice: toChoice(target, memberLabel) }));
  const apps = targets.filter(target => target.kind === "app" && (target.state === "ready" || waiting(target)));
  const choices = { people, apps: apps.map(target => toChoice(target, appLabel)), signIn: new Set(apps.filter(waiting).map(target => target.name)) };
  menuChoices.set(targets, choices);
  return choices;
}

export function teamMentions(input: HTMLTextAreaElement, list: MembersList, allowed?: number[], _composing = false, options: MentionMenuOptions = {}): void {
  const before = input.value.slice(0, input.selectionStart), match = AT_TRIGGER.exec(before);
  if (!match || match[1].length > 40) {
    if (menuIsOpenFor(input) && document.querySelector("#app-popover.team-mentions-menu")) closeMenu();
    return;
  }
  const indexed = rosterChoices(mentionTargets(list, allowed));
  const query = match[1];
  const people = indexed.people.filter(person => person.id !== options.self).map(person => person.choice);
  const choices = query ? [...matchingChoices(people, query), ...matchingChoices(indexed.apps, query)].slice(0, 8) : [...people, ...indexed.apps];
  if (!choices.length) { closeMenu(); return; }
  const caret = input.selectionStart;
  const pick = (value: string): void => {
    const prefix = before.slice(0, match.index);
    if (options.connect && indexed.signIn.has(value) && !people.some(person => person.value === value)) {
      input.value = prefix + input.value.slice(caret);
      input.focus(); input.setSelectionRange(prefix.length, prefix.length);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      options.connect();
      return;
    }
    const lead = prefix && !/\s$/u.test(prefix) ? prefix + " " : prefix, end = lead.length + value.length + 2;
    input.value = lead + match[0][0] + value + " " + input.value.slice(caret);
    input.focus(); input.setSelectionRange(end, end);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  openMenu(input, choices, "", pick, undefined, [],
    { placement: "start", anchorRect: completionAnchor(input, match.index), completion: true, className: "team-mentions-menu" });
}

export interface TeamMentionsSource extends MentionMenuOptions { list: MembersList | null; allowed?: number[] }

export function bindComposerMentions(input: HTMLTextAreaElement, source: () => TeamMentionsSource): MentionField {
  bindTeamMentions(input, source);
  return bindMentionField(input, () => { const { list, allowed } = source(); return list ? mentionTargets(list, allowed) : []; });
}

export function bindTeamMentions(input: HTMLTextAreaElement, source: () => TeamMentionsSource): void {
  const follow = (composing: boolean): void => { const { list, allowed, self, connect } = source(); if (list) teamMentions(input, list, allowed, composing, { self, connect }); };
  input.addEventListener("input", event => { if ((event as InputEvent).inputType !== RECALL) follow((event as InputEvent).isComposing); });
  input.addEventListener("compositionend", () => follow(false));
}
