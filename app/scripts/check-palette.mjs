import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/main/styles.css", import.meta.url), "utf8");
const richCss = readFileSync(new URL("../src/main/message-rich.css", import.meta.url), "utf8");
const washes = Object.fromEntries([...richCss.matchAll(/--(surface-2|hover|pressed): color-mix\(in srgb, var\(--text\) (\d+)%, var\(--reply-surface\)\)/g)].map(([, name, share]) => [name, Number(share) / 100]));
const overlayCss = readFileSync(new URL("../src/overlay/overlay.css", import.meta.url), "utf8");
const tokens = (block) => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, key, value]) => [key, value.trim()]));
const light = tokens(css.match(/:root\s*\{([\s\S]*?)\n\}/)[1]);
const dark = { ...light, ...tokens(css.match(/:root\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)[1]) };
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
const blend = (over, share, under) => "#" + [1, 3, 5].map((at) => Math.round(parseInt(over.slice(at, at + 2), 16) * share + parseInt(under.slice(at, at + 2), 16) * (1 - share)).toString(16).padStart(2, "0")).join("");
const wash = (palette, value, ground) => {
  const mix = /^color-mix\(in srgb, var\(--([\w-]+)\) (\d+)%, (?:transparent|var\(--([\w-]+)\))\)$/.exec(value);
  return mix ? blend(palette[mix[1]], Number(mix[2]) / 100, mix[3] ? wash(palette, palette[mix[3]], ground) : ground) : value;
};
const grounds = ["content", "panel", "dialog", "float"];
const onGrounds = (palette, name) => grounds.map((ground) => [`${name} on ${ground}`, wash(palette, palette[name], palette[ground])]);
const surfaces = ["side", "content", "panel", "surface-2", "rise", "menu", "key", "hover", "pressed", "selected", "accent-soft", "float", "dialog", "float-ctl", "float-ctl-hover", "float-hover", "float-pressed"];
const report = {};
for (const [theme, palette] of Object.entries({ light, dark })) {
  const contrast = {};
  for (const [label, token] of Object.entries({ body: "text", secondary: "text-2", muted: "text-3", links: "accent-text" })) {
    const under = [...surfaces.filter((surface) => label !== "muted" || surface !== "float-ctl-hover").map((surface) => [surface, palette[surface]]), ...onGrounds(palette, "btn"), ...onGrounds(palette, "row-press")];
    const measured = under.map(([surface, hex]) => ({ surface, ratio: ratio(palette[token], hex) }));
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
  contrast.replyParts = Object.fromEntries(Object.entries({ card: 0, ...washes }).map(([name, share]) => {
    const inks = name === "pressed" ? ["text"] : ["text", "text-2", "text-3", "accent-text", "ok", "warn", "err"];
    return [name, Math.min(...inks.map((ink) => +ratio(palette[ink], blend(palette.text, share, palette["reply-surface"])).toFixed(2)))];
  }));
  if (Object.keys(washes).length !== 3 || Object.values(contrast.replyParts).some((value) => value < 4.5)) process.exitCode = 1;
  contrast.replyLinks = Object.fromEntries(["reply-surface", "reply-foot"].map((surface) => [surface, +ratio(palette.link, palette[surface]).toFixed(2)]));
  if (Object.values(contrast.replyLinks).some((value) => value < 4.5)) process.exitCode = 1;
  if (theme === "light" && !(luminance(palette["reply-surface"]) < luminance(palette["reply-foot"]) && luminance(palette["reply-foot"]) < luminance(palette.content) && luminance(palette.content) < luminance(palette.panel))) process.exitCode = 1;
  const fills = ["accent", "accent-hover", "accent-pressed"];
  const minimum = Math.min(...fills.map((fill) => ratio(palette["on-accent"], palette[fill])));
  contrast["on-accent"] = { foreground: palette["on-accent"], fill: palette.accent, ratio: +ratio(palette["on-accent"], palette.accent).toFixed(2), minimum: +minimum.toFixed(2) };
  if (minimum < 4.5) process.exitCode = 1;
  contrast.effortInk = +ratio(palette["effort-ink"], palette.float).toFixed(2);
  if (contrast.effortInk < 4.5) process.exitCode = 1;
  contrast.captionClose = +ratio(palette["on-close"], palette.close).toFixed(2);
  if (contrast.captionClose < 4.5) process.exitCode = 1;
  contrast.captionInk = { onLight: +ratio(palette["caption-ink-on-light"], "#ffffff").toFixed(2), onDark: +ratio(palette["caption-ink-on-dark"], "#0a0a0a").toFixed(2) };
  if (Math.min(contrast.captionInk.onLight, contrast.captionInk.onDark) < 4.5) process.exitCode = 1;
  contrast.deleteButton = { words: +ratio(palette["on-close"], palette.close).toFixed(2), onPanel: +ratio(palette.close, palette.panel).toFixed(2), onFloat: +ratio(palette.close, palette.float).toFixed(2), onDialog: +ratio(palette.close, palette.dialog).toFixed(2) };
  if (contrast.deleteButton.words < 4.5 || contrast.deleteButton.onPanel < 3 || contrast.deleteButton.onFloat < 3 || contrast.deleteButton.onDialog < 3) process.exitCode = 1;
  contrast.destructive = Object.fromEntries([...["panel", "menu", "float", "dialog", "float-ctl", "danger-hover", "danger-pressed"].map(surface => [surface, palette[surface]]), ...onGrounds(palette, "danger-soft")].map(([surface, hex]) => [surface, +ratio(palette.err, hex).toFixed(2)]));
  if (Object.values(contrast.destructive).some(value => value < 4.5)) process.exitCode = 1;
  for (const token of ["hover", "pressed", "hover-edge", "scroll-hover", "float", "dialog", "float-edge", "float-ctl", "float-ctl-hover", "float-hover", "float-pressed"]) {
    const channels = palette[token].slice(1).match(/../g).map(value => parseInt(value, 16));
    if (Math.max(...channels) - Math.min(...channels) > 12) throw new Error(`Non-neutral interaction token: ${theme}/${token}`);
  }
  const alpha = Number(palette.scrim.match(/rgba\(0, 0, 0, ([\d.]+)\)/)[1]);
  const dim = (hex) => "#" + hex.slice(1).match(/../g).map((x) => Math.round(parseInt(x, 16) * (1 - alpha)).toString(16).padStart(2, "0")).join("");
  contrast.layers = { outside: dim(palette.content), dialog: palette.dialog, card: palette.float };
  if (!(luminance(contrast.layers.outside) < luminance(palette.dialog) && luminance(palette.dialog) < luminance(palette.float))) process.exitCode = 1;
  contrast.chosenChip = +ratio(palette["float-on-sel"], palette["float-sel"]).toFixed(2);
  if (contrast.chosenChip < 4.5) process.exitCode = 1;
  contrast.status = Object.fromEntries(["ok", "warn", "err"].map(name => [name, Object.fromEntries(["float", "dialog", "float-ctl"].map(surface => [surface, +ratio(palette[name], palette[surface]).toFixed(2)]))]));
  if (Object.values(contrast.status).some(on => Object.values(on).some(value => value < 4.5))) process.exitCode = 1;
  contrast.sidebarLights = Object.fromEntries(["wait", "err", "ok", "text"].map(name => [name, Math.min(...["side", "content", "panel", "hover", "pressed", "selected"].map(surface => +ratio(palette[name], palette[surface]).toFixed(2)))]));
  if (Object.values(contrast.sidebarLights).some(value => value < 3)) process.exitCode = 1;
  contrast.sidebarUpdate = Object.fromEntries(["side", "hover"].map(surface => {
    const measured = ratio(palette["raphael-icon"], palette[surface]);
    if (measured < 3) process.exitCode = 1;
    return [surface, +measured.toFixed(2)];
  }));
  contrast.sendIcon = Object.fromEntries(["panel", "hover", "pressed"].map(surface => [surface, +ratio(palette["accent-icon"], palette[surface]).toFixed(2)]));
  if (Object.values(contrast.sendIcon).some(value => value < 3)) process.exitCode = 1;
  const persistent = ["float", "float-hover", "float-ctl", "surface-2", "hover", "panel"].map(surface => [surface, ratio(palette.persistent, palette[surface])]);
  contrast.persistent = Object.fromEntries(persistent.map(([surface, value]) => [surface, +value.toFixed(2)]));
  if (persistent.some(([, value]) => value < 4.5)) process.exitCode = 1;
  contrast.computerActive = Object.fromEntries(["side", "content", "hover", "pressed"].map(surface => [surface, +ratio(palette["computer-active"], palette[surface]).toFixed(2)]));
  if (Object.values(contrast.computerActive).some(value => value < 3)) process.exitCode = 1;
  const charts = Array.from({ length: 8 }, (_, index) => palette[`chart-${index + 1}`]);
  contrast.charts = Object.fromEntries(charts.map((colour, index) => [`chart-${index + 1}`, +ratio(colour, palette.content).toFixed(2)]));
  if (new Set(charts).size !== 8 || (theme === "dark" && Object.values(contrast.charts).some(value => value < 3))) process.exitCode = 1;
  report[theme] = { tokens: palette, contrast };
}
if (!/\.ask-card\s*\{[^}]*background:\s*var\(--float\)/.test(overlayCss)) throw new Error("Overlay confirmation must use the shared opaque panel");
report.overlay = { surface:"panel", buttons:"btn / pri", contrast:Object.fromEntries(Object.entries(report).filter(([name])=>name!=="overlay").map(([name,value])=>[name,{title:+ratio(value.tokens.text,value.tokens.panel).toFixed(2),details:+ratio(value.tokens["text-2"],value.tokens.panel).toFixed(2),primary:+ratio(value.tokens["on-accent"],value.tokens.accent).toFixed(2)}])) };
if (Object.values(report.overlay.contrast).some(values=>Object.values(values).some(value=>value<4.5))) process.exitCode=1;
console.log(JSON.stringify(report, null, 2));
