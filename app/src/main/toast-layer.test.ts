// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { setToastPlace, toaster } from "./ui";

const zIndex = (css: string, selector: string): number =>
  Number(new RegExp(`^${selector.replace(/\./g, "\\.")} \\{[^}]*?z-index: (\\d+);`, "m").exec(css)?.[1]);

const toastSaying = (words: string): HTMLElement =>
  [...document.querySelectorAll<HTMLElement>(".toast")].find(toast => toast.textContent?.includes(words))!;

afterEach(() => {
  setToastPlace(() => "");
  document.body.replaceChildren();
});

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

test("a toast shows only in the place it was raised in, and again if that place is back before it ends", async () => {
  let here = "conversation";
  setToastPlace(() => here);
  toaster.info("This branch is in use in another folder");
  const toast = toastSaying("This branch is in use in another folder");
  expect(toast.hidden).toBe(false);
  for (const elsewhere of ["calendar", "dictation", "member settings", "another conversation", "settings"]) {
    here = elsewhere;
    await vi.waitFor(() => expect(toast.hidden).toBe(true));
  }
  here = "conversation";
  await vi.waitFor(() => expect(toast.hidden).toBe(false));
  here = "calendar";
  toaster.info("Saved on the calendar");
  await vi.waitFor(() => expect(toast.hidden).toBe(true));
  expect(toastSaying("Saved on the calendar").hidden).toBe(false);
});
