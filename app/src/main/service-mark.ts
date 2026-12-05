import { ICON } from "./icon-set";
import { pluginLogoURL } from "./plugins-data";
import { SERVICE_ICONS, brandStyle, hasLogo, serviceIconOf, serviceIconSVG, serviceLogoHTML, type ServiceIconId } from "./service-icons";
import { esc } from "./ui";

export const isIcon = (id: string | null | undefined): id is ServiceIconId => !!id && (id in SERVICE_ICONS || hasLogo(id as ServiceIconId));

export const genericGlyph = (): string => `<svg class="logo logo-generic" viewBox="0 0 24 24" aria-hidden="true">${ICON.app}</svg>`;
export const genericMark = (size: "md" | "xl"): string => `<span class="mono ${size}" aria-hidden="true">${genericGlyph()}</span>`;

export function iconHTML(_name: string, icon: ServiceIconId | null, size: "md" | "xl"): string {
  if (icon && hasLogo(icon)) return `<span class="mono ${size} logo-art">${serviceLogoHTML(icon)}</span>`;
  return icon && icon in SERVICE_ICONS
    ? `<span class="mono ${size} logo-mono"${brandStyle(icon)}>${serviceIconSVG(icon)}</span>`
    : genericMark(size);
}

export function entryIcon(entry: { name: string; icon?: string | null; logo?: string }, size: "md" | "xl"): string {
  return entryMark(entry, size) ?? iconHTML(entry.name, null, size);
}

type MarkEntry = { name: string; icon?: string | null; logo?: string };

const markIcon = (entry: MarkEntry): ServiceIconId | null => (isIcon(entry.icon) ? entry.icon : serviceIconOf({ name: entry.name }));

export function pillMarks(connected: readonly MarkEntry[], starters: readonly MarkEntry[], limit = 3): { key: string; html: string }[] {
  const drawn: { key: string; html: string }[] = [], icons = new Set<string>();
  for (const entry of connected) {
    const html = entryMark(entry, "md");
    if (!html) continue;
    const icon = markIcon(entry);
    drawn.push({ key: icon ?? entry.name.trim().toLowerCase(), html });
    if (icon) icons.add(icon);
  }
  const marks = drawn.slice(0, limit);
  for (const starter of starters) {
    if (marks.length >= limit) break;
    const icon = markIcon(starter), html = entryMark(starter, "md");
    if (icon && html && !icons.has(icon)) { marks.push({ key: icon, html }); icons.add(icon); }
  }
  return marks;
}

const OWN_IMAGE = /^data:image\/(?:png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;
export const ownImage = (value: string | undefined): string | null => (value && OWN_IMAGE.test(value) ? value : null);
export const markLogo = (entry: { icon_image?: string; logo?: string }): string | undefined => ownImage(entry.icon_image) ?? entry.logo;

export function entryMark(entry: MarkEntry, size: "md" | "xl"): string | null {
  const own = ownImage(entry.logo);
  if (own) return `<span class="mono ${size} logo-art"><img class="logo" src="${esc(own)}" alt=""></span>`;
  const known = markIcon(entry);
  if (known) return iconHTML(entry.name, known, size);
  const logo = pluginLogoURL(entry.logo);
  return logo ? `<span class="mono ${size} logo-art"><img class="logo" src="${esc(logo)}" alt="" referrerpolicy="no-referrer" loading="lazy"></span>` : null;
}
