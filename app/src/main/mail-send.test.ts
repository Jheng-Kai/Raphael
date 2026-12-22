// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { Cleared } from "./cleared";
import { createAgent } from "./pages/agent";
import type { AppContext, MailDraftCard } from "./types";

const api = vi.hoisted(() => ({
  agentHistoryList: vi.fn(), agentQuestionOpen: vi.fn(async () => null), agentVoice: vi.fn(),
  membersGreet: vi.fn(async () => ({ turn_id: 1 })), core: vi.fn(async () => null),
  mailSave: vi.fn(), mailSend: vi.fn(),
}));
vi.mock("./api", () => api);

const alice = "alice@example.org", bob = "bob@example.org", carol = "carol@example.org";
const sender = { key: "mcp:mail/send_email", name: "Mail" };
const draft = (to: string, version: number): MailDraftCard => ({
  id: "letter", mode: "card", state: "draft", version, digest: to[0].repeat(64), from: sender,
  senders: [sender], to, cc: "", subject: "Lunch", body: "Thursday works.", offer: null,
  error: null, holder_id: 0, author_name: "",
});

afterEach(() => {
  document.body.replaceChildren();
  vi.clearAllMocks();
  vi.useRealTimers();
});

async function sendWhileSaving(recipient: string) {
  vi.useFakeTimers();
  let stored = draft(alice, 1);
  api.agentHistoryList.mockResolvedValue({ turns: [{ id: 1, created_at_ms: Date.now(), question: "Draft a reply",
    route: "answer", prefix: "", text: "Ready.", status: "done", session_id: "s", source: "app", member_id: 0, drafts: [stored] }] });
  let finish!: () => void;
  const saving = new Promise<void>(resolve => { finish = resolve; });
  api.mailSave.mockImplementation(async (_id, base, fields) => {
    await saving;
    const saved = base === stored.digest && fields.to !== stored.to;
    if (saved) stored = draft(fields.to, stored.version + 1);
    return { saved, draft: stored };
  });
  const agent = createAgent({ go: vi.fn(), device: () => ({ dictation_mode: "hold" }),
    onEvent: () => () => {}, undo: { begin: vi.fn() }, cleared: new Cleared() } as unknown as AppContext);
  document.body.append(agent.el);
  agent.show();
  await vi.advanceTimersByTimeAsync(0);
  const to = document.querySelector<HTMLInputElement>('[data-mail-field="to"]')!;
  const edit = (value: string) => {
    to.value = value;
    to.dispatchEvent(new Event("input", { bubbles: true }));
    to.dispatchEvent(new Event("change", { bubbles: true }));
  };
  edit(bob);
  await vi.advanceTimersByTimeAsync(0);
  expect(api.mailSave).toHaveBeenCalledExactlyOnceWith("letter", stored.digest, expect.objectContaining({ to: bob }));
  edit(recipient);
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(to.isConnected && to.value).toBe(recipient);
  document.querySelector<HTMLButtonElement>('[data-act="mail-send"]')!.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(api.mailSend).toHaveBeenCalledExactlyOnceWith("letter", draft(recipient, 3).digest);
  expect(stored.to).toBe(recipient);
}

test("a recipient put back while the change is still being saved is saved again and gets the mail", () => sendWhileSaving(alice));
test("a recipient changed once more while the change is still being saved gets the mail", () => sendWhileSaving(carol));
