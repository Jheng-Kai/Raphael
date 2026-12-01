export const navItemHTML = (id: string, name: string, lead: string): string =>
  `<button type="button" class="nav" data-go="${id}" aria-current="false">${lead}<span class="nav-t">${name}</span></button>`;

export function labelNavItem(nav: ParentNode, id: string, name: string): void {
  nav.querySelector<HTMLElement>(`[data-go="${id}"]:not([data-pane]) .nav-t`)!.textContent = name;
}
