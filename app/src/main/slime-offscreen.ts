import { showSlime } from "./slime";

const MARGIN = "0px";
const SURFACE = ".slime-surface:not([data-slime-still])";

export function stopOffscreenSlimes(root: ParentNode & Node = document.body): () => void {
  if (typeof IntersectionObserver === "undefined" || typeof MutationObserver === "undefined") return () => {};
  const sight = new IntersectionObserver(entries => {
    for (const entry of entries) {
      entry.target.toggleAttribute("data-offscreen", !entry.isIntersecting);
      if (entry.isIntersecting) showSlime(entry.target);
    }
  }, { rootMargin: MARGIN });
  const surfacesIn = (node: Node): Element[] => {
    if (!(node instanceof Element)) return [];
    const found = [...node.querySelectorAll(SURFACE)];
    return node.matches(SURFACE) ? [node, ...found] : found;
  };
  for (const el of root instanceof Element ? surfacesIn(root) : root.querySelectorAll(SURFACE)) sight.observe(el);
  const lines = new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.removedNodes) for (const el of surfacesIn(node)) if (!el.isConnected) sight.unobserve(el);
      for (const node of record.addedNodes) for (const el of surfacesIn(node)) sight.observe(el);
    }
  });
  lines.observe(root, { childList: true, subtree: true });
  const resume = (): void => {
    if (document.visibilityState !== "hidden") for (const surface of root.querySelectorAll(`${SURFACE}:is([data-slime-pending], [data-state="thinking"]):not([data-offscreen])`)) showSlime(surface);
  };
  document.addEventListener("visibilitychange", resume);
  return () => { lines.disconnect(); sight.disconnect(); document.removeEventListener("visibilitychange", resume); };
}
