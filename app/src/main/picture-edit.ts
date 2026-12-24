import { t } from "./i18n";
import { toaster } from "./ui";

export async function decodedPicture(url: string, name: string): Promise<HTMLImageElement | null> {
  const image = document.createElement("img");
  image.src = url;
  try {
    await image.decode();
    if (image.naturalWidth && image.naturalHeight) return image;
  } catch { }
  toaster.info(t("agent.attachUnreadable", { p0: name }));
  return null;
}

export function pictureDrag() {
  let stop: (() => void) | undefined;
  function start(target: HTMLElement, down: PointerEvent, move: (event: PointerEvent) => void): void {
    if (stop || down.button !== 0) return;
    down.preventDefault();
    const pointer = down.pointerId;
    try { target.setPointerCapture(pointer); } catch { return; }
    const listeners = new AbortController();
    const { signal } = listeners;
    target.dataset.pressed = "";
    stop = () => {
      listeners.abort();
      stop = undefined;
      delete target.dataset.pressed;
      if (target.hasPointerCapture(pointer)) target.releasePointerCapture(pointer);
    };
    const finish = (event: PointerEvent): void => { if (event.pointerId === pointer) stop?.(); };
    target.addEventListener("pointermove", event => { if (event.pointerId === pointer) move(event); }, { signal });
    target.addEventListener("pointerup", finish, { signal });
    target.addEventListener("pointercancel", finish, { signal });
    window.addEventListener("lostpointercapture", finish, { signal, capture: true });
    window.addEventListener("blur", stop, { signal });
  }
  return { start, cancel: () => stop?.() };
}
