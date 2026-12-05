const logos = new Map<string, string>();
const key = (name: string): string => name.trim().toLowerCase();

export function rememberAppLogos(apps: Iterable<{ name: string; logo?: string; icon_image?: string }>): void {
  for (const app of apps) {
    const logo = app.icon_image ?? app.logo;
    if (app.name && logo) logos.set(key(app.name), logo);
  }
}

export const appLogo = (name: string): string | undefined => logos.get(key(name));
