import { markLogo, ownImage } from "./service-mark";

const logos = new Map<string, string>();
const key = (name: string): string => name.trim().toLowerCase();

export function rememberAppLogos(apps: Iterable<{ name: string; logo?: string; icon_image?: string }>): void {
  for (const app of apps) {
    if (!app.name) continue;
    const logo = markLogo(app);
    if (logo) logos.set(key(app.name), logo);
    else if (ownImage(logos.get(key(app.name)))) logos.delete(key(app.name));
  }
}

export const appLogo = (name: string): string | undefined => logos.get(key(name));
