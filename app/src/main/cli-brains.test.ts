// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { catalogs, t } from "./i18n";
import { chooserSources, priceDescription } from "./model-picker";
const api = vi.hoisted(() => ({ brainsCli: vi.fn(), brainsCliLogin: vi.fn(), brainsCliDisconnect: vi.fn(), openExternalUrl: vi.fn(),
  chatgptStatus: vi.fn(async () => ({ signed_in: false })), chatgptSignIn: vi.fn(), chatgptCancel: vi.fn(), chatgptSignOut: vi.fn(), chatgptModels: vi.fn(async () => ({ models: [] })), mainWindowForward: vi.fn(async () => undefined) }));
vi.mock("./api", () => api);
import { createCliBrains, cliBilling, cliBrainsHTML, cliDirectoryHTML, cliModels, emptyCliBrainsView, signInFailure } from "./cli-brains";
import { closeMenu } from "./ui";

const CLIS = [
  { id: "claude" as const, name: "Claude Code", disconnected: false, installed: true, logged_in: true, available: true, version: "2.1.69 (Claude Code)", login_command: "claude auth login", models: [{ id: "cli:claude", name: "CLI default" }, { id: "cli:claude:sonnet", name: "sonnet" }] },
  { id: "codex" as const, name: "Codex CLI", disconnected: false, installed: true, logged_in: false, available: false, login_command: "codex login", models: [] },
  { id: "gemini" as const, name: "Antigravity", disconnected: false, installed: false, logged_in: false, available: false, login_command: "agy", models: [] },
  { id: "cursor" as const, name: "Cursor", disconnected: false, installed: false, logged_in: false, available: false, login_command: "cursor-agent login", models: [] },
  { id: "copilot" as const, name: "GitHub Copilot", disconnected: false, installed: false, logged_in: false, available: false, login_command: "copilot login", models: [] },
];
afterEach(() => { closeMenu(); vi.useRealTimers(); vi.clearAllMocks(); document.body.innerHTML = ""; });
test("detection follows notifications and polls only while Settings is open; unknown auth is not ready", async () => {
  vi.useFakeTimers(); let visible = true;
  api.brainsCli.mockResolvedValue({ clis: CLIS.map((c) => ({ ...c, logged_in: null, available: false })) });
  const controller = createCliBrains({ visible: () => visible, redraw: vi.fn() });
  controller.start(); await vi.advanceTimersByTimeAsync(0);
  expect(cliBrainsHTML(controller.view())).toContain("未登入");
  controller.followEvent({ type: "BrainsChanged" }); await vi.advanceTimersByTimeAsync(0);
  expect(api.brainsCli).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(120_000); expect(api.brainsCli).toHaveBeenCalledTimes(3);
  visible = false; controller.stop();
  controller.followEvent({ type: "BrainsChanged" }); await vi.advanceTimersByTimeAsync(240_000);
  expect(api.brainsCli).toHaveBeenCalledTimes(3);
});
test("subscription cards show readiness and only their applicable action; login and install stay on the card", async () => {
  api.brainsCli.mockResolvedValue({ clis: CLIS }); api.brainsCliLogin.mockResolvedValue({ started: true });
  const root = document.createElement("div"); document.body.append(root);
  const controller = createCliBrains({ visible: () => true, redraw: () => { root.innerHTML = cliBrainsHTML(controller.view()); } });
  await controller.load();
  const cards = root.querySelectorAll(".cli-card:not([data-chatgpt-card])");
  expect(cards).toHaveLength(5);
  expect(cards[0].textContent).toContain("已登入 ·\u00a0v2.1.69");
  const unplug = cards[0].querySelector<HTMLElement>('[data-cli-disconnect="claude"]')!;
  expect(unplug.getAttribute("aria-label")).toBe("中斷連線 Claude Code");
  expect(unplug.querySelector("svg path")?.getAttribute("d")).toBe("m19 5 3-3");
  expect(root.querySelector("[data-overflow], [data-cli-menu]")).toBeNull();
  expect(unplug.classList.contains("danger")).toBe(true);
  expect(cards[1].textContent).toContain("未登入"); expect(cards[2].textContent).toContain("未安裝");
  await controller.click(cards[1].querySelector("button")!);
  expect(api.brainsCliLogin).toHaveBeenCalledWith("codex");
  await controller.click(cards[2].querySelector("button")!);
  expect(api.openExternalUrl).toHaveBeenCalledWith("https://antigravity.google/download");
});

test("Cursor is a fourth subscription card with its own logo, its own install page and its models' makers", async () => {
  api.brainsCli.mockResolvedValue({ clis: CLIS });
  const root = document.createElement("div"); document.body.append(root);
  const controller = createCliBrains({ visible: () => true, redraw: () => { root.innerHTML = cliBrainsHTML(controller.view()); } });
  await controller.load();
  const card = root.querySelectorAll(".cli-card:not([data-chatgpt-card])")[3];
  expect(card.querySelector(".nm")?.textContent).toBe("Cursor");
  expect(card.querySelector(".ic img.logo")).not.toBeNull();
  expect(card.querySelector(".ic .logo-generic")).toBeNull();
  expect(card.textContent).toContain("未安裝");
  await controller.click(card.querySelector('[data-cli="cursor"]')!);
  expect(api.openExternalUrl).toHaveBeenCalledWith("https://cursor.com/cli");
  const cursor = { ...CLIS[3], installed: true, logged_in: true, available: true,
    models: [{ id: "cli:cursor:sonnet-4.5", name: "Claude 4.5 Sonnet", provider: "Anthropic" }, { id: "cli:cursor:auto", name: "Auto" }] };
  expect(cliModels([cursor]).map((m) => [m.id, m.provider, m.provider_id])).toEqual([
    ["cli:cursor:sonnet-4.5", "Anthropic", "cli:cursor"], ["cli:cursor:auto", "Cursor", "cli:cursor"]]);
});

test("GitHub Copilot is a subscription card with its own logo, its own install page and its models' makers", async () => {
  api.brainsCli.mockResolvedValue({ clis: CLIS });
  const root = document.createElement("div"); document.body.append(root);
  const controller = createCliBrains({ visible: () => true, redraw: () => { root.innerHTML = cliBrainsHTML(controller.view()); } });
  await controller.load();
  const card = root.querySelectorAll(".cli-card:not([data-chatgpt-card])")[4];
  expect(card.querySelector(".nm")?.textContent).toBe("GitHub Copilot");
  expect(card.querySelector(".ic img.logo")).not.toBeNull();
  expect(card.textContent).toContain("未安裝");
  await controller.click(card.querySelector('[data-cli="copilot"]')!);
  expect(api.openExternalUrl).toHaveBeenCalledWith("https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli");
  const copilot = { ...CLIS[4], installed: true, logged_in: true, available: true,
    models: [{ id: "cli:copilot:gpt-5", name: "GPT-5", provider: "OpenAI" }, { id: "cli:copilot:auto", name: "Auto" }] };
  expect(cliModels([copilot]).map((m) => [m.id, m.provider, m.provider_id])).toEqual([
    ["cli:copilot:gpt-5", "OpenAI", "cli:copilot"], ["cli:copilot:auto", "GitHub", "cli:copilot"]]);
});

test("the unplug asks in the red dialog, disconnects once on confirmation, and the card connects again", async () => {
  api.brainsCli.mockResolvedValue({ clis: CLIS });
  const root = document.createElement("div"); document.body.append(root);
  const controller = createCliBrains({ visible: () => true, redraw: () => { root.innerHTML = cliBrainsHTML(controller.view()); } });
  await controller.load();
  let pressed = controller.click(root.querySelector('[data-cli-disconnect="claude"]')!);
  const dialog = document.querySelector<HTMLElement>(".mb-dialog.mb-delete")!;
  expect(dialog.querySelector("h2")!.textContent).toBe("中斷連線 Claude Code？");
  expect(dialog.querySelector(".mb-dlg-body")!.textContent).toBe("之後要再用 Claude Code，需要重新登入。");
  expect(dialog.querySelector('[data-dlg="delete"]')!.textContent).toBe("中斷連線");
  dialog.querySelector<HTMLElement>('[data-dlg="cancel"]')!.click();
  await pressed;
  expect(api.brainsCliDisconnect).not.toHaveBeenCalled();
  expect(document.querySelector("#app-popover")).toBeNull();
  api.brainsCli.mockResolvedValue({ clis: CLIS.map(c => c.id === "claude" ? { ...c, available: false, disconnected: true, models: [] } : c) });
  pressed = controller.click(root.querySelector('[data-cli-disconnect="claude"]')!);
  document.querySelector<HTMLElement>('.mb-delete [data-dlg="delete"]')!.click();
  await pressed;
  await vi.waitFor(() => expect(root.textContent).toContain("已中斷連線"));
  expect(api.brainsCliDisconnect).toHaveBeenCalledExactlyOnceWith("claude");
  expect(root.querySelector('[data-cli-disconnect="claude"]')).toBeNull();
  const connect = root.querySelector<HTMLButtonElement>('[data-cli="claude"]')!;
  expect(connect.textContent).toBe("連線");
  await controller.click(connect);
  expect(api.brainsCliLogin).toHaveBeenCalledExactlyOnceWith("claude");
});

test.each([
  ["[-32603] ChatGPT sign-in was declined", "你沒有同意"],
  ["[-32603] ChatGPT sign-in timed out; try signing in again", "等太久了"],
  ["[-32603] ChatGPT could not connect", "連不上 OpenAI"],
  ["[-32603] ChatGPT credentials could not be saved", "Windows 認證管理員"],
  ["[-32603] ChatGPT sign-in browser could not open", "打不開瀏覽器"],
  ["[-32603] ChatGPT identity validation failed", "沒有通過驗證"],
  ["[-32603] ChatGPT operation failed", "沒有完成"],
])("a sign-in that stopped says what to do about it: %s", (reason, words) => {
  expect(signInFailure(reason)).toContain(words);
});

test("cancelling a sign-in is no failure, whatever shape the rejection takes", () => {
  expect(signInFailure("[-32603] ChatGPT sign-in cancelled")).toBe("");
  expect(signInFailure(new Error("ChatGPT sign-in cancelled"))).toBe("");
});

test("a sign-in brings the window forward, tells the owner once what it means, and a failed one says why on the card", async () => {
  api.brainsCli.mockResolvedValue({ clis: CLIS });
  const root = document.createElement("div"); document.body.append(root);
  const controller = createCliBrains({ visible: () => true, redraw: () => { root.innerHTML = cliBrainsHTML(controller.view()); } });
  await controller.load();
  api.chatgptSignIn.mockRejectedValueOnce("[-32603] ChatGPT could not connect");
  await controller.click(root.querySelector('[data-chatgpt="sign-in"]')!);
  expect(root.querySelector('[role="alert"]')!.textContent).toContain("連不上 OpenAI");
  api.chatgptSignIn.mockResolvedValueOnce({ signed_in: true, plan_scope_granted: true, first_sign_in: true });
  api.chatgptStatus.mockResolvedValue({ signed_in: true, email: "owner@example.test", plan_scope_granted: true } as never);
  await controller.click(root.querySelector('[data-chatgpt="sign-in"]')!);
  expect(api.mainWindowForward).toHaveBeenCalledTimes(2);
  expect(api.chatgptModels).toHaveBeenCalledOnce();
  expect(root.querySelector('[role="alert"]')).toBeNull();
  expect(root.querySelector("[data-chatgpt-card] .ds")!.textContent).toBe("使用 ChatGPT 方案 ·\u00a0owner@example.test");
  expect(document.querySelector(".mb-confirm")!.textContent).toContain("你正在使用 ChatGPT 方案");
  api.openExternalUrl.mockResolvedValueOnce(undefined);
  document.querySelector<HTMLButtonElement>('.mb-confirm [data-dlg="usage"]')!.click();
  expect(api.openExternalUrl).toHaveBeenCalledWith("https://chatgpt.com/settings/usage");
  expect(document.querySelector(".mb-confirm")).toBeNull();
  api.chatgptStatus.mockResolvedValue({ signed_in: false });
});

test("a signed-in ChatGPT row says it is using the plan, with the account when there is one", () => {
  const status = (chatgpt: object): string => {
    const root = document.createElement("div");
    root.innerHTML = cliBrainsHTML({ ...emptyCliBrainsView(), state: "ready", chatgpt: chatgpt as never });
    return root.querySelector("[data-chatgpt-card] .ds")!.textContent!;
  };
  expect(status({ signed_in: true, plan_scope_granted: true })).toBe("使用 ChatGPT 方案");
  expect(status({ signed_in: true, email: "owner@example.test", plan_scope_granted: true })).toBe("使用 ChatGPT 方案 ·\u00a0owner@example.test");
  expect(status({ signed_in: false })).toBe("未登入");
});

test("a subscription model row keeps the window its CLI reported", () => {
  const reported = [{ ...CLIS[0], models: [{ id: "cli:claude:sonnet", name: "sonnet", context_length: 1_000_000 }, { id: "cli:claude:opus", name: "opus" }] }];
  expect(cliModels(reported).map((model) => [model.id, model.context_length])).toEqual([["cli:claude:sonnet", 1_000_000], ["cli:claude:opus", null]]);
});

test("model rows obey the core availability even when stale models and login remain", () => {
  expect(cliModels(CLIS.map(c => ({ ...c, available: false, disconnected: true })))).toEqual([]);
  expect(cliModels(CLIS.map(c => ({ ...c, available: false })), false)).toHaveLength(1);
});

test("loading and failed discovery offer no install actions; a failed login leaves a retryable real button", async () => {
  const root = document.createElement("div");
  const controller = createCliBrains({ visible: () => true, redraw: () => { root.innerHTML = cliBrainsHTML(controller.view()); } });
  root.innerHTML = cliBrainsHTML(controller.view());
  expect(root.querySelector("button")).toBeNull();
  api.brainsCli.mockRejectedValueOnce(new Error("fixture detection failure"));
  await controller.load();
  expect([...root.querySelectorAll("button")].map(button => button.textContent)).toEqual([t("providers.retry")]);
  api.brainsCli.mockResolvedValue({ clis: CLIS }); await controller.load();
  api.brainsCliLogin.mockRejectedValueOnce(new Error("fixture login failure"));
  await controller.click(root.querySelector<HTMLButtonElement>('[data-cli="codex"]')!);
  expect(root.querySelector('[role="alert"]')).not.toBeNull();
  expect(root.querySelector<HTMLButtonElement>('[data-cli="codex"]')!.disabled).toBe(false);
  expect(root.textContent).not.toContain("fixture login failure");
});

test("accounts that cannot be read are one card with one line and Retry, which keeps the keyboard's place", async () => {
  document.body.innerHTML = "";
  const root = document.body.appendChild(document.createElement("div"));
  const controller = createCliBrains({ visible: () => true, redraw: () => { root.innerHTML = cliBrainsHTML(controller.view()) + cliDirectoryHTML(controller.view()); } });
  root.addEventListener("click", event => { void controller.click(event.target as Element); });
  api.brainsCli.mockReset().mockRejectedValue(new Error("fixture"));
  await controller.load();
  expect(root.querySelectorAll(".cli-card")).toHaveLength(0);
  const section = root.querySelector(".cli-accounts")!;
  expect(section.querySelectorAll(".unread-card")).toHaveLength(1);
  expect(section.textContent).toBe(t("brains.accounts") + t("brains.unread") + t("providers.retry"));
  expect(root.textContent).not.toContain(t("missing.cli"));
  const press = (): HTMLButtonElement => { const button = section.ownerDocument.querySelector<HTMLButtonElement>('[data-k="cli-retry"]')!; button.focus(); button.click(); return button; };
  press();
  await new Promise(resolve => setTimeout(resolve));
  expect(api.brainsCli).toHaveBeenLastCalledWith(true);
  expect((document.activeElement as HTMLElement).dataset.k).toBe("cli-retry");
  api.brainsCli.mockResolvedValue({ clis: CLIS });
  press();
  await new Promise(resolve => setTimeout(resolve));
  expect(root.querySelector(".unread-card")).toBeNull();
  expect(document.activeElement?.closest(".cli-accounts")).not.toBeNull();
});

test("a metered CLI discloses the key before Connect and keeps it visible while connected", async () => {
  const paid = { ...CLIS[0], pay_per_use: true, available: false };
  const root = document.createElement("div");
  api.brainsCli.mockResolvedValueOnce({ clis: [paid] }).mockResolvedValue({ clis: [{ ...paid, available: true }] });
  const controller = createCliBrains({ visible: () => true, redraw: () => { root.innerHTML = cliBrainsHTML(controller.view()); } });
  await controller.load();
  expect(root.textContent).toContain(t("brains.payPerUse"));
  expect(root.querySelector('[data-cli="claude"]')!.closest(".cli-card")!.textContent).not.toContain(t("brains.signedOut"));
  expect(cliDirectoryHTML(controller.view())).not.toContain(t("providers.subscriptionsNote"));
  expect(cliModels(controller.view().clis)).toEqual([]);
  await controller.click(root.querySelector<HTMLButtonElement>('[data-cli="claude"]')!);
  expect(api.brainsCliLogin).toHaveBeenCalledWith("claude");
  expect(root.querySelector('[data-cli-disconnect="claude"]')).not.toBeNull();
  expect(root.textContent).toContain(t("brains.payPerUse"));
  const { clis } = controller.view();
  const source = chooserSources({ role: "answer", current: "cli:claude:sonnet", clis, label: "", catalog: null, showPrice: true })
    .find(s => s.id === "cli:claude")!;
  expect(source.group).toBe("api");
  expect(cliBilling("cli:claude?effort=low", clis)).toBe(t("providers.apiKey"));
  expect(priceDescription(source.models[0], "answer")).toBe(t("providers.apiKey"));
  expect(source.models[0].provider_name).not.toContain(t("brains.subscription"));
  for (const words of Object.values(catalogs)) expect(words["brains.payPerUse"]).toBeTruthy();
});

test("an inconclusive CLI status never says signed out", () => {
  const view = { ...emptyCliBrainsView(), state: "ready" as const, clis: [{ ...CLIS[1], logged_in: null }] };
  const root = document.createElement("div");
  root.innerHTML = cliBrainsHTML(view);
  const row = root.querySelector('[data-cli="codex"]')!.closest(".cli-card")!;
  expect(row.textContent).toContain(t("brains.statusUnknown"));
  expect(row.textContent).not.toContain(t("brains.signedOut"));
});

test("a disconnect that fails keeps its dialog open and leaves no alert on the page", async () => {
  api.brainsCli.mockResolvedValue({ clis: CLIS });
  api.brainsCliDisconnect.mockRejectedValueOnce(new Error("fixture"));
  const root = document.createElement("div"); document.body.append(root);
  const controller = createCliBrains({ visible: () => true, redraw: () => { root.innerHTML = cliBrainsHTML(controller.view()); } });
  await controller.load();
  const pressed = controller.click(root.querySelector('[data-cli-disconnect="claude"]')!);
  document.querySelector<HTMLElement>('.mb-delete [data-dlg="delete"]')!.click();
  await vi.waitFor(() => expect(document.querySelector('.mb-delete [role="alert"]')?.textContent).toBe(t("brains.disconnectFailed")));
  expect(root.querySelector('[role="alert"]')).toBeNull();
  document.querySelector<HTMLElement>('.mb-delete [data-dlg="cancel"]')!.click();
  await pressed;
  expect(root.querySelector<HTMLButtonElement>('[data-cli-disconnect="claude"]')!.disabled).toBe(false);
});

test("a ChatGPT sign-out that fails is said in its dialog, not swallowed", async () => {
  api.brainsCli.mockResolvedValue({ clis: CLIS });
  api.chatgptStatus.mockResolvedValue({ signed_in: true, plan_scope_granted: true } as never);
  api.chatgptSignOut.mockRejectedValueOnce(new Error("fixture"));
  const root = document.createElement("div"); document.body.append(root);
  const controller = createCliBrains({ visible: () => true, redraw: () => { root.innerHTML = cliBrainsHTML(controller.view()); } });
  await controller.load();
  const pressed = controller.click(root.querySelector("[data-chatgpt-disconnect]")!);
  document.querySelector<HTMLElement>('.mb-delete [data-dlg="delete"]')!.click();
  await vi.waitFor(() => expect(document.querySelector('.mb-delete [role="alert"]')?.textContent).toBe(t("brains.disconnectFailed")));
  document.querySelector<HTMLElement>('.mb-delete [data-dlg="delete"]')!.click();
  await pressed;
  expect(api.chatgptSignOut).toHaveBeenCalledTimes(2);
  expect(document.querySelector(".mb-delete")).toBeNull();
  api.chatgptStatus.mockResolvedValue({ signed_in: false });
});

test("a failed CLI sign-in and a failed ChatGPT sign-in are said on their own rows, once, where the button was", async () => {
  api.brainsCli.mockResolvedValue({ clis: CLIS });
  api.brainsCliLogin.mockRejectedValueOnce(new Error("fixture"));
  const root = document.createElement("div"); document.body.append(root);
  const controller = createCliBrains({ visible: () => true, redraw: () => { root.innerHTML = cliBrainsHTML(controller.view()) + cliDirectoryHTML(controller.view()); } });
  await controller.load();
  await controller.click(root.querySelector('.cli-accounts [data-cli="codex"]')!);
  const said = (): Element[] => [...root.querySelectorAll('[role="alert"]')];
  expect(said().map(line => [line.closest(".cli-card")!.querySelector(".nm")!.textContent, line.textContent, line.classList.contains("is-failed")]))
    .toEqual([["Codex", t("brains.rowFailed"), true]]);
  api.chatgptSignIn.mockRejectedValueOnce("[-32603] ChatGPT could not connect");
  await controller.click(root.querySelector('.cli-accounts [data-chatgpt="sign-in"]')!);
  expect(said()).toHaveLength(1);
  expect(said()[0].closest("[data-chatgpt-card]")).not.toBeNull();
  expect(said()[0].textContent).toContain("連不上 OpenAI");
  controller.start(); controller.stop();
  await vi.waitFor(() => expect(controller.view().chatgptError).toBe(""));
});
