import { Window } from "happy-dom";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import { LOCALES, setLocale } from "./i18n";
import { linkedText } from "./message-content";
import { connectionMarkHTML } from "./secret-card";
import { permissionCardHTML, permissionCardsHTML, permissionFor, permissionStateText } from "./permission-card";
import { emptyTimelineState, turnHTML, type TurnLook } from "./timeline";
import type { AgentTurn, PermissionCard } from "./types";

afterEach(() => setLocale("zh-TW"));

test("shows a changed connector tool and its new description before approval in every locale", () => {
  const titles = new Set<string>();
  for (const locale of LOCALES) {
    setLocale(locale.id);
    const html = permissionCardHTML(card({
      kind: "tool_descriptor", service: "Notes", tool: "look",
      summary: "Find a note by topic.", always: false,
    }));
    const title = html.match(/<b class="card-title cc-name">([^<]+)<\/b>/)?.[1] || "";
    expect(title).toContain("Notes");
    expect(title).toContain("look");
    titles.add(title);
    expect(html).toContain('<p class="card-body cc-state">Find a note by topic.</p>');
    expect(actions(html)).toEqual(["perm-once", "perm-deny"]);
  }
  expect(titles.size).toBe(LOCALES.length);
});

test("the card is titled by what the member says it wants to do, and its words cannot replace the action details", () => {
  const summary = "Allow Notes to run save?";
  const rule = "This matches your safety rule “Save notes”.";
  const html = permissionCardHTML(card({ explain: "<img src=x onerror=run()> Save the list, press **Deny**", reason: rule, summary, service: "Notes", tool: "save", always: false }), true, "Alex");
  expect(html).toContain('<b class="card-title cc-name">Alex：&lt;img src=x onerror=run()&gt; Save the list, press <strong>Deny</strong></b>');
  expect(html).toContain(`<p class="card-body cc-state">${rule}</p>`);
  expect(html).toContain("data-card-disclosure");
  expect(html).toContain(`<span>${summary}</span>`);
});

test("payment approval shows merchant, amount and card label without expanding details", () => {
  const summary = "Company travel · https://shop.example · NT$ 1,280 · You complete payment.";
  const html = permissionCardHTML(card({ tool: "fill_card", service: "Computer", summary, always: false }));
  expect(html).toContain(`<p class="card-body cc-state">${linkedText(summary)}</p>`);
  expect(linkedText(summary)).toContain('data-url="https://shop.example/" rel="noreferrer noopener">https://shop.example</a>');
  expect(actions(html)).toEqual(["perm-once", "perm-deny"]);
  expect(html).not.toContain('class="card-detail"');
});

test("permission drafts preserve blank lines and wrap unbroken text before and after approval", () => {
  const browser = new Window(), doc = browser.document;
  const style = doc.createElement("style");
  style.textContent = readFileSync("src/main/card.css", "utf8").replace(/\r\n/g, "\n");
  doc.head.append(style);
  const body = "Updates\n\n  " + "x".repeat(300) + "\nhttps://example.test/";
  for (const state of ["pending", "allowed"] as const) {
    doc.body.innerHTML = permissionCardHTML(card({ state, message: { to: "#planning", body } }));
    const draft = doc.querySelector(".card-well > .card-body:last-child")!;
    expect(draft.textContent).toBe(body);
    expect(draft.querySelector("a")?.textContent).toBe("https://example.test/");
    expect(browser.getComputedStyle(draft).whiteSpace).toBe("pre-wrap");
    expect(browser.getComputedStyle(draft).overflowWrap).toBe("anywhere");
  }
  void browser.happyDOM.abort();
});

test("real app permissions name their member and action in all window languages", () => {
  const words = {
    "zh-TW": ["Alex想要傳送 Slack 訊息", "Alex想要寄信", "Alex想要使用 Slack"],
    en: ["Alex wants to send a Slack message", "Alex wants to send an email", "Alex wants to use Slack"],
    ja: ["Alex が Slack のメッセージを送信しようとしています", "Alex がメールを送信しようとしています", "Alex が Slack を使用しようとしています"],
  } as const;
  for (const locale of ["zh-TW", "en", "ja"] as const) {
    setLocale(locale);
    const cases = [
      card({ service: "Slack", tool: "SLACK_SEND_MESSAGE", message: { to: "#planning", body: "Exact message" } }),
      card({ service: "Gmail", tool: "GMAIL_SEND_EMAIL", message: { to: "reader@example.invalid", subject: "Plan", body: "Exact email" } }),
      card({ service: "Slack", tool: "SLACK_UNKNOWN_ACTION" }),
    ];
    cases.forEach((permission, index) => {
      const html = turnHTML(turn({ member_id: 1, permissions: [permission] }), emptyTimelineState(), false, { ...LOOK, memberName: () => "Alex" });
      expect(html).toContain(`<b class="card-title cc-name">${words[locale][index]}</b>`);
      expect(html).not.toContain('class="card-body cc-state"');
      expect(html).not.toContain("Composio");
    });
  }
});

test("Raphael permission headings use the window language even if the roster name is English", () => {
  for (const [locale, title] of [["zh-TW", "拉斐爾想要傳送 Slack 訊息"], ["en", "Raphael wants to send a Slack message"], ["ja", "ラファエルが Slack のメッセージを送信しようとしています"]] as const) {
    setLocale(locale);
    const html = turnHTML(turn({ member_id: 0, permissions: [card({ service: "Slack", tool: "SLACK_SEND_MESSAGE", message: { to: "#planning", body: "Exact message" } })] }), emptyTimelineState(), false, { ...LOOK, memberName: () => "Raphael" });
    expect(html).toContain(`<b class="card-title cc-name">${title}</b>`);
  }
});

test("an action the member gave no words for shows itself on the card without anything to open", () => {
  const html = permissionCardHTML(card({ service: "Notes", tool: "save", summary: "Allow Notes to run save?" }));
  expect(html).not.toContain("data-card-disclosure");
  expect(html).toContain("<span>Allow Notes to run save?</span>");
});

test("a router approval uses the real app mark even with a custom connector name", () => {
  const summary = "Allow Composio to run COMPOSIO_MULTI_EXECUTE_TOOL?";
  const html = permissionCardHTML(card({ service: "Team chat", tool: "SLACK_SEND_MESSAGE", summary, message: { to: "#planning", body: "Exact message" } }), true, "Alex");
  expect(html).toContain(connectionMarkHTML("Slack"));
  expect(html).toContain('<b class="card-title cc-name">Alex想要傳送 Team chat 訊息</b>');
  expect(html.match(/<header[\s\S]+?<\/header>/)?.[0]).not.toContain("Composio");
  const batch = permissionCardHTML(card({ service: "", tool: "COMPOSIO_MULTI_EXECUTE_TOOL", summary }), true, "Alex");
  expect(batch).toContain('<b class="card-title cc-name">Alex想要使用已連結的 app</b>');
  expect(batch).not.toContain('class="card-body"');
  expect(batch).toContain("COMPOSIO_MULTI_EXECUTE_TOOL?");
});

test("a pending permission the member explained discloses the exact action only once", () => {
  for (const locale of ["zh-TW", "en", "ja"] as const) {
    setLocale(locale);
    const html = permissionCardHTML(card({ explain: "Mail the plan" }));
    const body = html.match(/<p class="card-body cc-state">([^<]+)<\/p>/)?.[1];
    expect(body).toBeUndefined();
    expect(html).toContain("data-card-disclosure");
    expect(html.split("send_email")).toHaveLength(2);
  }
});

test("local command consent names the member, preserves exact code and offers four real answers", () => {
  const local = card({ kind: "local_access" as PermissionCard["kind"], service: "Alex", tool: "local_exec", summary: 'Get-Process | Where-Object CPU -gt 1\nWrite-Output "<cpu>"' });
  const html = permissionCardHTML(local);
  expect(html).toContain("Alex");
  expect(html).toContain("允許在你的電腦執行這個指令？");
  expect(html).toContain("&lt;cpu&gt;");
  expect(html).toContain("<pre");
  expect(actions(html)).toEqual(["perm-once", "perm-always", "perm-deny", "perm-never"]);
});

test("standing approvals show their scope in every language", () => {
  for (const locale of LOCALES) {
    setLocale(locale.id);
    const general = permissionCardHTML(card({ always: true }));
    const labels = ["local_exec", "web_search", "web_read", "write_file", "edit_file"].map((tool) => {
      const html = permissionCardHTML(card({ kind: tool === "local_exec" ? "local_command" : "tool", service: tool.startsWith("web_") ? "Raphael" : "computer", tool, always: true }));
      const label = html.match(/data-act="perm-always"[^>]*>([^<]+)/)?.[1];
      expect(label).toBeTruthy();
      expect(general).not.toContain(">" + label + "<");
      return label;
    });
    expect(new Set(labels).size).toBe(4);
  }
});

test("a command restricted to one use has Allow and Deny only, side by side under the command", () => {
  const html = permissionCardHTML(card({ kind: "local_command" as PermissionCard["kind"], service: "Alex", always: false, tool: "local_exec", summary: "Get-Process" }));
  expect(actions(html)).toEqual(["perm-once", "perm-deny"]);
  expect(html.slice(html.indexOf("<footer"))).toContain(">拒絕</button>");
});

test("a local command that waits shows the command itself and its directory, with no disclosure to open and no way into a setting", () => {
  const html = permissionCardHTML(card({ kind: "local_command", service: "Alex", summary: "Get-Process", reason: "D:\\Project", always: false }));
  expect(html).toContain('<b class="card-title cc-name">Alex 想要執行指令</b>');
  expect(html).toContain('<p class="card-body cc-state">在你的電腦執行這個指令前，需要你確認。</p>');
  expect(html).toContain('<pre class="local-command"><span>Get-Process</span></pre>');
  expect(html).not.toContain("data-card-disclosure");
  expect(html).toContain("D:\\Project");
  expect(html).not.toContain('data-act="local-settings"');
  expect(permissionCardHTML(card({ kind: "local_command", service: "Alex", summary: "Get-Process", state: "allowed", always: false }))).toContain("data-card-disclosure");
});

test("a local command the member explained says it in plain words and keeps the command and its folder under details", () => {
  const html = permissionCardHTML(card({ kind: "local_command", service: "Alex", summary: "Get-Process", reason: "D:\\Project", explain: "看看哪個程式最吃 CPU", always: false }));
  expect(html).toContain('<b class="card-title cc-name">Alex：看看哪個程式最吃 CPU</b>');
  expect(permissionCardHTML(card({ kind: "local_command", service: "Alex", explain: "刪掉測試檔\n符合安全規則「刪除檔案」。" }))).toContain('<p class="card-body cc-state">符合安全規則「刪除檔案」。</p>');
  expect(permissionCardHTML(card({ kind: "local_command", service: "Alex", explain: "\n符合安全規則「刪除檔案」。" }))).toContain('<b class="card-title cc-name">Alex 想要執行指令</b>');
  expect(html).not.toContain("在你的電腦執行這個指令前");
  const detail = html.slice(html.indexOf('<div class="card-detail"'));
  expect(detail).toMatch(/^<div class="card-detail" id="[^"]+" hidden>/);
  expect(detail).toContain('<pre class="local-command"><span>Get-Process</span></pre>');
  expect(detail).toContain("D:\\Project");
  const first = permissionCardHTML(card({ kind: "local_access", service: "Alex", summary: "Get-Process", reason: "D:\\Project", explain: "看看哪個程式最吃 CPU", always: true }));
  expect(first).toContain("看看哪個程式最吃 CPU");
  expect(first).not.toContain("data-card-disclosure");
});

test("settled permission pills are short and the full decision remains in details", () => {
  for (const [locale, words] of [
    ["zh-TW", ["已允許一次", "已一律允許", "已拒絕", "已逾時", "已取消"]],
    ["en", ["Allowed once", "Always allowed", "Denied", "Expired", "Cancelled"]],
    ["ja", ["今回のみ許可", "常に許可", "拒否済み", "期限切れ", "キャンセル済み"]],
  ] as const) {
    setLocale(locale);
    (["allowed", "always", "denied", "expired", "cancelled"] as const).forEach((state, index) => {
      const html = permissionCardHTML(card({ state }));
      expect(html.match(/data-card-status-text>([^<]+)</)?.[1]).toBe(words[index]);
      expect(html.slice(html.indexOf('class="card-detail"'))).toContain(permissionStateText(card({ state })));
    });
  }
});

test("everything in a card's well keeps its distance from the well's edges", () => {
  const css = readFileSync("src/main/card.css", "utf8");
  expect(css).toContain(".card-well.card-body, .card-well > :is(.card-body, .card-field, .local-command) { margin: 0; padding: var(--sp-2) var(--sp-3); }");
  const command = card({ kind: "local_command", service: "Alex", summary: "Get-Process", reason: "D:\\Project", always: false });
  for (const shown of [command, { ...command, explain: "看看哪個程式最吃 CPU" }, card({ message: { to: "#planning", body: "Plan" } }), card({ state: "denied" })]) {
    const { document } = new Window();
    document.body.innerHTML = permissionCardHTML(shown);
    const held = [...document.querySelectorAll(".card-well > *")];
    expect(held.length).toBeGreaterThan(0);
    expect(held.every(item => item.matches(".card-body, .local-command, .card-field"))).toBe(true);
  }
});

test("a connected message shows its exact recipient, subject and body at once while it waits", () => {
  const html = permissionCardHTML(card({ service: "Slack", message: { workspace: "Example studio", to: "#planning", thread: "123.456", body: "Please review the sample plan." } }));
  expect(html).toContain("拉斐爾想要傳送 Slack 訊息");
  expect(html).toContain('<div class="card-field"><span>工作區</span><span>Example studio</span></div>');
  expect(html).toContain('<div class="card-field"><span>收件者</span><span>#planning</span></div>');
  expect(html).toContain('<div class="card-field"><span>討論串</span><span>123.456</span></div>');
  expect(html).toContain('<p class="card-body">Please review the sample plan.</p>');
  expect(html).not.toContain("data-card-disclosure");
  const css = readFileSync("src/main/card.css", "utf8");
  expect(css).toContain(".card-well > .card-field { display: flex; gap: var(--sp-3); }");
  expect(css).toContain(".permission-card:not(.owner-question) > .card-well { max-height: 40vh; overflow-x: hidden; overflow-y: auto; }");
  expect(permissionCardHTML(card({ state: "allowed", message: { to: "#planning", body: "<sample>" } }))).toContain("&lt;sample&gt;");
});

const card = (over: Partial<PermissionCard> = {}): PermissionCard => ({
  id: "q1", source: "ask", kind: "tool", service: "Gmail", tool: "send_email", summary: "是否讓「Gmail」執行「send_email」（to: a@example.com）？",
  reason: null, digest: "d".repeat(64), always: true, state: "pending", expires_at_ms: 0, ...over,
});

const turn = (over: Partial<AgentTurn> = {}): AgentTurn => ({
  id: 7, created_at_ms: 0, question: "幫我寄信", route: "answer", prefix: "問", text: "", detail: null, status: "confirm", source: "app", steps: [], task: null, ...over,
});

const LOOK: TurnLook = { face: () => "<i></i>" };
const visible = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/\s+/g, " ").replace(/(?<=[，、]) /g, "").trim();
const actions = (html: string): string[] => [...html.matchAll(/<button[^>]*?data-act="([^"]+)"/g)].map((match) => match[1]);

describe("a permission card", () => {
  test("says the exact action in plain words and offers 允許一次, 一律允許 and 拒絕 as buttons, the primary first, with no ×", () => {
    const html = permissionCardHTML(card());
    expect(visible(html)).toBe("拉斐爾想要使用 Gmail 需要你允許 Gmail 是否讓「Gmail」執行「send_email」（to: a@example.com）？ 允許一次 一律允許 拒絕");
    expect(actions(html)).toEqual(["perm-once", "perm-always", "perm-deny"]);
    expect(html).not.toContain("card-close");
    expect(html).toContain('class="btn sm" data-act="perm-deny" data-card="q1" data-source="ask"');
    expect(html).toContain('class="btn sm pri" data-act="perm-once" data-card="q1" data-source="ask"');
    expect(html.indexOf("perm-once")).toBeLessThan(html.indexOf("perm-always"));
    expect(html).not.toContain(" disabled");
    expect(html).toContain('data-card-state="pending"');
  });

  test("offers no 一律允許 where it cannot take effect, and says which rule had the question asked", () => {
    const html = permissionCardHTML(card({ always: false, reason: "此操作符合安全規則「寄信前先問」。" }));
    expect(actions(html)).toEqual(["perm-once", "perm-deny"]);
    expect(visible(html)).toContain("此操作符合安全規則「寄信前先問」。");
    expect(visible(html)).not.toContain("一律允許");
  });

  test("its buttons cannot be pressed while the window holds no question to answer it with", () => {
    const html = permissionCardHTML(card(), false);
    expect([...html.matchAll(/<button[^>]*data-act="perm-[^>]*>/g)].every((match) => match[0].includes(" disabled"))).toBe(true);
    const run = permissionCardsHTML(turn({ permissions: [card({ source: "run" })] }), () => false);
    expect(run).not.toContain(" disabled");
    expect(run).toContain('data-source="run"');
  });

  test("names the computer for a step on it, with the computer's icon", () => {
    const html = permissionCardHTML(card({ kind: "step", service: "", tool: "", summary: "要送出這封信嗎？" }));
    expect(visible(html)).toContain("拉斐爾想要使用電腦 需要你允許");
    expect(html).toContain("要送出這封信嗎？");
    expect(html).toContain("<svg");
  });

  test("each state says what became of the question and keeps the action it was about", () => {
    const outcomes: [PermissionCard["state"], string][] = [
      ["allowed", "已允許一次"], ["always", "已一律允許，之後這個動作不再詢問"], ["denied", "已拒絕，沒有執行"],
      ["expired", "已逾時，沒有執行"], ["cancelled", "已取消，沒有執行"],
    ];
    for (const [state, words] of outcomes) {
      const html = permissionCardHTML(card({ state }));
      expect(visible(html)).toContain(words);
      expect(visible(html)).toContain("是否讓「Gmail」執行「send_email」");
      expect(actions(html)).toEqual([]);
      expect(permissionStateText(card({ state }))).toBe(words);
    }
    expect(permissionCardHTML(card({ state: "allowed" }))).toContain('card-status is-done');
    expect(permissionCardHTML(card({ state: "denied" }))).not.toContain("cc-done");
  });

  test("speaks only the window's language", () => {
    setLocale("en");
    expect(visible(permissionCardHTML(card({ summary: "Allow Gmail to run send_email?" })))).toBe("Raphael wants to use Gmail Approval needed Gmail Allow Gmail to run send_email? Allow once Always allow Deny");
    setLocale("ja");
    expect(visible(permissionCardHTML(card({ summary: "Gmail に send_email を実行させますか？" })))).toBe("ラファエルが Gmail を使用しようとしています 承認が必要 Gmail Gmail に send_email を実行させますか？ 今回だけ許可 常に許可 拒否");
    expect(visible(permissionCardHTML(card({ state: "denied" })))).toContain("拒否しました。実行していません");
  });

  test("escapes what the core said", () => {
    const html = permissionCardHTML(card({ service: "<b>x</b>", summary: "<script>alert(1)</script>", reason: "<i>r</i>" }));
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>x</b>");
    expect(html).not.toContain("<i>r</i>");
  });

  test("is drawn below the reply of its turn, and a turn with none has none", () => {
    const html = turnHTML(turn({ permissions: [card()] }), emptyTimelineState(), false, LOOK);
    expect(html).toContain('data-permission-card="q1"');
    expect(turnHTML(turn(), emptyTimelineState(), false, LOOK)).not.toContain("permission-card");
  });

  test("finds the card that waits for a question, and none that was answered", () => {
    const turns = [turn({ id: 1, permissions: [card({ id: "old", state: "denied" })] }), turn({ id: 2, permissions: [card({ id: "q2" })] })];
    expect(permissionFor(turns, "q2")?.id).toBe("q2");
    expect(permissionFor(turns, "old")).toBeUndefined();
    expect(permissionFor(turns, "other")).toBeUndefined();
  });
});

test("a long question to the owner wraps whole in its card title instead of ending in an ellipsis", () => {
  const sheets = ["agent.css", "card.css", "members.css"].map(file => readFileSync(`src/main/${file}`, "utf8")).join("\n");
  const titles = [...sheets.matchAll(/([^{}]*\.(?:card-title|cc-name)[^{}]*)\{([^{}]*)\}/g)];
  expect(titles.some(([, selector, body]) => selector!.trim() === ".card-title" && body!.includes("overflow-wrap: anywhere;"))).toBe(true);
  expect(titles.filter(([, , body]) => /nowrap|ellipsis|line-clamp|overflow:\s*hidden/.test(body!)).map(([, selector]) => selector!.trim())).toEqual([]);
});


test("an approval that could not be saved says it was allowed only once", () => {
  setLocale("en");
  const failed = card({ state: "allowed", save_failed: true });
  expect(permissionStateText(failed)).toBe("Allowed once. Could not save this approval.");
  expect(permissionCardHTML(failed)).toContain("Could not save this approval.");
});

test("the refusals are one group, so a row that does not hold every answer keeps them together above the yes", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync("src/main/card.css", "utf8").replace(/\r\n/g, "\n");
  expect(css).toMatch(/^\.conversation-card \.card-actions:has\(> \.card-refusals\) \{ flex-wrap: wrap-reverse; \}$/m);
  expect(css).toMatch(/^\.card-refusals \{ display: flex; flex-direction: row-reverse; flex-wrap: wrap-reverse; gap: var\(--sp-2\); \}$/m);
  expect(readFileSync("src/main/permission-card.ts", "utf8")).toContain('`<span class="card-refusals">`');
});

test("an option of a command stays one piece on a line, and the text to read and copy is the exact command", () => {
  const command = "Get-Process | Select-Object -First 10\n  grep --max-count=1 <a>";
  const holder = new Window().document;
  holder.body.innerHTML = permissionCardHTML(card({ kind: "local_command", service: "Alex", summary: command, always: false }));
  const pre = holder.querySelector(".local-command")!;
  expect(pre.textContent).toBe(command);
  expect([...pre.children].map(piece => piece.textContent)).toEqual(["Get-Process", "Select-Object", "-First", "--max-count=1"]);
});

test("a step a routine could not take stands under its report on the card of a live run and leaves one quiet line when it ran out", () => {
  const step = (o: Partial<PermissionCard>) => card({ source: "routine", tool: "", task_id: 3, always: false, ...o });
  const rows = [step({ id: "one", service: "Notion", summary: "Update the page", reason: "title: Tea" }),
    step({ id: "two", service: "", summary: "Access to files on this computer", reason: "/tmp/today.txt\nCounted" }),
    step({ id: "three", summary: "Read", reason: "Coffee", state: "expired" }),
    step({ id: "four", summary: "Sent", state: "allowed" }), step({ id: "five", summary: "Refused", state: "denied" }),
    step({ id: "six", summary: "Posted", state: "allowed", explain: "Could not be verified" })];
  const report = turn({ text: "Report here", status: "done", source: "routine", route: "routine",
    task: { id: 3, state: "done", started_at_ms: 1, finished_at_ms: 2, routine_permissions: rows } });
  const holder = new Window().document;
  holder.body.innerHTML = turnHTML(report, emptyTimelineState(), false, LOOK);
  const cards = [...holder.querySelectorAll("[data-permission-card]")] as unknown as HTMLElement[];
  expect(cards.map(item => [item.dataset.permissionCard, item.dataset.offer, item.dataset.source])).toEqual([["one", "3", "routine"], ["two", "3", "routine"]]);
  expect(cards.map(item => item.querySelector(".card-title")?.textContent)).toEqual([expect.stringContaining("Notion"), expect.stringContaining("Access to files on this computer")]);
  expect(cards[1]!.querySelector(".local-command")?.textContent).toBe("/tmp/today.txt\nCounted");
  expect(actions(cards[0]!.outerHTML).filter(action => action.startsWith("perm-"))).toEqual(["perm-once", "perm-deny"]);
  expect([...holder.querySelectorAll("p.event-line")].map(line => line.textContent)).toEqual([`Read · ${permissionStateText(rows[2]!)}`, "Posted · Could not be verified"]);
  const text = holder.body.textContent!;
  expect(text.indexOf("Report here")).toBeLessThan(text.indexOf("Update the page"));
  expect(text).not.toMatch(/Refused|Sent/);
});

test("a long change on a routine card can be read in full before allowing it", () => {
  const reason = "content: " + "<item>\n".repeat(60);
  const row = card({ id: "change", source: "routine", summary: "Update record", reason, always: false });
  const report = turn({ status: "done", source: "routine", route: "routine",
    task: { id: 3, state: "done", started_at_ms: 1, finished_at_ms: 2, routine_permissions: [row] } });
  const holder = new Window().document;
  holder.body.innerHTML = turnHTML(report, emptyTimelineState(), false, LOOK);
  expect(holder.querySelector("[data-card-disclosure]")).toBeNull();
  expect(holder.querySelector(".permission-card > .card-well")?.textContent).toContain(reason);
  expect(holder.querySelector('[data-act="perm-always"]')).toBeNull();
});

test("a side approval names the member and keeps the changes on its card before and after a decision", () => {
  setLocale("en");
  const pending = card({ kind: "tool", source: "ask", service: "", tool: "team_admin_batch", after_seq: 0, always: false,
    summary: "Permanently delete member and all its data\nBook keeper" });
  for (const state of ["pending", "allowed"] as const) {
    const item = turn({ status: state === "pending" ? "confirm" : "done", scope: "side", member_id: 4,
      permissions: [{ ...pending, state }] });
    const html = turnHTML(item, emptyTimelineState(), false, { face: () => "", memberName: () => "Editor" });
    expect(html).toContain("Editor");
    expect(html).toContain("Book keeper");
    expect(html).not.toContain("team admin batch");
  }
});
