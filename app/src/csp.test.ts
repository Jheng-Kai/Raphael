/// <reference types="node" />

import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const app = path.resolve(import.meta.dirname, "..");
const config = JSON.parse(readFileSync(path.join(app, "src-tauri", "tauri.conf.json"), "utf8"));

function policy(): Map<string, string[]> {
  const csp: unknown = config.app?.security?.csp;
  const directives = new Map<string, string[]>();
  if (typeof csp === "string") {
    for (const part of csp.split(";")) {
      const [name, ...sources] = part.trim().split(/\s+/);
      if (name) directives.set(name, sources);
    }
  } else if (csp && typeof csp === "object") {
    for (const [name, value] of Object.entries(csp)) {
      directives.set(name, Array.isArray(value) ? value.map(String) : String(value).split(/\s+/).filter(Boolean));
    }
  }
  return directives;
}

describe("content security policy", () => {
  test("the webviews have one", () => {
    expect(policy().size).toBeGreaterThan(0);
  });

  test("nothing may evaluate strings as code, and scripts are never inline", () => {
    for (const [name, sources] of policy()) {
      expect(sources, name).not.toContain("'unsafe-eval'");
    }
    const scripts = policy().get("script-src");
    expect(scripts).toBeDefined();
    expect(scripts).not.toContain("'unsafe-inline'");
  });

  test("document workers, local decoders and IPC are the only file reader exceptions", () => {
    const media = ["'self'", "data:", "blob:", "https:", "asset:", "http://asset.localhost", "raphael-media:", "http://raphael-media.localhost"];
    expect(Object.fromEntries(policy())).toEqual({
      "default-src": ["'self'"],
      "script-src": ["'self'", "'wasm-unsafe-eval'"],
      "worker-src": ["'self'", "blob:"],
      "style-src": ["'self'", "'unsafe-inline'"],
      "img-src": media,
      "media-src": media,
      "frame-src": ["'self'", "http://127.0.0.1:*", "https://www.youtube-nocookie.com", "https://www.youtube.com"],
      "connect-src": ["'self'", "ipc:", "http://ipc.localhost"],
      "object-src": ["'none'"],
      "base-uri": ["'none'"],
      "frame-ancestors": ["'none'"],
      "form-action": ["'none'"],
    });
  });

  test("stored attachments load from the app's own media protocol as pictures and media only, never as scripts, frames or connections", () => {
    for (const name of ["img-src", "media-src"]) expect(policy().get(name)).toEqual(expect.arrayContaining(["raphael-media:", "http://raphael-media.localhost"]));
    for (const name of ["script-src", "connect-src", "frame-src", "default-src", "style-src"]) {
      expect(policy().get(name) ?? []).not.toContain("raphael-media:");
      expect(policy().get(name) ?? []).not.toContain("http://raphael-media.localhost");
    }
  });

  test("the desktop port exception is only for loopback frames and cannot load main-window scripts or connections", () => {
    expect(policy().get("frame-src")).toContain("http://127.0.0.1:*");
    for (const name of ["script-src", "connect-src", "default-src"]) {
      expect(policy().get(name)).not.toContain("http://127.0.0.1:*");
    }
    expect(policy().get("frame-src")).not.toContain("http:");
    expect(policy().get("frame-src")).not.toContain("*");
  });

  test("the main window lets HTML5 drops deliver file bytes to its composer", () => {
    expect(config.app.windows.find((window: { label: string }) => window.label === "main").dragDropEnabled).toBe(false);
  });

  test("plugins, objects, base tags, framing and forms are shut", () => {
    const directives = policy();
    expect(directives.get("default-src")).toEqual(["'self'"]);
    for (const name of ["object-src", "base-uri", "frame-ancestors", "form-action"]) {
      expect(directives.get(name), name).toEqual(["'none'"]);
    }
  });

  test("the IPC is reachable: the custom protocol on Windows and elsewhere", () => {
    expect(policy().get("connect-src")).toEqual(expect.arrayContaining(["ipc:", "http://ipc.localhost"]));
  });

  test("index.html has no <style> element and no inline script", () => {
    const html = readFileSync(path.join(app, "index.html"), "utf8");
    expect(html).not.toMatch(/<style[\s>]/i);
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/i);
  });

  test("the overlay page has no inline script and no style attribute (its <style> gets a nonce from Tauri)", () => {
    const html = readFileSync(path.join(app, "overlay.html"), "utf8");
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/i);
    expect(html.replace(/<style[\s\S]*?<\/style>/gi, "")).not.toMatch(/\sstyle\s*=/i);
  });
});
