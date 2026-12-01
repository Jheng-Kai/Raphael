import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { localIdentity, rangeHits, subjectHit, textHits } from "./publish-check.mjs";

const PUBLISHING_GH = /\bgh\s+(?:(?:pr|issue)\s+(?:create|edit|comment|review|merge|close|reopen)|release\s+(?:create|edit)|workflow\s+run|api)\b/u;
const GIT_COMMIT = /\bgit(?:\s+-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+))*\s+commit\b/u;
const GIT_PUSH = /\bgit(?:\s+-C\s+("[^"]*"|'[^']*'|\S+))?(?:\s+-c\s+\S+)*\s+push\b/u;

const unquote = (value) => (/^(["']).*\1$/su.test(value) ? value.slice(1, -1) : value);
const nativePath = (path) => (process.platform === "win32" ? path.replace(/^\/([a-zA-Z])(?=\/|$)/u, "$1:") : path);

export function workingFolder(command, cwd) {
  let folder = cwd;
  for (const match of command.matchAll(/(?:^|[;&|]\s*|\n\s*)(?:cd|Set-Location)\s+(?:\/d\s+)?("[^"]+"|'[^']+'|[^\s;&|]+)/gu)) {
    const target = nativePath(unquote(match[1]));
    folder = isAbsolute(target) ? target : resolve(folder, target);
  }
  return folder;
}

export function publishedText(command, folder, read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "")) {
  const pieces = [];
  for (const match of command.matchAll(/<<-?\s*(["']?)(\w+)\1[^\n]*\n([\s\S]*?)\n\s*\2\s*(?:\n|$)/gu)) pieces.push(match[3]);
  for (const match of command.matchAll(/@(["'])\r?\n([\s\S]*?)\r?\n\1@/gu)) pieces.push(match[2]);
  const value = String.raw`("(?:[^"\\]|\\.)*"|'[^']*'|[^\s'"]+)`;
  const inline = new RegExp(String.raw`(?:^|\s)(?:(?:--title|-t|--body|-b|--message|-m|--notes|-n|--subject|--comment)(?![\w-])(?:=|\s+)|-[fF]\s+(?:title|body|release_notes|notes)=)${value}`, "gu");
  for (const match of command.matchAll(inline)) pieces.push(unquote(match[1]));
  const file = new RegExp(String.raw`(?:^|\s)(?:--body-file|--notes-file|--file|-F)(?:=|\s+)${value}`, "gu");
  for (const match of command.matchAll(file)) {
    let path = unquote(match[1]);
    const field = /^\w+=@(.+)$/u.exec(path);
    if (field) path = field[1];
    else if (path.includes("=")) continue;
    if (path === "-") continue;
    try { pieces.push(read(resolve(folder, nativePath(path)))); } catch { }
  }
  return pieces.filter(Boolean).join("\n");
}

export function subjectsOf(command) {
  const value = String.raw`("(?:[^"\\]|\\.)*"|'[^']*'|[^\s'"]+)`;
  const subjects = [];
  if (/\bgh\s+pr\s+(?:create|edit)\b/u.test(command)) {
    for (const match of command.matchAll(new RegExp(String.raw`(?:^|\s)(?:--title|-t)(?![\w-])(?:=|\s+)${value}`, "gu"))) subjects.push(unquote(match[1]));
  }
  if (GIT_COMMIT.test(command)) {
    const first = new RegExp(String.raw`(?:^|\s)(?:--message|-m)(?![\w-])(?:=|\s+)${value}`, "u").exec(command);
    if (first) subjects.push(unquote(first[1]).split(/\r?\n/u)[0]);
  }
  return subjects;
}

export function refusal(command, cwd, { identity = localIdentity(), read, branch = (folder) => rangeHits("origin/main", "HEAD", { cwd: folder, identity }) } = {}) {
  const folder = workingFolder(command, cwd);
  const lines = [];
  if (PUBLISHING_GH.test(command) || GIT_COMMIT.test(command)) {
    for (const hit of textHits(publishedText(command, folder, read), { identity })) lines.push(`${hit.rule}: ${[...hit.text].slice(0, 160).join("")}`);
  }
  for (const subject of subjectsOf(command)) {
    const hit = subjectHit(subject);
    if (hit) lines.push(`${hit.rule}: ${[...hit.text].slice(0, 160).join("")}`);
  }
  const push = GIT_PUSH.exec(command);
  if (push) {
    const at = push[1] ? resolve(folder, nativePath(unquote(push[1]))) : folder;
    try {
      for (const hit of branch(at)) lines.push(`${hit.where}:${hit.line}: ${hit.rule}: ${[...hit.text].slice(0, 160).join("")}`);
    } catch { }
  }
  return lines.length
    ? `Refused: this would publish text that breaks the publishing rules (.agents/skills/open-pr/SKILL.md, "What public text holds"). Rewrite it and run the command again.\n${lines.join("\n")}`
    : "";
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const input = JSON.parse(readFileSync(0, "utf8") || "{}");
    const command = input.tool_input?.command;
    if (typeof command === "string" && command) {
      const reason = refusal(command, input.cwd || process.cwd());
      if (reason) {
        process.stderr.write(`${reason}\n`);
        process.exit(2);
      }
    }
  } catch { }
}
