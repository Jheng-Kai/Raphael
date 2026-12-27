import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const app = resolve(import.meta.dirname, "..");
const tauri = join(app, "src-tauri");
const pngSize = (path) => {
  const header = readFileSync(path).subarray(0, 24);
  expect(header.subarray(1, 4).toString()).toBe("PNG");
  return [header.readUInt32BE(16), header.readUInt32BE(20)];
};

describe("artwork shipped in the repository", () => {
  it("has every icon the Tauri config lists", () => {
    const config = JSON.parse(readFileSync(join(tauri, "tauri.conf.json"), "utf8"));
    expect(config.bundle.icon.length).toBeGreaterThan(0);
    for (const icon of config.bundle.icon) expect(statSync(join(tauri, icon)).isFile(), icon).toBe(true);
  });

  it("has the source icon and the 32x32 tray icon", () => {
    const [width, height] = pngSize(join(tauri, "icons", "app-icon.png"));
    expect(width).toBe(height);
    expect(pngSize(join(tauri, "icons", "tray-icon.png"))).toEqual([32, 32]);
    expect(existsSync(join(tauri, "icons", "icon.ico"))).toBe(true);
  });

  it("uses the desktop icon in the app and a separate drawing for the tray", () => {
    const icon = (name) => readFileSync(join(tauri, "icons", name));
    expect(icon("icon.png").equals(readFileSync(join(app, "public", "brand", "app-icon.png")))).toBe(true);
    expect(icon("tray-icon.png").equals(icon("32x32.png"))).toBe(false);
  });

  it("serves the in-app artwork from public/brand", () => {
    for (const name of ["app-icon.png", "raphael-portrait.png", "glyph-ring.png"]) pngSize(join(app, "public", "brand", name));
  });

  it("shows the README's picture on the About page, so the two never differ", () => {
    const readme = readFileSync(join(app, "..", "README.md"), "utf8");
    const brand = readFileSync(join(app, "src", "main", "brand.ts"), "utf8");
    expect(readme).toContain('<img src="app/public/brand/raphael-portrait.png"');
    expect(brand).toContain('src="/brand/raphael-portrait.png"');
  });
});
