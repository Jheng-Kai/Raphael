// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
const api = vi.hoisted(() => ({ core: vi.fn(), connectorsStatus: vi.fn(), connectorsSetKey: vi.fn() }));
vi.mock("./api", () => api);
import { createVault, vaultHTML, type VaultEntry } from "./vault";
import { setLocale, t } from "./i18n";
import { closeMenu } from "./ui";
import { stepOpenLayer } from "./dismissals";

const entries: VaultEntry[] = [
  { id: "login", kind: "login", label: "<Travel>", hint: "Travel only", origin: "https://travel.example" },
  { id: "contact", kind: "contact", label: "Work", hint: "Work deliveries", origin: "" },
  { id: "card", kind: "card", label: "Company card", hint: "Business travel", origin: "" },
];
afterEach(() => { closeMenu(); document.body.replaceChildren(); vi.resetAllMocks(); });
const setup = async () => {
  api.connectorsStatus.mockResolvedValue({ connectors: [], composio_configured: false, google_configured: false });
  api.core.mockImplementation(reply);
  const root = document.createElement("div"); document.body.append(root);
  const controller = createVault(root, () => { root.innerHTML = vaultHTML(controller.view()); });
  await controller.load();
  return { root, controller };
};
const saved: Record<string, Record<string, string>> = {
  login: { username: "ada@example.test", password: "old-secret" },
  contact: { name: "Ada", address: "1 Road", phone: "0912", email: "ada@example.test" },
  card: { name: "Ada", number: "4111111111111111", expiry: "12/30", cvc: "123" },
  key: { value: "sk-saved" },
};
async function reply(method: string, params?: { id?: string }): Promise<unknown> {
  if (method === "vault.list") return { entries };
  if (method === "vault.reveal") return { values: saved[params!.id!] };
  if (method === "connectors.reveal_key") return { key: "comp_saved" };
  return {};
}
const openPage = async (root: HTMLElement, id: string): Promise<void> => {
  click(root, `[data-vault="edit"][data-id="${id}"]`);
  await vi.waitFor(() => expect(root.querySelector(".vault-form")).not.toBeNull());
};
const click = (root: ParentNode, selector: string) => root.querySelector<HTMLElement>(selector)!.click();

it("draws every entry as Team skills draws a package and its name opens it, with no member menu or switch: the vault is the whole team's", async () => {
  const { root } = await setup();
  const list = root.querySelector(".vault-list")!;
  expect(list.classList.contains("slist")).toBe(true);
  expect([...list.children].map(row => row.matches(".row.row-open.skl-entry.vault-row"))).toEqual(entries.map(() => true));
  const work = root.querySelector('[data-vault-row="contact"]')!;
  expect(work.querySelector('.skl-open[data-vault="edit"] .skl-name')?.textContent).toBe("Work");
  expect(work.querySelector(".skl-description")?.textContent).toBe("Work deliveries");
  expect([...root.querySelectorAll(".vault-row .skl-open")].map(open => !!open.querySelector(".vault-tile .i") && !!open.querySelector(".chev .i"))).toEqual(entries.map(() => true));
  expect(root.querySelector('.vault-row .ctl, .vault-row [data-vault="access"], .vault-row [role="switch"], .vault-row [data-vault="toggle"]')).toBeNull();
  expect(root.querySelector('.vault-row [data-vault="edit"].icon, .vault-copy')).toBeNull();
});

it("the list stands as far below its filter pills as Settings' usage cards stand below theirs", () => {
  const gap = (file: string, rule: RegExp) => readFileSync(file, "utf8").match(rule)?.[1];
  expect(gap("src/main/vault.css", /\.vault-list \{ margin-top: (var\(--sp-\d\)); \}/)).toBe(gap("src/main/usage-analysis.css", /\.usage-page \{[^}]*gap: (var\(--sp-\d\));/));
});

it("gives the heading and its sentence one column beside the two buttons, so the sentence wraps there", async () => {
  const { root } = await setup();
  const head = root.querySelector(".vault-heading")!;
  expect([...head.children].map(child => child.className)).toEqual(["vault-words", "vault-actions"]);
  expect([...head.firstElementChild!.children].map(child => child.tagName)).toEqual(["H2", "P"]);
  const css = readFileSync("src/main/vault.css", "utf8").replace(/\r\n/g, "\n");
  expect(css).toMatch(/^\.vault-heading \{ align-items: flex-start; flex-wrap: wrap; gap: var\(--sp-4\); margin-bottom: var\(--sp-3\); \}$/m);
  expect(css).toMatch(/^\.vault-words \{ flex: 1 1 14em; min-width: 0; \}$/m);
});

it("lets a row's words fill it up to the chevron, with no room kept for controls it lacks", () => {
  const css = readFileSync("src/main/vault.css", "utf8");
  expect(css).toMatch(/^\.vault-row \.skl-open > \.skl-label \{ flex: 1 1 0; max-width: none; margin-right: calc\(var\(--sp-3\) - var\(--sp-1\)\); \}/m);
});

it("says it holds nothing on one quiet card", async () => {
  api.connectorsStatus.mockResolvedValue({ connectors: [], composio_configured: false, google_configured: false });
  api.core.mockResolvedValue({ entries: [] });
  const root = document.createElement("div"); document.body.append(root);
  const controller = createVault(root, () => { root.innerHTML = vaultHTML(controller.view()); });
  await controller.load();
  const empty = root.querySelector(".vault-list > p")!;
  expect([empty.className, empty.textContent]).toEqual(["empty-card", "尚未保存資料。"]);
});

it("escapes labels and hints while preserving filter counts", async () => {
  const { root } = await setup();
  expect(root.innerHTML).toContain("&lt;Travel&gt;");
  expect(root.querySelectorAll(".vault-row")).toHaveLength(3);
  expect(root.querySelector('.tabs.seg[role="group"]')).not.toBeNull();
  expect(root.querySelector('[role="tablist"], [role="tab"]')).toBeNull();
  click(root, '[data-vault="filter"][data-kind="card"]');
  expect(root.querySelectorAll(".vault-row")).toHaveLength(1);
  expect(root.querySelector('[data-kind="card"]')?.getAttribute("aria-pressed")).toBe("true");
  expect(root.querySelector('[data-kind="login"] .n')?.textContent).toBe("1");
});

it("sends private fields only on save and removes them from the DOM and view once the page is left without saving", async () => {
  const { root, controller } = await setup();
  click(root, '[data-vault="new"]'); click(document, '.menu [data-value="contact"]');
  const input = root.querySelector<HTMLInputElement>("#vault-value-address")!;
  input.value = "private-address";
  expect(input.type).toBe("password");
  expect(JSON.stringify(controller.view())).not.toContain("private-address");
  expect(api.core.mock.calls.every(([method]) => method === "vault.list")).toBe(true);
  click(root, '[data-vault="cancel"]');
  click(document, '.vault-unsaved [data-dlg="discard"]');
  expect(root.innerHTML).not.toContain("private-address");
  expect(JSON.stringify(controller.view())).not.toContain("private-address");
  expect(root.querySelector("#vault-value-address")).toBeNull();
});

it("discards a reveal that completes after its entry was closed", async () => {
  const { root, controller } = await setup();
  let finish!: (value: unknown) => void;
  const pending = new Promise(resolve => { finish = resolve; });
  api.core.mockReturnValueOnce(pending);
  click(root, '[data-vault="edit"][data-id="login"]');
  click(root, '[data-vault="cancel"]');
  await openPage(root, "card");
  finish({ values: saved.login });
  await pending;
  expect(controller.view().values).toEqual(saved.card);
});

it("keeps the saved fields out of the editor if the secure read fails", async () => {
  const { root } = await setup();
  api.core.mockRejectedValueOnce(new Error("unavailable"));
  click(root, '[data-vault="edit"][data-id="contact"]');
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')).not.toBeNull());
  expect(root.querySelector(".vault-form, [data-vault=save]")).toBeNull();
  click(root, '[data-vault="cancel"]');
  await openPage(root, "contact");
  expect(root.querySelector<HTMLInputElement>("#vault-value-phone")!.value).toBe(saved.contact.phone);
});

it("returns to all entries when the last key disappears from its filter", async () => {
  const { root, controller } = await setup();
  api.connectorsStatus.mockResolvedValueOnce({ connectors: [], composio_configured: true });
  await controller.load();
  click(root, '[data-vault="filter"][data-kind="key"]');
  await controller.load();
  expect(root.querySelector('[data-kind="all"]')?.getAttribute("aria-pressed")).toBe("true");
  expect(root.querySelectorAll(".vault-row")).toHaveLength(entries.length);
});

it("a new entry and its page offer no member choice, and what is saved names no members", async () => {
  const { root } = await setup();
  click(root, '[data-vault="new"]'); click(document, '.menu [data-value="contact"]');
  root.querySelector<HTMLInputElement>("#vault-label")!.value = "Work";
  root.querySelector<HTMLInputElement>("#vault-value-address")!.value = "private-address";
  expect(root.querySelector('[data-k="vault-access"], .vault-access, .vault-members, [data-vault-member]')).toBeNull();
  click(root, '[data-vault="save"]');
  await vi.waitFor(() => expect(api.core).toHaveBeenCalledWith("vault.add", expect.objectContaining({ label: "Work", values: expect.objectContaining({ address: "private-address" }) })));
  expect(api.core.mock.calls.some(([, params]) => params && "members" in params)).toBe(false);
  await vi.waitFor(() => expect(root.querySelector('[data-vault="edit"][data-id="contact"]')).not.toBeNull());
  await openPage(root, "contact");
  expect(root.querySelector('[data-k="vault-access"], .vault-access, .vault-members, [data-vault-member]')).toBeNull();
});

it("confirms only checked preview entries and cancels transient previews on close", async () => {
  const { root, controller } = await setup();
  api.core.mockResolvedValueOnce({ token: "preview", entries: [{ id: 0, label: "One", origin: "https://one.example" }, { id: 1, label: "Two", origin: "https://two.example" }], rejected: 0 });
  const file = root.querySelector<HTMLInputElement>("#vault-file")!;
  Object.defineProperty(file, "files", { value: [new File(["csv"], "import.csv")] });
  file.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(root.querySelector(".vault-preview")).not.toBeNull());
  expect(api.core.mock.calls.map(([method]) => method)).toEqual(["vault.list", "vault.preview"]);
  const rows = [...root.querySelectorAll<HTMLElement>(".vault-preview [data-vault-import]")];
  expect(root.querySelector('.vault input[type="checkbox"]')).toBeNull();
  expect(rows.map(row => [row.tagName, row.getAttribute("aria-pressed"), row.querySelector(".room-row-name")?.textContent, !!row.querySelector(".room-row-mark:last-child svg")]))
    .toEqual([["BUTTON", "true", "Onehttps://one.example", true], ["BUTTON", "true", "Twohttps://two.example", true]]);
  click(root, '[data-vault-import="1"]');
  expect([rows[1].getAttribute("aria-pressed"), !!rows[1].querySelector(".room-row-mark svg")]).toEqual(["false", false]);
  await controller.load();
  expect(root.querySelector('[data-vault-import="1"]')?.getAttribute("aria-pressed")).toBe("false");
  expect(root.querySelector('[data-vault-import="1"] svg')).toBeNull();
  click(root, '[data-vault="confirm"]');
  await vi.waitFor(() => expect(api.core).toHaveBeenCalledWith("vault.import", { token: "preview", ids: [0] }));
  controller.view().preview = { token: "close-preview", entries: [], rejected: 0, selected: new Set() };
  controller.reset();
  expect(api.core).toHaveBeenCalledWith("vault.cancel", { token: "close-preview" });
});

it("lists a key a member asked for, filters it like the other entries, and offers no way to type one in here", async () => {
  api.connectorsStatus.mockResolvedValue({ connectors: [], composio_configured: false, google_configured: false });
  const withKey: VaultEntry[] = [...entries, { id: "key", kind: "key", label: "OPENROUTER_API_KEY", hint: "Price script", origin: "" }];
  api.core.mockImplementation(async (method: string, params?: { id?: string }) => method === "vault.list" ? { entries: withKey } : reply(method, params));
  const root = document.createElement("div"); document.body.append(root);
  const controller = createVault(root, () => { root.innerHTML = vaultHTML(controller.view()); });
  await controller.load();
  expect(root.querySelectorAll(".vault-row")).toHaveLength(4);
  click(root, '[data-vault="filter"][data-kind="key"]');
  const row = root.querySelector(".vault-row")!;
  expect(root.querySelectorAll(".vault-row")).toHaveLength(1);
  expect(row.textContent).toContain("OPENROUTER_API_KEY"); expect(row.textContent).toContain("Price script");
  click(root, '[data-vault="new"]');
  expect([...document.querySelectorAll<HTMLElement>(".menu [data-value]")].map(item => item.dataset.value)).toEqual(["login", "contact", "card"]);
  closeMenu();
});

it("removes an entry from its page: the trash asks in the red dialog deleting a member uses, and only its red button removes", async () => {
  const { root } = await setup();
  await openPage(root, "contact");
  const trash = root.querySelector<HTMLElement>('.page-bar [data-vault="remove"]')!;
  expect(trash.getAttribute("aria-label")).toBe("移除");
  expect(trash.classList.contains("danger")).toBe(true);
  trash.click();
  const dialog = document.querySelector<HTMLElement>(".mb-dialog.mb-delete")!;
  expect(dialog.querySelector("h2")!.textContent).toBe("移除「Work」？");
  expect(dialog.querySelector(".mb-dlg-body")!.textContent).toBe("移除後，成員就不能再使用這筆資料，也無法復原。");
  expect(root.querySelector("[data-asking]")).toBeNull();
  click(dialog, '[data-dlg="cancel"]');
  await Promise.resolve();
  expect(api.core).not.toHaveBeenCalledWith("vault.remove", expect.anything());
  expect(root.querySelector(".vault-page")).not.toBeNull();
  trash.click();
  click(document, '.mb-delete [data-dlg="delete"]');
  await vi.waitFor(() => expect(api.core).toHaveBeenCalledWith("vault.remove", { id: "contact" }));
  await vi.waitFor(() => expect(root.querySelector(".vault-page")).toBeNull());
  expect(root.querySelector('[data-vault="menu"], [data-overflow]')).toBeNull();
  expect(root.querySelectorAll('.vault-row [data-vault="edit"]')).toHaveLength(3);
});

it("shows no Keys tab until a member has asked for a key", async () => {
  const { root } = await setup();
  expect(root.querySelector('[data-vault="filter"][data-kind="key"]')).toBeNull();
});

it("opens an entry's page with its values as saved, masked behind an eye, and saves them exactly as they then stand", async () => {
  const { root } = await setup();
  expect(root.querySelector<HTMLElement>('.vault-row [data-vault="edit"][data-id="login"]')!.textContent).toContain("<Travel>");
  await openPage(root, "login");
  expect(api.core).toHaveBeenCalledWith("vault.reveal", { id: "login" });
  expect(root.querySelector(".page-bar > .page-bar-t > h1")!.textContent).toBe("<Travel>");
  expect(root.querySelector(".vault-list, .tabs")).toBeNull();
  const username = root.querySelector<HTMLInputElement>("#vault-value-username")!, password = root.querySelector<HTMLInputElement>("#vault-value-password")!;
  expect([username.value, password.value]).toEqual(["ada@example.test", "old-secret"]);
  expect([username.type, password.type]).toEqual(["password", "password"]);
  expect(root.textContent).not.toContain("不變更");
  const eye = root.querySelector<HTMLElement>('[data-vault="reveal"][data-field="password"]')!;
  expect(eye.getAttribute("aria-label")).toBe("顯示");
  eye.click();
  expect(password.type).toBe("text");
  expect(eye.getAttribute("aria-pressed")).toBe("true");
  expect(eye.getAttribute("aria-label")).toBe("隱藏");
  eye.click();
  expect(password.type).toBe("password");
  password.value = "new-secret";
  click(root, '[data-vault="save"]');
  await vi.waitFor(() => expect(api.core).toHaveBeenCalledWith("vault.update", expect.objectContaining({ id: "login", exact: true, values: { username: "ada@example.test", password: "new-secret" } })));
  await vi.waitFor(() => expect(root.querySelector(".vault-page")).toBeNull());
  await openPage(root, "contact");
  click(root, '[data-vault="save"]');
  await vi.waitFor(() => expect(api.core.mock.calls.filter(([method]) => method === "vault.update")).toHaveLength(2));
  expect(api.core.mock.calls.filter(([method]) => method === "vault.update")[1]![1]).not.toHaveProperty("values");
  await vi.waitFor(() => expect(root.querySelector(".vault-page")).toBeNull());
  await openPage(root, "contact");
  root.querySelector<HTMLInputElement>("#vault-value-phone")!.value = "";
  click(root, '[data-vault="save"]');
  await vi.waitFor(() => expect(api.core).toHaveBeenCalledWith("vault.update", expect.objectContaining({ id: "contact", exact: true, values: { ...saved.contact, phone: "" } })));
});

it("goes back to the list from its arrow, and forgets what the page held", async () => {
  const { root, controller } = await setup();
  await openPage(root, "card");
  expect(controller.paged()).toBe(true);
  click(root, '.page-bar [data-k="vault-back"]');
  expect(root.querySelector(".vault-page")).toBeNull();
  expect(controller.paged()).toBe(false);
  expect(controller.view().values).toBeUndefined();
});

it("edits a key's value as its other fields, and never offers to type a new key in here", async () => {
  api.connectorsStatus.mockResolvedValue({ connectors: [], composio_configured: false, google_configured: false });
  const withKey: VaultEntry[] = [...entries, { id: "key", kind: "key", label: "OPENROUTER_API_KEY", hint: "Price script", origin: "" }];
  api.core.mockImplementation(async (method: string, params?: { id?: string }) => method === "vault.list" ? { entries: withKey } : reply(method, params));
  const root = document.createElement("div"); document.body.append(root);
  const controller = createVault(root, () => { root.innerHTML = vaultHTML(controller.view()); });
  await controller.load();
  await openPage(root, "key");
  const value = root.querySelector<HTMLInputElement>("#vault-value-value")!;
  expect([value.type, value.value]).toEqual(["password", "sk-saved"]);
  value.value = "sk-new";
  click(root, '[data-vault="save"]');
  await vi.waitFor(() => expect(api.core).toHaveBeenCalledWith("vault.update", expect.objectContaining({ id: "key", label: "OPENROUTER_API_KEY", exact: true, values: { value: "sk-new" } })));
});

it("lists the Composio key as every entry, with no member menu or switch, shows it masked, replaces it through Composio's own check, and removes it with a question that says what goes", async () => {
  const gmail = { id: "composio:gmail", kind: "composio", name: "Gmail", description: "", logo: "", status: "ACTIVE", enabled: true, accounts: [], enabled_tools: [], disabled_tools: [] };
  api.connectorsStatus.mockResolvedValue({ connectors: [gmail], composio_configured: true, google_configured: false });
  api.core.mockImplementation(reply);
  const root = document.createElement("div"); document.body.append(root);
  const changed = vi.fn();
  const controller = createVault(root, () => { root.innerHTML = vaultHTML(controller.view()); }, changed);
  await controller.load();
  const row = root.querySelector('[data-vault-row="composio"]')!;
  expect(row.textContent).toContain("Composio");
  expect(row.querySelector('.ctl, [data-vault="access"], [role="switch"]')).toBeNull();
  click(root, '[data-vault="filter"][data-kind="key"]');
  expect([...root.querySelectorAll(".vault-row")].map(item => item.getAttribute("data-vault-row"))).toEqual(["composio"]);
  await openPage(root, "composio");
  expect(api.core).toHaveBeenCalledWith("connectors.reveal_key");
  const page = root.querySelector('[data-vault-system="composio"]')!;
  expect(page.querySelector("#vault-label, #vault-hint")).toBeNull();
  expect(page.querySelector('[data-k="vault-composio-note"]')).not.toBeNull();
  const field = page.querySelector<HTMLInputElement>("#vault-value-value")!;
  expect([field.type, field.value]).toEqual(["password", "comp_saved"]);
  api.connectorsSetKey.mockRejectedValueOnce(new Error("auth"));
  field.value = "comp_bad";
  click(root, '[data-vault="save"]');
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toContain("Composio"));
  expect(root.querySelector<HTMLInputElement>("#vault-value-value")!.value).toBe("comp_bad");
  expect(changed).not.toHaveBeenCalled();
  api.connectorsSetKey.mockResolvedValueOnce({ configured: true });
  root.querySelector<HTMLInputElement>("#vault-value-value")!.value = " comp_good ";
  click(root, '[data-vault="save"]');
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(api.connectorsSetKey).toHaveBeenLastCalledWith("comp_good");
  await vi.waitFor(() => expect(root.querySelector('[data-vault-system="composio"]')).toBeNull());
  await openPage(root, "composio");
  root.querySelector<HTMLElement>('.page-bar [data-vault="remove"]')!.click();
  const dialog = document.querySelector<HTMLElement>(".mb-dialog.mb-delete")!;
  expect(dialog.querySelector("h2")!.textContent).toBe("移除「Composio」？");
  expect(dialog.querySelector(".mb-dlg-body")!.textContent).toBe("移除後，透過 Composio 連結的應用程式都會中斷，之後需要重新填入金鑰並連結。");
  api.connectorsSetKey.mockResolvedValueOnce({ configured: false });
  click(dialog, '[data-dlg="delete"]');
  await vi.waitFor(() => expect(api.connectorsSetKey).toHaveBeenLastCalledWith(""));
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
  expect(api.core).not.toHaveBeenCalledWith("vault.remove", expect.anything());
});

it("opens the Composio key's page when a card leads here, and nothing without a saved key", async () => {
  const { root, controller } = await setup();
  await controller.editComposio();
  expect(root.querySelector('[data-vault-system="composio"]')).toBeNull();
  api.connectorsStatus.mockResolvedValue({ connectors: [], composio_configured: true, google_configured: false });
  await controller.editComposio();
  expect(root.querySelector<HTMLInputElement>('[data-vault-system="composio"] #vault-value-value')!.value).toBe("comp_saved");
  expect(root.querySelector('[data-k="vault-composio-note"]')).toBeNull();
});

it("puts 儲存 at the bottom right of the page's fields, not in its header, and asks before a change that is not saved is left", async () => {
  const { root, controller } = await setup();
  await openPage(root, "login");
  const head = root.querySelector<HTMLElement>(".vault-page > .page-bar")!;
  expect([...head.querySelectorAll<HTMLElement>("[data-vault]")].map(el => el.dataset.vault)).toEqual(["cancel", "remove"]);
  const actions = root.querySelector<HTMLElement>(".vault-form > .action-row.vault-actions:last-child")!;
  expect([...actions.children].map(el => [el.getAttribute("data-vault"), el.textContent])).toEqual([["save", "儲存"]]);
  click(root, '.page-bar [data-k="vault-back"]');
  expect(root.querySelector(".vault-page")).toBeNull();
  expect(document.querySelector(".vault-unsaved")).toBeNull();
  await openPage(root, "login");
  root.querySelector<HTMLInputElement>("#vault-value-password")!.value = "typed";
  click(root, '.page-bar [data-k="vault-back"]');
  const dialog = document.querySelector<HTMLElement>(".mb-dialog.vault-unsaved")!;
  expect(dialog.querySelector("h2")!.textContent).toBe("要儲存變更嗎？");
  expect([...dialog.querySelectorAll<HTMLElement>(".mb-dlg-act .btn")].map(b => b.textContent)).toEqual(["不儲存", "儲存"]);
  controller.leave();
  expect(document.querySelectorAll(".vault-unsaved")).toHaveLength(1);
  click(dialog, '[data-dlg="close"]');
  expect(root.querySelector<HTMLInputElement>("#vault-value-password")!.value).toBe("typed");
  expect(api.core).not.toHaveBeenCalledWith("vault.update", expect.anything());
  const then = vi.fn();
  controller.leave(then);
  click(document, '.vault-unsaved [data-dlg="save"]');
  await vi.waitFor(() => expect(api.core).toHaveBeenCalledWith("vault.update", expect.objectContaining({ id: "login", values: { username: "ada@example.test", password: "typed" } })));
  await vi.waitFor(() => expect(then).toHaveBeenCalledTimes(1));
  expect(root.querySelector(".vault-page")).toBeNull();
  await openPage(root, "contact");
  root.querySelector<HTMLInputElement>("#vault-label")!.value = "Renamed";
  expect(controller.dirty()).toBe(true);
  controller.leave(then);
  click(document, '.vault-unsaved [data-dlg="discard"]');
  expect(then).toHaveBeenCalledTimes(2);
  expect(root.querySelector(".vault-page")).toBeNull();
  expect(api.core.mock.calls.filter(([method]) => method === "vault.update")).toHaveLength(1);
});

it("a step back (a side button, Alt+Left) leaves an entry's page, and asks first when it holds a change", async () => {
  const { root, controller } = await setup();
  await openPage(root, "card");
  controller.painted();
  expect(stepOpenLayer("back")).toBe(true);
  expect(root.querySelector(".vault-page")).toBeNull();
  await openPage(root, "card");
  controller.painted();
  root.querySelector<HTMLInputElement>("#vault-value-cvc")!.value = "999";
  expect(stepOpenLayer("back")).toBe(true);
  expect(document.querySelector(".vault-unsaved")).not.toBeNull();
  expect(root.querySelector(".vault-page")).not.toBeNull();
});

it("draws a page again with what was typed when Settings is drawn again for another reason", async () => {
  const { root, controller } = await setup();
  await openPage(root, "contact");
  root.querySelector<HTMLInputElement>("#vault-value-phone")!.value = "0999";
  root.querySelector<HTMLInputElement>("#vault-hint")!.value = "Typed hint";
  controller.keep();
  root.innerHTML = vaultHTML(controller.view());
  expect(root.querySelector<HTMLInputElement>("#vault-value-phone")!.value).toBe("0999");
  expect(root.querySelector<HTMLInputElement>("#vault-hint")!.value).toBe("Typed hint");
  controller.leave();
  click(document, '.vault-unsaved [data-dlg="discard"]');
  expect(controller.view().draft).toBeNull();
});

it("the rows of an import stand on the line of the words above them in the two-line form of a list, their wash reaching past it", () => {
  const css = readFileSync("src/main/vault.css", "utf8");
  expect(css).toContain(".vault-preview { margin-inline: calc(-1 * var(--sp-2)); }");
  expect(css).toContain(".vault-preview .room-row { padding: var(--sp-3) var(--sp-2); }");
  expect(css).toContain(".vault-preview .room-row-name strong { line-height: 20px; }");
  expect(readFileSync("src/main/automations.css", "utf8")).not.toMatch(/room-row\[aria-pressed="true"\] \{ background/);
});

it("a field with its label above it says nothing inside it, and is still named by the label", async () => {
  const { root, controller } = await setup();
  await openPage(root, "contact");
  const fields = [...root.querySelectorAll<HTMLInputElement>("#vault-label, #vault-hint")];
  expect(controller.view().kind).toBe("contact");
  expect(fields.map(input => [input.placeholder, input.getAttribute("aria-label") === input.closest(".vault-secret")?.querySelector(".vault-field-label")?.textContent]))
    .toEqual([["", true], ["", true]]);
});

it.each([["save", "login", "password"], ["save", "composio", "value"], ["remove", "card", "number"]])(
  "after %s the value of the %s entry stays in its field until the page itself goes", async (action, id, name) => {
  const { root, controller } = await setup();
  api.connectorsStatus.mockResolvedValue({ connectors: [], composio_configured: true, google_configured: false });
  await controller.load();
  const entry = id === "composio" ? controller.view().entries.find(each => each.system === "composio")!.id : id;
  await openPage(root, entry);
  const field = () => root.querySelector<HTMLInputElement>(`#vault-value-${name}`);
  field()!.value = "changed-secret";
  let list!: (value: unknown) => void;
  api.core.mockImplementation((method: string, params?: { id?: string }) => method === "vault.list" ? new Promise(resolve => { list = resolve; }) : reply(method, params));
  click(root, `[data-vault="${action}"]`);
  if (action === "remove") document.querySelector<HTMLElement>('.mb-delete [data-dlg="delete"]')!.click();
  await vi.waitFor(() => expect(list).toBeTypeOf("function"));
  expect([field()!.value, field()!.disabled]).toEqual(["changed-secret", true]);
  list({ entries });
  await vi.waitFor(() => expect(root.querySelector(".vault-form")).toBeNull());
  expect(root.innerHTML).not.toContain("changed-secret");
});

it("locks the entry while saving and restores the draft on failure", async () => {
  const { root, controller } = await setup();
  await openPage(root, "contact");
  root.querySelector<HTMLInputElement>("#vault-label")!.value = "Renamed";
  root.querySelector<HTMLInputElement>("#vault-value-phone")!.value = "1234";
  const phone = root.querySelector<HTMLInputElement>("#vault-value-phone")!;
  phone.focus(); phone.setSelectionRange(1, 3, "backward");
  let fail!: () => void;
  api.core.mockReturnValueOnce(new Promise((_, reject) => { fail = () => reject(new Error("unavailable")); }));
  click(root, '[data-vault="save"]');
  const controls = () => [...root.querySelectorAll<HTMLInputElement | HTMLButtonElement>(".vault-page input, .vault-page button")];
  expect(controls().length).toBeGreaterThan(4);
  expect(controls().every(control => control.disabled)).toBe(true);
  controller.leave();
  expect(document.querySelector(".vault-unsaved")).toBeNull();
  await controller.load();
  expect(controls().every(control => control.disabled)).toBe(true);
  click(root, '[data-vault="save"]');
  expect(api.core.mock.calls.filter(([name]) => name === "vault.update")).toHaveLength(1);
  fail();
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')).not.toBeNull());
  expect(controls().every(control => !control.disabled)).toBe(true);
  expect(root.querySelector<HTMLInputElement>("#vault-label")!.value).toBe("Renamed");
  const again = root.querySelector<HTMLInputElement>("#vault-value-phone")!;
  expect(again.value).toBe("1234");
  expect(document.activeElement).toBe(again);
  expect([again.selectionStart, again.selectionEnd, again.selectionDirection]).toEqual([1, 3, "backward"]);
  expect(controller.dirty()).toBe(true);
});

it("a failed vault read says so on one quiet card with Retry, and Retry brings the filters and the list", async () => {
  api.connectorsStatus.mockResolvedValue({ connectors: [] });
  api.core.mockRejectedValueOnce(new Error("unavailable")).mockImplementation(reply);
  const root = document.createElement("div");
  document.body.append(root);
  const controller = createVault(root, () => { root.innerHTML = vaultHTML(controller.view()); });
  await controller.load();
  const card = root.querySelector('[role="alert"]')!;
  expect(card.textContent).toContain(t("vault.loadFailed"));
  expect(card.textContent).not.toContain(t("vault.error"));
  expect(card.className).toBe("empty-card vault-failed");
  expect(card.querySelector('[data-vault="retry"]')).not.toBeNull();
  expect(root.querySelectorAll(".empty-card")).toHaveLength(1);
  expect(root.querySelector('[data-vault="filter"]')).toBeNull();
  expect(root.textContent).not.toContain(t("vault.busy"));
  click(root, '[data-vault="retry"]');
  expect(root.textContent).toContain(t("vault.busy"));
  await vi.waitFor(() => expect(root.querySelectorAll(".vault-row")).toHaveLength(3));
  expect(root.querySelector('[role="alert"], [data-vault="retry"]')).toBeNull();
});

it("Retry keeps the keyboard's place: on Retry after another failed read, on Import after one that worked, and nowhere after a mouse press", async () => {
  api.connectorsStatus.mockResolvedValue({ connectors: [] });
  api.core.mockRejectedValueOnce(new Error("unavailable")).mockRejectedValueOnce(new Error("unavailable")).mockImplementation(reply);
  const root = document.createElement("div");
  document.body.append(root);
  const controller = createVault(root, () => { root.innerHTML = vaultHTML(controller.view()); });
  await controller.load();
  const press = (): void => { root.querySelector<HTMLElement>('[data-vault="retry"]')!.focus(); click(root, '[data-vault="retry"]'); };
  press();
  await vi.waitFor(() => expect(document.activeElement).toBe(root.querySelector('[data-vault="retry"]')));
  press();
  await vi.waitFor(() => expect(document.activeElement).toBe(root.querySelector('[data-vault="import"]')));
  api.core.mockRejectedValueOnce(new Error("unavailable")).mockImplementation(reply);
  await controller.load();
  click(root, '[data-vault="retry"]');
  await vi.waitFor(() => expect(root.querySelectorAll(".vault-row")).toHaveLength(3));
  expect(document.activeElement).toBe(document.body);
});

it("the filters stand from the first frame with room for counts they do not say yet, and are missing only after a failed first read", async () => {
  api.connectorsStatus.mockResolvedValue({ connectors: [] });
  api.core.mockImplementation(reply);
  const root = document.createElement("div");
  document.body.append(root);
  const controller = createVault(root, () => { root.innerHTML = vaultHTML(controller.view()); });
  root.innerHTML = vaultHTML(controller.view());
  const filters = (): string[][] => [...root.querySelectorAll('[data-vault="filter"]')].map(tab => [tab.getAttribute("data-kind")!, tab.querySelector(".n")!.textContent!.trim()]);
  expect(filters()).toEqual([["all", ""], ["login", ""], ["contact", ""], ["card", ""]]);
  await controller.load();
  expect(filters()).toEqual([["all", "3"], ["login", "1"], ["contact", "1"], ["card", "1"]]);
  expect(readFileSync("src/main/vault.css", "utf8")).not.toMatch(/\.tabs \.n[^}]*min-width/);
});

it("the room kept for a count not read yet is as wide as the count read last, one digit when none was", async () => {
  const twelve = Array.from({ length: 12 }, (_, id) => ({ id, kind: "login", label: `L${id}` }));
  api.connectorsStatus.mockResolvedValue({ connectors: [] });
  api.core.mockImplementation(async () => ({ entries: twelve }));
  await createVault(document.createElement("div"), () => {}).load();
  const root = document.createElement("div");
  root.innerHTML = vaultHTML(createVault(root, () => {}).view());
  expect([...root.querySelectorAll('[data-vault="filter"] .n')].map(n => n.textContent)).toEqual(["\u2007\u2007", "\u2007\u2007", "\u2007", "\u2007"]);
});

it("preview and import lock every vault control immediately and return focus after failure", async () => {
  const { root } = await setup();
  const button = (name: string) => root.querySelector<HTMLButtonElement>(`[data-vault="${name}"]`)!;
  const locked = () => expect(root.querySelector(".vault button:not(:disabled), .vault input:not(:disabled)")).toBeNull();
  api.core.mockResolvedValueOnce({ token: "preview", entries: [{ id: 0, label: "Example", origin: "" }], rejected: 0 });
  const file = root.querySelector<HTMLInputElement>("#vault-file")!;
  button("import").focus();
  Object.defineProperty(file, "files", { value: [new File(["csv"], "import.csv")] });
  file.dispatchEvent(new Event("change", { bubbles: true }));
  locked();
  await vi.waitFor(() => expect(button("confirm")).toBeTruthy());
  expect(document.activeElement).toBe(button("import"));
  button("confirm").focus();
  api.core.mockRejectedValueOnce(new Error("unavailable"));
  button("confirm").click();
  locked();
  expect(button("pick").getAttribute("aria-pressed")).toBe("true");
  await vi.waitFor(() => expect(button("confirm").disabled).toBe(false));
  expect(document.activeElement).toBe(button("confirm"));
  expect(button("pick").disabled).toBe(false);
  expect(button("cancel").disabled).toBe(false);
});

it("a removal disables Back and Delete and returns to the failed action with the draft", async () => {
  const { root } = await setup();
  await openPage(root, "contact");
  root.querySelector<HTMLInputElement>("#vault-label")!.value = "Draft";
  const remove = () => root.querySelector<HTMLButtonElement>('[data-vault="remove"]')!;
  remove().focus();
  remove().click();
  let fail!: () => void;
  api.core.mockReturnValueOnce(new Promise((_, reject) => { fail = () => reject(new Error("unavailable")); }));
  click(document, '.mb-delete [data-dlg="delete"]');
  await vi.waitFor(() => expect(remove().disabled).toBe(true));
  expect(root.querySelector(".vault button:not(:disabled), .vault input:not(:disabled)")).toBeNull();
  fail();
  await vi.waitFor(() => expect(remove().disabled).toBe(false));
  expect(document.activeElement).toBe(remove());
  expect(root.querySelector<HTMLInputElement>("#vault-label")!.value).toBe("Draft");
});

it("the pressed button shows the work in its own place and no line is put above the page", async () => {
  const { root } = await setup();
  await openPage(root, "login");
  let done!: () => void;
  api.core.mockImplementation(method => method === "vault.update" ? new Promise(resolve => { done = () => resolve({}); }) : reply(method));
  root.querySelector<HTMLInputElement>("#vault-label")!.value = "Renamed";
  const before = [...root.querySelector(".vault-page")!.children].map(node => node.className);
  click(root, '[data-vault="save"]');
  const save = root.querySelector<HTMLButtonElement>('[data-vault="save"]')!;
  expect([save.getAttribute("aria-busy"), save.disabled, save.textContent]).toEqual(["true", true, t("vault.save")]);
  expect(save.querySelector(":scope > .spin[aria-hidden]")).not.toBeNull();
  expect(root.querySelector('[data-vault="remove"]')!.hasAttribute("aria-busy")).toBe(false);
  const said = root.querySelector('[role="status"]')!;
  expect([said.className, said.textContent]).toEqual(["vault-said", t("vault.busy")]);
  expect([...root.querySelector(".vault-page")!.children].filter(node => node !== said).map(node => node.className)).toEqual(before);
  const css = readFileSync("src/main/vault.css", "utf8").replace(/\r\n/g, "\n");
  expect(css).toMatch(/^\.vault-said \{ position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset\(50%\);/m);
  expect(css).toContain('.vault .btn[aria-busy="true"] { position: relative; color: transparent; }\n.vault .btn[aria-busy="true"] > .spin { position: absolute; inset: 0; margin: auto; }');
  done();
  await vi.waitFor(() => expect(root.querySelector(".vault-page")).toBeNull());
});

it("a refused save says why on the form's column, the way a refused field does", async () => {
  const { root } = await setup();
  await openPage(root, "login");
  api.core.mockImplementation(method => method === "vault.update" ? Promise.reject(new Error("no")) : reply(method));
  root.querySelector<HTMLInputElement>("#vault-label")!.value = "Renamed";
  click(root, '[data-vault="save"]');
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')).not.toBeNull());
  const alert = root.querySelector('[role="alert"]')!;
  expect([alert.className, alert.parentElement!.className]).toEqual(["note", "vault-form"]);
  expect(alert.querySelector(".st.err > .dot.err")).not.toBeNull();
  expect(alert.nextElementSibling?.matches(".vault-actions")).toBe(true);
  expect(readFileSync("src/main/vault.css", "utf8").replace(/\r\n/g, "\n")).toContain(".vault .note > .st { align-items: baseline; white-space: normal; }");
});

const LOAD_FAILED = ["en", "zh-TW", "zh-CN", "ja", "ko", "de", "fr", "es", "pt-BR", "it", "ru", "id", "vi", "th", "tr"] as const;

it("an entry whose values cannot be read says so in the read's own words, in every language", async () => {
  api.connectorsStatus.mockResolvedValue({ connectors: [] });
  api.core.mockImplementation(reply);
  const root = document.createElement("div");
  document.body.append(root);
  const controller = createVault(root, () => { root.innerHTML = vaultHTML(controller.view()); });
  await controller.load();
  api.core.mockRejectedValueOnce(new Error("unavailable"));
  click(root, '[data-vault="edit"]');
  await vi.waitFor(() => expect(root.querySelector(".vault-unread")).not.toBeNull());
  expect(root.querySelector(".vault-unread")!.textContent).toContain(t("vault.loadFailed"));
  const said = new Set<string>();
  for (const locale of LOAD_FAILED) { setLocale(locale); said.add(t("vault.loadFailed")); }
  setLocale("zh-TW");
  expect([said.size, t("vault.loadFailed")]).toEqual([LOAD_FAILED.length, "讀不到保管箱。"]);
});
