import { esc } from "./ui";

interface Change {
  before: string;
  after: string;
  added: number;
  removed: number;
  rows: string[];
  details: string[];
}

function pathOf(value: string): string {
  const path = value.split("\t", 1)[0]!.trim();
  if (path.startsWith('"') && path.endsWith('"')) {
    try {
      return JSON.parse(path.replace(/\\\\|(?:\\[0-3][0-7]{2})+/g, run => {
        if (run === "\\\\") return run;
        const bytes = Uint8Array.from(run.slice(1).split("\\"), octal => parseInt(octal, 8));
        return JSON.stringify(new TextDecoder("utf-8", { fatal: true }).decode(bytes)).slice(1, -1);
      }));
    } catch { return path.slice(1, -1); }
  }
  return path;
}

function change(before: string, after: string): Change {
  return { before, after, added: 0, removed: 0, rows: [], details: [] };
}

function meta(line: string): string {
  return `<div class="diff-meta">${esc(line)}</div>`;
}

function section(file: Change): string {
  const before = file.before === "/dev/null" ? "" : file.before.replace(/^a\//, "");
  const after = file.after === "/dev/null" ? "" : file.after.replace(/^b\//, "");
  const title = before && after && before !== after ? `${before} → ${after}` : after || before;
  const body = file.rows.length ? file.rows : file.details.map(meta);
  return `<section><h2><span>${esc(title)}</span> <span class="diff-add">+${file.added}</span> <span class="diff-remove">−${file.removed}</span></h2>` +
    `<div class="file-lines" tabindex="0"><div class="diff-lines">${body.join("")}</div></div></section>`;
}

export function fileDiff(text: string): string | null {
  const files: Change[] = [];
  let file: Change | undefined;
  let old = 0, next = 0, minus = 0, plus = 0, binary = false;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const move = line.match(/^(?:rename|copy) (from|to) (.+)$/);
    if (file && line === "\\ No newline at end of file" && file.rows.length) {
      file.rows.push(meta(line));
    } else if (file && (minus || plus)) {
      const sign = line[0];
      if (sign !== "+" && sign !== "-" && sign !== " ") return null;
      const left = sign === "+" ? "" : old++;
      const right = sign === "-" ? "" : next++;
      if (left !== "") minus--;
      if (right !== "") plus--;
      if (minus < 0 || plus < 0) return null;
      if (sign === "+") file.added++;
      if (sign === "-") file.removed++;
      const style = sign === "+" ? " diff-add" : sign === "-" ? " diff-remove" : "";
      file.rows.push(`<div class="diff-row${style}"><span>${left}</span><span>${right}</span><span>${sign === "-" ? "−" : sign}</span><span>${esc(line.slice(1))}</span></div>`);
    } else if (line.startsWith("diff --git ")) {
      const names = line.slice(11);
      const cut = names.search(/ "?b\//);
      if (cut < 1) return null;
      file = change(pathOf(names.slice(0, cut)), pathOf(names.slice(cut + 1)));
      files.push(file);
      binary = false;
    } else if (binary) continue;
    else if (line.startsWith("--- ") && lines[i + 1]?.startsWith("+++ ")) {
      const before = pathOf(line.slice(4)), after = pathOf(lines[++i]!.slice(4));
      if (!before || !after) return null;
      if (!file || file.rows.length) {
        file = change(before, after);
        files.push(file);
      } else Object.assign(file, { before, after });
    } else if (file && line.startsWith("@@")) {
      const match = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (!match) return null;
      old = Number(match[1]); minus = Number(match[2] ?? 1);
      next = Number(match[3]); plus = Number(match[4] ?? 1);
      if (!Number.isSafeInteger(old + minus) || !Number.isSafeInteger(next + plus) || !(minus || plus)) return null;
      file.rows.push(meta(line));
    } else if (file && move) {
      const path = pathOf(move[2]!);
      if (move[1] === "from") file.before = "a/" + path;
      else file.after = "b/" + path;
      file.details.push(line);
    } else if (file && /^(?:new file mode |deleted file mode |old mode |new mode |Binary files |GIT binary patch$)/.test(line)) {
      file.details.push(line);
      binary = line === "GIT binary patch";
    } else if (file && /^[+\- ]/.test(line) && line !== "-- ") return null;
  }
  if (minus || plus || !files.length || files.some(item => !item.details.length && !(item.added || item.removed))) return null;
  return files.map(section).join("");
}
