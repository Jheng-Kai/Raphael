// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  integrationsTest: vi.fn(), integrationsAdd: vi.fn(), integrationsCatalog: vi.fn(), integrationsAudit: vi.fn(),
  toolsetsList: vi.fn(), connectorsStatus: vi.fn(), integrationsInventory: vi.fn(),
}));
vi.mock("./api", () => api);
import { connectionsHTML, createConnections } from "./connections";
import { t } from "./i18n";

const root = document.createElement("div");
const mount = () => {
  const control = createConnections({ root, visible: () => true, tryPrompt: vi.fn(), redraw() { root.innerHTML = connectionsHTML(control.view()); } });
  control.menuFor("conn-add")!.pick("custom");
  const input = (id: string, value: string) => {
    const field = root.querySelector<HTMLInputElement>(`#conn-${id}`)!;
    field.value = value;
    control.input(field);
  };
  const click = (action: string) => control.click(root.querySelector(`[data-conn="${action}"]`)!);
  input("name", " Notes ");
  input("command", " notes ");
  return { control, click, input };
};

beforeEach(() => {
  document.body.append(root);
  vi.resetAllMocks();
  api.integrationsTest.mockResolvedValue({ ok: true, tools: ["find"] });
  api.integrationsAdd.mockResolvedValue({ server: { id: "notes" } });
  api.integrationsCatalog.mockResolvedValue({ services: [] });
  api.integrationsAudit.mockResolvedValue({ entries: [] });
  api.integrationsInventory.mockResolvedValue({ state: "complete", count: 0, apps: [] });
  api.toolsetsList.mockResolvedValue({ groups: [] });
  api.connectorsStatus.mockResolvedValue({ connectors: [], composio_configured: false });
});
afterEach(() => { vi.restoreAllMocks(); root.replaceChildren(); root.remove(); });

it("Test and Save send identical command arguments and HTTP headers", async () => {
  for (const type of ["stdio", "http"]) {
    const { control, input, click } = mount();
    input("args", " --file  \n  \n two words ");
    if (type === "http") {
      control.menuFor("conn-type")!.pick("http");
      input("url", " https://example.com/mcp ");
    }
    input("pairs", "KEY=value=one ");
    click("test-draft");
    await vi.waitFor(() => expect(root.querySelector("[data-conn-report]")?.textContent).toContain("find"));
    const pairs = [{ name: "KEY", value: "value=one " }];
    const request = type === "stdio" ? { name: "Notes", transport: type, command: "notes", args: ["--file", "two words"], env: pairs }
      : { name: "Notes", transport: type, url: "https://example.com/mcp", headers: pairs };
    expect(api.integrationsTest.mock.lastCall).toStrictEqual([request]);
    click("connect");
    await vi.waitFor(() => expect(control.view().form).toBeNull());
    expect(api.integrationsAdd.mock.lastCall).toStrictEqual([request]);
  }
});

it("any edit or new test discards the result even if an old test finishes later", async () => {
  const { control, input, click } = mount();
  const report = () => root.querySelector("[data-conn-report]");
  for (const [id, value] of [["name", "New"], ["command", "other"], ["args", "-a"], ["pairs", "KEY=x"], ["type", "http"], ["url", "https://other.example.com"], ["pairs", "KEY=y"]] as const) {
    if (id === "url") input(id, "https://example.com");
    click("test-draft");
    await vi.waitFor(() => expect(report()?.textContent).toContain("find"));
    if (id === "type") control.menuFor("conn-type")!.pick(value);
    else input(id, value);
    expect(report()).toBeNull();
    expect(connectionsHTML(control.view())).not.toContain("data-conn-report");
  }
  api.integrationsTest.mockResolvedValueOnce({ ok: false, error: "timeout", tools: [] });
  click("test-draft");
  await vi.waitFor(() => expect(report()?.getAttribute("role")).toBe("alert"));
  let finish!: (value: unknown) => void;
  api.integrationsTest.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  click("test-draft");
  expect(report()).toBeNull();
  input("name", "Revised");
  input("name", "New");
  finish({ ok: true, tools: ["previous"] });
  await vi.waitFor(() => expect(control.view().form?.testing).toBe(false));
  expect(report()).toBeNull();
  input("pairs", "broken");
  click("test-draft");
  expect(root.querySelector(".cs-foot [role=alert]")?.textContent).toBe(t("mcp.badPair"));
  expect(api.integrationsAdd).not.toHaveBeenCalled();
});

it("testing keeps the scrolled form and reveals the answer without hiding the focused field", async () => {
  const { click } = mount();
  const body = root.querySelector<HTMLElement>(".cs-form-body")!;
  const field = root.querySelector<HTMLTextAreaElement>("#conn-pairs")!;
  const rect = (top: number, bottom: number) => new DOMRect(0, top, 100, bottom - top);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this === body ? rect(100, 320) : this === field ? rect(170, 280) : rect(331, 381);
  });
  body.scrollTop = 87.5;
  field.focus();
  field.value = "KEY=abc";
  field.setSelectionRange(4, 6);
  click("test-draft");
  expect(root.querySelector(".cs-form-body")).toBe(body);
  expect(body.scrollTop).toBe(87.5);
  expect(root.querySelector<HTMLButtonElement>('[data-conn="connect"]')!.disabled).toBe(true);
  await vi.waitFor(() => expect(root.querySelector("[data-conn-report]")).not.toBeNull());
  expect(body.scrollTop).toBe(148.5);
  expect(document.activeElement).toBe(field);
  expect([field.selectionStart, field.selectionEnd]).toEqual([4, 6]);
  expect(field.getBoundingClientRect().top - (body.scrollTop - 87.5)).toBeGreaterThanOrEqual(100);
});

it("a result can sit above the focused command when the stacked arguments would hide it", async () => {
  const { click } = mount();
  const field = root.querySelector<HTMLInputElement>("#conn-command")!;
  const row = field.closest(".two")!;
  const body = root.querySelector<HTMLElement>(".cs-form-body")!;
  body.scrollTop = 170;
  field.focus();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const before = row.previousElementSibling?.hasAttribute("data-conn-report");
    const offset = 170 - body.scrollTop + (before ? 60 : 0);
    if (this === body) return new DOMRect(0, 100, 200, 180);
    if (this === row) return new DOMRect(0, 90 + offset, 160, 240);
    if (this === field) return new DOMRect(0, 115 + offset, 160, 32);
    return new DOMRect(0, (before ? 30 : 350) + offset, 160, 40);
  });
  click("test-draft");
  await vi.waitFor(() => expect(root.querySelector("[data-conn-report]")).not.toBeNull());
  for (const item of [field, root.querySelector("[data-conn-report]")!]) {
    const box = item.getBoundingClientRect();
    expect(box.top).toBeGreaterThanOrEqual(100);
    expect(box.bottom).toBeLessThanOrEqual(280);
  }
  expect(document.activeElement).toBe(field);
});

it("Test regains keyboard focus only if the owner did not move to another field", async () => {
  const { click, control } = mount();
  const button = root.querySelector<HTMLButtonElement>('[data-conn="test-draft"]')!;
  const field = root.querySelector<HTMLInputElement>("#conn-name")!;
  for (const move of [false, true]) {
    button.focus();
    click("test-draft");
    const sink = document.createElement("button");
    root.append(sink);
    sink.focus();
    sink.remove();
    expect(document.activeElement).toBe(document.body);
    if (move) field.focus();
    await vi.waitFor(() => expect(control.view().form?.testing).toBe(false));
    expect(document.activeElement).toBe(move ? field : button);
  }
});
