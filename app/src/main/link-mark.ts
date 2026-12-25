import { appKey, connectedLogo, connectedLogoVersion } from "./app-logos";
import { SERVICE_ICONS, brandStyle, hasLogo, serviceIconOf, serviceIconSVG, serviceLogoHTML, type ServiceIconId } from "./service-icons";
import { esc, ico } from "./ui";

const PATH_APPS: readonly (readonly [host: string, path: string, ...names: string[]])[] = [
  ["docs.google.com", "/document", "Google Docs"],
  ["docs.google.com", "/spreadsheets", "Google Sheets"],
  ["docs.google.com", "/presentation", "Google Slides"],
  ["docs.google.com", "/forms", "Google Forms"],
  ["drive.google.com", "", "Google Drive"],
  ["calendar.google.com", "", "Google Calendar"],
  ["mail.google.com", "", "Gmail"],
  ["meet.google.com", "", "Google Meet"],
  ["search.brave.com", "", "Brave Search"],
  ["*.atlassian.net", "/wiki", "Confluence"],
  ["*.atlassian.net", "", "Jira"],
  ["teams.microsoft.com", "", "Microsoft Teams"],
  ["outlook.office.com", "", "Outlook"],
  ["outlook.live.com", "", "Outlook"],
  ["*.sharepoint.com", "", "OneDrive", "one_drive"],
  ["onedrive.live.com", "", "OneDrive", "one_drive"],
  ["x.com", "", "X/Twitter", "Twitter"],
  ["twitter.com", "", "X/Twitter", "Twitter"],
  ["youtu.be", "", "YouTube"],
];

const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "edu", "ac"]);

export function mainName(host: string): string {
  const labels = host.split(".");
  if (labels.length < 2) return labels[0]!;
  const end = labels.length - 1, deeper = end > 1 && labels[end]!.length === 2 && SECOND_LEVEL.has(labels[end - 1]!);
  return labels[deeper ? end - 2 : end - 1]!;
}

export type LinkService = { icon: ServiceIconId } | { app: string } | null;

export function linkService(url: string): LinkService {
  const parsed = new URL(url), host = parsed.hostname.replace(/^www\./, "");
  const row = PATH_APPS.find(([wanted, path]) => (wanted.startsWith("*.") ? host.endsWith(wanted.slice(1)) : host === wanted) &&
    (!path || parsed.pathname === path || parsed.pathname.startsWith(`${path}/`)));
  const main = mainName(host), names = row ? row.slice(2) : [main];
  const own = serviceIconOf({ name: row ? names[0]! : appKey(main) });
  if (own) return { icon: own };
  const app = names.find(name => connectedLogo(name));
  if (app) return { app };
  const fallback = row ? serviceIconOf({ name: appKey(main) }) : null;
  return fallback ? { icon: fallback } : null;
}

const markKey = (service: LinkService): string => !service ? "link" : "icon" in service ? service.icon : `app:${appKey(service.app)}:${connectedLogoVersion()}`;

export function linkMarkHTML(url: string): string {
  const service = linkService(url);
  const mark = (cls: string, body: string, style = ""): string => `<span class="link-mark${cls}" data-mark="${esc(markKey(service))}" aria-hidden="true"${style}>${body}</span>`;
  if (service && "app" in service) return mark(" logo-art", `<img class="logo" src="${esc(connectedLogo(service.app)!)}" alt="" referrerpolicy="no-referrer" draggable="false">`);
  const icon = service?.icon;
  if (icon && hasLogo(icon)) return mark(" logo-art", serviceLogoHTML(icon));
  if (icon && icon in SERVICE_ICONS) return mark(" logo-mono", serviceIconSVG(icon as keyof typeof SERVICE_ICONS), brandStyle(icon as keyof typeof SERVICE_ICONS));
  return mark("", ico("link"));
}

export function paintLinkMarks(scope: Element): void {
  for (const link of scope.querySelectorAll<HTMLElement>("a.link-chip[data-link-url]")) {
    const mark = link.querySelector<HTMLElement>(":scope > .link-mark"), url = link.dataset.linkUrl;
    if (mark && url && mark.dataset.mark !== markKey(linkService(url))) mark.outerHTML = linkMarkHTML(url);
  }
}
