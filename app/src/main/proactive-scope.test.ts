// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const css = readFileSync(join(import.meta.dirname, "proactive.css"), "utf8").replace(/\r\n/g, "\n");

test("Raphael's tabs and their space touch the member's pane only, never a group's, whatever was open before", () => {
  const pane = (cls: string): string => `<div class="${cls}"><header class="mb-head"><button data-act="status"></button></header><div class="ra-find" hidden></div><div class="ra-stage"><div class="ra-scroll"><div class="ra-col"></div></div></div></div>`;
  document.body.innerHTML = `<div class="page page-agent">${pane("mb-chat")}${pane("mb-chat au-room-pane")}</div>`;
  const page = document.querySelector(".page-agent")!, group = document.querySelector(".au-room-pane")!;
  const member = page.querySelector<HTMLElement>(".mb-chat")!;
  member.dataset.rzMode = "nav";
  const spaced = [...css.matchAll(/(?:^|\})\s*(\.page-agent \.mb-chat\[data-rz-mode[^{}]*)\{[^}]*(?:--row-hang|--ra-lead-from)/g)].map(match => match[1]!.trim());
  expect(spaced.length).toBeGreaterThanOrEqual(2);
  for (const selector of spaced) {
    const hit = [...document.querySelectorAll(selector)];
    expect(hit.filter(node => group.contains(node)), selector).toEqual([]);
    expect(hit.length, selector).toBeGreaterThan(0);
  }
  const scroll = page.querySelector(".ra-scroll")!;
  const mask = spaced.find(selector => scroll.matches(selector))!;
  expect(mask).toBeTruthy();
  page.querySelector<HTMLElement>(".ra-find")!.hidden = false;
  expect(scroll.matches(mask)).toBe(true);
  scroll.insertAdjacentHTML("beforebegin", '<button class="btn waiting-cards"></button>');
  expect(scroll.matches(mask)).toBe(true);
  member.removeAttribute("data-rz-mode");
  for (const selector of spaced) expect(document.querySelectorAll(selector), selector).toHaveLength(0);
});
