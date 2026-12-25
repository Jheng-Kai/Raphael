import { markLogo, ownImage } from "./service-mark";
import { pluginLogoURL } from "./plugins-data";

const logos = new Map<string, string>();
const key = (name: string): string => name.trim().toLowerCase();

const connected = new Map<string, string>();
const listeners = new Set<() => void>();
let version = 0;

export const appKey = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export function rememberAppLogos(apps: Iterable<{ id?: string; name: string; logo?: string; icon_image?: string; connected?: boolean }>): void {
  let changed = false;
  for (const app of apps) {
    if (!app.name) continue;
    const logo = markLogo(app);
    if (logo) logos.set(key(app.name), logo);
    else if (ownImage(logos.get(key(app.name)))) logos.delete(key(app.name));
    const picture = app.connected === false ? null : ownImage(logo) ?? pluginLogoURL(logo);
    for (const name of new Set([app.name, (app.id ?? "").replace(/^composio:/, "")].map(appKey))) {
      if (!name || (connected.get(name) ?? null) === picture) continue;
      if (picture) connected.set(name, picture); else connected.delete(name);
      changed = true;
    }
  }
  if (!changed) return;
  version++;
  for (const listener of listeners) listener();
}

export const appLogo = (name: string): string | undefined => logos.get(key(name));
export const connectedLogo = (name: string): string | undefined => connected.get(appKey(name));
export const connectedLogoVersion = (): number => version;

export function onConnectedLogos(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
