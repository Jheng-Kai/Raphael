import { typingNow } from "./message-tooltip";

const FIRST_MS = 150, WARM_MS = 300, GAP = 8;
const FACES = ".mb-row, .rz-entry, .sidebar-account";
const MODIFIERS = ["Alt", "Control", "Meta", "Shift"];

const textWidth = (part: HTMLElement): number => {
  const text = document.createRange();
  text.selectNodeContents(part);
  return text.getBoundingClientRect().width;
};

export function railCard(nav: HTMLElement): () => void {
  const root = document.documentElement;
  const card = document.createElement("div");
  card.className = "message-tooltip rail-card";
  card.id = "rail-card";
  card.setAttribute("role", "tooltip");
  card.innerHTML = '<b aria-hidden="true"></b><i></i><span></span>';
  card.hidden = true;
  nav.append(card);
  const [name, action, line] = [...card.children] as [HTMLElement, HTMLElement, HTMLElement];
  let row: HTMLElement | null = null, over: HTMLElement | null = null, spent = false;
  let opening: ReturnType<typeof setTimeout> | undefined, warm: ReturnType<typeof setTimeout> | undefined;

  const rowOf = (event: Event): HTMLElement | null => (event.target as Element).closest<HTMLElement>(FACES);
  const heldByKeys = (): boolean => root.hasAttribute("data-keys") && row !== null && row === document.activeElement;
  const cool = (): void => { clearTimeout(warm); warm = undefined; };

  const hide = (): void => {
    clearTimeout(opening);
    observer.disconnect();
    row?.removeAttribute("aria-describedby");
    row = null;
    if (card.hidden) return;
    card.hidden = true;
    cool();
    warm = setTimeout(cool, WARM_MS);
  };
  const putAway = (): void => { spent = true; hide(); };

  const draw = (): void => {
    if (!row?.isConnected) { hide(); return; }
    const own = row.querySelector<HTMLElement>(".mb-row-p");
    const waits = row.querySelector(':scope > [data-light="waiting"]');
    name.textContent = row.querySelector("b")?.textContent ?? row.getAttribute("aria-label");
    action.textContent = waits ? "" : row.querySelector<HTMLElement>(":scope > [data-presence-member]")?.dataset.tooltip ?? "";
    line.textContent = own?.textContent ?? row.dataset.line ?? "";
    const repeated = !!own || row.matches(".rz-entry") && waits?.getAttribute("aria-label") === line.textContent;
    line.setAttribute("aria-hidden", String(repeated));
    const described = action.textContent || !repeated && line.textContent ? card.id : null;
    if (!described) row.removeAttribute("aria-describedby");
    else if (row.getAttribute("aria-describedby") !== described) row.setAttribute("aria-describedby", described);
    card.style.width = "";
    card.style.width = `${Math.ceil(Math.max(...[name, action, line].map(textWidth)))}px`;
    const face = row.getBoundingClientRect(), size = card.getBoundingClientRect();
    card.style.left = `${nav.getBoundingClientRect().right + GAP}px`;
    card.style.top = `${Math.max(GAP, Math.min(innerHeight - size.height - GAP, face.top + (face.height - size.height) / 2))}px`;
  };
  const observer = new MutationObserver(draw);

  const show = (): void => {
    observer.observe(row!.closest(".sidebar-conversations") ?? row!, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ["aria-describedby", "aria-label", "data-line", "data-light", "data-tooltip"] });
    card.hidden = false;
    draw();
  };
  const aim = (next: HTMLElement | null, now = false): void => {
    if (next === row) return;
    hide();
    if (!next || !root.hasAttribute("data-sidebar-collapsed") || document.getElementById("app-popover")) return;
    row = next;
    if (now || warm) show(); else opening = setTimeout(show, FIRST_MS);
  };
  const point = (event: Event): void => {
    if (typingNow()) return;
    const next = rowOf(event);
    if (next !== over) { over = next; spent = false; }
    if (!spent) aim(next);
  };

  nav.addEventListener("pointerover", event => { if (!heldByKeys()) point(event); });
  nav.addEventListener("pointermove", event => { if (event.movementX || event.movementY) point(event); });
  nav.addEventListener("pointerleave", () => { over = null; if (!heldByKeys()) hide(); });
  nav.addEventListener("focusin", event => { if (root.hasAttribute("data-keys")) aim(rowOf(event), true); });
  nav.addEventListener("focusout", event => { if (rowOf(event) === row) hide(); });
  nav.addEventListener("scroll", () => {
    const held = heldByKeys() ? row : null;
    hide(); cool(); aim(held);
  }, true);
  nav.addEventListener("dragstart", putAway);
  document.addEventListener("pointerdown", putAway, true);
  document.addEventListener("keydown", event => { if (!MODIFIERS.includes(event.key)) putAway(); }, true);
  for (const type of ["blur", "resize"]) window.addEventListener(type, hide);
  return hide;
}
