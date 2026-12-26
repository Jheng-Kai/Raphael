import { t } from "./i18n";
import { closeMenu, esc, iconBtn, openPopover } from "./ui";

export interface WaitingCommand { id: number; description: string }

export function openWaitingCommands(anchor: HTMLElement, commands: readonly WaitingCommand[], stop: (id: number) => Promise<boolean>): void {
  const rows = commands.map(({ id, description }) =>
    `<li><span>${esc(description)}</span>${iconBtn("x", t("chat.stopCommand"), ` data-task="${id}"`)}</li>`).join("");
  const panel = openPopover(anchor, `<ul>${rows}</ul>`, { className: "menu waiting-commands", role: "dialog", label: t("chat.waitingCommand"), placement: "center" });
  panel.addEventListener("click", async event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-task]");
    if (!button || button.disabled) return;
    button.disabled = true;
    if (!await stop(Number(button.dataset.task))) { button.disabled = false; return; }
    button.closest("li")!.remove();
    if (panel.isConnected && !panel.querySelector("li")) closeMenu();
  });
}
