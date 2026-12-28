import type { FileReaderView } from "./file-page";
import { fileText } from "./file-text";
import { messageHTML } from "./message-content";
import { mountRichContent } from "./message-rich";

export function readMarkdown({ data, host, signal, place }: FileReaderView): void {
  if (signal.aborted) return;
  host.classList.add("rp-view");
  const root = document.createElement("div");
  root.className = "rp-scroll";
  root.tabIndex = 0;
  root.innerHTML = `<article class="rp-doc message-text">${messageHTML(fileText(data), "", true)}</article>`;
  host.append(root);
  const dispose = mountRichContent(root);
  root.scrollTop = place.top;
  signal.addEventListener("abort", () => {
    place.top = root.scrollTop;
    dispose();
  }, { once: true });
}
