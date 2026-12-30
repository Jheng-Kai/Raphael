import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript-6";

const script = fileURLToPath(import.meta.url);
const defaultRepository = resolve(dirname(script), "..", "..");

export const ROOTS = [
  "core/src", "core/tests", "core/packaging", "app/src", "app/scripts", "app/src-tauri/src", "app/src-tauri/tests", "app/src-tauri/link",
  "app/src-tauri/build.rs", "app/vite.config.ts", "app/vitest.config.ts", "catalog-template/scripts", "catalog-template/tests",
  "share-template",
];

export const SKIPPED = ["core/tests/agent/fixtures/claude_code_bundle.js"];

const LANGUAGES = {
  ".py": "python", ".ts": "script", ".tsx": "script", ".mts": "script", ".cts": "script", ".js": "script", ".mjs": "script",
  ".cjs": "script", ".rs": "rust", ".css": "css",
  ".dart": "dart", ".swift": "swift", ".kt": "kotlin", ".kts": "kotlin", ".gradle": "gradle",
  ".xcconfig": "xcode", ".pbxproj": "xcode", ".m": "xcode", ".h": "xcode",
  ".xcscheme": "xml", ".xcworkspacedata": "xml", ".xcsettings": "xml", ".storyboard": "xml", ".xib": "xml",
  ".plist": "xml", ".entitlements": "xml", ".xml": "xml", ".xcprivacy": "xml",
};

const SCRIPT_DIRECTIVE = /^(?:\/\/\/\s*<(?:reference|amd-module|amd-dependency)\b|\/[/*]\s*(?:@ts-(?:expect-error|ignore|nocheck|check)\b|@vitest-environment\b|eslint-(?:disable|enable)\b|prettier-ignore\b|biome-ignore\b|@vite-ignore\b|[#@]__PURE__|[cv]8 ignore\b|istanbul ignore\b))/;
const NOTICE = /^Adapted from [\w.-]+\/[\w.-]+(?: and [\w.-]+\/[\w.-]+)* \([\w .+-]+\)\.$/;
const OPENERS = new Set(["{", "(", "["]);

const isNotice = (comment) => NOTICE.test(comment.replace(/^\/[/*][/!*]?\s*/, "").replace(/\s*\*\/$/, ""));

export function languageOf(path) {
  const dot = path.lastIndexOf(".");
  return dot > path.lastIndexOf("/") ? LANGUAGES[path.slice(dot).toLowerCase()] ?? null : null;
}

export function scopedFiles(repository = defaultRepository, roots = ROOTS, skipped = SKIPPED) {
  const listing = execFileSync("git", ["ls-files", "-z", "--", ...roots], { cwd: repository, maxBuffer: 1 << 28 }).toString("utf8");
  return listing.split("\0").filter((path) => path && languageOf(path) && !skipped.includes(path) && existsSync(join(repository, path)));
}

function scriptKind(path) {
  if (path.endsWith(".tsx")) return ts.ScriptKind.TSX;
  return /\.[mc]?ts$/.test(path) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
}

function scriptLeaves(path, text) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false, scriptKind(path));
  const leaves = [];
  const visit = (node) => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    const children = node.getChildren(file);
    if (children.length) children.forEach(visit);
    else leaves.push(node);
  };
  visit(file);
  return { file, leaves };
}

function scriptComments(path, text) {
  const ranges = new Map();
  for (const leaf of scriptLeaves(path, text).leaves) {
    const trivia = [...(ts.getTrailingCommentRanges(text, leaf.pos) ?? []), ...(ts.getLeadingCommentRanges(text, leaf.pos) ?? [])];
    for (const range of trivia) ranges.set(range.pos, [range.pos, range.end]);
  }
  return [...ranges.values()].filter(([start, end]) => !SCRIPT_DIRECTIVE.test(text.slice(start, end))).sort((a, b) => a[0] - b[0]);
}

function scriptTokens(path, text) {
  const { file, leaves } = scriptLeaves(path, text);
  let previous = -1;
  return leaves.filter((leaf) => leaf.kind !== ts.SyntaxKind.EndOfFileToken).map((leaf) => {
    const start = leaf.getStart(file);
    const broken = previous >= 0 && /[\n\r]|\p{Zl}|\p{Zp}/u.test(text.slice(previous, start));
    previous = leaf.end;
    return `${leaf.kind}:${broken ? "\n" : ""}${text.slice(start, leaf.end)}`;
  });
}

export function segments(language, text) {
  const pieces = [];
  const word = (char) => char !== undefined && /[A-Za-z0-9_]/.test(char);
  let index = 0;
  let code = 0;
  const push = (kind, end) => {
    if (code < index) pieces.push({ kind: "code", start: code, end: index });
    pieces.push({ kind, start: index, end });
    index = code = end;
  };
  while (index < text.length) {
    const char = text[index];
    const next = text[index + 1];
    if (language === "xml") {
      const cdata = text.startsWith("<![CDATA[", index);
      if (!cdata && !text.startsWith("<!--", index)) { index++; continue; }
      const end = text.indexOf(cdata ? "]]>" : "-->", index + 4);
      if (end < 0) throw new Error("Unclosed markup");
      push(cdata ? "string" : "comment", end + 3);
    } else if (language !== "css" && char === "/" && next === "/") {
      const end = text.indexOf("\n", index);
      push("comment", end < 0 ? text.length : text[end - 1] === "\r" ? end - 1 : end);
    } else if (char === "/" && next === "*") {
      let depth = 1;
      let end = index + 2;
      while (end < text.length && depth) {
        if (language !== "css" && text.startsWith("/*", end)) {
          depth += 1;
          end += 2;
        } else if (text.startsWith("*/", end)) {
          depth -= 1;
          end += 2;
        } else end += 1;
      }
      if (depth) throw new Error("Unclosed block comment");
      push("comment", end);
    } else if (language !== "rust" && language !== "css" && (char === '"' || char === "'" || (language === "swift" && char === "#"))) {
      const hashes = language === "swift" ? /^#+(?=")/.exec(text.slice(index))?.[0] ?? "" : "";
      if (char === "#" && !hashes) { index++; continue; }
      const raw = hashes || (language === "dart" && text[index - 1] === "r" && !word(text[index - 2]));
      const start = index + hashes.length;
      const triple = text[start].repeat(3);
      const quote = text.startsWith(triple, start) ? triple : text[start];
      const close = quote + hashes;
      let end = start + quote.length;
      while (end < text.length && !text.startsWith(close, end)) {
        if (!raw && text[end] === "\\" && !(language === "kotlin" && quote === triple)) end++;
        end++;
      }
      if (end >= text.length) throw new Error("Unclosed string");
      push("string", end + close.length);
    } else if (language === "rust" && char === "r" && (!word(text[index - 1]) || (/[bc]/.test(text[index - 1]) && !word(text[index - 2])))) {
      let quote = index + 1;
      while (text[quote] === "#") quote += 1;
      if (text[quote] !== '"') {
        index += 1;
        continue;
      }
      const close = `"${"#".repeat(quote - index - 1)}`;
      const end = text.indexOf(close, quote + 1);
      push("string", end < 0 ? text.length : end + close.length);
    } else if (char === '"' || (language === "css" && char === "'")) {
      let end = index + 1;
      while (end < text.length && text[end] !== char) end += text[end] === "\\" ? 2 : 1;
      push("string", Math.min(end + 1, text.length));
    } else if (language === "rust" && char === "'") {
      if (next === "\\") {
        push("string", text.indexOf("'", index + 3) + 1);
      } else {
        const width = text.codePointAt(index + 1) > 0xffff ? 2 : 1;
        if (text[index + 1 + width] === "'") push("string", index + 2 + width);
        else index += 1;
      }
    } else index += 1;
  }
  if (code < text.length) pieces.push({ kind: "code", start: code, end: text.length });
  return pieces;
}

function lexedTokens(language, text) {
  return segments(language, text).flatMap((piece) => {
    const part = text.slice(piece.start, piece.end);
    if (piece.kind === "string") return [part];
    return piece.kind === "code" ? part.match(/\w+|\S/g) ?? [] : [];
  });
}

function commentsOf(language, path, text) {
  const ranges = language === "script" ? scriptComments(path, text)
    : segments(language, text).filter((piece) => piece.kind === "comment").map((piece) => [piece.start, piece.end]);
  return ranges.filter(([start, end]) => {
    const comment = text.slice(start, end);
    if (language === "dart" && /^\/\/\s*(?:ignore(?:_for_file)?:\s*[\w, ]+|@dart\s*=\s*\d+\.\d+)$/.test(comment)) return false;
    if (language === "swift" && /^\/\/ swift-tools-version:\s*[\d.]+$/.test(comment)) return false;
    return !isNotice(comment);
  });
}

function tokensOf(language, path, text) {
  return language === "script" ? scriptTokens(path, text) : lexedTokens(language, text);
}

function joined(before, after) {
  const left = before.trimEnd();
  const right = after.trimStart();
  const spaces = (left.length < before.length) + (right.length < after.length);
  const tight = OPENERS.has(left.at(-1)) || /^[)\]},;]/.test(right);
  const words = /\w/.test(left.at(-1)) && /\w/.test(right[0]);
  return spaces === 2 || (spaces === 1 && !tight) || words ? `${left} ${right}` : left + right;
}

function removed(text, ranges) {
  let out = text;
  for (const [start, end] of [...ranges].sort((a, b) => b[0] - a[0])) {
    const lineStart = start ? out.lastIndexOf("\n", start - 1) + 1 : 0;
    let lineEnd = out.indexOf("\n", end);
    if (lineEnd < 0) lineEnd = out.length;
    if (lineEnd > end && out[lineEnd - 1] === "\r") lineEnd -= 1;
    const before = out.slice(lineStart, start);
    const after = out.slice(end, lineEnd);
    let line;
    if (!before.trim() && !after.trim()) line = "\0";
    else if (!before.trim()) line = before + after.trimStart();
    else if (!after.trim()) line = before.trimEnd();
    else line = joined(before, after);
    out = out.slice(0, lineStart) + line + out.slice(lineEnd);
  }
  return out;
}

function collapsed(text) {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const content = (line) => line.replace(/\r?\n$/, "");
  const state = lines.map((line) => (content(line) === "\0" ? "gone" : content(line).trim() ? "code" : "blank"));
  const out = [];
  let row = 0;
  while (row < lines.length) {
    if (state[row] === "code") {
      out.push(lines[row]);
      row += 1;
      continue;
    }
    const start = row;
    while (row < lines.length && state[row] !== "code") row += 1;
    const run = lines.slice(start, row);
    if (!state.slice(start, row).includes("gone")) {
      out.push(...run);
      continue;
    }
    let best = 0;
    let bestStart = start;
    let current = 0;
    for (let index = start; index < row; index++) {
      current = state[index] === "blank" ? current + 1 : 0;
      if (current > best) [best, bestStart] = [current, index - current + 1];
    }
    const previous = start ? content(lines[start - 1]).trimEnd() : "";
    const following = row < lines.length ? content(lines[row]).trimStart() : "";
    if (!start || row === lines.length || OPENERS.has(previous.at(-1)) || /^[)\]}]/.test(following)) best = 0;
    out.push(...lines.slice(bestStart, bestStart + best));
  }
  return out.join("");
}

export function stripText(path, text) {
  const language = languageOf(path);
  const bom = text.startsWith("\ufeff") ? "\ufeff" : "";
  const body = text.slice(bom.length);
  const ranges = commentsOf(language, path, body);
  let line = 1;
  let counted = 0;
  const found = ranges.map(([start, end]) => {
    for (; counted < start; counted++) if (body[counted] === "\n") line += 1;
    return [line, body.slice(start, end).split("\n")[0]];
  });
  if (!ranges.length) return { text, found };
  let result = collapsed(removed(body, ranges));
  const ending = /\r?\n$/.exec(body)?.[0];
  if (ending && result && !result.endsWith("\n")) result += ending;
  if (!ending) result = result.replace(/\r?\n$/, "");
  if (!result.trim()) result = "";
  const old = tokensOf(language, path, body);
  const now = tokensOf(language, path, result);
  const differs = old.findIndex((token, index) => token !== now[index]);
  if (differs >= 0 || old.length !== now.length) {
    const at = differs >= 0 ? differs : Math.min(old.length, now.length);
    throw new Error(`removing the comments changed the program at ${JSON.stringify(old[at])} -> ${JSON.stringify(now[at])}`);
  }
  return { text: bom + result, found };
}

export function pythonCommand(environment = process.env, repository = defaultRepository) {
  if (environment.RAPHAEL_CORE_PYTHON) return environment.RAPHAEL_CORE_PYTHON;
  const venv = join(repository, "core", ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  if (existsSync(venv)) return venv;
  return process.platform === "win32" ? "python" : "python3";
}

export function python(request, repository = defaultRepository) {
  const run = spawnSync(pythonCommand(process.env, repository), [join(dirname(script), "strip_comments.py")], {
    cwd: repository,
    input: JSON.stringify(request),
    maxBuffer: 1 << 30,
  });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(`strip_comments.py exited ${run.status}: ${run.stderr.toString("utf8")}`);
  return JSON.parse(run.stdout.toString("utf8"));
}

export function stripFiles(paths, { write = false, repository = defaultRepository } = {}) {
  const results = [];
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (const path of paths.filter((path) => languageOf(path) !== "python")) {
    const absolute = join(repository, path);
    const text = decoder.decode(readFileSync(absolute));
    try {
      const { text: result, found } = stripText(path, text);
      if (write && result !== text) writeFileSync(absolute, result, "utf8");
      results.push({ path, found, changed: result !== text, error: null });
    } catch (error) {
      results.push({ path, found: [], changed: false, error: error.message });
    }
  }
  const pythonPaths = paths.filter((path) => languageOf(path) === "python");
  if (pythonPaths.length) {
    for (const entry of python({ write, files: pythonPaths }, repository).files) results.push(entry);
  }
  return results;
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  const write = process.argv.includes("--write");
  const roots = process.argv.slice(2).filter((arg) => arg !== "--write").map((path) => path.replaceAll("\\", "/").replace(/\/+$/, ""));
  const results = stripFiles(scopedFiles(defaultRepository, roots.length ? roots : ROOTS), { write });
  const counts = {};
  let failed = 0;
  for (const { path, found, error } of results) {
    if (error) {
      failed += 1;
      console.error(`${path}: ${error}`);
    }
    if (!found.length) continue;
    const key = `${languageOf(path)} ${path.split("/").slice(0, 2).join("/")}`;
    counts[key] = (counts[key] ?? 0) + found.length;
    if (!write) for (const [line, excerpt] of found) console.log(`${path}:${line}: ${[...excerpt].slice(0, 160).join("")}`);
  }
  for (const [key, count] of Object.entries(counts).sort()) console.error(`${count}\t${key}`);
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  console.error(`strip-comments: ${total} ${write ? "removed" : "found"} in ${results.filter((entry) => entry.found.length).length} files`);
  if (failed || (!write && total)) process.exitCode = 1;
}
