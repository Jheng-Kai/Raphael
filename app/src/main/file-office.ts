import { ZOOM_IN_MOST } from "./diagram-zoom";
import type { FileReaderView } from "./file-page";
import { fileZoom } from "./file-zoom";
import { t } from "./i18n";
import { openWebLink } from "./link-opener";

export function officeOptions({ fail, signal }: FileReaderView) {
  return {
    useGoogleFonts: false,
    zoomMax: ZOOM_IN_MOST,
    onError: fail,
    errorPlaceholder: { title: t("agent.fileDamaged"), detail: null },
    onHyperlinkClick(target: { kind: string; url?: string }) {
      if (!signal.aborted && target.kind === "external" && target.url) openWebLink(target.url);
    },
  };
}

export async function readOffice(view: FileReaderView, kind: "docx" | "pptx"): Promise<void> {
  const { host, name, data, signal, place } = view;
  if (signal.aborted) return;
  const Viewer = kind === "docx" ? (await import("@silurus/ooxml/docx")).DocxScrollViewer
    : (await import("@silurus/ooxml/pptx")).PptxScrollViewer;
  if (signal.aborted) return;
  const common = officeOptions(view);
  const options = {
    ...common, refitOnResize: true, gap: 1, paddingTop: 0, paddingBottom: 0, paddingLeft: 0, paddingRight: 0,
    pageShadow: false as const, background: "var(--on-tint-light)", enableTextSelection: true,
    enableZoom: false, zoomMin: .01, zoomMax: 64, enableMediaPlayback: false,
    onHyperlinkClick(target: { kind: string; url?: string; slideIndex?: number }) {
      if (!signal.aborted && target.kind === "internal" && target.slideIndex !== undefined && "scrollToSlide" in viewer) {
        viewer.scrollToSlide(target.slideIndex);
      } else common.onHyperlinkClick(target);
    },
  };
  const viewer = new Viewer(host, options);
  const scroller = host.querySelector<HTMLElement>(":scope > div > div")!;
  signal.addEventListener("abort", () => {
    place.top = scroller.scrollTop;
    place.left = scroller.scrollLeft;
    viewer.destroy();
  }, { once: true });
  scroller.setAttribute("aria-label", name);
  scroller.tabIndex = 0;
  scroller.classList.add("file-pages");
  scroller.style.scrollbarGutter = "auto";
  await viewer.load(data);
  if (signal.aborted) return;
  if (place.scale !== 1) viewer.setScale(viewer.getScale() * place.scale);
  scroller.scrollTop = place.top;
  scroller.scrollLeft = place.left;
  fileZoom(scroller, signal, place, 1, (_, ratio) => viewer.setScale(viewer.getScale() * ratio));
}
