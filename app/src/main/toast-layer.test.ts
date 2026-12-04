// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { toaster } from "./ui";

const zIndex = (css: string, selector: string): number =>
  Number(new RegExp(`^${selector.replace(/\./g, "\\.")} \\{[^}]*?z-index: (\\d+);`, "m").exec(css)?.[1]);

test("a toast stays in the layer it was raised in, so settings covers one from the conversation and shows its own on top", () => {
  toaster.info("Branch held");
  const page = document.querySelector<HTMLElement>("body > .toasts")!;
  expect(page.textContent).toContain("Branch held");
  const settings = document.createElement("div");
  settings.className = "modal-scrim";
  document.body.append(settings);
  toaster.info("Test passed");
  expect(settings.querySelector(":scope > .toasts")?.textContent).toContain("Test passed");
  expect(page.textContent).not.toContain("Test passed");
  const css = readFileSync("src/main/styles.css", "utf8");
  expect(zIndex(css, ".toasts")).toBeLessThan(zIndex(css, ".modal-scrim"));
});
