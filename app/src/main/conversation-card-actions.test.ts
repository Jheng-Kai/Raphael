// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ cardSave: vi.fn(), cardConnect: vi.fn(), cardCancel: vi.fn(), cardResume: vi.fn(),
  core: vi.fn(async () => ({})) }));
vi.mock("./api", () => api);

import { mountConversationCardActions } from "./conversation-card-actions";
import { t } from "./i18n";
import { carryTyped, secretCardHTML } from "./secret-card";
import { conversationCardsHTML } from "./timeline";
import type { AgentTurn, PermissionCard, SecretCard } from "./types";

const key: SecretCard = { id: "k1", name: "JIRA_API_TOKEN", secret: "JIRA_API_TOKEN", key: true, purpose: "the Jira API", state: "pending", error: null, expires_at_ms: 0, resumed: false };
const turn = (more: Partial<AgentTurn>): AgentTurn => ({ id: 5, created_at_ms: 0, question: "", route: "answer", prefix: "", text: "", detail: null, status: "done", source: "app", ...more });
const permission = (source: PermissionCard["source"]): PermissionCard => ({ id: "p1", source, kind: "tool", service: "Notes", tool: "write", summary: "Save a note", reason: null, digest: "digest", always: true, state: "pending", expires_at_ms: 0 });

beforeEach(() => { api.cardSave.mockResolvedValue({ card: { ...key, state: "saved" }, saved: true }); });
afterEach(() => { document.body.innerHTML = ""; vi.clearAllMocks(); });

function typed(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function room(html: string, manage = vi.fn()): HTMLElement {
  const thread = document.createElement("div");
  thread.innerHTML = html;
  document.body.append(thread);
  mountConversationCardActions(thread, manage);
  return thread;
}

test("a program key of any length saves, the value alone (R-LIMIT-01)", async () => {
  const thread = room(secretCardHTML(key));
  const field = thread.querySelector<HTMLInputElement>("input[data-secret-input]")!;
  const save = thread.querySelector<HTMLButtonElement>('[data-act="card-save"]')!;
  expect(save.disabled).toBe(true);
  typed(field, "abc");
  expect(field.type).toBe("password");
  expect(save.disabled).toBe(false);
  expect(thread.querySelector("[data-secret-hint]")).toBeNull();
  save.click();
  expect(api.cardSave).toHaveBeenCalledWith("k1", "abc");
  expect(field.value).toBe("abc");
  await vi.waitFor(() => expect(thread.querySelector("input")).toBeNull());
});

test.each([["a program key", {}], ["a login", { key: false, login: true }], ["a bot", { key: false, platform: "telegram" }]] as const)(
  "what was typed for %s stays in its field until the card itself says Done", async (_name, kind) => {
  const card: SecretCard = { ...key, ...kind };
  const thread = room(secretCardHTML(card));
  let stored!: (result: { card: SecretCard; saved: boolean }) => void;
  api.cardSave.mockImplementationOnce(() => new Promise(resolve => { stored = resolve; }));
  const inputs = [...thread.querySelectorAll("input")];
  inputs.forEach(input => typed(input, "abc"));
  const emptied: string[] = [];
  for (const input of inputs) {
    const own = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
    Object.defineProperty(input, "value", { get: () => own.get!.call(input) as string, set(value: string) {
      if (input.isConnected) emptied.push(value);
      own.set!.call(input, value);
    } });
  }
  thread.querySelector<HTMLButtonElement>('[data-act="card-save"]')!.click();
  expect(inputs.map(input => [input.value, input.readOnly])).toEqual(inputs.map(() => ["abc", true]));
  stored({ card: { ...card, state: "resuming" }, saved: true });
  await vi.waitFor(() => expect(thread.querySelector<HTMLElement>("[data-secret-card]")!.dataset.cardState).toBe("resuming"));
  expect(emptied).toEqual([]);
  expect(thread.querySelector("input, [data-act=card-save]")).toBeNull();
  expect(thread.querySelector(".card-status")!.classList.contains("is-done")).toBe(true);
  expect(thread.querySelectorAll(".conversation-card")).toHaveLength(1);
});

test("a key that could not be saved in a room stays in its field, and the same Save sends it again", async () => {
  api.cardSave.mockRejectedValueOnce(new Error("Synthetic save failure"));
  const thread = room(secretCardHTML(key));
  const field = thread.querySelector<HTMLInputElement>("input[data-secret-input]")!;
  const save = thread.querySelector<HTMLButtonElement>('[data-act="card-save"]')!;
  typed(field, "abc");
  save.click();
  expect(save.disabled).toBe(true);
  await vi.waitFor(() => expect(thread.querySelector(".card-failure-note")).not.toBeNull());
  expect(thread.querySelector("[data-card-retry]")).toBeNull();
  await vi.waitFor(() => expect([field.value, field.readOnly, save.disabled]).toEqual(["abc", false, false]));
  save.click();
  expect(api.cardSave).toHaveBeenCalledTimes(2);
  expect(api.cardSave).toHaveBeenLastCalledWith("k1", "abc");
  expect(thread.querySelector(".card-failure-note")).toBeNull();
  await vi.waitFor(() => expect(thread.querySelector("input")).toBeNull());
});

test("a login requires both fields after redraw and stays busy until the save returns", async () => {
  const html = secretCardHTML({ ...key, key: false, login: true });
  const thread = room(html);
  const redraw = () => {
    const next = document.createElement("div");
    next.innerHTML = html;
    carryTyped(thread, next)();
    thread.replaceChildren(...next.childNodes);
  };
  const save = () => thread.querySelector<HTMLButtonElement>('[data-act="card-save"]')!;
  typed(thread.querySelector("[data-login-user]")!, "name");
  redraw();
  expect(save().disabled).toBe(true);
  typed(thread.querySelector("[data-secret-input]")!, "value");
  save().click();
  redraw();
  expect(save().disabled).toBe(true);
  expect(api.cardSave).toHaveBeenCalledExactlyOnceWith("k1", JSON.stringify({ username: "name", password: "value" }));
  expect([...thread.querySelectorAll("input")].map(input => input.value)).toEqual(["name", "value"]);
  await vi.waitFor(() => expect(thread.querySelector("input, [data-act=card-save]")).toBeNull());
});

test("the eye in a key's field shows the typed key and hides it again", () => {
  const thread = room(secretCardHTML(key));
  const field = thread.querySelector<HTMLInputElement>("input[data-secret-input]")!;
  const eye = field.parentElement!.querySelector<HTMLButtonElement>("[data-reveal]")!;
  typed(field, "abc");
  expect([field.type, eye.getAttribute("aria-pressed"), eye.getAttribute("aria-label")]).toEqual(["password", "false", t("vault.showValue")]);
  eye.click();
  expect([field.type, eye.getAttribute("aria-pressed"), eye.getAttribute("aria-label")]).toEqual(["text", "true", t("vault.hideValue")]);
  eye.click();
  expect(field.type).toBe("password");
  expect(api.cardSave).not.toHaveBeenCalled();
});

test("a room's pairing and failed connection cards act on their own buttons", async () => {
  const manage = vi.fn();
  const thread = room(conversationCardsHTML(turn({
    pairings: [{ id: "pair", member_id: 2, platform: "telegram", code: "12345", who: "Alex", expires_at_ms: 0, state: "pending" }],
    connectors: [{ id: "c1", app: "gmail", name: "Gmail", state: "failed", error: "not_configured", reconnect: false, tool_count: null, expires_at_ms: 0, resumed: false }],
  } as Partial<AgentTurn>)), manage);
  thread.querySelector<HTMLButtonElement>('[data-act="pairing-allow"]')!.click();
  thread.querySelector<HTMLButtonElement>('[data-act="card-settings"]')!.click();
  await vi.waitFor(() => expect(api.core).toHaveBeenCalledWith("messaging.pairing.answer", { id: "pair", approve: true }));
  expect(manage).toHaveBeenCalledOnce();
});

test("a room holds back a question answered elsewhere", () => {
  const thread = room(conversationCardsHTML(turn({ permissions: [permission("background")] })));
  const background = thread.querySelectorAll<HTMLButtonElement>('[data-card="p1"]');
  expect(background.length).toBeGreaterThan(0);
  expect([...background].every(button => button.disabled)).toBe(true);
});

test("a stored messaging key resumes the task without asking for the key again", async () => {
  for (const platform of ["telegram", "slack", "discord"] as const) {
    const stored = { ...key, id: platform, platform, key: false, state: "saved" as const };
    const thread = room(secretCardHTML({ ...stored, error: "resume_failed" }));
    expect(thread.querySelector(".card-status.is-failed")?.textContent).toBe(t("cards.failed"));
    expect(thread.querySelector(".card-head + .card-body")?.textContent).toBe(t("card.keyNotResumed"));
    expect(thread.querySelector("input, [data-act=card-save]")).toBeNull();
    api.cardResume.mockResolvedValueOnce({ resumed: true });
    const resume = thread.querySelector<HTMLButtonElement>("footer [data-act=card-resume]")!;
    resume.click(); resume.click();
    await vi.waitFor(() => expect(resume.disabled).toBe(false));
    expect(secretCardHTML(stored)).not.toContain("card-resume");
    expect(secretCardHTML({ ...stored, state: "resumed", resumed: true })).not.toContain("card-resume");
  }
  expect(api.cardResume.mock.calls).toEqual([["telegram"], ["slack"], ["discord"]]);
  expect(api.cardSave).not.toHaveBeenCalled();
});
