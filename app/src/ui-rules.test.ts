import { readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import ts from "typescript-6";
import { describe, expect, test } from "vitest";
import { en } from "./main/i18n/en";
import { ja } from "./main/i18n/ja";
import { zhTW } from "./main/i18n/zh-TW";
import { localListHTML } from "./main/local-models";
import { emptyProvidersView, providersAddHTML } from "./main/providers";
import { ICON } from "./main/icon-set";
import { actionRow, btn } from "./main/ui";

const SRC = __dirname;
const MAIN = join(SRC, "main");

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const { name } = entry;
    const path = join(dir, name);
    return entry.isDirectory() ? (name === "service-logos" ? [] : walk(path)) : [path];
  });
const rel = (path: string): string => relative(MAIN, path).split(sep).join("/");

const mainFiles = walk(MAIN).filter((file) => /\.(?:ts|css)$/.test(file) && !file.endsWith(".test.ts"));
const overlaySheets = walk(join(SRC, "overlay")).filter((file) => file.endsWith(".css"));
const contents = new Map(await Promise.all([...mainFiles, ...overlaySheets].map(async (file) => [file, await readFile(file, "utf8")] as const)));
const read = (path: string): string => contents.get(path)!;
const sources = mainFiles.filter((f) => f.endsWith(".ts") && !f.includes(`${sep}i18n${sep}`));

test("a save stands at the bottom right of the fields it saves, never in a header (R-UI-198)", () => {
  const headers = sources.flatMap(file => [...read(file).matchAll(/<header\b[\s\S]*?<\/header>/g)].map(match => [rel(file), match[0]] as const));
  expect(headers.length).toBeGreaterThan(10);
  expect(headers.filter(([, markup]) => /data-[a-z-]+=\\?"[a-z-]*save[a-z-]*\\?"/.test(markup)).map(([file]) => file)).toEqual([]);
  expect(actionRow({ primary: { label: "儲存", attrs: ' data-x="save"' } })).toMatch(/^<div class="action-row">/);
});

test("reply bubbles, block cards and the table minimum share one width (R-FORM-05)", () => {
  const agent = read(join(MAIN, "agent.css")), rich = read(join(MAIN, "message-rich.css"));
  expect(agent).toMatch(/\.ra-body \{[^}]*container-type: inline-size;/);
  expect(agent).toContain("--reply-width: min(var(--pa-bw), 88cqi, 100cqi - 82px);");
  expect(rich).toMatch(/\.au-room-pane\.has-side-thread \.ans-line:has\(> \.shared-actions\)[^{]*\{[^}]*flex-direction: column;/);
  expect(rich).toMatch(/\.ans-line > \.ans \{[^}]*max-width: var\(--reply-width/);
  expect(rich).toMatch(/> \.rich-block \{ width: var\(--reply-width[^}]*max-width: 100%;/);
  expect(rich).toContain(".ans:has(.message-table:not(details:not([open]) .message-table)) { width: var(--reply-width, 100%); }");
  expect(rich + agent).not.toMatch(/\.ans[^{}]*message-table[^{}]*\{[^}]*max-width/);
  expect(rich).not.toContain("480px");
});

test("reply words, dates and inline code stay whole when they fit, with strict punctuation and lines that fill the bubble (R-UI-201)", () => {
  const agent = read(join(MAIN, "agent.css")), rich = read(join(MAIN, "message-rich.css"));
  expect(agent).toMatch(/\.ans \{[^}]*overflow-wrap: break-word;[^}]*line-break: strict;/);
  expect(agent).toContain(".message-text { white-space: pre-wrap; overflow-wrap: break-word; }");
  expect(agent).not.toMatch(/\.message-text[^{}]*\{[^}]*text-wrap/);
  expect(agent).toContain(".message-text .whole-word { white-space: nowrap; }");
  expect(agent).toContain(":is(.ans, .message-details) .message-text code:not(pre > code) { padding: 0 4px; border-radius: var(--mark-radius); color: var(--text-2); white-space: normal; overflow-wrap: break-word; -webkit-box-decoration-break: clone; box-decoration-break: clone; }");
  expect(agent).toContain(".message-text .mark-pair { letter-spacing: -0.5em; }");
  expect(agent).toContain(":is(.ans, .message-details, .message-table) .message-link { overflow-wrap: break-word; }");
  expect(rich).toMatch(/\.rich-block \{[^}]*overflow-wrap: break-word;[^}]*line-break: strict;/);
  expect(rich).toContain(".rich-block .message-link { overflow-wrap: break-word; }");
  expect(rich).not.toContain("text-wrap");
  for (const file of ["message-rich.css", "cards-data.css", "cards-shop.css", "cards-travel.css"])
    expect(read(join(MAIN, file)), file).not.toMatch(/overflow-wrap:\s*anywhere/);
  expect(rich).toMatch(/\.message-table th, \.message-table td \{[^}]*overflow-wrap: break-word;/);
  expect(rich).not.toMatch(/\.message-table [^{]*\{[^}]*overflow-wrap: anywhere;/);
  expect(rich).toMatch(/\.rich-block\.message-code pre \{[^}]*white-space: pre; overflow-wrap: normal;/);
  expect(agent).toMatch(/\.owner-message \.message-text [^{]*\{[^}]*overflow-wrap: anywhere;/);
  expect(agent).toMatch(/\.msg-editor-input \{[^}]*overflow-wrap: anywhere;/);
  expect(agent).toContain(".owner-message .message-link.typed-address { word-break: break-all; }");
  expect(read(join(MAIN, "composer-rich.css"))).toMatch(/\.cmp-input \{[^}]*overflow-wrap: anywhere;/);
});

test("copy controls use the shared in-place feedback", () => {
  for (const file of sources.filter(file => rel(file) !== 'ui.ts')) {
    expect(read(file), rel(file)).not.toMatch(/\bcopyText\s*\(/);
  }
});

test("conversation renderers use shared arrival ordering", () => {
  const methods = new Set(["sort", "toSorted", "reverse", "toReversed"]);
  for (const path of ["pages/agent.ts", "conversation.ts", "group-chats.ts", "room-thread.ts", "peer-chat.ts", "timeline.ts", "permission-card.ts"]) {
    const source = ts.createSourceFile(path, read(join(MAIN, path)), ts.ScriptTarget.Latest, true);
    const violations: number[] = [];
    function visit(node: ts.Node): void {
      if (path === "conversation.ts" && ts.isFunctionDeclaration(node) &&
          (node.name?.text === "threadOrder" || node.name?.text === "turnMessageOrder" || node.name?.text === "turnQuestionOrder")) return;
      const name = ts.isPropertyAccessExpression(node) ? node.name.text
        : ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression) ? node.argumentExpression.text : "";
      if (methods.has(name)) violations.push(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
      ts.forEachChild(node, visit);
    }
    visit(source);
    expect(violations, path).toEqual([]);
  }
});
const i18nFiles = mainFiles.filter((f) => f.includes(`${sep}i18n${sep}`));

test("every button and every menu row takes its height from the shared controls, never a number of its own", () => {
  const TILES = /\.(?:conversation-latest|waiting-cards|peer-latest|peer-close|draft-av-btn|attachment-file|reaction|gr|cs-open|cs-main|cs-acct-add|conn-icon|conversation-trigger|ho-event|ho-stat|lib-row|ms-open|tpr-row|mb-fold-head|mb-chat-choice|mb-rt|question-choices|question-answer-line|mc-source|mc-inherit|mc-add|ghost|owner-photo|pv-create|mb-tool|mb-more|mb-avbtn|sidebar-toggle|cmp-pair|cmp-attach|cmp-voice|cmp-keep|ra-tool|au-members|ob-foot|room-row)\b|::(?:before|after)/;
  const bad: string[] = [];
  for (const file of mainFiles.filter((f) => f.endsWith(".css"))) {
    for (const [, selector, body] of read(file).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const last = (part: string): string => { const compounds = part.trim().split(/[\s>+~]+/); return compounds[compounds.length - 1] ?? ""; };
      const targets = selector!.split(",").filter((part) => /\.btn\b|^button\b|menu-choice|menu-action/.test(last(part)) && /\.btn\b|\.menu\b|menu-choice|menu-action/.test(part) && !TILES.test(part) && !/\.icon\b/.test(part));
      if (!targets.length) continue;
      for (const [, prop, value] of body!.matchAll(/(?:^|;)\s*(min-height|height)\s*:\s*([^;]+)/g)) {
        if (!/^(?:auto|0|100%|var\(--h-[\w-]+\))$/.test(value!.trim())) bad.push(`${rel(file)}: ${targets.join(",").trim()} { ${prop}: ${value!.trim()} }`);
      }
      const menu = targets.every((part) => /\.menu\b/.test(part));
      for (const [, prop, value] of body!.matchAll(/(?:^|;)\s*(padding(?:-block|-top|-bottom)?)\s*:\s*([^;]+)/g)) {
        const vertical = value!.trim().split(/\s+(?![^(]*\))/)[0]!;
        if (!(menu ? /^(?:0|0px|[1-4]px|var\(--sp-1\))$/ : /^(?:0|0px|[1-3]px)$/).test(vertical)) bad.push(`${rel(file)}: ${targets.join(",").trim()} { ${prop}: ${value!.trim()} }`);
      }
    }
  }
  expect(bad).toEqual([]);
});

test("no picture can be dragged out of the window", () => {
  const css = (file: string): string => read(file).replace(/\/\*[\s\S]*?\*\//g, "");
  const base = [...css(join(MAIN, "styles.css")).matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selector]) => selector!.trim() === "img");
  expect(base.map(([, , body]) => body!.trim())).toEqual(["-webkit-user-drag: none;"]);
  const loose = mainFiles.filter((f) => f.endsWith(".css") && /-webkit-user-drag\s*:\s*(?:auto|element)/.test(css(f))).map(rel);
  expect(loose).toEqual([]);
});

test("every picture taken from this PC is placed before it is kept", () => {
  const using = (pattern: RegExp): string[] => sources.filter((file) => pattern.test(read(file))).map(rel).sort();
  expect(using(/accept="[^"]*image\//)).toEqual([]);
  expect(using(/\.accept\s*=/)).toEqual(["member-dialogs.ts"]);
  expect(read(join(MAIN, "member-dialogs.ts"))).toMatch(/\.accept\s*=\s*PICTURE_ACCEPT;/);
  expect(using(/\bpickPicture\(/)).toEqual(["avatar-settings.ts", "member-dialogs.ts", "member-settings.ts"]);
  expect(using(/\bavatarPick\(/)).toEqual(["avatar-settings.ts"]);
  const framed = read(join(MAIN, "avatar-settings.ts"));
  expect(framed).toMatch(/pickPicture\([\s\S]*?cropDialog\(/);
  expect(framed).toMatch(/avatarPick\(\)[\s\S]*?cropDialog\(/);
  expect(read(join(MAIN, "member-settings.ts"))).toMatch(/pickPicture\([\s\S]*?reposition = \{ from: 50, at: 50, picture \}/);
});

test("closing is a ×, never a 「關閉」 text button", () => {
  for (const file of sources) {
    const text = read(file);
    expect(text, rel(file)).not.toMatch(/\bbtn\(\s*(?:esc\()?\s*t\(\s*"(?:common|providers)\.close"\s*\)/);
    expect(text, rel(file)).not.toMatch(/label:\s*(?:esc\()?\s*t\(\s*"(?:common|providers)\.close"\s*\)/);
  }
});

test("a removal asks in the shared confirmation dialog, never in its own place (R-UI-56)", () => {
  for (const file of sources) expect(read(file), rel(file)).not.toMatch(/data-asking|data-confirm-item|DISCONNECT_CONFIRM_MS/);
  const asked = Object.entries(zhTW).filter(([, text]) => /^(?:確定(?:刪除|移除|中斷)|再按一次刪除)/.test(text)).map(([key]) => key);
  expect(asked).toEqual([]);
});

test("every destructive action is red, and nothing else is (R-UI-184)", () => {
  const destructive = [
    'chat-composer.ts: confirmDelete("")',
    "cli-brains.ts: confirmDelete(name)",
    "composer-folder.ts: confirmDelete(name)",
    "connections.ts: confirmDelete(name)",
    "connections.ts: confirmDelete(name)",
    "group-chats.ts: confirmDelete(room.name)",
    "member-actions.ts: confirmDelete(m.name)",
    'member-column.ts: confirmDelete("")',
    "members-shell.ts: confirmDelete(group.name)",
    "side-chat.ts: confirmDelete(item.question)",
    'side-chat.ts: danger for iconButton("trash", t("rules.delete", { p0: question }), ` data-side-delete="${esc(chat_id)}"`, "side-chat-delete", { danger: true }) = true',
    "message-rewind.ts: danger for t(\"chat.rewind\") = true",
    "messaging.ts: confirmDelete(name)",
    "member-settings.ts: confirmDelete(name)",
    "member-settings.ts: confirmDelete(name)",
    "messaging.ts: confirmDelete(title(kind))",
    "model-picker.ts: confirmDelete(model.title)",
    "pages/dictionary.ts: confirmDelete(entry.word)",
    "pages/history.ts: confirmDelete(clock)",
    "proactive.ts: confirmDelete(task.title)",
    "providers.ts: confirmDelete(name)",
    "safety-rules.ts: confirmDelete(rule.action)",
    "services.ts: confirmDelete(name)",
    "skill-library.ts: confirmDelete(known.name)",
    "skill-library.ts: confirmDelete(p.name)",
    "vault.ts: confirmDelete(entry.label)",
    "cli-brains.ts: danger for iconButton(\"unplug\", `${t(\"brains.disconnect\")} ${name}`, attrs, \"cli-disconnect\", { danger: true }) = true",
    "computer-lifecycle.ts: confirmDelete('')",
    'connections.ts: danger for t(customServer(group) ? "mcp.delete" : "conn.disconnect") = true',
    "desktop-viewer.ts: danger for t('teach.discard') = true",
    'group-chats.ts: danger for t("members.delete") = true',
    'member-column.ts: danger for t("members.delete") = true',
    'member-column.ts: danger for t("members.sideDelete") = true',
    'member-profile-resources.ts: danger for t("members.profile.delete") = true',
    'member-profile-resources.ts: danger for t("members.profile.delete") = true',
    "local-models.ts: danger for iconButton(\"trash\", t(\"local.deleteLabel\", { p0: model.title }), ` data-act=\"local-delete\" data-name=\"${esc(model.name)}\"`, \"\", { danger: true }) = true",
    "messaging.ts: danger for iconButton(\"trash\", t(\"msg.tg.removeUser\", { p0: name }), ` data-msg=\"user-remove\" data-user=\"${esc(String(u.user_id))}\"${off}`, \"\", { danger: true }) = true",
    "member-settings.ts: danger for iconBtn(\"trash\", t(\"members.profile.delete\"), ' data-ms=\"command-delete\"', \"\", { danger: true }) = true",
    "member-settings.ts: danger for iconBtn(\"trash\", t(\"members.profile.delete\"), ' data-ms=\"skill-delete\"', \"\", { danger: true }) = true",
    "pages/dictionary.ts: danger for iconBtn(\"trash\", t(\"dictionary.006\", { p0: entry.word }), ' data-act=\"word-delete\"', \"\", { danger: true }) = true",
    "pages/history.ts: danger for iconBtn(\"trash\", t(\"history.004\"), ' data-act=\"history-delete\"', \"\", { danger: true }) = true",
    "proactive-panes.ts: danger for iconButton(\"trash\", t(\"members.delete\"), ` data-rz=\"task-delete\" data-task=\"${task.id}\" data-k=\"task-delete:${task.id}\"`, \"rz-del\", { danger: true }) = true",
    "safety-rules.ts: danger for iconButton(\"trash\", t(\"rules.delete\", { p0: rule.action }), ` data-rule=\"delete\" data-id=\"${rule.id}\"${off}`, \"\", { danger: true }) = true",
    'services.ts: danger for iconButton("unplug", `${t("services.remove")} ${name}`, attrs, "row svc-remove", { danger: true }) = true',
    "skill-library.ts: danger for iconBtn(\"trash\", t(\"skillLib.remove\"), ` data-skl=\"skill-remove\" data-key=\"${esc(p.key)}\" data-id=\"${skill.id}\"${v.refreshing.has(p.key) ? \" disabled\" : \"\"}`, \"\", { danger: true }) = true",
    "skill-library.ts: danger for iconBtn(\"trash\", t(isPlugin(p) ? \"skillLib.removePlugin\" : \"skillLib.removeSkill\"), ` data-skl=\"remove\" data-key=\"${esc(p.key)}\"${busyAttr(p, v)}`, \"\", { danger: true }) = true",
    "ui.ts: danger for button({ ...o.destructive, danger: true }) = true",
    "vault.ts: danger for iconButton(\"trash\", word(\"remove\"), ' data-vault=\"remove\" data-k=\"vault-remove\"' + disabled + removing.attrs, \"\", { danger: true }) = true",
  ];
  const redMarkup = [
    "computer-lifecycle.ts: action === 'reset' ? 'sm danger' : 'sm'",
    "connections.ts: `<button type=\"button\" role=\"menuitem\" class=\"danger\" data-conn=\"account-remove\"${attrs}>${menuWords(\"trash\", t(\"account.remove\"))}</button>`",
    "connections.ts: danger ? ' class=\"danger\"' : \"\"",
    "desktop-viewer.ts: btn(\"\", \"sm danger\", ' data-desktop=\"discard-teach\" hidden')",
    "member-column.ts: item.danger ? ' class=\"danger\"' : \"\"",
    "member-settings.ts: action(\"remove\", t(\"providers.remove\"), \"danger\")",
    "providers.ts: btn(ico(\"trash\"), \"icon danger\", ` data-pv=\"remove\" data-k=\"pv-remove\" aria-label=\"${esc(t(\"providers.removeNamed\", { p0: name }))}\"${disabled}`)",
    'ui.ts: a.danger ? " danger" : ""',
    'ui.ts: b.danger ? "danger" : ""',
    'ui.ts: options.danger ? " danger" : ""',
  ];
  const notActions = [
    "composer-brain.ts: chooser.reset",
    "composer-folder.ts: projectFolders.remove",
    "composer-rich-toolbar.ts: composer.fmt.unlink",
    "composer-rich-toolbar.ts: composer.table.delete",
    "member-dialogs.ts: members.delete",
    "member-dialogs.ts: members.sourceRemove",
    "usage-analytics.ts: account.reset",
    "usage-blocks.ts: account.reset",
  ];

  const uses: string[] = [];
  const markup: string[] = [];
  const ordinary: string[] = [];
  const quiet: string[] = [];
  const DESTRUCTIVE_KEY = /^[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)+$/;
  const DESTRUCTIVE_TAIL = /\.(?:delete|remove|disconnect|reset|unlink|removeNamed|removeUser|removePlugin|removeSkill|deleteLabel|sideDelete|sourceRemove)$/;
  const TRANSPARENT = new Set(["ico", "esc", "t", "word", "menuWords"]);
  for (const file of sources) {
    const path = rel(file);
    const text = read(file);
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const names = new Set(["confirmDelete"]);
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement)) continue;
      const bindings = statement.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      for (const binding of bindings.elements) if (binding.propertyName?.text === "confirmDelete") names.add(binding.name.text);
    }
    const callName = (call: ts.CallExpression): string => {
      const target = ts.isPropertyAccessExpression(call.expression) ? call.expression.name : call.expression;
      return ts.isIdentifier(target) ? target.text : "";
    };
    const redAround = (node: ts.Node): boolean => {
      for (let n: ts.Node | undefined = node.parent; n && !ts.isSourceFile(n) && !ts.isBlock(n); n = n.parent) {
        if (ts.isObjectLiteralExpression(n)) {
          const keys = n.properties.map((property) => property.name?.getText(source));
          let parent = n.parent;
          while (ts.isConditionalExpression(parent) || ts.isParenthesizedExpression(parent)) parent = parent.parent;
          return /\bdanger\b/.test(n.getText(source)) || (keys.includes("title") && keys.includes("action")) ||
            (ts.isPropertyAssignment(parent) && parent.name.getText(source) === "destructive");
        }
        if (ts.isTemplateExpression(n) && n.getText(source).includes("<")) return /\bdanger\b/.test(n.getText(source));
        if (ts.isCallExpression(n) && !(ts.isIdentifier(n.expression) && TRANSPARENT.has(n.expression.text))) {
          return /\bdanger\b/.test(n.getText(source)) || callName(n) === "confirmDelete";
        }
      }
      return false;
    };
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        if (names.has(callName(node))) {
          const options = node.arguments[1];
          if (options && ts.isObjectLiteralExpression(options) && options.properties.some((property) =>
            ts.isSpreadAssignment(property) || (property.name && (ts.isComputedPropertyName(property.name) || /^['"]?quiet['"]?$/.test(property.name.getText(source)))))) quiet.push(`${path}: ${node.getText(source)}`);
          uses.push(`${path}: confirmDelete(${node.arguments[0]?.getText(source) ?? ""})`);
        }
        if (callName(node) === "t") {
          const keys: string[] = [];
          const collect = (inner: ts.Node): void => {
            if (ts.isStringLiteralLike(inner) && DESTRUCTIVE_KEY.test(inner.text) && DESTRUCTIVE_TAIL.test(inner.text)) keys.push(inner.text);
            ts.forEachChild(inner, collect);
          };
          node.arguments.forEach(collect);
          for (const key of keys) if (!redAround(node)) ordinary.push(`${path}: ${key}`);
        }
      }
      if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && /^['"]?danger['"]?$/.test(node.name.getText(source))) {
        const value = ts.isPropertyAssignment(node) ? node.initializer.getText(source) : node.name.text;
        if (value !== "false") {
          const object = node.parent;
          const context = ["label", "attrs", "id"].map((name) => object.properties.find((property): property is ts.PropertyAssignment =>
            ts.isPropertyAssignment(property) && property.name.getText(source) === name)).find(Boolean);
          uses.push(`${path}: danger for ${context?.initializer.getText(source) ?? object.parent.getText(source)} = ${value}`);
        }
      }
      if ((ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) &&
        (/(?:^|\s)danger(?:\s|$)/.test(node.text) || /\bclass\s*=\s*["'][^"']*\bdanger\b/.test(node.text))) {
        markup.push(`${path}: ${node.parent.getText(source)}`);
      }
      if (ts.isStringLiteral(node) && node.text === "trash" && !redAround(node)) ordinary.push(`${path}: a trash icon`);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  expect(quiet).toEqual([]);
  expect(uses.sort()).toEqual(destructive.sort());
  expect(markup.sort()).toEqual(redMarkup.sort());
  expect([...new Set(ordinary)].sort()).toEqual(notActions.sort());
  for (const file of mainFiles) expect(read(file), rel(file)).not.toMatch(/is-quiet/);

  const redFillSelectors = mainFiles.filter(file => file.endsWith(".css")).flatMap(file =>
    [...read(file).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, , body]) => /var\(--(?:on-)?close\)/.test(body!))
      .map(([, selector]) => `${rel(file)}: ${selector!.trim()}`));
  expect(redFillSelectors.sort()).toEqual([
    "members.css: .mb-confirm.mb-delete:not(.mb-ask) .mb-dlg-act .btn.pri",
    "members.css: .mb-confirm.mb-delete:not(.mb-ask) .mb-dlg-act .btn.pri:active:not(:disabled)",
    "members.css: .mb-confirm.mb-delete:not(.mb-ask) .mb-dlg-act .btn.pri:hover:not(:disabled)",
    "page-view.css: :root[data-page-tone] .window-chrome .window-close:is(:hover, :active)",
    "styles.css: .btn.pri.danger",
    "styles.css: .btn.pri.danger:active:not(:disabled)",
    "styles.css: .btn.pri.danger:hover:not(:disabled)",
    "styles.css: .window-close:active",
    "styles.css: .window-close:hover",
  ]);
}, 60_000);

describe("action rows", () => {
  test("primary is last, Cancel immediately precedes it, and destruction is first", () => {
    const html = actionRow({
      primary: { label: "Save", attrs: ' data-action="save" disabled' },
      secondary: btn("Cancel", "", ' data-action="cancel"'),
      destructive: { label: "Delete", attrs: ' data-action="delete"' },
    });
    expect([...html.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1])).toEqual(["delete", "cancel", "save"]);
    expect(html).toMatch(/class="action-destructive"><button[^>]*class="btn danger"/);
    expect(html).toMatch(/class="btn pri" data-action="save" disabled>Save<\/button><\/div>$/);
  });

  test("a removal action keeps its own space before Cancel", () => {
    const html = actionRow({ secondary: btn("Cancel"), destructive: { label: "Delete" } });
    expect(html).toMatch(/Delete<\/button><\/span><button[^>]*>Cancel<\/button><\/div>$/);
    expect(html).not.toContain("btn pri");
  });

  test("shared alignment, destructive separation and sticky footers use the app's tokens", () => {
    const css = read(join(MAIN, "styles.css"));
    expect(css).toMatch(/\.action-row\s*\{[^}]*justify-content:\s*flex-end/);
    expect(css).toMatch(/\.action-destructive\s*\{[^}]*margin-inline-end:\s*auto/);
    expect(css).toMatch(/\.action-row\.is-sticky\s*\{[^}]*position:\s*sticky[^}]*bottom:\s*0[^}]*background:\s*var\(--panel\)/);
  });

  test("a card's buttons stand at its right with the primary rightmost, and no sheet turns a card's row back to the left", () => {
    const turned = mainFiles.filter((f) => f.endsWith(".css")).flatMap((file) =>
      [...read(file).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]*\.card-actions(?![\w-])[^{}]*)\{([^{}]*)\}/g)]
        .filter(([, , body]) => /flex-(?:direction|flow)\s*:\s*(?:row|column)(?![\w-])|justify-content\s*:\s*(?:flex-end|end|right|left|space-between)/.test(body!))
        .map(([, selector]) => `${rel(file)} ${selector!.trim()}`));
    expect(turned).toEqual([]);
    expect(read(join(MAIN, "card.css"))).toMatch(/\.conversation-card \.card-actions \{[^}]*flex-direction: row-reverse;[^}]*justify-content: flex-start;/);
  });

  test("form footers use the shared row instead of hand-written button containers", () => {
    const rows = /<(?:div|span) class="(?:mb-dlg-act|mb-ract|av-crop-act|cs-acts|add-acts|svc-acts|addword-actions|rules-acts)"/;
    expect(sources.filter((f) => !["providers.ts", "model-picker.ts"].includes(rel(f)) && rows.test(read(f))).map(rel)).toEqual([]);
    for (const file of ["member-dialogs.ts", "avatar-settings.ts", "connections.ts", "services.ts", "messaging.ts", "pages/dictionary.ts", "setup-rows.ts", "safety-rules.ts"]) {
      expect(read(join(MAIN, file)), file).toContain("actionRow(");
    }
  });
});

describe("buttons", () => {
  const ALLOWED_CLASS = [
    "btn", "sel", "tg", "tab", "nav", "usage-box", "menu-choice", "menu-action", "lang-item", "lm-main", "mp-star", "mp-opt", "mp-dd", "chip-x", "sess", "mb-preset", "mb-slime-color", "message-quote",
  ];
  const ALLOWED_ROLE = ["option", "menuitem", "menuitemradio", "menuitemcheckbox", "radio", "checkbox", "switch", "tab"];
  const classOf = (tag: string): string[] => (/\bclass="([^"]*)"/.exec(tag)?.[1] ?? "").split(/\s+/).filter(Boolean);
  const roleOf = (tag: string): string => /\brole="([^"]*)"/.exec(tag)?.[1] ?? "";

  test("every <button> in the code and the translations carries an allowed class or role", () => {
    const bad: string[] = [];
    for (const file of [...sources, ...i18nFiles]) {
      for (const [raw] of read(file).matchAll(/<button\b[^>]*>/g)) {
        const tag = raw.replace(/\\"/g, '"').replace(/\$\{[^}]*\}/g, "");
        const ok = classOf(tag).some((c) => ALLOWED_CLASS.includes(c)) || ALLOWED_ROLE.includes(roleOf(tag));
        if (!ok) bad.push(`${rel(file)}: ${tag}`);
      }
    }
    expect(bad).toEqual([]);
  });

  test("no clickable text: the old icon-btn class and the link look are gone", () => {
    const all = [...sources, ...i18nFiles, ...mainFiles.filter((f) => f.endsWith(".css"))].map(read).join("\n");
    expect(all).not.toMatch(/icon-btn|class="link"|class="quiet"/);
  });

  test("page back and close controls use one shared button: a 20 px glyph in a round 36 px place that fills only under the pointer", () => {
    for (const file of sources.filter(file => file !== join(MAIN, "ui.ts"))) {
      expect(read(file), file).not.toMatch(/\bicon(?:Button|Btn)\("left", t\("[^"]*(?:back|Back)"\)/);
    }
    const styles = read(join(MAIN, "styles.css"));
    const shared = /^\.btn\.icon:is\(\.back-button, \.close-button\)\s*\{([^}]*)\}/m.exec(styles)?.[1] ?? "";
    expect(shared).toMatch(/width: 36px;[^}]*height: 36px;[^}]*border-radius: var\(--r-pill\)/);
    expect(shared).not.toMatch(/background|box-shadow|border:/);
    expect(styles).toMatch(/^\.btn\.icon:is\(\.back-button, \.close-button\) \.i \{ width: 20px; height: 20px; stroke-width: 1\.6; \}/m);
    expect(styles).toContain(".store-dialog) .btn.icon:not(.back-button, .close-button) .i, .page-agent .cmp-bar .btn:is(.cmp-attach, .cmp-voice) .i { width: 18px; height: 18px; }");
    expect(read(join(MAIN, "members.css"))).not.toContain(".close-button .i {");
  });

  test("icon-only controls have no hover/active surface and keep keyboard focus", () => {
    const strip = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");
    const styles = strip(read(join(MAIN, "styles.css")));
    expect(styles).toMatch(/\.btn\.icon\s*\{[^}]*background:\s*transparent/);
    expect(styles).toMatch(/\.btn\.icon:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--focus\)/);
    const classes = new Set(["icon", "cmp-attach", "cmp-send", "cmp-voice", "mp-star", "chip-x", "window-button", "window-close"]);
    const composer = strip(read(join(MAIN, "agent.css")));
    expect(composer).toMatch(/\.composer \.cmp-bar \.cmp-pair \.btn\.task-action \{[^}]*background: var\(--round-fill, var\(--accent\)\);[^}]*color: var\(--round-ink, var\(--on-accent\)\);/);
    for (const file of sources) {
      const source = read(file);
      for (const call of source.matchAll(/\bicon(?:Button|Btn)\(/g)) {
        let depth = 1, quote = "", arg = "";
        const args: string[] = [];
        for (let i = call.index! + call[0].length; i < source.length && depth; i++) {
          const c = source[i]!;
          if (quote) { arg += c; if (c === "\\") { arg += source[++i]; } else if (c === quote) quote = ""; continue; }
          if (c === '"' || c === "'" || c === "`") { quote = c; arg += c; }
          else if (c === "(") { depth++; arg += c; }
          else if (c === ")") { if (--depth) arg += c; else args.push(arg); }
          else if (c === "," && depth === 1) { args.push(arg); arg = ""; }
          else arg += c;
        }
        for (const match of (args[3] ?? "").matchAll(/["'`]([a-z][\w -]*)["'`]/g))
          match[1]!.split(/\s+/).forEach(cls => classes.add(cls));
      }
    }
    for (const modifier of ["pri", "sm", "row", "danger", "btn"]) classes.delete(modifier);
    const allowlist: readonly string[] = [
      'sidebar.css: .side .side-foot .btn.icon[aria-current="page"]:active:not(:disabled)',
      "sidebar.css: .side .btn.icon:hover:not(:disabled)", "sidebar.css: .side .btn.icon:active:not(:disabled)",
      "sidebar.css: .side .btn.icon.mb-tool[data-col]:hover:not(:disabled)", "sidebar.css: .side .btn.icon.mb-tool[data-col]:active:not(:disabled)",
      'sidebar.css: :root[data-sidebar-collapsed] .side .side-foot :is(.btn.icon[data-col="add"], .sidebar-apps, .sidebar-update-btn):is(:hover, :active):not(:disabled)',
      ...[':is(:hover, [aria-expanded="true"]):not(:disabled)', ":active:not(:disabled)"].flatMap(state => [
        `styles.css: :is(.page-agent .mb-det-head, .page-agent .mb-head .ra-tools, .page-agent .mb-head .mb-head-l, .page-agent .mb-head .room-picker, .peer-chat > header, .lb-head, .room-side-thread > header, .desktop-panel[data-expanded] .desktop-dock, .ms-bar, .ms-cover, .store-dialog) .btn.icon${state}`,
        `styles.css: .page-agent .cmp-bar .btn:is(.cmp-attach, .cmp-voice)${state}`,
      ]),
      'agent.css: .composer .cmp-bar .cmp-pair .btn.task-action:is(:hover, :active, [aria-expanded="true"]):not(:disabled)',
      'agent.css: .composer .cmp-bar .cmp-pair .btn.task-action:active:not(:disabled)',
      'desktop-viewer.css: .window-chrome > .btn.icon[data-desktop="collapse"]:hover:not(:disabled)',
      'desktop-viewer.css: .window-chrome > .btn.icon[data-desktop="collapse"]:active:not(:disabled)',
      "agent.css: .media-lightbox .lb-card > .btn.icon:is(.lb-close, .lb-copy):hover:not(:disabled)",
      "agent.css: .media-lightbox .lb-card > .btn.icon:is(.lb-close, .lb-copy):active:not(:disabled)",
      "styles.css: .window-button:hover", "styles.css: .window-button:active",
      "styles.css: .window-close:hover", "styles.css: .window-close:active",
      ...["light", "dark"].flatMap(tone => [":hover", ":active"].map(state => `page-view.css: :root[data-page-tone="${tone}"] .window-chrome .window-button:not(.window-close)${state}`)),
      "styles.css: .ob-foot .ob-pair .btn.icon.ob-go:hover:not(:disabled)", "styles.css: .ob-foot .ob-pair .btn.icon.ob-go:active:not(:disabled)", "styles.css: .ob-foot .ob-pair .btn.icon.ob-prev:hover:not(:disabled)", "styles.css: .ob-foot .ob-pair .btn.icon.ob-prev:active:not(:disabled)",
      "styles.css: .field .btn.icon.field-go:hover:not(:disabled)", "styles.css: .field .btn.icon.field-go:active:not(:disabled)",
      "styles.css: .btn.icon:is(.back-button, .close-button):hover:not(:disabled)", "styles.css: .btn.icon:is(.back-button, .close-button):active:not(:disabled)",
      ...["hover", "active"].map(state => `agent.css: .page-agent .btn:is(.quote-action, .conversation-latest, .attachment-video .attachment-open):${state}:not(:disabled)`),
      "agent.css: .page-agent :is(.mb-chat, .room-side-thread) .btn:is(.conversation-latest[data-news], .waiting-cards):is(:hover, :active):not(:disabled)",
      "conversations.css: .peer-chat > .btn.peer-latest:hover:not(:disabled)",
    ];
    const violations = (css: string): string[] => [...strip(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selectors, body]) => {
      const surfaces = [...body!.matchAll(/(?:^|;)\s*background(?:-color|-image)?\s*:\s*([^;]+)/g)]
        .filter(([, value]) => !/^(?:transparent|none)\s*(?:!important)?$/.test(value!.trim()));
      if (!surfaces.length) return [];
      return selectors!.split(/,(?![^()]*\))/).filter(selector => /:(?:hover|active)\b/.test(selector) &&
        [...selector.matchAll(/\.([\w-]+)/g)].some(([, cls]) => classes.has(cls!))).map(selector => selector.trim());
    });
    expect(violations(".btn.icon:hover { background: var(--hover); }")).toEqual([".btn.icon:hover"]);
    expect(violations(".cmp-voice:active { background-color: var(--pressed); }")).toEqual([".cmp-voice:active"]);
    const bad = mainFiles.filter(file => file.endsWith(".css")).flatMap(file =>
      violations(read(file)).map(selector => `${rel(file)}: ${selector}`).filter(rule => !allowlist.includes(rule)));
    expect(bad).toEqual([]);
  });

  test("the icon-only buttons are made by iconButton / iconBtn, which say what they do in their label and tooltip", () => {
    const ui = read(join(MAIN, "ui.ts"));
    expect(ui).toMatch(/export const iconButton = [\s\S]*?class="btn icon\$\{[\s\S]*?aria-label="\$\{esc\(label\)\}" title="\$\{esc\(label\)\}"/);
    const byHand = sources.filter((f) => rel(f) !== "ui.ts" && /class="btn icon/.test(read(f))).map(rel);
    expect(byHand).toEqual([]);
  });
});

describe("type weight", () => {
  const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");
  const sheets = (): [string, string][] => mainFiles.filter((f) => f.endsWith(".css")).map((f) => [rel(f), stripComments(read(f))]);

  test("weights come from the tokens, and only card headings, the welcome's name and the headings and bold words of a message or the composer are heavier than medium", () => {
    const bad: string[] = [];
    for (const [file, css] of sheets()) {
      for (const m of css.matchAll(/([^{}]*)\{[^{}]*?font-weight:\s*([^;}\s]+)/g)) {
        if (m[1].trim() === "@font-face") continue;
        const inWords = m[2] === "var(--weight-bold)" &&
          (/^\.(message-text|cmp-input) :is\(h1, h2, h3, h4, h5, h6, b, strong\)$/.test(m[1].trim()) || [".card-title", ".approval-line b", ".conversation-card.next-step p", '.ob[data-step="welcome"] .ob-col > h2.ob-brand'].includes(m[1].trim()));
        if (!inWords && !/^(var\(--weight-(regular|medium|semibold)\)|400|500|inherit|100)$/.test(m[2])) bad.push(`${file}: ${m[1].trim()} ${m[2]}`);
      }
      for (const m of css.matchAll(/\bfont:\s*(\d{3}|bold)\b/g)) if (!/^(400|500)$/.test(m[1])) bad.push(`${file}: ${m[0]}`);
    }
    expect(bad).toEqual([]);
    expect(read(join(MAIN, "styles.css"))).toMatch(/--weight-semibold:\s*500; --weight-bold:\s*600;/);
  });

  test("a chosen, current or pressed item changes its background or colour, never its weight", () => {
    const bad: string[] = [];
    for (const [file, css] of sheets()) {
      for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
        if (/aria-(current|selected|pressed|checked)|\.is-(today|live|active|wait)\b/.test(m[1]) && /font-weight/.test(m[2])) bad.push(`${file}: ${m[1].trim().slice(0, 90)}`);
      }
    }
    expect(bad).toEqual([]);
  });
});

describe("colours", () => {
  const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");
  const COLOUR = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/;

  test("no #hex / rgb() in the style sheets outside the token blocks of styles.css", () => {
    const bad: string[] = [];
    for (const file of mainFiles.filter((f) => f.endsWith(".css"))) {
      let css = stripComments(read(file));
      if (rel(file) === "styles.css") css = css.replace(/(?::root(?:\[data-(?:theme|skin)="[a-z]+"\]){0,2}(?:,\s*\.skin-sample\[data-preview="[a-z]+"\]\[data-mode="(?:light|dark)"\])?|\.skin-sample\[data-preview="[a-z]+"\]\[data-mode="(?:light|dark)"\])\s*\{[^}]*\}/g, "");
      css.split("\n").forEach((line, i) => COLOUR.test(line) && bad.push(`${rel(file)}:${i + 1}: ${line.trim().slice(0, 80)}`));
    }
    expect(bad).toEqual([]);
  });

  test("the token block holds colours only as custom properties, brand colours as --brand-*", () => {
    const css = stripComments(read(join(MAIN, "styles.css")));
    const blocks = [...css.matchAll(/:root(?:\[data-theme="dark"\])?\s*\{([^}]*)\}/g)].map((m) => m[1]);
    for (const body of blocks) {
      for (const decl of body.split(";").map((d) => d.trim()).filter(Boolean)) {
        if (COLOUR.test(decl)) expect(decl).toMatch(/^--[a-z0-9-]+:/);
      }
    }
    const brand = [...css.matchAll(/(--brand-[a-z0-9-]+):\s*#/g)].map((m) => m[1]);
    expect(brand).toContain("--brand-telegram");
  });

  test("no colour literals in the main window's code, apart from the service logos and the mascots' art", () => {
    const logoFiles = ["service-icons.ts", "brand.ts", "slime.ts"];
    const bad = sources
      .filter((f) => !logoFiles.includes(rel(f)))
      .filter((f) => /#[0-9a-fA-F]{6}\b|\brgba?\(/.test(read(f)))
      .map(rel);
    expect(bad).toEqual([]);
  });
});

describe("tabs", () => {
  test("the segmented filter is used by History, Dictionary, Vault, the member Library, Usage's analysis and the monthly limit only", () => {
    const users = sources.filter((f) => /kind: "filter"|\btabs seg\b/.test(read(f))).map(rel).sort();
    expect(users).toEqual(["member-panel-work.ts", "pages/dictionary.ts", "pages/history.ts", "ui.ts", "usage-analysis.ts", "usage-cap.ts", "vault.ts"]);
  });

  test("there is one tab implementation: the old class names are gone", () => {
    const all = [...sources, ...i18nFiles, ...mainFiles.filter((f) => f.endsWith(".css"))].map(read).join("\n");
    expect(all).not.toMatch(/cs-seg|class="mp-tabs?"|\.mp-tab\b|btn seg/);
  });
});

describe("translations", () => {
  test("onboarding.* keys are used by the guide alone", () => {
    const bad = sources.filter((f) => !rel(f).startsWith("onboarding/") && /["'`]onboarding\./.test(read(f))).map(rel);
    expect(bad).toEqual([]);
  });

  test("no new numbered keys outside the ones that exist", () => {
    const numbered = (cat: Record<string, string>): number => Object.keys(cat).filter((k) => /\.\d{3}$/.test(k)).length;
    expect(numbered(zhTW)).toBeLessThanOrEqual(220);
  });

  const MARKUP_ALLOWLIST = new Set([
    "languages.007", "languages.008", "main.004", "main.005", "common.or",
    "dictionary.004", "dictionary.005", "dictionary.008", "dictionary.009", "dictionary.018", "dictionary.019",
    "history.005", "history.006", "history.010", "history.011", "history.013",
    "home.017", "home.025", "home.026", "settings.084", "history.dayEmpty",
  ]);

  test.each([
    ["zh-TW", zhTW],
    ["en", en],
    ["ja", ja],
  ] as const)("%s: only the frozen list of strings contains '<'", (_name, catalog) => {
    const offenders = Object.entries(catalog as Record<string, string>)
      .filter(([, value]) => value.includes("<"))
      .map(([key]) => key)
      .filter((key) => !MARKUP_ALLOWLIST.has(key));
    expect(offenders).toEqual([]);
  });
});

describe("icons", () => {
  const SIZES = new Set(["16px", "18px", "20px", "var(--menu-icon)"]);
  const NOT_ICONS = new Set([".slime-cels > svg", ".slime-prop-cels > svg", ".slime-blink-cels > svg", ".window-button svg", ".rs-spark > svg", ".rc-svg", ".rc-disc > svg"]);
  const strip = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");
  const cssFiles = [...mainFiles.filter((f) => f.endsWith(".css")), ...overlaySheets];
  const iconRules = (): { file: string; selector: string; body: string }[] =>
    cssFiles.flatMap((file) =>
      [...strip(read(file)).matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selectors, body]) =>
        selectors
          .split(",")
          .map((s) => s.trim())
          .filter((s) => /(\.i|\bsvg)(?![\w-])/.test(s) && !NOT_ICONS.has(s))
          .map((selector) => ({ file: rel(file), selector, body })),
      ),
    );

  test("an icon is shown at 16 to 20 px, in a menu at 15, never smaller but for the marks named here", () => {
    const GLASS = new Map([[".field.search > .i", "14px"], [".ra-find-ic .i", "14px"]]);
    const SMALL_MARK = new Map([[".cs-mini .mono > .i", "12px"], [".cs-tile.sm .mono > .i", "14px"], [".btn.cs-acct-add > .i", "12px"], [".cb-pick-name .i", "14px"], [".cmp-model .mp-trigger .cb-zap .i", "14px"]]);
    const bad = iconRules().flatMap(({ file, selector, body }) =>
      [...body.matchAll(/(?:^|;)\s*(width|height)\s*:\s*([^;]+)/g)]
        .filter(([, , value]) => !SIZES.has(value.trim()) && GLASS.get(selector) !== value.trim() && SMALL_MARK.get(selector) !== value.trim() && !(file === "sidebar.css" && selector === ".room-avatar > .av > svg.i" && value.trim() === "100%") && !(file === "sidebar.css" && selector === ".sidebar-app-marks :is(svg" && value.trim() === "18px") && !(file === "agent.css" && ((selector === ".attachment-drop > .i" && value.trim() === "28px") || (selector === ".composer .cmp-pair .cmp-send .i" && value.trim() === "32px"))))
        .map(([, prop, value]) => `${file}: ${selector} { ${prop}: ${value.trim()} }`),
    );
    expect(iconRules().length).toBeGreaterThan(10);
    expect(bad).toEqual([]);
    const defined = cssFiles.flatMap((file) => [...strip(read(file)).matchAll(/([^{}]+)\{[^{}]*?--menu-icon: ([^;]+);/g)].map(([, selector, icon]) => [rel(file), selector!.trim(), icon]));
    expect(defined).toEqual([["styles.css", ".menu", "15px"]]);
    expect(read(join(MAIN, "composer-brain.css"))).toContain(".cb-check .tick { display: block; width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.6;");
    expect(read(join(MAIN, "styles.css"))).toContain(".menu .ck .tick { width: 16px; height: 16px; stroke-width: 1.6; }");
  });

  test("an icon keeps the stroke of 2 it is drawn for, and only the way back and the close are drawn with 1.6", () => {
    const WAY_OUT = ".btn.icon:is(.back-button, .close-button) .i { width: 20px; height: 20px; stroke-width: 1.6; }";
    expect(read(join(MAIN, "styles.css"))).toContain(WAY_OUT);
    const bad = iconRules()
      .filter(({ file, selector }) => file !== "styles.css" || selector !== ".close-button) .i")
      .filter(({ body }) => [...body.matchAll(/stroke-width\s*:\s*([^;]+)/g)].some(([, value]) => value.trim() !== "2"))
      .map(({ file, selector }) => `${file}: ${selector}`);
    expect(bad).toEqual([]);
  });

  test("no page keeps a copy of an icon: every drawing of the set comes from icon-set.ts", () => {
    const drawings = [...read(join(SRC, "main/icon-set.ts")).matchAll(/d=\\"([^\\"]{12,})\\"/g)].map(([, d]) => d);
    expect(drawings.length).toBeGreaterThan(50);
    const copies = sources.filter((f) => {
      if (["ui.ts", "icon-set.ts"].includes(rel(f))) return false;
      const text = read(f);
      return text.includes('viewBox="0 0 16 16"') || drawings.some((d) => text.includes(d));
    }).map(rel);
    expect(copies).toEqual([]);
  });
});

describe("selection and arrival", () => {
  const sheets = [...mainFiles.filter((f) => f.endsWith(".css")), ...overlaySheets];
  const rules = sheets.flatMap((file) =>
    [...read(file).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({ file: rel(file), selectors: selectors!.trim(), body: body! })));
  const SELECTABLE = new Set([
    ':is(input, textarea, [contenteditable]:not([contenteditable="false"]), .message-text)', ".thread", ".bubble", ".ans", ".tn-detail",
    ".file-source, .file-table, .pdf-text :is(span, br)", ".template-path", ".dl-code", ".hdetail .raw",
    ":is(.sr-card, .rp-doc, .pgv-reply, .rv-dialog, .mb-tab-body, .skl-page, .cs-page, .template-preview, [data-room-board], .conversation-card, .ms-name, .ms-meta, .startup-update-result), :is(.mb-dialog, .cs-dialog) p",
  ]);

  test("only fields, readable conversation text and the few other things kept to copy allow text selection", () => {
    expect(rules.find(({ file, selectors }) => file === "styles.css" && selectors === "body")?.body).toMatch(/user-select:\s*none/);
    const selectable = rules.filter(({ body }) => /user-select:\s*text/.test(body)).map(({ file, selectors }) => `${file}: ${selectors}`);
    expect(selectable.filter((rule) => !SELECTABLE.has(rule.slice(rule.indexOf(": ") + 2)))).toEqual([]);
    expect(selectable).toHaveLength(SELECTABLE.size);
  });

  test("pressing a card control cannot select its label, while plain cells, paragraphs and descriptions stay selectable", async () => {
    const { Window } = await import("happy-dom");
    const browser = new Window(), doc = browser.document;
    const style = doc.createElement("style");
    style.textContent = rules.filter(rule => /\buser-select\s*:/.test(rule.body)).map(rule => `${rule.selectors} { ${rule.body} }`).join("\n");
    doc.head.append(style);
    doc.body.innerHTML = `<div class="thread">
      <section class="rich-block message-table">
        <button data-rich-act="table-chart" data-select="none">Chart</button><button data-rich-act="copy-table" data-select="none">Copy</button>
        <table><tr><th><strong data-select="text">Fee</strong></th><th data-select="text">Heading</th></tr>
        <tr><td data-select="text">Value</td><td><code role="link" data-select="none">File</code></td></tr></table>
      </section>
      <section class="rich-block rich-form">
        <div class="map-row" data-point="A"><span data-select="none">Place</span></div>
        <svg><g class="map-mark" data-point="A"><text data-select="none">1</text></g><rect data-point="B" data-select="none"/><circle data-point="C" data-select="none"/></svg>
        <article class="board-card" data-point="D" data-select="none">Task</article>
        <div class="wx-day" data-select="text">Today</div><div class="wx-day" data-act="day" data-select="none">Tomorrow</div>
        <div data-rich-act="open-diagram" data-select="none">Diagram</div><span role="button" data-select="none">Open</span>
      </section>
      <section class="rich-block message-tasks"><ul>
        <li class="message-task"><input type="checkbox" data-select="none"><span data-select="text">Check</span></li>
        <li class="message-task"><input type="checkbox" disabled><span data-select="text">Read only</span></li>
      </ul></section>
      <details class="rich-block message-details" open><summary data-select="none">Details</summary><p data-select="text">Paragraph</p></details>
      <section class="conversation-card"><p class="card-body" data-select="text">Description</p>
        <label><span data-select="none">Subject</span><input data-select="text"></label>
        <label><span data-select="text">Sent</span><input disabled></label>
        <button class="tab" aria-pressed="true" data-select="none">Month</button>
        <button class="btn" data-select="none">Save</button><span role="tab" data-select="none">Week</span>
        <span role="button" data-select="none">Next</span><span data-act="pick" data-select="none">Pick</span>
        <span data-rich-act="expand" data-select="none">Expand</span>
      </section>
      <section class="conversation-card pg-card"><header class="card-head" data-select="none">Page</header><div class="pg-body" data-state="ready"></div></section>
      <section class="conversation-card pg-card"><header class="card-head" data-select="text">Page</header><div class="pg-body" data-state="failed"></div></section>
      <button class="btn me-file attachment-file" data-act="attachment-open"><span data-select="none">Document</span></button>
      <button class="btn attachment-file pg-link" data-page-act="report" data-select="none">Report</button>
      <button class="btn me-file attachment-file" disabled><span data-select="text">Unavailable</span></button>
      <div class="me-file attachment-audio"><button data-mp-act="rate" data-select="none">Speed</button>
        <input type="range" data-select="none"><span class="me-file-t" data-select="text">Recording</span>
      </div>
      <div class="media-card"><button data-act="lightbox" data-select="none">View</button><input type="range" data-select="none"><p class="media-desc" data-select="text">Caption</p></div>
    </div>`;
    try {
      for (const node of doc.querySelectorAll("[data-select]")) {
        let value = "";
        for (let el: typeof node | null = node; el && (!value || value === "auto"); el = el.parentElement) {
          value = browser.getComputedStyle(el).getPropertyValue("user-select");
        }
        expect.soft(value, node.outerHTML).toBe(node.getAttribute("data-select"));
      }
    } finally { await browser.happyDOM.abort(); }
  });

  test("a selected @mention keeps its face where the @ is and never shows the typed @", () => {
    expect(rules.find(({ selectors }) => selectors === ".mention-at::selection")?.body).toMatch(/-webkit-text-fill-color:\s*transparent/);
  });

  test("an @mention's face has a place of its own, 2 px clear of the word before it and of the name, in the composer and the bubble", () => {
    const body = (selectors: string): string => rules.find((rule) => rule.selectors === selectors)?.body ?? "";
    expect(body(".mention-ico .i, .mention-ico .mono")).toMatch(/width:\s*16px/);
    expect(body(".mention-at")).toMatch(/display:\s*inline-block;.*inline-size:\s*20px/);
    expect(body(".mention-at > .mention-ico")).toMatch(/inset-inline-end:\s*2px;.*translate:\s*none/);
    expect(body(".cmp-input .mention-slot > .mention-ico")).toMatch(/translate:\s*2px 0/);
  });

  test("a page, a member's page and a Settings pane appear at once, with no motion that could push a scrollbar into view", () => {
    const page = /(?:\.main\s*>\s*\[data-page\]|\.page-agent\s*>\s*\S+|\.ms-pane|\.modal-body|\.svc-page|\.svc-view)(?:[.:[][^\s>+~]*)?$/;
    const frames = new Map(sheets.flatMap((file) =>
      [...read(file).matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}/g)].map(([, name, steps]) => [name!, steps!] as const)));
    const fadeOnly = (body: string): boolean => {
      const name = /animation\s*:\s*([\w-]+)/.exec(body)?.[1];
      const steps = name ? frames.get(name) : undefined;
      return !!steps && [...steps.matchAll(/([\w-]+)\s*:/g)].every(([, property]) => property === "opacity");
    };
    const entering = rules.filter(({ selectors, body }) => /animation\s*:/.test(body) && selectors.split(",").some((one) => page.test(one.trim())));
    expect(entering.filter(({ body }) => !fadeOnly(body)).map(({ file, selectors }) => `${file}: ${selectors}`)).toEqual([]);
    expect(entering.map(({ file, selectors }) => `${file}: ${selectors}`)).toEqual(["member-settings.css: .ms-pane:not([hidden])"]);
  });

  test("the new-messages line and the names a member says are written in that member's colour", () => {
    expect(rules.find(({ selectors }) => selectors === ".thread > .thread-new")?.body).toMatch(/color:\s*var\(--member-accent,/);
    expect(rules.find(({ selectors }) => selectors === ".thread-new::before, .thread-new::after")?.body).toMatch(/background:\s*currentColor/);
    expect(rules.find(({ selectors }) => selectors === ":is(.mention-chip, .mention-name)[style]")?.body).toMatch(/color:\s*var\(--mention-accent\)/);
    expect(rules.find(({ selectors }) => selectors === ".mention-name > .mention-ico")?.body).toMatch(/position:\s*static;.*display:\s*inline-grid;.*margin-inline-end:\s*4px/);
    expect(rules.find(({ selectors }) => selectors === ".sys .event-person > b[style]")?.body).toMatch(/color:\s*var\(--person-accent\)/);
  });
});

test("a Settings section's title starts where its card's words start: every stylesheet insets it by the card's own padding", () => {
  expect(read(join(MAIN, "settings-polish.css"))).not.toMatch(/\.set-messaging\b/);
  const TITLES = /\.sgroup\s*>\s*(?:h2|\.data-heading\s*>\s*h2)|\.run-allowance\s*>\s*header\s+h2/;
  const inset: string[] = [];
  for (const file of mainFiles.filter((f) => f.endsWith(".css"))) {
    const css = read(file).replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!selectors!.split(",").some((one) => TITLES.test(one) && /\.(?:modal-body|run-allowance|usage-content|models-page)\b/.test(one))) continue;
      for (const [, property, value] of body!.matchAll(/(margin(?:-left|-inline(?:-start)?)?|padding(?:-left|-inline(?:-start)?)?)\s*:\s*([^;]+)/g)) {
        const parts = value!.trim().split(/\s+/);
        const left = /-(?:left|inline-start)$/.test(property!) ? parts[0] : /-inline$/.test(property!) ? parts[0] : parts[parts.length === 4 ? 3 : parts.length >= 2 ? 1 : 0];
        if (left && left !== "var(--card-pad)" && !(left === "0" && selectors!.includes(".data-heading"))) inset.push(`${rel(file)}: ${selectors!.trim()} { ${property}: ${value!.trim()} }`);
      }
    }
  }
  expect(inset).toEqual([]);
  const shared = read(join(MAIN, "styles.css"));
  expect(shared).toMatch(/^\.sgroup > h2 \{ margin: 0 0 var\(--sp-2\) var\(--card-pad\); \}$/m);
  expect(shared).toMatch(/^\.modal-body \.sgroup > \.data-heading \{ padding-inline-start: var\(--card-pad\); border-inline-end-width: 0; \}$/m);
  expect(shared).toMatch(/^:is\(\.modal-body, \.svc-page, \.ms-pane, \.mb-dlg-body\) \.slist \{ --slist-pad: var\(--card-pad\);/m);
});

test("a button filling a row that opens draws no ground of its own", () => {
  for (const [file, button] of [["providers", ".pv-item > .btn.pv-open"], ["member-settings", ".ms-row > .btn.ms-open"], ["skill-library", ".skl .btn:is(.skl-open, .skl-doc-open)"]]) {
    expect(read(join(MAIN, file + ".css")), file).toContain(`\n${button}:is(:hover, :active):not(:disabled) { background: transparent; }`);
  }
});

test("navigable Settings rows share an edge-to-edge hover layer (R-UI-187)", () => {
  const shared = read(join(MAIN, "styles.css"));
  expect(shared).toMatch(/\.slist > \.row\.row-open::after\s*\{[^}]*inset:\s*0 calc\(-1 \* var\(--slist-pad\)\)/);
  expect(shared).toMatch(/\.slist > \.row\.row-open:hover:not\(:disabled\)::after\s*\{\s*background:\s*var\(--hover\)/);
  const lists = ["services", "providers", "skill-library", "member-settings", "vault", "safety-rules"];
  for (const file of ["styles", ...lists]) {
    const css = read(join(MAIN, file + ".css"));
    expect(css, file).not.toMatch(/[^{}]*(?:\.row-open|\.slist|\.svc-srv|\.skl-entry)[^{}]*:hover[^{}]*::before[^{}]*\{/);
    if (file !== "styles") expect(css, file).not.toMatch(/\.row-open[^{}]*::after[^{}]*\{/);
  }
  const services = read(join(MAIN, "services.ts")).split("// ---------- state ----------")[0]!;
  const legacy = services.split(/function onboardingItemHTML|const cardHTML|export function onboardingAbilitiesHTML|export const servicesPageOpen/);
  expect(legacy.filter(part => /class="cs-(list|item)\b/.test(part))).toEqual([legacy[1], legacy[3]]);
});

test("the About card divides its rows as every other card does (R-UI-187)", () => {
  const shared = read(join(MAIN, "styles.css"));
  expect(shared).toMatch(/\.modal-body \.slist > \.row \+ \.row::before,[^{]+\{\s*display: none;\s*\}/);
  expect(shared).toMatch(/:is\(\.set-content, \.svc-page, \.ms-pane\) \.slist > \.row \+ \.row::before\s*\{\s*display: block;\s*\}/);
});

test("a grid that scrolls inside a capped height sizes its rows by their content (R-UI-181)", () => {
  const squashable: string[] = [];
  for (const file of mainFiles.filter((f) => f.endsWith(".css"))) {
    const css = read(file).replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const grid = /(?:^|;)\s*display\s*:\s*grid\b/.test(body!);
      const capped = /(?:^|;)\s*max-height\s*:\s*(?!none\b)[^;]+/.test(body!);
      const scrolls = /(?:^|;)\s*overflow(?:-y)?\s*:\s*(?:[\w-]+\s+)?(?:auto|scroll)\b/.test(body!);
      if (grid && capped && scrolls && !/grid-auto-rows\s*:\s*(?:max-content|min-content)\b/.test(body!)) squashable.push(`${rel(file)}: ${selectors!.trim()}`);
    }
  }
  expect(squashable).toEqual([]);
});

test("a scrolled page's bar takes the pointer, so nothing under it is pressed, and the wheel over it scrolls the page (R-UI-182)", () => {
  const shared = read(join(MAIN, "styles.css")).replace(/\r\n/g, "\n");
  expect(shared).toMatch(/^\.modal\[data-scrolled\] \.modal-body:not\(:has\(\.page-bar\)\)::before \{ content: ""; display: block; position: sticky; z-index: 3; top: calc\(-1 \* var\(--body-top, var\(--body-pad\)\)\); height: var\(--bar-h\); margin: calc\(-1 \* var\(--body-top, var\(--body-pad\)\)\) 0 calc\(var\(--body-top, var\(--body-pad\)\) - var\(--bar-h\)\); \}$/m);
  expect(shared).toMatch(/^\.modal\[data-scrolled\] \.modal-body \.page-bar \{ pointer-events: auto; \}$/m);
});

test("every Settings page keeps one rhythm: 24 px between groups, an 18 px name line and 8 px to its card (R-UI-172)", () => {
  const sheet = (name: string): string => read(join(MAIN, name + ".css")).replace(/\r\n/g, "\n");
  expect(sheet("providers")).toMatch(/^\.models-page \{[^}]*gap: var\(--sp-5\);/m);
  expect(sheet("usage-analysis")).toMatch(/^\.usage-content:not\(\[hidden\]\) \{[^}]*gap: var\(--sp-5\);/m);
  expect(sheet("usage-analytics")).toMatch(/^\.run-allowance > header \{[^}]*margin-bottom: calc\(var\(--sp-2\) - var\(--sp-3\)\); \}$/m);
  expect(sheet("settings-polish")).toMatch(/^\.data-heading > \.btn \{ margin-block: calc\(\(18px - var\(--h-ctl\)\) \/ 2\); \}$/m);
  expect(sheet("settings-polish")).toMatch(/^\.data-heading > \.btn\.sm \{ margin-block: calc\(\(18px - var\(--h-ctl-sm\)\) \/ 2\); \}$/m);
  expect(sheet("vault")).toMatch(/^\.vault-heading > \.vault-actions \{ margin-block: calc\(\(18px - var\(--h-ctl\)\) \/ 2\); margin-left: auto; \}$/m);
});

test("a heading and a footnote carry their card's hairline, and the pages' column keeps its whole width (R-UI-172)", () => {
  const shared = read(join(MAIN, "styles.css")).replace(/\r\n/g, "\n");
  const edged = /^:is\(\.modal-body, \.svc-page, \.ms-pane, \.mb-dlg-body\) :is\(([^{}]*)\) \{ border-inline: var\(--hair\) solid transparent; \}$/m.exec(shared)?.[1]?.split(", ") ?? [];
  for (const one of ["h1:where(:not(.cs-app h1):not(.skl-doc h1):not(.cs-top h1))", ".cs-page .cs-app", ".skl-page .cs-app", ".cs-page .cs-desc", ".skl-page .cs-desc", ".cs-page > .note", ".skl-page .skl-skipped", ".skl-doc", ".sgroup > h2", ".sgroup > .data-heading", ".sgroup > .foot", ".vault-heading h2", ".vault > .dim", ".vault-words > .dim", ".run-allowance > header h2", ".ms-head", ".tpl-sec > h4", ".tpr-field h4", ".cs-page h3"]) expect(edged, one).toContain(one);
  const proactive = read(join(MAIN, "proactive.css")).replace(/\r\n/g, "\n");
  expect(proactive).toContain(".rz-h { margin: var(--sp-3) var(--sp-4) 0; border-inline: var(--hair) solid transparent;");
  expect(proactive).toContain(".rz-card { display: grid; grid-template-columns: minmax(0, 1fr); padding: 4px; border: var(--hair) solid");
  expect(proactive).toContain("min-height: 58px; padding: 9px 12px;");
  expect(shared).toMatch(/^\.modal-nav \{[^}]*padding: var\(--nav-pad\) 0 var\(--nav-pad\) var\(--nav-pad\);/m);
  expect(shared).toMatch(/^\.modal-nav > \* \{ width: calc\(var\(--set-nav\) - 2 \* var\(--nav-pad\)\); \}$/m);
});

test("no exception in that list weighs on it, so a heading with a button ends on its card's edge (R-UI-172)", () => {
  const shared = read(join(MAIN, "styles.css")).replace(/\r\n/g, "\n");
  const edged = /^:is\(\.modal-body, \.svc-page, \.ms-pane, \.mb-dlg-body\) :is\((.*)\) \{ border-inline: var\(--hair\) solid transparent; \}$/m.exec(shared)![1]!.split(", ");
  const weighing = edged.filter((one) => /:(not|is|has)\(/.test(one.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, "")));
  expect(weighing).toEqual([]);
  expect(shared).toMatch(/^\.modal-body \.sgroup > \.data-heading \{[^}]*border-inline-end-width: 0; \}$/m);
});

test("a service's choice says what it is as every Settings row does, on up to two lines (R-UI-187)", () => {
  const services = read(join(MAIN, "services.css")).replace(/\r\n/g, "\n");
  expect(services).toMatch(/^\.svc-srv \.lbl > \.d \{[^}]*-webkit-line-clamp: 2;[^}]*white-space: normal; \}$/m);
  expect(services).not.toMatch(/\.svc-srv[^{}]*\.d[^{}]*\{[^}]*(?:font-size|line-height)/);
});

test("every empty list is one card with a quiet centred line (R-UI-172)", () => {
  const sheet = (name: string): string => read(join(MAIN, name + ".css")).replace(/\r\n/g, "\n");
  expect(sheet("styles")).toMatch(/^\.empty-card \{[^}]*justify-content: center;[^}]*border-radius: var\(--r-card\);[^}]*color: var\(--text-3\); text-align: center;/m);
  expect(sheet("safety-rules")).toMatch(/^\.rules-none \{[^}]*text-align: center;/m);
  const card = '<p class="empty-card" role="status">';
  const kind = { kind: "openai", name: "OpenAI", group: "official" as const, fields: ["key" as const], default_base_url: "", available: true };
  const view = { ...emptyProvidersView(), kinds: [kind], state: "ready" as const };
  expect(providersAddHTML({ ...view, adding: true, kindQuery: "nothing" })).toContain(card);
  const models = { ...view, open: { kind: "openai", id: "p1", view: "models" as const, replacing: false }, result: { ok: true as const, models: 0 } };
  expect(providersAddHTML(models)).toContain(card);
  for (const unfinished of [{ testing: true }, { result: { ok: false as const, kind: "auth" as const, models: 0 } }, { error: "error" as const }]) {
    expect(providersAddHTML({ ...models, ...unfinished })).not.toContain(card);
  }
  const local = (list: "loading" | "failed" | []) => localListHTML({ models: list } as unknown as Parameters<typeof localListHTML>[0]);
  expect(local([])).toContain(card);
  expect(local("loading") + local("failed")).not.toContain("empty-card");
});

test("a switch and the red button of a question step once more while pressed", () => {
  const sheet = (name: string): string => read(join(MAIN, name + ".css")).replace(/\r\n/g, "\n");
  const styles = sheet("styles");
  expect(styles).toMatch(/^:where\(:root:not\(\[data-theme="dark"\]\)\) \.tg:hover:not\(:disabled\) \{ filter: brightness\(0\.95\); \}\n\.tg:active:not\(:disabled\) \{ filter: brightness\(0\.9\); \}$/m);
  expect(styles).toMatch(/^\.btn\.pri\.danger:active:not\(:disabled\) \{[^}]*filter: brightness\(0\.8\); \}$/m);
  expect(sheet("members")).toMatch(/^\.mb-confirm\.mb-delete:not\(\.mb-ask\) \.mb-dlg-act \.btn\.pri:active:not\(:disabled\) \{[^}]*filter: brightness\(0\.8\); \}$/m);
});

test("the opened text of a history row starts on the line of the row's own words", () => {
  const styles = read(join(MAIN, "styles.css")).replace(/\r\n/g, "\n");
  expect(styles).toMatch(/^\.hrow \.time \{ flex: none; width: 46px;/m);
  expect(styles).toMatch(/^\.hdetail \{ padding: 0 var\(--sp-2\) var\(--sp-3\) calc\(46px \+ var\(--sp-3\)\);/m);
  expect(read(join(MAIN, "dictation-page.css")).replace(/\r\n/g, "\n")).toContain(".hdetail { padding-left: calc(46px + var(--sp-2)); }");
});

test("a control focused in a Settings page is never scrolled under its bar (R-UI-182)", () => {
  const shared = read(join(MAIN, "styles.css")).replace(/\r\n/g, "\n");
  const padded = [...shared.matchAll(/^([^{}\n]*)\{([^{}]*)\}/gm)].filter(([, selectors]) => selectors!.split(",").some((one) => one.trim() === ".modal-body"))
    .flatMap(([, , body]) => body!.match(/scroll-padding(?:-block|-top)?\s*:[^;]*/g) ?? []);
  expect(padded).toEqual(["scroll-padding-top: calc(var(--bar-h) + var(--sp-4))"]);
});

test("a page's head keeps its three columns wherever it stands, and only a dialog makes it stay (R-UI-182)", () => {
  const shared = read(join(MAIN, "styles.css")).replace(/\r\n/g, "\n");
  expect(shared).toMatch(/^\.page-bar \{ display: grid; grid-template-columns: minmax\(max-content, 1fr\) minmax\(0, auto\) minmax\(max-content, 1fr\); column-gap: var\(--sp-2\); align-items: center;/m);
  expect(shared).toMatch(/^\.page-bar::before, \.page-bar::after \{ content: ""; grid-area: 1 \/ 1; width: var\(--bar-h, var\(--h-ctl-lg\)\); \}$/m);
  expect(shared).toMatch(/^\.modal-body \.page-bar \{ position: sticky;/m);
  expect(shared).not.toMatch(/^\.page-bar \{[^}]*sticky/m);
});

test("in a short window the chooser's list keeps the same room at both sides", () => {
  const picker = read(join(MAIN, "model-picker.css")).replace(/\r\n/g, "\n");
  expect(picker).toMatch(/^  \.mc-scroll \{ flex: none; padding-right: var\(--in\); padding-bottom: 0; overflow: visible; mask-image: none; \}$/m);
});

test("a warning under a row wraps, and the row after it keeps its divider (R-UI-187)", () => {
  const shared = read(join(MAIN, "styles.css")).replace(/\r\n/g, "\n");
  expect(shared).toMatch(/^:is\(\.set-content, \.svc-page, \.ms-pane\) \.slist > \.note \+ \.row::before \{ display: block; \}$/m);
  expect(shared).toMatch(/^\.slist > \.note > \.st \{ white-space: normal; \}$/m);
});

test("a search field keeps its height in a large window", () => {
  const shared = read(join(MAIN, "styles.css")).replace(/\r\n/g, "\n");
  expect([...shared.matchAll(/^\s*\.page \.field(:not\([^)]*\))[^{}\n]*\{[^}]*(?:height|font-size)/gm)].map((match) => match[1])).toEqual([":not(.search)", ":not(.search)"]);
});

test("with forced colours a switch, the chosen tab and the chosen model's check keep colours of their own (R-UI-178)", () => {
  const forced = (file: string): string => /^@media \(forced-colors: active\) \{\n([\s\S]*?)\n\}$/m.exec(read(join(MAIN, file)).replace(/\r\n/g, "\n"))?.[1] ?? "";
  const shared = forced("styles.css"), picker = forced("model-picker.css");
  expect(shared).toContain(".tg { forced-color-adjust: none; background: GrayText; }");
  expect(shared).toContain(".tg::after { background: Canvas; }");
  expect(shared).toContain('.tg[aria-checked="true"]::after { background: HighlightText; }');
  expect(shared).toContain('.tabs .tab:is([aria-selected="true"], [aria-pressed="true"]), .cs-chips .cs-chip[aria-pressed="true"]:not(:disabled), .store-categories > .btn.sm[aria-pressed="true"]:not(:disabled) { forced-color-adjust: none; background: Highlight; color: HighlightText; }');
  expect(shared).toContain('.tabs .tab:is([aria-selected="true"], [aria-pressed="true"]) .n { color: HighlightText; }');
  expect(shared).toContain(":where(:root[data-keys]) .tabs .tab:focus-visible { outline: 2px solid Highlight; outline-offset: -2px; }");
  expect(read(join(MAIN, "services.css"))).toContain("@media (forced-colors: active) { :where(:root[data-keys]) .btn.svc-srv:focus-visible { outline: 2px solid Highlight; outline-offset: -2px; } }");
  expect(read(join(MAIN, "model-picker.css"))).toMatch(/@media \(forced-colors: active\) \{\s*\.mc-dot \{ background: none; \}\s*\.mc-dot::after \{[^}]*border: 2px solid CanvasText;/);
  expect(picker).toContain(':is([aria-checked="true"], [aria-pressed="true"]) > .mc-radio::after { border-color: Highlight; }');
});

test("every custom colour of a switch, a tab and a chip stays out of forced colours", () => {
  const painted = readdirSync(MAIN).filter(name => name.endsWith(".css")).flatMap((name) => {
    const css = read(join(MAIN, name)).replace(/\r\n/g, "\n").replace(/@media (?:not )?\(forced-colors: active\) \{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, selector, body]) => /\.tg\b|\.tab\b|\.cs-chip\b|\.store-categories\b|\.pm-switch\b/.test(selector!) && /(?:^|;)\s*(?:background(?:-color)?|color|border-color)\s*:/.test(body!))
      .map(([, selector]) => `${name}: ${selector!.trim()}`);
  });
  expect(painted.sort()).toEqual([
    "connections.css: .cs-chip.btn, .cs-chip.sel",
    "connections.css: .cs-chip.sel .i",
    "connections.css: .cs-chip:active:not(:disabled)",
    'connections.css: .cs-chip:is(:hover, [aria-expanded="true"]):not(:disabled)',
    "member-store.css: .store-categories > .btn.sm",
    "member-store.css: .store-categories > .btn.sm:active:not(:disabled)",
    "member-store.css: .store-categories > .btn.sm:hover:not(:disabled)",
    'member-store.css: .store-categories > .btn.sm[aria-pressed="true"], .store-categories > .btn.sm[aria-pressed="true"]:is(:hover, :active):not(:disabled)',
    "styles.css: .tabs .tab",
    "styles.css: .tabs .tab:hover",
    'styles.css: .tabs .tab:is([aria-selected="true"], [aria-pressed="true"])',
    'styles.css: .tabs .tab:is([aria-selected="true"], [aria-pressed="true"]) .n',
    "styles.css: .tg",
    "styles.css: .tg::after",
    'styles.css: .tg[aria-checked="true"]',
  ].sort());
});

test("the placeholder of Settings stands where the page will: the same heading line, cards, rows and gaps (R-UI-172)", () => {
  const sheet = read(join(MAIN, "settings-polish.css"));
  expect(sheet).toMatch(/^\.settings-loading \{ margin: 0; padding-inline: calc\(var\(--card-pad\) \+ var\(--hair\)\); [^}]*line-height: 18px;/m);
  expect(sheet).toMatch(/^\.settings-skeleton \{ margin-top: var\(--sp-2\); [^}]*gap: var\(--sp-5\); \}/m);
  expect(sheet).toMatch(/^\.skeleton-card \{ padding: 0 var\(--card-pad\); border-radius: var\(--r-card\); border: var\(--hair\) solid var\(--chip-edge\);/m);
  expect(sheet).toMatch(/^\.skeleton-row \{[^}]*min-height: 56px; \}/m);
});

test("every round mark up to 16 px is a whole number of device pixels", () => {
  type Side = { px: number; snapped: boolean };
  const rules = mainFiles.concat(overlaySheets).filter((file) => file.endsWith(".css")).flatMap((file) =>
    [...read(file).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{};]+)\{([^{}]*)\}/g)].map((match) => ({ file: rel(file), selector: match[1].trim(), body: match[2] })));
  const declared = (body: string, name: string): string | undefined => [...body.matchAll(/([\w-]+)\s*:\s*([^;]+)/g)].filter((match) => match[1] === name).slice(-1)[0]?.[2].trim();
  const variables = new Map<string, string[]>();
  for (const { body } of rules) for (const match of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)) variables.set(match[1], [...(variables.get(match[1]) ?? []), match[2].replace("!important", "").trim()]);
  const sides = (value: string, depth = 0): Side[] => {
    const token = value.match(/^var\(--dot-(\d+)\)$/);
    if (token) return [{ px: Number(token[1]), snapped: true }];
    const literal = value.match(/^(\d+(?:\.\d+)?)px$/);
    if (literal) return [{ px: Number(literal[1]), snapped: false }];
    const less = value.match(/^calc\((var\(--[\w-]+\)) - (\d+)px\)$/);
    if (less) return sides(less[1], depth).map((side) => ({ px: side.px - Number(less[2]), snapped: false }));
    const variable = value.match(/^var\((--[\w-]+)\)$/);
    return variable && depth < 4 ? (variables.get(variable[1]) ?? []).flatMap((next) => sides(next, depth + 1)) : [];
  };
  const parts = (selector: string): string[] => selector.split(/,(?![^()]*\))/).map((part) => part.trim());
  const names = (selector: string): string[] => selector.match(/\.[\w-]+|::?[\w-]+|(?<![\w.#:\[="-])[a-z]+(?![\w-])/g) ?? [];
  const pseudo = (selector: string): string => selector.match(/::[\w-]+$/)?.[0] ?? "";
  const circles = rules.filter(({ body }) => /^(?:var\(--r-pill\)|50%|999px)$/.test(declared(body, "border-radius") ?? "")).flatMap(({ selector }) => parts(selector));
  const last = (selector: string): string => selector.split(/\s*[>+~]\s*(?![^()]*\))|\s+(?![^()]*\))/).slice(-1)[0];
  const covers = (circle: string, selector: string): boolean => names(last(circle)).length > 0 && pseudo(circle) === pseudo(selector) && names(last(circle)).every((name) => names(last(selector)).includes(name)) && names(circle).every((name) => names(selector).includes(name));
  const round = (selector: string): boolean => circles.some((circle) => covers(circle, selector));
  const pictures = [".mb-av-pic", ".av.mb-av"];
  const loose = rules.flatMap(({ file, selector, body }) => {
    const size = [declared(body, "width"), declared(body, "height")];
    if (size.some((value) => value === undefined) || !parts(selector).some((part) => round(part) && !pictures.includes(part))) return [];
    const [width, height] = size.map((value) => sides(value!));
    const small = (side: Side) => side.px > 0 && side.px <= 16;
    return width.some(small) && height.some(small) && [...width, ...height].some((side) => small(side) && !side.snapped) ? [`${file}: ${selector}`] : [];
  });
  expect(loose).toEqual([]);
  const styles = read(join(MAIN, "styles.css"));
  for (const [token, px] of styles.matchAll(/--dot-(\d+)/g)) {
    expect(styles).toContain(`${token}: ${px}px;`);
    expect(styles).toContain(`${token}: round(nearest, ${px}px, var(--px));`);
  }
});

test("all chat boxes use one shell control, one level canvas and one Stop square (R-VC-06)", async () => {
  const files = walk(SRC).filter(file => /\.(?:[cm]?[jt]s|html|css)$/.test(file) && !file.endsWith(".test.ts"));
  const code = await Promise.all(files.map(async file => [rel(file), await readFile(file, "utf8")] as const));
  const matching = (pattern: RegExp) => code.filter(([, text]) => pattern.test(text)).map(([path]) => path).sort();
  expect(matching(/\b(?:getUserMedia|MediaRecorder|AudioContext|webkitAudioContext)\b|rooms\.transcribe/)).toEqual([]);
  expect(matching(/\bbindComposerVoice\(/)).toEqual(["chat-composer.ts", "composer-voice.ts", "pages/agent.ts"]);
  expect(matching(/\bcomposerVoice\(/)).toEqual(["api.ts", "composer-voice.ts"]);
  expect(matching(/<canvas\b[^>]*(?:wave|voice|record|level)/i)).toEqual(["chat-composer.ts"]);
  expect(matching(/\b(?:composerWave|waveColumns)\(|getContext\(["']2d["']\)[\s\S]{0,3000}\blevels?\b/)).toEqual(["composer-voice.ts", "composer-wave.ts"]);
  expect(matching(/\b(?:getContext|requestAnimationFrame|setPointerCapture|MediaStream)\b.*(?:voice|recording|wave)/i)).toEqual([]);
  expect(ICON.stop).toBe('<rect width="15" height="15" x="4.5" y="4.5" rx="3.5" fill="currentColor" stroke="none"/>');
  expect(Object.values(ICON).filter(icon => icon === ICON.stop)).toHaveLength(1);
  const extraSquare = /[■◼⏹]|<rect\b(?=[^>]*\bwidth=["']([6-9]|\d{2,}(?:\.\d+)?)["'])(?=[^>]*\bheight=["']\1["'])[^>]*\/?>|(?:stop|cmp-keep)[^{}]*(?:::(?:after|before)|\s(?:svg|\.i|rect))\s*\{[^}]*(?:width|height|transform|background|content):/i;
  const overrides = code.filter(([path, text]) => path !== "icon-set.ts" && extraSquare.test(text)).map(([path]) => path);
  expect(overrides).toEqual([]);
  expect(code.find(([path]) => path === "chat-composer.ts")?.[1]).toMatch(/iconButton\("stop", [^\n]*"cmp-stop task-action"\)/);
  for (const path of ["chat-composer.ts", "reply-speech.ts", "timeline.ts", "desktop-viewer.ts"]) {
    expect(code.find(([file]) => path === file)?.[1], path).toMatch(/ico\([^)]*"stop"/);
  }
});
