import { bindPlayers } from "./media-player";
import { isKept, keepDecoded, knownMediaUrl, mediaUrl, STORED_ID, type ReadStored } from "./media-cache";

export function createAttachmentMedia(root: HTMLElement, read: ReadStored) {
  let epoch = 0;
  const players = new Set<HTMLMediaElement>();
  const watched = new WeakSet<HTMLImageElement>();
  const apply = (id: string, url: string): void => {
    for (const node of root.querySelectorAll<HTMLImageElement | HTMLMediaElement>(`img[data-attachment="${id}"],video[data-attachment="${id}"],audio[data-attachment="${id}"]`)) {
      if (node.getAttribute("src") !== url) node.src = url;
    }
  };
  const watch = (image: HTMLImageElement, id: string): void => {
    if (watched.has(image)) return;
    watched.add(image);
    const keep = (): void => keepDecoded(id, image);
    if (image.complete && image.naturalWidth) keep();
    else image.addEventListener("load", keep);
  };
  const source = (button: HTMLElement): string | undefined => {
    const id = button.dataset.attachment;
    if (id) return knownMediaUrl(id);
    const src = button.querySelector("img")?.getAttribute("src");
    if (src && button.classList.contains("cmp-pic")) return src;
    return src && /^data:image\/(png|jpeg|webp|gif|avif|bmp);base64,/.test(src) ? src : undefined;
  };
  const decoded = (id: string, url: string): Promise<void> => {
    const image = new Image();
    image.src = url;
    return image.decode().then(() => keepDecoded(id, image), () => { });
  };
  const load = (node: Element): void => {
    const id = (node as HTMLElement).dataset.attachment;
    if (!id || !STORED_ID.test(id)) return;
    const picture = node instanceof HTMLImageElement && !isKept(id);
    const known = knownMediaUrl(id);
    if (known && !picture) { apply(id, known); return; }
    const generation = epoch;
    mediaUrl(id, read)
      .then(async url => { if (picture) await decoded(id, url); return url; })
      .then(url => { if (generation === epoch) apply(id, url); })
      .catch(() => {});
  };
  const observer = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) {
      observer!.unobserve(entry.target);
      load(entry.target.querySelector("audio") ?? entry.target);
    }
  }, { root, rootMargin: "240px" }) : null;
  return {
    sync(): void {
      observer?.disconnect();
      for (const player of players) if (!root.contains(player)) { player.pause(); players.delete(player); }
      for (const player of root.querySelectorAll<HTMLMediaElement>("audio,video")) players.add(player);
      bindPlayers(root);
      for (const node of root.querySelectorAll<HTMLElement>("img[data-attachment],video[data-attachment],audio[data-attachment]")) {
        const id = node.dataset.attachment ?? "";
        if (node instanceof HTMLImageElement) watch(node, id);
        const known = knownMediaUrl(id);
        if (known && node.getAttribute("src") === known) continue;
        if (known && node instanceof HTMLImageElement && isKept(id)) { node.src = known; continue; }
        if (observer) observer.observe(node.closest(".attachment-audio") ?? node);
        else load(node);
      }
    },
    source,
    show(button: HTMLElement, open: (src: string) => void): void {
      const src = source(button), id = button.dataset.attachment;
      if (src) open(src);
      else if (id && STORED_ID.test(id)) void mediaUrl(id, read).then(url => { if (button.isConnected) open(url); }, () => {});
    },
    reset(): void {
      epoch++;
      for (const player of players) player.pause();
      players.clear();
      observer?.disconnect();
    },
  };
}
