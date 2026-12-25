// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ integrationsPreview: vi.fn(), integrationsDiscover: vi.fn(), integrationsImport: vi.fn() }));
vi.mock("./api", () => api);
import { openMcpImport } from "./mcp-import";
const flush = () => vi.waitFor(() => expect(document.querySelector("[data-mcp-candidate]")).not.toBeNull());
afterEach(() => { document.querySelector<HTMLButtonElement>('[data-dlg="close"]')?.click(); document.body.replaceChildren(); });
it("previews JSON metadata, imports checked ids and dismisses the shared dialog", async () => {
  api.integrationsPreview.mockResolvedValue({ candidates: [{ id: "opaque", name: "Notes", source: "JSON", transport: "stdio", command: "npx", args: ["notes"], env: ["TOKEN"], headers: [] }], rejected: 0 });
  api.integrationsImport.mockResolvedValue({ servers: [] });
  const changed = vi.fn(); openMcpImport(false, changed);
  const input = document.querySelector<HTMLTextAreaElement>("[data-mcp-json]")!;
  input.value = '{"mcpServers":{"Notes":{"command":"npx","env":{"TOKEN":"private-value"}}}}';
  document.querySelector<HTMLButtonElement>('[data-dlg="preview"]')!.click(); await flush();
  expect(document.querySelector("[data-mcp-preview]")!.textContent).not.toContain("private-value");
  const selected = document.querySelector<HTMLInputElement>("[data-mcp-candidate]")!;
  selected.checked = false; selected.dispatchEvent(new Event("change", { bubbles: true }));
  expect(document.querySelector<HTMLButtonElement>('[data-dlg="import"]')!.disabled).toBe(true);
  selected.checked = true; selected.dispatchEvent(new Event("change", { bubbles: true }));
  document.querySelector<HTMLButtonElement>('[data-dlg="import"]')!.click();
  await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());
  expect(api.integrationsImport).toHaveBeenCalledWith(["opaque"]);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
it("auto-discovers and shows an empty list with import disabled", async () => {
  api.integrationsDiscover.mockResolvedValue({ candidates: [], rejected: 2 });
  openMcpImport(true, vi.fn());
  await vi.waitFor(() => expect(api.integrationsDiscover).toHaveBeenCalled());
  await vi.waitFor(() => expect(document.querySelector("[data-mcp-preview]")!.textContent).toContain("2"));
  expect(document.querySelector<HTMLButtonElement>('[data-dlg="import"]')!.disabled).toBe(true);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

const candidate = (id: string) => ({ id, name: id, source: "JSON", transport: "stdio", command: "notes", args: [] });
const action = (name: string) => document.querySelector<HTMLButtonElement>(`[data-dlg="${name}"]`)!;

it("the first edit invalidates both a pending preview and a displayed choice", async () => {
  let answer!: (value: unknown) => void;
  api.integrationsPreview.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }))
    .mockResolvedValueOnce({ candidates: [candidate("new")] });
  api.integrationsImport.mockClear();
  openMcpImport(false, vi.fn());
  const field = document.querySelector<HTMLTextAreaElement>("[data-mcp-json]")!;
  const edit = (value: string) => { field.value = value; field.dispatchEvent(new Event("input", { bubbles: true })); };
  edit("one");
  action("preview").click();
  edit("two");
  expect(action("preview").disabled).toBe(false);
  expect(action("close").disabled).toBe(false);
  edit("one");
  answer({ candidates: [candidate("old")] });
  await vi.waitFor(() => expect(action("preview").disabled).toBe(false));
  expect(document.querySelector("[data-mcp-candidate]")).toBeNull();
  expect(action("import").disabled).toBe(true);
  action("preview").click();
  await flush();
  expect(action("import").disabled).toBe(false);
  edit("three");
  expect(document.querySelector("[data-mcp-candidate]")).toBeNull();
  expect(action("import").disabled).toBe(true);
  action("import").click();
  expect(api.integrationsImport).not.toHaveBeenCalled();
});

it("a failed import keeps the same checked and unchecked choices for retry", async () => {
  api.integrationsDiscover.mockResolvedValueOnce({ candidates: [candidate("one"), candidate("two")] });
  api.integrationsImport.mockReset().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce({ servers: [] });
  const changed = vi.fn();
  openMcpImport(true, changed);
  await flush();
  const first = document.querySelector<HTMLInputElement>("[data-mcp-candidate]")!;
  first.click();
  action("import").click();
  expect(first.disabled).toBe(true);
  await vi.waitFor(() => expect(document.querySelector('[data-mcp-preview] + [role="alert"]')).not.toBeNull());
  expect(first.disabled).toBe(false);
  expect(first.checked).toBe(false);
  expect(changed).not.toHaveBeenCalled();
  action("import").click();
  await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());
  expect(api.integrationsImport.mock.calls).toEqual([[["two"]], [["two"]]]);
});

it("an abandoned preview cannot unlock its successor or hold Close", async () => {
  let finish!: (value: unknown) => void;
  api.integrationsPreview.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockReturnValueOnce(new Promise(() => {}));
  openMcpImport(false, vi.fn());
  action("preview").click();
  document.querySelector("[data-mcp-json]")!.dispatchEvent(new Event("input"));
  action("preview").click();
  finish({ candidates: [candidate("old")] });
  await Promise.resolve();
  expect(action("preview").disabled).toBe(true);
  expect(document.querySelector("[data-mcp-candidate]")).toBeNull();
  action("close").click();
  expect(document.querySelector(".mcp-dialog")).toBeNull();
});

it("preview and write failures reveal an error until an edit and only a write locks Close", async () => {
  const reveal = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
  api.integrationsPreview.mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValueOnce({ candidates: Array.from({ length: 40 }, (_, i) => candidate(String(i))) });
  api.integrationsImport.mockRejectedValueOnce(new Error("unavailable"));
  openMcpImport(false, vi.fn());
  const alert = () => document.querySelector('[role="alert"] .st.err');
  action("preview").click();
  await vi.waitFor(() => expect(alert()).toBeTruthy());
  expect(reveal.mock.contexts[reveal.mock.contexts.length - 1]).toBe(alert()!.parentElement);
  document.querySelector("[data-mcp-json]")!.dispatchEvent(new Event("input"));
  expect(alert()).toBeNull();
  action("preview").click();
  await flush();
  action("import").click();
  expect(action("close").disabled).toBe(true);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await vi.waitFor(() => expect(alert()).toBeTruthy());
  expect(reveal.mock.contexts[reveal.mock.contexts.length - 1]).toBe(alert()!.parentElement);
  expect(action("close").disabled).toBe(false);
  document.querySelector<HTMLInputElement>("[data-mcp-candidate]")!.click();
  expect(alert()).toBeNull();
  reveal.mockRestore();
});
