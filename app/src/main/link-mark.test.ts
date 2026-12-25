// @vitest-environment happy-dom
import { afterEach, describe, expect, test } from "vitest";
import { rememberAppLogos } from "./app-logos";
import { linkMarkHTML, linkService, mainName, paintLinkMarks } from "./link-mark";
import { replyContentHTML } from "./message-content";
import { mountRichContent } from "./message-rich";
import { SERVICE_ICONS, BRAND_COLORS, serviceIconOf } from "./service-icons";

const picture = (name: string): string => `https://logos.composio.dev/api/${name}`;
const connect = (names: readonly string[], connected = true): void =>
  rememberAppLogos(names.map(name => ({ id: `composio:${name.toLowerCase().replace(/[^a-z0-9]/g, "")}`, name, logo: picture(name.replace(/[^A-Za-z]/g, "")), connected })));
const APPS = ["Trello", "HubSpot", "Zoom", "GitLab", "Google Docs", "Google Sheets", "Google Slides", "Google Forms", "Google Meet", "Confluence", "Jira", "Microsoft Teams", "Outlook", "OneDrive", "Twitter", "YouTube"];
const mark = (url: string): Element => {
  const host = document.createElement("div"); host.innerHTML = linkMarkHTML(url);
  return host.firstElementChild!;
};
afterEach(() => { connect(APPS, false); connect(["Gmail", "Atlassian"], false); document.body.innerHTML = ""; });

describe("which mark an address takes", () => {
  test("Asana has a mark in its own colour", () => {
    expect(serviceIconOf({ name: "Asana" })).toBe("asana");
    expect(SERVICE_ICONS.asana.title).toBe("Asana");
    expect(BRAND_COLORS.asana).toBe("#F06A6A");
    expect(mark("https://app.asana.com/1/2").getAttribute("style")).toBe("--brand:#F06A6A");
  });
  test("a host is named by its main name alone, never by a word it merely holds", () => {
    expect(["app.hubspot.com", "zoom.us", "www.bbc.co.uk", "localhost"].map(mainName)).toEqual(["hubspot", "zoom", "bbc", "localhost"]);
    for (const url of ["https://notion.so/a", "https://team.notion.site/a", "https://www.notion.com/a"]) expect(linkService(url)).toEqual({ icon: "notion" });
    for (const url of ["https://asana-tips.example.com/", "https://notion.example.com/", "https://my-github-notes.dev/"]) expect(linkService(url), url).toBeNull();
    expect(mark("https://notion.example.com/").querySelector(".i")).not.toBeNull();
  });
  test("a connected app's own logo stands where we have none", () => {
    connect(APPS);
    const named: [string, string][] = [
      ["https://trello.com/b/1", "Trello"], ["https://app.hubspot.com/x", "HubSpot"], ["https://zoom.us/j/1", "Zoom"], ["https://gitlab.com/a/b", "GitLab"],
      ["https://docs.google.com/document/d/1", "Google Docs"], ["https://docs.google.com/spreadsheets/d/1", "Google Sheets"], ["https://docs.google.com/presentation/d/1", "Google Slides"],
      ["https://docs.google.com/forms/d/1", "Google Forms"], ["https://meet.google.com/abc", "Google Meet"], ["https://teams.microsoft.com/l/1", "Microsoft Teams"],
      ["https://outlook.office.com/mail", "Outlook"], ["https://outlook.live.com/mail", "Outlook"], ["https://sample.sharepoint.com/x", "OneDrive"], ["https://onedrive.live.com/x", "OneDrive"],
      ["https://x.com/someone", "Twitter"], ["https://twitter.com/someone", "Twitter"], ["https://youtu.be/1", "YouTube"], ["https://www.youtube.com/watch", "YouTube"],
    ];
    for (const [url, app] of named) {
      const image = mark(url).querySelector<HTMLImageElement>("img.logo")!;
      expect(image?.getAttribute("src"), url).toBe(picture(app.replace(/[^A-Za-z]/g, "")));
      expect(image.getAttribute("referrerpolicy")).toBe("no-referrer");
    }
  });
  test("our own logo comes first, and Google's own mark stands for an unconnected Google app", () => {
    connect([...APPS, "Gmail", "Atlassian"]);
    expect(linkService("https://mail.google.com/mail/u/0")).toEqual({ icon: "gmail" });
    expect(linkService("https://sample.atlassian.net/wiki/spaces/A")).toEqual({ icon: "atlassian" });
    expect(linkService("https://sample.atlassian.net/browse/A-1")).toEqual({ icon: "atlassian" });
    connect(["Google Docs"], false);
    expect(linkService("https://docs.google.com/document/d/1")).toEqual({ icon: "google" });
    expect(linkService("https://trello.com.example.org/")).toBeNull();
  });
  test("no logo is asked of the linked site, and only the catalogue's host or the app's own picture is drawn", () => {
    rememberAppLogos([{ name: "Trello", logo: "https://trello.com/favicon.ico" }]);
    expect(mark("https://trello.com/b/1").querySelector("img")).toBeNull();
    rememberAppLogos([{ name: "Trello", icon_image: "data:image/png;base64,cG5n" }]);
    expect(mark("https://trello.com/b/1").querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,cG5n");
    rememberAppLogos([{ name: "Trello", connected: false }]);
  });
  test("a reply already drawn takes the logo when the app arrives, and gives it up when the app goes", async () => {
    const root = document.createElement("div"); document.body.append(root);
    root.innerHTML = replyContentHTML("https://trello.com/b/1");
    const stop = mountRichContent(root);
    expect(root.querySelector(".link-mark img")).toBeNull();
    connect(["Trello"]);
    expect(root.querySelector(".link-mark img")?.getAttribute("src")).toBe(picture("Trello"));
    expect(replyContentHTML("https://trello.com/b/1")).toContain(picture("Trello"));
    const late = document.createElement("div");
    late.innerHTML = '<a class="message-link link-chip" data-link-url="https://trello.com/b/2"><span class="link-mark" data-mark="link"></span></a>';
    paintLinkMarks(late);
    expect(late.querySelector("img")).not.toBeNull();
    connect(["Trello"], false);
    expect(root.querySelector(".link-mark img")).toBeNull();
    stop();
  });
});
