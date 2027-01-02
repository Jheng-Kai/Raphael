// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { signInFailure } from "./chatgpt-account";
import { setLocale, t } from "./i18n";
import { toolsHTML, toolsListHTML } from "./onboarding/screens";
import { emptyCliBrainsView } from "./cli-brains";
import { closeMenu } from "./ui";

const api = vi.hoisted(() => ({
  providersKinds: vi.fn(), providersList: vi.fn(), providersAdd: vi.fn(), providersUpdate: vi.fn(),
  providersRemove: vi.fn(), providersTest: vi.fn(), providersModels: vi.fn(), openLink: vi.fn(), keychainAskAgain: vi.fn(),
  openExternalUrl: vi.fn(), chatgptStatus: vi.fn(), chatgptSignIn: vi.fn(), chatgptCancel: vi.fn(),
  chatgptModels: vi.fn(), chatgptSignOut: vi.fn(), mainWindowForward: vi.fn(),
}));
vi.mock("./api", () => api);

import { createProviders, providersAddHTML, providersHTML } from "./providers";

const kinds = [
  { kind: "openai", name: "OpenAI", group: "official", features: ["text", "stt", "image", "video"], fields: ["key"], default_base_url: "https://api.openai.com/v1", available: true },
  { kind: "anthropic", name: "Anthropic", group: "official", fields: ["key"], default_base_url: "https://api.anthropic.com", available: true },
];
const keyed = { id: "p1", kind: "openai", name: "OpenAI", base_url: "https://api.openai.com/v1", has_key: true, enabled: true, status: "ok", models: 2 };
const listed = { id: "chatgpt", kind: "chatgpt", name: "ChatGPT", base_url: "https://api.openai.com/v1", has_key: false, enabled: true, status: "ok", models: 1 };
const account = { signed_in: true, email: "owner@example.test", plan_scope_granted: true };
const signedOut = { signed_in: false };

let root: HTMLDivElement;
const accountChanged = vi.fn(async () => {});
const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
const find = <T extends HTMLElement = HTMLButtonElement>(selector: string) => root.querySelector<T>(selector);
function click(selector: string) { const el = find(selector); expect(el, selector).not.toBeNull(); el!.click(); }
const signInButton = '[data-chatgpt="sign-in"]';
const row = '[data-pv="open"][data-id="chatgpt"]';
const openai = '[data-pv="add"][data-id="openai"]';
const confirm = () => document.querySelector<HTMLButtonElement>('.mb-delete [data-dlg="delete"]')!.click();

async function mount(status: object = signedOut, providers: object[] = []) {
  api.chatgptStatus.mockResolvedValue(status);
  api.providersList.mockResolvedValue({ providers });
  const panel = createProviders({ root, visible: () => true, accountChanged,
    redraw: () => { root.innerHTML = providersHTML(panel.view()) + providersAddHTML(panel.view()); } });
  root.addEventListener("click", event => panel.click(event.target as Element));
  root.addEventListener("input", event => panel.input(event.target as Element));
  await panel.load();
  return panel;
}
function signedIn(status: object = account) {
  api.chatgptSignIn.mockImplementation(async () => {
    api.chatgptStatus.mockResolvedValue(status);
    return { ...status, first_sign_in: false };
  });
}
function type(value: string) {
  const input = find<HTMLInputElement>('.pv-field input[type="password"]')!;
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  vi.resetAllMocks();
  setLocale("en");
  root = document.createElement("div");
  document.body.append(root);
  api.providersKinds.mockResolvedValue({ kinds });
  api.providersModels.mockResolvedValue({ models: [{ id: "gpt-6-sol", name: "GPT-6 Sol" }] });
  api.providersTest.mockResolvedValue({ ok: true, models: 1 });
  api.chatgptModels.mockResolvedValue({ models: [] });
  api.chatgptCancel.mockResolvedValue({ cancelled: true });
  api.mainWindowForward.mockResolvedValue(undefined);
  api.openExternalUrl.mockResolvedValue(undefined);
});
afterEach(() => { closeMenu(); setLocale("zh-TW"); document.body.innerHTML = ""; });

test.each([
  ["ChatGPT sign-in was declined", "brains.failDeclined"],
  ["ChatGPT sign-in timed out; try signing in again", "brains.failTimeout"],
  ["ChatGPT could not connect", "brains.failNetwork"],
  ["ChatGPT credentials could not be saved", "brains.failVault"],
  ["ChatGPT sign-in browser could not open", "brains.failBrowser"],
  ["ChatGPT identity validation failed", "brains.failCheck"],
  ["ChatGPT operation failed", "brains.chatgptFailed"],
] as const)("a sign-in that stopped says what to do about it: %s", (reason, key) => {
  expect(signInFailure(`[-32603] ${reason}`)).toBe(t(key));
});

test("cancelling a sign-in is no failure, whatever shape the rejection takes", () => {
  expect(signInFailure("[-32603] ChatGPT sign-in cancelled")).toBe("");
  expect(signInFailure(new Error("ChatGPT sign-in cancelled"))).toBe("");
});

test("a signed-in ChatGPT is the first provider row, by plan and email, and a signed-out one has no row", async () => {
  const other = { ...keyed, id: "p2", kind: "anthropic", name: "Anthropic" };
  await mount(account, [other, listed]);
  const rows = [...root.querySelectorAll(".pv-item .t")].map(name => name.textContent);
  expect(rows).toEqual(["ChatGPT", "Anthropic"]);
  expect(find(`${row} .d`)!.textContent).toBe("Using ChatGPT plan · owner@example.test");
  root.innerHTML = "";
  await mount(signedOut, [other, listed]);
  expect(find(row)).toBeNull();
});

test("a status that cannot be read keeps what was known", async () => {
  const panel = await mount(account, [listed]);
  api.chatgptStatus.mockRejectedValueOnce(new Error("offline"));
  await panel.load();
  expect(find(row)).not.toBeNull();
});

test("an account change made elsewhere reaches the open page and closes a signed-out account's dialog", async () => {
  const panel = await mount(account, [listed]);
  click(row);
  await flush();
  api.chatgptStatus.mockResolvedValue(signedOut);
  panel.followEvent({ type: "ProvidersChanged" });
  await flush();
  expect(find("#pv-dialog")).toBeNull();
  expect(find(row)).toBeNull();
  panel.showNavView("pv:openai:chatgpt");
  expect(find("#pv-dialog [data-pv-view], .pv-models")).toBeNull();
  expect(find(`#pv-dialog ${signInButton}`)).not.toBeNull();
});

test("its dialog names the account, offers its usage page and unplug, and lists the models with no key words", async () => {
  await mount(account, [listed]);
  click(row);
  await flush();
  expect(find<HTMLElement>("#pv-title")!.textContent).toBe("ChatGPT");
  expect(find<HTMLElement>(".pv-plan span")!.textContent).toBe("Using ChatGPT plan · owner@example.test");
  expect(find<HTMLElement>(".pv-model-name")!.textContent).toBe("GPT-6 Sol");
  expect(find('[data-pv="settings"], [data-pv="remove"]')).toBeNull();
  expect(find("[data-chatgpt-disconnect]")).not.toBeNull();
  click('[data-chatgpt="usage"]');
  expect(api.openExternalUrl).toHaveBeenCalledWith("https://chatgpt.com/settings/usage");
});

test("an account without plan permission offers the sign-in and no models", async () => {
  await mount({ ...account, plan_scope_granted: false }, [listed]);
  expect(find(`${row} .d`)!.textContent).toBe(t("brains.chatgptNoPlan"));
  click(row);
  expect(find<HTMLElement>(".pv-plan span")!.textContent).toBe(t("brains.chatgptNoPlan"));
  expect(find(`.pv-plan ${signInButton}`)).not.toBeNull();
  expect(find(".pv-model-list, #pv-model-search")).toBeNull();
  expect(api.providersTest).not.toHaveBeenCalled();
});

test("a stored sign-in that stopped working asks to sign in again, never about a key", async () => {
  api.providersTest.mockResolvedValue({ ok: false, kind: "auth", models: 0 });
  await mount(account, [listed]);
  click(row);
  await flush();
  expect(find<HTMLElement>(".pv-plan span")!.textContent).toBe(t("brains.signinLost", { p0: "ChatGPT" }));
  expect(find(`.pv-plan ${signInButton}`)).not.toBeNull();
  expect(find('[data-pv="settings"], .pv-model-list')).toBeNull();
});

test.each([["offline", "providers.offline"], ["error", "providers.error"]] as const)("an %s test says what other providers say, without a change-key button", async (kind, words) => {
  api.providersTest.mockResolvedValue({ ok: false, kind, models: 0 });
  await mount(account, [listed]);
  click(row);
  await flush();
  expect(find<HTMLElement>(".pv-test-status")!.textContent).toBe(t(words));
  expect(find('[data-pv="settings"]')).toBeNull();
});

test("disconnecting asks first, then closes the dialog and removes the row", async () => {
  api.chatgptSignOut.mockResolvedValue({ signed_out: true, remote_revocation_confirmed: true, warning: "" });
  await mount(account, [listed]);
  click(row);
  await flush();
  click("[data-chatgpt-disconnect]");
  expect(api.chatgptSignOut).not.toHaveBeenCalled();
  api.chatgptStatus.mockResolvedValue(signedOut);
  confirm();
  await flush();
  expect(find("#pv-dialog")).toBeNull();
  expect(find(row)).toBeNull();
  expect(document.activeElement).toBe(find('[data-pv="directory"]'));
});

test("a disconnect that fails says so in its confirmation and can be tried again there", async () => {
  api.chatgptSignOut.mockResolvedValueOnce({ signed_out: false })
    .mockResolvedValue({ signed_out: true, remote_revocation_confirmed: true, warning: "" });
  await mount(account, [listed]);
  click(row);
  click("[data-chatgpt-disconnect]");
  confirm();
  await vi.waitFor(() => expect(document.querySelector('.mb-delete [role="alert"]')?.textContent).toBe(t("brains.chatgptDisconnectFailed")));
  expect(root.querySelector('[role="alert"]')).toBeNull();
  confirm();
  await flush();
  expect(api.chatgptSignOut).toHaveBeenCalledTimes(2);
  expect(find(row)).toBeNull();
});

test("an unconfirmed sign-out keeps the row with the warning until the next press", async () => {
  api.chatgptSignOut.mockResolvedValue({ signed_out: true, remote_revocation_confirmed: false, warning: "Remote warning" });
  const panel = await mount(account, [listed]);
  click(row);
  click("[data-chatgpt-disconnect]");
  api.chatgptStatus.mockResolvedValue(signedOut);
  confirm();
  await flush();
  expect(find("#pv-dialog")).toBeNull();
  await panel.load();
  expect(find(`${row} [role="alert"]`)!.textContent).toBe(t("brains.chatgptUnconfirmed"));
  expect(root.textContent).not.toContain("Remote warning");
  click(row);
  expect(find<HTMLElement>("#pv-title")!.textContent).toBe("OpenAI");
  expect(find(row)).toBeNull();
  expect(find(`#pv-dialog ${signInButton}`)).not.toBeNull();
});

test("the reopened page drops the warning", async () => {
  api.chatgptSignOut.mockResolvedValue({ signed_out: true, remote_revocation_confirmed: false, warning: "Remote warning" });
  const panel = await mount(account, [listed]);
  click(row);
  click("[data-chatgpt-disconnect]");
  api.chatgptStatus.mockResolvedValue(signedOut);
  confirm();
  await flush();
  panel.reset();
  await panel.load();
  expect(find(row)).toBeNull();
});

test.each([[signedOut, false], [account, true]] as const)("the OpenAI card names both ways and is connected by a ChatGPT plan: %o", async (status, connected) => {
  await mount(status, []);
  click('[data-pv="directory"]');
  const card = find(openai)!.closest(".pv-card")!;
  expect(card.querySelector(".ds")!.textContent).toBe("ChatGPT sign-in or API key");
  expect(!!card.querySelector(".pv-connected")).toBe(connected);
  expect(find(openai)!.textContent).toBe(t(connected ? "providers.manage" : "providers.connect"));
});

test("a plan that was not allowed does not connect the OpenAI card, a key does", async () => {
  await mount({ ...account, plan_scope_granted: false }, []);
  click('[data-pv="directory"]');
  expect(find(openai)!.textContent).toBe("Connect");
  root.innerHTML = "";
  await mount(signedOut, [keyed]);
  click('[data-pv="directory"]');
  expect(find(openai)!.textContent).toBe("Manage");
});

test("searching the directory for chatgpt finds OpenAI", async () => {
  await mount();
  click('[data-pv="directory"]');
  const search = find<HTMLInputElement>("#pv-kind-search")!;
  search.value = "ChatGPT";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  expect([...root.querySelectorAll('[data-pv="add"]')].map(el => (el as HTMLElement).dataset.id)).toEqual(["openai"]);
});

test.each([["stt"], ["image"], ["video"]])("for %s the OpenAI card keeps its own words and the dialog shows only the key", async (role) => {
  const panel = await mount(account, []);
  panel.openRepair(`connect:${role}`);
  const card = find(openai)!.closest(".pv-card")!;
  expect(card.querySelector(".ds")!.textContent).toBe(t("providers.officialAPI", { p0: "OpenAI" }));
  expect(card.querySelector(".pv-connected")).toBeNull();
  click(openai);
  expect(find(".pv-way, .pv-or")).toBeNull();
  expect(find('.pv-field input[type="password"]')).not.toBeNull();
});

test("for text tidy the ChatGPT way is there", async () => {
  const panel = await mount();
  panel.openRepair("connect:cleanup");
  click(openai);
  expect(find(`.pv-way ${signInButton}`)).not.toBeNull();
});

test("OpenAI opens on the two ways: setup without a key, settings with one, whose saved key is tested once and whose back arrow leads to its models", async () => {
  await mount();
  click('[data-pv="directory"]');
  click(openai);
  expect(find<HTMLElement>("#pv-dialog")!.dataset.pvView).toBe("setup");
  expect(find(`.pv-way ${signInButton}`)!.textContent).toBe("Sign in with ChatGPT");
  expect(find<HTMLElement>(".pv-way .pv-label")!.textContent).toBe("Uses your Plus or Pro plan at no extra charge");
  expect(find<HTMLElement>(".pv-or")!.textContent).toBe("or");
  root.innerHTML = "";
  api.providersTest.mockClear();
  await mount(signedOut, [keyed]);
  click('[data-pv="directory"]');
  click(openai);
  await flush();
  expect(find<HTMLElement>("#pv-dialog")!.dataset.pvView).toBe("settings");
  expect(find(`.pv-way ${signInButton}`)).not.toBeNull();
  expect(api.providersTest).toHaveBeenCalledExactlyOnceWith({ id: "p1" });
  click('[data-pv="back"]');
  expect(find<HTMLElement>("#pv-dialog")!.dataset.pvView).toBe("models");
});

test("its own row in Providers still opens a saved OpenAI key on its models", async () => {
  await mount(signedOut, [keyed]);
  click('[data-pv="open"][data-id="p1"]');
  expect(find<HTMLElement>("#pv-dialog")!.dataset.pvView).toBe("models");
  expect(find(".pv-way")).toBeNull();
});

test("a signed-in account shows its card in place of the button", async () => {
  await mount(account, [listed]);
  click('[data-pv="directory"]');
  click(openai);
  const card = find<HTMLElement>(".pv-way [data-chatgpt-card]")!;
  expect(card.querySelector(".ds")!.textContent).toBe("Using ChatGPT plan ·\u00a0owner@example.test");
  expect(card.querySelector("[data-chatgpt-disconnect]")).not.toBeNull();
  expect(find(`.pv-way ${signInButton}`)).toBeNull();
});

test("signing in keeps a typed key, and cancelling returns the button with the focus on it", async () => {
  api.chatgptSignIn.mockReturnValue(new Promise(() => {}));
  await mount();
  click('[data-pv="directory"]');
  click(openai);
  type("sk-typed-meanwhile");
  find(signInButton)!.focus();
  click(signInButton);
  expect(find<HTMLElement>(".pv-way [role=status]")!.textContent).toContain(t("brains.chatgptSigning"));
  expect(find<HTMLInputElement>('.pv-field input[type="password"]')!.value).toBe("sk-typed-meanwhile");
  type("sk-typed-while-signing");
  click('[data-chatgpt="cancel"]');
  await flush();
  expect(api.chatgptCancel).toHaveBeenCalledOnce();
  expect(find<HTMLInputElement>('.pv-field input[type="password"]')!.value).toBe("sk-typed-while-signing");
  expect(document.activeElement).toBe(find(signInButton));
});

test("a failed sign-in says why under the button as an alert and brings the window forward", async () => {
  api.chatgptSignIn.mockRejectedValue("[-32603] ChatGPT could not connect");
  await mount();
  click('[data-pv="directory"]');
  click(openai);
  find(signInButton)!.focus();
  click(signInButton);
  await flush();
  const alert = find<HTMLElement>('.pv-way [role="alert"]')!;
  expect(alert.textContent).toBe(t("brains.failNetwork"));
  expect(alert.classList.contains("is-error")).toBe(true);
  expect(api.mainWindowForward).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(find(signInButton));
  click('[data-pv="close"]');
  click('[data-pv="directory"]');
  click(openai);
  expect(find('.pv-way [role="alert"]')).toBeNull();
});

test("a sign-in goes on to ChatGPT's models, reads the plan's models and welcomes the first time only", async () => {
  api.chatgptSignIn.mockImplementation(async () => {
    api.chatgptStatus.mockResolvedValue(account);
    api.providersList.mockResolvedValue({ providers: [listed] });
    return { ...account, first_sign_in: true };
  });
  await mount();
  click('[data-pv="directory"]');
  click(openai);
  click(signInButton);
  await flush();
  expect(find<HTMLElement>("#pv-title")!.textContent).toBe("ChatGPT");
  expect(find<HTMLElement>("#pv-dialog")!.dataset.pvView).toBe("models");
  expect(api.chatgptModels).toHaveBeenCalledOnce();
  expect(accountChanged).toHaveBeenCalledOnce();
  expect(document.querySelector(".mb-confirm")!.textContent).toContain(t("brains.welcomeTitle"));
  document.querySelector<HTMLButtonElement>('.mb-confirm [data-dlg="usage"]')!.click();
  expect(api.openExternalUrl).toHaveBeenCalledWith("https://chatgpt.com/settings/usage");
});

test("a sign-in whose dialog was closed still reads the plan's models and shows no dialog", async () => {
  let finish!: (value: object) => void;
  api.chatgptSignIn.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  await mount();
  click('[data-pv="directory"]');
  click(openai);
  click(signInButton);
  click('[data-pv="close"]');
  finish({ ...account, first_sign_in: false });
  await flush();
  expect(find("#pv-dialog")).toBeNull();
  expect(find(row)).not.toBeNull();
  expect(api.chatgptModels).toHaveBeenCalledOnce();
  expect(accountChanged).toHaveBeenCalledOnce();
});

test("a sign-in that did not allow the plan reads no models and shows no welcome", async () => {
  signedIn({ ...account, plan_scope_granted: false });
  await mount();
  click('[data-pv="directory"]');
  click(openai);
  click(signInButton);
  await flush();
  expect(find<HTMLElement>(".pv-plan span")!.textContent).toBe(t("brains.chatgptNoPlan"));
  expect(api.chatgptModels).not.toHaveBeenCalled();
  expect(document.querySelector(".mb-confirm")).toBeNull();
});

test("disconnecting from the card stays in the OpenAI dialog with the focus on the sign-in", async () => {
  api.chatgptSignOut.mockResolvedValue({ signed_out: true, remote_revocation_confirmed: true, warning: "" });
  await mount(account, [listed]);
  click('[data-pv="directory"]');
  click(openai);
  click("[data-chatgpt-disconnect]");
  api.chatgptStatus.mockResolvedValue(signedOut);
  confirm();
  await flush();
  expect(find<HTMLElement>("#pv-title")!.textContent).toBe("OpenAI");
  expect(document.activeElement).toBe(find(signInButton));
});

test("the repair target opens ChatGPT's dialog when signed in", async () => {
  const panel = await mount(account, [listed]);
  panel.openRepair("chatgpt");
  expect(find<HTMLElement>("#pv-title")!.textContent).toBe("ChatGPT");
});

test.each([[[], "setup"], [[keyed], "settings"]] as const)("the repair target opens OpenAI on the sign-in when signed out: %o", async (providers, view) => {
  const panel = await mount(signedOut, [...providers]);
  panel.openRepair("chatgpt");
  expect(find<HTMLElement>("#pv-dialog")!.dataset.pvView).toBe(view);
  expect(document.activeElement).toBe(find(signInButton));
});

test.each([[signedOut, false], [account, true], [{ ...account, plan_scope_granted: false }, false]] as const)("the guide offers ChatGPT inside OpenAI only, and counts its plan: %o", async (status, connected) => {
  const panel = await mount(status, []);
  const guide = document.createElement("div");
  guide.innerHTML = toolsHTML({ ...emptyCliBrainsView(), state: "ready" }, panel.view());
  expect(guide.querySelector('[data-item="chatgpt"]')).toBeNull();
  const tile = guide.querySelector('[data-item="provider:openai"]')!;
  expect(tile.querySelector(".ds")!.textContent).toBe("ChatGPT sign-in or API key");
  expect(tile.classList.contains("on")).toBe(connected);
  expect(tile.querySelector<HTMLElement>('[data-pv="add"]')!.textContent).toBe(connected ? "Manage" : "Connect");
  guide.innerHTML = toolsListHTML({ ...emptyCliBrainsView(), state: "ready" }, panel.view(), "chatgpt");
  expect(guide.querySelector<HTMLElement>(".ob-tile")!.dataset.item).toBe("provider:openai");
});

test("the guide's tile for a saved OpenAI key opens the two ways", async () => {
  const panel = await mount(signedOut, [keyed]);
  const guide = document.createElement("div");
  guide.innerHTML = toolsHTML(emptyCliBrainsView(), panel.view());
  panel.click(guide.querySelector('[data-item="provider:openai"] button')!);
  expect(panel.view().open).toMatchObject({ kind: "openai", id: "p1", view: "settings" });
});
