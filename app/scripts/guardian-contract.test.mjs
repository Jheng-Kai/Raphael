import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { coreCheck } from "./guardian.mjs";
import { scenes } from "./look/scenes/index.mjs";

const root = resolve(import.meta.dirname, "../..");
// RAPHAEL_STAGED_DOCS names a folder that mirrors the tree with edited documents not applied yet.
const staged = process.env.RAPHAEL_STAGED_DOCS ? resolve(root, process.env.RAPHAEL_STAGED_DOCS) : null;
const located = path => staged && existsSync(resolve(staged, path)) ? resolve(staged, path) : resolve(root, path);
const read = path => readFileSync(located(path), "utf8");

it("CI enforces the offline layers a PR reaches, and the rendered matrix stays local", () => {
  const ci = read(".github/workflows/ci.yml");
  for (const command of ["npm run verify", "pytest -q", "cargo test --locked", "actions/upload-artifact", "merge_group:", "Guardian required gates"])
    expect(ci).toContain(command);
  expect(ci).not.toContain("paths-ignore:");
  expect(ci).toContain("out true true true");
  expect(ci).toContain("node app/scripts/ci-layers.mjs");
  expect(ci).not.toContain("schedule:");
  // A full look run took two hours on the runner; it is local acceptance (AGENTS.md).
  expect(ci).not.toContain("npm run look");
  expect(ci).not.toContain("npm run judge");
  expect(ci).not.toContain("secrets.OPENROUTER_API_KEY");
  expect(ci).toContain("needs: [changes, frontend, python, windows-shell, macos-shell]");
  const live = read(".github/workflows/guardian-live.yml");
  expect(live).toContain("--api-only");
  expect(live).toContain("--max-turns 120");
  expect(live).toContain("Live API matrix SKIP");
});

it("no workflow starts on a schedule, and the required gate accepts only a layer the change does not reach as skipped", () => {
  for (const name of ["ci", "guardian-live", "publish", "release"]) expect(read(`.github/workflows/${name}.yml`)).not.toMatch(/^\s*schedule:/m);
  expect(read(".github/workflows/guardian-live.yml")).toContain("workflow_dispatch:");
  const ci = read(".github/workflows/ci.yml");
  for (const chosen of ["CHOSEN_FRONTEND", "CHOSEN_PYTHON", "CHOSEN_RUST", "needs.changes.result"]) expect(ci).toContain(chosen);
  expect(ci).toContain("was chosen and did not run");
});

it("a release asks CI for a run on its commit in which every layer passed, and does not repeat the suites", () => {
  const release = read(".github/workflows/release.yml");
  expect(release).toContain("ci-gate:");
  expect(release).toContain("needs: ci-gate");
  expect(release).toContain("actions: read");
  for (const job of ["Frontend tests and build", "Windows Rust and Tauri shell", "macOS Rust and Tauri shell", "Python tests (\\(.) of 12)", "range(1; 13)"]) expect(release).toContain(job);
  expect(release).not.toContain('.name == "Guardian required gates"');
  const ci = read(".github/workflows/ci.yml");
  for (const job of ["Frontend tests and build", "Windows Rust and Tauri shell", "macOS Rust and Tauri shell", "Python tests (${{ matrix.share }} of 12)", "share: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]"]) expect(ci).toContain(job);
  // A push run on main checks only the Rust dependencies, so it cannot stand for the whole suite.
  expect(release).toContain('.event != "push"');
  // The suites take longer than a release job may run; CI runs them.
  for (const repeated of ["npm test", "pytest", "cargo test", "cargo clippy"]) expect(release).not.toContain(repeated);
  // Every job has a time limit.
  expect(release.match(/^ {4}timeout-minutes:/gm)).toHaveLength(5);
});

it("CI deals the Python shards by recorded seconds and runs the packaging smoke test only when it can matter", () => {
  const ci = read(".github/workflows/ci.yml");
  expect(ci).toContain("RAPHAEL_RECORD_DURATIONS:");
  expect(ci).toContain("python-durations-");
  expect(existsSync(located("core/tests/shard-durations.json"))).toBe(true);
  expect(ci).toContain("packaging: ${{ steps.packaging.outputs.packaging }}");
  expect(ci).toContain("needs.changes.outputs.packaging == 'true'");
  // The smoke test is informational: the required gates stay the three layers.
  expect(ci).toContain("needs: [changes, frontend, python, windows-shell, macos-shell]");
  expect(ci).not.toMatch(/needs: [[^]]*packaging/);
});

it("portable guard commands use the installed core environment without shell interpolation", () => {
  for (const kind of ["live", "judge"]) {
    const check = coreCheck(kind, kind === "judge" ? ["C:/an evidence path/run"] : []);
    expect(check.cwd).toBe(resolve(root, "core"));
    expect(check.args).toContain(kind === "live" ? "raphael_core.evaluate.guardian" : "raphael_core.evaluate.design_judge");
    expect(check.args).not.toContain("sync");
    expect(check.env.PYTHONPATH.split(process.platform === "win32" ? ";" : ":")[0]).toBe(resolve(root, "core/src"));
    if (kind === "judge") expect(check.args.slice(-2)).toEqual(["--brain", "claude"]);
  }
});

it("every captured scene has feature context for the judge", () => {
  const names = ["navigation", "conversation", "members", "member-computer", "automations", "team-and-rooms", "dictation", "settings-appearance", "connections-mcp", "usage", "onboarding", "owner-polish", "composer-discovery"];
  const mapped = new Set(names.flatMap(name => {
    const path = `.agents/skills/verify-raphael/features/${name}.md`;
    return [...read(path).matchAll(/^npm run look -- (.+)$/gm)].flatMap(([, command]) => command.split(/\s+/));
  }));
  expect(scenes.filter(scene => !mapped.has(scene.name)).map(scene => scene.name)).toEqual([]);
});

it("the hand-off contract requires rule IDs and evidence without claiming unrun acceptance", () => {
  const template = read(".github/pull_request_template.md");
  for (const text of ["RULES IDs", "ARCHITECTURE IDs", "the test build the maintainer checked", "agents run no look or judge", "Unverified", "Live brain matrix"]) expect(template).toContain(text);
  const spec = ".agents/skills/verify-raphael/SKILL.md";
  expect(existsSync(located(spec))).toBe(true);
  expect(read(spec)).toContain("Agents do not run look or judge");
  expect(read("AGENTS.md")).toContain("Agents do not run `npm run look`");
});
