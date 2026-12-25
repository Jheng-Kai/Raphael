// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { connectorCardHTML } from "./connector-card";
import { secretCardHTML } from "./secret-card";
import { computerCardHTML } from "./computer-card";
import { ownerQuestionHTML, permissionCardHTML } from "./permission-card";
import { backgroundQuestionHTML } from "./background-questions";
import { mountOwnerQuestions } from "./owner-questions";
import { setLocale, t } from "./i18n";
import type { OwnerQuestion } from "./types";
import { cardHTML, cardDisclosureHTML, cardFailure } from "./card";

vi.mock("./api", () => ({ ownerQuestionAnswer: vi.fn(async () => ({ status: "answered" })) }));
afterEach(() => { document.body.replaceChildren(); vi.clearAllMocks(); setLocale("zh-TW"); });

const question: OwnerQuestion = { id: "choice", task_id: 1, turn_id: 1, member_id: 1, kind: "ask_owner", card_id: "", question: "Choose a day", options: ["Monday", "Tuesday"], free_text: true, state: "asked", result: null };
const cards = {
  connect: () => connectorCardHTML({ id: "connect", app: "notes", name: "Notes", state: "pending", error: null, reconnect: false, tool_count: null, expires_at_ms: 0, resumed: false }),
  secret: () => secretCardHTML({ id: "secret", name: "Notes", secret: "NOTES_KEY", state: "pending", error: null, expires_at_ms: 0, resumed: false }),
  computer: () => computerCardHTML({ id: "computer", state: "control", app: "Browser", reason: "sign_in", note: null, seq: 1, error: null, expires_at_ms: 0 }),
  permission: () => permissionCardHTML({ id: "permission", source: "ask", kind: "tool", service: "Notes", tool: "write", summary: "Save a note", reason: null, digest: "digest", always: true, state: "pending", expires_at_ms: 0 }),
  question: () => ownerQuestionHTML(question),
  background: () => backgroundQuestionHTML({ id: "background", task_id: 1, member_id: 1, prefix: "", text: "Save the note?", tier: null, created_at_ms: 0, expires_at_ms: 0 }, false, "Alex"),
};

test("each card asks for its own kind of owner input in all three languages", () => {
  const words = {
    "zh-TW": ["等你填入", undefined, "需要你", "需要你允許"],
    en: ["Waiting for input", undefined, "Action needed", "Approval needed"],
    ja: ["入力待ち", undefined, "操作が必要", "承認が必要"],
  } as const;
  for (const locale of ["zh-TW", "en", "ja"] as const) {
    setLocale(locale);
    for (const [index, render] of [cards.secret, cards.question, cards.computer, cards.permission].entries()) {
      document.body.innerHTML = render();
      expect(document.querySelector("[data-card-status-text]")?.textContent).toBe(words[locale][index]);
    }
    document.body.innerHTML = connectorCardHTML({id:"key",app:"sample",name:"Sample",needs:"key",state:"pending",error:null,reconnect:false,tool_count:null,expires_at_ms:0,resumed:false});
    expect(document.querySelector("[data-card-status-text]")?.textContent).toBe(words[locale][0]);
  }
});

test("an empty disclosure is not rendered", () => {
  expect(cardDisclosureHTML("empty", "   ")).toBe("");
});

test("a question head has no pill and puts its close after the heading", () => {
  document.body.innerHTML = ownerQuestionHTML(question);
  const head = document.querySelector(".card-head")!;
  expect(head.querySelector(".card-status")).toBeNull();
  expect(head.lastElementChild?.matches('button.close-button[data-owner-answer="cancel"]')).toBe(true);
  expect(head.querySelector('.card-heading [data-owner-answer="cancel"]')).toBeNull();
});

test.each(Object.entries(cards))("%s uses the shared shell, textual status and no face", (_name, render) => {
  document.body.innerHTML = render();
  const shell = document.querySelector(".conversation-card");
  expect(shell).not.toBeNull();
  expect(shell!.querySelector(".card-head .card-title")).not.toBeNull();
  if (_name === "question") expect(shell!.querySelector(".card-status")).toBeNull();
  else expect(shell!.querySelector(".card-status [data-card-status-text]")?.textContent?.trim()).toBeTruthy();
  expect(shell!.querySelector(".av,.slime,.ask-face,.bgq-face")).toBeNull();
  const actions = shell!.querySelector(".card-actions");
  if (actions?.querySelector(".pri")) expect(actions.firstElementChild?.classList.contains("pri")).toBe(true);
});

test("questions use a lettered well and an own-answer row without a redundant waiting line", () => {
  document.body.innerHTML = ownerQuestionHTML(question);
  expect(document.querySelector(".card-title")?.textContent).toBe(question.question);
  expect([...document.querySelectorAll("[data-choice-letter]")].map(node => node.textContent)).toEqual(["A", "B"]);
  expect(document.querySelector("textarea[data-owner-answer-input]")).not.toBeNull();
  expect(document.querySelector("input")).toBeNull();
});

test("letter shortcuts answer only inside the focused question, never while typing", async () => {
  const api = await import("./api");
  const thread = document.createElement("div"); document.body.append(thread);
  thread.innerHTML = ownerQuestionHTML(question); mountOwnerQuestions(thread, vi.fn());
  const input = thread.querySelector<HTMLInputElement>("[data-owner-answer-input]")!;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
  expect(api.ownerQuestionAnswer).not.toHaveBeenCalled();
  thread.querySelector<HTMLElement>("[data-owner-question]")!.dispatchEvent(new KeyboardEvent("keydown", { key: "b", bubbles: true }));
  await vi.waitFor(() => expect(api.ownerQuestionAnswer).toHaveBeenCalledWith("choice", "Tuesday"));
});

test("settled permission keeps its decision in the pill and folds the original action", () => {
  document.body.innerHTML = permissionCardHTML({ id: "settled", source: "ask", kind: "tool", service: "Notes", tool: "write", summary: "Save a note", reason: null, digest: "digest", always: false, state: "allowed", expires_at_ms: 0 });
  expect(document.querySelector(".card-status")?.textContent).toContain("已允許一次");
  expect(document.querySelector(".card-detail")?.hasAttribute("hidden")).toBe(true);
  expect(document.querySelector("[data-act^=perm-]")).toBeNull();
});

test("a failed card can be closed locally without changing the saved action", () => {
  document.body.innerHTML = cardHTML({ title: "Sample action", status: "failed", actions: '<button type="button" class="btn pri">Retry</button>' });
  const card = document.querySelector<HTMLElement>(".conversation-card")!;
  const close = card.querySelector<HTMLButtonElement>(".card-head [data-card-failed-close]");
  expect(close?.classList.contains("close-button")).toBe(true);
  expect(close!.textContent).toBe("");
  expect(card.querySelector("footer [data-card-failed-close]")).toBeNull();
  close!.click();
  expect(card.hidden).toBe(true);
  expect(card.querySelector(".pri")?.textContent).toBe("Retry");
});

test("a card drawn as failed keeps one × when its failure is shown, and that × puts it away", () => {
  document.body.innerHTML = `<div class="composer-failure">${cardHTML({ title: "Not sent", status: "failed" })}</div>`;
  const card = document.querySelector<HTMLElement>(".conversation-card")!;
  let dismissed = 0;
  expect(cardFailure(card, () => undefined, () => { dismissed++; })).toBe(true);
  const closes = card.querySelectorAll<HTMLButtonElement>(".card-head .card-close");
  expect(closes).toHaveLength(1);
  closes[0]!.click();
  expect(dismissed).toBe(1);
});

test("a card drawn as failed keeps its own status word, and a null message adds no sentence beside 重試", () => {
  document.body.innerHTML = cardHTML({ title: "Your message", status: "failed", statusText: "Could not send" });
  const card = document.querySelector<HTMLElement>(".conversation-card")!;
  cardFailure(card, () => undefined, undefined, null);
  expect(card.querySelector(".card-status")!.textContent).toBe("Could not send");
  expect(card.querySelector(".card-failure-note")).toBeNull();
  expect(card.querySelector(".card-failure [data-card-retry]")).not.toBeNull();
});

test("an opened disclosure's contents stand one gap under its line, with no paragraph margin of their own", () => {
  const css = readFileSync(resolve(import.meta.dirname, "card.css"), "utf8");
  expect(css).toMatch(/\.card-disclosure-toggle\.btn \{[^}]*vertical-align: top; \}/);
  expect(css).toMatch(/\.card-detail \{ margin-top: var\(--sp-2\);/);
  expect(css).toMatch(/\.conversation-card :is\(\.cn-fields, \.cn-link\) \{ margin: 0; \}/);
});

test("a failed card says why under its title and keeps its retry at the foot, once however often it fails", () => {
  document.body.innerHTML = cardHTML({ title: "Send a message", status: "waiting", body: "To the team", content: '<div class="card-well">draft</div>' });
  const card = document.querySelector<HTMLElement>(".conversation-card")!;
  cardFailure(card, () => undefined, undefined, "Not sent");
  cardFailure(card, () => undefined, undefined, "Still not sent");
  expect([...card.children].map(node => node.className.split(" ")[0] || node.localName)).toEqual(["card-head", "card-body", "card-body", "card-well", "card-failure"]);
  const notes = card.querySelectorAll(".card-failure-note");
  expect(notes).toHaveLength(1);
  expect(notes[0]!.textContent).toBe("Still not sent");
  expect(notes[0]!.getAttribute("role")).toBe("alert");
  card.querySelector<HTMLButtonElement>("[data-card-retry]")!.click();
  expect(card.querySelector(".card-failure-note")).toBeNull();
  expect(card.querySelectorAll(".card-status")).toHaveLength(1);
  expect(card.querySelector(".card-status.is-waiting")).not.toBeNull();
  expect(card.querySelector(".card-close, .card-failure")).toBeNull();
});

test("a control that stays outside the foot is the retry and no second button appears", () => {
  document.body.innerHTML = secretCardHTML({ id: "kept", name: "Notes", secret: "NOTES_KEY", state: "pending", error: null, expires_at_ms: 0, resumed: false });
  const card = document.querySelector<HTMLElement>(".conversation-card")!;
  const save = card.querySelector<HTMLButtonElement>('[data-act="card-save"]')!;
  cardFailure(card, () => undefined, undefined, "Not saved", save);
  expect(card.querySelector("[data-card-retry]")).toBeNull();
  expect(card.querySelector(".card-failure-note")?.textContent).toBe("Not saved");
  expect(card.querySelector(":scope > .card-failure")?.childNodes).toHaveLength(0);
  expect(readFileSync("src/main/card.css", "utf8").replace(/\r\n/g, "\n")).toContain(".card-failure:empty { display: none; }");
  save.closest<HTMLElement>(".sc-form")!.hidden = true;
  cardFailure(card, () => undefined, undefined, "Not saved", save);
  expect(card.querySelectorAll("[data-card-retry]")).toHaveLength(1);
  cardFailure(card, () => undefined, undefined, "Not saved", card.querySelector(".card-close")!);
  expect(card.querySelectorAll("[data-card-retry]")).toHaveLength(1);
});

test("repeated failures restore the original actions and leave no old dismiss handler", () => {
  document.body.innerHTML = cardHTML({ title: "Approve", status: "ready", statusText: "Review", close: '<button class="card-close"></button>', actions: '<button>Allow</button>' });
  const card = document.querySelector<HTMLElement>(".conversation-card")!;
  const close = card.querySelector<HTMLButtonElement>(".card-close")!;
  const allow = card.querySelector("footer button")!;
  const old = vi.fn(), retry = vi.fn(), dismiss = vi.fn();
  const original = card.innerHTML;
  cardFailure(card, old, old);
  const replaced = card.querySelector<HTMLButtonElement>("[data-card-retry]")!;
  cardFailure(card, retry, dismiss);
  replaced.click();
  expect(old).not.toHaveBeenCalled();
  expect(card.querySelector("footer")!.hidden).toBe(true);
  card.querySelector<HTMLButtonElement>("[data-card-retry]")!.click();
  expect(retry).toHaveBeenCalledTimes(1);
  expect(card.innerHTML).toBe(original);
  expect(card.querySelector("footer button")).toBe(allow);
  close.click();
  expect(dismiss).not.toHaveBeenCalled();
  cardFailure(card, old, old);
  cardFailure(card, retry, dismiss);
  close.click();
  expect(old).not.toHaveBeenCalled();
  expect(dismiss).toHaveBeenCalledTimes(1);
  expect(card.innerHTML).toBe(original);
});

test("a status that does not fit beside a card's title takes a line of its own under it, and never squeezes the title", () => {
  const css = readFileSync(resolve(import.meta.dirname, "card.css"), "utf8");
  const head = ".conversation-card:not(.service-card, .composer-failure > .conversation-card) > .card-head:has(> .card-status)";
  expect(css).toContain(`${head} { position: relative; flex-wrap: wrap; gap: var(--sp-1) var(--sp-2); }`);
  expect(css).toContain(`${head} > .card-heading { flex: 1 1 auto; }`);
  expect(css).toContain(`${head}:has(> .card-heading > .mono) { padding-left: calc(20px + var(--sp-2)); }`);
  expect(css).toContain(`${head} > .card-close { position: absolute; top: 0; right: 0; }`);
});

test("a status kept beside the title goes under it when both do not fit, and the title keeps its words", () => {
  const css = readFileSync(resolve(import.meta.dirname, "card.css"), "utf8").replace(/\r\n/g, "\n");
  const heading = ".conversation-card:not(.service-card, .composer-failure > .conversation-card) .card-heading:has(> .card-status)";
  expect(css).toContain(`${heading} { position: relative; flex-wrap: wrap; row-gap: var(--sp-1); }`);
  expect(css).toContain(`${heading} > .card-title { flex: 0 1 auto; min-width: 0; overflow-wrap: anywhere; }`);
  expect(css).toContain(`${heading} > .card-status { max-width: 100%; }`);
  expect(css).toContain(`${heading}:has(> .mono) { padding-left: calc(20px + var(--sp-2)); }`);
  expect(css).toContain(`${heading} > .mono { position: absolute; top: 0; left: 0; }`);
});

test("a card's status stands beside its title while it has a ×, and closes the head at the right while it has none", () => {
  const css = readFileSync(resolve(import.meta.dirname, "card.css"), "utf8").replace(/\r\n/g, "\n");
  const head = ".conversation-card:not(.service-card, .composer-failure > .conversation-card) > .card-head:has(> .card-status)";
  expect(css).toContain(`${head}:has(> .card-close) > .card-heading { flex: 0 1 auto; }`);
  const draw = (html: string): HTMLElement => { document.body.innerHTML = html; return document.querySelector<HTMLElement>(".conversation-card")!; };
  const beside = (card: HTMLElement): boolean => !!card.querySelector(".card-heading > .card-status");
  expect(beside(draw(cardHTML({ title: "Sample", status: "failed", cls: "service-card" })))).toBe(true);
  expect(beside(draw(cardHTML({ title: "Sample", status: "failed" })))).toBe(false);
  const card = draw(cardHTML({ title: "Sample", status: "waiting", cls: "service-card", actions: "<button></button>" }));
  expect(beside(card)).toBe(false);
  cardFailure(card, () => undefined);
  expect(beside(card)).toBe(true);
  card.querySelector<HTMLElement>("[data-card-retry]")!.click();
  expect(beside(card)).toBe(false);
  expect(card.querySelector(".card-head > .card-status")).not.toBeNull();
});

test("in the small failed card the sentence keeps its own distance under the title and 重試", () => {
  const css = readFileSync(resolve(import.meta.dirname, "card.css"), "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain(".composer-failure .conversation-card > .card-head + .card-failure-note { margin-top: var(--sp-1); }");
  expect(css.indexOf(".composer-failure .conversation-card > .card-head + .card-failure-note")).toBeGreaterThan(css.indexOf(".conversation-card > .card-head + :is(.card-body, .key-context)"));
});

test("the bare fields of a mail card and a member draft show their focus and their invalid state", () => {
  const css = readFileSync(resolve(import.meta.dirname, "card.css"), "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain(".conversation-card .mail-in.mb-fin:focus, .conversation-card .mail-body.mb-fin:focus, .conversation-card .draft-name.mb-fin:focus { border-color: var(--line-focus); }");
  expect(css).toContain('.conversation-card :is(.mail-in, .mail-body, .draft-name).mb-fin[aria-invalid="true"] { border-color: var(--err); }');
  expect(css).toContain('.draft-group-pill:has([aria-invalid="true"]) { border-color: var(--err); }');
  for (const rule of css.match(/^\.conversation-card [^{\n]*\.(?:mail-in|mail-body|draft-name)[^{\n]*\{[^}]*\}/gm)!) expect(rule).not.toMatch(/border: 0/);
});

test("a long option or note without spaces breaks inside its question card", () => {
  const css = readFileSync(resolve(import.meta.dirname, "card.css"), "utf8").replace(/\r\n/g, "\n");
  expect(css).toMatch(/^\.question-words \{[^}]*min-width: 0;[^}]*overflow-wrap: anywhere; \}/m);
});

test("the field of a key keeps 160px and its Save wraps to the right end", () => {
  const css = readFileSync(resolve(import.meta.dirname, "card.css"), "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain(".conversation-card .sc-form:not(.sc-login) > .sc-field { flex-basis: 160px; min-width: min(160px, 100%); }");
  expect(css).toContain(".conversation-card .sc-form > .btn { margin-inline-start: auto; }");
  expect(css).not.toMatch(/\.sc-form \{[^}]*flex-wrap: nowrap/);
  expect(css).toMatch(/\.conversation-card \.sc-form \{[^}]*flex-wrap: wrap;/);
});

test("a field in a conversation card keeps the button's height in a wide window, so the two share one middle", () => {
  const css = readFileSync(resolve(import.meta.dirname, "styles.css"), "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain("  .page .field:not(.search):not(:where(.conversation-card *)) { height: 38px; font-size: var(--fs-md); }");
  expect(css).not.toContain(".page .field:not(.search) {");
});

test("the line under a lock shares its column of marks and its column of words", () => {
  const css = readFileSync("src/main/card.css", "utf8").replace(/\r\n/g, "\n");
  expect(css).toMatch(/^\.card-shield \{ display: flex; align-items: flex-start; gap: 6px;/m);
  expect(css).toContain(".card-shield + .card-disclosure > .card-disclosure-toggle.btn { gap: 6px; }\n.card-shield + .card-disclosure > .card-disclosure-toggle > svg { margin-inline-start: 0; }");
  document.body.innerHTML = secretCardHTML({ id: "secret", name: "Notes", secret: "NOTES_KEY", state: "pending", error: null, expires_at_ms: 0, resumed: false });
  expect(document.querySelector(".card-shield + .card-disclosure > .card-disclosure-toggle > svg")).not.toBeNull();
});

test("beside a status that says it failed, the general line only says what is kept and to try again", () => {
  for (const [hideStatus, key] of [[false, "cards.tryAgain"], [true, "cards.retained"]] as const) {
    document.body.innerHTML = cardHTML({ title: "Send", status: "waiting", hideStatus });
    const card = document.querySelector(".conversation-card")!;
    cardFailure(card, () => {});
    cardFailure(card, () => {});
    expect([...card.querySelectorAll("[role=alert]")].map(node => node.textContent)).toEqual([t(key)]);
    expect([...card.querySelectorAll(".card-status")].map(node => node.textContent)).toEqual(hideStatus ? [] : [t("cards.failed")]);
  }
});

test("the group's dropdown in a member's draft is drawn like the fields around it, and still answers the pointer", () => {
  const css = readFileSync(resolve(import.meta.dirname, "card.css"), "utf8").replace(/\r\n/g, "\n");
  const rule = (selector: string) => css.split("\n").find(line => line.startsWith(`${selector} {`))!;
  const field = rule(".draft-more-body .mb-fin"), pick = rule(".draft-more-body .sel");
  expect(field).toContain("background: var(--well);");
  expect(pick).toContain("background: var(--well);");
  expect(pick).toContain("border: var(--hair) solid var(--field-edge);");
  expect(pick).toContain("font-size: var(--pa-dfs);");
  expect(field).toContain("padding-inline: calc(var(--sp-2) + 2px);");
  expect(pick).toContain("padding-inline: calc(var(--sp-2) + 2px) 3px;");
  expect(rule(".draft-more-body .sel:hover:not(:disabled)")).toContain("color-mix(in srgb, var(--text) 8%, var(--well))");
});

test("the monitor sign stands on an empty computer screen only, and the button keeps its name", () => {
  const css = readFileSync(resolve(import.meta.dirname, "card.css"), "utf8").replace(/\r\n/g, "\n");
  const gone = css.split("\n").find(line => line.includes(".desktop-wallpaper[src]"))!;
  expect(gone).toContain("{ display: none; }");
  const selector = gone.slice(0, gone.indexOf(" {"));
  const shown = (picture: string): boolean => {
    document.body.innerHTML = computerCardHTML({ id: "c", app: "", reason: "sign_in", state: "control" } as never);
    document.querySelector(".card-computer-screen")!.insertAdjacentHTML("beforeend", picture);
    expect(document.querySelector(".card-computer-screen > button")!.getAttribute("aria-label")).toBeTruthy();
    return !document.querySelector(".card-computer-screen > button > .i")!.matches(selector);
  };
  for (const nothing of ["", '<img class="desktop-wallpaper" alt="">', '<img class="desktop-last" alt="" hidden>', "<iframe hidden></iframe>", '<div class="desktop-placeholder"></div>']) {
    expect(shown(nothing)).toBe(true);
  }
  for (const picture of ['<img class="desktop-wallpaper" alt="" src="data:,w">', '<img class="desktop-last" alt="" src="data:,l">', "<iframe></iframe>"]) {
    expect(shown(picture)).toBe(false);
  }
});
