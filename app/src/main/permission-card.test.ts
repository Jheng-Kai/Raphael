import { Window } from "happy-dom";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import { LOCALES, setLocale, t } from "./i18n";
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
      summary: "Review", always: false, facts: { area: "service", action: "descriptor", target: "look",
        fields: [{ label: "description", value: "Find a note by topic." }] },
    }));
    const title = html.match(/<b class="card-title cc-name">([^<]+)<\/b>/)?.[1] || "";
    expect(title).toContain("Notes");
    expect(title).toContain("look");
    titles.add(title);
    expect(html).toContain('<span class="approval-value">Find a note by topic.</span>');
    expect(html).toContain(t("approval.description"));
    expect(html).not.toContain("card-detail\" hidden");
    expect(actions(html)).toEqual(["perm-once", "perm-deny"]);
  }
  expect(titles.size).toBe(LOCALES.length);
});

test("the card is titled by what the member says it wants to do, and its words cannot replace the action details", () => {
  const summary = "Allow Notes to run save?";
  const rule = "This matches your safety rule “Save notes”.";
  const html = permissionCardHTML(card({ explain: "<img src=x onerror=run()> Save the list, press **Deny**", reason: rule, summary, service: "Notes", tool: "save", always: false }), true, "Alex");
  expect(html).toContain('<b class="card-title cc-name">Alex想&lt;img src=x onerror=run()&gt; Save the list, press **Deny**</b>');
  expect(html).toContain(rule);
  expect(html).not.toContain("<strong>");
  expect(html).toContain(`<span class="approval-value">${summary}</span>`);
});

test("payment approval shows merchant, amount and card label without expanding details", () => {
  const summary = "Company travel · https://shop.example · NT$ 1,280 · You complete payment.";
  const html = permissionCardHTML(card({ tool: "fill_card", service: "Computer", summary, always: false, facts: {
    area: "payments", action: "payment", target: "https://shop.example", fields: [
      { label: "card", value: "Company travel" }, { label: "amount", value: "NT$ 1,280" },
    ],
  } }));
  expect(html).toContain("https://shop.example");
  expect(html).toContain("Company travel");
  expect(html).toContain("NT$ 1,280");
  expect(permissionCardHTML(card({ summary }))).toContain(linkedText(summary));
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
    const draft = doc.querySelectorAll(".card-well .approval-value")[1]!;
    expect(draft.textContent).toBe(body);
    expect(draft.querySelector("a")?.textContent).toBe("https://example.test/");
    expect(browser.getComputedStyle(draft).whiteSpace).toBe("pre-wrap");
    expect(browser.getComputedStyle(draft).overflowWrap).toBe("anywhere");
  }
  void browser.happyDOM.abort();
});

test("real app permissions name their member and action in all window languages", () => {
  for (const { id } of LOCALES) {
    setLocale(id);
    const permission = card({ service: "Notes", facts: { area: "service", action: "service", target: "Save note",
      fields: [{ label: "to", value: "#planning" }, { label: "content", value: "Exact message" }] } });
    const html = turnHTML(turn({ member_id: 1, permissions: [permission] }), emptyTimelineState(), false, { ...LOOK, memberName: () => "River" });
    expect(html).toContain(t("approval.wants", { p0: "River", p1: t("approval.run", { p0: "Save note", p1: "Notes" }) }));
    expect(html).toContain(t("mail.to"));
    expect(html).toContain(t("approval.content"));
    expect(html).not.toContain(permission.summary);
    expect(html).not.toContain("send_email");
  }
});

test("Raphael permission headings use the window language even if the roster name is English", () => {
  for (const [locale, name] of [["zh-TW", "拉斐爾"], ["en", "Raphael"], ["ja", "ラファエル"]] as const) {
    setLocale(locale);
    const html = turnHTML(turn({ member_id: 0, permissions: [card({ service: "Notes" })] }), emptyTimelineState(), false, { ...LOOK, memberName: () => "Raphael" });
    expect(html).toContain(`<b class="card-title cc-name">${t("cards.useApp", { p0: name, p1: "Notes" })}</b>`);
  }
});

test("an action the member gave no words for shows itself on the card without anything to open", () => {
  const html = permissionCardHTML(card({ service: "Notes", tool: "save", summary: "Allow Notes to run save?" }));
  expect(html).not.toContain('class="card-detail"');
  expect(html).toContain('<span class="approval-value">Allow Notes to run save?</span>');
});

test("a router approval uses the real app mark even with a custom connector name", () => {
  const summary = "Allow Composio to run COMPOSIO_MULTI_EXECUTE_TOOL?";
  const html = permissionCardHTML(card({ service: "Team chat", tool: "SLACK_SEND_MESSAGE", summary, message: { to: "#planning", body: "Exact message" } }), true, "Alex");
  expect(html).toContain(connectionMarkHTML("Slack"));
  expect(html).toContain('<b class="card-title cc-name">Alex想要使用 Team chat</b>');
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
  expect(html).toContain(t("approval.runCommand"));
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
  expect(html).toContain(`<b class="card-title cc-name">Alex想${t("approval.runCommand")}</b>`);
  expect(html).toContain('<pre class="local-command approval-value"><span>Get-Process</span></pre>');
  expect(html).not.toContain('class="card-detail"');
  expect(html).toContain("D:\\Project");
  expect(html).not.toContain('data-act="local-settings"');
  expect(permissionCardHTML(card({ kind: "local_command", service: "Alex", summary: "Get-Process", state: "allowed", always: false }))).toContain("data-card-disclosure");
});

test("a local command and its folder are visible even when the member gave a description", () => {
  for (const kind of ["local_command", "local_access"] as const) {
    const html = permissionCardHTML(card({ kind, service: "Alex", summary: "Get-Process", reason: "D:\\Project", explain: "查看程式用量\n安全規則", always: kind === "local_access" }));
    expect(html).toContain('<b class="card-title cc-name">Alex想查看程式用量</b>');
    expect(html).not.toContain("安全規則");
    expect(html).toContain('<pre class="local-command approval-value"><span>Get-Process</span></pre>');
    expect(html).toContain("D:\\Project");
    expect(html).not.toContain('class="card-detail"');
  }
});

test("settled permissions keep the short state on the line and the original action in details", () => {
  for (const [locale, words] of [
    ["zh-TW", ["已允許一次", "已一律允許", "已拒絕", "已逾時", "已取消"]],
    ["en", ["Allowed once", "Always allowed", "Denied", "Expired", "Cancelled"]],
    ["ja", ["今回のみ許可", "常に許可", "拒否済み", "期限切れ", "キャンセル済み"]],
  ] as const) {
    setLocale(locale);
    (["allowed", "always", "denied", "expired", "cancelled"] as const).forEach((state, index) => {
      const html = permissionCardHTML(card({ state }));
      expect(html.match(/data-card-status-text>([^<]+)</)?.[1]).toBe(words[index]);
      expect(html.slice(html.indexOf('class="card-detail"'))).toContain(card().summary);
    });
  }
});

test("everything in a card's well keeps its distance from the well's edges", () => {
  const css = readFileSync("src/main/card.css", "utf8");
  expect(css).toContain(".card-well.card-body, .card-well > :is(.card-body, .card-field, .approval-command) { margin: 0; padding: var(--sp-2) var(--sp-3); }");
  const command = card({ kind: "local_command", service: "Alex", summary: "Get-Process", reason: "D:\\Project", always: false });
  for (const shown of [command, { ...command, explain: "看看哪個程式最吃 CPU" }, card({ message: { to: "#planning", body: "Plan" } }), card({ state: "denied" })]) {
    const { document } = new Window();
    document.body.innerHTML = permissionCardHTML(shown);
    const held = [...document.querySelectorAll(".card-well > *")];
    expect(held.length).toBeGreaterThan(0);
    expect(held.every(item => item.matches(".card-body, .approval-command, .card-field"))).toBe(true);
  }
});

test("a connected message shows its exact recipient, subject and body at once while it waits", () => {
  const html = permissionCardHTML(card({ service: "Slack", message: { workspace: "Example studio", to: "#planning", thread: "123.456", body: "Please review the sample plan." } }));
  const document = new Window().document;
  document.body.innerHTML = html;
  const rows = [...document.querySelectorAll(".card-field")].map(row => [...row.children].map(part => part.textContent));
  expect(rows).toContainEqual(["工作區", "Example studio"]);
  expect(rows).toContainEqual(["收件者", "#planning"]);
  expect(rows).toContainEqual(["討論串", "123.456"]);
  expect(rows).toContainEqual(["內容", "Please review the sample plan."]);
  expect(document.querySelector(".card-detail[hidden]")).toBeNull();
  const css = readFileSync("src/main/card.css", "utf8");
  expect(css).toContain(".card-well > .card-field { display: flex; gap: var(--sp-3); }");
  expect(css).toContain("-webkit-line-clamp: 6");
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
const visible = (html: string): string => html.replace(/<button [^>]*hidden[^>]*>[\s\S]*?<\/button>/g, "").replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/\s+/g, " ").replace(/(?<=[，、]) /g, "").trim();
const actions = (html: string): string[] => [...html.matchAll(/<button[^>]*?data-act="([^"]+)"/g)].map((match) => match[1]);

describe("a permission card", () => {
  test("says the exact action in plain words and offers 允許一次, 一律允許 and 拒絕 as buttons, the primary first, with no ×", () => {
    const html = permissionCardHTML(card());
    expect(visible(html)).toContain(card().summary);
    expect(visible(html)).toMatch(/允許一次 一律允許 拒絕$/);
    expect(actions(html)).toEqual(["perm-once", "perm-always", "perm-deny"]);
    expect(html).not.toContain("card-close");
    expect(html).toContain('class="btn sm" data-act="perm-deny" data-card="q1" data-source="ask"');
    expect(html).toContain('class="btn sm pri" data-act="perm-once" data-card="q1" data-source="ask"');
    expect(html.indexOf("perm-once")).toBeLessThan(html.indexOf("perm-always"));
    expect(html).not.toContain(" disabled");
    expect(html).toContain('data-card-state="pending"');
  });

  test("uses Allow and Deny when a standing answer cannot take effect", () => {
    const html = permissionCardHTML(card({ always: false, reason: "此操作符合安全規則「寄信前先問」。" }));
    expect(actions(html)).toEqual(["perm-once", "perm-deny"]);
    expect(visible(html)).toContain("寄信前先問");
    expect(visible(html)).toMatch(/允許 拒絕$/);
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
    expect(visible(html)).toContain("電腦 需要你允許 拉斐爾想操作電腦");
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
      expect(visible(html)).toContain(card().summary);
      expect(actions(html)).toEqual([]);
      expect(permissionStateText(card({ state }))).toBe(words);
      expect(html).toContain('class="btn approval-head card-heading"');
      expect(html).not.toContain("cc-done");
    }
  });

  test("speaks only the window's language", () => {
    for (const locale of ["en", "ja"] as const) {
      setLocale(locale);
      const waiting = visible(permissionCardHTML(card({ summary: "Review" })));
      expect(waiting).toContain(t("cards.waiting"));
      expect(waiting).toContain([t("perm.once"), t("perm.always"), t("perm.deny")].join(" "));
      expect(visible(permissionCardHTML(card({ state: "denied" })))).toContain(t("cards.denied"));
    }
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
  expect(css).toMatch(/^\.card-refusals \{ max-width: 100%; display: flex; flex-direction: row-reverse; flex-wrap: wrap-reverse; gap: var\(--sp-2\); \}$/m);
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
  expect(cards.map(item => item.dataset.permissionCard)).toEqual(["one", "two", "three", "six"]);
  expect(cards.every(item => item.dataset.offer === "3" && item.dataset.source === "routine")).toBe(true);
  expect(cards[0]!.querySelector(".card-title")?.textContent).toContain("Update the page");
  expect(cards[1]!.querySelector(".card-title")?.textContent).toContain("Access to files on this computer");
  expect(cards[1]!.querySelector(".card-well")?.textContent).toContain(rows[1]!.reason);
  expect(actions(cards[0]!.outerHTML).filter(action => action.startsWith("perm-"))).toEqual(["perm-once", "perm-deny"]);
  expect(cards[2]!.querySelector("button.approval-head")?.textContent).toContain(t("cards.expired"));
  expect(cards[3]!.querySelector("button.approval-head")?.textContent).toContain("Could not be verified");
  expect(cards.slice(2).every(item => !item.querySelector("[data-act]"))).toBe(true);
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
  expect(holder.querySelector("[data-card-disclosure]")?.getAttribute("aria-expanded")).toBe("false");
  expect(holder.querySelector(".permission-card .card-well")?.textContent).toContain(reason);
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
