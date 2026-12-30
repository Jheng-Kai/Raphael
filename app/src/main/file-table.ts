import type { FileReaderView } from "./file-page";
import { fileText } from "./file-text";
import { cellNumber, numericColumn } from "./message-table";
import { separatedValues } from "./separated-values";
import { esc } from "./ui";
import "./file-table.css";

const ROW = 36;
const EXTRA = 12;

export async function readTable({ data, name, host, place, signal }: FileReaderView, separator: "," | "\t"): Promise<void> {
  if (signal.aborted) return;
  const records = separatedValues(fileText(data), separator);
  const headings: string[] = records.next().value ?? [];
  const rows: string[][] = [];
  let width = headings.length, start = performance.now();
  for (const row of records) {
    width = Math.max(width, row.length);
    rows.push(row);
    if (rows.length % 1024 === 0 && performance.now() - start > 10) {
      await new Promise(resolve => setTimeout(resolve, 0));
      if (signal.aborted) return;
      start = performance.now();
    }
  }
  const columns = Array.from({ length: width }, (_, i) => i);
  const sample = rows.slice(0, 100);
  const heading = columns.map(i =>
    `<th scope="col"${numericColumn(sample, i) ? " data-num" : ""}>${esc(headings[i] ?? "")}</th>`).join("");
  const table = document.createElement("table");
  table.setAttribute("aria-label", name);
  table.setAttribute("aria-rowcount", String(rows.length + 1));
  table.innerHTML = `<thead><tr aria-rowindex="1"><th></th>${heading}</tr></thead><tbody></tbody>`;
  const body = table.tBodies[0]!;
  const above = body.appendChild(document.createElement("tr")), below = body.appendChild(document.createElement("tr"));
  above.setAttribute("aria-hidden", "true");
  below.setAttribute("aria-hidden", "true");
  let first = 0, end = 0;
  function insert(index: number, before: Element): void {
    const row = rows[index]!;
    const cells = columns.map(i => {
      const value = row[i] ?? "";
      return `<td${cellNumber(value) !== undefined ? " data-num" : ""}>${esc(value)}</td>`;
    }).join("");
    const tr = document.createElement("tr");
    tr.setAttribute("aria-rowindex", String(index + 2));
    tr.innerHTML = `<th scope="row">${index + 1}</th>${cells}`;
    body.insertBefore(tr, before);
  }
  function fill(top: number): void {
    const at = Math.min(rows.length, Math.floor(Math.max(0, top) / ROW));
    const from = Math.max(0, at - EXTRA), to = Math.min(rows.length, at + Math.ceil(host.clientHeight / ROW) + EXTRA);
    if (from === first && to === end) return;
    while (first < end && first < from) { above.nextElementSibling!.remove(); first++; }
    while (first < end && end > to) { below.previousElementSibling!.remove(); end--; }
    if (first === end) first = end = from;
    while (first > from) insert(--first, above.nextElementSibling!);
    while (end < to) insert(end++, below);
    above.style.height = `${first * ROW}px`;
    below.style.height = `${(rows.length - end) * ROW}px`;
  }
  host.style.setProperty("--file-row", `${ROW}px`);
  host.classList.add("file-table");
  host.append(table);
  fill(place.top);
  host.scrollTop = place.top;
  host.scrollLeft = place.left;
  const draw = () => fill(host.scrollTop);
  const size = new ResizeObserver(draw);
  size.observe(host);
  host.addEventListener("scroll", draw, { passive: true, signal });
  signal.addEventListener("abort", () => {
    size.disconnect();
    place.top = host.scrollTop;
    place.left = host.scrollLeft;
  }, { once: true });
}
