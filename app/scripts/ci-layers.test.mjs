import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { chooseLayers, layersOf, READ_BY_RUST_TESTS } from "./ci-layers.mjs";
import { READ_BY_CORE_TESTS } from "./verify-checks.mjs";

const root = resolve(import.meta.dirname, "../..");
const everything = { frontend: true, python: true, rust: true, linux: true };
const only = (python, rust, linux) => ({ frontend: true, python, rust, linux });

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

function linuxComputerTests(workflow = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")) {
  const job = workflow.split(/^  (?=[\w-]+:$)/m).find(block => block.startsWith("linux-computer:"));
  return [...(job ?? "").matchAll(/^\s+(tests\/[\w/]+\.py)(?= \\$| \| tee )/gm)].map(([, path]) => `core/${path}`);
}

const WINDOWS_SKIP = String.raw`skipif\(\s*(?:os\.name\s*==\s*["']nt["']|sys\.platform\s*==\s*["']win32["']|[\w.]*\bfcntl is None|not [\w.]*\bSAFE\b)`;

function computerModulesImported(source) {
  const found = new Set();
  for (const [, module, names] of source.matchAll(/^\s*from raphael_core\.computer(?:\.(\w+))? import (\([^)]*\)|[^\n]+)/gm))
    for (const name of module ? [module] : names.match(/\w+/g) ?? []) found.add(name);
  for (const [, module] of source.matchAll(/^\s*import raphael_core\.computer\.(\w+)/gm)) found.add(module);
  return found;
}

function windowsSkipMarkers(sources) {
  return new Set(sources.flatMap(source => [...source.matchAll(new RegExp(String.raw`^(\w+) = pytest\.mark\.${WINDOWS_SKIP}`, "gm"))].map(([, name]) => name)));
}

function holdsTestWindowsSkips(source, markers) {
  return new RegExp(`@pytest\\.mark\\.${WINDOWS_SKIP}`).test(source) || [...markers].some(marker => new RegExp(String.raw`^\s*@${marker}\b`, "m").test(source));
}

describe("the layers a pull request runs", () => {
  it("runs only the frontend suite for a change inside the app's own sources and scripts", () => {
    expect(chooseLayers(["app/src/main/agent.css", "app/scripts/verify.mjs"])).toEqual(only(false, false, false));
  });
  it("adds the Python suite and the Linux computer's program tests for a core change and nothing else", () => {
    expect(chooseLayers(["core/src/raphael_core/app.py", "core/tests/test_app.py"])).toEqual(only(true, false, true));
    expect(chooseLayers(["core/src/raphael_core/computer/checkpoints.py"])).toEqual(only(true, false, true));
    expect(chooseLayers(["core/uv.lock"])).toEqual(only(true, false, true));
  });
  it("runs the Linux computer's program tests only for a change inside the core", () => {
    expect(chooseLayers(["app/src/main/api.ts"]).linux).toBe(false);
    expect(chooseLayers(["app/src-tauri/src/commands.rs"]).linux).toBe(false);
    expect(chooseLayers(["app/scripts/pytest-shards.mjs"]).linux).toBe(false);
    expect(chooseLayers(["app/src/main/agent.css", "core/tests/computer/test_checkpoints.py"]).linux).toBe(true);
  });
  it("adds the Rust jobs for a change in the shell and nothing else", () => {
    expect(chooseLayers(["app/src-tauri/src/avatar.rs", "app/src-tauri/Cargo.toml"])).toEqual(only(false, true, false));
  });
  it("runs only the frontend suite for documentation, however many files", () => {
    expect(chooseLayers(["README.md", "AGENTS.md", ".agents/product/RULES.md", ".agents/skills/open-pr/SKILL.md", ".agents/product/rules/interface.md"])).toEqual(only(false, false, false));
    expect(chooseLayers(["elsewhere/notes.md"])).toEqual(only(false, false, false));
  });
  it("runs every layer a mixed change reaches", () => {
    expect(chooseLayers(["app/src/main/agent.css", "core/src/raphael_core/app.py"])).toEqual(only(true, false, true));
    expect(chooseLayers(["app/src/main/agent.css", "core/src/raphael_core/app.py", "app/src-tauri/src/avatar.rs"])).toEqual(everything);
  });
  it("runs every layer when the CI workflow or the classifier changes, and no layer for another workflow", () => {
    expect(chooseLayers([".github/workflows/ci.yml"])).toEqual(everything);
    expect(chooseLayers(["app/scripts/ci-layers.mjs"])).toEqual(everything);
    expect(chooseLayers([".github/workflows/release.yml", ".github/workflows/publish.yml", ".github/pull_request_template.md"])).toEqual(only(false, false, false));
  });
  it("runs the Python suite for a file a core test reads, and the Rust jobs when the shell reads it too", () => {
    expect(chooseLayers(["app/src/main/api.ts"])).toEqual(only(true, false, false));
    expect(chooseLayers(["app/src/main/service-logos/example.svg"])).toEqual(only(true, false, false));
    expect(chooseLayers(["app/public/wallpapers/day.jpg"])).toEqual(only(true, false, false));
    expect(chooseLayers(["catalog-template/member.schema.json"])).toEqual(only(true, false, false));
    expect(chooseLayers(["catalog-template/scan.mjs"])).toEqual(only(false, false, false));
    expect(chooseLayers(["app/src-tauri/src/commands.rs"])).toEqual(only(true, true, false));
    expect(chooseLayers(["app/scripts/pytest-shards.mjs"])).toEqual(only(true, false, false));
  });
  it("runs the Rust jobs for a file the shell or its build reads", () => {
    expect(chooseLayers(["app/package-lock.json"])).toEqual(only(false, true, false));
    expect(chooseLayers(["app/scripts/tauri.mjs", "app/vite.config.ts"])).toEqual(only(false, true, false));
    expect(chooseLayers(["app/scripts/look/native/startup-probe.js"])).toEqual(only(false, true, false));
    expect(chooseLayers(["core/pyproject.toml"])).toEqual(only(true, true, true));
  });
  it("runs everything for a path that belongs to no layer and is no document, and when no path is known", () => {
    expect(chooseLayers([".gitignore"])).toEqual(everything);
    expect(chooseLayers(["elsewhere/tool.py"])).toEqual(everything);
    expect(chooseLayers([])).toEqual(everything);
    expect(chooseLayers(["", "  "])).toEqual(everything);
  });
  it("reads a path the way git and Windows spell it", () => {
    expect(layersOf(".\\core\\src\\raphael_core\\app.py")).toEqual({ python: true, rust: false, linux: true });
    expect(layersOf("./app/src/main/agent.css")).toEqual({ python: false, rust: false, linux: false });
  });
  it("prints one line per layer from the paths on stdin or in the arguments", () => {
    const script = join(import.meta.dirname, "ci-layers.mjs");
    const piped = spawnSync(process.execPath, [script], { input: "core/src/raphael_core/app.py\nREADME.md\n", encoding: "utf8" });
    expect(piped.stdout).toBe("frontend=true\npython=true\nrust=false\nlinux=true\n");
    const given = spawnSync(process.execPath, [script, "app/src-tauri/src/avatar.rs"], { encoding: "utf8" });
    expect(given.stdout).toBe("frontend=true\npython=false\nrust=true\nlinux=false\n");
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
  it("leaves the tests of the Linux computer's programs reading nothing outside the core, which alone starts them", () => {
    const tests = linuxComputerTests();
    expect(tests.length).toBeGreaterThan(0);
    for (const file of tests) expect(pythonReads.has(file), `${file} does not exist`).toBe(true);
    const outside = tests.flatMap(file => pythonReads.get(file).paths.filter(path => !path.startsWith("core/")).map(path => `${file} reads ${path}`));
    expect(outside, "the Linux job starts only for a change in core/: let ci-layers.mjs send each of these to it").toEqual([]);
  });
  it("finds the reads it is known to find", () => {
    const reads = path => [...pythonReads].filter(([, { paths }]) => paths.includes(path)).map(([file]) => file);
    expect(reads("app/src-tauri/src/commands.rs")).toEqual(expect.arrayContaining(["core/tests/architecture/test_boundaries.py", "core/tests/architecture/test_management_coverage.py"]));
    expect(reads("app/src/main/timeline.ts")).toEqual(["core/tests/integrations/test_toolsets.py"]);
    expect(reads("app/src/main/slime-ids.ts")).toEqual(["core/tests/members/test_slime_ids.py"]);
    expect(reads("app/src-tauri/link/contract")).toEqual(expect.arrayContaining(["core/tests/test_phone_contract.py", "core/tests/agent/test_phone_decisions.py"]));
    expect(chooseLayers(["app/src-tauri/link/contract/members.list.json"])).toEqual(only(true, true, false));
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

describe("the tests of the programs the member's Linux computer runs", () => {
  const linux = linuxComputerTests();
  const vm = readFileSync(join(root, "core/src/raphael_core/computer/vm.py"), "utf8");
  const programs = /^GUEST_PROGRAMS = \(([^)]*)\)/m.exec(vm)[1].match(/\w+/g);
  const sources = new Map(filesUnder("core/tests", ".py").map(file => [file, readFileSync(join(root, file), "utf8")]));
  const markers = windowsSkipMarkers([...sources.values()]);

  it("run on Linux for every test file of such a program that holds a test Windows skips", () => {
    expect(programs).toEqual(expect.arrayContaining(["checkpoints", "files_guest", "job_log"]));
    expect(markers).toContain("in_the_computer");
    const owed = [...sources].filter(([, source]) => [...computerModulesImported(source)].some(name => programs.includes(name)) && holdsTestWindowsSkips(source, markers)).map(([file]) => file);
    expect(owed).toEqual(expect.arrayContaining(["checkpoints", "checkpoint_model", "file_tools", "housekeeping", "write_boundary_computer"].map(name => `core/tests/computer/test_${name}.py`)));
    expect(owed.filter(file => !linux.includes(file)), "add each to the linux-computer job in .github/workflows/ci.yml").toEqual([]);
  });
  it("cover the store of saved work, the file helper and the job log, each file whole and once", () => {
    const named = ["checkpoints", "checkpoint_model", "checkpoint_revision", "checkpoint_time", "file_read", "file_search", "file_tools", "housekeeping"];
    expect(linux).toEqual(expect.arrayContaining(named.map(name => `core/tests/computer/test_${name}.py`)));
    expect(new Set(linux).size).toBe(linux.length);
  });
  it("finds a test Windows skips however it is marked, and a program however it is imported", () => {
    const none = new Set();
    for (const condition of ['os.name == "nt"', "sys.platform == 'win32'", "checkpoints.fcntl is None", "not files_guest.SAFE"])
      expect(holdsTestWindowsSkips(`@pytest.mark.skipif(${condition}, reason="Linux")\ndef test_it():\n    pass\n`, none), condition).toBe(true);
    expect(holdsTestWindowsSkips('@pytest.mark.skipif(os.name == "posix", reason="Windows")\ndef test_it():\n    pass\n', none)).toBe(false);
    const shared = windowsSkipMarkers(['linux_only = pytest.mark.skipif(os.name == "nt", reason="Linux")\n']);
    expect(holdsTestWindowsSkips("from .test_other import linux_only\n\n@linux_only\ndef test_it():\n    pass\n", shared)).toBe(true);
    expect([...computerModulesImported("from raphael_core.computer import (\n    file_tools,\n    files_guest,\n)\n")]).toEqual(["file_tools", "files_guest"]);
    expect([...computerModulesImported("def test_it():\n    import raphael_core.computer.job_log as module\n")]).toEqual(["job_log"]);
    expect([...computerModulesImported("from raphael_core.computer.checkpoints import CheckpointStore\n")]).toEqual(["checkpoints"]);
  });
  it("reads only the files the job runs whole", () => {
    const workflow = "jobs:\n  python:\n    steps:\n      - run: |\n          pytest \\\n            tests/computer/test_a.py \\\n  linux-computer:\n    steps:\n      - run: |\n          pytest -q \\\n            --ignore=tests/computer/test_b.py \\\n            tests/computer/test_c.py::test_one \\\n            tests/computer/test_d.py \\\n            tests/computer/test_e.py | tee pytest.log\n  required:\n    steps:\n      - run: |\n          echo \\\n            tests/computer/test_f.py \\\n";
    expect(linuxComputerTests(workflow)).toEqual(["core/tests/computer/test_d.py", "core/tests/computer/test_e.py"]);
  });
});
