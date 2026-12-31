// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { inlineMarkdownHTML, messageClipboardHTML, messageHTML, messagePlainText, messageUrls, ownerMessageHTML, ownerTextHTML, partOfReply, replyContentHTML, replyTextParts, shortUrl } from "./message-content";
import { peerChatHTML } from "./peer-chat";
import type { HandoffView } from "./types";
import { mountPages } from "./page-card";
import { mountMessagePaths } from "./message-paths";
import { toaster } from "./ui";
import { t } from "./i18n";

const api = vi.hoisted(() => ({ checkMessagePaths: vi.fn(), core: vi.fn(), openTeamFile: vi.fn() }));
vi.mock("./api", () => api);
vi.mock("../shared/platform", async importOriginal => ({
  ...await importOriginal<typeof import("../shared/platform")>(),
  IS_MAC: false,
}));

test("authored Windows paths display as native paths in bare, code and Markdown forms", () => {
  const el = document.createElement("div");
  const text = 'Report /D:/Team/report.md, `D:/Team/notes.txt` and [folder](</D:/Team/Some Folder>).\n\n```\nD:/Team/example.txt\n```';
  el.innerHTML = messageHTML(text, "", true);
  expect([...el.querySelectorAll("code[data-message-path]")].map(code => code.textContent)).toEqual([
    "D:\\Team\\report.md", "D:\\Team\\notes.txt", "Some Folder",
  ]);
  expect(el.querySelector("pre code")?.textContent).toBe("D:/Team/example.txt");
  expect(el.querySelector('[role="link"]')).toBeNull();
  expect(messageHTML("Report /Users/me/report.md", "", true)).toContain(">/Users/me/report.md</code>");
});

test("a link to a file by its file:// address shows the path it names, which a table can wrap, never the raw link", () => {
  const el = document.createElement("div");
  const table = "| 量測項目 | 清理前 | 清理後 |\n| --- | --- | --- |\n" +
    "| Docker 虛擬磁碟（[Docker.raw](file:///Users/me/Library/Containers/com.docker.docker/Data/vms/0/data/Docker.raw)） | 19.33 GB | 14.45 GB |";
  el.innerHTML = replyContentHTML(table, "");
  expect(el.textContent).not.toContain("](file:");
  expect(el.textContent).not.toContain("file://");
  const path = el.querySelector<HTMLElement>(".message-table td code[data-message-path]");
  expect(path?.dataset.messagePath).toBe("/Users/me/Library/Containers/com.docker.docker/Data/vms/0/data/Docker.raw");
  expect(path?.closest("td")?.classList.contains("short")).toBe(false);
  expect(messageHTML("[報告](file:///Users/me/My%20Files/report.md)", "", true)).toContain('title="/Users/me/My Files/report.md">report.md</code>');
  expect(messageHTML("[D](file:///D:/Team/a.txt)", "", true)).toContain('title="D:\\Team\\a.txt">a.txt</code>');
  expect(messageHTML("[x](file://server/share/a.txt)", "", true)).not.toContain("data-message-path");
});

test("a file linked under its own name shows that name, with its whole path as the title and the press", () => {
  const el = document.createElement("div");
  el.innerHTML = messageHTML("實驗紀錄（[`.lab`](file:///Users/me/HeHe/.lab)）\n\n- [firebase-defines.json](file:///Users/me/HeHe/.lab/firebase-defines.json)、" +
    "[ios.xcconfig](file:///Users/me/HeHe/.lab/ios.xcconfig)\n- [Antigravity](file:///Users/me/Library/Application%20Support/Antigravity/)\n" +
    "- [uv 快取](file:///Users/me/.cache/uv)、[/Users/me/notes/a.md](file:///Users/me/notes/a.md)", "", true);
  const codes = [...el.querySelectorAll<HTMLElement>("code[data-message-path]")];
  expect(codes.map(code => code.textContent)).toEqual([".lab", "firebase-defines.json", "ios.xcconfig", "Antigravity", "uv", "a.md"]);
  expect(codes.map(code => code.dataset.messagePath)).toEqual(["/Users/me/HeHe/.lab", "/Users/me/HeHe/.lab/firebase-defines.json",
    "/Users/me/HeHe/.lab/ios.xcconfig", "/Users/me/Library/Application Support/Antigravity/", "/Users/me/.cache/uv", "/Users/me/notes/a.md"]);
  expect(codes.map(code => code.title)).toEqual(codes.map(code => code.dataset.messagePath));
  expect(el.textContent).toContain("uv 快取 uv");
  expect(el.textContent).not.toMatch(/\]\(|file:|%20|`/);
});

function checkedPaths(root: HTMLElement) {
  const stage = document.body.appendChild(document.createElement("div"));
  stage.className = "ra-stage";
  stage.append(root);
  const pages = mountPages(root, { place: () => false });
  mountMessagePaths(root)([root]);
  return { stage, dispose() { pages.dispose(); stage.remove(); } };
}

test("only a checked path becomes a plain-looking keyboard link with a quiet failure notice", async () => {
  const root = document.createElement("div");
  const path = "/sample/allowed/report.zip";
  const outside = "/sample/elsewhere/report.zip";
  root.innerHTML = `<div data-path-member="7">${messageHTML(`Report ${path} or ${outside}`, "report", true)}</div>`;
  api.checkMessagePaths.mockResolvedValue({ allowed: [path] });
  api.core.mockResolvedValue({ kind: "external" });
  api.openTeamFile.mockResolvedValue(undefined);
  const { dispose } = checkedPaths(root);
  const [inside, external] = root.querySelectorAll("code");
  expect(inside.getAttribute("role")).toBeNull();
  await Promise.resolve();
  expect(api.checkMessagePaths).toHaveBeenCalledWith(7, [path, outside]);
  expect(inside.getAttribute("role")).toBe("link");
  expect(inside.tabIndex).toBe(0);
  expect(inside.querySelector("mark")?.textContent).toBe("report");
  expect(inside.hasAttribute("title")).toBe(false);
  expect(inside.hasAttribute("data-tooltip")).toBe(false);
  expect(external.getAttribute("role")).toBeNull();
  expect(external.hasAttribute("tabindex")).toBe(false);
  external.click();
  expect(api.openTeamFile).not.toHaveBeenCalled();
  inside.click();
  await vi.waitFor(() => expect(api.openTeamFile).toHaveBeenCalledExactlyOnceWith(path, 7));

  const notice = vi.spyOn(toaster, "info").mockImplementation(() => {});
  try {
    api.openTeamFile.mockRejectedValueOnce(new Error("file unavailable"));
    inside.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(api.openTeamFile).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(notice).toHaveBeenCalledExactlyOnceWith(t("agent.pathUnavailable"), inside));
  } finally {
    notice.mockRestore();
    dispose();
  }

  const css = readFileSync(join(import.meta.dirname, "agent.css"), "utf8");
  const style = 'code[data-message-path][role="link"]';
  const hover = css.split(`${style}:is(:hover, :focus-visible) {`)[1]?.split("}")[0];
  expect(hover).toContain("cursor: pointer");
  expect(hover).toContain("text-decoration: underline");
  expect(hover).not.toMatch(/\bcolor:/);
  expect(css).toContain(`:root[data-keys] ${style}:focus-visible { outline: 2px solid var(--focus)`);
});

test("a file URL line range is shown in a reply and opens the checked path, and stays as typed in the owner's bubble", async () => {
  const path = "/sample/project/config.yml";
  const message = `[config.yml](file://${path}#L49-L70)`;
  const root = document.createElement("div");
  root.dataset.pathMember = "7";
  root.innerHTML = replyContentHTML(message);

  const owner = document.createElement("div");
  owner.innerHTML = ownerMessageHTML(message, "", []);
  expect.soft(root.textContent, "member reply").toBe("config.yml:49-70");
  expect.soft(owner.textContent, "owner message").toBe(message);

  const code = root.querySelector<HTMLElement>("code[data-message-path]");
  expect(code?.title).toBe(path);
  expect(code?.dataset.messagePath).toBe(path);
  expect(owner.querySelector("code")).toBeNull();

  api.checkMessagePaths.mockClear().mockResolvedValue({ allowed: [path] });
  api.core.mockClear().mockResolvedValueOnce({ kind: "code", name: "config.yml", text: "count: 5", language: "yaml", reveal: true });
  api.openTeamFile.mockClear();
  const { stage, dispose } = checkedPaths(root);
  await Promise.resolve();
  expect(api.checkMessagePaths).toHaveBeenCalledExactlyOnceWith(7, [path]);
  expect(code?.getAttribute("role")).toBe("link");
  code!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(api.core).toHaveBeenCalledExactlyOnceWith("computer.file_view", { member_id: 7, path });
  await vi.waitFor(() => expect(stage.querySelector(".file-source")?.textContent).toContain("count: 5"));
  expect(api.openTeamFile).not.toHaveBeenCalled();
  dispose();
});

test("a file URL with one line shows the file name and line", () => {
  const el = document.createElement("div");
  el.innerHTML = replyContentHTML("[Settings](file://localhost/sample/settings.yml#L49)");
  expect(el.textContent).toBe("Settings settings.yml:49");
  expect(el.querySelector("code")?.title).toBe("/sample/settings.yml");
});

test.each([
  ["L49C3", "config.yml:49"],
  ["L49C3-L70C6", "config.yml:49-70"],
])("a file URL accepts editor columns and shows the line numbers (%s)", (fragment, name) => {
  const el = document.createElement("div");
  el.innerHTML = replyContentHTML(`[config.yml](file:///sample/config.yml#${fragment})`);
  expect(el.textContent).toBe(name);
  expect(el.querySelector("code")?.title).toBe("/sample/config.yml");
});

test("a file URL decodes spaces and CJK before showing its name and line", () => {
  const el = document.createElement("div");
  const name = "\u66f8\u985e #1.md", path = `/sample/My Files/${name}`;
  el.innerHTML = replyContentHTML(`[${name}](file:///sample/My%20Files/%E6%9B%B8%E9%A1%9E%20%231.md#L10)`);
  expect(el.textContent).toBe(`${name}:10`);
  const code = el.querySelector<HTMLElement>("code[data-message-path]");
  expect(code?.title).toBe(path);
  expect(code?.dataset.messagePath).toBe(path);
});

test("a Windows file URL with a line uses the native drive path", () => {
  const el = document.createElement("div");
  el.innerHTML = replyContentHTML("[notes.txt](file:///C:/Sample/notes.txt#L10)");
  expect(el.textContent).toBe("notes.txt:10");
  const code = el.querySelector<HTMLElement>("code[data-message-path]");
  expect(code?.title).toBe("C:\\Sample\\notes.txt");
  expect(code?.dataset.messagePath).toBe("C:\\Sample\\notes.txt");
});

test("a plain file URL keeps its existing name and path", () => {
  const el = document.createElement("div");
  el.innerHTML = replyContentHTML("[notes.txt](file:///sample/notes.txt)");
  expect(el.textContent).toBe("notes.txt");
  const code = el.querySelector<HTMLElement>("code[data-message-path]");
  expect(code?.title).toBe("/sample/notes.txt");
  expect(code?.dataset.messagePath).toBe("/sample/notes.txt");
});

test.each([
  ["#anchor#L49", "config.yml"],
  ["?download=1", "config.yml"],
  ["?download=1#L49", "config.yml:49"],
])("a file URL ignores queries and fragments that do not name lines (%s)", (suffix, name) => {
  const el = document.createElement("div");
  el.innerHTML = replyContentHTML(`[config.yml](file:///sample/config.yml${suffix})`);
  expect(el.textContent).toBe(name);
  const code = el.querySelector<HTMLElement>("code[data-message-path]");
  expect(code?.title).toBe("/sample/config.yml");
  expect(code?.dataset.messagePath).toBe("/sample/config.yml");
});

test.each([
  "file:///sample/%GG.md#L49",
  "file://server/share/report.md",
  "file:////server/share/report.md",
  "file:///sample/%00.md",
])("an unreadable file URL leaves its readable label (%s)", url => {
  const el = document.createElement("div");
  el.innerHTML = replyContentHTML(`[\`report.md\`](${url})`);
  expect(el.textContent).toBe("report.md");
  expect(el.querySelector("a, [data-message-path]")).toBeNull();
});

test("a team file URL with a line keeps the team file opener", () => {
  const el = document.createElement("div");
  el.innerHTML = replyContentHTML("[config.yml](file:///home/cua/team/config.yml#L49)");
  const button = el.querySelector<HTMLElement>('[data-act="team-file-open"]');
  expect(button?.textContent).toBe("config.yml:49");
  expect(button?.dataset.path).toBe("/home/cua/team/config.yml");
  expect(button?.title).toBe("/home/cua/team/config.yml");
});

test("URLs stop at CJK punctuation, and a bare link is a chip that says its short address", () => {
  const url = "https://www.cwa.gov.tw/V8/C/P/Typhoon/TY_WARN.html?lang=zh-TW&full=1";
  const text = `《答。${url}（颱風警報）。「https://example.com/a_(b)」》`;
  expect(messageUrls(text)).toEqual([url, "https://example.com/a_(b)"]);
  const el = document.createElement("div"); el.innerHTML = messageHTML(text);
  expect([...el.querySelectorAll("a")].map(a => a.dataset.url)).toEqual(messageUrls(text));
  expect([...el.querySelectorAll("a")].map(a => a.textContent)).toEqual(["cwa.gov.tw/V8/C/P/Typhoon/TY_WARN.html", "example.com/a_(b)"]);
  expect(el.querySelector("a")!.classList.contains("link-chip")).toBe(true);
  expect(el.querySelector("a")!.getAttribute("href")).toBe(url);
  expect(el.querySelector("a")!.classList.contains("message-link")).toBe(true);
  expect(el.querySelector("a")!.hasAttribute("title")).toBe(false);
  expect(el.querySelector("a")!.hasAttribute("aria-label")).toBe(false);
  expect(el.textContent).toContain("（颱風警報）。");
});

test("a link to a file on a computer shows its label and the file's name, never the markdown or the folders around it", () => {
  const el = document.createElement("div");
  el.innerHTML = messageHTML("檔案在 [index.html](/home/cua/team/office/index.html)，也可以用 [報告](C:\\Users\\me\\report.pdf)。", "", true);
  expect(el.textContent).toBe("檔案在 index.html，也可以用 報告 report.pdf。");
  expect(el.querySelectorAll("code")).toHaveLength(1);
  expect(el.querySelector("a")).toBeNull();
});

test("a link in <...> or with a title is read as CommonMark reads it, whatever model wrote it", () => {
  const el = document.createElement("div");
  el.innerHTML = messageHTML('[開啟新聞課](<D:\\Lessons\\daily lesson.html>) 與 [範本](<D:\\x\\template.html> "範本")，來源 [NHK](https://www3.nhk.or.jp/news/ "NHK")。', "", true);
  expect(el.textContent).toBe("開啟新聞課 daily lesson.html 與 範本 template.html，來源 NHK。");
  expect(el.innerHTML).not.toContain("](");
  expect([...el.querySelectorAll("code")].map(code => code.textContent)).toEqual(["daily lesson.html", "template.html"]);
  expect(el.querySelector("a")!.dataset.url).toBe("https://www3.nhk.or.jp/news/");
});

test("a file in the team folder is a real button that opens it, however the reply wrote its path", () => {
  const el = document.createElement("div");
  el.innerHTML = messageHTML("看 [頁面](/home/cua/team/office/index.html) 和 `/home/cua/team/office/check.png`，不是 `/home/cua/workspace/a.png`。", "", true);
  const buttons = [...el.querySelectorAll<HTMLButtonElement>('button[data-act="team-file-open"]')];
  expect(buttons.map(button => button.dataset.path)).toEqual(["/home/cua/team/office/index.html", "/home/cua/team/office/check.png"]);
  expect(buttons.map(button => button.textContent)).toEqual(["index.html", "check.png"]);
  expect(buttons[0].type).toBe("button");
  expect(el.querySelector("code")!.textContent).toBe("/home/cua/workspace/a.png");
});

test("a long bare link says its short address on screen, opens its whole address and copies it whole, once", () => {
  const url = "https://example.com/" + "a".repeat(60) + "?secret=full#target";
  const el = document.createElement("div"); el.innerHTML = messageHTML(`See ${url}（資料）`);
  expect(el.querySelector("a")!.textContent).toBe("example.com/…/" + "a".repeat(31) + "…");
  expect(el.querySelector("a")!.dataset.url).toBe(url);
  expect(messagePlainText(`See ${url}（資料）`, true)).toBe(`See ${url}（資料）`);
});

test("a link with its own label keeps the label and copies as label plus address", () => {
  const el = document.createElement("div");
  el.innerHTML = messageHTML("[官網](https://example.com/a?x=1)", "", true);
  expect(el.querySelector("a")!.textContent).toBe("官網");
  expect(messagePlainText("看 [官網](https://example.com/a?x=1)", true)).toBe("看 官網 (https://example.com/a?x=1)");
});

test("shortUrl still names a page by host and path, capped at 32 characters, for the places that need a short name", () => {
  expect(shortUrl("https://example.com/forecast?city=Taipei#today")).toBe("example.com/forecast");
  expect(shortUrl("https://example.com/?city=Taipei#today")).toBe("example.com");
  const url = "https://example.com/" + "a".repeat(60) + "?secret=full#target";
  expect(shortUrl(url)).toBe("example.com/" + "a".repeat(19) + "…");
  expect(shortUrl(url)).toHaveLength(32);
});

test("an unclosed link label cannot swallow a later link or list item", () => {
  const el = document.createElement("div");
  el.innerHTML = messageHTML("1. [Unfinished [Vendor](https://example.com/)\n2. Keep reading.", "", true);
  expect(el.querySelector("a")?.textContent).toBe("Vendor");
  expect(el.querySelector("li")?.textContent).toBe("Unfinished Vendor");
  expect(el.querySelector("li:last-child")?.textContent).toBe("Keep reading.");
  el.innerHTML = messageHTML("[Draft](https://example.com/path\n\nAfter the draft.", "", true);
  expect(el.querySelector("p:last-child")?.textContent).toBe("After the draft.");
});

test("a code fence at end of reply keeps all source readable", () => {
  const el = document.createElement("div");
  el.innerHTML = messageHTML('Before\n\n```json\n{"text":"Example"}\nmore source', "", true);
  expect(el.querySelector("p")?.textContent).toBe("Before");
  expect(el.querySelector("pre code")?.textContent).toBe('{"text":"Example"}\nmore source');
});

test("reply markdown renders lists, emphasis, breaks and copyable code without interpreting HTML", () => {
  const el = document.createElement("div");
  el.innerHTML = messageHTML('**bold** and *italic* with `a < b`\nnext\n\n- one\n- two\n\n1. first\n2. second\n\n```js\n<script>alert(1)</script>\n```\n<img src=x onerror=alert(1)>\n[bad](javascript:alert(1))\n[site](https://example.com/a?x=1&y=2)', "", true);
  expect(el.querySelector("strong")?.textContent).toBe("bold");
  expect(el.querySelector("em")?.textContent).toBe("italic");
  expect(el.querySelectorAll("ul li")).toHaveLength(2);
  expect(el.querySelectorAll("ol li")).toHaveLength(2);
  expect(el.querySelector("br")).not.toBeNull();
  expect(el.querySelector("pre code")?.textContent).toBe("<script>alert(1)</script>");
  expect(el.querySelector('[data-act="copy-code"]')).not.toBeNull();
  expect(el.querySelector("script,img,[onerror]")).toBeNull();
  expect(el.querySelectorAll("a")).toHaveLength(1);
  expect(el.querySelector("a")?.dataset.url).toBe("https://example.com/a?x=1&y=2");
  expect(messageUrls('`https://code.example`\n```\nhttps://code.example\n```\n[site](https://example.com)')).toEqual(["https://example.com/"]);
});

const IDENTIFIERS = "請用 connections_list 查詢，回報 your_connections 與 COMPOSIO_SEARCH_TOOLS、COMPOSIO_MULTI_EXECUTE_TOOL，再讀 GMAIL_GET_PROFILE 和 GOOGLESHEETS_GET_SPREADSHEET_INFO 的 spreadsheet_id";

test("an underscore inside a word is never emphasis: identifiers keep their underscores and nothing turns italic", () => {
  const el = document.createElement("div");
  for (const html of [messageHTML(IDENTIFIERS, "", true), replyContentHTML(IDENTIFIERS)]) {
    el.innerHTML = html;
    expect(el.querySelector("em, strong")).toBeNull();
    expect(el.textContent).toBe(IDENTIFIERS);
  }
  for (const text of ["connections_list your_connections COMPOSIO_SEARCH_TOOLS spreadsheet_id", "用connections_list查詢，回報your_connections", "中文_list_中文", "a_b_c_d", "snake__case__name and my_module__init__x"]) {
    el.innerHTML = messageHTML(text, "", true);
    expect(el.querySelector("em, strong")).toBeNull();
    expect(el.textContent).toBe(text);
  }
});

test("the owner's own words and a message handed between members show their underscores as written", () => {
  const el = document.createElement("div");
  el.innerHTML = ownerTextHTML(IDENTIFIERS, "", []);
  expect(el.querySelector("em")).toBeNull();
  expect(el.textContent).toBe(IDENTIFIERS);
  const task = { task_id: 9, source_turn_id: 1, work_turn_id: 2, member_id: 3, member_name: "行銷", from_member_id: 4, stage_id: "s", mode: "work", state: "done", reason: null,
    created_at_ms: 1000, ready_at_ms: 1000, dispatch_policy: "immediate", request: IDENTIFIERS, result: "已查 connections_list 與 your_connections", evidence: [] } as HandoffView;
  el.innerHTML = peerChatHTML(4, [task], (id, fallback) => ({ name: fallback || String(id), face: "", accent: "#000" }), 2000);
  expect(el.querySelector(".peer-thread em")).toBeNull();
  const said = [...el.querySelectorAll(".message-text")].map(node => node.textContent);
  expect(said).toEqual([IDENTIFIERS, "已查 connections_list 與 your_connections"]);
});

test("emphasis between word boundaries still works beside identifiers", () => {
  const el = document.createElement("div");
  el.innerHTML = messageHTML("_real_ and **bold** and *star* and __loud__ and 這是，_重點_，也有 snake_case 與 _again_ 以及 **用 your_connections 查**", "", true);
  expect([...el.querySelectorAll("em")].map(node => node.textContent)).toEqual(["real", "star", "重點", "again"]);
  expect([...el.querySelectorAll("strong")].map(node => node.textContent)).toEqual(["bold", "loud", "用 your_connections 查"]);
  expect(el.textContent).toContain("snake_case");
  el.innerHTML = messageHTML("_one_two_ and (_in parentheses_) and `a_b` and [x_y](https://example.com/a_b_c)", "", true);
  expect([...el.querySelectorAll("em")].map(node => node.textContent)).toEqual(["one_two", "in parentheses"]);
  expect(el.querySelector("code")?.textContent).toBe("a_b");
});

function drawn(text: string): HTMLElement {
  const el = document.createElement("div");
  el.innerHTML = replyContentHTML(text, "");
  return el;
}

test("inline HTML in a reply: a line break in a table cell and in a list item is a line break, never the tag", () => {
  const el = drawn("| Stage | Plan |\n| --- | --- |\n| **Stage 1: today**<br>Hand-over and the first sample<br/>Second line<BR />Third line | ok |\n\n- First<br>second part\n- Next item");
  const cell = el.querySelector("td")!;
  expect(cell.querySelectorAll("br")).toHaveLength(3);
  expect(cell.querySelector("strong")?.textContent).toBe("Stage 1: today");
  expect(cell.innerHTML).toContain("</strong><br>Hand-over");
  expect(el.querySelector("li")?.innerHTML).toBe("First<br>second part");
  expect(el.textContent).not.toMatch(/<\/?br/i);
});

test("inline HTML in a reply: each allowed tag is drawn as itself with every attribute dropped", () => {
  const pairs: [string, string][] = [
    ["b", "strong"], ["strong", "strong"], ["i", "em"], ["em", "em"], ["u", "u"], ["s", "del"], ["del", "del"], ["strike", "del"],
    ["ins", "ins"], ["mark", "mark"], ["sub", "sub"], ["sup", "sup"], ["kbd", "kbd"], ["small", "small"],
  ];
  for (const [written, drawnAs] of pairs) {
    const el = drawn(`before <${written.toUpperCase()} class="x" onclick="alert(1)" style="color:red">word</${written}> after`);
    const node = el.querySelector(`.message-text ${drawnAs}`)!;
    expect(node.textContent, written).toBe("word");
    expect([...node.attributes].map(attribute => attribute.name).filter(name => name !== "class"), written).toEqual([]);
    expect(el.textContent, written).toBe("before word after");
  }
  expect(drawn("x <code>a &lt; b</code> y").querySelector("code")?.textContent).toBe("a < b");
  expect(drawn("<b>bold and <i>italic</i> and `code`</b>").querySelector("strong")?.innerHTML).toBe("bold and <em>italic</em> and <code>code</code>");
});

test("inline HTML in a reply: a rule on its own line is a rule, and a toggle with its summary stays a toggle", () => {
  const el = drawn("above\n\n<hr>\n\n<HR />\n\nbelow\n\n<details>\n<summary>More<br>words</summary>\n\nHidden <b>body</b>\n</details>");
  expect(el.querySelectorAll(".message-text hr")).toHaveLength(2);
  expect(el.querySelector("details summary")?.innerHTML).toBe("More<br>words");
  expect(el.querySelector("details .details-body strong")?.textContent).toBe("body");
  expect(el.textContent).not.toContain("<");
});

test("inline HTML in a reply: an unknown, unpaired or unsafe tag stays visible as escaped text", () => {
  const samples = [
    "<script>alert(1)</script>", "<img src=x onerror=alert(1)>", "<style>p { color: red }</style>",
    '<iframe src="https://example.com/"></iframe>', '<object data="https://example.com/"></object>',
    '<embed src="https://example.com/">', '<form action="https://example.com/"><input type="text"></form>',
    '<unknown data-url="https://example.com/">box</unknown>', "an unpaired <b>bold", "a closing </b> alone",
  ];
  for (const sample of samples) {
    const el = drawn(sample);
    expect(el.querySelector("script, style, img, a, iframe, object, embed, form, input, unknown, strong, [onerror]"), sample).toBeNull();
    expect(el.textContent, sample).toBe(sample);
    expect(messageUrls(sample), sample).toEqual([]);
  }
  expect(drawn("<script>alert(1)</script>").textContent).toBe("<script>alert(1)</script>");
  expect(drawn("a closing </b> alone").textContent).toBe("a closing </b> alone");
  expect(drawn("<img src=x onerror=alert(1)>").textContent).toBe("<img src=x onerror=alert(1)>");
});

test("inline HTML in a reply: nesting stays balanced and no source tag text is copied through", () => {
  const html = replyContentHTML("<b>one <b>two</b> three</b> <i>open <b>x</i> y</b>", "");
  const el = document.createElement("div"); el.innerHTML = html;
  expect(el.querySelector("strong strong")?.textContent).toBe("two");
  expect(el.querySelector("em")).toBeNull();
  for (const tag of ["strong", "em"]) expect(html.split(`<${tag}>`).length, tag).toBe(html.split(`</${tag}>`).length);
  expect(replyContentHTML('<b data-x="1" onmouseover="x()">w</b>', "")).not.toMatch(/onmouseover|data-x/);
});

test("inline HTML in a reply: code, inline or fenced, keeps a tag as its text", () => {
  const el = drawn("Use `<br>` and `<b>x</b>` here.\n\n```html\n<b>x</b><br>\n```\n\n| a |\n| --- |\n| `<br>` |");
  expect([...el.querySelectorAll(".message-text code")].filter(code => !code.closest("pre")).map(code => code.textContent)).toEqual(["<br>", "<b>x</b>", "<br>"]);
  expect(el.querySelector("pre code")?.textContent).toBe("<b>x</b><br>");
  expect(el.querySelectorAll("br, strong")).toHaveLength(0);
});

test("inline HTML in the owner's own bubble stays as typed, but for the underline", () => {
  const el = document.createElement("div");
  el.innerHTML = ownerMessageHTML("a<br>b <b>c</b> <u>d</u> &amp;", "", []);
  expect(el.textContent).toBe("a<br>b <b>c</b> d &amp;");
  expect(el.querySelector("br, strong")).toBeNull();
  expect(el.querySelector("u")?.textContent).toBe("d");
});

test("a reply shows an HTML entity as its character, in words, cells and labels, but not in code", () => {
  const el = drawn("A&nbsp;B &amp; C &lt;tag&gt; it&#39;s &mdash; &#x2014; &copy; &bogus; &#1;\n\n| &amp; |\n| --- |\n| [R&amp;D](https://example.com/) |\n\n`&amp;`");
  expect(el.querySelector(".message-text > :first-child")?.textContent).toBe("A B & C <tag> it's — — © &bogus; &#1;");
  expect(el.querySelector("th")?.textContent).toBe("&");
  expect(el.querySelector("td")?.textContent).toBe("R&D");
  expect(el.querySelector("code")?.textContent).toBe("&amp;");
  expect(el.querySelector("tag")).toBeNull();
});

test("an autolink in angle brackets is the link without its brackets, an e-mail one a mail link", () => {
  const el = drawn("See <https://example.com/docs> and <user@example.com> now, and <https://example.com/a?b=1&c=2>.");
  const links = [...el.querySelectorAll<HTMLElement>("a.message-link")];
  expect(links.map(a => a.dataset.url)).toEqual(["https://example.com/docs", "mailto:user@example.com", "https://example.com/a?b=1&c=2"]);
  expect(el.textContent).not.toMatch(/[<>]/);
  expect(el.textContent).toContain("and user@example.com now");
  expect(messageUrls("<https://example.com/docs>")).toEqual(["https://example.com/docs"]);
});

test("other forms of a reply read as words: bold with a colon or CJK punctuation, a numbered list in a cell, a code span with a pipe", () => {
  const el = drawn("**階段一：今天**後面 and **Note:** text and **「重點」**，next\n\n| Step | Code |\n| --- | --- |\n| 1. First<br>2. Second<br>3. Third | `a\\|b` and `x|y` |");
  expect([...el.querySelectorAll(".message-text strong")].map(node => node.textContent)).toEqual(["階段一：今天", "Note:", "「重點」"]);
  expect(el.textContent).not.toContain("**");
  const cells = el.querySelectorAll("td");
  expect(cells).toHaveLength(2);
  expect(cells[0].innerHTML).toBe("1. First<br>2. Second<br>3. Third");
  expect([...cells[1].querySelectorAll("code")].map(code => code.textContent)).toEqual(["a|b", "x|y"]);
});

test("a list goes on over a blank line, its items equally far apart, and a number that starts over starts a new list", () => {
  const lists = (text: string): string[][] => [...drawn(text).querySelectorAll("ul, ol")].map(list => [...list.children].map(item => item.className || "item"));
  expect(lists("1. a\n\n2. b\n3. c")).toEqual([["item", "is-apart", "item"]]);
  expect(lists("- a\n\n\n- [x] b\n\n  1. c\n\n  2. d\n\n- e")).toEqual([["item", "message-task is-apart", "is-apart"], ["item", "is-apart"]]);
  expect(lists("1. a\n2. b\n\n1. c")).toEqual([["item", "item"], ["item"]]);
  expect(lists("1. a\n\n- b\n\nwords\n\n- c")).toEqual([["item"], ["item"], ["item"]]);
  const agent = readFileSync("src/main/agent.css", "utf8"), rich = readFileSync("src/main/message-rich.css", "utf8");
  expect(agent).toContain(".message-text :is(ul, ol):has(> .is-apart) > li + li:not(:is(.ans, .message-details) li) { margin-block-start: 0.5em; }");
  expect(rich).toContain(":is(.ans, .message-details) .message-text li + li { margin-block-start: var(--sp-2); }");
  expect(rich).not.toMatch(/\.is-apart/);
});

test("a date, a version and a case number are one word each, in a reply and in the owner's bubble", () => {
  const words = "v1.12.0-0 ships 2026-12-18, see **AB-133** for a built-in follow-up -5 a6eff224-8a85-48a8-aa6c-d2deefb9e214";
  const owner = document.createElement("div");
  owner.innerHTML = ownerMessageHTML(words, "", []);
  for (const el of [drawn(words), owner])
    expect([...el.querySelectorAll(".whole-word")].map(word => word.textContent)).toEqual(["v1.12.0-0", "2026-12-18", "AB-133"]);
});

test("a phone number with its area code in brackets is one word", () => {
  const owner = document.createElement("div"), words = "電話 (02) 2345-6789，或 (555) 010-9999。上午(3) 場 (2026) 12 人";
  owner.innerHTML = ownerMessageHTML(words, "", []);
  for (const el of [drawn(words), owner])
    expect([...el.querySelectorAll(".whole-word")].map(word => word.textContent)).toEqual(["(02) 2345-6789", "(555) 010-9999"]);
});

test("words, a table and code are one bubble and one copy, a picture parts them, and only a piece that shares its reply offers the whole", () => {
  const table = "| Gym | Fee |\n| --- | --- |\n| A | 988 |", code = "```sh\nls\n```", picture = "![map](https://images.example/map.png)", row = '<div class="message-actions"></div>';
  const reply = (text: string): HTMLElement => { const message = document.createElement("div"); message.className = "chat-message"; message.innerHTML = replyContentHTML(text, "", undefined, undefined, row, row); return message; };
  const mixed = reply(`Fees:\n\n${table}\n\n${code}\n\n${picture}\n\nDone`);
  const bubbles = [...mixed.querySelectorAll(":scope > .ans-line > .ans")];
  expect(bubbles.map(bubble => [...bubble.querySelectorAll(".rich-block")].map(block => block.className.split(" ")[1]))).toEqual([["message-table", "message-code"], []]);
  const parts = replyTextParts(`Fees:\n\n${table}\n\n${code}\n\n${picture}\n\nDone`);
  expect(parts).toHaveLength(bubbles.length);
  expect(parts[0]).toContain(table);
  expect(parts[0]).toContain(code);
  expect(parts[1]!.trim()).toBe("Done");
  const offers = (text: string, selector: string): boolean => { const message = reply(text); return partOfReply(message.querySelector(selector), message); };
  expect(offers(`Fees:\n\n${table}`, "td")).toBe(true);
  expect(offers(`Fees:\n\n${table}`, "p")).toBe(false);
  expect(offers(table, "td")).toBe(false);
  expect(offers(code, "pre")).toBe(false);
  expect(offers(`Fees:\n\n${picture}`, "p")).toBe(true);
  expect(partOfReply(null, mixed)).toBe(false);
  const owner = document.createElement("div");
  owner.className = "chat-message owner-message";
  owner.innerHTML = `<div class="bubble"><div class="message-text">${ownerMessageHTML(`${code}\n\nand\n\n${code}`, "", [])}</div></div>`;
  expect(partOfReply(owner.querySelector("pre"), owner)).toBe(true);
  owner.querySelector(".message-text")!.replaceChildren(owner.querySelector(".message-code")!);
  expect(partOfReply(owner.querySelector("pre"), owner)).toBe(false);
});

test("the copy of one bubble keeps its blocks apart: tables, the words after one and lists never run into each other", () => {
  const table = "| Gym | Fee |\n| --- | --- |\n| A | 988 |", picture = "![map](https://images.example/map.png)";
  const copied = (text: string): Element => { const page = document.createElement("div"); page.innerHTML = messageClipboardHTML(replyTextParts(`${text}\n\n${picture}\n\nDone`)[0]!); return page; };
  expect([...copied(`${table}\n\n${table}`).querySelectorAll("table")].map(item => item.rows.length)).toEqual([2, 2]);
  const words = copied(`${table}\n\nUse a | b here`);
  expect(words.querySelector("table")!.rows).toHaveLength(2);
  expect(words.querySelector("p")!.textContent).toBe("Use a | b here");
  expect([...copied("- one\n- two\n\n- [ ] do\n- [x] done").querySelectorAll("ul")].map(list => list.querySelectorAll("li").length)).toEqual([2, 2]);
});

test("copying a reply turns a line break tag into a new line and keeps the words", () => {
  expect(messagePlainText("one<br>two <b>three</b> &amp; four", true)).toBe("one\ntwo three & four");
});

test("reply HTML links share Markdown chips and refuse other destinations", () => {
  for (const url of ["http://example.com/a", "https://example.com/a", "mailto:help@example.com?subject=Hello%20there"]) {
    const html = drawn(`<a href="${url}" class="sample" target="_self" onclick="sample()">R&amp;D</a>`);
    const md = drawn(`[R&amp;D](${url})`);
    expect(html.querySelector("a")?.outerHTML).toBe(md.querySelector("a")?.outerHTML);
    expect(html.querySelector("a")?.dataset.url).toBe(url);
  }
  const nested = drawn('<a href="https://example.com/"><strong>Bold</strong> and <em>emphasis</em></a>');
  expect(nested.querySelector("a .link-name")?.innerHTML).toBe("<strong>Bold</strong> and <em>emphasis</em>");
  expect(drawn('<a href="https://example.com/?a=1&amp;b=2">Link</a>').querySelector("a")?.dataset.url).toBe("https://example.com/?a=1&b=2");
  for (const href of ["jav&#x61;script:alert(1)", "data:text/plain,example", "file:///sample", "//example.com/", "mailto://example.com", "mailto://[invalid", "mailto:help@example.com?subject=%0D%0Aheader"]) {
    const el = drawn(`<a href="${href}">See https://example.com/</a>`);
    expect(el.querySelector("a"), href).toBeNull();
    expect(el.textContent, href).toBe("See https://example.com/");
  }
  expect(messageUrls("[Mail](mailto:help@example.com)")).toEqual([]);
});

test("a file chip that opens its line stands on the words' line, and one among words keeps its space", () => {
  const css = readFileSync(join(__dirname, "agent.css"), "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain("\n.btn.team-file.is-leading { margin-inline-start: 0; }\n.room-report-files > .btn.team-file { margin: 0; }\n");
  const host = document.createElement("div");
  host.innerHTML = inlineMarkdownHTML("`/home/cua/team/a.pdf` then `/home/cua/team/b.pdf`");
  expect([...host.querySelectorAll(".team-file")].map(chip => chip.classList.contains("is-leading"))).toEqual([true, false]);
});

test.each([
  ["路徑：/var/log/a.txt", ["/var/log/a.txt"]],
  ["好了，/tmp/out 在這裡", ["/tmp/out"]],
  ["完成。/tmp/out", ["/tmp/out"]],
  ["第一個：/Users/sample/a，第二個 /Users/sample/b", ["/Users/sample/a", "/Users/sample/b"]],
  ["【/tmp/x】「/tmp/y」、/tmp/z！/tmp/w？/tmp/v；/tmp/u", ["/tmp/x", "/tmp/y", "/tmp/z", "/tmp/w", "/tmp/v", "/tmp/u"]],
  ["放在:C:\\Temp", []],
  ["放在：C:\\Temp", ["C:\\Temp"]],
  ["💾/tmp/out", ["/tmp/out"]],
  ["看 (/tmp/a) 和 \"/tmp/b\"", ["/tmp/a", "/tmp/b"]],
  ["and/or", []],
  ["和/或", []],
  ["2026/12/24 與 12/24", []],
  ["1/2 杯，３/４", []],
  ["16:9 與 3:/4", []],
  ["www.example.com/a/b", []],
  ["mail@example.com/x", []],
  ["相對的 ./src 或 ../src 或 ~/notes", []],
  ["src/main/app.ts", []],
  ["a_/b a-/b a%/b k=/v a&/b", []],
  ["加減 +/- 與 C#/.NET、NT$/月、€/kg", []],
  ["(s)/he、[1]/2、</div>、…/components", []],
  ["ใน/tmp", []],
])("a bare path begins after anything that no word or address joins to it: %s", (words, paths) => {
  const el = document.createElement("div");
  el.innerHTML = messageHTML(words, "", true);
  expect([...el.querySelectorAll("code")].map(code => code.textContent)).toEqual(paths);
});

test.each([
  ["指派給：kim@example.com", "kim@example.com"],
  ["寄給kim.lee+a@mail.example.co.uk就好", "kim.lee+a@mail.example.co.uk"],
  ["Write to kim_lee@example.com.", "kim_lee@example.com"],
  ["（kim@example.com）、", "kim@example.com"],
  ["**kim@example.com**: done", "kim@example.com"],
  ["mail:kim@example.com, then", "kim@example.com"],
  ["| a |\n| - |\n| kim@example.com |", "kim@example.com"],
])("a bare mail address in a reply is a mail link and copies as the address: %s", (words, address) => {
  const el = document.createElement("div"); el.innerHTML = replyContentHTML(words);
  const [a, ...more] = [...el.querySelectorAll<HTMLElement>("a.message-link")];
  expect(more).toEqual([]);
  expect([a!.dataset.url, a!.textContent]).toEqual([`mailto:${address}`, address]);
  expect(a!.querySelector(".link-mark")).toBeNull();
  const copied = messagePlainText(words, true);
  expect(copied).toContain(address);
  expect(copied).not.toContain("mailto:");
});

test.each([
  "`kim@example.com`", "```\nkim@example.com\n```", "ask @kim about it", "user@localhost and a@b", "git@example.com:org/repo.git",
  "mail@example.com/x", "é@example.com", "mailto:kim@example.com", "kim@example.c", "kim@-example.com",
])("no mail link is made of %s", words => {
  const el = document.createElement("div"); el.innerHTML = replyContentHTML(words);
  expect(el.querySelector('a[data-url^="mailto:"]')).toBeNull();
});

test("an address inside a link or a web address stays part of it, and the owner's bubble keeps it plain", () => {
  const el = document.createElement("div");
  el.innerHTML = replyContentHTML("https://user@example.com https://user:pass@example.com https://example.com/?to=kim@example.com [kim@example.com](https://example.com/x) <a href=\"https://example.com\">kim@example.com</a>");
  expect(el.querySelector('a[data-url^="mailto:"]')).toBeNull();
  expect(el.querySelector("a a")).toBeNull();
  const labelled = replyContentHTML("[kim@example.com](mailto:kim@example.com)");
  expect(labelled.match(/<a /g)).toHaveLength(1);
  expect(messagePlainText("[kim@example.com](mailto:kim@example.com)", true)).toBe("kim@example.com");
  const owner = document.createElement("div"); owner.innerHTML = ownerMessageHTML("指派給：kim@example.com <kim@example.com>", "", []);
  expect(owner.querySelector("a")).toBeNull();
  expect(owner.textContent).toBe("指派給：kim@example.com <kim@example.com>");
});
