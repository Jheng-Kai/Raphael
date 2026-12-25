import { typingNow } from "./message-tooltip";
import { claimTip, releaseTip } from "./ui";
import { lightName, type Light } from "./sidebar-light";

const FIRST_MS = 150, WARM_MS = 300, INSET = 8;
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
  let row: HTMLElement | null = null, over: HTMLElement | null = null, spent = false, keyboard = false;
  let opening: ReturnType<typeof setTimeout> | undefined, warm: ReturnType<typeof setTimeout> | undefined;

  const rowOf = (event: Event): HTMLElement | null => (event.target as Element).closest<HTMLElement>(FACES);
  const releaseKeyboard = (event: PointerEvent): void => {
    if (!event.movementX && !event.movementY) return;
    if (event.target instanceof Node && row?.contains(event.target)) { over = row; spent = true; }
    hide();
  };
  const cool = (): void => { clearTimeout(warm); warm = undefined; };

  const conceal = (): void => {
    if (row?.getAttribute("aria-describedby") === card.id) row.removeAttribute("aria-describedby");
    card.hidden = true;
    card.style.removeProperty("--rail-words");
  };
  const hide = (): void => {
    if (keyboard) window.removeEventListener("pointermove", releaseKeyboard, true);
    keyboard = false;
    observer.disconnect();
    releaseTip(hide);
    clearTimeout(opening);
    const shown = !card.hidden;
    if (shown) conceal();
    row = null;
    if (!shown) return;
    cool();
    warm = setTimeout(cool, WARM_MS);
  };
  const putAway = (): void => { spent = true; hide(); };

  const describe = (): void => {
    if (!row) return;
    const extra = card.getAttribute("aria-label") || action.textContent || line.getAttribute("aria-hidden") === "false" && line.textContent;
    if (extra && row.getAttribute("aria-describedby") !== card.id) row.setAttribute("aria-describedby", card.id);
    if (!extra && row.getAttribute("aria-describedby") === card.id) row.removeAttribute("aria-describedby");
  };

  const draw = (moved = false): void => {
    if (!row?.isConnected || !nav.contains(row) || row.closest('[hidden], [inert], .mb-sec[data-open="false"]')) { hide(); return; }
    const own = row.querySelector<HTMLElement>(".mb-row-p");
    const light = row.querySelector<HTMLElement>(":scope > [data-light]")?.dataset.light as Light | undefined;
    const title = row.querySelector("b")?.textContent ?? row.dataset.name ?? row.getAttribute("aria-label") ?? "";
    const activity = row.querySelector<HTMLElement>(":scope > [data-presence-member]")?.dataset.tooltip ?? "";
    const state = light === "waiting" || (light && activity === lightName(light)) ? "" : activity;
    const words = own?.textContent ?? row.dataset.line ?? "";
    const question = row.dataset.question;
    const repeated = !!own || question !== undefined;
    if (question) {
      if (card.getAttribute("aria-label") !== question) card.setAttribute("aria-label", question);
    } else card.removeAttribute("aria-label");
    const measure = card.hidden || line.textContent !== words;
    const place = moved || measure || name.textContent !== title || action.textContent !== state;
    if (name.textContent !== title) name.textContent = title;
    if (action.textContent !== state) action.textContent = state;
    if (line.textContent !== words) line.textContent = words;
    if (line.getAttribute("aria-hidden") !== String(repeated)) line.setAttribute("aria-hidden", String(repeated));
    if (!place) { describe(); return; }
    if (card.hidden) card.hidden = false;
    else if (measure) card.style.removeProperty("--rail-words");
    const face = row.querySelector(":scope > :is(.av, .room-avatar, .owner-face)")?.getBoundingClientRect();
    const scroll = row.closest(".mb-scroll")?.getBoundingClientRect();
    if (!face?.height || !face.width || face.top >= Math.min(innerHeight, scroll?.bottom ?? innerHeight) ||
        face.bottom <= Math.max(0, scroll?.top ?? 0) || face.left >= Math.min(innerWidth, scroll?.right ?? innerWidth) ||
        face.right <= Math.max(0, scroll?.left ?? 0)) {
      if (keyboard) conceal();
      else hide();
      return;
    }
    const height = Math.min(card.getBoundingClientRect().height, innerHeight - 2 * INSET);
    const top = Math.max(INSET, Math.min(innerHeight - height - INSET, face.top + (face.height - height) / 2));
    const width = measure ? words && `${Math.ceil(textWidth(line))}px` : card.style.getPropertyValue("--rail-words");
    card.style.cssText = `top: ${top}px;` + (width ? ` --rail-words: ${width};` : "");
    describe();
  };
  const observer = new MutationObserver(changes => {
    if (!row?.isConnected) { hide(); return; }
    const current = row;
    const before = (node: Node): boolean => node.contains(current) ||
      !!(node.compareDocumentPosition(current) & Node.DOCUMENT_POSITION_FOLLOWING);
    const moved = changes.some(({ target, type, attributeName, nextSibling, addedNodes }) => {
      if (!(target instanceof Element) || card.contains(target) || target.closest(".mb-ghead")) return false;
      if (type === "childList") {
        if (target === current) return true;
        if (target.closest(FACES)) return false;
        if (!target.contains(current)) return before(target);
        return [...addedNodes].some(before) || !!nextSibling && before(nextSibling);
      }
      return (attributeName === "data-open" || attributeName === "hidden" || attributeName === "inert") && before(target);
    });
    const changed = changes.some(({ target, attributeName, oldValue }) => {
      if (!row!.contains(target)) return false;
      if (!attributeName) return true;
      return attributeName !== "aria-describedby" && (target as Element).getAttribute(attributeName) !== oldValue;
    });
    if (moved || changed) draw(moved);
    else if (changes.some(change => change.attributeName === "aria-describedby") && !card.hidden && !row.hasAttribute("aria-describedby")) describe();
  });

  const show = (): void => {
    draw();
    if (!row) return;
    observer.observe(nav, { subtree: true, childList: true, characterData: true, attributeOldValue: true,
      attributeFilter: ["aria-describedby", "aria-label", "data-line", "data-question", "data-light", "data-name", "data-tooltip", "hidden", "inert", "data-open"] });
  };
  const aim = (next: HTMLElement | null, via: "pointer" | "keyboard" | "scroll" = "pointer"): void => {
    if (next === row && via === "pointer") return;
    hide();
    if (!next || !root.hasAttribute("data-sidebar-collapsed") || !claimTip(hide)) return;
    row = next;
    keyboard = via !== "pointer";
    if (keyboard) window.addEventListener("pointermove", releaseKeyboard, true);
    if (via === "keyboard" || warm) show(); else opening = setTimeout(show, FIRST_MS);
  };
  const point = (event: PointerEvent): void => {
    if (event.pointerType === "touch" || event.buttons || typingNow()) return;
    const next = rowOf(event);
    if (next !== over) { over = next; spent = false; }
    if (!spent) aim(next);
  };

  nav.addEventListener("pointerover", event => { if (!keyboard) point(event); });
  nav.addEventListener("pointermove", event => { if (event.movementX || event.movementY) point(event); });
  nav.addEventListener("pointerleave", () => { over = null; if (!keyboard) hide(); });
  nav.addEventListener("focusin", event => { if (root.hasAttribute("data-keys")) aim(rowOf(event), "keyboard"); });
  nav.addEventListener("focusout", event => { if (rowOf(event) === row) hide(); });
  nav.addEventListener("scroll", () => {
    const held = keyboard ? row : null;
    hide(); cool();
    if (held) aim(held, "scroll");
  }, true);
  nav.addEventListener("dragstart", putAway, true);
  document.addEventListener("pointerdown", putAway, true);
  document.addEventListener("keydown", event => { if (!MODIFIERS.includes(event.key)) putAway(); }, true);
  for (const type of ["blur", "resize"]) window.addEventListener(type, hide);
  return hide;
}
