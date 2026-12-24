import { t } from "./i18n";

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
    note.setAttribute("role", "status");
    note.append(document.createElement("bdi"), document.createElement("span"));
    button.append(note);
  }
  const words = t(state === "loading" ? "common.loading" : "members.panelReadFailed");
  if (state === "loading") button.setAttribute("aria-busy", "true");
  else button.removeAttribute("aria-busy");
  button.setAttribute("aria-label", [name, words].filter(Boolean).join(" · "));
  if (note.firstElementChild!.textContent !== name) note.firstElementChild!.textContent = name;
  if (note.lastElementChild!.textContent !== words) note.lastElementChild!.textContent = words;
}
