// Everything this repository publishes is public for good: a pull request's title and body, a commit message, a
// comment, release notes, and every line a change adds. That text says what the product does and what the change is,
// in English. It never carries the words of the people a change was made for, an account of who said, asked or decided
// what and when, or anything of someone's own machine, accounts or data. This check finds what breaks that in a text
// (--text, for a title, a body, a comment or a message) or in a branch (--range: its commit messages and added lines).
//
//   language  a CJK character: public text is English, and a word on screen is named by its i18n key
//   speech    a report of what someone said, asked, wanted or decided, or of a change made on their word
//   dated     a person tied to a day
//   build     a personal test build's name
//   path      an absolute path on someone's disk
//   email     an e-mail address other than a placeholder or a GitHub noreply one
//   local     this machine's own user name, home folder, git e-mail or checkout folder
//   skip      a marker that keeps CI from running
//   subject   a commit subject or pull request title that is not `type(scope): summary` of at most 72 characters
//   owner, quote, name  the marks of history repo-clean.mjs finds in tracked files
//
// Added lines of code are checked only for `local` and `build` (code and its tests name paths and people on purpose);
// added prose (.md, .txt) for everything a message is checked for except `language`, since the rule ledger and the
// feature maps quote the words on screen. Usage:
//
//   node app/scripts/publish-check.mjs --text <file | -> [--commit-message]
//   node app/scripts/publish-check.mjs --range <base> [--head <rev>]
//   node app/scripts/publish-check.mjs --pr <number>
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hitsOf, isScanned } from "./repo-clean.mjs";

const script = fileURLToPath(import.meta.url);
const repository = resolve(dirname(script), "..", "..");

const LANGUAGE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}　-〿＀-￯]/u;

const PERSON = String.raw`(?:the |our |my |his |her |their )?(?:owner|maintainer|requester|reporter|user)s?(?:'s)?`;
const SAID = String.raw`(?:said|asked|wrote|told|wanted|reported|requested|ruled|decided|complained|noticed|pointed out|confirmed|approved|instructed|insisted|rejected|chose|preferred|liked|disliked|saw|believed|thought|expected|felt|meant)`;
const SPEECH = new RegExp(
  [
    // "An owner question still asked" names a thing of the product, not a person who spoke.
    String.raw`\b${PERSON}\b(?! (?:questions?|bubbles?|messages?|cards?|rows?|input|turns?|drafts?|repl(?:y|ies)|side|view|role)\b)[^.;:\n]{0,40}?\b${SAID}\b`,
    String.raw`\b(?:owner|maintainer|requester|reporter)'s (?:instructions?|words?|requests?|ruling|decisions?|feedback|task|notes?|report|say-so|own (?:history|data|database|account|keys|members?)|keys|credits|account|plan|test builds?)\b`,
    String.raw`\b(?:per|on|by|at|following|after) (?:the )?(?:owner|maintainer)(?:'s)? (?:request|instruction|word|feedback|report|ruling|decision|say-so)`,
    String.raw`\b(?:as|like) (?:the )?(?:owner|maintainer|user) (?:asked|said|wanted)\b`,
  ].join("|"),
  "iu",
);
const DAY = String.raw`(?:\b(?:1[0-2]|0?[1-9])/(?:3[01]|[12]\d|0?[1-9])\b|\b20\d\d-[01]\d-[0-3]\d\b)`;
const WHO = String.raw`\b(?:owner|maintainer|requester|reporter)\b`;
const DATED = new RegExp(`${WHO}[^\\n]{0,25}?${DAY}|${DAY}[^\\n]{0,25}?${WHO}`, "iu");
const BUILD = /\bowner-(?:\d{4}[a-z]{0,2}|next|run)(?![-\p{L}\p{N}_])/iu;
const PATH = /(?<![\w/])[A-Za-z]:[\\/](?![\\/])|(?<![\w.])\/(?:Users|home)\/(?!<|(?:cua|user|runner|you|name)(?![\w.-]))[^/\s]+/u;
const EMAIL = /[\w.%+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}/gu;
const PLACEHOLDER_EMAIL = /(?:@users\.noreply\.github\.com|^noreply@|^git@github\.com|@example\.(?:com|org|net))$/iu;
// The date a rule row of the ledger was written is data, not a person's day.
const LEDGER_DATE = /^\| R-[A-Z0-9-]+[a-z]? \| 20\d\d-[01]\d-[0-3]\d \|/u;
const SKIP = /\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]|skip-checks: ?true/iu;
// A commit's subject, which is also a pull request's title: `type(scope): summary`, at most 72 characters. A merge's
// and a revert's subjects are git's own.
const SUBJECT = /^(?:feat|fix|perf|refactor|docs|test|chore|ci|build)(?:\([a-z0-9][a-z0-9-]*\))?!?: \S.*$/u;
const GIT_SUBJECT = /^(?:Merge |Revert ")/u;
const SUBJECT_LIMIT = 72;
// Commits that were already published when the subject rule came in: their subjects cannot be reworded without
// rewriting published history, so only they are let through. Never add a commit made after the rule.
const PUBLISHED_BEFORE_SUBJECT_RULE = new Set([
  "a23bf4616c1ef00674e5299191e3316161613edf",
  "2cd98fdf4d432f552a023810f5989f5204b6e059",
]);

/** Why a commit subject or pull request title breaks the format, or nothing. */
export function subjectHit(subject) {
  const line = subject.trim();
  if (GIT_SUBJECT.test(line)) return null;
  if (!SUBJECT.test(line)) return { line: 1, rule: "subject", text: `not type(scope): summary: ${line}` };
  if ([...line].length > SUBJECT_LIMIT) return { line: 1, rule: "subject", text: `${[...line].length} characters, at most ${SUBJECT_LIMIT}: ${line}` };
  return null;
}
// A name a runner or a container gives everyone is no one's own.
const SHARED_NAMES = new Set(["runner", "root", "user", "admin", "administrator", "ubuntu", "cua", "node", "vscode", "codespace"]);

/** What on this machine is its user's own: the user name, the home folder, the git e-mail, the checkout's folder. */
export function localIdentity(read = (args) => execFileSync("git", args, { cwd: repository, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()) {
  const words = new Set();
  const add = (value) => { if (value && value.length >= 3) words.add(value.toLowerCase()); };
  let name = "";
  try { name = userInfo().username; } catch { /* no user */ }
  if (name && !SHARED_NAMES.has(name.toLowerCase())) add(name);
  const home = homedir();
  if (home && !SHARED_NAMES.has(home.split(/[\\/]/).pop()?.toLowerCase() ?? "")) {
    add(home);
    add(home.replaceAll("\\", "/"));
  }
  try { add(read(["config", "user.email"])); } catch { /* not set */ }
  // The checkout, and the main checkout a worktree belongs to.
  const folders = [repository];
  try { folders.push(dirname(read(["rev-parse", "--path-format=absolute", "--git-common-dir"]))); } catch { /* not a repository */ }
  for (const folder of folders) {
    add(folder);
    add(folder.replaceAll("\\", "/"));
  }
  return [...words];
}

const localPattern = (identity) => identity.length
  ? new RegExp(identity.map((word) => word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).map((word) => (/^[\w.-]+$/u.test(word) ? `(?<![\\w.-])${word}(?![\\w-])` : word)).join("|"), "iu")
  : null;

/**
 * Every break of the rules in one public text, as { line, rule, text }. `kinds` limits the rules (all of them by default);
 * `identity` is what counts as this machine's own.
 */
export function textHits(text, { identity = [], kinds } = {}) {
  const local = localPattern(identity);
  const want = (rule) => !kinds || kinds.includes(rule);
  const marks = want("owner") ? hitsOf("public.md", text).filter((hit) => ["owner", "quote", "name"].includes(hit.rule)) : [];
  const hits = [];
  text.split(/\r\n|\n|\r/u).forEach((line, index) => {
    const found = [];
    if (want("language") && LANGUAGE.test(line)) found.push("language");
    if (want("speech") && SPEECH.test(line)) found.push("speech");
    if (want("dated") && DATED.test(line.replace(LEDGER_DATE, "|"))) found.push("dated");
    if (want("build") && BUILD.test(line)) found.push("build");
    if (want("path") && PATH.test(line)) found.push("path");
    if (want("email") && [...line.matchAll(EMAIL)].some(([address]) => !PLACEHOLDER_EMAIL.test(address))) found.push("email");
    if (want("local") && local?.test(line)) found.push("local");
    if (want("skip") && SKIP.test(line)) found.push("skip");
    for (const mark of marks) if (mark.line === index + 1 && !found.includes(mark.rule)) found.push(mark.rule);
    for (const rule of found) hits.push({ line: index + 1, rule, text: line.trim() });
  });
  return hits;
}

/** A commit message as git keeps it: without the lines git strips (comments, and everything under the scissors). */
export function commitMessage(text) {
  const lines = [];
  for (const line of text.split(/\r\n|\n|\r/u)) {
    if (/^# -+ >8 -+$/u.test(line)) break;
    if (!line.startsWith("#")) lines.push(line);
  }
  return lines.join("\n");
}

const PROSE = new Set([".md", ".txt"]);
const CODE_KINDS = ["local", "build"];
const PROSE_KINDS = ["speech", "dated", "build", "path", "email", "local", "owner"];

/** The lines a diff adds, as { path, line, text }; `-U0` output of `git diff`. */
export function addedLines(diff) {
  const added = [];
  let path = null, line = 0;
  for (const row of diff.split("\n")) {
    if (row.startsWith("+++ ")) { path = row === "+++ /dev/null" ? null : row.slice(6); continue; }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(row);
    if (hunk) { line = Number(hunk[1]); continue; }
    if (path && row.startsWith("+")) { added.push({ path, line, text: row.slice(1) }); line++; }
  }
  return added;
}

/** Every break in the commits between `base` and `head` and in the lines they add, as { where, line, rule, text }; git runs
 *  in `cwd` (a worktree's own checkout). */
export function rangeHits(base, head = "HEAD", { cwd = repository, identity = localIdentity(), git = (args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 28 }) } = {}) {
  const from = git(["merge-base", base, head]).trim();
  const hits = [];
  const log = git(["log", "--no-merges", "--format=%H%x00%B%x00", `${from}..${head}`]).split("\0");
  for (let index = 0; index + 1 < log.length; index += 2) {
    const sha = log[index].trim(), message = log[index + 1];
    const subject = PUBLISHED_BEFORE_SUBJECT_RULE.has(sha) ? null : subjectHit(message.trim().split(/\r?\n/u)[0] ?? "");
    for (const hit of [...(subject ? [subject] : []), ...textHits(message, { identity })]) hits.push({ where: `commit ${sha.slice(0, 9)}`, ...hit });
  }
  const diff = git(["diff", "--no-color", "--no-ext-diff", "--no-renames", "-U0", `${from}..${head}`]);
  for (const row of addedLines(diff)) {
    if (!isScanned(row.path) || row.path === "app/scripts/publish-check.test.mjs") continue;
    const kinds = PROSE.has(extname(row.path).toLowerCase()) ? PROSE_KINDS : CODE_KINDS;
    for (const hit of textHits(row.text, { identity, kinds })) hits.push({ where: row.path, ...hit, line: row.line });
  }
  return hits;
}

function report(hits, what) {
  for (const hit of hits) console.log(`${hit.where}:${hit.line}:${hit.rule}: ${[...hit.text].slice(0, 200).join("")}`);
  if (hits.length) {
    console.error(`publish-check: ${hits.length} ${hits.length === 1 ? "line" : "lines"} of ${what} break the publishing rules (.agents/skills/open-pr/SKILL.md, "What public text holds")`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  const args = process.argv.slice(2);
  const value = (flag) => { const at = args.indexOf(flag); return at >= 0 ? args[at + 1] : undefined; };
  const identity = localIdentity();
  if (value("--text") !== undefined) {
    const source = value("--text");
    let text = readFileSync(source === "-" ? 0 : source, "utf8");
    const message = args.includes("--commit-message");
    if (message) text = commitMessage(text);
    const subject = message ? subjectHit(text.trim().split(/\r?\n/u)[0] ?? "") : null;
    report([...(subject ? [subject] : []), ...textHits(text, { identity })].map((hit) => ({ where: source === "-" ? "text" : source, ...hit })), "the text");
  } else if (value("--range") !== undefined) {
    // Git runs where the check is run: a hook in its worktree, verify in its checkout.
    report(rangeHits(value("--range"), value("--head") ?? "HEAD", { cwd: process.cwd(), identity }), "the branch");
  } else if (value("--pr") !== undefined) {
    const pull = JSON.parse(execFileSync("gh", ["pr", "view", value("--pr"), "--json", "title,body"], { cwd: repository, encoding: "utf8" }));
    const subject = subjectHit(pull.title);
    report([...(subject ? [subject] : []), ...textHits(`${pull.title}\n\n${pull.body}`, { identity })].map((hit) => ({ where: `pull request ${value("--pr")}`, ...hit })), "the pull request");
  } else {
    console.error("Usage: publish-check.mjs --text <file | -> [--commit-message] | --range <base> [--head <rev>] | --pr <number>");
    process.exitCode = 2;
  }
}
