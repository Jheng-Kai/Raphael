import { getDocument, GlobalWorkerOptions, TextLayer, type PDFDocumentProxy, type PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import worker from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import type { FileReaderView } from "./file-page";
import { fileZoom } from "./file-zoom";
import { t } from "./i18n";
import { messageUrl } from "./markdown-text";
import "./file-pdf.css";

GlobalWorkerOptions.workerSrc = worker;
const assets = new URL(import.meta.env.DEV ? "/node_modules/pdfjs-dist/" : "/pdf/", document.baseURI);
type Viewport = ReturnType<PDFPageProxy["getViewport"]>;

async function destination(doc: PDFDocumentProxy, pages: HTMLElement[], dest: string | unknown[]) {
  const coords = typeof dest === "string" ? await doc.getDestination(dest) : dest;
  if (!coords?.length) return;
  const index = typeof coords[0] === "number" ? coords[0] : await doc.getPageIndex(coords[0]);
  const page = pages[index];
  if (!page?.isConnected) return;
  const mode = coords[1]?.name;
  const y = mode === "XYZ" ? coords[3] : mode === "FitH" || mode === "FitBH" ? coords[2] : null;
  if (Number.isFinite(y)) {
    const target = await doc.getPage(index + 1);
    if (!page.isConnected) return;
    const viewport = target.getViewport({ scale: 1 });
    const [, top] = viewport.convertToViewportPoint(0, y);
    page.style.scrollMarginTop = `-${Math.max(0, top * page.clientWidth / viewport.width)}px`;
  } else page.style.removeProperty("scroll-margin-top");
  page.scrollIntoView({ block: "start" });
}

async function links(doc: PDFDocumentProxy, pages: HTMLElement[], page: PDFPageProxy, viewport: Viewport, layer: HTMLElement) {
  const annotations = await page.getAnnotations();
  if (!layer.isConnected) return;
  for (const item of annotations) {
    if (item.subtype !== "Link" || !Array.isArray(item.rect) || item.rect.length !== 4 || !item.rect.every(Number.isFinite)) continue;
    const url = messageUrl(item.url);
    if (!url && !item.dest) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "pdf-link";
    button.setAttribute("aria-label", url ?? t("agent.fileDestination"));
    if (url) {
      button.dataset.act = "open-url";
      button.dataset.url = url;
    } else button.addEventListener("click", () => { void destination(doc, pages, item.dest).catch(() => {}); });
    const [x1, y1] = viewport.convertToViewportPoint(item.rect[0], item.rect[1]);
    const [x2, y2] = viewport.convertToViewportPoint(item.rect[2], item.rect[3]);
    const x = (n: number) => `${100 * n / viewport.width}%`, y = (n: number) => `${100 * n / viewport.height}%`;
    Object.assign(button.style, { left: x(Math.min(x1, x2)), top: y(Math.min(y1, y2)), width: x(Math.abs(x1 - x2)), height: y(Math.abs(y1 - y2)) });
    layer.append(button);
  }
}

function pixels(viewport: Viewport): number {
  const { width, height } = viewport;
  return Math.min(window.devicePixelRatio || 1, 16384 / Math.max(width, height), Math.sqrt(16_000_000 / (width * height)));
}

export async function readPdf({ host, data, signal, place, fail }: FileReaderView): Promise<void> {
  if (signal.aborted) return;
  const task = getDocument({
    data: new Uint8Array(data), enableXfa: false, useWorkerFetch: true, cMapPacked: true,
    cMapUrl: new URL("cmaps/", assets).href, standardFontDataUrl: new URL("standard_fonts/", assets).href,
    wasmUrl: new URL("wasm/", assets).href, iccUrl: new URL("iccs/", assets).href,
  });
  const active = new Map<HTMLElement, () => void>();
  const clear = () => { for (const cancel of active.values()) cancel(); active.clear(); };
  signal.addEventListener("abort", () => {
    place.top = host.scrollTop;
    place.left = host.scrollLeft;
    clear();
    void task.destroy();
  }, { once: true });
  const doc = await task.promise;
  if (signal.aborted) return;
  const first = await doc.getPage(1);
  if (signal.aborted) return;
  const shape = first.getViewport({ scale: 1 });
  host.classList.add("file-pdf");
  const stack = document.createElement("div");
  stack.style.width = `${100 * place.scale}%`;
  const pages = Array.from({ length: doc.numPages }, (_, index) => {
    const box = document.createElement("div");
    box.className = "pdf-page";
    box.dataset.index = String(index);
    box.style.aspectRatio = `${shape.width}/${shape.height}`;
    stack.append(box);
    return box;
  });
  host.append(stack);
  host.scrollTop = place.top;
  host.scrollLeft = place.left;

  let ready!: () => void;
  const painted = new Promise<void>(resolve => { ready = resolve; });
  function draw(box: HTMLElement) {
    if (active.has(box) || signal.aborted || !box.clientWidth) return;
    let stopped = false, dispose: (() => void) | undefined;
    active.set(box, () => {
      stopped = true;
      dispose?.();
      box.replaceChildren();
    });
    const index = Number(box.dataset.index);
    async function paint() {
      const page = index === 0 ? first : await doc.getPage(index + 1);
      if (stopped) return;
      const unit = page.getViewport({ scale: 1 });
      box.style.aspectRatio = `${unit.width}/${unit.height}`;
      const viewport = page.getViewport({ scale: box.clientWidth / unit.width });
      const ratio = pixels(viewport);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(viewport.width * ratio);
      canvas.height = Math.round(viewport.height * ratio);
      const text = document.createElement("div"), targets = document.createElement("div");
      text.className = "pdf-text";
      text.style.setProperty("--total-scale-factor", String(viewport.scale * (page.userUnit || 1)));
      box.append(canvas, text, targets);
      const render = page.render({ canvas, viewport, transform: [ratio, 0, 0, ratio, 0, 0] });
      const layer = new TextLayer({ container: text, viewport, textContentSource: page.streamTextContent() });
      dispose = () => {
        render.cancel();
        layer.cancel();
        canvas.width = canvas.height = 0;
        page.cleanup();
      };
      await Promise.all([render.promise, layer.render(), links(doc, pages, page, viewport, targets)]);
      if (!stopped) ready();
    }
    void paint().catch(error => { if (!stopped) fail(error); });
  }
  const nearby = new Set<HTMLElement>();
  const observer = new IntersectionObserver(entries => {
    for (const item of entries) {
      const box = item.target as HTMLElement;
      if (item.isIntersecting) { nearby.add(box); draw(box); }
      else { nearby.delete(box); active.get(box)?.(); active.delete(box); }
    }
  }, { root: host, rootMargin: "600px 0px" });
  for (const box of pages) observer.observe(box);
  let frame = 0, width = host.clientWidth, density = window.devicePixelRatio;
  function resize() {
    if (frame) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = 0;
      clear();
      for (const box of nearby) draw(box);
    });
  }
  function changed() {
    if (width === host.clientWidth && density === window.devicePixelRatio) return;
    width = host.clientWidth;
    density = window.devicePixelRatio;
    resize();
  }
  const size = new ResizeObserver(changed);
  size.observe(host);
  window.addEventListener("resize", changed, { signal });
  fileZoom(host, signal, place, 1, scale => { stack.style.width = `${100 * scale}%`; resize(); });
  signal.addEventListener("abort", () => {
    size.disconnect();
    observer.disconnect();
    if (frame) cancelAnimationFrame(frame);
    ready();
  }, { once: true });
  await painted;
}
