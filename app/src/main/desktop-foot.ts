import { t } from "./i18n";
import { esc, ico } from "./ui";

const q = <T extends HTMLElement = HTMLElement>(root: ParentNode, selector: string): T => root.querySelector<T>(selector)!;

export function mountDesktopFoot(panel: HTMLElement, changed: () => void): () => void {
  const shell = q(panel, ".desktop-shell"), foot = q(shell, ".desktop-foot"), notes = q(foot, ".desktop-notes");
  const bar = q(foot, ".desktop-bar"), dock = q(bar, ".desktop-dock"), mode = q(dock, ".desktop-mode");
  const label = q(mode, ".desktop-mode-label"), actions = q(bar, ".desktop-actions"), discard = q(actions, '[data-desktop="discard-teach"]');

  const room = (): number => {
    const style = getComputedStyle(shell);
    return shell.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
  };
  const actionsWidth = (of: HTMLElement): number =>
    of.offsetWidth ? of.offsetWidth + (parseFloat(getComputedStyle(of).marginLeft) || 0) : 0;

  function crowded(available: number): boolean {
    const probe = bar.cloneNode(true) as HTMLElement;
    probe.setAttribute("data-measure", "");
    probe.setAttribute("aria-hidden", "true");
    probe.inert = true;
    q(probe, ".desktop-mode").setAttribute("data-compact", "");
    for (const button of probe.querySelectorAll<HTMLButtonElement>("button")) {
      const name = button.dataset.desktop!;
      button.hidden = name === "discard-teach";
      button.removeAttribute("data-in-menu");
      if (name === "take") button.textContent = t("desktop.take");
      delete button.dataset.desktop;
      button.dataset.probe = name;
    }
    const probeActions = q(probe, ".desktop-actions");
    probeActions.style.display = "flex";
    foot.append(probe);
    const widest = Math.max(...([["teach.review", "desktop.done"], ["teach.review", "desktop.release"], ["teach.stop", "desktop.done"]] as const).map(([teach, action]) => {
      q(probe, '[data-probe="teach"]').innerHTML = (teach === "teach.stop" ? ico("stop") : "") + esc(t(teach));
      q(probe, '[data-probe="return"]').innerHTML = (action === "desktop.release" ? ico("stop") : "") + esc(t(action));
      return q(probe, ".desktop-dock").offsetWidth + actionsWidth(probeActions);
    }));
    probe.remove();
    return widest > available;
  }

  function fit(): void {
    const before = discard.hasAttribute("data-in-menu");
    discard.removeAttribute("data-in-menu");
    mode.removeAttribute("data-compact");
    label.removeAttribute("title");
    if (panel.hasAttribute("data-expanded") && !panel.hidden) {
      const available = room();
      const two = crowded(available);
      shell.toggleAttribute("data-two-rows", two);
      const menuOffered = !q(dock, '[data-desktop="menu"]').hidden;
      const spills = (): boolean => two ? actions.offsetWidth > available : dock.offsetWidth + actionsWidth(actions) > available;
      if (menuOffered && !discard.hidden && spills()) discard.setAttribute("data-in-menu", "");
      if (two ? dock.offsetWidth > available : spills()) {
        mode.setAttribute("data-compact", "");
        label.title = label.textContent ?? "";
      }
    } else shell.removeAttribute("data-two-rows");
    if (before !== discard.hasAttribute("data-in-menu")) changed();
    reach();
  }

  function reach(): void {
    const scrolls = panel.hasAttribute("data-expanded") && notes.scrollHeight > notes.clientHeight;
    if (scrolls) { if (notes.getAttribute("tabindex") !== "0") notes.tabIndex = 0; }
    else if (notes.hasAttribute("tabindex") && document.activeElement !== notes) notes.removeAttribute("tabindex");
  }

  const resized = new ResizeObserver(fit);
  resized.observe(shell);
  resized.observe(notes);
  new MutationObserver(reach).observe(notes, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden"] });
  notes.addEventListener("blur", reach);
  document.fonts?.addEventListener?.("loadingdone", fit);
  return fit;
}
