import { XlsxSheetViewer, XlsxWorkbook, type XlsxSelectionContext } from "@silurus/ooxml/xlsx";
import { workbookValues } from "./file-formulas";
import { officeOptions } from "./file-office";
import type { FileReaderView } from "./file-page";
import { fileZoom } from "./file-zoom";
import { t } from "./i18n";
import { copyRich, esc, tabs, tabTarget, toaster } from "./ui";
import "./file-workbook.css";

function cellText(context: XlsxSelectionContext | null): string {
  if (context?.kind !== "range") return "";
  const { row, col } = context.selection.activeCell;
  return context.cells.find(cell => cell.address.row === row && cell.address.col === col)?.displayText ?? "";
}

export async function readWorkbook(view: FileReaderView): Promise<void> {
  const { data, host, name, place, signal, fail } = view;
  if (signal.aborted) return;
  const options = officeOptions(view);
  const book = await XlsxWorkbook.load(data, { signal });
  if (signal.aborted) { book.destroy(); return; }
  let sheet: ReturnType<typeof XlsxSheetViewer.fromWorkbook> | undefined;
  signal.addEventListener("abort", () => {
    if (sheet) {
      const offset = sheet.getViewportOffset();
      place.left = offset.x;
      place.top = offset.y;
      sheet.destroy();
    }
    book.destroy();
  }, { once: true });
  const names = book.sheetNames;
  const visible = names.map((_, i) => i).filter(i => !book.isHidden(i));
  const first = place.sheet !== undefined && visible.includes(place.sheet) ? place.sheet : visible[0];
  if (first === undefined) throw new Error("No visible sheet");
  const prepare = workbookValues(book, data, signal);
  await prepare(first);
  if (signal.aborted) return;
  host.classList.add("file-workbook");
  if (visible.length > 1) {
    host.innerHTML = tabs(visible.map(i => ({ id: String(i), label: names[i]!, attrs: ` data-sheet="${i}" tabindex="${first === i ? 0 : -1}"` })),
      String(first), { label: name, kind: "nav", plain: true });
  }
  const bar = host.querySelector<HTMLElement>("[role=tablist]");
  const say = host.appendChild(document.createElement("span"));
  say.className = "file-cell-speech";
  say.setAttribute("aria-live", "polite");
  const area = host.appendChild(document.createElement("div"));
  area.className = "file-sheet-area";
  const grid = area.appendChild(document.createElement("div"));
  grid.className = "file-sheet-grid";
  const canvas = grid.appendChild(document.createElement("canvas"));
  canvas.style.width = canvas.style.height = "100%";
  const show = (index: number) => {
    if (signal.aborted) return;
    place.sheet = index;
    const label = `${name} · ${names[index]}`;
    canvas.setAttribute("aria-label", label);
    grid.querySelector("[data-xlsx-viewport-input]")?.setAttribute("aria-label", label);
    say.textContent = "";
    if (bar) for (const tab of bar.querySelectorAll<HTMLElement>("[role=tab]")) {
      const selected = Number(tab.dataset.sheet) === index;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected) tab.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  };
  const viewer = sheet = XlsxSheetViewer.fromWorkbook(canvas, book, {
    ...options, zoomMin: .5, cellScale: place.scale, resizable: false, hiddenSheetMode: "skip",
    onSheetChange: show,
    onSelectionContextChange: context => { say.textContent = cellText(context); },
  });
  await viewer.goToSheet(first);
  if (signal.aborted) return;
  if (place.left || place.top) await viewer.setViewportOffset({ x: place.left, y: place.top });
  if (signal.aborted) return;
  let request = 0;
  async function choose(index: number): Promise<void> {
    const mine = ++request;
    show(index);
    await prepare(index);
    if (!signal.aborted && mine === request) await viewer.goToSheet(index);
  }
  bar?.addEventListener("click", event => {
    const tab = (event.target as Element).closest<HTMLElement>("[data-sheet]");
    if (!tab) return;
    void choose(Number(tab.dataset.sheet)).catch(fail);
  }, { signal });
  bar?.addEventListener("keydown", event => {
    const next = tabTarget(event, bar);
    if (next) { next.focus({ preventScroll: true }); next.click(); }
  }, { signal });
  grid.addEventListener("keydown", event => {
    if (event.isComposing || event.defaultPrevented || event.altKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "c") return;
    event.preventDefault();
    void viewer.copySelection().then(result => {
      if (result.status === "copied" || result.status === "empty-selection") return;
      const context = viewer.getSelectionContext();
      if (context?.kind === "range" && !context.truncated && context.coordinateCountUpperBound === 1) {
        const text = cellText(context);
        return copyRich(text, esc(text));
      }
      toaster.info(t("ui.002"));
    }).catch(() => toaster.info(t("ui.002")));
  }, { capture: true, signal });
  fileZoom(grid, signal, place, .5, scale => viewer.setScale(scale), {
    read: () => { const { x, y } = viewer.getViewportOffset(); return { left: x, top: y }; },
    move: ({ left, top }) => { void viewer.setViewportOffset({ x: left, y: top }).catch(fail); },
  });
}
