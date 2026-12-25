import { t } from "./i18n";
import { spinnerHTML } from "./loading";

export function pictureFeedback(button: HTMLElement, name: string, state: "failed" | "loading" | "ready"): void {
  let note = button.querySelector<HTMLElement>(".picture-error");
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
  const words = t("members.panelReadFailed");
  button.removeAttribute("aria-busy");
  button.setAttribute("aria-label", [name, words].filter(Boolean).join(" · "));
  status.setAttribute("role", "status");
  if (status.textContent !== words) status.textContent = words;
}
