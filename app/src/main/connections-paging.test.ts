// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as finder from "./store-finder";

const api = vi.hoisted(() => ({
  integrationsCatalog: vi.fn(), integrationsInventory: vi.fn(), toolsetsList: vi.fn(),
  connectorsStatus: vi.fn(), integrationsAudit: vi.fn(),
}));
vi.mock("./api", () => api);
import { connectionsHTML, createConnections } from "./connections";

const catalog = Array.from({ length: 53 }, (_, n) => ({
  id: `notes-${n}`, name: `Notes ${String(n).padStart(2, "0")}`, category: "docs", publisher: "Notes",
  server_id: null, summary: { en: "Notebook" }, about: { en: "" }, examples: { en: [] },
}));

beforeEach(() => {
  api.integrationsCatalog.mockImplementation(async () => ({ services: structuredClone(catalog) }));
  api.integrationsInventory.mockResolvedValue({ state: "complete", count: 0, apps: [] });
  api.connectorsStatus.mockResolvedValue({ connectors: [], composio_configured: false });
  api.toolsetsList.mockResolvedValue({ groups: [] });
  api.integrationsAudit.mockResolvedValue({ entries: [] });
});
afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });

async function mount() {
  const root = document.createElement("div");
  document.body.append(root);
  const redraw = vi.fn(() => { root.innerHTML = connectionsHTML(control.view()); });
  const control = createConnections({ root, visible: () => true, redraw, tryPrompt: vi.fn() });
  await control.load();
  const search = root.querySelector<HTMLInputElement>("#conn-search")!;
  search.value = "notes";
  control.input(search);
  const scroll = root.querySelector<HTMLElement>("[data-cs-scroll]")!;
  redraw.mockClear();
  return { root, control, redraw, scroll };
}

it("scrolling reuses ranked results and does no work after the final page", async () => {
  const match = vi.spyOn(finder, "storeMatches"), rank = vi.spyOn(finder, "storeNameRank");
  const { control, root, scroll } = await mount();
  expect(match).toHaveBeenCalled();
  expect(rank).toHaveBeenCalled();
  match.mockClear();
  rank.mockClear();
  const append = vi.spyOn(root.querySelector(".cs-grid")!, "insertAdjacentHTML");
  const height = vi.fn(() => 2000);
  Object.defineProperty(scroll, "scrollHeight", { get: height });
  control.scrolled(scroll);
  expect(append).not.toHaveBeenCalled();
  scroll.scrollTop = 1850;
  control.scrolled(scroll);
  control.scrolled(scroll);
  expect(root.querySelectorAll(".cs-card")).toHaveLength(53);
  expect(append).toHaveBeenCalledTimes(2);
  height.mockClear();
  for (let i = 0; i < 10; i++) control.scrolled(scroll);
  expect(height).not.toHaveBeenCalled();
  expect(match).not.toHaveBeenCalled();
  expect(rank).not.toHaveBeenCalled();
  expect(append).toHaveBeenCalledTimes(2);
});

it("unchanged reads after search, paging and category changes never replace a pressed row", async () => {
  const { control, root, redraw, scroll } = await mount();
  const unchanged = async () => {
    const row = root.querySelector<HTMLElement>(".cs-card:last-child .cs-main")!;
    row.focus();
    await control.load();
    expect(redraw).not.toHaveBeenCalled();
    expect(root.querySelector(".cs-card:last-child .cs-main")).toBe(row);
    expect(document.activeElement).toBe(row);
  };
  await unchanged();
  control.scrolled(scroll);
  expect(root.querySelectorAll(".cs-card")).toHaveLength(48);
  await unchanged();
  control.click(root.querySelector('[data-conn="store-group"][data-id="documents"]')!);
  await unchanged();
  api.integrationsCatalog.mockResolvedValueOnce({ services: [{ ...catalog[0], name: "Changed" }, ...catalog.slice(1)] });
  await control.load();
  expect(redraw).toHaveBeenCalledOnce();
  expect(root.textContent).toContain("Changed");
});

it("preloaded apps and connected lists open at the top and Back restores each list", async () => {
  const root = document.createElement("div");
  root.className = "modal-body";
  document.body.append(root);
  api.toolsetsList.mockResolvedValue({ groups: [{
    id: "notes", name: "Notes", enabled: true, status: "ready", auth: "none",
    transport: "http", tools: [], args: [], env: [], headers: [], tool_count: 0,
  }] });
  let visible = false;
  const redraw = vi.fn(() => {
    const top = root.scrollTop;
    root.innerHTML = connectionsHTML(control.view());
    root.scrollTop = top;
    control.painted();
  });
  const control = createConnections({ root, visible: () => visible, redraw, tryPrompt: vi.fn() });
  await control.load();
  visible = true;
  redraw();
  await control.load();
  expect(redraw).toHaveBeenCalledOnce();
  const click = (action: string, index = 0) => control.click(root.querySelectorAll(`[data-conn="${action}"]`)[index]);
  for (const index of [0, 1]) {
    root.scrollTop = 170 + index;
    click("open-store", index);
    expect(root.querySelector(".cs-page")).toBeTruthy();
    expect(root.scrollTop).toBe(0);
    root.scrollTop = 59;
    click("back");
    expect(root.scrollTop).toBe(170 + index);
  }
  click("connected");
  expect(root.scrollTop).toBe(0);
  root.scrollTop = 94;
  click("open");
  expect(root.scrollTop).toBe(0);
  root.scrollTop = 20;
  click("back");
  expect(root.scrollTop).toBe(94);
  click("back");
  expect(root.scrollTop).toBe(171);
});
