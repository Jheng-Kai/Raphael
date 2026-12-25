import { ico } from "./ui";
import { preserveRichScroll } from "./message-rich";
import { bindPlayers } from "./media-player";
import { pictureFeedback } from "./picture-feedback";
import { forgetPicture, isKept, keepDecoded, knownMediaUrl, mediaUrl, STORED_ID, type ReadStored } from "./media-cache";

function conversation(node: HTMLElement): HTMLElement | null {
  if (node.closest(".pgv, .rp-scroll, [data-panel-file], .ra-stage.is-page")) return null;
  return node.closest<HTMLElement>(".ra-scroll, .room-side-scroll");
}

export function createAttachmentMedia(root: HTMLElement, read: ReadStored) {
  let epoch = 0;
  const players = new Set<HTMLMediaElement>();
  const watched = new WeakSet<HTMLImageElement>();
  const failed = new Set<string>();
  const reading = new Map<string, Promise<string | undefined>>();
  const videos = new Map<HTMLVideoElement, () => void>();
  const feedback = (image: HTMLImageElement, state: "failed" | "loading" | "ready", url?: string): void => {
    const button = image.closest<HTMLElement>('[data-act="attachment-image"]');
    const mark = image.closest<HTMLElement>("[data-panel-file] .lib-icon");
    const note = button?.querySelector(".picture-error");
    const ready = state === "ready";
    if (ready && !image.hidden && !note && image.getAttribute("src") === url) return;
    if (!ready && image.hidden && note && (note.lastElementChild?.getAttribute("role") === "status") === (state === "failed")) return;
    const change = () => {
      if (url && image.getAttribute("src") !== url) image.src = url;
      if (!button && !mark) return;
      image.hidden = !ready;
      if (image.hidden) image.removeAttribute("src");
      if (mark) {
        mark.classList.toggle("lib-thumb", ready);
        if (ready) mark.querySelector(".i")?.remove();
        else if (!mark.querySelector(".i")) mark.insertAdjacentHTML("beforeend", ico("image"));
      }
      if (button) pictureFeedback(button, image.alt, state);
    };
    const fixed = ready && !note && button?.closest(".attachment-thumbs, .attachment-grid.is-multiple");
    const scroll = button && !fixed && conversation(button);
    if (scroll) preserveRichScroll(scroll, change, true);
    else change();
  };
  const fail = (id: string): void => {
    failed.add(id);
    for (const image of root.querySelectorAll<HTMLImageElement>(`img[data-attachment="${id}"]`)) feedback(image, "failed");
  };
  const sourceVideo = (video: HTMLVideoElement, url: string): void => {
    videos.get(video)?.();
    const scroll = conversation(video);
    if (scroll && !video.closest(".attachment-grid.is-multiple, .media-player")) {
      const height = video.getBoundingClientRect().height;
      if (height) {
        const before = video.style.height;
        video.style.height = `${height}px`;
        const stop = () => {
          video.removeEventListener("loadedmetadata", reveal);
          video.removeEventListener("error", reveal);
          videos.delete(video);
          video.style.height = before;
        };
        const reveal = () => {
          if (root.contains(video) && conversation(video) === scroll) preserveRichScroll(scroll, stop, true);
          else stop();
        };
        videos.set(video, stop);
        video.addEventListener("loadedmetadata", reveal);
        video.addEventListener("error", reveal);
      }
    }
    video.src = url;
  };
  const applySource = (node: HTMLElement, url: string): void => {
    if (node instanceof HTMLImageElement) feedback(node, "ready", url);
    else if (node.getAttribute("src") !== url) {
      if (node instanceof HTMLVideoElement) sourceVideo(node, url);
      else node.setAttribute("src", url);
    }
  };
  const apply = (id: string, url: string): void => {
    for (const node of root.querySelectorAll<HTMLElement>(`img[data-attachment="${id}"],video[data-attachment="${id}"],audio[data-attachment="${id}"]`)) applySource(node, url);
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
      for (const [video, stop] of videos) if (!root.contains(video)) stop();
      for (const player of root.querySelectorAll<HTMLMediaElement>("audio,video")) players.add(player);
      bindPlayers(root);
      for (const node of root.querySelectorAll<HTMLElement>("img[data-attachment],video[data-attachment],audio[data-attachment]")) {
        const id = node.dataset.attachment ?? "";
        if (node instanceof HTMLImageElement) {
          watch(node, id);
          if (failed.has(id) && !isKept(id)) { feedback(node, reading.has(id) ? "loading" : "failed"); continue; }
          if (isKept(id)) failed.delete(id);
        }
        const known = knownMediaUrl(id);
        if (known && node.getAttribute("src") === known && !node.hidden) continue;
        if (known && (!(node instanceof HTMLImageElement) || isKept(id))) { applySource(node, known); continue; }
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
        const image = button.querySelector("img");
        if (image && failed.has(id)) feedback(image, "loading");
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
      for (const stop of videos.values()) stop();
      observer?.disconnect();
    },
  };
}
