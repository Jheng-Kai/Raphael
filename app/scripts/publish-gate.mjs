// A Claude Code PreToolUse hook on the shell tools: before a command publishes text, the text keeps the publishing
// rules of publish-check.mjs (.agents/skills/open-pr/SKILL.md). It looks at
//
//   gh pr / issue / release commands that write a title, a body, a comment, a review or notes, `gh workflow run`
//   and `gh api`: the text they carry inline, in a heredoc or here-string of the same command, or in a file they name;
//   git commit: its message (-m, -F);
//   git push: every commit message and added line of the branch, as the pre-push hook does.
//
// A refused command exits 2 with the reasons on stderr, which Claude Code shows the agent. Anything this hook cannot
// read lets the command through: it is a guard against a slip, the git hooks and CI check again.
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { localIdentity, rangeHits, subjectHit, textHits } from "./publish-check.mjs";

const PUBLISHING_GH = /\bgh\s+(?:(?:pr|issue)\s+(?:create|edit|comment|review|merge|close|reopen)|release\s+(?:create|edit)|workflow\s+run|api)\b/u;
const GIT_COMMIT = /\bgit(?:\s+-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+))*\s+commit\b/u;
const GIT_PUSH = /\bgit(?:\s+-C\s+("[^"]*"|'[^']*'|\S+))?(?:\s+-c\s+\S+)*\s+push\b/u;

const unquote = (value) => (/^(["']).*\1$/su.test(value) ? value.slice(1, -1) : value);
/** A Git Bash path (/d/folder) the way node reads it on Windows. */
const nativePath = (path) => (process.platform === "win32" ? path.replace(/^\/([a-zA-Z])(?=\/|$)/u, "$1:") : path);

/** The folder a command works in: the hook's own, then the last `cd` or `Set-Location` before the publishing part. */
export function workingFolder(command, cwd) {
  let folder = cwd;
  for (const match of command.matchAll(/(?:^|[;&|]\s*|\n\s*)(?:cd|Set-Location)\s+(?:\/d\s+)?("[^"]+"|'[^']+'|[^\s;&|]+)/gu)) {
    const target = nativePath(unquote(match[1]));
    folder = isAbsolute(target) ? target : resolve(folder, target);
  }
  return folder;
}

/** Every piece of text a command would publish: inline values, heredocs and here-strings, and the files it names. */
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
    else if (path.includes("=")) continue; // a `gh api -F key=value` field, which is not a file
    if (path === "-") continue;
    try { pieces.push(read(resolve(folder, nativePath(path)))); } catch { /* unreadable: the git hooks and CI check */ }
  }
  return pieces.filter(Boolean).join("\n");
}

/** The subjects a command sets: a pull request's title (`gh pr create/edit --title`) and a commit's first `-m`. */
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

/** Why a command must not run, or nothing. `branch` checks the branch checked out in a folder. */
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
    } catch { /* not a branch with origin/main: the pre-push hook and CI check */ }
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
  } catch { /* unreadable input: let the command through */ }
}
