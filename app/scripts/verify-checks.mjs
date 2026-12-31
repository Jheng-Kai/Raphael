import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { coreCheck } from "./guardian.mjs";

const app = resolve(import.meta.dirname, ".."), root = resolve(app, "..");
const CI_WORKERS = 3;
const TOOL_SCHEMAS = "tests/brain/test_tool_schemas.py", PROMPT_SNAPSHOTS = "tests/test_prompt_snapshots.py", ARCHITECTURE = "tests/architecture";
export const CORE_CONTRACT = ["tests/evaluate", "tests/members/test_management_discovery.py", "tests/architecture/test_dispatch_inventory.py", PROMPT_SNAPSHOTS];

export const RULE_TESTS = ["src/architecture", "guardian-contract", "feature-map", "src/design-tokens", "src/focus-rings", "src/motion-rules", "src/layout.test", "src/main/nav-layer-rule.test", "scripts/look/native/catalogs.test", "src/ui-rules", "src/main/ui.test", "i18n/i18n.test", "scripts/repo-clean", "scripts/file-length", "scripts/strip-comments", "scripts/publish-check", "scripts/publish-gate", "src/main/settings-paths"];

export const READ_BY_CORE_TESTS = {
  "app/src-tauri/link/contract/": ["tests/test_phone_contract.py", "tests/agent/test_phone_decisions.py"],
  "core/src/raphael_core/phone_settings.json": ["tests/test_phone_contract.py"],
  "app/src-tauri/src/remote/allow.rs": ["tests/test_remote.py"],
  "app/src-tauri/src/commands.rs": ["tests/test_remote.py", "tests/architecture/test_boundaries.py", "tests/architecture/test_management_coverage.py"],
  "app/src-tauri/src/core_process.rs": ["tests/architecture/test_fault_points.py"],
  "app/src/main/api.ts": ["tests/architecture/test_management_coverage.py"],
  "app/src/main/cli-list.ts": ["tests/agent/cli/test_brain_table.py"],
  "app/src/main/types.ts": ["tests/agent/test_self_diagnosis.py"],
  "app/src/main/slime-ids.ts": ["tests/members/test_slime_ids.py"],
  "app/src/main/timeline.ts": ["tests/integrations/test_toolsets.py"],
  "app/src/main/service-icons.ts": ["tests/integrations/test_catalog.py"],
  "app/src/main/service-logos/": ["tests/integrations/test_catalog.py"],
  "app/public/wallpapers/": ["tests/computer/test_wallpaper.py"],
  "catalog-template/member.schema.json": ["tests/members/test_templates.py"],
  "core/src/raphael_core/management.py": ["tests/architecture/test_management_coverage.py"],
};

export const CRITICAL = "critical";

export function ledgerText(read = path => readFileSync(join(root, path), "utf8")) {
  const area = ".agents/product/rules";
  return [".agents/product/RULES.md", ...readdirSync(join(root, area)).filter(name => name.endsWith(".md")).sort().map(name => `${area}/${name}`)].map(read).join("\n");
}

export function criticalTests(ledger = ledgerText()) {
  const core = new Set(), front = new Set();
  for (const row of ledger.split("\n").filter(line => /^\| R-[A-Z]/.test(line) && line.split("|")[5]?.trim() === CRITICAL)) {
    for (const [, path, title] of row.matchAll(/([\w./-]+(?:\.test\.(?:ts|mjs)|test_\w+\.py))::([^|;]+)/g)) {
      if (path.startsWith("core/")) core.add(`${path.slice("core/".length)}::${title.trim()}`);
      else if (path.startsWith("app/")) front.add(path.slice("app/".length));
    }
  }
  return { core: [...core].sort(), front: [...front].sort() };
}

export const readersOf = file =>Object.entries(READ_BY_CORE_TESTS).filter(([key]) => key.endsWith("/") ? file.startsWith(key) : key === file).flatMap(([, tests]) => tests);

export function coreTargets(changed, exists = path => existsSync(join(root, "core", path))) {
  const targets = new Set();
  if (changed.some(file => /^core\/src\/raphael_core\/.+\.py$/.test(file))) for (const always of [TOOL_SCHEMAS, PROMPT_SNAPSHOTS, ARCHITECTURE]) if (exists(always)) targets.add(always);
  for (const file of changed) {
    for (const reader of readersOf(file)) if (exists(reader)) targets.add(reader);
    const inPackage = /^core\/src\/raphael_core\/([^/]+)\//.exec(file), module = /^core\/src\/raphael_core\/([^/]+)\.py$/.exec(file);
    const test = /^core\/(tests\/.+\.py)$/.exec(file);
    if (inPackage && exists(`tests/${inPackage[1]}`)) targets.add(`tests/${inPackage[1]}`);
    else if (module && exists(`tests/test_${module[1]}.py`)) targets.add(`tests/test_${module[1]}.py`);
    else if (test && exists(test[1])) targets.add(test[1].endsWith("/conftest.py") ? test[1].slice(0, -"/conftest.py".length) : test[1]);
  }
  return [...targets].filter(target => ![...targets].some(other => other !== target && target.startsWith(`${other}/`))).sort();
}

function frontendTests() {
  return ["src", "scripts"].flatMap(folder => readdirSync(join(app, folder), { recursive: true })
    .map(path => `${folder}/${String(path).replaceAll("\\", "/")}`)
    .filter(path => /\.test\.(ts|mjs)$/.test(path) && !path.includes("node_modules/")));
}

export function textReaders(front, tests = frontendTests(), read = path => readFileSync(join(app, path), "utf8")) {
  const names = [...new Set(front.map(file => file.split("/").pop()))].filter(name => !/\.test\.(ts|mjs)$/.test(name));
  if (!names.length) return [];
  const named = new RegExp(`["'\`/](?:${names.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})["'\`]`);
  return tests.filter(test => !front.includes(test) && named.test(read(test)));
}

const FAILURE_SUMMARY = /Failed Tests|^=+ FAILURES =+$|^failures:$|short test summary info/;

export function failureExcerpt(text) {
  const lines = text.replace(/\r/g, "").split("\n");
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  const start = lines.findIndex(line => FAILURE_SUMMARY.test(line));
  return (start < 0 ? lines.slice(-60) : lines.slice(start, start + 400)).join("\n");
}

export function verifyChecks({ args, directory, judge, environment = process.env, changed = [] }) {
  if (args.includes("--harness-live")) {
    const model = args.find(arg => arg.startsWith("--harness-model="))?.slice("--harness-model=".length);
    return [coreCheck("harness-live", model ? ["--model", model] : [])];
  }
  const vitest = [join(app, "node_modules/vitest/vitest.mjs")], vitestOptions = ["--configLoader", "runner", `--maxWorkers=${environment.CI ? CI_WORKERS : 2}`, "--no-cache", "--fsModuleCachePath", join(directory, "vitest-cache")];
  const core = join(root, "core"), python = environment.RAPHAEL_CORE_PYTHON || join(core, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  const pytestCheck = (name, targets) => {
    const files = targets.length ? { [join(directory, `${name}.pytest-args`)]: `${targets.join("\n")}\n` } : {};
    const options = ["-p", "no:cacheprovider", "-W", "error", ...Object.keys(files).map(list => `@${list}`)];
    return existsSync(python) ? { name, command: process.execPath, args: [join(app, "scripts/pytest-shards.mjs"), python, ...options], cwd: core, files }
      : { name, command: "uv", args: ["run", "--offline", "--frozen", "--no-sync", "python", "-m", "pytest", ...options], cwd: core, files };
  };
  const tauri = join(app, "src-tauri"), rust = args.includes("--rust"), only = args.includes("--changed");
  const checks = [{ name: "tsc", command: process.execPath, args: [join(app, "node_modules/typescript/bin/tsc"), "--noEmit"], cwd: app }];
  if (only) {
    const front = changed.filter(file => /^app\/(src|scripts)\/.+\.(ts|mjs|js|css)$/.test(file)).map(file => file.slice("app/".length));
    if (front.length) checks.push({ name: "related", command: process.execPath, args: [...vitest, "related", "--run", "--passWithNoTests", ...vitestOptions, ...front, ...textReaders(front)], cwd: app });
    checks.push({ name: "rules", command: process.execPath, args: [...vitest, "run", ...vitestOptions, ...RULE_TESTS], cwd: app });
    checks.push({ name: "publish", command: process.execPath, args: [join(app, "scripts/publish-check.mjs"), "--range", environment.RAPHAEL_VERIFY_BASE?.trim() || "origin/main"], cwd: root });
    if (changed.some(file => /^app\/src\/.+\.css$/.test(file))) checks.push({ name: "contrast", command: process.execPath, args: [join(app, "scripts/check-palette.mjs")], cwd: app });
    const targets = coreTargets(changed), critical = criticalTests();
    if (targets.length) checks.push(pytestCheck("core", targets));
    const uncovered = critical.core.filter(id => !targets.some(target => id.startsWith(`${target}/`) || id.startsWith(`${target}::`)));
    if (uncovered.length) checks.push(pytestCheck("critical", uncovered));
    if (critical.front.length) checks.push({ name: "critical-ui", command: process.execPath, args: [...vitest, "run", ...vitestOptions, ...critical.front], cwd: app });
  } else {
    checks.push({ name: "vitest", command: process.execPath, args: [...vitest, "run", ...vitestOptions], cwd: app });
    if (!args.includes("--quick")) checks.push({ name: "contrast", command: process.execPath, args: [join(app, "scripts/check-palette.mjs")], cwd: app });
  }
  const whole = args.includes("--core"), contract = args.includes("--contract") && !whole;
  if (whole || contract) checks.push(pytestCheck(contract ? "contract" : "pytest", contract ? CORE_CONTRACT : []));
  const rustTouched = !only || changed.some(file => file.startsWith("app/src-tauri/") && file.endsWith(".rs"));
  if (rust || (!args.includes("--quick") && !environment.CI && rustTouched)) checks.push({ name: "rustfmt", command: "cargo", args: ["fmt", "--all", "--", "--check"], cwd: tauri });
  if (rust) {
    checks.push(
      { name: "cargo", command: "cargo", args: ["test", "--offline", "--locked", "--workspace"], cwd: tauri },
      { name: "listener", command: "cargo", args: ["test", "--offline", "--locked", "--lib", "--manifest-path", "vendor/handy-keys/Cargo.toml"], cwd: tauri },
      { name: "clippy", command: "cargo", args: ["clippy", "--offline", "--locked", "--workspace", "--all-targets", "--", "-D", "warnings"], cwd: tauri },
    );
  }
  if (args.includes("--live")) checks.push(coreCheck("live"));
  if (args.includes("--computer")) {
    const computer = coreCheck("computer", ["--out", directory]);
    computer.env.RAPHAEL_COMPUTER_CANCEL_FILE = join(directory, "computer.cancel");
    checks.push(computer);
  }
  if (judge) checks.push(coreCheck("judge", [resolve(judge)]));
  return checks;
}
