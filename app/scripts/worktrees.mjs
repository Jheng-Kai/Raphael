import { execFileSync } from "node:child_process";
import { lstatSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const LIMIT = 5;

const run = (command, folder, args) =>
  execFileSync(command, args, { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 }).trim();
const git = (folder, ...args) => run("git", folder, args);
const succeeds = (folder, ...args) => {
  try { git(folder, ...args); return true; } catch { return false; }
};
const lines = (text) => text.split(/\r?\n/).filter(Boolean);

function foldersOf(root) {
  return git(root, "worktree", "list", "--porcelain").split(/\r?\n\r?\n/).map((entry) => {
    const value = (name) => new RegExp(`^${name} (.+)$`, "m").exec(entry)?.[1];
    return { folder: resolve(value("worktree")), branch: value("branch")?.replace("refs/heads/", "") ?? null, tip: value("HEAD") };
  });
}

function present(root, commits) {
  const told = execFileSync("git", ["cat-file", "--batch-check=%(objectname) %(objecttype)"], { cwd: root, encoding: "utf8", input: commits.join("\n"), maxBuffer: 1 << 28 });
  return new Set(lines(told).filter((line) => line.endsWith(" commit")).map((line) => line.split(" ")[0]));
}

function mergedAs(root, { branch, tip }, merged) {
  const own = merged.find((pull) => pull.headRefName === branch && pull.headRefOid === tip);
  if (own || succeeds(root, "merge-base", "--is-ancestor", tip, "origin/main")) return own ?? null;
  for (const pull of merged) if (pull.headRefName === branch && !pull.here) pull.here = succeeds(root, "fetch", "--quiet", "origin", `refs/pull/${pull.number}/head`);
  const here = merged.filter((pull) => pull.here);
  if (!here.length || git(root, "rev-list", "--count", tip, "--not", ...here.map((pull) => pull.headRefOid)) !== "0") return null;
  return here.find((pull) => succeeds(root, "merge-base", "--is-ancestor", tip, pull.headRefOid));
}

export function survey(root, pulls) {
  const [main, ...folders] = foldersOf(root);
  const heads = lines(git(root, "ls-remote", "--heads", "origin")).map((line) => line.split("\t")[0]);
  const here = present(root, [...heads, ...pulls.map((pull) => pull.headRefOid)]);
  const merged = pulls.filter((pull) => pull.state === "MERGED").map((pull) => ({ ...pull, here: here.has(pull.headRefOid) }));
  const held = new Set(folders.map((work) => work.branch));
  const loose = lines(git(root, "for-each-ref", "refs/heads", "--format=%(refname:short) %(objectname)"))
    .map((line) => line.split(" ")).filter(([branch]) => branch !== "main" && branch !== main.branch && !held.has(branch))
    .map(([branch, tip]) => ({ folder: null, branch, tip }));
  return [...folders, ...loose].map((work) => ({
    ...work,
    unsaved: work.folder ? lines(git(work.folder, "status", "--porcelain")).length : 0,
    onlyHere: Number(git(root, "rev-list", "--count", work.tip, "--not", "origin/main", ...here)),
    merged: mergedAs(root, work, merged),
    open: pulls.find((pull) => pull.state === "OPEN" && pull.headRefName === work.branch) ?? null,
  }));
}

function unlinkPackages(folder) {
  const packages = join(folder, "app", "node_modules");
  const found = lstatSync(packages, { throwIfNoEntry: false });
  if (found?.isSymbolicLink()) (process.platform === "win32" ? rmdirSync : unlinkSync)(packages);
}

export function clean(root, works, from = process.cwd()) {
  return works.filter((work) => work.merged).map((work) => {
    const way = work.folder && relative(realpathSync.native(work.folder), realpathSync.native(from));
    const inside = way !== null && !isAbsolute(way) && !way.startsWith("..");
    if (work.unsaved) return { work, kept: `unsaved files: ${work.unsaved}` };
    if (inside) return { work, kept: "this command runs inside it" };
    try {
      if (work.folder) {
        unlinkPackages(work.folder);
        git(root, "worktree", "remove", work.folder);
      }
      if (work.branch) git(root, "branch", "-D", work.branch);
      return { work, kept: null };
    } catch (error) {
      return { work, kept: lines(String(error.stderr || error.message))[0] };
    }
  });
}

export const nameOf = (work) => [work.folder ? basename(work.folder) : "no folder", work.branch ?? "no branch"].join(", ");

export function stateOf(work) {
  return [
    work.merged ? `merged as pull request ${work.merged.number}, --clean removes it` : work.open ? `pull request ${work.open.number} open` : null,
    !work.merged && work.onlyHere ? `commits only on this computer: ${work.onlyHere}` : null,
    work.unsaved ? `unsaved files: ${work.unsaved}` : null,
  ].filter(Boolean).join("; ") || "nothing unsaved";
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = foldersOf(dirname(fileURLToPath(import.meta.url)))[0].folder;
  git(root, "fetch", "--quiet", "--prune", "origin");
  const pulls = JSON.parse(run("gh", root, ["pr", "list", "--state", "all", "--limit", "2000", "--json", "number,state,headRefName,headRefOid,isCrossRepository"]))
    .filter((pull) => !pull.isCrossRepository);
  const works = survey(root, pulls);
  if (process.argv.includes("--clean")) {
    const done = clean(root, works);
    for (const { work, kept } of done) console.log(kept ? `kept     ${nameOf(work)}: ${kept}` : `removed  ${nameOf(work)}`);
    if (!done.length) console.log("No merged work is left on this computer.");
  } else {
    for (const work of works) console.log(`${nameOf(work)}: ${stateOf(work)}`);
    const going = works.filter((work) => work.folder && !work.merged).length;
    console.log(`\n${going} working folders in progress${going > LIMIT ? `, more than ${LIMIT}: finish or remove one before opening another` : ""}.`);
  }
}
