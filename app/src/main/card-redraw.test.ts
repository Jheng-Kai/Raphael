// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { chatCardsHTML } from "./chat-cards";
import { holdCard } from "./card";
import { mountConversationCardActions } from "./conversation-card-actions";
import { connectorCardHTML } from "./connector-card";
import { mailCardHTML } from "./mail-card";
import { mcpProposalHTML } from "./mcp-proposal";
import { mountOwnerQuestions } from "./owner-questions";
import { ownerQuestionHTML, permissionCardHTML } from "./permission-card";
import { carryTyped, secretCardHTML } from "./secret-card";
import { patchThread } from "./thread-diff";
import { carryMoved } from "./typed-carry";

const api = vi.hoisted(() => ({
  ownerQuestionAnswer: vi.fn(), permissionAnswer: vi.fn(), connectionProposal: vi.fn(),
  cardConnect: vi.fn(), cardSave: vi.fn(), cardResume: vi.fn(), mailDiscard: vi.fn(), mailSend: vi.fn(), mailSave: vi.fn(), cardCancel: vi.fn(), core: vi.fn(),
}));
vi.mock("./api", () => api);
afterEach(() => { document.body.replaceChildren(); vi.resetAllMocks(); });

const cases = [
  { name: "permission", send: api.permissionAnswer, action: '[data-act="perm-always"]',
    html: permissionCardHTML({ id: "same", source: "run", kind: "tool", service: "Notes", tool: "write", summary: "Save a note", reason: null, digest: "one", always: true, state: "pending", expires_at_ms: 0 }) },
  { name: "question", send: api.ownerQuestionAnswer, action: '[data-owner-option="Tuesday"]', stays: true,
    html: ownerQuestionHTML({ id: "same", task_id: 1, turn_id: 1, member_id: 1, kind: "ask_owner", card_id: "", question: "Day", options: ["Monday", "Tuesday"], free_text: true, state: "asked", result: null }) },
  { name: "connection", send: api.cardConnect, action: '[data-act="card-connect"]',
    html: connectorCardHTML({ id: "same", app: "notes", name: "Notes", state: "pending", error: null, reconnect: false, tool_count: null, expires_at_ms: 0, resumed: false }) },
  { name: "secret", send: api.cardResume, action: '[data-act="card-resume"]',
    html: secretCardHTML({ id: "same", name: "Notes", secret: "Token", state: "saved", error: "offline", expires_at_ms: 0, resumed: false }) },
  { name: "mail", send: api.mailDiscard, action: '[data-act="mail-discard"]',
    html: mailCardHTML({ id: "same", mode: "card", state: "draft", version: 1, digest: "digest", from: { key: "mail", name: "Mail" }, senders: [], to: "reader@example.com", cc: "", subject: "Note", body: "Read", offer: null, error: null, holder_id: 1, author_name: "" }) },
  { name: "proposal", send: api.connectionProposal, action: '[data-mcp-choice="deny"]',
    html: mcpProposalHTML({ id: "same", state: "approval", revision: 1, error: null, first_local: true, groups: [], fields: { name: "Notes", transport: "http", command: "", args: [], url: "https://example.com", env: [], headers: [] } }) },
];

test.each(cases)("a failed $name action follows its current control through thread replacements", async ({ send, action, html, stays }) => {
  const thread = document.createElement("ol"), drawn = new WeakMap<Element, string>();
  thread.className = "thread";
  document.body.append(thread);
  const stop = mountOwnerQuestions(thread, vi.fn());
  mountConversationCardActions(thread, vi.fn());
  const draw = (line: string, card = html): void => {
    patchThread(thread, [{ key: "turn", html: `<li>${line}${card}</li>` }], drawn, { moved: carryMoved, carry(old, fresh) {
      const restore = carryTyped(old, fresh);
      return () => { old.replaceWith(fresh); restore(); };
    } });
  };
  const one = (selector: string) => thread.querySelector<HTMLButtonElement>(selector)!;
  const retry = stays ? action : "[data-card-retry]", buttons = stays ? 0 : 1;
  const failed = () => vi.waitFor(() => expect(one(".card-failure-note")).not.toBeNull());
  draw("Initial");
  let reject!: (error: Error) => void;
  send.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; })).mockRejectedValueOnce(new Error("core is not running")).mockResolvedValue({ started: true });
  const first = one(action);
  first.click();
  draw("Busy");
  expect(first.isConnected).toBe(false);
  reject(new Error("offline"));
  await failed();
  draw("Updated");
  one(retry).click();
  await failed();
  expect(send).toHaveBeenCalledTimes(2);
  expect(thread.querySelectorAll(".card-failure-note")).toHaveLength(1);
  expect(thread.querySelectorAll("[data-card-retry]")).toHaveLength(buttons);
  draw("Again");
  const replacement = one(action);
  replacement.replaceWith(replacement.cloneNode(true));
  one(retry).click();
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
  expect(send.mock.calls[2]).toEqual(send.mock.calls[0]);
  draw("Success");
  expect(one("[data-card-retry]")).toBeNull();
  stop();
});

const turn = (extra: object) => ({ turn_id: 1, ...extra }) as unknown as Parameters<typeof chatCardsHTML>[0];
const inFlight = [...cases,
  { name: "mail sending", send: api.mailSend, action: '[data-act="mail-send"]',
    html: mailCardHTML({ id: "same", mode: "card", state: "draft", version: 1, digest: "digest", from: { key: "mail", name: "Mail" }, senders: [{ key: "mail", name: "Mail" }], to: "reader@example.com", cc: "", subject: "Note", body: "Read", offer: null, error: null, holder_id: 1, author_name: "" }) },
  { name: "pairing", send: api.core, action: '[data-act="pairing-allow"]', html: chatCardsHTML(turn({ pairings: [{ id: "same", platform: "telegram", code: "AB12", who: "Sam", state: "pending" }] })) },
  { name: "template", send: api.core, action: '[data-act="template-share"]', html: chatCardsHTML(turn({ templates: [{ id: "same", name: "Helper", description: "", avatar: "", state: "ready", shareable: true, share_url: "", skills: 0, connections: [], routines: [], left_out: [], findings: [] }] })) },
];

test.each(inFlight)("a $name card drawn again while its request runs keeps its buttons held until the answer", async ({ send, action, html }) => {
  const thread = document.createElement("ol"), drawn = new WeakMap<Element, string>();
  thread.className = "thread";
  document.body.append(thread);
  const stop = mountOwnerQuestions(thread, vi.fn());
  mountConversationCardActions(thread, vi.fn());
  const draw = (line: string): void => {
    patchThread(thread, [{ key: "turn", html: `<li>${line}${html}</li>` }], drawn, { moved: carryMoved, carry(old, fresh) {
      const restore = carryTyped(old, fresh);
      return () => { old.replaceWith(fresh); restore(); };
    } });
  };
  const buttons = () => [...thread.querySelectorAll<HTMLButtonElement>(".conversation-card button:not(.card-close, [data-card-disclosure], [data-card-retry])")];
  draw("Initial");
  let reject!: (error: Error) => void;
  send.mockImplementation(() => new Promise((_, fail) => { reject = fail; }));
  const before = buttons().map(button => button.disabled);
  thread.querySelector<HTMLButtonElement>(action)!.click();
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  for (const line of ["Busy", "Still busy"]) {
    draw(line);
    await Promise.resolve();
    expect(thread.querySelector<HTMLButtonElement>(action)!.disabled).toBe(true);
    thread.querySelector<HTMLButtonElement>(action)!.click();
  }
  expect(send).toHaveBeenCalledTimes(1);
  reject(new Error("offline"));
  let round = 0;
  await vi.waitFor(() => { draw(`Refused ${round++}`); expect(buttons().map(button => button.disabled)).toEqual(before); });
  stop();
});

const held = (thread: HTMLElement) => [...thread.querySelectorAll<HTMLButtonElement>(".conversation-card button, .conversation-card textarea")]
  .filter(control => !control.matches(".card-close, [data-card-disclosure]")).map(control => control.disabled);

const mountDrawn = (html: string) => {
  const thread = document.createElement("ol"), drawn = new WeakMap<Element, string>();
  thread.className = "thread";
  document.body.append(thread);
  const stop = mountOwnerQuestions(thread, vi.fn());
  mountConversationCardActions(thread, vi.fn());
  const draw = (line: string): void => {
    patchThread(thread, [{ key: "turn", html: `<li>${line}${html}</li>` }], drawn, { moved: carryMoved, carry(old, fresh) {
      const restore = carryTyped(old, fresh);
      return () => { old.replaceWith(fresh); restore(); };
    } });
  };
  draw("Initial");
  return { thread, draw, stop };
};

test.each(inFlight)("an accepted answer leaves a redrawn $name card as it leaves one never drawn again", async ({ send, action, html }) => {
  const after = async (redrawn: boolean) => {
    let accept!: (value: unknown) => void;
    send.mockImplementation(() => new Promise(done => { accept = done; }));
    const { thread, draw, stop } = mountDrawn(html);
    thread.querySelector<HTMLButtonElement>(action)!.click();
    await vi.waitFor(() => expect(accept).toBeDefined());
    if (redrawn) draw("Busy");
    accept({ started: true, accepted: true, answered: true, card: { state: "running" }, proposal: { revision: 2 }, share_url: "https://example.com/t" });
    await new Promise(resolve => setTimeout(resolve, 0));
    const states = held(thread);
    stop();
    thread.remove();
    return states;
  };
  expect(await after(true)).toEqual(await after(false));
});

test("a second hold on a redrawn card takes over what the first one held", () => {
  const { thread, draw, stop } = mountDrawn(cases[0]!.html);
  const before = held(thread);
  const once = () => thread.querySelector<HTMLButtonElement>('[data-act="perm-once"]')!;
  const first = holdCard(thread, once());
  draw("Busy");
  const second = holdCard(thread, once());
  second();
  first();
  expect(held(thread)).toEqual(before);
  stop();
});

test("a dismissed or settled question cannot bring its failure back on a redraw", async () => {
  const thread = document.createElement("ol"), drawn = new WeakMap<Element, string>();
  document.body.append(thread);
  const stop = mountOwnerQuestions(thread, vi.fn());
  const draw = (n: number, html = cases[1]!.html): void => {
    patchThread(thread, [{ key: "item", html: `<li>${n}${html}</li>` }], drawn);
  };
  const press = (selector: string) => thread.querySelector<HTMLButtonElement>(selector)!.click();
  api.ownerQuestionAnswer.mockRejectedValue(new Error("offline"));
  draw(1);
  for (const n of [2, 4]) {
    press("[data-owner-option]");
    await vi.waitFor(() => expect(thread.querySelector(".card-failure-note")).not.toBeNull());
    draw(n);
    if (n === 2) press(".card-close");
    else draw(n, cases[0]!.html);
    draw(n + 1);
    expect(thread.querySelector(".card-failure-note, [data-card-retry]")).toBeNull();
  }
  expect(api.ownerQuestionAnswer).toHaveBeenCalledTimes(2);
  stop();
});

const focusCases = [...cases.filter(item => item.name === "question" || item.name === "permission"), {
  name: "key", send: api.cardSave, action: '[data-act="card-save"]', stays: true,
  html: secretCardHTML({ id: "same", name: "Notes", secret: "Token", state: "pending", error: null, expires_at_ms: 0, resumed: false }),
}];

test.each(focusCases.flatMap(item => ["stayed", "redrawn", "elsewhere"].map(how => ({ ...item, how }))))("after a refused $name action the focus it lost comes back to the control, unless the owner went elsewhere ($how)", async ({ send, action, html, stays, how }) => {
  const thread = document.createElement("ol"), elsewhere = document.createElement("textarea"), drawn = new WeakMap<Element, string>();
  thread.className = "thread";
  document.body.append(thread, elsewhere);
  const stop = mountOwnerQuestions(thread, vi.fn());
  mountConversationCardActions(thread, vi.fn());
  const draw = (line: string): void => {
    patchThread(thread, [{ key: "turn", html: `<li>${line}${html}</li>` }], drawn, { moved: carryMoved, carry(old, fresh) {
      const restore = carryTyped(old, fresh);
      return () => { old.replaceWith(fresh); restore(); };
    } });
  };
  const one = (selector: string) => thread.querySelector<HTMLButtonElement>(selector)!;
  draw("Initial");
  const field = thread.querySelector<HTMLInputElement>("[data-secret-input]");
  if (field) { field.value = "token"; field.dispatchEvent(new Event("input", { bubbles: true })); }
  let reject!: (error: Error) => void;
  send.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
  const pressed = one(action);
  pressed.focus();
  pressed.click();
  expect(pressed.disabled).toBe(true);
  pressed.disabled = false;
  pressed.blur();
  pressed.disabled = true;
  expect(document.activeElement).toBe(document.body);
  if (how === "redrawn") draw("Busy");
  if (how === "elsewhere") elsewhere.focus();
  reject(new Error("offline"));
  await vi.waitFor(() => expect(one(".card-failure-note")).not.toBeNull());
  const target = how === "elsewhere" ? elsewhere : one(stays ? action : "[data-card-retry]");
  await vi.waitFor(() => expect(document.activeElement).toBe(target));
  await new Promise(resolve => setTimeout(resolve, 5));
  expect(document.activeElement).toBe(target);
  stop();
});
