// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { panelLibraryHTML } from "./member-panel-work";
import { mountPages } from "./page-card";
import { fileSize, sentFileHTML } from "./attachments";

const api = vi.hoisted(() => ({ core: vi.fn(), pagesViewing: vi.fn(), openAttachment: vi.fn(async () => {}), saveAttachment: vi.fn(async () => true),
  checkMessagePaths: vi.fn(async () => ({ allowed: ["/work/read.txt"] })), openTeamFile: vi.fn(async () => {}), openLibraryFile: vi.fn(async () => {}) }));
vi.mock("./api", () => api);
afterEach(() => { document.body.replaceChildren(); vi.clearAllMocks(); });

async function read(text: string, truncated = false) {
  const stage = document.body.appendChild(document.createElement("div"));
  stage.className = "ra-stage";
  const thread = stage.appendChild(document.createElement("div"));
  const file = { id: "a".repeat(32) + ".patch", name: "<notes>.patch", mime: "text/plain" };
  thread.innerHTML = sentFileHTML(file);
  const pages = mountPages(thread, { place: () => false });
  const button = thread.querySelector("button")!;
  api.core.mockResolvedValueOnce({ kind: "diff", name: file.name, text, size: 5242880, truncated });
  button.click();
  await vi.waitFor(() => expect(stage.classList.contains("is-page")).toBe(true));
  expect(pages.shown()?.title).toBe(file.name);
  expect(pages.shown()?.id).toBeUndefined();
  await pages.sent();
  expect(api.pagesViewing).not.toHaveBeenCalled();
  const page = stage.querySelector<HTMLElement>(".pgv")!;
  const top = page.querySelector<HTMLElement>(".file-source")!;
  top.scrollTop = 94;
  pages.sync();
  expect(top.scrollTop).toBe(94);
  const result = page.cloneNode(true) as HTMLElement;
  pages.dispose();
  return result;
}

test("a patch separates files and hunks and keeps line numbers, signs, counts and untrusted text", async () => {
  const page = await read([
    "diff --git a/src/cart.ts b/src/cart.ts", "--- a/src/cart.ts", "+++ b/src/cart.ts",
    "@@ -12,2 +12,3 @@ total", " same", "-old", "+new", "+<img src=x>",
    "@@ -32 +33 @@ label", "-before", "+after", "\\ No newline at end of file",
    "--- a/draft", "+++ /dev/null", "@@ -1 +0,0 @@", "-gone",
    "--- /dev/null", "+++ b/fresh", "@@ -0,0 +1 @@", "+hello", "",
  ].join("\n"));
  expect(page.querySelectorAll(".file-lines")).toHaveLength(3);
  expect([...page.querySelectorAll("h2")].map(node => node.textContent)).toEqual(["src/cart.ts +3 −2", "draft +0 −1", "fresh +1 −0"]);
  const rows = [...page.querySelectorAll(".diff-row")].map(node => [...node.children].map(cell => cell.textContent));
  expect(rows).toContainEqual(["12", "12", " ", "same"]);
  expect(rows).toContainEqual(["13", "", "−", "old"]);
  expect(rows).toContainEqual(["", "14", "+", "<img src=x>"]);
  expect(rows).toContainEqual(["", "33", "+", "after"]);
  expect(page.querySelector("img")).toBeNull();
  expect(page.textContent).toContain("\\ No newline at end of file");
});

test("a rename and a binary change have full-width file sections without encoded data", async () => {
  const page = await read(["diff --git a/old b/new", "similarity index 100%", "rename from old", "rename to new",
    "diff --git a/draw.png b/draw.png", "Binary files a/draw.png and b/draw.png differ",
    "diff --git a/add.png b/add.png", "new file mode 100644", "GIT binary patch", "literal 256", "EncodedData"].join("\n"));
  expect(page.querySelectorAll(".file-lines")).toHaveLength(3);
  expect(page.textContent).toContain("old → new");
  expect(page.textContent).toContain("Binary files a/draw.png and b/draw.png differ");
  expect(page.textContent).toContain("add.png");
  expect(page.textContent).not.toContain("EncodedData");
});

test("a patch preserves quoted paths, names with spaces and long line numbers", async () => {
  const page = await read([
    "diff --git a/before b/notes from today", "rename from before", "rename to notes from today",
    'diff --git "a/草稿-\\303\\251.txt" "b/草稿-\\303\\251.txt"', "@@ -100000 +100000 @@", "-old", "+new",
  ].join("\n"));
  expect([...page.querySelectorAll("h2")].map(node => node.textContent)).toEqual(["before → notes from today +0 −0", "草稿-é.txt +1 −1"]);
  expect(page.querySelector(".diff-row > span")?.textContent).toBe("100000");
});

test("a broken or truncated patch stays plain text and a shortened file states its full size", async () => {
  for (const text of ["<script>doNothing()</script>", "--- a/file\n+++ b/file\n@@ -4,2 +3,2 @@\n-one\n+two"]) {
    const page = await read(text, true);
    expect(page.querySelectorAll(".file-lines")).toHaveLength(1);
    expect(page.querySelector("script, .diff-row, h2")).toBeNull();
    expect(page.querySelector("pre")?.textContent).toBe(text);
    expect(page.textContent).toContain(fileSize(5242880));
  }
});

test("source and diff rows span the view and scroll sideways without a card", () => {
  const css = readFileSync(join(__dirname, "file-page.css"), "utf8");
  expect(css).not.toMatch(/border-radius:|box-shadow:|\.file-card|var\(--rise\)|var\(--pa-colw\)/);
  expect(css).toMatch(/\.file-source \{[^}]*overflow-y: auto/);
  expect(css).toMatch(/\.file-source h2 \{[^}]*border-block: var\(--hair\)/);
  expect(css).toMatch(/\.file-lines \{[^}]*overflow-x: auto/);
  expect(css).toMatch(/\.file-lines[^{}]*pre \{[^}]*white-space: pre;/);
  for (const color of ["err", "ok"]) expect(css).toContain(`var(--${color})`);
});

test("a readable file offers the other app before save only with the core's permission", async () => {
  const stage = document.body.appendChild(document.createElement("section"));
  stage.className = "room-side-thread";
  stage.innerHTML = '<header></header><div class="thread"></div><div class="room-thread-dock"></div>';
  const thread = stage.querySelector<HTMLElement>(".thread")!;
  const file = { id: "a".repeat(32) + ".txt", name: "memo.txt", mime: "text/plain" };
  thread.innerHTML = sentFileHTML(file);
  const pages = mountPages(thread, { place: () => false });
  for (const external of [true, false]) {
    api.core.mockResolvedValueOnce({ kind: "text", name: file.name, text: "Saved", external });
    thread.querySelector("button")!.click();
    await vi.waitFor(() => expect(stage.classList.contains("is-page")).toBe(true));
    const buttons = stage.querySelectorAll<HTMLButtonElement>("header .pgv-act");
    expect(buttons).toHaveLength(external ? 2 : 1);
    if (external) {
      buttons[0]!.click();
      expect(api.openAttachment).toHaveBeenCalledExactlyOnceWith(file.id);
    }
    buttons[buttons.length - 1]!.click();
    expect(api.saveAttachment).toHaveBeenCalledWith(file.id, file.name);
    stage.querySelector<HTMLButtonElement>("[data-page-back]")!.click();
    expect(stage.querySelector(".pgv-act")).toBeNull();
  }
  pages.dispose();
});

test.each([
  { route: "a named path", row: '<div data-path-member="7"><code tabindex="0" role="link" data-message-path="/work/a.txt">a.txt</code></div>', file: { path: "/work/a.txt", member_id: 7 } },
  { route: "a team chip", row: '<button data-act="team-file-open" data-path="/home/cua/team/a.txt">a.txt</button>', file: { path: "/home/cua/team/a.txt" } },
  { route: "a task artifact", row: '<button data-room-act="artifact-open" data-task="42" data-evidence="51">a.txt</button>', file: { path: "task-artifact:42:51" } },
  { route: "a library item", row: "", file: { member_id: 7, library_id: "delivered-file:n" } },
])("$route opens the shared file page and Back restores focus and the conversation's place", async ({ row, file }) => {
  const panel = document.body.appendChild(document.createElement("div"));
  panel.innerHTML = '<header class="mb-head"><div class="mb-head-l"></div><div class="ra-tools"></div></header><section class="ra-stage"><div class="ra-scroll"><div class="thread"></div></div></section><aside></aside>';
  const thread = panel.querySelector<HTMLElement>(".thread")!;
  thread.innerHTML = row;
  if (!row) panel.querySelector("aside")!.innerHTML = panelLibraryHTML({
    has_more: false, files: [{ id: "delivered-file:n", kind: "document", title: "a.txt", at_ms: 0, day: "" }],
  }, false, 0, "all", 7);
  const opener = panel.querySelector<HTMLElement>("code, .thread button, [data-panel-file]")!;
  const scroll = thread.parentElement!;
  scroll.scrollTop = 235;
  const pages = mountPages(thread, { fileRoot: panel, place: () => false });
  api.core.mockResolvedValueOnce({ kind: "text", name: "a.txt", text: "<test>", external: true });
  opener.click();
  expect(api.core).toHaveBeenCalledExactlyOnceWith("computer.file_view", file);
  await vi.waitFor(() => expect(panel.querySelector(".file-source")?.textContent).toBe("<test>"));
  expect(api.openTeamFile).not.toHaveBeenCalled();
  expect(api.openLibraryFile).not.toHaveBeenCalled();
  const actions = panel.querySelectorAll<HTMLButtonElement>(".pgv-act");
  expect(actions).toHaveLength(1);
  actions[0].click();
  if (file.library_id) expect(api.openLibraryFile).toHaveBeenCalledExactlyOnceWith(7, file.library_id);
  else expect(api.openTeamFile).toHaveBeenCalledExactlyOnceWith(file.path, file.member_id);
  panel.querySelector<HTMLButtonElement>("[data-page-back]")!.click();
  expect(document.activeElement).toBe(opener);
  expect(scroll.scrollTop).toBe(235);
  pages.dispose();
});

test("a folder or an external kind goes straight to its original opener", async () => {
  const stage = document.body.appendChild(document.createElement("div"));
  stage.className = "ra-stage";
  stage.innerHTML = '<div class="thread"><button data-act="team-file-open" data-path="/home/cua/team/folder"></button></div>';
  const pages = mountPages(stage.querySelector(".thread")!, { place: () => false });
  api.core.mockResolvedValueOnce({ kind: "external" });
  stage.querySelector("button")!.click();
  await vi.waitFor(() => expect(api.openTeamFile).toHaveBeenCalledExactlyOnceWith("/home/cua/team/folder", undefined));
  expect(stage.classList.contains("is-page")).toBe(false);
  pages.dispose();
});

test("a checked path in a read-only member conversation returns to that conversation on Escape", async () => {
  const { openConversation } = await import("./conversation-view");
  const parent = document.body.appendChild(document.createElement("section"));
  const opener = parent.appendChild(document.createElement("button"));
  const view = openConversation(parent, opener, {
    opener: "button", closed() {},
    draw: () => ({ key: "one", title: "Team", head: "Team",
      rows: '<li data-path-member="4"><code data-message-path="/work/read.txt">read.txt</code></li>' }),
  })!;
  const link = view.el.querySelector("code")!;
  await vi.waitFor(() => expect(link.getAttribute("role")).toBe("link"));
  api.core.mockResolvedValueOnce({ kind: "text", name: "read.txt", text: "Details", external: true });
  link.click();
  await vi.waitFor(() => expect(view.el.querySelector(".file-source")?.textContent).toBe("Details"));
  expect(view.el.querySelector("header [data-page-back]")).not.toBeNull();
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(view.el.isConnected).toBe(true);
  expect(document.activeElement).toBe(link);
  view.close();
});
