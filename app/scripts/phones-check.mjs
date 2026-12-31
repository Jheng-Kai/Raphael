import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const PHONE_FACING = /^(?:app\/src\/|app\/src-tauri\/(?:link|src\/remote)\/|core\/src\/raphael_core\/(?:\w+\/)*(?:phone_\w+\.(?:py|json)|remote\.py)$)/;
const TEST = /\.test\.[mc]?[jt]s$|\/tests\.rs$/;
const DECISION = /^(?:Phone PR|Follow-up|Not needed):[ \t]*[^\s<]/m;

export const phoneFacing = files => files.filter(file => PHONE_FACING.test(file) && !TEST.test(file));

export function phonesProblem(body, files) {
  const facing = phoneFacing(files);
  if (!facing.length) return "";
  const text = body.replace(/\r\n/g, "\n").replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  if (DECISION.test(text.split(/^##[ \t]+/m).find(section => /^Phones[ \t]*\n/.test(section)) ?? "")) return "";
  return `This pull request changes what phones can see or call (${facing.slice(0, 5).join(", ")}${facing.length > 5 ? `, ${facing.length - 5} more` : ""}).
Say in its Phones section, in one line, whether the phone app needs a change:
Phone PR: <link>
Follow-up: <what and where>
Not needed: <why>`;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [body, base = "origin/main"] = process.argv.slice(2);
  const files = execFileSync("git", ["diff", "--name-only", "--no-renames", `${base}...HEAD`], { encoding: "utf8", maxBuffer: 1 << 28 }).split("\n").filter(Boolean);
  const problem = phonesProblem(readFileSync(body, "utf8"), files);
  if (problem) {
    console.error(problem);
    process.exitCode = 1;
  }
}
