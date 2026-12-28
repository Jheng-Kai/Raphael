import "./file-page.css";
import { fileSize } from "./attachments";
import { setCodeColors } from "./conversation-find-text";
import { fileDiff } from "./file-diff";
import { fileOpener, fileSource, type DocumentKind, type FileResult, type FileSource, type ReadableFile } from "./file-source";
import { messagePathLink } from "./message-paths";
import { describeError } from "./format";
import { t } from "./i18n";
import { loadingHTML } from "./loading";
import { showTone, type PageView } from "./page-view";
import { esc, toaster } from "./ui";

export interface ReadingPlace { top: number; left: number; scale: number; sheet?: number }
export interface FileReaderView {
  host: HTMLElement;
  data: ArrayBuffer;
  name: string;
  place: ReadingPlace;
  signal: AbortSignal;
  back(): void;
  fail(error: unknown): void;
}

async function readDocument(kind: DocumentKind, view: FileReaderView): Promise<void> {
  switch (kind) {
    case "html": return (await import("./file-html")).readHtml(view);
    case "markdown": return (await import("./file-markdown")).readMarkdown(view);
    case "csv": case "tsv": return (await import("./file-table")).readTable(view, kind === "csv" ? "," : "\t");
    case "xlsx": return (await import("./file-workbook")).readWorkbook(view);
    case "docx": case "pptx": return (await import("./file-office")).readOffice(view, kind);
    case "pdf": return (await import("./file-pdf")).readPdf(view);
  }
}

function contents(file: ReadableFile): string {
  if (file.kind === "diff") {
    const changes = fileDiff(file.text);
    if (changes) return changes;
  }
  const text = file.text.replace(/\n$/, "");
  if (file.kind !== "code") return `<div class="file-lines" tabindex="0"><pre>${esc(text)}</pre></div>`;
  const numbers = text.split("\n").map((_, i) => i + 1).join("\n");
  return `<div class="file-lines" tabindex="0"><pre><span class="file-numbers" aria-hidden="true">${numbers}</span><code>${esc(text)}</code></pre></div>`;
}

function render(file: ReadableFile): HTMLElement {
  const root = document.createElement("div");
  root.className = "file-source";
  root.tabIndex = -1;
  const notice = file.truncated ? `<p class="rp-sub">${esc(t("agent.fileBeginning", { p0: fileSize(file.size) }))}</p>` : "";
  root.innerHTML = notice + contents(file);
  const code = root.querySelector("code");
  if (code) void import("./message-highlight").then(({ highlight }) => {
    if (!code.isConnected) return;
    const html = highlight(code.textContent ?? "", file.language);
    if (html) setCodeColors(code, html);
  }).catch(() => {});
  return root;
}

export function mountFilePages(root: HTMLElement, view: () => PageView): () => void {
  const positions = new Map<string, ReadingPlace>();
  let request = 0;

  async function open(button: HTMLElement, source: FileSource): Promise<void> {
    const { id, save } = source;
    const mine = ++request;
    const current = () => mine === request && root.isConnected && root.contains(button) && !button.closest("[hidden], [inert]");
    let file: FileResult;
    try {
      file = await source.view();
    } catch (error) {
      if (current()) toaster.info(!save ? t("agent.pathUnavailable") : String(error).endsWith("attachment is unavailable") ? t("agent.fileGone") : describeError(error), button);
      return;
    }
    if (!current()) return;
    const external = () => { void source.external().catch(() => toaster.info(t("agent.pathUnavailable"), button)); };
    if (file.kind === "external") return external();
    if (!("name" in file)) {
      const canSave = save && button.matches(".attachment-file") && button.closest(".mb-chat:not(.au-room-pane) .chat-message");
      toaster.info(t("agent.fileUnsupported") + (canSave ? t("agent.fileSaveHint") : ""), button);
      return;
    }
    const pages = view();
    if (pages.shown()) pages.close();
    const controller = new AbortController(), { signal } = controller;
    const place = positions.get(id) ?? { top: 0, left: 0, scale: 1 };
    const host = "text" in file ? render(file) : document.createElement("div");
    const white = file.kind === "pdf" || file.kind === "xlsx" || file.kind === "docx" || file.kind === "pptx";
    if (white) showTone("light");
    pages.body.replaceChildren(host);
    pages.open({
      id, kind: "file", title: file.name, opener: button,
      icon: file.kind === "code" || file.kind === "diff" ? "fileCode" : "file",
      actions: [
        ...file.external ? [{ icon: "external" as const, label: t("agent.fileExternal"), run: external }] : [],
        ...file.reveal ? [{ icon: "folder" as const, label: t("chat.showInExplorer"), run: external }] : [],
        ...save ? [{ icon: "fileDown" as const, label: t("chat.saveFileAs"), run: () => {
          void save(file.name).catch(error => toaster.info(describeError(error)));
        } }] : [],
      ],
      leave() {
        if ("text" in file) place.top = host.scrollTop;
        controller.abort();
        positions.set(id, place);
        if (white) showTone(null);
        host.remove();
      },
      reopen: () => { void open(button, source); },
    });
    if ("text" in file) {
      host.scrollTop = place.top;
      host.focus({ preventScroll: true });
      return;
    }
    const reader = document.createElement("div");
    reader.className = "file-reader";
    reader.tabIndex = -1;
    host.className = "file-view";
    if (white) host.classList.add("is-paper");
    host.innerHTML = loadingHTML();
    host.append(reader);
    reader.focus({ preventScroll: true });
    function fail(error: unknown): void {
      if (signal.aborted) return;
      controller.abort();
      const note = document.createElement("p");
      note.className = "file-problem";
      note.setAttribute("role", "status");
      note.textContent = String(error) === "attachment too large" ? t("agent.fileOverLimit")
        : String(error) === "attachment unavailable" ? t("agent.fileGone") : t("agent.fileDamaged");
      host.replaceChildren(note);
    }
    if (file.size > 100 * 1024 * 1024) return fail("attachment too large");
    try {
      const data = await source.bytes();
      if (signal.aborted) return;
      if (file.kind === "svg" || file.kind === "image") {
        const { showFilePicture } = await import("./media-lightbox");
        if (!signal.aborted) await showFilePicture(button, file.name, file.kind === "image" ? file.mime : "image/svg+xml", data, signal, pages.close);
        return;
      }
      await readDocument(file.kind, { host: reader, name: file.name, data, place, signal, fail, back: pages.close });
      if (!signal.aborted) host.querySelector(":scope > .page-loading")?.remove();
    } catch (error) { fail(error); }
  }

  function pressed(event: MouseEvent | KeyboardEvent): void {
    const button = (event.target as Element).closest<HTMLElement>(fileOpener);
    if (!button || !root.contains(button)) return;
    if (event instanceof KeyboardEvent) {
      if (event.key !== "Enter" || event.repeat || event.isComposing || !button.matches(messagePathLink)) return;
      event.preventDefault();
    } else if (button.matches(messagePathLink) && getSelection()?.isCollapsed === false) return;
    const source = fileSource(button);
    if (!source) return;
    event.stopPropagation();
    void open(button, source);
  }
  root.addEventListener("keydown", pressed);
  root.addEventListener("click", pressed);
  return () => {
    request++;
    root.removeEventListener("click", pressed);
    root.removeEventListener("keydown", pressed);
  };
}
