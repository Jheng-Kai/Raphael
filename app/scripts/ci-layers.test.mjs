import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { chooseLayers, layersOf, READ_BY_RUST_TESTS } from "./ci-layers.mjs";
import { READ_BY_CORE_TESTS } from "./verify-checks.mjs";

const root = resolve(import.meta.dirname, "../..");
const everything = { frontend: true, python: true, rust: true };
const only = (python, rust) => ({ frontend: true, python, rust });

function filesUnder(folder, extension) {
  const found = [];
  for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!["__pycache__", "target", "gen", "node_modules", ".venv"].includes(entry.name)) found.push(...filesUnder(path, extension));
    } else if (entry.name.endsWith(extension)) found.push(path);
  }
  return found;
}

describe("the layers a pull request runs", () => {
  it("runs only the frontend suite for a change inside the app's own sources and scripts", () => {
    expect(chooseLayers(["app/src/main/agent.css", "app/scripts/verify.mjs"])).toEqual(only(false, false));
  });
  it("adds the Python suite for a core change and nothing else", () => {
    expect(chooseLayers(["core/src/raphael_core/app.py", "core/tests/test_app.py"])).toEqual(only(true, false));
  });
  it("adds the Rust jobs for a change in the shell and nothing else", () => {
    expect(chooseLayers(["app/src-tauri/src/avatar.rs", "app/src-tauri/Cargo.toml"])).toEqual(only(false, true));
  });
  it("runs only the frontend suite for documentation, however many files", () => {
    expect(chooseLayers(["README.md", "AGENTS.md", ".agents/product/RULES.md", ".agents/skills/open-pr/SKILL.md", ".agents/product/rules/interface.md"])).toEqual(only(false, false));
    expect(chooseLayers(["elsewhere/notes.md"])).toEqual(only(false, false));
  });
  it("runs every layer a mixed change reaches", () => {
    expect(chooseLayers(["app/src/main/agent.css", "core/src/raphael_core/app.py"])).toEqual(only(true, false));
    expect(chooseLayers(["app/src/main/agent.css", "core/src/raphael_core/app.py", "app/src-tauri/src/avatar.rs"])).toEqual(everything);
  });
  it("runs every layer when the CI workflow or the classifier changes, and no layer for another workflow", () => {
    expect(chooseLayers([".github/workflows/ci.yml"])).toEqual(everything);
    expect(chooseLayers(["app/scripts/ci-layers.mjs"])).toEqual(everything);
    expect(chooseLayers([".github/workflows/release.yml", ".github/workflows/publish.yml", ".github/pull_request_template.md"])).toEqual(only(false, false));
  });
  it("runs the Python suite for a file a core test reads, and the Rust jobs when the shell reads it too", () => {
    expect(chooseLayers(["app/src/main/api.ts"])).toEqual(only(true, false));
    expect(chooseLayers(["app/src/main/service-logos/example.svg"])).toEqual(only(true, false));
    expect(chooseLayers(["app/public/wallpapers/day.jpg"])).toEqual(only(true, false));
    expect(chooseLayers(["catalog-template/member.schema.json"])).toEqual(only(true, false));
    expect(chooseLayers(["catalog-template/scan.mjs"])).toEqual(only(false, false));
    expect(chooseLayers(["app/src-tauri/src/commands.rs"])).toEqual(only(true, true));
    expect(chooseLayers(["app/scripts/pytest-shards.mjs"])).toEqual(only(true, false));
  });
  it("runs the Rust jobs for a file the shell or its build reads", () => {
    expect(chooseLayers(["app/package-lock.json"])).toEqual(only(false, true));
    expect(chooseLayers(["app/scripts/tauri.mjs", "app/vite.config.ts"])).toEqual(only(false, true));
    expect(chooseLayers(["app/scripts/look/native/startup-probe.js"])).toEqual(only(false, true));
    expect(chooseLayers(["core/pyproject.toml"])).toEqual(only(true, true));
  });
  it("runs everything for a path that belongs to no layer and is no document, and when no path is known", () => {
    expect(chooseLayers([".gitignore"])).toEqual(everything);
    expect(chooseLayers(["elsewhere/tool.py"])).toEqual(everything);
    expect(chooseLayers([])).toEqual(everything);
    expect(chooseLayers(["", "  "])).toEqual(everything);
  });
  it("reads a path the way git and Windows spell it", () => {
    expect(layersOf(".\\core\\src\\raphael_core\\app.py")).toEqual({ python: true, rust: false });
    expect(layersOf("./app/src/main/agent.css")).toEqual({ python: false, rust: false });
  });
  it("prints one line per layer from the paths on stdin or in the arguments", () => {
    const script = join(import.meta.dirname, "ci-layers.mjs");
    const piped = spawnSync(process.execPath, [script], { input: "core/src/raphael_core/app.py\nREADME.md\n", encoding: "utf8" });
    expect(piped.stdout).toBe("frontend=true\npython=true\nrust=false\n");
    const given = spawnSync(process.execPath, [script, "app/src-tauri/src/avatar.rs"], { encoding: "utf8" });
    expect(given.stdout).toBe("frontend=true\npython=false\nrust=true\n");
  });
});

describe("the files the tests of another layer read", () => {
  const topLevel = new Set(["app", "core", ".agents", ".github", ".githooks", "catalog-template", "share-template"]);
  const quoted = /["']([^"'\n]+)["']/g;
  const joined = /(?:["'][^"'\n]+["']\s*\/\s*)+["'][^"'\n]+["']/g;
  const readInTheirOwnTemporaryTree = {
    "core/tests/evaluate/test_design_cli.py": [".agents/product", ".agents/skills/verify-raphael/features"],
    "core/tests/evaluate/test_design_judge.py": [".agents/product", ".agents/skills/verify-raphael/features"],
  };
  const readOutsideTheRepository = ["core/tests/computer/test_driver_contract.py"];

  function pathsOf(source) {
    const found = new Set();
    for (const [text] of source.matchAll(joined)) found.add([...text.matchAll(quoted)].map(match => match[1]).join("/"));
    for (const [, text] of source.matchAll(quoted)) found.add(text);
    return [...found].filter(path => path.includes("/") && topLevel.has(path.split("/")[0]) && existsSync(join(root, path)));
  }

  const pythonReads = new Map();
  for (const file of filesUnder("core/tests", ".py")) {
    const source = readFileSync(join(root, file), "utf8");
    pythonReads.set(file, { source, paths: pathsOf(source) });
  }

  it("is covered by the classifier for every file a core test reads outside the core", () => {
    const uncovered = [];
    for (const [file, { paths }] of pythonReads) {
      for (const path of paths) {
        if (path.startsWith("core/") || (readInTheirOwnTemporaryTree[file] ?? []).includes(path)) continue;
        const folder = statSync(join(root, path)).isDirectory();
        const covered = folder ? Object.keys(READ_BY_CORE_TESTS).some(key => key.startsWith(`${path}/`)) : chooseLayers([path]).python;
        if (!covered) uncovered.push(`${file} reads ${path}`);
      }
    }
    expect(uncovered, "add each to READ_BY_CORE_TESTS in verify-checks.mjs").toEqual([]);
  });
  it("finds the reads it is known to find", () => {
    const reads = path => [...pythonReads].filter(([, { paths }]) => paths.includes(path)).map(([file]) => file);
    expect(reads("app/src-tauri/src/commands.rs")).toEqual(expect.arrayContaining(["core/tests/architecture/test_boundaries.py", "core/tests/architecture/test_management_coverage.py"]));
    expect(reads("app/src-tauri/src/computer/keys.rs")).toEqual(["core/tests/computer/test_safety.py"]);
    expect(reads("app/src/main/timeline.ts")).toEqual(["core/tests/integrations/test_toolsets.py"]);
    expect(reads("app/src/main/slime-ids.ts")).toEqual(["core/tests/members/test_slime_ids.py"]);
    expect(reads("catalog-template/member.schema.json")).toEqual(["core/tests/members/test_templates.py"]);
    expect(reads("app/public/wallpapers")).toEqual(["core/tests/computer/test_wallpaper.py"]);
    expect(reads("app/src/main")).toEqual(expect.arrayContaining(["core/tests/integrations/test_catalog.py"]));
  });
  it("lists only reads that a test still makes and that still exist", () => {
    for (const [file, paths] of Object.entries(readInTheirOwnTemporaryTree)) for (const path of paths) expect(pythonReads.get(file).paths, `${file} no longer reads ${path}`).toContain(path);
    for (const file of readOutsideTheRepository) expect(pythonReads.has(file), `${file} is gone`).toBe(true);
    for (const key of Object.keys(READ_BY_CORE_TESTS)) expect(existsSync(join(root, key)), `${key} does not exist`).toBe(true);
    for (const key of READ_BY_RUST_TESTS) expect(existsSync(join(root, key)), `${key} does not exist`).toBe(true);
    for (const [key, tests] of Object.entries(READ_BY_CORE_TESTS)) for (const test of tests) expect(existsSync(join(root, "core", test)), `${test} (reader of ${key}) does not exist`).toBe(true);
  });
  it("leaves no core test that climbs out of the core folder without a path this test understands", () => {
    const climbing = [];
    for (const [file, { source, paths }] of pythonReads) {
      const depth = relative("core", file).split(/[\\/]/).length;
      const climbs = [...source.matchAll(/Path\(__file__\)(?:\.resolve\(\))?\.parents\[(\d+)\]/g)].some(match => Number(match[1]) >= depth);
      if (climbs && !paths.length && !readOutsideTheRepository.includes(file)) climbing.push(file);
    }
    expect(climbing, "name what each reads: a literal path of the repository, or list the file in readOutsideTheRepository").toEqual([]);
  });

  it("is covered by the classifier for every file a Rust test reads outside the shell", () => {
    const shell = "app/src-tauri", reads = [];
    for (const file of filesUnder(shell, ".rs")) {
      const source = readFileSync(join(root, file), "utf8"), folder = posix.dirname(file);
      for (const [, path] of source.matchAll(/include_(?:str|bytes)!\("([^"]+)"\)/g)) reads.push([file, posix.join(folder, path)]);
      for (const [, chain] of source.matchAll(/CARGO_MANIFEST_DIR"\)\)((?:\s*\.join\("[^"]+"\))+)/g)) reads.push([file, posix.join(shell, ...[...chain.matchAll(/\.join\("([^"]+)"\)/g)].map(match => match[1]))]);
      for (const [, chain] of source.matchAll(/repo_root\(\)(?:\s*\.unwrap\(\))?((?:\s*\.join\("[^"]+"\))+)/g)) reads.push([file, posix.join(...[...chain.matchAll(/\.join\("([^"]+)"\)/g)].map(match => match[1]))]);
    }
    const outside = reads.filter(([, path]) => !path.startsWith(`${shell}/`));
    expect(outside.map(([, path]) => path)).toEqual(expect.arrayContaining(["app/scripts/look/native/startup-probe.js", "core/pyproject.toml", "app/node_modules/@tauri-apps/cli/tauri.js"]));
    const uncovered = outside.filter(([, path]) => !layersOf(path.includes("/node_modules/") ? "app/package-lock.json" : path).rust).map(([file, path]) => `${file} reads ${path}`);
    expect(uncovered, "add each to READ_BY_RUST_TESTS in ci-layers.mjs").toEqual([]);
  });
});
