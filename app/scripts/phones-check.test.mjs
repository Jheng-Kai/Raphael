import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { phoneFacing, phonesProblem } from "./phones-check.mjs";

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const facing = [
  "app/src/main/approval.ts", "app/src-tauri/link/src/wire.rs", "app/src-tauri/link/contract/members.list.json",
  "app/src-tauri/src/remote/allow.rs", "core/src/raphael_core/remote.py", "core/src/raphael_core/phone_settings.json",
  "core/src/raphael_core/agent/phone_questions.py",
];

it("knows what phones can see or call", () => {
  expect(phoneFacing([
    ...facing, "app/src/main/approval.test.ts", "app/src-tauri/src/remote/tests.rs", "app/src-tauri/src/lib.rs",
    "core/src/raphael_core/computer/remote_host.py", "core/tests/test_remote.py", "README.md",
  ])).toEqual(facing);
});

it("asks a change of those files for one decision about the phone app", () => {
  const body = line => `## What and why\n\nPhone PR: elsewhere\n\n## Phones\r\n\r\n${line}\r\n\r\n## Evidence\n\nNot needed: elsewhere\n`;
  for (const line of ["Phone PR: https://example.com/pull/1", "Follow-up: the new card, in the phone's issues", "Not needed: only the window's layout changes"]) {
    expect(phonesProblem(body(line), facing), line).toBe("");
  }
  for (const line of ["", "n/a", "Phone PR:", "Not needed: <why>", "<!-- Not needed: a template line -->"]) {
    expect(phonesProblem(body(line), facing), line).toContain("app/src/main/approval.ts");
  }
  expect(phonesProblem("", facing)).toContain("2 more");
  expect(phonesProblem("", ["README.md", "app/src-tauri/src/lib.rs"])).toBe("");
});

it("runs on every opened or edited pull request, and the template asks the question", () => {
  const workflow = read(".github/workflows/publish.yml");
  expect(workflow).toContain("types: [opened, edited, reopened, synchronize]");
  expect(workflow).toContain('node app/scripts/phones-check.mjs "$text"');
  expect(phonesProblem(read(".github/pull_request_template.md"), facing)).not.toBe("");
  expect(read(".github/pull_request_template.md")).toMatch(/^## Phones$/m);
});
