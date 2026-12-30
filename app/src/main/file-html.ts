import { cancelGesture } from "../shared/cancel-gesture";
import * as api from "./api";
import { FRAME_DRAG } from "./attachments";
import type { FileReaderView } from "./file-page";
import { openWebLink } from "./link-opener";
import { bindNavFrame } from "./nav-layers";
import { frameRoom, hearInput, newFrame, pressedPageLink, pressOf, roomHTML, tellFrameRoom, themeNow, watchRoom } from "./page-frame";
import { showTone, toneOf } from "./page-view";

export async function readHtml({ host, name, data, place, signal, back }: FileReaderView): Promise<void> {
  if (signal.aborted) return;
  const { url } = await api.core<{ url: string }>("pages.file_frame", { theme: themeNow() });
  if (signal.aborted) return;
  const frame = newFrame(), live = { frame, refused: false };
  frame.title = name;
  frame.src = url;
  host.innerHTML = roomHTML;
  bindNavFrame(frame, host.closest(".pgv")!);
  const stop = hearInput();
  const resize = () => tellFrameRoom(frame, frameRoom(host));
  const viewer = watchRoom(host, resize);
  let sent = false;
  signal.addEventListener("abort", () => {
    viewer?.disconnect();
    frame.remove();
    showTone(null);
    stop();
  }, { once: true });
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Frame unavailable")), 15000);
    const ready = () => { clearTimeout(timeout); resolve(); };
    signal.addEventListener("abort", ready, { once: true });
    window.addEventListener("message", event => {
      if (!event.source || event.source !== frame.contentWindow || event.data?.raphaelPage !== 1) return;
      const msg = event.data;
      if (!sent) {
        const port = event.ports[0];
        if (msg.type !== "file-ready" || !port) return;
        sent = true;
        port.postMessage(data, [data]);
        port.close();
        return;
      }
      if (msg.type === "open") pressedPageLink(live, msg.url, openWebLink);
      else if (msg.type === "tone") showTone(toneOf(msg.tone));
      else if (msg.type === "drag") frame.dispatchEvent(new CustomEvent(FRAME_DRAG, { bubbles: true }));
      else if (msg.type === "escape" && pressOf(frame) !== "none" && !cancelGesture().hasTarget()) back();
      else if (msg.type === "scroll" && Number.isFinite(msg.y)) place.top = Math.max(0, Math.round(msg.y));
    }, { signal });
    frame.addEventListener("load", () => {
      if (!sent) return;
      resize();
      if (place.top) frame.contentWindow?.postMessage({ raphaelPage: 1, type: "scroll-to", y: place.top }, "*");
      ready();
    }, { signal });
    host.append(frame);
  });
}
