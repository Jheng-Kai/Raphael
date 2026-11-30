// Report every theme token and WCAG contrast from the actual CSS, without dependencies.
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/main/styles.css", import.meta.url), "utf8");
const overlayCss = readFileSync(new URL("../src/overlay/overlay.css", import.meta.url), "utf8");
const tokens = (block) => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, key, value]) => [key, value.trim()]));
const light = tokens(css.match(/:root\s*\{([\s\S]*?)\n\}/)[1]);
const dark = { ...light, ...tokens(css.match(/:root\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)[1]) };
// A token may point at another (`--menu: var(--float)`): the contrast of a surface is that of the colour it ends at.
for (const palette of [light, dark]) for (const [key, value] of Object.entries(palette)) {
  const alias = value.match(/^var\(--([\w-]+)\)$/);
  if (alias && palette[alias[1]]) palette[key] = palette[alias[1]];
}
const luminance = (hex) => {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`Unsupported contrast color: ${hex}`);
  const values = hex.slice(1).match(/../g).map((x) => parseInt(x, 16) / 255)
    .map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722;
};
const lightness = (hex) => {
  const y = luminance(hex);
  return y <= 216 / 24389 ? y * 24389 / 27 : 116 * Math.cbrt(y) - 16;
};
const ratio = (a, b) => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  const result = (high + 0.05) / (low + 0.05);
  if (!Number.isFinite(result)) throw new Error(`Invalid contrast pair: ${a}, ${b}`);
  return result;
};
const surfaces = ["side", "content", "panel", "surface-2", "menu", "btn", "key", "hover", "pressed", "selected", "accent-soft", "float", "dialog", "float-ctl", "float-ctl-hover", "float-hover", "float-pressed"];
const report = {};
for (const [theme, palette] of Object.entries({ light, dark })) {
  const contrast = {};
  for (const [label, token] of Object.entries({ body: "text", secondary: "text-2", muted: "text-3", links: "accent-text" })) {
    const measured = surfaces.map((surface) => ({ surface, ratio: ratio(palette[token], palette[surface]) }));
    const worst = measured.reduce((a, b) => a.ratio < b.ratio ? a : b);
    contrast[label] = { foreground: palette[token], onPage: +ratio(palette[token], palette.content).toFixed(2), onPanel: +ratio(palette[token], palette.panel).toFixed(2), minimum: +worst.ratio.toFixed(2), worstSurface: worst.surface };
    if (worst.ratio < 4.5) process.exitCode = 1;
  }
  const chatSurfaces = { owner: ["bubble", "on-bubble"], reply: ["reply-surface", "text"] };
  contrast.chatSurfaces = Object.fromEntries(Object.entries(chatSurfaces).map(([name, [surface, ink]]) => {
    const delta = lightness(palette[surface]) - lightness(palette.content);
    const words = ratio(palette[ink], palette[surface]);
    if (words < 4.5 || (theme === "dark" ? delta < 8 : delta >= 0)) process.exitCode = 1;
    return [name, { deltaL: +delta.toFixed(2), words: +words.toFixed(2) }];
  }));
  const fills = ["accent", "accent-hover", "accent-pressed"];
  const minimum = Math.min(...fills.map((fill) => ratio(palette["on-accent"], palette[fill])));
  contrast["on-accent"] = { foreground: palette["on-accent"], fill: palette.accent, ratio: +ratio(palette["on-accent"], palette.accent).toFixed(2), minimum: +minimum.toFixed(2) };
  if (minimum < 4.5) process.exitCode = 1;
  contrast.captionClose = +ratio(palette["on-close"], palette.close).toFixed(2);
  if (contrast.captionClose < 4.5) process.exitCode = 1;
  // The window's buttons over an open page (R-PAGE-17): the dark ink on a white page and the light ink on a black one (a page's tone is light above a
  // luminance of 0.179, where the two inks read the same, so these are the ends of what they are drawn on).
  contrast.captionInk = { onLight: +ratio(palette["caption-ink-on-light"], "#ffffff").toFixed(2), onDark: +ratio(palette["caption-ink-on-dark"], "#0a0a0a").toFixed(2) };
  if (Math.min(contrast.captionInk.onLight, contrast.captionInk.onDark) < 4.5) process.exitCode = 1;
  // High-impact confirmations use white words on the shared solid red.
  contrast.deleteButton = { words: +ratio(palette["on-close"], palette.close).toFixed(2), onPanel: +ratio(palette.close, palette.panel).toFixed(2), onFloat: +ratio(palette.close, palette.float).toFixed(2), onDialog: +ratio(palette.close, palette.dialog).toFixed(2) };
  if (contrast.deleteButton.words < 4.5 || contrast.deleteButton.onPanel < 3 || contrast.deleteButton.onFloat < 3 || contrast.deleteButton.onDialog < 3) process.exitCode = 1;
  contrast.destructive = Object.fromEntries(["panel", "btn", "menu", "float", "dialog", "float-ctl", "danger-hover", "danger-pressed"].map(surface => [surface, +ratio(palette.err, palette[surface]).toFixed(2)]));
  if (Object.values(contrast.destructive).some(value => value < 4.5)) process.exitCode = 1;
  for (const token of ["hover", "pressed", "hover-edge", "scroll-hover", "float", "dialog", "float-edge", "float-ctl", "float-ctl-hover", "float-hover", "float-pressed"]) {
    const channels = palette[token].slice(1).match(/../g).map(value => parseInt(value, 16));
    if (Math.max(...channels) - Math.min(...channels) > 12) throw new Error(`Non-neutral interaction token: ${theme}/${token}`);
  }
  // The three layers of a dialog rise in lightness in both themes: the window under the scrim, then the dialog, then the cards on it.
  const alpha = Number(palette.scrim.match(/rgba\(0, 0, 0, ([\d.]+)\)/)[1]);
  const dim = (hex) => "#" + hex.slice(1).match(/../g).map((x) => Math.round(parseInt(x, 16) * (1 - alpha)).toString(16).padStart(2, "0")).join("");
  contrast.layers = { outside: dim(palette.content), dialog: palette.dialog, card: palette.float };
  if (!(luminance(contrast.layers.outside) < luminance(palette.dialog) && luminance(palette.dialog) < luminance(palette.float))) process.exitCode = 1;
  contrast.chosenChip = +ratio(palette["float-on-sel"], palette["float-sel"]).toFixed(2);
  if (contrast.chosenChip < 4.5) process.exitCode = 1;
  // The status colours are read on a floating surface and on the control standing on it (a connected app's 「已連結」, an error under a field in a dialog).
  contrast.status = Object.fromEntries(["ok", "warn", "err"].map(name => [name, Object.fromEntries(["float", "dialog", "float-ctl"].map(surface => [surface, +ratio(palette[name], palette[surface]).toFixed(2)]))]));
  if (Object.values(contrast.status).some(on => Object.values(on).some(value => value < 4.5))) process.exitCode = 1;
  // The lights of a sidebar row (sidebar-light.ts) are read on every surface a row stands on, selected, hovered and pressed too.
  contrast.sidebarLights = Object.fromEntries(["wait", "err", "ok", "text"].map(name => [name, Math.min(...["side", "content", "panel", "hover", "pressed", "selected"].map(surface => +ratio(palette[name], palette[surface]).toFixed(2)))]));
  if (Object.values(contrast.sidebarLights).some(value => value < 3)) process.exitCode = 1;
  // The update pill's outline and icon must read against the sidebar and its hover fill.
  contrast.sidebarUpdate = Object.fromEntries(["side", "hover"].map(surface => {
    const measured = ratio(palette["raphael-icon"], palette[surface]);
    if (measured < 3) process.exitCode = 1;
    return [surface, +measured.toFixed(2)];
  }));
  contrast.sendIcon = Object.fromEntries(["panel", "hover", "pressed"].map(surface => [surface, +ratio(palette["accent-icon"], palette[surface]).toFixed(2)]));
  if (Object.values(contrast.sendIcon).some(value => value < 3)) process.exitCode = 1;
  contrast.computerActive = Object.fromEntries(["side", "content", "hover", "pressed"].map(surface => [surface, +ratio(palette["computer-active"], palette[surface]).toFixed(2)]));
  if (Object.values(contrast.computerActive).some(value => value < 3)) process.exitCode = 1;
  // A report's eight chart colours (report-chart.ts) on the page, validated as a set for colour-blind readers when chosen. On
  // the dark page each clears 3:1; on the light one three do not (aqua, yellow, pink), so a chart names its series in
  // words: a legend, written values and the box under the pointer.
  const charts = Array.from({ length: 8 }, (_, index) => palette[`chart-${index + 1}`]);
  contrast.charts = Object.fromEntries(charts.map((colour, index) => [`chart-${index + 1}`, +ratio(colour, palette.content).toFixed(2)]));
  if (new Set(charts).size !== 8 || (theme === "dark" && Object.values(contrast.charts).some(value => value < 3))) process.exitCode = 1;
  report[theme] = { tokens: palette, contrast };
}
// Overlay confirmations reuse the app's opaque panel and button palette in both themes.
if (!/\.ask-card\s*\{[^}]*background:\s*var\(--panel\)/.test(overlayCss)) throw new Error("Overlay confirmation must use the shared opaque panel");
report.overlay = { surface:"panel", buttons:"btn / pri", contrast:Object.fromEntries(Object.entries(report).filter(([name])=>name!=="overlay").map(([name,value])=>[name,{title:+ratio(value.tokens.text,value.tokens.panel).toFixed(2),details:+ratio(value.tokens["text-2"],value.tokens.panel).toFixed(2),primary:+ratio(value.tokens["on-accent"],value.tokens.accent).toFixed(2)}])) };
if (Object.values(report.overlay.contrast).some(values=>Object.values(values).some(value=>value<4.5))) process.exitCode=1;
console.log(JSON.stringify(report, null, 2));
