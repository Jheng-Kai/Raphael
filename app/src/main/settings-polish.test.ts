import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";

const css = (file: string): string => readFileSync(path.resolve(import.meta.dirname, file), "utf8");
const rule = (file: string, selector: string): string => {
  const at = css(file).indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css(file).slice(at, css(file).indexOf("}", at));
};

test("關於我 has no drag handle, is four lines at rest with the rest folded, and grows while written", () => {
  const rest = rule("owner-settings.css", ".owner-profile textarea.field");
  expect(rest).toMatch(/resize:\s*none/);
  expect(rest).toMatch(/--about-rest:\s*calc\(4lh/);
  expect(rest).toMatch(/height:\s*var\(--about-rest\)/);
  expect(rest).toMatch(/overflow:\s*hidden/);
  const writing = rule("owner-settings.css", ".owner-profile textarea.field:focus");
  expect(writing).toMatch(/field-sizing:\s*content/);
  expect(writing).toMatch(/min-height:\s*var\(--about-rest\)/);
  expect(readFileSync(path.resolve(import.meta.dirname, "pages/settings.ts"), "utf8")).toContain('e.target.dataset.owner === "owner_about") e.target.scrollTop = 0');
});

test("the About page's mark starts on the text line and its two row icons end on one line", () => {
  expect(css("character.css")).toContain("width: 84px; height: 120px; object-fit: cover;");
  expect(css("character.css")).toContain("width: 62px; height: 88px;");
  expect(css("settings-polish.css")).toContain('.slist.about [data-act="help"] > .i { translate: calc(-1 * var(--sp-1)); }');
});

test("a notice of a settings page and a quiet line of an empty chart stand on the page's text line", () => {
  expect(css("styles.css").replace(/\r\n/g, "\n")).toContain(".set-content > .missing-note { padding-inline: var(--card-pad) 0; }\n.modal-body .set-content > .missing-note { border-inline-end-width: 0; }");
  expect(css("usage-analysis.css")).toContain(".sgroup.ua > .ua-line { padding-inline: var(--card-pad); }");
});

test("the app's mark and the about tab's name select nothing", () => {
  expect(css("styles.css")).toMatch(/\.app-icon \{[^}]*user-select:\s*none/);
  expect(rule("settings-polish.css", ".about-brand")).toMatch(/user-select:\s*none/);
});

test("the list of providers has the size and the place of the large dialog in every window", () => {
  const sheet = css("styles.css").replace(/\r\n/g, "\n");
  expect(css("providers.css")).toContain(".cs-dialog.pv-catalog { width: min(904px, 100%); height: min(704px, 100%);");
  expect(sheet).toContain(".modal { --bar-h: 52px; --body-pad: var(--sp-6); --bar-w: 8px; position: relative; display: grid; grid-template-columns: var(--set-nav) minmax(0, 1fr); width: min(904px, 100%); height: min(704px, 100%);");
  const places = sheet.split("\n").filter((line) => /\.modal-scrim[ ,].*\{.*padding/.test(line));
  expect(places.length).toBe(3);
  for (const line of places) expect(line).toContain(".modal-scrim, .cs-scrim:has(> .pv-catalog) {");
});

test("a wrong field is red at its edge wherever it stands, whichever way the code marks it", () => {
  expect(css("styles.css")).toContain(':is(.field, .mb-fin):is([data-invalid], [aria-invalid="true"], :has([aria-invalid="true"])) { border-color: var(--err) !important; }');
});

test("a key's name never breaks, and a shortcut with no room goes whole under its words", () => {
  const sheet = css("styles.css").replace(/\r\n/g, "\n");
  expect(sheet).toMatch(/^kbd \{[^}]*white-space: nowrap;/m);
  expect(sheet).toMatch(/^\.row-shortcut \.keys, \.page-overview \.kc-keys > \.keys \{[^}]*flex-wrap: wrap;[^}]*min-height: var\(--h-ctl\); max-width: 100%;/m);
});

test("a day without words is filled as the empty step of the scale, and a day before the first record also carries lines", () => {
  const sheet = css("dictation-overview.css").replace(/\r\n/g, "\n");
  expect(sheet).toContain(".heat .h0 { fill: var(--heat-0); }");
  expect(sheet).toContain(".heat .hatch-bg { fill: var(--heat-0); }");
  expect(sheet).toContain(".heat .hatch-line { stroke: color-mix(in srgb, var(--text) 12%, transparent); stroke-width: 1; }");
  expect(css("styles.css")).toContain("background: var(--tg-off);");
});

test("the outline of a day at the edge of the activity chart is whole", () => {
  const sheet = css("dictation-overview.css").replace(/\r\n/g, "\n");
  expect(sheet).toMatch(/^\.heat \{[^}]*overflow: visible;/m);
  expect(sheet).not.toMatch(/\.heat-box[^{]*\{[^}]*overflow/);
});

test("a chosen tile of the first run is told by its check alone, in both themes, and wears no fill or ring", () => {
  const styles = css("styles.css");
  expect(styles.match(/[^\n]*\.ob-tile\.on[^{\n]*\{[^}]*\}/g)).toBeNull();
});

test("the keyboard ring of the details panel's edge handle stays inside the window", () => {
  expect(css("members.css")).toContain(":root[data-keys] .det-edge:focus-visible { outline-offset: -2px; }");
});

test("Raphael's tabs are centred while they fit and start at the left when they do not", () => {
  expect(css("proactive.css")).toContain(".rz-tabs { display: flex; justify-content: center; justify-content: safe center;");
});
