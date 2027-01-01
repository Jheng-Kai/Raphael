# Working in Raphael

- Use English for code and everything published.
  The app's interface strings and the translated READMEs (`README.zh-TW.md`, `README.zh-CN.md`) are in their own
  language, and a change to `README.md` changes both translations in the same pull request.
- Code carries no comments and no docstrings, only tool directives and license notices: names, tests and the
  product rules say what it does.
  `app/scripts/strip-comments.mjs --write` removes them, and its rule test keeps them out (R-REPO-01).
  That includes `shortcut:` notes: write none, and name a known limit in the pull request instead.
- This repository is public. Commit messages, pull request titles and bodies, comments, issues, release notes and
  every added line describe the product and the change only, never the conversation a change came from or anyone's
  machine, accounts or data. Follow [open-pr](.agents/skills/open-pr/SKILL.md) for every commit, push and pull
  request; `app/scripts/publish-check.mjs` enforces it in the git hooks, the Claude Code hook, `verify --changed`
  and CI.
- Test what changed (below): the same rule for everyone, every change. Do not run suites by habit.
- Agents do not run `npm run look` (any scene, `--all` included) or `npm run judge`: rendering
  and reading scenes costs far more than it finds. A UI change is checked by its unit, rule and
  look-check unit tests, and by a maintainer on a test build of the change. Browser checks are
  Bombadil properties (`app/scripts/bombadil/`, property-based UI testing), which a maintainer runs by hand; the look
  scripts stay for a maintainer to run by hand too.
- A passing build or test suite alone never proves user-facing behavior.
- Put deterministic steps in scripts. Extend the existing `verify` and `look`
  workflow instead of creating another feature-specific harness.
- A failure seen twice becomes a lint or test rule.
- Read [verify-raphael](.agents/skills/verify-raphael/SKILL.md) and its feature map.
  Keep the map current when behavior or navigation changes.
- Preserve unrelated work and formatting. Report incomplete checks plainly.

## One change, one folder

- Every change has its own branch in its own folder, cut from the newest `origin/main`:
  `git worktree add -b <type>/<name> .worktrees/<name> origin/main`. It installs its own packages (`npm ci` in `app/`,
  `uv sync --locked` in `core/`), never a link to another folder's: tests fail on borrowed packages.
- Finished work is committed and its branch pushed the same day, before there is a pull request: a branch that stands
  on one computer is lost with it. A push alone opens no pull request and starts no CI.
- A pull request follows once the change was tried, or when it needs no trial.
- Merged work leaves the computer at once, not only GitHub: `npm run worktrees -- --clean` (from `app/`) removes the
  folder with its build output and the branch. Run it right after a merge and before starting new work, for what was
  merged elsewhere. It keeps whatever has unsaved files or commits that no merged pull request holds (R-REPO-02).
- At most five folders are in progress. `npm run worktrees` lists them, and what stands only on this computer; finish
  or remove one before opening a sixth.
- Test builds are packed in one fixed folder, and only the newest is kept.

## Test what changed

A change is checked by what it touches and by the regression tests that guard that behavior, never by
running everything. Tests that the change cannot reach, and suites that already passed and that the change
does not touch, are not run again: CI runs the layers a pull request reaches (`app/scripts/ci-layers.mjs`).
The whole Vitest suite with the repository rule tests runs on every pull request; the core suite runs when
the change touches `core/` or a file a core test reads, the tests of the programs that run inside the member's
Linux computer run on Linux when it touches `core/`, and the Rust jobs when it touches `app/src-tauri/`
or a file the shell builds from or reads. A pull request merges only on CI green on its exact commit, and
a skipped layer is green only when the change does not reach it. A full run of every layer is started by
hand (Actions > CI > Run workflow, or `gh workflow run ci.yml --ref <branch>`); nothing runs on a schedule.

From `app/`, `npm run verify -- --changed` is the local check of every change. It works out the selection
from git (everything that differs from where the branch left `origin/main`, committed or not) and runs:

1. `tsc`, the app's own TypeScript check.
2. The Vitest tests related to each changed frontend file (`vitest related`: the tests that import it, and
   changed test files themselves), and the tests that read a changed file as text (a stylesheet's rules;
   `textReaders` in `verify-checks.mjs`).
3. The repository's rule tests, which read the whole tree: the product rules (RULES.md and its area files in
   `.agents/product/rules/`) and their named tests, the feature maps,
   design tokens, focus rings, layout, UI rules, every locale, the history marks (`repo-clean`) and the public
   text rules (`publish-check --tree`).
4. For each changed core package, its test folder (`raphael_core/members/…` → `core/tests/members`), for a
   changed top-level module its test file, each changed core test file, and the core tests that read a changed
   file as text (the shell's method list feeds the boundary tests; `READ_BY_CORE_TESTS` in `verify-checks.mjs`), with
   warnings as errors. Any Python source change under `core/src/raphael_core/` also runs the tool schema check,
   the prompt snapshots and `core/tests/architecture`, whose tests read the whole core.
5. Contrast only when CSS changed, and Rust formatting only when Rust changed.
6. What the branch would publish: its commit messages and added lines (`publish-check.mjs --range`).
7. The critical tier, whatever changed: the tests every `critical` rule names (money, permissions and safety, work
   that ends when it is stopped, nothing of the owner's lost), as `critical` and `critical-ui` (R-TIER-01).

Add to it only what the change itself calls for:

| The change touches | Also run |
| --- | --- |
| UI (markup, CSS, words on screen) | the unit tests of the look checks it changes, and a test build for a maintainer to check; no look run |
| The core loop, a prompt, the tool list or `core/tests/evaluate` | `--contract` (the scenario drivers, the default prompt's size budget, every tool's risk class and the prompt snapshots) |
| Rust that no test build or CI run will compile before hand-off | `--rust` |
| A path offline tests cannot reach (a container, a native call, a provider) | one real run of that path, or record it as unverified |
| The brain/tool path | `npm run verify -- --live` in an authorized live environment |
| ChatGPT plan harness acceptance | `npm run verify -- --harness-live` locally with an isolated ChatGPT plan sign-in |
| The computer image, the container's shape in `vm.py` or the view path | `npm run verify -- --computer` with Docker already running (it never starts Docker, never runs in CI) |

Not run locally unless the table above asks for it: the whole `npm run verify`, `--core`, `--contract` and
`--rust`. Never run by agents: look and judge. Documentation-only changes need diff/link review only.

Report in the pull request which checks ran with their exits, the test build a maintainer checked, and what
was not run and why. A check that could not run is reported as not run, never as passed.

## Definition of done

Follow [product rules](.agents/product/RULES.md), [architecture](.agents/product/ARCHITECTURE.md)
and [verify-raphael](.agents/skills/verify-raphael/SKILL.md). Run the checks of "Test what changed" for the
change, explain omissions and tool blockers, and merge on CI green on the exact commit.
Before a release, test only what changed since the merged pull requests' own checks (the last
fixes and any failure), with `--contract` when the core loop, a prompt or the tool list changed; a CI run
in which every layer passed (frontend, the twelve Python shares, the Linux computer program tests, both Rust
jobs) on the exact commit has run the whole core, frontend and Rust suites, and the release workflow builds
and verifies both installers.
No local `--rust` unless the change calls for it.
CI enforces repository contracts on every PR and the offline suites of the layers it reaches; live checks run
locally and never in CI. A release starts only after a CI run with every layer green, not skipped, on its exact
commit or on one with the same files: a pull request's own run counts only when it reached every layer, so
run CI by hand on the commit when it did not. The version is set in the release's last pull request with `npm run set-version -- x.y.z` (app/),
never in a pull request of its own, and the release runs from main once that merged. Batch the fixes of a day into
few pull requests: each one waits for its CI run. Use the [PR contract](.github/pull_request_template.md)
for commands, exits, rule IDs, evidence and anything unverified. Details stay in the skill.
