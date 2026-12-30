// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { installLinkOpener } from "./link-opener";
import { mountPages } from "./page-card";
import { sentFileHTML } from "./attachments";
import { t } from "./i18n";

const api = vi.hoisted(() => ({
  core: vi.fn(), attachmentBytes: vi.fn(), openAttachment: vi.fn(async () => {}),
  openExternalUrl: vi.fn(async () => {}), saveAttachment: vi.fn(async () => true),
}));
vi.mock("./api", () => api);
const pdf = vi.hoisted(() => ({ getDocument: vi.fn(), GlobalWorkerOptions: { workerSrc: "" }, cancel: vi.fn() }));
vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({ ...pdf, TextLayer: class {
  constructor(private options: { container: HTMLElement }) {}
  render() { this.options.container.textContent = "Selectable words"; return Promise.resolve(); }
  cancel() { pdf.cancel(); }
} }));

const stop: (() => void)[] = [];
afterEach(() => {
  while (stop.length) stop.pop()!();
  document.body.replaceChildren();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function openFile(kind: string, bytes: ArrayBuffer | Promise<ArrayBuffer> = new ArrayBuffer(16), size = 16) {
  const stage = document.body.appendChild(document.createElement("section"));
  stage.className = "room-side-thread";
  stage.innerHTML = '<header></header><div class="thread"></div><div class="room-thread-dock"></div>';
  const thread = stage.querySelector<HTMLElement>(".thread")!;
  const file = { id: "a".repeat(32) + "." + kind, name: "notes." + kind, mime: "application/octet-stream" };
  thread.innerHTML = sentFileHTML(file);
  const pages = mountPages(thread, { place: () => false });
  stop.push(pages.dispose);
  api.core.mockResolvedValueOnce({ kind, name: file.name, external: true, size });
  api.attachmentBytes.mockResolvedValue(bytes);
  thread.querySelector("button")!.click();
  return { stage, file, close: () => stage.querySelector<HTMLButtonElement>("[data-page-back]")!.click() };
}

test("a file over the byte limit never loads and still opens externally or saves", async () => {
  const { stage, file } = openFile("pdf", new ArrayBuffer(0), 100 * 1024 * 1024 + 1);
  await vi.waitFor(() => expect(stage.textContent).toContain(t("agent.fileOverLimit")));
  expect(api.attachmentBytes).not.toHaveBeenCalled();
  const buttons = stage.querySelectorAll<HTMLButtonElement>(".pgv-act");
  buttons[0]!.click(); buttons[1]!.click();
  expect(api.openAttachment).toHaveBeenCalledExactlyOnceWith(file.id);
  expect(api.saveAttachment).toHaveBeenCalledExactlyOnceWith(file.id, file.name);
});

test("Back during a file read cancels loading before a viewer starts", async () => {
  let complete!: (bytes: ArrayBuffer) => void;
  const { stage, close } = openFile("pdf", new Promise(resolve => { complete = resolve; }));
  await vi.waitFor(() => expect(stage.querySelector(".page-loading")).not.toBeNull());
  close();
  complete(new ArrayBuffer(10));
  await new Promise(requestAnimationFrame);
  expect(pdf.getDocument).not.toHaveBeenCalled();
  expect(stage.querySelector(".pgv-body")?.childElementCount).toBe(0);
  expect(document.documentElement.dataset.pageTone).toBeUndefined();
});

test("an unreadable document leaves the back, external and save controls working", async () => {
  const destroy = vi.fn();
  pdf.getDocument.mockImplementationOnce(() => ({ destroy, promise: Promise.reject(new Error("internal details")) }));
  const { stage, close } = openFile("pdf");
  await vi.waitFor(() => expect(stage.textContent).toContain(t("agent.fileDamaged")));
  expect(stage.textContent).not.toContain("internal details");
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(stage.querySelectorAll(".pgv-act")).toHaveLength(2);
  close();
  expect(stage.querySelector(".pgv-act")).toBeNull();
});

test("only nearby PDF pages render at device scale with text and safe external and internal links", async () => {
  installLinkOpener();
  const destroy = vi.fn(), cleanup = vi.fn(), render = vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() }));
  const getPage = vi.fn(async () => ({
    getViewport: ({ scale }: { scale: number }) => ({ width: 400 * scale, height: 600 * scale, scale, convertToViewportPoint: (x: number, y: number) => [x * scale, y * scale] }),
    cleanup, render, streamTextContent: vi.fn(),
    getAnnotations: async () => [
      { subtype: "Link", rect: [1, 2, 3, 4], url: "https://example.org/path" },
      { subtype: "Link", rect: [1, 2, 3, 4], dest: "end" },
      { subtype: "Link", rect: [1, 2, 3, 4], url: "javascript:void(0)" },
      { subtype: "Link", rect: [1, 2, 3, 4], action: "Launch" },
    ],
  }));
  const getDestination = vi.fn(async () => [9, { name: "Fit" }]);
  pdf.getDocument.mockReturnValueOnce({ promise: Promise.resolve({ numPages: 10, getPage, getDestination }), destroy });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
  vi.stubGlobal("devicePixelRatio", 2);
  let intersect!: (entries: Partial<IntersectionObserverEntry>[]) => void;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(cb: typeof intersect) { intersect = cb; }
    observe() {}
    disconnect() {}
  });
  const bytes = new ArrayBuffer(100);
  const { stage, file, close } = openFile("pdf", bytes);
  await vi.waitFor(() => expect(stage.querySelectorAll(".pdf-page")).toHaveLength(10));
  expect(api.attachmentBytes).toHaveBeenCalledExactlyOnceWith(file.id);
  expect(stage.querySelector(".page-loading")).not.toBeNull();
  const settings = pdf.getDocument.mock.calls[0]![0];
  expect(settings.data.buffer ?? settings.data).toBe(bytes);
  expect(settings.url).toBeUndefined();
  for (const key of ["cMapUrl", "standardFontDataUrl", "wasmUrl", "iccUrl"]) expect(new URL(settings[key]).origin).toBe(location.origin);
  const pages = stage.querySelectorAll<HTMLElement>(".pdf-page");
  intersect([{ target: pages[0], isIntersecting: true }]);
  await vi.waitFor(() => expect(pages[0]!.textContent).toContain("Selectable words"));
  await vi.waitFor(() => expect(stage.querySelector(".page-loading")).toBeNull());
  expect(stage.querySelectorAll("canvas")).toHaveLength(1);
  const canvas = stage.querySelector("canvas")!;
  expect([canvas.width, canvas.height]).toEqual([1280, 1920]);
  expect(render).toHaveBeenCalledTimes(1);
  const links = pages[0]!.querySelectorAll<HTMLButtonElement>("button");
  expect(links).toHaveLength(2);
  links[0]!.click();
  expect(api.openExternalUrl).toHaveBeenCalledExactlyOnceWith("https://example.org/path");
  const jump = vi.spyOn(pages[9]!, "scrollIntoView");
  links[1]!.click();
  await vi.waitFor(() => expect(jump).toHaveBeenCalledOnce());
  expect(getDestination).toHaveBeenCalledExactlyOnceWith("end");
  intersect([{ target: pages[0], isIntersecting: false }]);
  expect(pages[0]!.querySelector("canvas")).toBeNull();
  expect(cleanup).toHaveBeenCalled();
  close();
  expect(destroy).toHaveBeenCalledOnce();
  expect(canvas.width).toBe(0);
});

test("an HTML file goes to one isolated frame that can open a pressed link but cannot send or call tools", async () => {
  const bytes = new TextEncoder().encode("<p>Private words</p>").buffer;
  const { stage, close } = openFile("html", bytes);
  api.core.mockResolvedValueOnce({ url: "about:blank" });
  await vi.waitFor(() => expect(stage.querySelector(".file-reader iframe")).not.toBeNull());
  const frame = stage.querySelector<HTMLIFrameElement>("iframe")!;
  Object.defineProperty(frame, "contentWindow", { value: { postMessage: vi.fn() }, configurable: true });
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
  expect(frame.referrerPolicy).toBe("no-referrer");
  expect(frame.src).toBe("about:blank");
  expect(frame.srcdoc).toBeFalsy();
  const port = { postMessage: vi.fn(), close: vi.fn() } as unknown as MessagePort;
  const deliver = (data: object, source = frame.contentWindow) => window.dispatchEvent(new MessageEvent("message", {
    data: { raphaelPage: 1, ...data }, source, ports: [port],
  }));
  deliver({ type: "file-ready" }, window);
  expect(port.postMessage).not.toHaveBeenCalled();
  deliver({ type: "file-ready" });
  deliver({ type: "file-ready" });
  expect(port.postMessage).toHaveBeenCalledExactlyOnceWith(bytes, [bytes]);
  expect(port.close).toHaveBeenCalledOnce();
  deliver({ type: "send", text: "Injected" });
  deliver({ jsonrpc: "2.0", id: 3, method: "tools/call", params: {} });
  deliver({ type: "open", url: "https://example.org/" });
  expect(api.openExternalUrl).not.toHaveBeenCalled();
  expect(api.core).toHaveBeenCalledTimes(2);
  vi.stubGlobal("navigator", { userActivation: { isActive: true } });
  vi.spyOn(document, "activeElement", "get").mockReturnValue(frame);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
  deliver({ type: "open", url: "file:///bad" });
  deliver({ type: "open", url: "https://example.org/" });
  expect(api.openExternalUrl).toHaveBeenCalledExactlyOnceWith("https://example.org/");
  deliver({ type: "tone", tone: "dark" });
  expect(document.documentElement.dataset.pageTone).toBe("dark");
  close();
  expect(document.documentElement.dataset.pageTone).toBeUndefined();
  expect(frame.isConnected).toBe(false);
});

test("a Markdown file uses a report column and the conversation renderer without running embedded markup", async () => {
  const bytes = new TextEncoder().encode("# Notes\n\nRead **this**. [source](https://example.org/start)\n\n<script>alert(2)</script>").buffer;
  const { stage, close } = openFile("markdown", bytes);
  await vi.waitFor(() => expect(stage.querySelector(".rp-scroll .rp-doc.message-text strong")?.textContent).toBe("this"));
  const article = stage.querySelector<HTMLElement>(".rp-doc")!;
  expect(article.textContent).toContain("Notes");
  expect(article.querySelector("[data-act='open-url']")?.getAttribute("data-url")).toBe("https://example.org/start");
  expect(article.querySelector("script, iframe")).toBeNull();
  expect(stage.querySelector(".file-view.is-paper")).toBeNull();
  close();
  expect(article.isConnected).toBe(false);
});

test.each(["csv", "tsv"])("a %s table keeps quoted fields and a fixed header with numbers aligned right", async kind => {
  const separator = kind === "csv" ? "," : "\t";
  const bytes = new TextEncoder().encode(`\uFEFFName${separator}Amount\r\n"Line\n""two""${separator}end"${separator}"12,300"\r\n<svg>${separator}4%`).buffer;
  const { stage, close } = openFile(kind, bytes);
  await vi.waitFor(() => expect(stage.querySelector(".file-reader thead")).not.toBeNull());
  const table = stage.querySelector("table")!;
  expect(table.querySelector("thead th:last-child")!.textContent).toBe("Amount");
  expect(table.querySelector("thead th:last-child")!.hasAttribute("data-num")).toBe(true);
  const rows = [...table.querySelectorAll("tbody tr[aria-rowindex]")];
  expect(rows.map(r => [...r.children].map(c => c.textContent))).toEqual([
    ["1", `Line\n"two"${separator}end`, "12,300"], ["2", "<svg>", "4%"],
  ]);
  expect(rows.every(row => row.lastElementChild!.hasAttribute("data-num"))).toBe(true);
  expect(table.querySelector("svg")).toBeNull();
  expect(stage.querySelector("[role=tablist]")).toBeNull();
  close();
});

test("a long delimited file mounts only the visible rows and reaches the last row on scroll", async () => {
  const bytes = new TextEncoder().encode("N,Square\n" + Array.from({ length: 20000 }, (_, i) => `${i},${i * i}`).join("\n")).buffer;
  const { stage, close } = openFile("csv", bytes);
  await vi.waitFor(() => expect(stage.querySelector("table")?.getAttribute("aria-rowcount")).toBe("20001"));
  const host = stage.querySelector<HTMLElement>(".file-reader")!;
  expect(host.querySelectorAll("tr").length).toBeLessThan(100);
  expect(host.textContent).not.toContain("399960001");
  const first = host.querySelector('tr[aria-rowindex="2"]');
  host.scrollTop = 36;
  host.dispatchEvent(new Event("scroll"));
  expect(host.querySelector('tr[aria-rowindex="2"]')).toBe(first);
  host.scrollTop = 20000 * 36;
  host.dispatchEvent(new Event("scroll"));
  await vi.waitFor(() => expect(host.textContent).toContain("399960001"));
  expect(host.querySelectorAll("tr").length).toBeLessThan(100);
  close();
});

const sheets = vi.hoisted(() => ({
  load: vi.fn(), fromWorkbook: vi.fn(), destroy: vi.fn(), destroyBook: vi.fn(),
  selected: vi.fn(), choose: vi.fn(), scale: vi.fn(), move: vi.fn(), copy: vi.fn(),
}));
vi.mock("@silurus/ooxml/xlsx", () => ({ XlsxWorkbook: { load: sheets.load }, XlsxSheetViewer: { fromWorkbook: sheets.fromWorkbook } }));

function workbook(names: string[], visible: number[]) {
  const book = { sheetNames: names, isHidden: (i: number) => !visible.includes(i), destroy: sheets.destroyBook,
    getWorksheet: vi.fn(async (_index: number) => ({ rows: [] })),
  };
  sheets.load.mockResolvedValueOnce(book);
  sheets.fromWorkbook.mockImplementationOnce((canvas, _book, options) => {
    const active = document.createElement("div");
    active.setAttribute("data-xlsx-viewport-input", "sheet");
    active.tabIndex = 0;
    canvas.after(active);
    sheets.selected.mockImplementation(options.onSelectionContextChange);
    sheets.choose.mockImplementation(async i => options.onSheetChange(i, names.length));
    return {
      sheetNames: names, goToSheet: sheets.choose, destroy: sheets.destroy, getViewportOffset: () => ({ x: 20, y: 30 }),
      setScale: sheets.scale, setViewportOffset: sheets.move.mockResolvedValue(undefined), copySelection: sheets.copy.mockResolvedValue({ status: "copied" }),
    };
  });
  return book;
}

test("a workbook keeps its grid and only visible sheet names with keyboard navigation, cell speech and copy", async () => {
  const bytes = new ArrayBuffer(20);
  const book = workbook(["Unlisted", "Totals", "Archive", "Charts & <diagrams>"], [1, 3]);
  const { stage, file, close } = openFile("xlsx", bytes);
  await vi.waitFor(() => expect(sheets.choose).toHaveBeenCalledWith(1));
  const canvas = stage.querySelector("canvas")!, grid = stage.querySelector<HTMLElement>("[data-xlsx-viewport-input]")!;
  expect(canvas.closest(".file-view.is-paper")).not.toBeNull();
  expect(document.documentElement.dataset.pageTone).toBe("light");
  expect(sheets.load.mock.calls[0]![0]).toBe(bytes);
  expect(book.getWorksheet).toHaveBeenCalledExactlyOnceWith(1);
  expect(book.getWorksheet.mock.invocationCallOrder[0]).toBeLessThan(sheets.fromWorkbook.mock.invocationCallOrder[0]!);
  expect(sheets.fromWorkbook).toHaveBeenCalledWith(canvas, book, expect.objectContaining({
    useGoogleFonts: false, hiddenSheetMode: "skip", zoomMin: .5, zoomMax: 4, resizable: false,
  }));
  expect(stage.querySelector("table, input, [contenteditable]")).toBeNull();
  const tabs = [...stage.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  expect(tabs.map(tab => tab.textContent)).toEqual(["Totals", "Charts & <diagrams>"]);
  expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
  expect(canvas.getAttribute("aria-label")).toContain(file.name);
  expect(canvas.getAttribute("aria-label")).toContain("Totals");
  tabs[0]!.focus();
  tabs[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  await vi.waitFor(() => expect(sheets.choose).toHaveBeenLastCalledWith(3));
  expect(book.getWorksheet).toHaveBeenLastCalledWith(3);
  expect(document.activeElement).toBe(tabs[1]);
  expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
  expect(canvas.getAttribute("aria-label")).toContain("Charts & <diagrams>");
  sheets.choose.mockImplementationOnce(() => new Promise(() => {}));
  tabs[0]!.click();
  expect(tabs.map(tab => tab.getAttribute("aria-selected"))).toEqual(["true", "false"]);
  sheets.selected({ kind: "range", selection: { activeCell: { row: 3, col: 2 } }, cells: [
    { address: { row: 1, col: 1 }, displayText: "First" }, { address: { row: 3, col: 2 }, displayText: "25.4%" },
  ] });
  expect(stage.querySelector('.file-reader [aria-live="polite"]')!.textContent).toContain("25.4%");
  grid.focus();
  for (const modifier of ["metaKey", "ctrlKey"]) {
    expect(grid.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "c", [modifier]: true }))).toBe(false);
  }
  expect(sheets.copy).toHaveBeenCalledTimes(2);
  grid.dispatchEvent(Object.assign(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -80 }), {
    ctrlKey: true, clientX: 50, clientY: 20,
  }));
  const factor = sheets.scale.mock.lastCall![0];
  expect(factor).toBeGreaterThan(1);
  expect(sheets.move.mock.lastCall![0].x + 50).toBeCloseTo(70 * factor);
  expect(sheets.move.mock.lastCall![0].y + 20).toBeCloseTo(50 * factor);
  close();
  expect(sheets.destroy).toHaveBeenCalledOnce();
  expect(sheets.destroyBook).toHaveBeenCalledOnce();
});

test("a lone visible sheet needs no tab strip even when a workbook contains hidden sheets", async () => {
  workbook(["Only", "Hidden"], [0]);
  const { stage, close } = openFile("xlsx");
  await vi.waitFor(() => expect(sheets.choose).toHaveBeenCalledWith(0));
  expect(stage.querySelectorAll("canvas")).toHaveLength(1);
  expect(stage.querySelector("[role=tablist]")).toBeNull();
  close();
});

const office = vi.hoisted(() => ({
  mount: vi.fn(), load: vi.fn(), destroy: vi.fn(), scale: vi.fn(), slide: vi.fn(),
}));
function scrollViewer(kind: string) {
  return class {
    constructor(host: HTMLElement, options: object) {
      office.mount(kind, options);
      const scroller = host.appendChild(document.createElement("div")).appendChild(document.createElement("div"));
      scroller.style.overflow = "auto";
    }
    load = office.load;
    destroy = office.destroy;
    getScale() { return 1.5; }
    setScale = office.scale;
    scrollToSlide = office.slide;
    pageCount = 2;
    slideCount = 2;
  };
}
vi.mock("@silurus/ooxml/docx", () => ({ DocxScrollViewer: scrollViewer("docx") }));
vi.mock("@silurus/ooxml/pptx", () => ({ PptxScrollViewer: scrollViewer("pptx") }));

test.each(["docx", "pptx"])("a %s document fills the reading area, zooms from fit width and releases the scroll viewer", async kind => {
  const bytes = new ArrayBuffer(20);
  const { stage, close } = openFile(kind, bytes);
  await vi.waitFor(() => expect(office.load).toHaveBeenCalledExactlyOnceWith(bytes));
  expect(office.mount).toHaveBeenCalledWith(kind, expect.objectContaining({
    useGoogleFonts: false, paddingTop: 0, paddingBottom: 0, paddingLeft: 0, paddingRight: 0,
    pageShadow: false, gap: 1, enableTextSelection: true, enableZoom: false,
  }));
  expect(stage.querySelector(".file-view.is-paper")).not.toBeNull();
  const options = office.mount.mock.calls[0]![1];
  expect(options.width).toBeUndefined();
  expect(options.refitOnResize).toBe(true);
  options.onHyperlinkClick({ kind: "external", url: "javascript:void(0)" });
  options.onHyperlinkClick({ kind: "external", url: "https://example.org/" });
  expect(api.openExternalUrl).toHaveBeenCalledExactlyOnceWith("https://example.org/");
  const scroller = stage.querySelector<HTMLElement>(".file-reader > div > div")!;
  scroller.scrollTop = 52;
  for (let i = 0; i < 4; i++) scroller.dispatchEvent(Object.assign(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 60 }), { ctrlKey: true }));
  expect(office.scale).not.toHaveBeenCalled();
  scroller.dispatchEvent(Object.assign(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -50 }), { metaKey: true, clientY: 50 }));
  const zoom = office.scale.mock.lastCall![0];
  expect(zoom).toBeGreaterThan(1.5);
  expect(scroller.scrollTop + 50).toBeCloseTo(102 * zoom / 1.5);
  close();
  expect(office.destroy).toHaveBeenCalledOnce();
  expect(scroller.isConnected).toBe(false);
});

test("closing a document during parsing destroys its viewer and ignores late errors", async () => {
  let reject!: (error: Error) => void;
  office.load.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
  const { stage, close } = openFile("pptx");
  await vi.waitFor(() => expect(office.load).toHaveBeenCalledOnce());
  expect(stage.querySelector(".page-loading")).not.toBeNull();
  close();
  expect(office.destroy).toHaveBeenCalledOnce();
  reject(new Error("Interrupted"));
  await new Promise(requestAnimationFrame);
  expect(stage.querySelector(".file-problem")).toBeNull();
});

test("a vector picture opens in the picture viewer only as an image and releases its URL", async () => {
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:picture");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLImageElement.prototype, "decode").mockResolvedValue();
  const { file } = openFile("svg", new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>throw 1</script></svg>').buffer);
  await vi.waitFor(() => expect(document.querySelector(".media-lightbox img")?.getAttribute("src")).toBe("blob:picture"));
  expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "image/svg+xml" }));
  expect(document.querySelector(".lb-img")?.getAttribute("alt")).toBe(file.name);
  expect(document.querySelector("iframe, object, embed, script")).toBeNull();
  expect(api.openAttachment).not.toHaveBeenCalled();
  document.querySelector<HTMLButtonElement>(".lb-close")!.click();
  expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:picture");
});

test("a picture in a side thread asks for approved bytes once and opens the image viewer there", async () => {
  const panel = document.body.appendChild(document.createElement("section"));
  panel.className = "ra-stage";
  panel.innerHTML = '<div class="thread"></div><section class="room-side-thread"><header></header><div class="room-side-scroll"><div class="thread" data-path-member="6"><code data-message-path="/work/photo.png" role="link" tabindex="0">photo.png</code></div></div><div class="room-thread-dock"></div></section>';
  const outer = mountPages(panel.querySelector(".thread")!, { fileRoot: panel, place: () => false });
  const inner = mountPages(panel.querySelector(".room-side-scroll .thread")!, { place: () => false });
  stop.push(outer.dispose, inner.dispose);
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:photo");
  vi.spyOn(HTMLImageElement.prototype, "decode").mockResolvedValue();
  api.core.mockResolvedValueOnce({ kind: "image", mime: "image/png", name: "photo.png", size: 12 });
  api.attachmentBytes.mockResolvedValueOnce(new ArrayBuffer(12));
  panel.querySelector("code")!.click();
  expect(api.core).toHaveBeenCalledExactlyOnceWith("computer.file_view", { member_id: 6, path: "/work/photo.png" });
  await vi.waitFor(() => expect(document.querySelector(".lb-img")?.getAttribute("alt")).toBe("photo.png"));
  expect(document.querySelector(".media-lightbox")?.getAttribute("aria-label")).toBe("photo.png");
  expect(api.attachmentBytes).toHaveBeenCalledExactlyOnceWith({ member_id: 6, path: "/work/photo.png" });
  expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "image/png" }));
  expect(panel.querySelector(":scope > .pgv")).toBeNull();
  document.querySelector<HTMLButtonElement>(".lb-close")!.click();
});
