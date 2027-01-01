---
name: open-pr
description: Publish work to this public repository the way large open-source projects do - review, commit, bring the branch up to date, push, open the pull request from the template, watch CI, merge and clean up - with every published word kept to "What public text holds". Use for every commit, push, pull request, comment, issue and release note, and whenever a pull request is asked for.
---

# open-pr

This repository is public. A commit message, a pull request's title and body, a comment, an issue, a release note
and every line a change adds can be read by anyone, are copied by every clone and fork, and stay. GitHub keeps each
earlier version of an edited body in its edit history, which anyone can open; only the web page's "Delete revision
from history" removes one, one revision at a time, and no API does. A pushed commit stays in the history. So the text
is written right the first time, and `app/scripts/publish-check.mjs` checks it before it leaves (see Guards).

The rules follow the projects below, read in their current form: the Linux kernel ("Submitting patches" and its rules
for coding assistants), Git (`SubmittingPatches`), Kubernetes (pull request guide and template), Node.js (pull request
guide), Go (contribution guide), Chromium (commit messages), Conventional Commits, GitLab (merge request workflow),
React (pull request template), Hermes Agent (`CONTRIBUTING.md`, pull request template, code health hook) and GitHub's
own documents on removing sensitive data, edit history and push protection.

## What public text holds

- **English only**, in every message, title, body, comment and note. A word on screen is named by its i18n key
  (`speech.read`) or described in English ("the read-aloud action").
- **The product and the change.** The problem as the product's behaviour, what changes, why this way, how it was
  verified and what was not. A reader who never saw the conversation behind it understands the change from the text
  alone (Linux, Git: a message stands on its own).
- **Never anything of the conversation a change came from**, quoted, translated or retold: not the words of the people
  it was made for, not who asked, wanted, reported or decided what, not when they did, not that it was done on someone's
  word, and not the instructions an agent was given. Write the problem as behaviour instead: "Speech output gets its
  own page in the services list, like every other service."
- **Never anything personal**: the names of someone's members, rooms or contacts; their accounts, plans, balances,
  keys, usage or messages; their machine, folders, files, drives or test builds; their database; screenshots of their
  data; chat transcripts; session notes; links into private trackers or notes. Kernel rule: a report or a suggestion is
  credited only when its author made it in public under that name.
- **Public credit only.** A public issue is linked (`Fixes #123`, `Refs #123`). A private report gets no credit line.
- **Synthetic examples.** Fixtures, samples and docs use made-up data (`example.com`, `/Users/<name>`), never
  data copied from someone's machine or account.
- **Evidence without identity.** Commands, exits and counts, and the platform ("Windows 11"), never a user name, a
  home folder or a drive layout.
- Anything private that was published anyway: edit it out at once and tell a maintainer which revisions now sit in
  the edit history and which commits hold it.

## Commit messages

- Subject: `type(scope): summary`, at most 72 characters, imperative mood, no full stop (Linux, Git, Go,
  Conventional Commits, Hermes Agent). Types: `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `chore`, `ci`,
  `build`. The scope is the area (`speech`, `conversation`, `settings`, `look`, `core`). Example:
  `fix(speech): speak a reply sentence by sentence`.
- Body, after a blank line, wrapped at 72: the problem, what the change does and why it is better than the
  alternatives; numbers for performance. Rule IDs (`R-TTS-01`) and trailers (`Fixes #123`) at the end.
- No CI skip marker (`skip ci` in square brackets and its kin: a head that carries one gets no checks), no emoji, no `@` mentions, no AI
  attribution or co-author trailers (Kubernetes, Linux: a person answers for the change).
- One logical change per commit and per pull request (Go, Hermes Agent): no fix mixed with a refactor or a feature.

## Steps

1. **Branch.** Run `npm run worktrees -- --clean` (from `app/`), then work on a task branch in its own worktree
   (`.worktrees/<name>`) with its own packages, cut from `origin/main` (AGENTS.md, "One change, one folder"); never
   commit on `main`.
2. **Review what is staged.** Stage by path, never `git add -A`. Read `git diff --cached` in full: no secret, no
   personal data, no file that is not this change's (notes, logs, build output, a `node_modules` link).
3. **Commit** with a message by the rules above; the `commit-msg` hook checks it.
4. **Bring the branch up to date**: `git fetch origin`, then `git merge origin/main`; resolve conflicts on the branch and
   rerun the checks they touched. Never rebase or force-push a pushed branch.
5. **Verify** what the change touched (AGENTS.md, "Test what changed"): from `app/`, `npm run verify -- --changed`,
   which ends with the publishing check of the branch, and what the table there adds.
6. **Push**: `git push -u origin <branch>`; the `pre-push` hook checks every commit message and added line of the
   branch. Push finished work the same day, before its pull request.
7. **Open the pull request** once the change was tried or needs no trial. Write the body from
   `.github/pull_request_template.md` into a file outside the repository, run
   `node app/scripts/publish-check.mjs --text <file>`, then
   `gh pr create --base main --title "<the commit subject format>" --body-file <file>`. Check the stored title with
   `gh pr view <number> --json title --jq .title`: inside double quotes a shell drops `$name`, backticks and `"`.
8. **CI.** Record the head: `gh pr view <number> --json headRefOid --jq .headRefOid`. A pull request starts CI and the
   Publishing workflow; CI runs the layers the pull request's files reach (`app/scripts/ci-layers.mjs`), so a layer
   it does not reach shows as skipped. When no run has registered after a minute, start them by hand:
   `gh workflow run ci.yml --ref <branch>` (every layer) and `gh workflow run publish.yml --ref <branch>`. Watch with
   `gh run watch <run id>`. Every check must be `completed` and `success` on the recorded head (or `skipped` for a
   layer the pull request does not reach); a red one is read with
   `gh run view <run id> --log-failed`, fixed on the branch, pushed, and watched again.
9. **Merge** only when every check is green on the recorded head:
   `gh pr merge <number> --squash --match-head-commit <head>`. The pull request becomes one commit on `main`, with its
   title and body as the message, so bring both up to date first, and keep a pull request small enough to revert whole.
   A stacked pull request (its base is not `main`, or another open one is based on its branch) merges with `--merge`
   instead: a squash below it makes the ones above conflict. Never go on working on a squashed branch; cut the next one
   from `origin/main`.
10. **Clean up** at once, in the main checkout: `git pull --ff-only`, then `npm run worktrees -- --clean` from `app/`.
    GitHub deletes the merged branch on its side; this removes the folder and the branch on this computer. Files git
    ignores go with the folder, so move out what is worth keeping before the merge.

Editing a published title or body runs the same check first: `gh pr edit <number> --body-file <file>` after
`publish-check.mjs --text <file>`. A comment, an issue and release notes too.

## Guards

All three run `app/scripts/publish-check.mjs` (`publish-check.test.mjs` names and proves every rule it checks).

- **Git hooks**, for every agent and every person: `.githooks/commit-msg` checks a message, `.githooks/pre-push` checks
  the branch. Turn them on once per clone: `git config core.hooksPath .githooks`.
- **Claude Code**: `app/scripts/publish-gate.mjs` as a `PreToolUse` hook on the shell tools refuses a `gh` command that
  publishes text (a pull request, an issue, a comment, a review, a release, a workflow run) or a `git commit` whose
  text breaks the rules, and a `git push` of a branch that does. Wire it in `.claude/settings.local.json` (`"matcher":
  "Bash|PowerShell"`, `node app/scripts/publish-gate.mjs` from the project folder).
- **CI**: `.github/workflows/publish.yml` checks the pull request's title and body when it is opened or edited, and
  the branch's commit messages and added lines.

The rules hold for the whole tree, not only for new lines: `publish-check.mjs --tree` reads every tracked file (prose
for the rules above, code and fixtures for this machine's own names and folders), and `publish-check.test.mjs` runs
it with the rule tests on every pull request.

A rule that keeps refusing honest product text is fixed in the checker with a test, never skipped with
`--no-verify`.
