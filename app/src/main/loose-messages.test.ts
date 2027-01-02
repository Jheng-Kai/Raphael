import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const main = import.meta.dirname;

type Place = "dialog" | "popover" | "row" | "field" | "card" | "list's place" | "top of the page with its button" | "conversation";

const places: Record<string, Place> = {
  "pages/settings-view.ts › div.missing-note.keychain-missing": "top of the page with its button",
  "card.ts › p.card-body.cc-state.card-failure-note": "card",
  "card.ts › note": "card",
  "chat-composer.ts › failed": "conversation",
  "chatgpt-account.ts › p.pv-test-status.note.is-error": "dialog",
  "cli-brains.ts › span.ds.d.is-failed": "row",
  "computer-location.ts › p.computer-location-error": "field",
  "connection-setup.ts › div.note": "dialog",
  "connections.ts › div.note": "dialog",
  "connections.ts › div.alert.core-note": "list's place",
  "connections.ts › span.ds.is-failed": "row",
  "connections.ts › p": "field",
  "connections.ts › div.note.cs-tools-failed": "list's place",
  "connections.ts › p.cs-test-failed": "dialog",
  "emoji-picker.ts › p.emoji-none": "popover",
  "mcp-import.ts › notice": "dialog",
  "mcp-import.ts › div": "dialog",
  "member-creator.ts › p.note.field-error": "field",
  "member-dialogs.ts › p.dlg-failed": "dialog",
  "member-profile-resources.ts › div.mp-error": "list's place",
  "member-templates.ts › p.note.field-error": "field",
  "messaging.ts › note()": "card",
  "model-picker.ts › p": "dialog",
  "onboarding/screens.ts › span.ds": "row",
  "onboarding/screens.ts › span.ds.is-failed": "row",
  "onboarding/screens.ts › div.ob-alert": "list's place",
  "onboarding/screens.ts › p.ob-err": "field",
  "page-card.ts › p.card-body.cc-state": "card",
  "permission-card.ts › div": "card",
  "providers.ts › p.pv-test-status.note.is-error.is-keychain": "dialog",
  "providers.ts › p.pv-test-status.note.is-error": "dialog",
  "providers.ts › span.d.is-failed": "row",
  "safety-rules.ts › note()": "card",
  "services.ts › p.svc-tested.err": "card",
  "shortcut-editor.ts › p.kd-error": "dialog",
  "skill-library.ts › p.d.skl-empty": "list's place",
  "skill-library.ts › p.skl-error": "dialog",
  "skill-library.ts › quiet()": "list's place",
  "subagent-chat.ts › li.peer-state": "list's place",
  "ui.ts › div.empty-card.unread-card": "list's place",
  "usage-cap.ts › p.cap-error": "field",
  "vault.ts › note()": "card",
  "vault.ts › div.empty-card.vault-failed": "list's place",
};

const ALERT = /role="alert"|role="\$\{[^}]*"alert"[^}]*\}"|setAttribute\("role", "alert"\)/g;

const sources = (): [string, string][] => readdirSync(main, { recursive: true, encoding: "utf8" })
  .map(path => path.replace(/\\/g, "/"))
  .filter(path => path.endsWith(".ts") && !path.endsWith(".test.ts"))
  .map(file => [file, readFileSync(join(main, file), "utf8")]);

function caller(before: string): string {
  let depth = 0;
  for (let i = before.length - 1; i >= 0; i--) {
    if (before[i] === ")") depth++;
    else if (before[i] === "(" && depth-- === 0) return /(\w+)$/.exec(before.slice(0, i))?.[1] ?? "?";
  }
  return "?";
}

function label(code: string, at: number, found: string): string {
  const before = code.slice(0, at);
  if (found.startsWith("setAttribute")) return /(\w+)\.$/.exec(before)?.[1] ?? "?";
  if (/, ' $/.test(before)) return `${caller(before.slice(0, -3))}()`;
  const tags = [...before.matchAll(/<([a-z][a-z0-9]*)\b/g)];
  const tag = tags[tags.length - 1];
  if (!tag) return "?";
  const classes = /class="([^"$]*)/.exec(code.slice(tag.index, at))?.[1]?.trim();
  return classes ? `${tag[1]}.${classes.split(/\s+/).join(".")}` : tag[1];
}

test("every alert has a named place: a dialog, a row, a card or the like, never loose on a page", () => {
  const found = sources().flatMap(([file, code]) => [...code.matchAll(ALERT)].map(match => `${file} › ${label(code, match.index, match[0])}`));
  expect([...new Set(found)].filter(name => !places[name]),
    "A failure is said in the open dialog, on the row whose button was pressed, or as one card in place of a list that cannot be read. Add the alert to `places` with where it stands").toEqual([]);
  expect(Object.keys(places).filter(name => !found.includes(name)), "This alert is gone; remove it from `places`").toEqual([]);
});

test("no source writes an alert as a bare note under or above a card", () => {
  expect(sources().filter(([, code]) => code.includes('<p class="note" role="alert"')).map(([file]) => file)).toEqual([]);
});
