import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(import.meta.url);
const defaultRepository = resolve(dirname(script), "..", "..");

const SKIPPED_PREFIXES = [
  "core/packaging/licenses/",
  "app/scripts/release-licenses/",
  "app/src-tauri/vendor/",
  "core/src/raphael_core/computer/image/THIRD_PARTY_NOTICES.txt",
];
const SKIPPED_NAMES = new Set(["package-lock.json", "Cargo.lock", "uv.lock", "LICENSE"]);
const TEXT_SUFFIXES = new Set([
  ".py", ".ts", ".tsx", ".js", ".mjs", ".cjs", ".rs", ".css", ".html", ".md", ".json", ".toml", ".yml", ".yaml",
  ".txt", ".ps1", ".sh", ".svg", ".cfg", ".ini", ".nsh", ".nsi", ".xml", ".plist", ".dockerfile", "",
  ".dart", ".swift", ".kt", ".kts", ".gradle", ".xcconfig", ".pbxproj", ".m", ".h", ".xcscheme", ".xcworkspacedata",
  ".xcsettings", ".storyboard", ".xib", ".entitlements", ".xcprivacy", ".arb", ".properties", ".podspec", ".lock",
]);

const PROSE_SUFFIXES = new Set([".md", ".txt"]);
const HASH_COMMENT = new Set([".py", ".yml", ".yaml", ".toml", ".ps1", ".sh", ".cfg", ".ini", ".dockerfile", ""]);
const SLASH_COMMENT = new Set([
  ".ts", ".tsx", ".js", ".mjs", ".cjs", ".rs", ".css", ".nsh", ".nsi", ".dart", ".swift", ".kt", ".kts", ".gradle",
  ".xcconfig", ".pbxproj", ".m", ".h",
]);
const MARKUP_COMMENT = new Set([
  ".html", ".svg", ".xml", ".xcscheme", ".xcworkspacedata", ".xcsettings", ".storyboard", ".xib", ".plist", ".entitlements",
  ".xcprivacy",
]);

const WORD = String.raw`[\p{L}\p{N}_]`;
const START = `(?<!${WORD})`;
const END = `(?!${WORD})`;

const DATE = String.raw`20(?:25|26)-[01]\d-[0-3]\d`;

const OWNER = new RegExp(
  [
    String.raw`\(owner[,:]? ?(?:20\d\d|\d{1,2}/\d{1,2})`,
    `${START}owner,? ${DATE}`,
    `${START}Owner(?:'s)? (?:\\(|request|report|note|feedback|decision)`,
    String.raw`^\s*(?:[#/*>-]+\s*)?Owner[,:]`,
    `${START}The same [o]wner${END}`,
    `${START}Owner, ${DATE}`,
    `${START}owner \\d{1,2}/\\d{1,2}${END}`,
    String.raw`\| Owner(?:'s)?[,: ]`,
    `${START}[O]wner, with${END}`,
    `${START}[O]wner's (?:check|picture|words|message|own words)${END}`,
    `${START}Same (?:report|conversation|owner):`,
    `${START}[O]wner ${DATE}`,
    `${START}the [o]wner asked for (?:this|it)${END}`,
  ].join("|"),
  "u",
);
const QUOTE = /[Oo]wner[^「\n]{0,60}[:：,] ?「/u;
const REF = new RegExp(
  [
    `${START}PR ?#?\\d{2,3}${END}`,
    `${START}brief \\d+${END}`,
    `${START}(?:task|turn|routine) \\d{3,5}${END}`,
    `${START}owner-(?:next|run|[a-z]|\\d{4})${END}(?![-\\p{L}\\p{N}_])`,
  ].join("|"),
  "u",
);
const NAME = new RegExp(`${START}Grok ?Bot${END}`, "iu");
const TITLE_DATE = new RegExp(
  `${START}(?:it|test|describe)(?:\\.${WORD}+)*\\(\\s*["'\`][^\\n]*${DATE}|^\\s*(?:async )?def test_${WORD}*20(?:25|26)_?[01]\\d`,
  "u",
);
const DATE_EVERYWHERE =new RegExp(DATE, "gu");
const LEDGER_ROW = new RegExp(`^\\| R-[A-Z0-9-]+[a-z]? \\| (${DATE}) \\|`, "du");

function suffixOf(path) {
  const name = basename(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1 ? name.slice(dot).toLowerCase() : "";
}

function linesOf(text) {
  const lines = text.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function commentSpans(code, suffix, state) {
  const spans = [];
  const slash = SLASH_COMMENT.has(suffix);
  const markup = MARKUP_COMMENT.has(suffix);
  const hash = HASH_COMMENT.has(suffix);
  const [opener, closer] = markup ? ["<!--", "-->"] : ["/*", "*/"];
  const blockWorks = slash || markup;
  let at = 0;
  if (state.block) {
    const end = code.indexOf(closer);
    if (end < 0) return [[0, code.length]];
    spans.push([0, end + closer.length]);
    state.block = false;
    at = end + closer.length;
  }
  const lead = code.length - code.trimStart().length;
  if (slash && !state.template && code[lead] === "*" && at === 0) return [[lead, code.length]];
  let quote = state.template ? "`" : "";
  for (let index = at; index < code.length; index++) {
    const char = code[index];
    if (quote) {
      if (char === "\\") index++;
      else if (char === quote) quote = "";
      continue;
    }
    if (slash && code.startsWith("//", index)) {
      spans.push([index, code.length]);
      break;
    }
    if (blockWorks && code.startsWith(opener, index)) {
      const end = code.indexOf(closer, index + opener.length);
      if (end < 0) {
        spans.push([index, code.length]);
        state.block = true;
        break;
      }
      spans.push([index, end + closer.length]);
      index = end + closer.length - 1;
      continue;
    }
    if (hash && char === "#" && (suffix === ".py" || index === 0 || /\s/u.test(code[index - 1]))) {
      spans.push([index, code.length]);
      break;
    }
    if (char === '"' || char === "`" || (char === "'" && !markup)) {
      if (char === "'" && suffix === ".rs") {
        const literal = /^'(?:\\[^']*|[^\\'])'/u.exec(code.slice(index));
        if (literal) index += literal[0].length - 1;
        continue;
      }
      quote = char;
    }
  }
  state.template = quote === "`";
  return spans;
}

function pythonLine(line, state) {
  let masked = "";
  let position = 0;
  let doc = false;
  let touched = false;
  while (position <= line.length) {
    const quote = line.indexOf('"""', position);
    if (state.triple) {
      touched = true;
      doc ||= state.tripleDoc;
      if (quote < 0) {
        masked += " ".repeat(line.length - position);
        break;
      }
      masked += " ".repeat(quote + 3 - position);
      position = quote + 3;
      state.triple = false;
    } else {
      if (quote < 0) {
        masked += line.slice(position);
        break;
      }
      masked += line.slice(position, quote);
      const before = masked.trim();
      state.tripleDoc = /^[rRuUbBfF]{0,2}$/u.test(before) && (state.previous === null || state.previous.endsWith(":"));
      state.triple = true;
      touched = true;
      masked += "   ";
      position = quote + 3;
    }
  }
  return { masked, doc, touched };
}

export function hitsOf(path, text) {
  const suffix = suffixOf(path);
  const prose = PROSE_SUFFIXES.has(suffix);
  const python = suffix === ".py";
  const hits = [];
  const state = { block: false, template: false, triple: false, tripleDoc: false, previous: null };
  linesOf(text).forEach((line, index) => {
    const found = [];
    if (OWNER.test(line)) found.push("owner");
    if (QUOTE.test(line)) found.push("quote");
    if (REF.test(line)) found.push("ref");
    if (NAME.test(line)) found.push("name");
    const dates = [...line.matchAll(DATE_EVERYWHERE)];
    let code = line;
    let wholeLine = prose;
    let touched = false;
    if (python) {
      const split = pythonLine(line, state);
      code = split.masked;
      wholeLine ||= split.doc;
      touched = split.touched;
    }
    const spans = prose ? [] : commentSpans(code, suffix, state);
    if (TITLE_DATE.test(line)) {
      found.push("dated");
    } else if (dates.length) {
      const ledger = prose ? LEDGER_ROW.exec(line) : null;
      const ledgerDate = ledger ? ledger.indices[1][0] : -1;
      const inComment = (date) => wholeLine || spans.some(([start, end]) => date.index >= start && date.index < end);
      if (dates.some((date) => date.index !== ledgerDate && inComment(date))) found.push("dated");
    }
    if (python) {
      const statement = spans.length ? code.slice(0, Math.min(...spans.map(([start]) => start))).trim() : code.trim();
      if (statement) state.previous = statement;
      else if (touched) state.previous = '"""';
    }
    for (const rule of found) hits.push({ line: index + 1, rule, text: line.trim() });
  });
  return hits;
}

export function isScanned(path, roots = []) {
  if (SKIPPED_PREFIXES.some((prefix) => path.startsWith(prefix)) || SKIPPED_NAMES.has(basename(path))) return false;
  if (!TEXT_SUFFIXES.has(suffixOf(path))) return false;
  return !roots.length || roots.some((root) => path === root || path.startsWith(`${root.replace(/\/+$/, "")}/`));
}

export function trackedHits(repository = defaultRepository, roots = []) {
  const listing = execFileSync("git", ["ls-files", "-z"], { cwd: repository, maxBuffer: 1 << 28 }).toString("utf8");
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const hits = [];
  for (const path of listing.split("\0")) {
    if (!path || !isScanned(path, roots)) continue;
    let text;
    try {
      text = decoder.decode(readFileSync(resolve(repository, path)));
    } catch {
      continue;
    }
    for (const hit of hitsOf(path, text)) hits.push({ path, ...hit });
  }
  return hits;
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  const roots = process.argv.slice(2).map((path) => path.replaceAll("\\", "/").replace(/\/+$/, ""));
  const hits = trackedHits(defaultRepository, roots);
  for (const hit of hits) console.log(`${hit.path}:${hit.line}:${hit.rule}: ${[...hit.text].slice(0, 200).join("")}`);
  if (hits.length) {
    console.error(`repo-clean: ${hits.length} ${hits.length === 1 ? "mark" : "marks"} of history in tracked files`);
    process.exitCode = 1;
  }
}
