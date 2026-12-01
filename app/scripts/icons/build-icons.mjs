// Writes src/main/icon-set.ts from the pinned lucide-static devDependency: the app's line icons are Lucide's (ISC; some
// from Feather, MIT; both notices in app/scripts/release-licenses/lucide-static-1.61.0-LICENSE.txt). The app ships the
// generated module, never the package. Run `node scripts/icons/build-icons.mjs` after changing the map or the version.
import { readFileSync, writeFileSync } from "node:fs";

/** The app's icon names and the Lucide icon each one draws. */
const MAP = {
  menu: "menu", sidebar: "panel-left", person: "user", crown: "crown", reply: "reply", pin: "pin", eyeOff: "eye-off",
  clock: "clock", book: "book", down: "chevron-down", up: "chevron-up", plus: "plus", copy: "copy",
  trash: "trash-2", search: "search", x: "x", gear: "settings", mic: "mic", wallet: "wallet", sparkle: "sparkle",
  info: "info", lock: "lock", left: "chevron-left", right: "chevron-right", refresh: "refresh-cw", link: "link",
  chat: "message-square", globe: "globe", monitor: "monitor", arrowLeft: "arrow-left", arrowRight: "arrow-right", arrowUp: "arrow-up", rotateClockwise: "rotate-cw", expand: "maximize", open: "maximize-2", shrink: "minimize-2",
  eye: "eye", shield: "shield", star: "star", grid: "layout-grid", check: "check", sliders: "sliders-horizontal",
  keyboard: "keyboard", cloud: "cloud", send: "arrow-up", stop: "square", bot: "bot", pencil: "pencil", share: "share", steps: "list",
  plug: "plug", bell: "bell", calendar: "calendar", news: "newspaper", folder: "folder", memory: "brain", attach: "paperclip",
  voice: "audio-lines", database: "database", smile: "smile", smilePlus: "smile-plus", play: "play", pause: "pause",
  external: "external-link", minus: "minus", image: "image", file: "file", download: "download", more: "ellipsis",
  repeat: "repeat", mail: "mail", swap: "arrow-left-right", report: "file-chart-column", pinOff: "pin-off", store: "store",
  fileDown: "file-down", fileArchive: "file-archive", fileText: "file-text", gauge: "gauge", gridPlus: "grid-2x2-plus",
  alert: "circle-alert", success: "circle-check", volume: "volume-2", volumeOff: "volume-x",
  app: "blocks", slash: "square-slash",
  hand: "hand", scroll: "scroll-text", zap: "zap", warning: "triangle-alert", unplug: "unplug", compass: "compass",
  // The composer's formats (composer-rich-toolbar.ts).
  bold: "bold", italic: "italic", underline: "underline", strike: "strikethrough", codeInline: "code-xml", highlight: "highlighter", unlink: "unlink",
  heading1: "heading-1", heading2: "heading-2", heading3: "heading-3", bullets: "list", numbers: "list-ordered", tasks: "list-todo", quote: "quote",
  codeBlock: "square-code", equation: "sigma", paragraph: "pilcrow", table: "table",
};
/** Drawings of the app's own, in Lucide's stroke and grid, kept here so a rebuild never drops them. */
const OWN = {
  gitBranch: '<path d="M6 3v12m0-1c0-4 12-1 12-7"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="4" r="3"/>',
};

const root = new URL("../../", import.meta.url);
const version = JSON.parse(readFileSync(new URL("node_modules/lucide-static/package.json", root), "utf8")).version;
const entries = Object.entries(MAP).map(([name, lucide]) => {
  const svg = readFileSync(new URL(`node_modules/lucide-static/icons/${lucide}.svg`, root), "utf8");
  const inner = svg.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>[\s\S]*$/, "").replace(/\s*\n\s*/g, "").replace(/\s+\/>/g, "/>").trim();
  if (!inner || /<(?!\/?(?:path|circle|rect|line|polyline|polygon|ellipse)\b)/.test(inner)) throw new Error(`${lucide}: unexpected markup`);
  return `  ${/^[a-z][A-Za-z]*$/.test(name) ? name : JSON.stringify(name)}: ${JSON.stringify(inner)},`;
}).concat(Object.entries(OWN).map(([name, inner]) => `  ${name}: ${JSON.stringify(inner)},`));
writeFileSync(new URL("src/main/icon-set.ts", root), `// Adapted from Lucide (ISC); see app/scripts/release-licenses.
export const ICON = {
${entries.join("\n")}
} as const;
`);
console.log(`icon-set.ts: ${entries.length} icons from lucide-static ${version}`);
