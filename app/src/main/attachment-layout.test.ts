// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { sentFileHTML } from "./attachments";
import { messageActionsHTML, pendingTurnHTML } from "./timeline";

const image = { id: `${"a".repeat(32)}.png`, name: "photo.png", mime: "image/png", size: 2048 };
const video = { id: `${"b".repeat(32)}.mp4`, name: "movie.mp4", mime: "video/mp4", size: 4096 };
const audio = { id: `${"c".repeat(32)}.wav`, name: "voice.wav", mime: "audio/wav", size: 4096 };
const file = { id: `${"d".repeat(32)}.pdf`, name: "report.pdf", mime: "application/pdf", size: 2048 };
const parse = (html: string) => { const root = document.createElement("div"); root.innerHTML = html; return root; };

test("owner media precedes the separate text bubble, with visual media in a grid", () => {
  const root = parse(pendingTurnHTML("Caption", "app", { face: () => "" }, [file, image, audio, video]));
  const owner = root.querySelector(".owner-content")!;
  expect(owner).not.toBeNull();
  expect(owner.querySelector(".bubble .me-files")).toBeNull();
  expect([...owner.children].map(node => node.className)).toEqual(["me-files", "bubble"]);
  expect(owner.querySelectorAll(".attachment-grid > .me-file")).toHaveLength(2);
  expect(owner.querySelector(".bubble .message-text")!.textContent).toBe("Caption");
  expect(parse(pendingTurnHTML("", "app", { face: () => "" }, [image])).querySelector(".bubble")).toBeNull();
});

const picture = (n: number) => ({ id: `${n.toString(16).padStart(2, "0").repeat(16)}.png`, name: `shot-${n}.png`, mime: "image/png", size: 2048 });
const pictures = (count: number) => Array.from({ length: count }, (_, index) => picture(index + 1));

test("several pictures the owner sent stand side by side as thumbnails that open large, and one keeps its own size", () => {
  const one = parse(pendingTurnHTML("Caption", "app", { face: () => "" }, pictures(1)));
  expect(one.querySelector(".attachment-thumbs")).toBeNull();
  expect(one.querySelectorAll(".attachment-grid:not(.is-multiple) > .attachment-image")).toHaveLength(1);
  for (const count of [2, 3, 4, 12]) {
    const root = parse(pendingTurnHTML("Caption", "app", { face: () => "" }, pictures(count)));
    const files = root.querySelector(".owner-content > .me-files")!;
    expect([...files.children].map(node => node.className)).toEqual(["attachment-thumbs"]);
    const thumbs = [...files.querySelectorAll<HTMLButtonElement>(".attachment-thumbs > .attachment-image > button.attachment-picture[data-act='attachment-image']")];
    expect(thumbs.map(button => button.getAttribute("aria-label"))).toEqual(pictures(count).map(item => item.name));
    expect(thumbs.every(button => button.querySelector(`img[data-attachment="${button.dataset.attachment}"]`))).toBe(true);
    expect(root.querySelector(".attachment-grid")).toBeNull();
    expect([...root.querySelector(".owner-content")!.children].map(node => node.className)).toEqual(["me-files", "bubble"]);
  }
});

test("pictures sent with a video, documents and words: the pictures' row, the video, the files, then the bubble", () => {
  const root = parse(pendingTurnHTML("Caption", "app", { face: () => "" }, [file, picture(1), audio, picture(2), video, picture(3)]));
  const files = root.querySelector(".me-files")!;
  expect([...files.children].map(node => node.className)).toEqual(["attachment-thumbs", "attachment-grid", "btn me-file attachment-file", "me-file attachment-audio mp"]);
  expect(files.querySelectorAll(".attachment-thumbs > .attachment-image")).toHaveLength(3);
  expect(files.querySelectorAll(".attachment-grid > .attachment-video")).toHaveLength(1);
  const gone = parse(pendingTurnHTML("", "app", { face: () => "" }, [picture(1), picture(2), { name: "lost.png", mime: "image/png" }]));
  expect(gone.querySelectorAll(".attachment-thumbs > .attachment-image")).toHaveLength(2);
  expect(gone.querySelector(".me-files > .attachment-file:disabled")?.textContent).toContain("lost.png");
});

test("the thumbnails are squares of one token size in rows that wrap at the bubble's right edge", () => {
  const css = readFileSync("src/main/agent.css", "utf8");
  expect(css).toContain(".attachment-thumbs { display: flex; flex-wrap: wrap; justify-content: flex-end;");
  expect(css).toContain(".attachment-thumbs > .attachment-image { flex: none; width: var(--pa-pic); height: var(--pa-pic);");
  expect(css).toMatch(/--pa-pic: calc\(4 \* var\(--sp-5\)\);/);
  expect(css).toContain(".attachment-thumbs .attachment-picture img { height: 100%; max-height: none; object-fit: cover; }");
});

test("one picture keeps its own shape within 420 by 200 px, never enlarged, close to its bubble, and its button is the picture's own size (R-UI-149)", () => {
  const css = readFileSync("src/main/agent.css", "utf8");
  expect(css).toContain(".attachment-grid:not(.is-multiple) > .attachment-image { justify-self: end; width: fit-content; max-width: 100%; }");
  expect(css).toContain(".attachment-grid:not(.is-multiple) .attachment-picture img { width: auto; height: auto; max-width: 100%; max-height: calc(2 * var(--pa-pic) + var(--sp-2)); }");
  expect(css).toMatch(/\.me-files \{[^}]*width: 420px; max-width: 100%;/);
  expect(css).toMatch(/\n\.owner-content \{[^}]*gap: var\(--sp-1\);/);
  expect(css).toContain(".owner-content:has(> .me-files > :is(.attachment-file, .attachment-audio):last-child) { gap: var(--sp-3); }");
  expect(css).toMatch(/\.attachment-picture::after \{[^}]*inset: 0; border: var\(--hair\) solid [^}]*pointer-events: none; \}/);
  expect(css).toContain(".btn.attachment-picture:hover:not(:disabled), .btn.attachment-picture:active:not(:disabled) { background: transparent; }");
});

test("the actions of a message with pictures stand against its bubble, never against the pictures (R-UI-159)", () => {
  const css = readFileSync("src/main/agent.css", "utf8");
  const root = parse(pendingTurnHTML("Caption", "app", { face: () => "" }, pictures(2)));
  const message = root.querySelector(".owner-message")!;
  expect([...message.querySelectorAll(".me-files + .bubble")]).toHaveLength(1);
  expect(css).toContain(".owner-message:has(.me-files + .bubble) { anchor-scope: --owner-bubble; }");
  expect(css).toContain(".room-side-thread .owner-message { --beside: calc(var(--h-ctl-sm) + var(--h-message-action) + 2 * var(--sp-1)); max-width: calc(100% - var(--beside)); }");
  expect(css).toContain(".room-side-thread .owner-message .me-files:has(+ .bubble) { max-width: calc(100% + var(--beside)); }");
  expect(css).toContain(".owner-message:has(.me-files + .bubble) .bubble { anchor-name: --owner-bubble; }");
  expect(css).toContain(".chat-message { --h-message-action: 28px;");
  expect(css).toContain(".message-actions .btn.icon { width: 28px;");
  const beside = (edit: boolean) => [...parse(messageActionsHTML(0, false, "own", true, "", edit)).querySelectorAll<HTMLElement>(".btn:not([data-overflow])")].map(button => button.dataset.act);
  expect(beside(false)).toEqual(["copy-message"]);
  expect(beside(true)).toEqual(["copy-message", "edit-message"]);
  expect(readFileSync("src/main/styles.css", "utf8")).toContain(".btn.icon.row { width: var(--h-ctl-sm);");
  expect(css).toContain(".owner-message:has(.me-files + .bubble) > .message-actions { position: absolute; grid-area: auto; align-self: end; position-anchor: --owner-bubble; right: anchor(left); bottom: anchor(bottom); translate: 0 calc(50% - var(--pa-br)); }");
  expect(css).not.toContain("display: contents");
  expect(css).not.toContain("grid-template-columns: subgrid");
  expect(parse(pendingTurnHTML("", "app", { face: () => "" }, pictures(2))).querySelector(".owner-content > .bubble")).toBeNull();
});

test("the buttons beside a sent message take no width from its bubble, so one that comes or goes never wraps its words again (R-UI-159)", () => {
  const css = readFileSync("src/main/agent.css", "utf8");
  expect(css).toContain(".owner-message { grid-template-columns: 0 fit-content(var(--pa-bw)); column-gap: 0;");
  expect(css).not.toContain(".owner-message:has(> .message-quote)");
  expect(css).toContain(".owner-message > .message-actions { grid-column: 1; max-width: none; padding-inline-end: var(--sp-1); }");
  expect(css).not.toMatch(/\.owner-message[^{}]*\{[^}]*grid-template-columns:[^;]*\bauto\b/);
});

test("pictures and video have no visible filename, size, or separate information card", () => {
  for (const attachment of [image, video]) {
    const root = parse(sentFileHTML(attachment));
    expect(root.querySelector(".attachment-info,.attachment-name,.me-file-t")).toBeNull();
    root.querySelectorAll(".mp-time, .mp-length, .mp-rate").forEach(node => node.remove());
    expect(root.textContent).toBe("");
  }
  const player = parse(sentFileHTML(video));
  expect(player.querySelector("video[controls]")).toBeNull();
  expect(player.querySelector('.mp[data-mp="video"] [data-mp-act="toggle"]')).not.toBeNull();
});

test("a quote stays inside the bubble with the words below it and files just above", () => {
  const root = parse(pendingTurnHTML("Question", "app", { face: () => "" }, [image], {
    id: "pending", time: 1000, quote: { text: "Selected passage", author: "You" },
  }));
  const owner = root.querySelector(".owner-content")!;
  expect([...owner.children].map(node => node.className)).toEqual(["me-files", "bubble"]);
  expect(owner.querySelector(".bubble > .message-quote + .message-text")).not.toBeNull();
  expect(root.querySelectorAll(".message-quote")).toHaveLength(1);
  expect(root.querySelector(".message-quote")!.textContent).toBe("Selected passage");
  expect(owner.querySelector(".bubble .message-text")!.textContent).toBe("Question");
  const only = parse(pendingTurnHTML("", "app", { face: () => "" }, [image], {
    id: "pending", time: 1000, quote: { text: "Only a passage", author: "You" },
  }));
  expect(only.querySelector(".me-files + .bubble > .message-quote:only-child")?.textContent).toBe("Only a passage");
  expect(only.querySelector(".message-text")).toBeNull();
});

test("a member's pictures in a row share one height, wrap, and lay their actions over the picture instead of between two", () => {
  const css = readFileSync("src/main/agent.css", "utf8");
  expect(css).toContain("--pa-row-pic: calc(11 * var(--sp-4));");
  expect(css).toMatch(/\.picture-row \{ display: flex; flex-wrap: wrap; gap: var\(--sp-2\); width: var\(--reply-width\); max-width: 100%; \}/);
  expect(css).toContain(".picture-row > .chat-message[data-picture] { grid-template-columns: minmax(0, 1fr); max-width: calc((100% - var(--sp-2)) / 2); }");
  expect(css).toMatch(/\.picture-row \.chat-message\[data-picture\] \.attachment-picture img \{ height: var\(--pa-row-pic\);[^}]*object-fit: cover; \}/);
  expect(css).toMatch(/\.picture-row > \.chat-message > \.message-actions \{ position: absolute;/);
});

test("a file's card draws its page and keeps the end of a long name in sight, with the whole name in its words", () => {
  const css = readFileSync("src/main/agent.css", "utf8");
  const parts = (name: string, mime = "application/pdf"): string[] => [...parse(sentFileHTML({ ...file, name, mime })).querySelectorAll(".me-file-t > span")].map(node => node.textContent!);
  expect(parts("report.pdf")).toEqual(["report", ".pdf"]);
  expect(parts("notes.2026-11-11.final.docx")).toEqual(["notes.2026-11-11.final", ".docx"]);
  expect(parts("Makefile")).toEqual(["Makefile", ""]);
  expect(parts(".profile")).toEqual([".profile", ""]);
  expect(parts("Summary. All the findings")).toEqual(["Summary. All the findings", ""]);
  const card = parse(sentFileHTML({ ...file, name: "a <b>.pdf" }));
  expect(card.querySelector(".me-file-t")!.textContent).toBe("a <b>.pdf");
  expect(card.querySelector(".attachment-icon")!.getAttribute("data-mark")).toBe("fileText");
  expect(css).toContain(".me-file-t > span { flex: none; white-space: pre; }");
  expect(css).toContain(".me-file-t > span:first-child { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }");
  expect(css).toMatch(/:is\(\.btn\.attachment-file, \.attachment-audio\) \{[^}]*width: 356px; max-width: 100%; min-height: 73px;/);
});

test("audio has one card with controls; documents open from their whole card", () => {
  const sound = parse(sentFileHTML(audio));
  expect(sound.querySelector('.attachment-audio [data-mp-act="toggle"]')).not.toBeNull();
  expect(sound.querySelector('input[type="range"].mp-seek')).not.toBeNull();
  expect(sound.querySelector(".mp-time")).not.toBeNull();
  expect(sound.querySelector("audio[controls]")).toBeNull();
  expect(sound.querySelectorAll(".attachment-name")).toHaveLength(1);
  const document = parse(sentFileHTML(file));
  expect(document.querySelector("button.attachment-file[data-act='attachment-open']")).not.toBeNull();
  expect(document.textContent).toContain("2 KB · PDF");
});

test("quotes use the ink of their bubble for up to three lines and one filled line in the box", () => {
  const css = readFileSync("src/main/agent.css", "utf8");
  expect(css).toMatch(/\.message-quote \{[^}]*border-inline-start: 2px solid color-mix\(in srgb, currentColor 42%, transparent\)[^}]*font: inherit/);
  expect(css).toContain("currentColor 84%");
  expect(css).toContain("currentColor 66%");
  expect(css).toMatch(/\.quote-passage \{[^}]*-webkit-line-clamp: 3/);
  expect(css).toMatch(/\.cmp-quote \{[^}]*height: var\(--h-ctl-lg\);[^}]*border-radius: var\(--r-row\);[^}]*var\(--text\) 8%/);
  expect(css).toMatch(/\.cmp-quote > \.btn \{[^}]*width: var\(--h-tab\); height: var\(--h-tab\)/);
  expect(css).not.toContain(".chat-message > .message-quote");
});
