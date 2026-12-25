import { CONVERSATION } from "./pane-widths";

const SIDE_THREAD = 440;
const WIDTHS = [["is-snug", 819], ["is-narrow", 760], ["is-slim", 600]] as const;

export function followPaneWidth(pane: HTMLElement): () => void {
  pane.style.setProperty("--side-thread-width", `${SIDE_THREAD}px`);
  if (typeof ResizeObserver !== "function") return () => {};
  const observer = new ResizeObserver(entries => {
    const width = entries[entries.length - 1]!.contentRect.width;
    if (!width) return;
    const split = width >= CONVERSATION + SIDE_THREAD;
    if (pane.classList.contains("can-split-thread") !== split) pane.classList.toggle("can-split-thread", split);
    for (const [name, most] of WIDTHS) if (pane.classList.contains(name) !== width <= most) pane.classList.toggle(name);
  });
  observer.observe(pane);
  return () => observer.disconnect();
}
