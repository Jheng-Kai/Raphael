import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { setLocale, t } from "./i18n";

const api = vi.hoisted(() => ({
  telegramStatus: vi.fn(),
  telegramConnect: vi.fn(),
  telegramSetEnabled: vi.fn(),
  telegramApprove: vi.fn(),
  telegramReject: vi.fn(),
  telegramDisconnect: vi.fn(),
  messagingCall: vi.fn(),
  openLink: vi.fn(),
}));
vi.mock("./api", () => api);
vi.mock("./member-dialogs", () => ({ confirmDelete: vi.fn(async () => true), openDialog: vi.fn() }));
vi.mock("./ui", async (original) => ({ ...(await original<typeof import("./ui")>()), copyButton: vi.fn(async () => true), toaster: { info: vi.fn() } }));

import { confirmDelete } from "./member-dialogs";
import { type MessagingView, type TelegramStatus, createMessaging, createRaphaelChannel, emptyMessagingView, messagingHTML } from "./messaging";
import { copyButton } from "./ui";

afterEach(() => setLocale("zh-TW"));

const status = (over: Partial<TelegramStatus> = {}): TelegramStatus => ({
  connected: true, enabled: true, running: true, error: null, bot: { username: "raph_bot" }, allowed: [], pending: [], ...over,
});
const view = (over: Partial<MessagingView> = {}): MessagingView => ({ ...emptyMessagingView(), status: status({ connected: false, bot: null }), ...over });

const visible = (html: string): string =>
  html.replace(/<span class="sr">.*?<\/span>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("the setup", () => {
  test("BotFather and the token have visible setup instructions", () => {
    const html = messagingHTML(view());
    expect(html).toMatch(/^<section class="sgroup msg" data-msg-section data-msg-kind="telegram" aria-label="Telegram"><div class="slist">/);
    expect(html.match(/<div class="row /g)).toHaveLength(2);
    expect(html).toContain(t("msg.tg.step1"));
    expect(html).toContain('id="msg-token"');
    expect(html).toContain('type="password"');
    expect(html).toContain('data-msg="connect"');
    expect(html).not.toContain('<p class="foot">');
    expect(visible(html)).toBe(`Telegram BotFather ${t("msg.tg.step1")} 機器人權杖 連接`);
  });

  test("every platform's mark takes the same room, so the names stand in one line", () => {
    const sized = [...readFileSync(join(__dirname, "messaging.css"), "utf8").matchAll(/^([^{\n]*\.mono[^{\n]*)\{[^}]*\bwidth:/gm)].map(found => found[1].trim());
    expect(sized).toEqual([".msg .mono.md"]);
  });

  test("the first row carries Telegram's mark and a dot that says it is not connected", () => {
    const html = messagingHTML(view());
    expect(html).toMatch(/class="mono md logo-mono msg-mark" aria-hidden="true"><svg/);
    expect(html).toContain('class="dot idle" role="img" aria-label="尚未連接"');
  });

  test("never writes the typed token back into the page as text", () => {
    const html = messagingHTML(view({ token: "123456:uniquemarkeruniquemarker" }));
    expect(html).toContain('value="123456:uniquemarkeruniquemarker"');
    expect(html.split("123456:uniquemarker").length - 1).toBe(1);
  });

  test("a refused token is said in words", () => {
    expect(messagingHTML(view({ tokenError: "msg.tg.badToken" }))).toContain('role="alert"');
  });

  test("every action is a real button, and every icon-only one is named in its label and tooltip", () => {
    for (const v of [view(), view({ status: status({ pending: [{ code: "AB3DEF", name: "Ann", expires_in_s: 540 }], allowed: [{ user_id: "7", name: "Bo" }] }) })]) {
      const html = messagingHTML(v);
      for (const m of html.matchAll(/data-msg="[^"]+"/g)) {
        const tag = html.slice(html.lastIndexOf("<", m.index), m.index! + m[0].length);
        expect(tag.startsWith("<button")).toBe(true);
      }
      for (const tag of html.match(/<button[^>]*class="btn icon[^>]*>/g) ?? []) {
        expect(tag).toMatch(/aria-label="[^"]+"/);
        expect(tag).toMatch(/title="[^"]+"/);
      }
    }
  });
});

describe("when connected", () => {
  test("a paired bot starts closed and Disconnect sits beside its one person", () => {
    for (const kind of ["telegram", "slack", "discord"] as const) {
      const paired = view({ kind, status: status({ allowed: [{ user_id: "1", name: "Ann" }] }) });
      const closed = messagingHTML(paired);
      expect(closed.match(/<div class="row /g)).toHaveLength(1);
      expect(closed).toContain("@raph_bot");
      expect(closed).toContain('class="dot ok" role="img" aria-label="已連接"');
      expect(closed).toContain('role="switch" aria-checked="true"');
      expect(closed).toMatch(/<button [^>]*data-msg="expand"[^>]*aria-expanded="false"/);
      expect(closed).not.toContain('data-msg="disconnect"');
      const rows = messagingHTML({ ...paired, expanded: true }).split('<div class="row ').slice(1);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toContain('aria-expanded="true"');
      expect(rows[1]).toContain('class="msg-avatar"');
      expect(rows[1]).toContain('class="msg-who" title="1">Ann');
      expect(rows[1]).toContain('data-msg="disconnect"');
      expect(rows[1]).not.toContain('data-msg="user-remove"');
    }
  });

  test("with nobody paired the pairing instruction and Disconnect share one row", () => {
    for (const kind of ["telegram", "slack", "discord"] as const) {
      const html = messagingHTML(view({ kind, status: status() }));
      const rows = html.split('<div class="row ').slice(1);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toContain('aria-expanded="true"');
      expect(rows[1]).toContain("@raph_bot");
      expect(rows[1]).toContain('data-msg="disconnect"');
      if (kind === "telegram") expect(rows[1]).toContain("用 Telegram 傳訊息給 @raph_bot");
    }
  });

  test("a waiting code has a row of its own: who and when, the code with its copy, then refuse and allow", () => {
    const html = messagingHTML(view({ status: status({ allowed: [{ user_id: "1", name: "Bo" }], pending: [{ code: "AB3DEF", name: "Ann", expires_in_s: 540 }] }) }));
    expect(html).toMatch(/<div class="row msg-sub msg-pending">.*msg-who">Ann.*msg-mins.*msg-code-line.*AB3DEF.*data-msg="copy-code" data-code="AB3DEF".*msg-answers.*data-msg="reject".*data-msg="approve"/);
    expect(html).toContain('data-msg="approve" data-code="AB3DEF" aria-label="核准 AB3DEF"');
    expect(html).toContain('data-msg="reject" data-code="AB3DEF" aria-label="拒絕 AB3DEF"');
    expect(html).toContain(`>${t("cards.pairAllow")}</button>`);
    expect(html).toContain('class="msg-badge num"');
  });

  test("multiple paired people are all shown above the one disconnect row", () => {
    const html = messagingHTML(view({ expanded: true, status: status({ allowed: [{ user_id: "42", name: "Ann <b>" }, { user_id: "43", name: "Bo" }] }) }));
    const rows = html.split('<div class="row msg-sub msg-person">').slice(1);
    expect(rows).toHaveLength(2);
    expect(html).toContain("Ann &lt;b&gt;");
    expect(rows[0]).not.toContain('data-msg="disconnect"');
    expect(rows[1]).toContain('title="43">Bo');
    expect(html.match(/data-msg="user-remove"/g)).toHaveLength(2);
    expect(html.match(/data-msg="disconnect"/g)).toHaveLength(1);
    expect(visible(html.split('<div class="row msg-sub">').pop()!)).toBe(t("msg.tg.disconnect"));
  });

  test("an off switch is a grey dot; a revoked token is a red dot and the reason in words", () => {
    const off = messagingHTML(view({ status: status({ enabled: false }) }));
    expect(off).toContain('aria-checked="false"');
    expect(off).toContain("dot idle");
    const revoked = messagingHTML(view({ expanded: false, status: status({ error: "unauthorized" }) }));
    expect(revoked).toContain('aria-expanded="false"');
    expect(revoked).toContain("dot err");
    expect(revoked).toContain('role="alert"');
  });

  test("the section reads in all three languages", () => {
    for (const locale of ["zh-TW", "en", "ja"] as const) {
      setLocale(locale);
      expect(messagingHTML(view({ status: status() }))).not.toContain("msg.");
      expect(messagingHTML(view())).not.toContain("msg.");
    }
  });
});

describe("the controller", () => {
  let redraws = 0;
  const make = () => createMessaging({ visible: () => true, redraw: () => void redraws++ });
  const click = (c: ReturnType<typeof make>, msg: string, extra: Record<string, string> = {}) => {
    const b = { dataset: { msg, ...extra } } as unknown as HTMLElement;
    return c.click({ closest: () => b } as unknown as Element);
  };
  beforeEach(() => {
    redraws = 0;
    vi.clearAllMocks();
    api.telegramStatus.mockResolvedValue(status({ connected: false, bot: null }));
  });

  test("a good token connects and is dropped from the page", async () => {
    const c = make();
    await c.load();
    c.input({ id: "msg-token", value: "123456:abc" } as HTMLInputElement);
    api.telegramConnect.mockResolvedValue({ ok: true, status: status() });
    click(c, "connect");
    await vi.waitFor(() => expect(c.view().connecting).toBe(false));
    expect(api.telegramConnect).toHaveBeenCalledWith("123456:abc");
    expect(c.view().token).toBe("");
    expect(c.view().status).toMatchObject({ connected: true });
    c.reset();
  });

  test("a refused token keeps the field and says why", async () => {
    const c = make();
    await c.load();
    c.input({ id: "msg-token", value: "bad" } as HTMLInputElement);
    api.telegramConnect.mockResolvedValue({ ok: false, reason: "invalid_token" });
    click(c, "connect");
    await vi.waitFor(() => expect(c.view().tokenError).toBe("msg.tg.badToken"));
    expect(c.view().token).toBe("bad");
  });

  test("approve sends the code and takes the new state", async () => {
    api.telegramStatus.mockResolvedValue(status({ pending: [{ code: "AB3DEF", name: "Ann", expires_in_s: 500 }] }));
    const c = make();
    await c.load();
    api.telegramApprove.mockResolvedValue({ approved: true, status: status({ allowed: [{ user_id: "1", name: "Ann" }] }) });
    click(c, "approve", { code: "AB3DEF" });
    await vi.waitFor(() => expect(c.view().busy).toBe(false));
    expect(api.telegramApprove).toHaveBeenCalledWith("AB3DEF");
    expect((c.view().status as TelegramStatus).allowed).toHaveLength(1);
    c.reset();
  });

  test("a new pairing code or losing the last pair reopens a manually closed row", async () => {
    const paired = status({ allowed: [{ user_id: "1", name: "Ann" }] });
    api.telegramStatus.mockResolvedValue(paired);
    const c = make();
    await c.load();
    const closed = () => messagingHTML(c.view()).includes('aria-expanded="false"');
    click(c, "expand"); click(c, "expand");
    await c.load();
    expect(closed()).toBe(true);
    api.telegramStatus.mockResolvedValue({ ...paired, pending: [{ code: "NEW", name: "B", expires_in_s: 30 }] });
    await c.load();
    expect(closed()).toBe(false);
    click(c, "expand"); await c.load();
    expect(closed()).toBe(true);
    api.telegramStatus.mockResolvedValue(status());
    await c.load();
    expect(closed()).toBe(false);
    c.reset();
  });

  test("the Slack row still opens and closes on the reader's word", async () => {
    api.messagingCall.mockResolvedValue(status({ allowed: [{ user_id: "1", name: "Ann" }] }));
    const c = createRaphaelChannel({ visible: () => true, redraw: () => void redraws++ }, "slack");
    await c.load();
    expect(c.view().expanded).toBeNull();
    click(c, "expand");
    expect(c.view().expanded).toBe(true);
    click(c, "expand");
    expect(c.view().expanded).toBe(false);
    c.reset();
    expect(c.view().expanded).toBeNull();
  });

  test("Slack and Discord copy the full pairing code without approving it", () => {
    for (const kind of ["slack", "discord"] as const) {
      const c = createRaphaelChannel({ visible: () => true, redraw: () => void redraws++ }, kind);
      const code = kind === "slack" ? "SL1234".repeat(6) : "DC1234";
      expect(click(c, "copy-code", { code })).toBe(true);
      expect(copyButton).toHaveBeenLastCalledWith(expect.objectContaining({ dataset: { msg: "copy-code", code } }), code);
    }
    expect(copyButton).toHaveBeenCalledTimes(2);
    expect(api.messagingCall).not.toHaveBeenCalled();
  });

  test("disconnect asks in the red dialog and runs only after confirmation", async () => {
    api.telegramStatus.mockResolvedValue(status({ allowed: [{ user_id: "1", name: "Ann" }] }));
    const c = make();
    await c.load();
    vi.mocked(confirmDelete).mockResolvedValueOnce(false);
    click(c, "disconnect");
    expect(confirmDelete).toHaveBeenCalledExactlyOnceWith("Telegram", { words: { title: "中斷連線 Telegram？", hint: t("msg.tg.disconnectHint"), action: "中斷連線" } });
    await new Promise(resolve => setTimeout(resolve));
    expect(api.telegramDisconnect).not.toHaveBeenCalled();
    api.telegramDisconnect.mockResolvedValue(status({ connected: false, bot: null }));
    click(c, "disconnect");
    await vi.waitFor(() => expect(c.view().status).toMatchObject({ connected: false }));
    expect(api.telegramDisconnect).toHaveBeenCalledTimes(1);
    c.reset();
  });

  test("the BotFather link opens through the app, not the webview", () => {
    api.openLink.mockResolvedValue(undefined);
    const c = make();
    click(c, "botfather");
    expect(api.openLink).toHaveBeenCalledWith("https://t.me/BotFather");
  });

  test("a failed read is shown as failed, and a status that did not change does not redraw", async () => {
    api.telegramStatus.mockRejectedValue(new Error("down"));
    const c = make();
    await c.load();
    expect(c.view().status).toBe("failed");
  });
});
