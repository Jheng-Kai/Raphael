import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { failureExcerpt } from "./verify-checks.mjs";

export const shareCount = (environment = process.env, cores = availableParallelism()) => {
  const wanted = Number(environment.RAPHAEL_VERIFY_SHARES);
  return Number.isInteger(wanted) && wanted >= 1 ? wanted : Math.max(1, Math.min(8, Math.floor(cores / 2)));
};

export function summary(log) {
  const lines = log.split(/\r?\n/);
  const failures = lines.filter(line => /^(FAILED|ERROR) /.test(line));
  const last = [...lines].reverse().find(line => /\b(passed|failed|errors?|no tests ran|deselected)\b/.test(line)) ?? "";
  return { failures, last: last.replace(/^=+\s*|\s*=+$/g, "") };
}

export function report(index, shares, code, text) {
  const { failures, last } = summary(text), ok = code === 0 || code === 5;
  const lines = [`share ${index}/${shares}: ${ok ? "PASS" : `FAIL (exit ${code})`} ${last}`, ...failures.map(line => `  ${line}`)];
  if (!ok) lines.push(failures.length ? failureExcerpt(text) : text.split(/\r?\n/).slice(-40).join("\n"));
  return { ok, lines };
}

export function tempArgs(base, index, shares, options = process.env.PYTEST_ADDOPTS ?? "") {
  return shares === 1 && /(?:^|\s)--basetemp(?:=|\s)/.test(options) ? [] : ["--basetemp", join(base, `t${index}`)];
}

function share(python, pytest, index, shares, base) {
  const log = join(base, `share-${index}.log`), fd = openSync(log, "w");
  const args = ["-m", "pytest", "-q", "-ra", ...tempArgs(base, index, shares), ...pytest];
  const env = { ...process.env, ...(shares > 1 ? { RAPHAEL_TEST_SHARE: `${index}/${shares}` } : {}) };
  return new Promise(done => {
    const child = spawn(python, args, { cwd: process.cwd(), windowsHide: true, stdio: ["ignore", fd, fd], env });
    child.on("error", () => { closeSync(fd); done({ index, code: 1, log }); });
    child.on("close", code => { closeSync(fd); done({ index, code: code ?? 1, log }); });
  });
}

export async function run([python, ...pytest], shares = shareCount()) {
  const base = mkdtempSync(join(tmpdir(), "rv-"));
  const results = await Promise.all(Array.from({ length: shares }, (_, i) => share(python, pytest, i + 1, shares, base)));
  let failed = false;
  for (const { index, code, log } of results) {
    const { ok, lines } = report(index, shares, code, readFileSync(log, "utf8"));
    failed ||= !ok;
    for (const line of lines) console.log(line);
  }
  rmSync(base, { recursive: true, force: true });
  return failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await run(process.argv.slice(2));
