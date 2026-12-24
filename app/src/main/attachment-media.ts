import { ico } from "./ui";
import { bindPlayers } from "./media-player";
import { pictureFeedback } from "./picture-feedback";
import { forgetPicture, isKept, keepDecoded, knownMediaUrl, mediaUrl, STORED_ID, type ReadStored } from "./media-cache";

export function createAttachmentMedia(root: HTMLElement, read: ReadStored) {
  let epoch = 0;
  const players = new Set<HTMLMediaElement>();
  const watched = new WeakSet<HTMLImageElement>();
  const failed = new Set<string>();
  const reading = new Map<string, Promise<string | undefined>>();
  const feedback = (image: HTMLImageElement, state: "failed" | "loading" | "ready"): void => {
    const button = image.closest<HTMLElement>('[data-act="attachment-image"]');
    const mark = image.closest<HTMLElement>("[data-panel-file] .lib-icon");
    if (!button && !mark) return;
    image.hidden = state !== "ready";
    if (image.hidden) image.removeAttribute("src");
    if (mark) {
      mark.classList.toggle("lib-thumb", !image.hidden);
      if (!image.hidden) mark.querySelector(".i")?.remove();
      else if (!mark.querySelector(".i")) mark.insertAdjacentHTML("beforeend", ico("image"));
    }
    if (button) pictureFeedback(button, image.alt, state);
  };
  const fail = (id: string): void => {
    failed.add(id);
    for (const image of root.querySelectorAll<HTMLImageElement>(`img[data-attachment="${id}"]`)) feedback(image, "failed");
  };
  const apply = (id: string, url: string): void => {
    for (const node of root.querySelectorAll<HTMLImageElement | HTMLMediaElement>(`img[data-attachment="${id}"],video[data-attachment="${id}"],audio[data-attachment="${id}"]`)) {
      if (node instanceof HTMLImageElement) feedback(node, "ready");
      if (node.getAttribute("src") !== url) node.src = url;
    }
  };
  const watch = (image: HTMLImageElement, id: string): void => {
    if (watched.has(image)) return;
    watched.add(image);
    image.addEventListener("error", () => {
      const url = image.getAttribute("src");
      if (!url || !root.contains(image) || knownMediaUrl(id) !== url) return;
      forgetPicture(id, url);
      fail(id);
    });
    const keep = (): void => keepDecoded(id, image);
    if (image.complete && image.naturalWidth) keep();
    else image.addEventListener("load", keep);
  };
  const source = (button: HTMLElement): string | undefined => {
    const id = button.dataset.attachment;
    if (id) return !failed.has(id) && isKept(id) ? knownMediaUrl(id) : undefined;
    const src = button.querySelector("img")?.getAttribute("src");
    if (src && button.classList.contains("cmp-pic")) return src;
    return src && /^data:image\/(png|jpeg|webp|gif|avif|bmp);base64,/.test(src) ? src : undefined;
  };
  const picture = (id: string): Promise<string | undefined> => {
    const pending = reading.get(id);
    if (pending) return pending;
    const generation = epoch;
    const request = (async () => {
      let url: string | undefined;
      try {
        url = await mediaUrl(id, read);
        if (generation !== epoch) return;
        if (!isKept(id)) {
          const image = new Image();
          image.src = url;
          await image.decode();
          if (generation !== epoch) return;
          keepDecoded(id, image);
        }
        failed.delete(id);
        apply(id, url);
        return url;
      } catch {
        if (generation !== epoch) return;
        if (url) forgetPicture(id, url);
        fail(id);
      } finally {
        if (generation === epoch) reading.delete(id);
      }
    })();
    reading.set(id, request);
    return request;
  };
  const load = (node: Element): void => {
    const id = (node as HTMLElement).dataset.attachment;
    if (!id || !STORED_ID.test(id) || !root.contains(node)) return;
    if (node instanceof HTMLImageElement) {
      if (!failed.has(id)) void picture(id);
      return;
    }
    const generation = epoch;
    void mediaUrl(id, read).then(url => { if (generation === epoch) apply(id, url); }, () => {});
  };
  let observing = false;
  const observer = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
    if (!observing) return;
    for (const entry of entries) if (entry.isIntersecting) {
      observer!.unobserve(entry.target);
      load(entry.target.querySelector("audio") ?? entry.target);
    }
  }, { root, rootMargin: "240px" }) : null;
  return {
    sync(): void {
      observing = true;
      observer?.disconnect();
      for (const player of players) if (!root.contains(player)) { player.pause(); players.delete(player); }
      for (const player of root.querySelectorAll<HTMLMediaElement>("audio,video")) players.add(player);
      bindPlayers(root);
      for (const node of root.querySelectorAll<HTMLElement>("img[data-attachment],video[data-attachment],audio[data-attachment]")) {
        const id = node.dataset.attachment ?? "";
        if (node instanceof HTMLImageElement) {
          watch(node, id);
          if (failed.has(id) && !isKept(id)) { feedback(node, reading.has(id) ? "loading" : "failed"); continue; }
          if (node.hidden && isKept(id)) { failed.delete(id); feedback(node, "ready"); }
        }
        const known = knownMediaUrl(id);
        if (known && node.getAttribute("src") === known) continue;
        if (known && (!(node instanceof HTMLImageElement) || isKept(id))) { node.setAttribute("src", known); continue; }
        if (observer) observer.observe(node.closest(".attachment-audio") ?? node);
        else load(node);
      }
    },
    source,
    picture,
    show(button: HTMLElement, open: (src: string) => void): void {
      const src = source(button), id = button.dataset.attachment;
      if (src) open(src);
      else if (id && STORED_ID.test(id) && !button.hasAttribute("aria-busy")) {
        button.setAttribute("aria-busy", "true");
        if (failed.has(id)) pictureFeedback(button, button.querySelector("img")?.alt ?? "", "loading");
        const generation = epoch;
        void picture(id).then(url => {
          button.removeAttribute("aria-busy");
          if (url && generation === epoch && button.isConnected && root.contains(button)) open(url);
        });
      }
    },
    reset(): void {
      observing = false;
      epoch++;
      reading.clear(); failed.clear();
      for (const player of players) player.pause();
      players.clear();
      observer?.disconnect();
    },
  };
}
