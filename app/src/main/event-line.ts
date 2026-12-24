import { esc } from "./ui";

export const NAME = "\u0000";

export interface EventPerson { name: string; face: string; accent?: string }

export const COUNT = "\u0000c\u0000";

export interface EventCount { words: string; attrs: string }

const WORD_BY_FACE = 16, LETTERS_BY_FACE = 4;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function nameHTML(face: string, name: string): string {
  const word = Array.from(graphemes.segment(/^\S*/.exec(name)![0]), part => part.segment);
  const cut = word.length > WORD_BY_FACE;
  const head = word.slice(0, cut ? LETTERS_BY_FACE : word.length).join("");
  const rest = name.slice(head.length);
  return `<span class="event-lead">${face}${esc(head)}</span>` + (rest ? `<span class="event-rest${cut ? " is-cut" : ""}">${esc(rest)}</span>` : "");
}

export function eventPeopleHTML(words: string, people: readonly EventPerson[], state = "", count?: EventCount): string {
  const parts = words.split(/(\u0000(?:\d+|c)\u0000)/g).map((part, index, parts) => {
    if (part === COUNT) return count ? `<button type="button" class="btn event-count"${count.attrs}>${esc(count.words)}</button>` : "";
    const slot = /^\u0000(\d+)\u0000$/.exec(part);
    if (!slot) return esc(part);
    const person = people[Number(slot[1])];
    const gap = /[\p{Script=Latin}\d]$/u.test(person.name) && /^\p{Script=Han}/u.test(parts[index + 1] ?? "");
    return `<span class="event-person${gap ? " is-word-gap" : ""}"><b${person.accent ? ` style="--person-accent:${esc(person.accent)}"` : ""}>${nameHTML(person.face, person.name)}</b></span>`;
  }).join("");
  return `<span class="sys event-line event-people"><span>${parts}</span>${state ? `<span class="event-state">${esc(state)}</span>` : ""}</span>`;
}

export function eventLineHTML(words: string, lead: string, name: string, state = ""): string {
  const [before = "", after = ""] = words.split(NAME);
  return `<span class="sys event-line">` +
    (before.trim() ? `<span${before.trimEnd().endsWith("：") ? ' class="is-colon"' : ""}>${esc(before)}</span>` : "") + lead + `<b>${esc(name)}</b>` +
    (after.trim() ? `<span>${esc(after)}</span>` : "") +
    (state ? `<span class="event-state">${esc(state)}</span>` : "") + `</span>`;
}
