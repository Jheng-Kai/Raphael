// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentTurn, AppContext, MailDraftCard, MainEvent, PermissionCard } from "../types";

const api = vi.hoisted(() => ({
  agentHistoryList: vi.fn(),
  membersGreet: vi.fn(async () => ({ turn_id: 1 })),
  agentHistoryClear: vi.fn(),
  agentHistorySearch: vi.fn(),
  agentAskText: vi.fn(),
  agentQuestionOpen: vi.fn(),
  agentQuestionAnswer: vi.fn(),
  workerCancel: vi.fn(),
  workerRerun: vi.fn(),
  openLink: vi.fn(),
  openExternalUrl: vi.fn(),
  settingsSet: vi.fn(),
  mailSave: vi.fn(),
  mailSend: vi.fn(),
  mailDiscard: vi.fn(),
  mailHandover: vi.fn(),
  core: vi.fn(),
}));
vi.mock("../api", () => api);

import { Cleared } from "../cleared";
import { createAgent } from "./agent";
import { setLocale, t } from "../i18n";

const AT = Date.parse("2026-10-20T10:00:00+08:00");

function turn(id: number, more: Partial<AgentTurn> = {}): AgentTurn {
  return {
    id, created_at_ms: AT + id * 1000, question: `問題 ${id}`, route: "answer", prefix: "答", text: `回答 ${id}`, detail: null,
    status: "done", session_id: `type-${id}`, source: "app", member_id: 0, ...more,
  };
}

const permission = (more: Partial<PermissionCard> = {}): PermissionCard => ({
  id: "q1", source: "ask", kind: "tool", service: "Gmail", tool: "send_email", summary: "是否讓「Gmail」執行「send_email」？", reason: null,
  digest: "d".repeat(64), always: true, state: "pending", expires_at_ms: AT + 30_000, ...more,
});

const mail = (more: Partial<MailDraftCard> = {}): MailDraftCard => ({
  id: "dr1", mode: "card", state: "draft", version: 1, digest: "a".repeat(64), from: { key: "mcp:gmail/send_email", name: "Gmail" },
  senders: [{ key: "mcp:gmail/send_email", name: "Gmail" }, { key: "mcp:work/send", name: "Work mail" }], to: "mei@example.com", cc: "",
  subject: "週四會議", body: "您好，週四下午三點可以開會。", offer: null, error: null, holder_id: 0, author_name: "", ...more,
});

let send: (event: MainEvent) => void = () => {};

function mount() {
  const app = {
    go: vi.fn(),
    device: () => ({ dictation_mode: "hold" }),
    onEvent(handler: (event: MainEvent) => void) {
      send = handler;
      return () => {};
    },
    undo: { begin: vi.fn() },
    cleared: new Cleared(),
  } as unknown as AppContext;
  const agent = createAgent(app);
  document.body.append(agent.el);
  agent.show();
  return agent;
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

beforeEach(() => {
  setLocale("zh-TW");
  document.body.innerHTML = "";
  for (const fn of Object.values(api)) fn.mockReset();
  api.agentQuestionOpen.mockResolvedValue(null);
  api.agentQuestionAnswer.mockResolvedValue(undefined);
  api.core.mockResolvedValue(null);
});

const asked = { type: "AgentQuestion", id: "q1", prefix: "問", text: "是否讓「Gmail」執行「send_email」？", tier: "T2", timeout_ms: 30_000, yes: "允許一次", no: "拒絕", always: "一律允許" } as const;

test("docked approvals name the speaker and the member being removed in the window language", async () => {
  for (const [locale, title] of [["zh-TW", "拉斐爾想永久刪除成員「River」"], ["en", "Raphael wants to permanently delete the member “River”"], ["ja", "ラファエルがメンバー「River」を完全に削除しようとしています"]] as const) {
    setLocale(locale);
    document.body.replaceChildren();
    api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { status: "confirm", text: "" })] });
    const agent = mount();
    await flush();
    send({ ...asked, always: undefined, facts: { area: "members", action: "member_delete", target: "River",
      fields: [{ label: "removes", value_key: "memberData" }], warnings: ["irreversible"] } });
    await flush();
    expect(document.querySelector(".ask-card .card-title")?.textContent).toBe(title);
    expect(document.querySelector(".ask-card .card-field")?.textContent).toContain(t("approval.memberData"));
    expect(document.querySelector(".ask-card .card-shield")?.textContent).toBe(t("approval.removeWarning"));
    expect(document.querySelector(".ask-card")?.textContent).not.toContain(asked.text);
    expect(document.querySelector(".ask-card .ask-always")).toBeNull();
    agent.hide();
  }
  setLocale("zh-TW");
});

describe("the card of changes that cannot be undone", () => {
  const fields = [{ name: "永久刪除成員", value: "工程師" }, { name: "永久刪除成員", value: "架構師" }, { name: "刪除群聊", value: "讀書會" }];
  const many = { ...asked, id: "many", tier: "T3" as const, yes: "是", no: "否", always: undefined,
    text: "允許以上所有變更嗎？", facts: { area: "changes", action: "changes", count: 3, fields } };

  test("three changes are one card with a line each, open, and no JSON", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { status: "confirm", text: "" })] });
    mount();
    await flush();
    send(many);
    await flush();
    expect(document.querySelectorAll(".ask-card").length).toBe(1);
    expect(document.querySelector(".ask-card .card-title")?.textContent).toBe("拉斐爾想做 3 項變更");
    expect([...document.querySelectorAll(".ask-card .card-field")].map(row => row.textContent)).toEqual(fields.map(field => field.name + field.value));
    expect(document.querySelector(".ask-card .card-detail[hidden]")).toBeNull();
    expect(document.querySelector(".ask-card pre:not([hidden])")).toBeNull();
    expect(document.querySelector(".ask-card")!.textContent).not.toMatch(/[{}]|ID/);
  });

  test("one press of 是 answers all of them, once, and a second press does nothing", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { status: "confirm", text: "" })] });
      mount();
      await flush();
      send(many);
      await flush();
      vi.setSystemTime(Date.now() + 600);
      const yes = document.querySelector<HTMLButtonElement>(".ask-card .ask-yes")!;
      expect(yes.dataset.hold).toBeUndefined();
      expect(yes.querySelector(".ask-fill")).toBeNull();
      yes.click();
      await flush();
      expect(api.agentQuestionAnswer).toHaveBeenCalledExactlyOnceWith("many", true);
      expect(yes.disabled).toBe(true);
      yes.click();
      await flush();
      expect(api.agentQuestionAnswer).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  test("a 是 in the card's first moments is no answer, as the shell takes none, and every button stays ready", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { status: "confirm", text: "" })] });
      mount();
      await flush();
      send({ ...many, always: "一律允許" });
      await flush();
      const yes = document.querySelector<HTMLButtonElement>(".ask-card .ask-yes")!, no = document.querySelector<HTMLButtonElement>(".ask-card .ask-no")!;
      yes.click();
      await flush();
      expect(api.agentQuestionAnswer).not.toHaveBeenCalled();
      expect(yes.disabled).toBe(false);
      expect(no.disabled).toBe(false);
      vi.setSystemTime(Date.now() + 599);
      yes.click();
      await flush();
      expect(api.agentQuestionAnswer).not.toHaveBeenCalled();
      vi.setSystemTime(Date.now() + 1);
      yes.click();
      await flush();
      expect(api.agentQuestionAnswer).toHaveBeenCalledExactlyOnceWith("many", true);
    } finally { vi.useRealTimers(); }
  });

  test("a 否 is an answer at once", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { status: "confirm", text: "" })] });
    mount();
    await flush();
    send(many);
    await flush();
    document.querySelector<HTMLButtonElement>(".ask-card .ask-no")!.click();
    await flush();
    expect(api.agentQuestionAnswer).toHaveBeenCalledExactlyOnceWith("many", false);
  });

  test("a change of one line keeps its one line: the heading, then its target by name, with no JSON", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { status: "confirm", text: "" })] });
    mount();
    await flush();
    send({ ...many, id: "one", facts: { area: "groups", action: "room_delete", verb: "刪除群聊", target: "「讀書會」" } });
    await flush();
    expect(document.querySelector(".ask-card .card-title")?.textContent).toContain("刪除群聊");
    expect(document.querySelector(".ask-card")!.textContent!.split("「讀書會」")).toHaveLength(2);
    expect(document.querySelector(".ask-card pre:not([hidden])")).toBeNull();
  });

  test("the exact action of a reversible change is visible before the press", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { status: "confirm", text: "" })] });
    mount();
    await flush();
    send({ ...many, id: "plain", tier: "T2" as const });
    await flush();
    expect(document.querySelectorAll(".ask-card .card-well .card-field")).toHaveLength(3);
    expect(document.querySelector(".ask-card .card-shield")).toBeNull();
  });
});

test("a failed answer shows on the open question's own card even after a team draft was asked earlier", async () => {
  api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { status: "confirm", text: "" })] });
  mount();
  await flush();
  send({ ...asked, id: "team", always: undefined, drafts: [{ id: "reviewer", name: "Alex", role: "Reviewer", personality: "Careful", instructions: "Review drafts", blurb: "Reviews notes", group: "", avatar_preset: "" }] } as unknown as MainEvent);
  await flush();
  expect(document.querySelector("[data-draft-act]")).not.toBeNull();
  send({ type: "AgentQuestionClosed", id: "team" });
  await flush();
  send({ ...asked, id: "plain", always: undefined });
  await flush();
  api.agentQuestionAnswer.mockRejectedValueOnce(new Error("Synthetic answer failure"));
  document.querySelector<HTMLButtonElement>(".ask-card-host .ask-no")!.click();
  await flush();
  expect(document.querySelector(".ask-card-host .card-failure [data-card-retry]")).not.toBeNull();
});

test("a question that closes while the owner's next message is on its way leaves no card behind, and one whose turn is not here stands in the column over the message box", async () => {
  api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { status: "confirm", text: "" })] });
  const agent = mount();
  await flush();
  const host = document.querySelector<HTMLElement>(".ask-card-host")!;
  send({ ...asked, id: "waits" });
  await flush();
  expect(host.closest("[data-question-turn]")).not.toBeNull();
  send({ type: "AgentQuestionClosed", id: "waits" });
  api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { status: "cancelled", text: "" }), turn(2, { status: "running", text: "" })] });
  send({ type: "AgentTurn", turn_id: 1, member_id: 0 });
  await flush();
  expect(host.hidden).toBe(true);
  send({ ...asked, id: "elsewhere" });
  await flush();
  await vi.waitFor(() => expect(host.hidden).toBe(false));
  expect(host.parentElement!.classList).toContain("ra-dock");
  expect(document.querySelector(".ask-card-host ~ .composer")).not.toBeNull();
  const css = readFileSync("src/main/agent.css", "utf8").replace(/\r\n/g, "\n");
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selectors]) => selectors!.split(",").some(one => one.trim().endsWith(`.ra-dock > .${host.classList[0]}`))).map(([, , body]) => body).join(";");
  expect(rules).toContain("max-width: var(--pa-colw)");
  expect(rules).toContain("margin-inline: var(--col-lead) 0");
  expect(rules).toContain("margin-bottom: var(--sp-2)");
  agent.hide();
});

describe("the permission card in the page", () => {
  test("the question is answered by the card, and the gold card stays away", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { status: "confirm", text: "", permissions: [permission()] })] });
    const agent = mount();
    await flush();
    send(asked);
    await flush();
    expect(document.querySelector('[data-permission-card="q1"]')).not.toBeNull();
    expect(document.querySelector<HTMLElement>(".ask-card-host")!.hidden).toBe(true);
    const once = document.querySelector<HTMLButtonElement>('[data-act="perm-once"]')!;
    expect(once.disabled).toBe(false);
    once.click();
    await flush();
    expect(api.agentQuestionAnswer).toHaveBeenCalledExactlyOnceWith("q1", true);
    agent.hide();
  });

  test("a question whose card is not read yet shows nothing until that card stands in its turn, and the gold card never flashes first", async () => {
    const before = { turns: [turn(1, { status: "running", text: "" })] };
    api.agentHistoryList.mockResolvedValue(before);
    const agent = mount();
    await flush();
    const gold = document.querySelector<HTMLElement>(".ask-card-host")!;
    const seen: unknown[] = [];
    const watch = new MutationObserver(() => seen.push(gold.hidden));
    watch.observe(gold, { attributes: true });
    let read: (value: unknown) => void = () => {};
    api.agentHistoryList.mockClear();
    api.agentHistoryList.mockImplementation(() => new Promise(resolve => (read = resolve)));
    send(asked);
    await flush();
    expect(api.agentHistoryList).toHaveBeenCalledTimes(1);
    expect(gold.hidden).toBe(true);
    read({ turns: [turn(1, { status: "confirm", text: "", permissions: [permission()] })] });
    await flush();
    expect(document.querySelector<HTMLButtonElement>('[data-permission-card="q1"] [data-act="perm-once"]')!.disabled).toBe(false);
    expect(gold.hidden).toBe(true);
    expect(seen).not.toContain(false);
    watch.disconnect();
    agent.hide();
  });

  test("a read already under way when the question comes is followed by one that can hold its card", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { status: "running", text: "" })] });
    const agent = mount();
    await flush();
    const reads: ((value: unknown) => void)[] = [];
    api.agentHistoryList.mockImplementation(() => new Promise(resolve => reads.push(resolve)));
    const gold = document.querySelector<HTMLElement>(".ask-card-host")!;
    send({ ...asked, id: "first" });
    await flush();
    send(asked);
    reads[0]({ turns: [turn(1, { status: "running", text: "" })] });
    await flush();
    send({ type: "AgentQuestionClosed", id: "first" });
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    expect(gold.hidden).toBe(true);
    reads[1]({ turns: [turn(1, { status: "confirm", text: "", permissions: [permission()] })] });
    await flush();
    expect(gold.hidden).toBe(true);
    expect(document.querySelector('[data-permission-card="q1"]')).not.toBeNull();
    agent.hide();
  });

  test("a question whose read fails still shows the gold card, so it is never lost", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { status: "running", text: "" })] });
    const agent = mount();
    await flush();
    api.agentHistoryList.mockRejectedValue(new Error("Synthetic read failure"));
    send(asked);
    await flush();
    expect(document.querySelector<HTMLElement>(".ask-card-host")!.hidden).toBe(false);
    expect(document.querySelector<HTMLButtonElement>(".ask-card-host .ask-yes")!.disabled).toBe(false);
    agent.hide();
  });

  test("拒絕 says no, and 一律允許 says yes with always", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { status: "confirm", text: "", permissions: [permission()] })] });
    mount();
    await flush();
    send(asked);
    await flush();
    document.querySelector<HTMLButtonElement>('[data-act="perm-deny"]')!.click();
    await flush();
    expect(api.agentQuestionAnswer).toHaveBeenLastCalledWith("q1", false);
    document.querySelector<HTMLButtonElement>('[data-act="perm-once"]')?.click();
    await flush();
    expect(api.agentQuestionAnswer).toHaveBeenCalledTimes(1);
  });

  test("a question without a card keeps the gold card, and a card without its question can not be pressed", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { status: "confirm", text: "" })] });
    mount();
    await flush();
    send({ ...asked, id: "plain", yes: undefined, no: undefined, always: undefined });
    await flush();
    expect(document.querySelector<HTMLElement>(".ask-card-host")!.hidden).toBe(false);
    document.body.innerHTML = "";
    api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { status: "confirm", text: "", permissions: [permission()] })] });
    mount();
    await flush();
    expect(document.querySelector<HTMLButtonElement>('[data-act="perm-once"]')!.disabled).toBe(true);
  });

  test("the always answer is only sent where the card offers it", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { status: "confirm", text: "", permissions: [permission()] })] });
    mount();
    await flush();
    send(asked);
    await flush();
    document.querySelector<HTMLButtonElement>('[data-act="perm-always"]')!.click();
    await flush();
    expect(api.agentQuestionAnswer).toHaveBeenCalledExactlyOnceWith("q1", true, true);
  });
});

test("Never on a local consent card saves the shared setting before declining once", async () => {
  api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { status: "confirm", text: "", permissions: [permission({ kind: "local_access", service: "Alex", tool: "local_exec", summary: "Get-Process" })] })] });
  api.settingsSet.mockResolvedValue({ settings: { local_commands_mode: "never" } });
  mount();
  await flush();
  send(asked);
  await flush();
  document.querySelector<HTMLButtonElement>('[data-act="perm-never"]')!.click();
  await flush();
  expect(api.settingsSet).toHaveBeenCalledExactlyOnceWith("local_commands_mode", "never");
  expect(api.agentQuestionAnswer).toHaveBeenCalledExactlyOnceWith("q1", false);
  expect(api.settingsSet.mock.invocationCallOrder[0]).toBeLessThan(api.agentQuestionAnswer.mock.invocationCallOrder[0]);
});

describe("the email card in the page", () => {
  const drafted = (more: Partial<MailDraftCard> = {}): AgentTurn => turn(1, { drafts: [mail(more)] });
  const field = (name: string): HTMLInputElement | HTMLTextAreaElement => document.querySelector(`[data-mail-field="${name}"]`)!;
  const type = (name: string, value: string): void => {
    field(name).value = value;
    field(name).dispatchEvent(new Event("change", { bubbles: true }));
  };

  test("an edit is saved as a new version on the digest the card holds, with every field as the owner sees it", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: [drafted({ cc: "reviewer@example.com" })] });
    api.mailSave.mockResolvedValue({ draft: mail({ version: 2, digest: "b".repeat(64), cc: "boss@example.com" }), saved: true });
    mount();
    await flush();
    type("cc", "boss@example.com");
    await flush();
    expect(api.mailSave).toHaveBeenCalledExactlyOnceWith("dr1", "a".repeat(64), {
      to: "mei@example.com", cc: "boss@example.com", subject: "週四會議", body: "您好，週四下午三點可以開會。", via: "mcp:gmail/send_email" });
  });

  test("saves one after the other, each on the digest the one before came back with", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: [drafted({ cc: "reviewer@example.com" })] });
    api.mailSave
      .mockResolvedValueOnce({ draft: mail({ version: 2, digest: "b".repeat(64) }), saved: true })
      .mockResolvedValueOnce({ draft: mail({ version: 3, digest: "c".repeat(64) }), saved: true });
    mount();
    await flush();
    type("subject", "週四會議（改）");
    type("cc", "boss@example.com");
    await flush();
    expect(api.mailSave.mock.calls.map((call) => call[1])).toEqual(["a".repeat(64), "b".repeat(64)]);
    expect(api.mailSave.mock.calls[1][2]).toMatchObject({ subject: "週四會議（改）", cc: "boss@example.com" });
  });

  test("傳送 first saves what is typed and sends the digest of the version that results, once", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: [drafted()] });
    api.mailSave.mockResolvedValue({ draft: mail({ version: 2, digest: "b".repeat(64) }), saved: true });
    api.mailSend.mockResolvedValue({ draft: mail({ state: "sent" }), sent: true });
    mount();
    await flush();
    field("subject").value = "週四會議（改）";
    document.querySelector<HTMLButtonElement>('[data-act="mail-send"]')!.click();
    await flush();
    expect(api.mailSave).toHaveBeenCalledExactlyOnceWith("dr1", "a".repeat(64), expect.objectContaining({ subject: "週四會議（改）" }));
    expect(api.mailSend).toHaveBeenCalledExactlyOnceWith("dr1", "b".repeat(64));
    expect(api.mailSave.mock.invocationCallOrder[0]).toBeLessThan(api.mailSend.mock.invocationCallOrder[0]);
  });

  test("editing failed mail sends the new saved revision without replaying the failed attempt", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: [drafted({state:"failed",error:"tool_error"})] });
    api.mailSave.mockResolvedValue({draft:mail({version:2,digest:"b".repeat(64),subject:"Updated project note"}),saved:true});
    api.mailSend.mockResolvedValue({draft:mail({state:"sent"}),sent:true});
    mount(); await flush(); field("subject").value="Updated project note";
    document.querySelector<HTMLButtonElement>('[data-act="mail-send"]')!.click(); await flush();
    expect(api.mailSend).toHaveBeenCalledExactlyOnceWith("dr1","b".repeat(64));
  });

  test("an untouched card sends the digest it holds without saving", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: [drafted()] });
    api.mailSend.mockResolvedValue({ draft: mail({ state: "sent" }), sent: true });
    mount();
    await flush();
    document.querySelector<HTMLButtonElement>('[data-act="mail-send"]')!.click();
    await flush();
    expect(api.mailSave).not.toHaveBeenCalled();
    expect(api.mailSend).toHaveBeenCalledExactlyOnceWith("dr1", "a".repeat(64));
  });

  test("a draft that moved on under the card is not sent: the owner looks it over first", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: [drafted()] });
    api.mailSave.mockResolvedValue({ draft: mail({ version: 2, digest: "e".repeat(64), subject: "新的主旨" }), saved: false });
    mount();
    await flush();
    field("body").value = "我改了內文。";
    document.querySelector<HTMLButtonElement>('[data-act="mail-send"]')!.click();
    await flush();
    expect(api.mailSave).toHaveBeenCalledTimes(1);
    expect(api.mailSend).not.toHaveBeenCalled();
    expect(document.querySelector(".toast")?.textContent ?? "").toContain("草稿剛被更新");
  });

  test("捨棄 discards and sends nothing; the answer to the choice card hands over and sends nothing", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: [drafted({ offer: { member_id: 2, name: "焦媽媽" } })] });
    api.mailDiscard.mockResolvedValue({ draft: mail({ state: "discarded" }), discarded: true });
    api.mailHandover.mockResolvedValue({ draft: mail(), handed: true });
    mount();
    await flush();
    document.querySelector<HTMLButtonElement>('[data-act="mail-handover-yes"]')!.click();
    await flush();
    expect(api.mailHandover).toHaveBeenCalledExactlyOnceWith("dr1", "yes");
    document.querySelector<HTMLButtonElement>('[data-act="mail-discard"]')!.click();
    await flush();
    expect(api.mailDiscard).toHaveBeenCalledExactlyOnceWith("dr1");
    expect(api.mailSend).not.toHaveBeenCalled();
    expect(api.mailSave).not.toHaveBeenCalled();
  });

  test("the sender is chosen from a dropdown and saved as a new version", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: [drafted()] });
    api.mailSave.mockResolvedValue({ draft: mail({ version: 2, digest: "b".repeat(64), from: { key: "mcp:work/send", name: "Work mail" } }), saved: true });
    mount();
    await flush();
    document.querySelector<HTMLButtonElement>('[data-act="mail-from"]')!.click();
    await flush();
    const pick = document.querySelector<HTMLButtonElement>('#app-popover [data-value="mcp:work/send"]');
    expect(pick).not.toBeNull();
    pick!.click();
    await flush();
    expect(api.mailSave).toHaveBeenCalledExactlyOnceWith("dr1", "a".repeat(64), expect.objectContaining({ via: "mcp:work/send" }));
  });

  test("a card drawn again after an unrelated change keeps what the owner was typing", async () => {
    api.agentHistoryList.mockResolvedValue({ turns: [drafted()] });
    mount();
    await flush();
    field("body").value = "還沒存的內文";
    api.agentHistoryList.mockResolvedValue({ turns: [drafted({ offer: { member_id: 2, name: "焦媽媽" } })] });
    send({ type: "AgentTurn", turn_id: 1, member_id: 0 });
    await new Promise((resolve) => setTimeout(resolve, 250));
    await flush();
    expect(document.querySelector('[data-mail-offer="dr1"]')).not.toBeNull();
    expect(field("body").value).toBe("還沒存的內文");
  });
});

test("a settled team draft's button says it hides the list while the list is open", async () => {
  api.agentHistoryList.mockResolvedValue({ turns: [turn(21, { text: "已建立 分析師", detail: "分析師 · 研究" })] });
  const agent = mount();
  await flush();
  const button = agent.el.querySelector<HTMLButtonElement>('[data-act="draft-done"]')!;
  const list = agent.el.querySelector<HTMLElement>(".draft-done-list")!;
  const said = (): string => button.querySelector("span")!.textContent!;
  expect([list.hidden, said()]).toEqual([true, t("cards.show")]);
  button.click();
  expect([list.hidden, said(), button.getAttribute("aria-expanded")]).toEqual([false, t("cards.hide"), "true"]);
  button.click();
  expect([list.hidden, said(), button.getAttribute("aria-expanded")]).toEqual([true, t("cards.show"), "false"]);
});

test("a permission card drawn again while its answer is on the way keeps its buttons held in a private conversation", async () => {
  const asks = (summary: string) => [turn(1, { status: "confirm", text: "", permissions: [permission({ summary, always: false })] })];
  api.agentHistoryList.mockResolvedValue({ turns: asks("first") });
  api.agentQuestionAnswer.mockReturnValueOnce(new Promise(() => {}));
  mount();
  await flush();
  send({ ...asked, always: undefined });
  await flush();
  const first = document.querySelector<HTMLButtonElement>('[data-act="perm-once"]')!;
  first.click();
  api.agentHistoryList.mockResolvedValue({ turns: asks("second") });
  send({ type: "AgentTurn", turn_id: 1, member_id: 0 });
  await new Promise(resolve => setTimeout(resolve, 250));
  await flush();
  expect(first.isConnected).toBe(false);
  expect([...document.querySelectorAll<HTMLButtonElement>(".permission-card [data-act]")].map(button => button.disabled)).toEqual([true, true]);
});

test("typed consent stays bound to the card that was there when typing began", async () => {
  const { typedPermission } = await import("../typed-permission");
  const root = document.createElement("div"), input = document.createElement("textarea");
  const send = typedPermission(root, root, input, vi.fn());
  document.body.append(root);
  const clear = vi.fn(), reveal = vi.fn();
  api.core.mockResolvedValue({ route: "hold" });
  input.value = "yes";
  input.dispatchEvent(new Event("input"));
  root.innerHTML = '<div data-permission-card="one" data-card-state="pending" data-digest="first"></div>';
  await send(0, 1, [], reveal, clear);
  expect(api.core).toHaveBeenLastCalledWith("agent.permission_input", expect.objectContaining({ armed: false }));
  input.value = "";
  input.dispatchEvent(new Event("input"));
  input.value = "yes";
  input.dispatchEvent(new Event("input"));
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 610);
  root.firstElementChild!.setAttribute("data-digest", "second");
  await send(0, 1, [], reveal, clear);
  expect(api.core).toHaveBeenLastCalledWith("agent.permission_input", expect.objectContaining({ id: "one", armed: false, digest: "first" }));
  expect(clear).not.toHaveBeenCalled();
  clock.mockRestore();
  root.remove();
});

test("long permission messages keep order and survive a restart without replay", async () => {
  const { typedPermission } = await import("../typed-permission");
  const { readDraftWords, writeDraftWords } = await import("../composer-drafts");
  const root = document.createElement("div"), input = document.createElement("textarea");
  const send = typedPermission(root, root, input, vi.fn());
  root.innerHTML = '<div data-permission-card="one" data-card-state="pending" data-digest="first"></div>';
  const first = "Please go ahead. " + "Use the full title. ".repeat(9);
  const second = "Also check the dates.";
  const calls: string[] = [];
  let finish!: (value: { route: string }) => void;
  api.core.mockReset().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue({ route: "message" });
  const write = (text: string) => {
    input.value = text;
    input.dispatchEvent(new Event("input"));
    return send(0, 3, [], vi.fn(), async () => { calls.push(text); });
  };
  const a = write(first), b = write(second);
  await flush();
  expect(api.core).toHaveBeenCalledTimes(1);
  writeDraftWords("member:0:3", { text: "Newer" });
  vi.resetModules();
  (await import("../typed-permission")).returnUnjudged("member:", "0:3");
  expect(readDraftWords("member:0:3")?.text).toBe(["Newer", first, second].join("\n\n"));
  writeDraftWords("member:0:3");
  finish({ route: "message" });
  await Promise.all([a, b]);
  expect(calls).toEqual([first, second]);
});

test("a native subagent opens from the end and returns to its turn on interruption", async () => {
  const native = (status: "running" | "done") => turn(1, { status, conversation_id: 7,
    messages: [{ seq: 1, kind: "event", text: JSON.stringify({ type: "subagent", key: "child", name: "Reviewer", state: "running" }), at_ms: AT }] });
  api.agentHistoryList.mockResolvedValue({ turns: [turn(2), native("running")], commands: [{ id: 4, description: "A job" }] });
  const agent = mount();
  await flush();
  const end = () => agent.el.querySelector<HTMLButtonElement>('.tn-delegates [data-subagent-turn="1"]');
  expect(agent.el.querySelector('.tn-command .ra-body > *')?.textContent).toBe("1 個指令在背景執行");
  expect(agent.el.querySelector('[data-id="1"] [data-subagent-turn]')).toBeNull();
  expect(end()).not.toBeNull();
  end()!.click();
  expect(agent.el.querySelector(".peer-thread")).not.toBeNull();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  api.agentHistoryList.mockResolvedValue({ turns: [turn(2), native("done")] });
  send({ type: "AgentTurn", turn_id: 1, member_id: 0 });
  await vi.waitFor(() => expect(end()).toBeNull());
  expect(agent.el.querySelector('[data-id="1"] [data-subagent-turn="1"]')).not.toBeNull();
  expect(agent.el.querySelector(".tn-command")).toBeNull();
  agent.hide();
});

test("running subagents and command counts follow newer replies before the waiting question", async () => {
  setLocale("en");
  const commands = [1, 2, 3].map(id => ({ id, description: "Private command " + id }));
  const piece = (id: number, state: "running" | "done") => turn(id, { delegates: [{
    task_id: id, source_turn_id: id, member_id: 0, state, reason: null, model: "", model_name: "", created_at_ms: id, waiting_owner: 0,
  }] });
  const first = turn(1, { owner_questions: [{ id: "pick", kind: "ask_owner", state: "asked", question: "Which day?",
    options: [], free_text: true, task_id: 12, turn_id: 1, member_id: 0, card_id: "", result: null }] });
  api.agentHistoryList.mockResolvedValue({ turns: [piece(3, "running"), piece(2, "running"), first], commands });
  const agent = mount();
  await flush();
  const rows = () => [...agent.el.querySelectorAll(".thread > li:not(.tn-presence)")].map(li => li.getAttribute("data-key"));
  const count = () => agent.el.querySelector(".tn-command");
  expect(rows().slice(-4)).toEqual(["delegates:2", "delegates:3", "commands", "asked:pick"]);
  expect(count()?.textContent).toBe("3 commands running in the background");
  expect(count()?.querySelector("button, [data-act], .face")).toBeNull();
  expect(agent.el.querySelectorAll("[data-subagent-turn]")).toHaveLength(2);
  const question = agent.el.querySelector(".tn-asked");
  api.agentHistoryList.mockResolvedValue({ turns: [turn(4), piece(3, "running"), piece(2, "done"), first], commands: commands.slice(0, 1) });
  send({ type: "AgentTurn", turn_id: 4, member_id: 0 });
  await vi.waitFor(() => expect(count()?.textContent).toBe("1 command running in the background"));
  expect(rows().slice(-4)).toEqual(["turn:4", "delegates:3", "commands", "asked:pick"]);
  expect(agent.el.querySelector('[data-id="2"] [data-subagent-turn="2"]')).not.toBeNull();
  expect(agent.el.querySelectorAll("[data-subagent-turn]")).toHaveLength(2);
  expect(agent.el.querySelector(".tn-asked")).toBe(question);
  api.agentHistoryList.mockResolvedValue({ turns: [turn(4), piece(3, "done"), piece(2, "done"), first] });
  send({ type: "AgentTurn", turn_id: 3, member_id: 0 });
  await vi.waitFor(() => expect(count()).toBeNull());
  expect(agent.el.querySelector('[data-id="3"] [data-subagent-turn="3"]')).not.toBeNull();
  expect(rows().slice(-2)).toEqual(["turn:4", "asked:pick"]);
  agent.hide();
});

test.each(["running", "done"] as const)("a product choice sends one quoted message without taking the draft while %s", async status => {
  setLocale("en");
  const text = "- [North](https://example.org/n), $20, soft\n- [South](https://example.org/s), $10, firm";
  api.agentHistoryList.mockResolvedValue({ turns: [turn(1), turn(2, { text }), turn(3, { status })] });
  let finish!: () => void;
  api.agentAskText.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  const agent = mount();
  await flush();
  const input = agent.el.querySelector<HTMLTextAreaElement>(".composer .cmp-input")!;
  input.value = "Unfinished";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  const button = agent.el.querySelector<HTMLButtonElement>("[data-choose]")!;
  expect(button?.textContent).toBe("Choose");
  const row = button.closest<HTMLElement>("article")!;
  row.click();
  expect(agent.el.querySelector(".cmp-quote")?.textContent).toContain("North");
  button.click();
  agent.el.querySelector<HTMLButtonElement>("[data-choose]")!.click();
  await flush();
  expect(api.agentAskText).toHaveBeenCalledTimes(1);
  expect(api.agentAskText).toHaveBeenCalledWith("I'll take this one", [], 0, expect.objectContaining({
    quote: expect.objectContaining({ text: row.dataset.pointText, author: expect.stringContaining("North") }),
  }));
  expect(row.dataset.pointText).toContain("https://example.org/n");
  expect(input.value).toBe("Unfinished");
  expect(api.agentQuestionAnswer).not.toHaveBeenCalled();
  finish();
  await flush();
  expect(agent.el.querySelector(".cmp-quote")?.textContent).toContain("North");
  agent.hide();
});

test("a closed composer explains why a choice cannot be sent", async () => {
  api.agentHistoryList.mockResolvedValue({ turns: [turn(1, { text: "- [A](https://example.org/a), $9\n- [B](https://example.org/b), $8" })] });
  const agent = mount();
  await flush();
  const composer = agent.el.querySelector<HTMLElement>(".composer")!;
  composer.inert = true;
  agent.el.querySelector<HTMLButtonElement>("[data-choose]")!.click();
  await flush();
  expect(api.agentAskText).not.toHaveBeenCalled();
  expect(document.querySelector(".toast")?.textContent).toContain(t("chat.sendUnavailable"));
  agent.hide();
});
