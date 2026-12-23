import { readFileSync } from "node:fs";
import { join } from "node:path";

const BUTTON = 14, STEP = 23, TOP_ABOVE_Y = 9, BOTTOM_BELOW_Y = 10;

export function trafficLights(app) {
  const config = JSON.parse(readFileSync(join(app, "src-tauri/tauri.macos.conf.json"), "utf8"));
  const { x, y } = config.app.windows.find(window => window.label === "main").trafficLightPosition;
  const top = y - TOP_ABOVE_Y;
  return { left: x, top, right: x + 2 * STEP + BUTTON, bottom: y + BOTTOM_BELOW_Y, step: STEP, size: BUTTON };
}

export function coveredByTrafficLights(lights) {
  const air = 4, found = new Set();
  const describe = element => `${element.tagName.toLowerCase()}${element.id ? "#" + element.id : ""}${element.classList.length ? "." + [...element.classList].slice(0, 3).join(".") : ""}`;
  const interactive = "button, a[href], input, textarea, select, [role=button], [role=link], [role=tab], [contenteditable=true], .av";
  for (let x = lights.left - air; x <= lights.right + air; x += 2) {
    for (let y = Math.max(0, lights.top - air); y <= lights.bottom + air; y += 2) {
      const top = document.elementFromPoint(x, y);
      if (!top || top === document.documentElement || top === document.body) continue;
      const control = top.closest(interactive);
      if (control) { found.add(describe(control)); continue; }
      const words = [...top.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
      if (words) {
        const range = document.createRange(); range.selectNodeContents(top);
        if ([...range.getClientRects()].some(rect => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)) found.add(describe(top));
      }
    }
  }
  return [...found];
}

export function drawTrafficLights(lights) {
  const strip = document.createElement("div");
  strip.dataset.lookNative = "traffic-lights";
  strip.setAttribute("aria-hidden", "true");
  strip.style.cssText = `position:fixed;left:${lights.left}px;top:${lights.top}px;z-index:2147483647;display:flex;gap:${lights.step - lights.size}px;pointer-events:none`;
  for (const colour of ["#ff5f57", "#febc2e", "#28c840"]) {
    const light = document.createElement("i");
    light.style.cssText = `display:block;width:${lights.size}px;height:${lights.size}px;border-radius:50%;background:${colour};box-shadow:inset 0 0 0 0.5px rgba(0,0,0,.2)`;
    strip.append(light);
  }
  document.body.append(strip);
}
