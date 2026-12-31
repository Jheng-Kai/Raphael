import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readersOf } from "./verify-checks.mjs";

export const READ_BY_RUST_TESTS = [
  "core/pyproject.toml",
  "core/src/raphael_core/phone_settings.json",
  "app/package.json",
  "app/package-lock.json",
  "app/scripts/tauri.mjs",
  "app/scripts/make-update-pack.mjs",
  "app/scripts/look/native/startup-probe.js",
  "app/vite.config.ts",
  "app/tsconfig.json",
  "app/index.html",
  "app/learned.html",
  "app/overlay.html",
  "app/permission-guide.html",
];

export const DECIDES_HOW_PYTHON_RUNS = ["app/scripts/pytest-shards.mjs"];

export const RUN_EVERY_LAYER = [".github/workflows/ci.yml", "app/scripts/ci-layers.mjs"];

export const FRONTEND_ONLY_FOLDERS = ["app/", ".agents/", ".github/", ".githooks/", "share-template/", "catalog-template/"];

const normalize = path => path.trim().replaceAll("\\", "/").replace(/^\.\//, "");

export function layersOf(file) {
  const path = normalize(file);
  if (RUN_EVERY_LAYER.includes(path)) return { python: true, rust: true, linux: true };
  const reach = { python: false, rust: false, linux: false };
  let known = false;
  if (path.startsWith("core/")) reach.python = reach.linux = known = true;
  if (path.startsWith("app/src-tauri/")) reach.rust = known = true;
  if (DECIDES_HOW_PYTHON_RUNS.includes(path) || readersOf(path).length) reach.python = known = true;
  if (READ_BY_RUST_TESTS.includes(path)) reach.rust = known = true;
  if (!known && (path.endsWith(".md") || FRONTEND_ONLY_FOLDERS.some(folder => path.startsWith(folder)))) known = true;
  return known ? reach : { python: true, rust: true, linux: true };
}

export function chooseLayers(files) {
  const paths = files.map(normalize).filter(Boolean);
  if (!paths.length) return { frontend: true, python: true, rust: true, linux: true };
  const reached = paths.map(layersOf);
  const any = layer => reached.some(reach => reach[layer]);
  return { frontend: true, python: any("python"), rust: any("rust"), linux: any("linux") };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const given = process.argv.slice(2);
  const layers = chooseLayers(given.length ? given : readFileSync(0, "utf8").split(/\r?\n/));
  for (const name of ["frontend", "python", "rust", "linux"]) console.log(`${name}=${layers[name]}`);
}
