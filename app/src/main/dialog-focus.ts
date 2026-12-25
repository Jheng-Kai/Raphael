const controls = 'button, input:not([type="hidden"]), textarea, select, a[href], summary, [tabindex], [contenteditable=""], [contenteditable="true"]';

export function dialogStops(root: HTMLElement, includeRoot = false): HTMLElement[] {
  const candidates = [...root.querySelectorAll<HTMLElement>(controls)];
  if (includeRoot && root.matches(controls)) candidates.unshift(root);
  return candidates.filter(control =>
    !control.matches(":disabled, [type=hidden]") && !control.closest("[hidden], [inert]") &&
    (!control.hasAttribute("tabindex") || control.tabIndex >= 0) && control.checkVisibility({ visibilityProperty: true }));
}

export function nameSettingsDialog(frame: HTMLElement, body: HTMLElement): void {
  const title = body.querySelector<HTMLElement>(".cs-app > h2.big, .cs-connected > h2.big, #svc-dlg-title") ?? body.querySelector<HTMLElement>("#set-title");
  if (!title) return;
  if (!title.id) title.id = "cs-page-title";
  frame.setAttribute("aria-labelledby", title.id);
}
