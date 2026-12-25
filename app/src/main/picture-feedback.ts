import { t } from "./i18n";
import { spinnerHTML } from "./loading";

export function pictureFeedback(button: HTMLElement, name: string, state: "failed" | "loading" | "ready"): void {
  let note = button.querySelector<HTMLElement>(".picture-error");
  const tile = !!button.closest(".attachment-thumbs");
  if (tile) delete button.dataset.tooltip;
  if (state === "ready") {
    if (note) {
      note.remove();
      button.setAttribute("aria-label", name);
    }
    button.removeAttribute("aria-busy");
    return;
  }
  if (!note) {
    note = document.createElement("span");
    note.className = "picture-error";
    note.append(document.createElement("bdi"), document.createElement("span"));
    button.append(note);
  }
  if (note.firstElementChild!.textContent !== name) note.firstElementChild!.textContent = name;
  const status = note.lastElementChild!;
  if (state === "loading") {
    button.setAttribute("aria-busy", "true");
    button.setAttribute("aria-label", name);
    status.removeAttribute("role");
    if (!status.firstElementChild) status.innerHTML = spinnerHTML();
    return;
  }
  const sentence = t("members.panelReadFailed"), full = [name, sentence].filter(Boolean).join(" · ");
  const words = tile ? t("cards.retry") : sentence;
  button.removeAttribute("aria-busy");
  button.setAttribute("aria-label", full);
  if (tile) button.dataset.tooltip = full;
  status.setAttribute("role", "status");
  if (status.textContent !== words) status.textContent = words;
}
