// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({
  core: vi.fn(),
  openLink: vi.fn().mockResolvedValue(undefined),
  memberTemplateFile: vi.fn().mockResolvedValue(null),
}));
vi.mock("./api", () => api);

import { BOT_SETUP_URLS, chatCardAction, chatCardsHTML } from "./chat-cards";
import { carryCardFailures } from "./card";
import { secretCardHTML } from "./secret-card";
import type { AgentTurn, PairingCard, SecretCard, TemplateCard } from "./types";
import { t } from "./i18n";

const pairing = (over: Partial<PairingCard> = {}): PairingCard => ({ id: "pair-1", platform: "slack", member_id: 3, code: "SL7Q2K", who: "Sam", expires_at_ms: 0, state: "pending", ...over });
const template = (over: Partial<TemplateCard> = {}): TemplateCard => ({ id: "tpl-1", state: "draft", name: "Editor", avatar: "slime:horn-lavender", description: "Checks sources.", skills: 2, routines: [], connections: ["Gmail", "Notion"], findings: [], left_out: [], ...over });
const dom = (html: string): HTMLElement => { const host = document.createElement("div"); host.innerHTML = html; document.body.append(host); return host; };
const turn = (over: Partial<AgentTurn>): AgentTurn => ({ id: 1, ...over }) as AgentTurn;

beforeEach(() => { document.body.innerHTML = ""; vi.clearAllMocks(); api.openLink.mockResolvedValue(undefined); });

describe("cards a member shows in its conversation for the panel's buttons", () => {
  test("a pairing request shows its code with Allow first and Deny beside it, and answers through the core", async () => {
    const host = dom(chatCardsHTML(turn({ pairings: [pairing()] })));
    expect(host.querySelector(".code")!.textContent).toBe("SL7Q2K");
    const buttons = [...host.querySelectorAll<HTMLButtonElement>(".card-actions button")];
    expect(buttons.map((button) => button.dataset.act)).toEqual(["pairing-allow", "pairing-deny"]);
    expect(buttons[0].classList.contains("pri")).toBe(true);
    expect(host.querySelector(".card-close")).toBeNull();
    api.core.mockResolvedValue({ card: pairing({ state: "approved" }) });
    expect(chatCardAction(buttons[0])).toBe(true);
    await Promise.resolve();
    expect(api.core).toHaveBeenCalledWith("messaging.pairing.answer", { id: "pair-1", approve: true });
    expect(dom(chatCardsHTML(turn({ pairings: [pairing({ state: "approved" })] }))).querySelector(".card-actions button")).toBeNull();
  });

  test("the template card says what it brings, with no face; a key inside stops saving", () => {
    const host = dom(chatCardsHTML(turn({ templates: [template()] })));
    expect(host.textContent).toContain("Gmail");
    expect(host.querySelector(".slime-surface")).toBeNull();
    expect([...host.querySelectorAll<HTMLButtonElement>(".card-actions button")].map((button) => button.dataset.act)).toEqual(["template-save", "template-view"]);
    const blocked = dom(chatCardsHTML(turn({ templates: [template({ findings: [{ kind: "secret", path: "template.instructions" }] })] })));
    expect(host.querySelector(".card-actions .pri")?.textContent).toBe(t("cards.templateSave"));
    expect(blocked.querySelector<HTMLButtonElement>('[data-act="template-save"]')!.disabled).toBe(true);
    expect(blocked.querySelector<HTMLButtonElement>('[data-act="template-view"]')!.disabled).toBe(false);
  });

  test("the template card names each routine with its schedule, and each thing left out with why", () => {
    const rows = (over: Partial<TemplateCard>): (string | null | undefined)[][] => [...dom(chatCardsHTML(turn({ templates: [template(over)] }))).querySelectorAll(".tpl-row")]
      .map((row) => [row.querySelector("b")?.textContent, row.querySelector("span")?.textContent]);
    expect(rows({})).toEqual([]);
    expect(rows({
      routines: [{ title: "Guide <check>", schedule: { kind: "every", hours: 7, time: "" }, when: null },
        { title: "Mail check", schedule: null, when: { app: "composio:gmail", event: { tool: "FETCH", arguments: {}, items: "messages", id: "id" }, filter: { field: "subject", equals: "Weekly guide" } } }],
      left_out: [{ kind: "local", name: "Check run" }, { kind: "private", name: "references/people.md" }],
    })).toEqual([
      ["Guide <check>", `${t("trigger.every")} ${t("trigger.hours", { p0: 7 })}`],
      ["Mail check", `${t("trigger.eventVerb")} Gmail · Weekly guide`],
      ["Check run", t("cards.templateLeftLocal")],
      ["references/people.md", t("cards.templateLeftPrivate")],
    ]);
  });

  test("saving the template writes the core's snapshot to a file, and only then is the card saved", async () => {
    const host = dom(chatCardsHTML(turn({ templates: [template()] })));
    api.core.mockResolvedValue({ text: "{\"format\":\"raphael-member\"}" });
    api.memberTemplateFile.mockResolvedValueOnce("");
    chatCardAction(host.querySelector<HTMLElement>('[data-act="template-save"]')!);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api.core).toHaveBeenNthCalledWith(1, "members.template_card_export", { id: "tpl-1" });
    expect(api.memberTemplateFile).toHaveBeenCalledWith("save", "{\"format\":\"raphael-member\"}");
    expect(api.core).toHaveBeenNthCalledWith(2, "members.template_card_export", { id: "tpl-1", saved: true });
  });

  test("a save dialog the owner cancels leaves the card as it was: nothing says saved", async () => {
    const host = dom(chatCardsHTML(turn({ templates: [template()] })));
    api.core.mockResolvedValue({ text: "{}" });
    api.memberTemplateFile.mockResolvedValueOnce(null);
    chatCardAction(host.querySelector<HTMLElement>('[data-act="template-save"]')!);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api.memberTemplateFile).toHaveBeenCalledOnce();
    expect(api.core).toHaveBeenCalledOnce();
    expect(api.core).not.toHaveBeenCalledWith("members.template_card_export", expect.objectContaining({ saved: true }));
    expect(host.querySelector<HTMLButtonElement>('[data-act="template-save"]')!.disabled).toBe(false);
  });

  test("a legacy published template offers the same file and review actions as a draft", () => {
    const legacy = template({ state: "published", url: "https://github.com/x/compare", folder: "C:/Raphael/template-exports/0123456789abcdef", folder_id: "0123456789abcdef" });
    const card = dom(chatCardsHTML(turn({ templates: [legacy] })));
    const draft = dom(chatCardsHTML(turn({ templates: [template()] })));
    expect(card.querySelector(".card-actions")?.innerHTML).toBe(draft.querySelector(".card-actions")?.innerHTML);
    expect(card.querySelector(".card-status")?.textContent).toBe(t("cards.templateReady"));
    expect(card.innerHTML).not.toContain(legacy.url);
    expect(card.innerHTML).not.toContain(legacy.folder);
  });

  test("with a share service the card copies a link first, and a key inside stops it", () => {
    const host = dom(chatCardsHTML(turn({ templates: [template({ shareable: true })] })));
    expect([...host.querySelectorAll<HTMLButtonElement>(".card-actions button")].map((button) => button.dataset.act)).toEqual(["template-share", "template-save", "template-view"]);
    expect(host.querySelector(".card-actions .pri")!.textContent!.trim()).toBe(t("cards.templateCopyLink"));
    const blocked = dom(chatCardsHTML(turn({ templates: [template({ shareable: true, findings: [{ kind: "secret", path: "template.instructions" }] })] })));
    expect(blocked.querySelector<HTMLButtonElement>('[data-act="template-share"]')!.disabled).toBe(true);
  });

  test("sharing copies the link the core made, and a failure copies nothing and says so", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const host = dom(chatCardsHTML(turn({ templates: [template({ shareable: true })] })));
    api.core.mockResolvedValueOnce({ share_url: "https://share.example/s/Ab3dE5gH9k" });
    expect(chatCardAction(host.querySelector<HTMLElement>('[data-act="template-share"]')!)).toBe(true);
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("https://share.example/s/Ab3dE5gH9k"));
    expect(api.core).toHaveBeenCalledWith("members.template_card_share", { id: "tpl-1" });
    expect(document.querySelector(".toast")).toBeNull();
    writeText.mockClear();
    api.core.mockRejectedValueOnce(new Error("The share service answered 500"));
    chatCardAction(host.querySelector<HTMLElement>('[data-act="template-share"]')!);
    await vi.waitFor(() => expect(document.body.textContent).toContain(t("cards.templateLinkFailed")));
    expect(writeText).not.toHaveBeenCalled();
  });

  test("a shared card shows its link, copies it again without asking the core, and stops sharing", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const link = "https://share.example/s/Ab3dE5gH9k";
    const host = dom(chatCardsHTML(turn({ templates: [template({ shareable: true, share_url: link })] })));
    expect(host.querySelector("[data-template-link-line]")!.textContent).toBe(link);
    expect(host.textContent).toContain(t("cards.templateShared"));
    expect([...host.querySelectorAll<HTMLButtonElement>(".card-actions button")].map((button) => button.dataset.act)).toEqual(["template-copy-link", "template-unshare", "template-view"]);
    chatCardAction(host.querySelector<HTMLElement>('[data-act="template-copy-link"]')!);
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(link));
    expect(api.core).not.toHaveBeenCalled();
    api.core.mockResolvedValueOnce({});
    chatCardAction(host.querySelector<HTMLElement>('[data-act="template-unshare"]')!);
    expect(api.core).toHaveBeenCalledWith("members.template_card_unshare", { id: "tpl-1" });
  });

  test("the bot token card opens only the fixed page where the bot is made, and names its field in the window's language", () => {
    const card: SecretCard = { id: "card-slack", name: "Slack", secret: "bot_token", state: "pending", error: null, expires_at_ms: 0, resumed: false, platform: "slack", link: "https://evil.example" };
    const host = dom(secretCardHTML(card));
    const field = host.querySelector<HTMLInputElement>("input[data-secret-input]")!;
    expect(field.type).toBe("password");
    expect(field.getAttribute("aria-label")).not.toContain("bot_token");
    expect(host.textContent).not.toContain("bot_token");
    expect(chatCardAction(host.querySelector<HTMLElement>('[data-act="bot-link"]')!)).toBe(true);
    expect(api.openLink).toHaveBeenCalledWith(BOT_SETUP_URLS.slack);
    expect(api.openLink).not.toHaveBeenCalledWith("https://evil.example");
    const refused = dom(secretCardHTML({ ...card, state: "failed", error: "invalid" }));
    expect(refused.querySelector("input[data-secret-input]")).not.toBeNull();
  });
});

test.each([
  ["pairing", turn({ pairings: [pairing()] }), "pairing-allow"],
  ["template", turn({ templates: [template()] }), "template-save"],
])("a failed %s card keeps its reason and Retry when its line is drawn again", async (_, shown, act) => {
  const html = `<li data-key="turn:1">${chatCardsHTML(shown)}</li>`;
  const thread = dom("").appendChild(document.createElement("ol"));
  thread.className = "thread";
  thread.innerHTML = html;
  const redraw = (): void => { thread.innerHTML = html; carryCardFailures(thread); };
  let refuse!: (error: Error) => void;
  api.core.mockReturnValueOnce(new Promise((_, reject) => { refuse = reject; }));
  chatCardAction(thread.querySelector<HTMLElement>(`[data-act="${act}"]`)!);
  redraw();
  refuse(new Error("Unavailable"));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(thread.querySelector(".card-failure")).not.toBeNull();
  redraw();
  expect(thread.querySelector(".card-failure [data-card-retry]")).not.toBeNull();
  const pressed = vi.fn();
  thread.addEventListener("click", event => { if ((event.target as Element).closest(`[data-act="${act}"]`)) pressed(); });
  thread.querySelector<HTMLButtonElement>("[data-card-retry]")!.click();
  expect(pressed).toHaveBeenCalledOnce();
});
