const controls = 'button, input:not([type="hidden"]), textarea, select, a[href], summary, [tabindex], [contenteditable=""], [contenteditable="true"]';

export function dialogStops(root: HTMLElement, includeRoot = false): HTMLElement[] {
  const candidates = [...root.querySelectorAll<HTMLElement>(controls)];
  if (includeRoot && root.matches(controls)) candidates.unshift(root);
  return candidates.filter(control =>
    !control.matches(":disabled, [type=hidden]") && !control.closest("[hidden], [inert]") &&
    (!control.hasAttribute("tabindex") || control.tabIndex >= 0) && control.checkVisibility({ visibilityProperty: true }));
}

export function trapDialogTab(event: KeyboardEvent, root: HTMLElement): void {
  const stops = dialogStops(root);
  const first = stops[0], last = stops[stops.length - 1];
  const active = root.ownerDocument.activeElement;
  if (first && active !== root && root.contains(active) && active !== (event.shiftKey ? first : last)) return;
  event.preventDefault();
  if (!first && !root.hasAttribute("tabindex")) root.tabIndex = -1;
  ((event.shiftKey ? last : first) ?? root).focus();
}

export function nameSettingsDialog(frame: HTMLElement, body: HTMLElement): void {
  const title = body.querySelector<HTMLElement>(".cs-app > h2.big, .cs-connected > h2.big, #svc-dlg-title") ?? body.querySelector<HTMLElement>("#set-title");
  if (!title) return;
  if (!title.id) title.id = "cs-page-title";
  frame.setAttribute("aria-labelledby", title.id);
}
