// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { appLogo, rememberAppLogos } from "./app-logos";
import { senderMarkHTML } from "./mail-card";
import { connectionMarkHTML } from "./secret-card";

test("a card that only knows an app's name draws the picture the lists draw, from the one source", () => {
  const logo = "https://logos.composio.dev/api/outlook";
  const box = document.createElement("div");
  box.innerHTML = connectionMarkHTML("Outlook");
  expect(box.querySelector("img")).toBeNull();
  rememberAppLogos([{ name: "Outlook", logo }, { name: "Slack" }]);
  expect(appLogo(" outlook ")).toBe(logo);
  box.innerHTML = connectionMarkHTML("Outlook");
  expect(box.querySelector<HTMLImageElement>(".mono.logo-art img.logo")!.getAttribute("src")).toBe(logo);
  box.innerHTML = senderMarkHTML("Outlook");
  expect(box.querySelector<HTMLImageElement>("img.logo")!.getAttribute("src")).toBe(logo);
  rememberAppLogos([{ name: "Outlook" }]);
  expect(appLogo("Outlook")).toBe(logo);
  rememberAppLogos([{ name: "Elsewhere", logo: "https://example.com/mark.png" }]);
  box.innerHTML = connectionMarkHTML("Elsewhere");
  expect(box.querySelector("img")).toBeNull();
});

test("a server's own icon is remembered while it is set and forgotten when it goes back to the default", () => {
  const own = "data:image/png;base64,iVBORw0KGgo=";
  rememberAppLogos([{ name: "Notes", icon_image: own }]);
  expect(appLogo("Notes")).toBe(own);
  rememberAppLogos([{ name: "Notes" }]);
  expect(appLogo("Notes")).toBeUndefined();
  rememberAppLogos([{ name: "Files", icon_image: "https://logos.composio.dev/api/outlook" }]);
  expect(appLogo("Files")).toBeUndefined();
  rememberAppLogos([{ name: "Files", icon_image: "data:text/html;base64,PGI+", logo: "https://logos.composio.dev/api/slack" }]);
  expect(appLogo("Files")).toBe("https://logos.composio.dev/api/slack");
});
