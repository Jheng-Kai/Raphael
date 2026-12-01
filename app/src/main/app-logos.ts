const logos = new Map<string, string>();
const key = (name: string): string => name.trim().toLowerCase();

export function rememberAppLogos(apps: Iterable<{ name: string; logo?: string }>): void {
  for (const app of apps) if (app.name && app.logo) logos.set(key(app.name), app.logo);
}

export const appLogo = (name: string): string | undefined => logos.get(key(name));
