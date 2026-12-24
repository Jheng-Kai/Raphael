// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { cliBrainsHTML, createCliBrains, emptyCliBrainsView, cliDirectoryHTML } from "./cli-brains";
import { setLocale } from "./i18n";
import { toolsHTML } from "./onboarding/screens";
import { closeMenu } from "./ui";

const api = vi.hoisted(() => ({
  brainsCli: vi.fn(async () => ({ clis: [] })), chatgptStatus: vi.fn(), chatgptSignIn: vi.fn(),
  chatgptModels: vi.fn(), mainWindowForward: vi.fn(async () => undefined), chatgptSignOut: vi.fn(),
}));
vi.mock("./api", () => api);
afterEach(() => { closeMenu(); setLocale("zh-TW"); vi.clearAllMocks(); document.body.innerHTML = ""; });

async function settings(signed_in: boolean) {
  setLocale("en");
  api.chatgptStatus.mockResolvedValue({ signed_in, plan_scope_granted: signed_in });
  const root = document.createElement("div");
  document.body.append(root);
  const controller = createCliBrains({ visible: () => true, redraw: () => { root.innerHTML = cliBrainsHTML(controller.view()); } });
  await controller.load();
  return { root, click: controller.click, load: controller.load, view: controller.view };
}

const signIn = '[data-chatgpt="sign-in"]';
const unplug = "[data-chatgpt-disconnect]";
async function disconnect({ root, click }: Awaited<ReturnType<typeof settings>>, confirmed: boolean, warning = confirmed ? "" : "Remote warning") {
  api.chatgptSignOut.mockResolvedValue({ signed_out: true, remote_revocation_confirmed: confirmed,
    warning });
  api.chatgptStatus.mockResolvedValue({ signed_in: false });
  const pressed = click(root.querySelector(unplug)!);
  document.querySelector<HTMLButtonElement>('.mb-delete [data-dlg="delete"]')!.click();
  await pressed;
  expect(api.chatgptSignOut).toHaveBeenCalledOnce();
  expect(root.querySelector(signIn)).not.toBeNull();
}

async function firstLogin(granted: boolean) {
  const page = await settings(false);
  const status = { signed_in: true, plan_scope_granted: granted };
  api.chatgptSignIn.mockResolvedValue({ ...status, first_sign_in: true });
  api.chatgptStatus.mockResolvedValue(status);
  if (granted) api.chatgptModels.mockResolvedValue({ models: [] });
  else api.chatgptModels.mockRejectedValue(new Error("Enable ChatGPT plan usage by signing in again"));
  await page.click(page.root.querySelector(signIn)!);
  const welcome = document.querySelector(".mb-confirm")?.textContent;
  document.querySelector<HTMLButtonElement>('.mb-confirm [data-dlg="close"]')?.click();
  return { ...page, welcome };
}

test("missing scope allows reauthorization and disconnect without claiming plan access", async () => {
  const page = await firstLogin(false);
  expect(page.root.querySelector(signIn)?.textContent).toBe("Continue with ChatGPT");
  expect(page.root.querySelector("[data-chatgpt-card] .ds")?.textContent).toBe("Signed in, but plan usage was not allowed");
  expect(api.chatgptModels).not.toHaveBeenCalled();
  expect({ welcome: !!page.welcome, disconnect: !!page.root.querySelector(unplug) }).toEqual({ welcome: false, disconnect: true });
  await disconnect(page, true);
});

test("granted scope welcomes the owner and allows disconnect", async () => {
  const page = await firstLogin(true);
  expect(page.welcome).toContain("You're using your ChatGPT plan");
  await disconnect(page, true);
});

test.each([true, false])("the guide and provider directory offer disconnect with plan permission %s", (granted) => {
  setLocale("en");
  const chatgpt = { signed_in: true, plan_scope_granted: granted };
  const view = { ...emptyCliBrainsView(), state: "ready" as const, chatgpt };
  for (const [guide, html] of [[true, toolsHTML(view, "")], [false, cliDirectoryHTML(view)]] as const) {
    const root = document.createElement("div");
    root.innerHTML = html;
    expect(root.querySelector(unplug)?.getAttribute("aria-label")).toBe("Disconnect ChatGPT");
    expect(!!root.querySelector(signIn)).toBe(!granted);
    if (guide) expect(!!root.querySelector('[data-item="chatgpt"] .ob-tick')).toBe(granted);
  }
});

test("unconfirmed revocation leaves ChatGPT Settings guidance after reload", async () => {
  const page = await settings(true);
  await disconnect(page, false);
  await page.load();
  const message = page.root.querySelector('[role="alert"]')?.textContent;
  expect(message).toContain("ChatGPT Settings");
  expect(message).not.toContain("Remote warning");
  expect(cliDirectoryHTML(page.view())).toContain("ChatGPT Settings");
  expect(toolsHTML(page.view(), page.view().chatgptError)).toContain("ChatGPT Settings");
  api.chatgptSignIn.mockResolvedValue({ signed_in: true, plan_scope_granted: true, first_sign_in: false });
  api.chatgptStatus.mockResolvedValue({ signed_in: true, plan_scope_granted: true });
  await page.click(page.root.querySelector(signIn)!);
  expect(page.root.querySelector('[role="alert"]')).toBeNull();
  expect(document.querySelector(".mb-confirm")).toBeNull();
});

test("confirmed revocation returns to sign-in without a warning", async () => {
  const page = await settings(true);
  await disconnect(page, true);
  expect(page.root.querySelector('[role="alert"]')).toBeNull();
});

test("an already signed-out account has no remote session to revoke", async () => {
  const page = await settings(true);
  await disconnect(page, false, "");
  expect(page.root.querySelector('[role="alert"]')).toBeNull();
});

test("the disconnect warning uses the window language", async () => {
  const page = await settings(true);
  setLocale("zh-TW");
  await disconnect(page, false);
  expect(page.root.querySelector('[role="alert"]')?.textContent).toContain("ChatGPT 的設定");
});

test("a failed disconnect offers another try without claiming sign-out", async () => {
  const page = await settings(true);
  api.chatgptSignOut.mockRejectedValueOnce(new Error("unavailable"));
  const pressed = page.click(page.root.querySelector(unplug)!);
  document.querySelector<HTMLButtonElement>('.mb-delete [data-dlg="delete"]')!.click();
  await pressed;
  expect(page.root.querySelector('[role="alert"]')?.textContent).toBe("Couldn't disconnect ChatGPT. Try again.");
  expect(page.root.querySelector(unplug)).not.toBeNull();
});
