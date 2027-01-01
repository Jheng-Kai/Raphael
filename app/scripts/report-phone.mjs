import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build, runnerImport } from "vite";

const APP = resolve(fileURLToPath(import.meta.url), "../..");
const MAIN = join(APP, "src/main");
const SHIMS = { ui: "report-phone-ui", i18n: "report-phone-i18n", "owner-avatar": "report-phone-app", api: "report-phone-app", "i18n/backend": "report-phone-app" };
const BASE = "*{box-sizing:border-box}html,body{margin:0;overflow-x:hidden}" +
  "body{padding:0 var(--sp-4);background:var(--content);color:var(--text);font:var(--fs-md)/1.6 var(--ui);-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%}" +
  ".rp-phone{--pa-colw:var(--layout-thread-max);container-type:inline-size}" +
  "h1,h2,b{font-weight:var(--weight-semibold)}" +
  "svg.i{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}" +
  "button,select{font-family:inherit;cursor:pointer}select.sel{padding-inline-end:var(--sp-2)}" +
  ".rp-sec{scroll-margin-top:var(--sp-5)}";
const THEMES = [":root", ':root[data-theme="dark"]'];
const CONTROLS = /^\.(tabs|sel)\b/;

async function script() {
  const output = await build({
    configFile: false,
    root: APP,
    logLevel: "error",
    resolve: { alias: Object.entries(SHIMS).map(([name, shim]) => ({ find: new RegExp(`^\\./${name}$`), replacement: join(MAIN, `${shim}.ts`) })) },
    build: { write: false, target: "es2020", lib: { entry: join(MAIN, "report-phone.ts"), formats: ["iife"], name: "raphaelReportBundle" } },
  });
  return [output].flat()[0].output.find(chunk => chunk.type === "chunk").code;
}

const bare = { name: "no-styles", enforce: "pre", resolveId: source => (source.endsWith(".css") ? "\0none" : null), load: id => (id === "\0none" ? "" : null) };
const read = async file => (await runnerImport(join(MAIN, file), { configFile: false, root: APP, logLevel: "error", plugins: [bare] })).module;

export async function words() {
  const { catalogs } = await read("i18n/index.ts");
  const { WORD_KEYS } = await read("report-phone-words.ts");
  return Object.fromEntries(Object.entries(catalogs).map(([locale, catalog]) => [locale, Object.fromEntries(WORD_KEYS.map(key => [key, catalog[key]]))]));
}

export function rules(text) {
  const found = [];
  let depth = 0, start = 0, open = 0;
  const source = text.replace(/\/\*[\s\S]*?\*\//g, "");
  for (let at = 0; at < source.length; at++) {
    if (source[at] === "{" && depth++ === 0) open = at;
    else if (source[at] === "}" && --depth === 0) {
      found.push({ selector: source.slice(start, open).split(";").pop().trim(), body: source.slice(open + 1, at).trim() });
      start = at + 1;
    }
  }
  return found;
}

export function style() {
  const app = rules(readFileSync(join(MAIN, "styles.css"), "utf8"));
  const drawn = readFileSync(join(MAIN, "report-page.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const controls = app.filter(rule => CONTROLS.test(rule.selector)).map(rule => `${rule.selector}{${rule.body}}`).join("");
  const sheet = `${BASE}${controls}${drawn}`.replace(/\s*\n\s*/g, "");
  const themes = THEMES.map(selector => new Map(app.filter(rule => rule.selector === selector)
    .flatMap(rule => [...rule.body.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)].map(match => [match[1], match[2].trim()]))));
  const named = text => [...text.matchAll(/var\((--[\w-]+)/g)].map(match => match[1]);
  const used = new Set(), waiting = named(sheet);
  while (waiting.length) {
    const name = waiting.pop();
    if (used.has(name)) continue;
    used.add(name);
    for (const theme of themes) waiting.push(...named(theme.get(name) ?? ""));
  }
  const declared = theme => [...used].sort().flatMap(name => (theme.has(name) ? [`${name}:${theme.get(name)};`] : [])).join("");
  return `:root{${declared(themes[0])}color-scheme:light}:root[data-theme="dark"]{${declared(themes[1])}color-scheme:dark}${sheet}`;
}

export async function reportPhone() {
  return {
    "report.js": `window.raphaelReportWords=${JSON.stringify(await words())};\n${await script()}`,
    "report.css": style(),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const folder = process.argv[2];
  if (!folder) throw new Error("usage: npm run report:phone -- <folder>");
  mkdirSync(folder, { recursive: true });
  for (const [name, text] of Object.entries(await reportPhone())) {
    writeFileSync(join(folder, name), text);
    console.log(`${name} ${Buffer.byteLength(text)}`);
  }
}
