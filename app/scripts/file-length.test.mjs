import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));
const ceilings = {
  "app/scripts/look/checks.mjs": 13297,
  "app/scripts/look/mock-ipc.js": 2882,
  "app/src-tauri/src/commands.rs": 4940,
  "app/src-tauri/src/dictation.rs": 9055,
  "app/src-tauri/src/hotkey.rs": 2363,
  "app/src-tauri/src/learn/uia.rs": 2172,
  "app/src/main/connections.test.ts": 2649,
  "app/src/main/pages/agent-members.test.ts": 2803,
  "app/src/main/pages/agent.ts": 2375,
  "core/src/raphael_core/agent/service.py": 6226,
  "core/src/raphael_core/background/service.py": 3886,
  "core/src/raphael_core/brain/db.py": 2967,
  "core/src/raphael_core/computer/vm.py": 2273,
  "core/src/raphael_core/computer/vm_tools.py": 2511,
  "core/src/raphael_core/evaluate/computer_acceptance.py": 2866,
  "core/src/raphael_core/members/service.py": 3006,
  "core/tests/brain/test_db.py": 2691,
  "core/tests/brain/test_service.py": 2133,
  "core/tests/device/test_dictation.py": 2662,
  "core/tests/evaluate/test_computer_acceptance.py": 2062,
  "core/tests/test_app.py": 2899,
};

it("keeps code within 2000 lines and retires exceptions as files shrink", () => {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" });
  const remaining = new Set(Object.keys(ceilings));
  const violations = [];
  for (const path of files.split("\0")) {
    if (!/\.(?:py|rs|[cm]?[jt]sx?|css|html|sh|ps1|swift|c|cpp|h|spec|nsh)$/.test(path)) continue;
    if (/(^|\/)(vendor|LICENSE|LICENCE)|\/_ui_words_data\.py$|^app\/src\/main\/i18n\/[a-z]{2}(?:-[A-Z]{2})?\.ts$/i.test(path)) continue;
    const text = readFileSync(new URL("../../" + path, import.meta.url), "utf8");
    const lines = text.split("\n").length - Number(text.endsWith("\n"));
    if (lines > 2000) remaining.delete(path);
    if (lines > (ceilings[path] ?? 2000)) violations.push({ path, lines });
  }
  expect(violations).toEqual([]);
  expect([...remaining]).toEqual([]);
}, 60000);
