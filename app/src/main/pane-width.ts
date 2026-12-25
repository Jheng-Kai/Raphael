const WIDTHS = [["is-snug", 819], ["is-narrow", 760], ["is-slim", 600]] as const;

export function followPaneWidth(pane: HTMLElement): () => void {
  if (typeof ResizeObserver !== "function") return () => {};
  const observer = new ResizeObserver(entries => {
    const width = entries[entries.length - 1]!.contentRect.width;
    if (!width) return;
    for (const [name, most] of WIDTHS) if (pane.classList.contains(name) !== width <= most) pane.classList.toggle(name);
  });
  observer.observe(pane);
  return () => observer.disconnect();
}
