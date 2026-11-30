import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, open, readFile, writeFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { coreEnvironment } from "./guardian.mjs";
import { failureExcerpt, verifyChecks } from "./verify-checks.mjs";

const app = resolve(import.meta.dirname, "..");
const execute = promisify(execFile);
// Shared Windows worktrees can opt into a fresh process check before each boundary.
async function waitForIdle() {
  if (process.env.RAPHAEL_VERIFY_WAIT_FOR_IDLE !== "1") return;
  if (process.platform !== "win32") throw new Error("RAPHAEL_VERIFY_WAIT_FOR_IDLE requires Windows");
  const query = `Get-CimInstance Win32_Process | Where-Object {
    $_.Name -match '^(cargo|rustc|pytest|vitest)(\\.exe)?$' -or
    ($_.Name -match '^(python|node|app|raphael)' -and $_.CommandLine -match
      '([p]ytest|[v]itest|scripts[/\\\\][l]ook|[t]auri.+dev|[c]argo.+(build|test|run)|[.]worktrees.+[\\\\/](app|raphael)[.]exe)')
  } | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress`;
  for (;;) {
    const { stdout } = await execute("powershell.exe", ["-NoProfile", "-Command", query], { windowsHide: true });
    if (!stdout.trim()) return;
    console.log(`Waiting for other heavy processes: ${stdout.trim()}`);
    await new Promise(resolve => setTimeout(resolve, 20000));
  }
}
/** The branch a change is measured from: origin/main, or `RAPHAEL_VERIFY_BASE` for work cut from another branch (an
 *  integration branch), so that only that work's own changes are run, not everything the branch under it changed. */
const verifyBase = (environment = process.env) => environment.RAPHAEL_VERIFY_BASE?.trim() || "origin/main";
/** The repository paths a change touched: everything that differs from where it left its base (committed or not), and
 *  new files git does not ignore. */
async function changedFiles() {
  const root = resolve(app, ".."), git = async (...parameters) => (await execute("git", ["-C", root, ...parameters], { windowsHide: true, maxBuffer: 16 << 20 })).stdout;
  const base = (await git("merge-base", "HEAD", verifyBase())).trim();
  const lists = await Promise.all([git("diff", "--name-only", base), git("ls-files", "--others", "--exclude-standard")]);
  return [...new Set(lists.flatMap(list => list.split(/\r?\n/)).filter(Boolean))].sort();
}
const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
const outValue = outIndex < 0 ? undefined : args[outIndex + 1];
if (outIndex >= 0 && outValue && !outValue.startsWith("--")) args.splice(outIndex, 2);
const output = outValue && !outValue.startsWith("--") ? resolve(outValue) : join(app, ".look");
const judgeIndex = args.indexOf("--judge");
const judgeValue = judgeIndex < 0 ? undefined : args[judgeIndex + 1];
if (judgeValue && !judgeValue.startsWith("--")) args.splice(judgeIndex, 2);
const harnessModelIndex = args.indexOf("--harness-model");
if (harnessModelIndex >= 0 && args[harnessModelIndex + 1] && !args[harnessModelIndex + 1].startsWith("--")) {
  args.splice(harnessModelIndex, 2, `--harness-model=${args[harnessModelIndex + 1]}`);
}
const allowed = ["--quick", "--changed", "--core", "--contract", "--rust", "--live", "--harness-live", "--computer", "--help"];
const harnessModels = args.filter(arg => arg.startsWith("--harness-model="));
const unknown = args.find(arg => !allowed.includes(arg) && !harnessModels.includes(arg));
const harness = args.includes("--harness-live");
if (harnessModels.length > 1 || harnessModels.some(arg => arg === "--harness-model=") || (harnessModels.length && !harness)) {
  console.error("--harness-model requires one model and --harness-live");
  process.exitCode = 1;
} else if (harness && (judgeIndex >= 0 || args.some(arg => allowed.includes(arg) && arg !== "--harness-live" && arg !== "--help"))) {
  console.error("--harness-live runs as a standalone check");
  process.exitCode = 1;
} else if (unknown || (args.includes("--quick") && (args.includes("--core") || args.includes("--contract") || args.includes("--rust") || args.includes("--changed")))) {
  console.error(unknown ? `Unknown option: ${unknown}` : "--quick cannot be combined with --changed, --core, --contract or --rust");
  process.exitCode = 1;
} else if (harness && Object.hasOwn(process.env, "CI")) {
  console.error("The ChatGPT plan harness is local only and refuses to run in CI.");
  process.exitCode = 2;
} else if (args.includes("--help")) {
  console.log("npm run verify -- [--quick | --changed] [--contract] [--core] [--rust] [--live] [--computer] [--judge run] [--out dir]\nDefault: tsc, vitest, contrast, and cargo fmt --check outside CI. --quick: tsc + vitest only.\n--changed: only what the change touched since it left origin/main, or RAPHAEL_VERIFY_BASE for work cut from another branch (AGENTS.md, Test what changed): tsc, the Vitest tests related to changed frontend files, the repository's rule tests, the core test folders of changed core packages, and contrast or formatting only when CSS or Rust changed. The whole suites are CI's.\n--contract: also run the core scenario drivers and the default prompt budget (about ten minutes on an idle machine; before a core change is handed back).\n--core: also run offline core pytest with warnings as errors, as CI does (CI runs it on every push; locally it takes far longer).\n--rust: also run cargo fmt --check, offline cargo test for the app and the vendored listener, and Clippy with warnings denied, as CI does.\n--live: paid brain/tool matrix. --computer: isolated real-container acceptance; requires running Linux Docker, never starts Docker and never runs in CI or --core. Image builds may download dependencies.\n--harness-live [--harness-model MODEL]: standalone local Guardian acceptance on a ChatGPT plan.\n--judge run: subscription CLI design review after look (720,1120,1920, both themes).\nLogs and summary: app/.look/verify-*/ (override with --out). Default checks use no network; live checks explicitly opt in. No installs on the host.");
} else {
  await mkdir(output, { recursive: true });
  const directory = await mkdtemp(join(output, "verify-"));
  const changed = args.includes("--changed") ? await changedFiles() : [];
  if (args.includes("--changed")) console.log(`Changed since ${verifyBase()}: ${changed.length ? changed.join(", ") : "nothing"}`);
  const checks = verifyChecks({ args, directory, changed, judge: judgeValue && !judgeValue.startsWith("--") ? judgeValue : undefined });
  if (args.includes("--changed")) for (const check of checks) console.log(`  ${check.name}: ${check.args.filter(arg => !arg.startsWith("-") && arg !== "runner" && arg !== "pytest" && !arg.includes("node_modules") && !arg.includes("vitest-cache")).join(" ")}`);
  const results = [];
  let activeChild, activeCheck;
  const interrupted = signal => {
    // Windows process.kill terminates Python without finally; let container acceptance clean itself up.
    if (activeChild && activeCheck?.name === "computer") {
      try { writeFileSync(activeCheck.env.RAPHAEL_COMPUTER_CANCEL_FILE, "cancel\n"); }
      catch (error) { console.error(`Could not notify computer acceptance to clean up: ${error.message}`); }
    } else activeChild?.kill(signal);
    process.exitCode = 1;
  };
  process.on("SIGINT", interrupted);
  process.on("SIGTERM", interrupted);
  for (const check of checks) {
    if (process.exitCode) break;
    await waitForIdle();
    console.log(`Running ${check.name}...`);
    const start = performance.now(), log = join(directory, `${check.name}.log`);
    const handle = await open(log, "w");
    activeCheck = check;
    let exitCode, error;
    try {
      const result = await new Promise(resolve => {
        activeChild = spawn(check.command, check.args, { cwd: check.cwd, windowsHide: true, shell: false, stdio: ["ignore", handle.fd, handle.fd], env: { ...process.env, ...coreEnvironment(), ...check.env, NO_COLOR: "1", PYTHONDONTWRITEBYTECODE: "1", UV_CACHE_DIR: join(directory, "uv-cache"), CARGO_TARGET_DIR: process.env.CARGO_TARGET_DIR || join(output, "cargo-target") } });
        activeChild.once("error", value => resolve({ exitCode: 1, error: value.message }));
        activeChild.once("close", (code, signal) => resolve({ exitCode: code ?? 1, ...(signal ? { error: `Terminated by ${signal}` } : {}) }));
      });
      exitCode = result.exitCode; error = result.error;
      if (error) await handle.write(`${error}\n`);
    } finally { activeChild = null; activeCheck = null; await handle.close(); }
    if (check.name === "harness-live") process.stdout.write(await readFile(log, "utf8"));
    results.push({ check: check.name, command: check.command, args: check.args, cwd: check.cwd, exitCode, seconds: +((performance.now() - start) / 1000).toFixed(2), log, ...(error ? { error } : {}) });
  }
  process.removeListener("SIGINT", interrupted);
  process.removeListener("SIGTERM", interrupted);
  console.log("\nCheck       Result  Seconds");
  for (const result of results) console.log(`${result.check.padEnd(12)}${(result.exitCode === 0 ? "PASS" : "FAIL").padEnd(8)}${result.seconds}`);
  for (const result of results.filter(result => result.exitCode !== 0 && result.check !== "harness-live")) console.log(`\n--- ${result.check}: ${result.log}\n${failureExcerpt(await readFile(result.log, "utf8"))}`);
  await writeFile(join(directory, "report.json"), JSON.stringify({ results, skipped: checks.slice(results.length).map(check => check.name) }, null, 2) + "\n");
  console.log(`Logs: ${directory}`);
  process.exitCode = process.exitCode || (results.some(result => result.exitCode !== 0) ? 1 : 0);
}
