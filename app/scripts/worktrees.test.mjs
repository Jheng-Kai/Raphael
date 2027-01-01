import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { clean, stateOf, survey } from "./worktrees.mjs";

const person = { GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };
const git = (folder, ...args) =>
  execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], { cwd: folder, encoding: "utf8", env: { ...process.env, ...person }, stdio: ["ignore", "pipe", "pipe"] }).trim();

let base, root;
const at = (name) => join(root, ".worktrees", name);
const commit = (folder, file) => {
  writeFileSync(join(folder, file), file);
  git(folder, "add", file);
  git(folder, "commit", "-q", "-m", file);
  return git(folder, "rev-parse", "HEAD");
};
const open = (name) => git(root, "worktree", "add", "-q", "-b", `fix/${name}`, at(name), "origin/main");
const pull = (number, name, headRefOid, state = "MERGED") => ({ number, state, headRefName: `fix/${name}`, headRefOid });
const branches = () => git(root, "for-each-ref", "refs/heads", "--format=%(refname:short)").split("\n");

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "worktrees-test-"));
  root = join(base, "main");
  git(base, "init", "-q", "--bare", "-b", "main", "origin.git");
  git(base, "clone", "-q", "origin.git", "main");
  git(root, "checkout", "-q", "-B", "main");
  writeFileSync(join(root, ".gitignore"), "/.worktrees/\nnode_modules\n");
  git(root, "add", ".gitignore");
  commit(root, "start");
  git(root, "push", "-q", "-u", "origin", "main");
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

it("removes the folder and the branch of merged work and keeps everything else (R-REPO-02)", () => {
  const tips = {};
  for (const name of ["squashed", "unsaved", "continued", "waiting", "fresh", "reused", "folderless"]) {
    open(name);
    if (name !== "fresh" && name !== "reused") tips[name] = commit(at(name), name);
  }
  git(at("waiting"), "push", "-q", "origin", "fix/waiting");
  writeFileSync(join(at("unsaved"), "note"), "not committed");
  commit(at("continued"), "later");
  git(root, "worktree", "remove", at("folderless"));
  const shared = join(base, "packages");
  mkdirSync(shared);
  writeFileSync(join(shared, "kept"), "");
  mkdirSync(join(at("squashed"), "app"));
  symlinkSync(shared, join(at("squashed"), "app", "node_modules"), "junction");
  const pulls = [
    pull(1, "squashed", tips.squashed), pull(2, "unsaved", tips.unsaved), pull(3, "continued", tips.continued),
    pull(4, "waiting", tips.waiting, "OPEN"), pull(5, "reused", tips.squashed), pull(6, "folderless", tips.folderless),
  ];

  const works = survey(root, pulls);
  const told = Object.fromEntries(works.map((work) => [work.branch, stateOf(work)]));
  expect(told).toEqual({
    "fix/squashed": "merged as pull request 1, --clean removes it",
    "fix/unsaved": "merged as pull request 2, --clean removes it; unsaved files: 1",
    "fix/continued": "commits only on this computer: 1",
    "fix/waiting": "pull request 4 open",
    "fix/fresh": "nothing unsaved",
    "fix/reused": "nothing unsaved",
    "fix/folderless": "merged as pull request 6, --clean removes it",
  });

  const done = clean(root, works, root);
  expect(done.map(({ work, kept }) => [work.branch, kept])).toEqual([["fix/squashed", null], ["fix/unsaved", "unsaved files: 1"], ["fix/folderless", null]]);
  expect(existsSync(at("squashed"))).toBe(false);
  expect(existsSync(join(shared, "kept"))).toBe(true);
  for (const name of ["unsaved", "continued", "waiting", "fresh", "reused"]) expect(existsSync(at(name)), name).toBe(true);
  expect(branches()).toEqual(["fix/continued", "fix/fresh", "fix/reused", "fix/unsaved", "fix/waiting", "main"]);
});

it("knows work that was merged inside another pull request", () => {
  open("part");
  const part = commit(at("part"), "part");
  git(root, "worktree", "add", "-q", "--detach", at("looked-at"), part);
  git(root, "worktree", "add", "-q", "-b", "feat/whole", at("whole"), part);
  const whole = commit(at("whole"), "whole");
  const works = survey(root, [{ number: 20, state: "MERGED", headRefName: "feat/whole", headRefOid: whole }]).filter((work) => work.merged);
  expect(clean(root, works, root).map(({ work, kept }) => [work.branch, kept])).toEqual([[null, null], ["fix/part", null], ["feat/whole", null]]);
  expect(["part", "looked-at", "whole"].some((name) => existsSync(at(name)))).toBe(false);
});

it("keeps merged work that is locked or that the command runs in", () => {
  for (const name of ["locked", "standing"]) open(name);
  const pulls = ["locked", "standing"].map((name, index) => pull(10 + index, name, commit(at(name), name)));
  git(root, "worktree", "lock", at("locked"));
  const done = clean(root, survey(root, pulls), at("standing"));
  expect(done.map(({ work, kept }) => [work.branch, kept !== null])).toEqual([["fix/locked", true], ["fix/standing", true]]);
  expect(existsSync(at("locked")) && existsSync(at("standing"))).toBe(true);
});
