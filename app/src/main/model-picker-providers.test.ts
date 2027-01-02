// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { startComposition } from "./test-support/composition";
import { afterEach, expect, test, vi } from "vitest";
import { chooserPrice, chooserSources, mountModelPicker, priceText, type ModelPicker } from "./model-picker";
import type { CatalogModel, ModelCatalog, ModelProvider } from "./types";
import { t } from "./i18n";
const model = (id: string, provider_id = "openrouter", provider = "OpenAI"): CatalogModel => ({
  id, provider_id, provider_name: provider_id === "openrouter" ? "OpenRouter" : provider_id, name: id, provider,
  input_per_mtok: null, output_per_mtok: null, per_minute: null, free: false, variable_price: false,
  context_length: 128000, created_at_ms: null, capabilities: {}, roles: { answer: { usable: true, reason: null } },
});
const catalog = (llm: CatalogModel[]): ModelCatalog => ({ llm, stt: [], source: "live", fetched_at_ms: null, replaced: [] });
let picker: ModelPicker;
afterEach(() => { picker?.close(); document.body.innerHTML = ""; localStorage.clear(); });
function mount(models: CatalogModel[], providers?: ModelProvider[]) {
  const slot = document.createElement("div"); document.body.append(slot);
  picker = mountModelPicker(slot, { role: "answer", current: models[0]?.id ?? "", catalog: catalog(models), providers, label: "Answer", onChoose: vi.fn(), onFavorite: vi.fn() });
  picker.open(); return picker;
}
test("without active filters the toolbar starts at thirteen models and a maker dropdown needs three makers", () => {
  mount(Array.from({ length: 12 }, (_, i) => model(`openai/m${i}`)));
  expect(document.querySelector(".mc-tools")).toBeNull();
  picker.update({ catalog: catalog(Array.from({ length: 13 }, (_, i) => model(`openai/m${i}`))) });
  expect(document.querySelector(".mc-search")).not.toBeNull(); expect(document.querySelector("[data-sort]")).not.toBeNull();
  expect(document.querySelector("[data-maker]")).toBeNull();
  picker.update({ catalog: catalog([...Array.from({ length: 12 }, (_, i) => model(`openai/m${i}`)), model("anthropic/sonnet", "openrouter", "Anthropic")]) });
  expect(document.querySelector("[data-maker]")).toBeNull();
  picker.update({ catalog: catalog([...Array.from({ length: 11 }, (_, i) => model(`openai/m${i}`)), model("anthropic/sonnet", "openrouter", "Anthropic"), model("other/third", "openrouter", "Third")]) });
  expect(document.querySelector("[data-maker]")).not.toBeNull();
  const search = document.querySelector<HTMLInputElement>(".mc-search")!;
  search.value = "sonnet"; search.dispatchEvent(new Event("input", { bubbles: true }));
  expect(document.querySelectorAll(".mc-row")).toHaveLength(1);
  search.value = "zzzz"; search.dispatchEvent(new Event("input", { bubbles: true }));
  expect([...document.querySelectorAll(".mc-list > *")].map((node) => [node.className, node.textContent])).toEqual([["empty-card", "沒有符合的項目"]]);
});
test("enabled empty providers remain in the proper group and disabled providers disappear", () => {
  const provider: ModelProvider = { id: "local", name: "Ollama", kind: "ollama", base_url: "http://localhost:11434", enabled: true, has_key: false, models: 0, status: "unknown" };
  const sources = chooserSources({ role: "cleanup", catalog: catalog([]), providers: [provider, { ...provider, id: "off", enabled: false }], label: "Cleanup", current: "" });
  expect(sources.map((s) => [s.id, s.group])).toEqual([["local", "local"]]);
  mount([], [provider]); document.querySelector<HTMLButtonElement>('[data-source="local"]')!.click();
  expect(document.querySelectorAll(".mc-row")).toHaveLength(0); expect(document.querySelector(".mc-list > .empty-card")).not.toBeNull();
});
test("price fallback requires exact maker plus model identity, otherwise it is blank", () => {
  const direct = model("gpt-5", "p3"), router = { ...model("openai/gpt-5"), input_per_mtok: 1.25, output_per_mtok: 10 };
  expect(chooserPrice(direct, [router], "answer")).toBe("US$1.25 / US$10");
  expect(chooserPrice({ ...direct, id: "gpt-5-mini" }, [router], "answer")).toBe("");
  expect(chooserPrice({ ...direct, provider: "Other" }, [router], "answer")).toBe("");
  expect(chooserPrice(direct, [], "answer")).toBe("");
});
test("a model on the owner's plan never borrows a router's price", () => {
  const router = { ...model("openai/gpt-5"), input_per_mtok: 1.25, output_per_mtok: 10 };
  expect(chooserPrice(model("@chatgpt:gpt-5", "chatgpt"), [router], "answer")).toBe("");
  expect(chooserPrice(model("cli:codex:gpt-5", "cli:codex"), [router], "answer")).toBe("");
});
test("API rows show maker logos and escaped names; a saved recent model leads without duplication", () => {
  localStorage.setItem("raphael.chooser.recent.answer", JSON.stringify(["openai/recent"]));
  mount([model("openai/other"), { ...model("openai/recent"), name: "<img src=x>" }]);
  const rows = [...document.querySelectorAll<HTMLElement>(".mc-row")];
  expect(rows.map((row) => row.dataset.model)).toEqual(["openai/recent", "openai/other"]);
  expect(rows[0].querySelector("img[src=x]")).toBeNull(); expect(rows[0].textContent).toContain("<img src=x>");
  expect(rows[0].querySelector(".mono")).not.toBeNull();
});
test("Codex's drawing model wears OpenAI's mark as the source, its head and its row, never the plug or the robot", async () => {
  const { providerMark } = await import("./provider-marks");
  const codex: CatalogModel = { ...model("@codex:gpt-image-2", "codex", "Codex"), provider_name: "Codex", name: "Codex (subscription)", roles: {}, billing_source: "subscription" };
  const router: CatalogModel = { ...model("openai/gpt-image-1"), name: "GPT Image" };
  const slot = document.createElement("div"); document.body.append(slot);
  picker = mountModelPicker(slot, { role: "image", current: "", catalog: { ...catalog([]), image: [router, codex] }, label: "Image", onChoose: vi.fn() });
  picker.open();
  document.querySelector<HTMLButtonElement>('[data-source="codex"]')!.click();
  const openai = providerMark("openai", true);
  expect(openai).not.toBe("");
  const source = document.querySelector('[data-source="codex"] > :first-child')!;
  const head = document.querySelector(".mc-pane-head > :first-child")!;
  const row = document.querySelector('.mc-row[data-model="@codex:gpt-image-2"] > :nth-child(2)')!;
  for (const node of [source, head, row]) {
    expect(node.outerHTML).toBe(providerMark("openai"));
    expect(node.querySelector(".mono")).toBeNull();
    expect(node.innerHTML).not.toContain("lucide-plug");
  }
  expect(document.querySelector(".mc-pane-head h3")!.textContent).toBe("Codex");
  expect(document.querySelector('.mc-row[data-model="@codex:gpt-image-2"] strong')!.textContent).toBe("Codex 訂閱");
});
test("a subscription's drawing model stands under the subscriptions with no price per token", () => {
  const codex: CatalogModel = { ...model("@codex:gpt-image-2", "codex", "Codex"), provider_name: "Codex", name: "Codex (subscription)", roles: {}, billing_source: "subscription" };
  const router: CatalogModel = { ...model("openai/gpt-image-1"), name: "GPT Image" };
  const slot = document.createElement("div"); document.body.append(slot);
  picker = mountModelPicker(slot, { role: "image", current: "", catalog: { ...catalog([]), image: [router, codex] }, label: "Image", onChoose: vi.fn() });
  picker.open();
  const headings = [...document.querySelectorAll(".mc-source-list h3")].map((h) => h.textContent);
  expect(headings).toEqual(["訂閱", "API"]);
  expect(document.querySelector('.mc-source-list section:first-child [data-source="codex"]')).not.toBeNull();
  expect(document.querySelector('.mc-source-list section:last-child [data-source="openrouter"]')).not.toBeNull();
  document.querySelector<HTMLButtonElement>('[data-source="codex"]')!.click();
  expect(document.querySelector(".mc-pane-head p")!.textContent).toBe("使用你的訂閱額度，不另計費");
  const row = document.querySelector('.mc-row[data-model="@codex:gpt-image-2"]')!;
  expect(row.querySelector(".mc-price")).toBeNull();
  expect(row.textContent).not.toContain("價格未知");
  expect(document.querySelector(".mc-pane")!.textContent).not.toContain("每百萬 token");
  expect(priceText(codex, "image")).toBe("訂閱");
});
test("a signed-in ChatGPT account has one drawing note and no selectable drawing model", () => {
  const plan: CatalogModel = { ...model("@chatgpt:old-image", "chatgpt"), billing_source: "subscription" };
  const router = model("test/image-api");
  const slot = document.createElement("div"); document.body.append(slot);
  const chatgpt = { signed_in: true, plan_scope_granted: true };
  picker = mountModelPicker(slot, { role: "image", current: "", catalog: { ...catalog([]), image: [plan, router] }, label: "Image", chatgpt, onChoose: vi.fn() });
  picker.open();
  const sections = [...document.querySelectorAll(".mc-source-list section")];
  expect(sections.map((section) => section.querySelector("h3")!.textContent)).toEqual(["API"]);
  expect(sections[0].querySelectorAll(".mc-source-note")).toHaveLength(1);
  expect(sections[0].querySelector(".mc-source-note")!.textContent).toBe("ChatGPT 登入目前不支援畫圖，可用 Codex");
  expect(document.querySelector('[data-source="chatgpt"], [data-model="@chatgpt:old-image"]')).toBeNull();
  expect(document.querySelector('[data-model="test/image-api"]')).not.toBeNull();
  picker.update({ chatgpt: { ...chatgpt, signed_in: false } });
  expect(document.querySelector(".mc-source-note")).toBeNull();
});

test("ChatGPT is listed first among the API sources and is still billed by the plan", () => {
  const plan = (id: string): CatalogModel => ({ ...model(`@chatgpt:${id}`, "chatgpt"), billing_source: "subscription", name: id });
  const provider: ModelProvider = { id: "p1", name: "Anthropic", kind: "anthropic", base_url: "", enabled: true, has_key: true, models: 1, status: "ok" };
  const models = [model("@p1:zeta", "p1"), ...Array.from({ length: 13 }, (_, i) => plan(`m${String(12 - i).padStart(2, "0")}`))];
  const chatgpt = { signed_in: true, plan_scope_granted: true };
  const look = { role: "answer" as const, current: "", catalog: catalog(models), providers: [provider], chatgpt, label: "Answer" };
  expect(chooserSources(look).filter(source => source.group === "api").map(source => [source.id, source.plan])).toEqual([["chatgpt", true], ["p1", false]]);
  expect(chooserSources(look).filter(source => source.group === "subscriptions").map(source => source.id)).not.toContain("chatgpt");
  const slot = document.createElement("div"); document.body.append(slot);
  picker = mountModelPicker(slot, { ...look, onChoose: vi.fn() });
  picker.open();
  document.querySelector<HTMLButtonElement>('[data-source="chatgpt"]')!.click();
  expect(document.querySelector(".mc-pane-head p")!.textContent).toBe(t("chooser.subscriptionNote"));
  expect(document.querySelector(".mc-search")).not.toBeNull();
  expect(document.querySelector("[data-sort], .mc-price")).toBeNull();
  expect([...document.querySelectorAll<HTMLElement>(".mc-row")].map(row => row.dataset.model)).toEqual(Array.from({ length: 13 }, (_, i) => `@chatgpt:m${String(i).padStart(2, "0")}`));
});

test("every subscription tool has its maker's mark wherever it stands as a source", async () => {
  const { providerMark } = await import("./provider-marks");
  const { CLIS } = await import("./cli-brains");
  for (const cli of CLIS) {
    const wanted = providerMark(cli.mark, true);
    expect(wanted, cli.name).not.toBe("");
    for (const kind of [cli.id, cli.name.toLowerCase()]) expect(providerMark(kind, true), `${cli.name} as ${kind}`).toBe(wanted);
  }
});


test("a list scrolled under its head fades at the top as at the foot, and not before it is scrolled", async () => {
  mount(Array.from({ length: 13 }, (_, i) => model(`openai/m${i}`)));
  const list = document.querySelector<HTMLElement>(".mc-scroll")!;
  list.scrollTop = 40; list.dispatchEvent(new Event("scroll"));
  expect(list.hasAttribute("data-under")).toBe(true);
  list.scrollTop = 0; list.dispatchEvent(new Event("scroll"));
  expect(list.hasAttribute("data-under")).toBe(false);
  const css = (await import("node:fs")).readFileSync((await import("node:path")).join(import.meta.dirname, "model-picker.css"), "utf8");
  expect(css).toContain(".mb-dialog.model-chooser [data-under] { --ends: linear-gradient(to bottom, transparent, var(--text) var(--fade), var(--text) calc(100% - var(--fade)), transparent); }");
  expect(css).toContain("background: light-dark(color-mix(in srgb, var(--text) 22%, transparent), color-mix(in srgb, var(--text) 42%, transparent));");
});

test("the chosen model and a provider's description take a second line before they are shortened", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const clamp = "{ display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; white-space: normal; }";
  expect(readFileSync(join(import.meta.dirname, "model-picker.css"), "utf8")).toContain(`.mc-selection:not(:empty) ${clamp.replace("white-space: normal", "white-space: pre-line")}`);
  expect(readFileSync(join(import.meta.dirname, "providers.css"), "utf8")).toContain(`.pv-add .ds ${clamp}`);
});

test("activating a source, model or favorite keeps focus on the same choice after reordering and refresh", () => {
  const models = [model("a"), model("b"), model("c", "other")];
  mount(models);
  for (const selector of ['[data-source="other"]', '[data-source="openrouter"]', '[data-model="b"]', '[data-star="b"]']) {
    const button = document.querySelector<HTMLButtonElement>(selector)!;
    button.focus(); button.click();
    expect(document.activeElement).toBe(document.querySelector(selector));
    expect(document.activeElement?.matches('[aria-checked="true"],[aria-pressed="true"]')).toBe(true);
    picker.update({ catalog: catalog(models) });
    expect(document.activeElement).toBe(document.querySelector(selector));
  }
});

test("a press on a star keeps the star, its row and the sources as the same elements, also once the favorites come back", () => {
  const models = [model("a"), model("b"), model("c", "other")];
  mount(models);
  const find = () => [...['[data-star="b"]', '[data-model="b"]', '[data-source="openrouter"]', '[data-source="other"]'].map(each => document.querySelector(each)!),
    document.querySelector('[data-star="b"]')!.parentElement!];
  const before = find(), same = () => find().forEach((node, i) => expect(node).toBe(before[i]));
  for (const starred of ["true", "false"]) {
    (before[0] as HTMLButtonElement).click();
    expect(before[0]!.getAttribute("aria-pressed")).toBe(starred);
    same();
    picker.update({ favorites: starred === "true" ? ["b"] : [], catalog: catalog(models) });
    same();
  }
});

test("model search commits composition once and remains editable when a refresh removes matches", async () => {
  const models = [...Array.from({ length: 12 }, (_, i) => model(`a${i}`)), model("日本語")];
  mount(models);
  const field = document.querySelector<HTMLInputElement>(".mc-search")!;
  const end = startComposition(field, "日本");
  field.setSelectionRange(1, 2);
  picker.update({ catalog: catalog(models.slice(0, 12)) });
  expect(document.activeElement).toBe(field);
  expect(document.querySelectorAll(".mc-row")).toHaveLength(13);
  end(); await Promise.resolve();
  const kept = document.querySelector<HTMLInputElement>(".mc-search")!;
  expect(document.activeElement).toBe(kept);
  expect(kept).toBe(field);
  expect(document.querySelector(".mc-tools .mc-search")).toBe(field);
  expect(document.querySelector(".mc-scroll .mc-search")).toBeNull();
  expect([kept.value, kept.selectionStart, kept.selectionEnd]).toEqual(["日本", 1, 2]);
  expect(document.querySelectorAll(".mc-row")).toHaveLength(0);
  kept.value = ""; kept.dispatchEvent(new Event("input", { bubbles: true }));
  expect(document.querySelectorAll(".mc-row")).toHaveLength(12);
  expect(document.querySelector(".mc-tools")).toBeNull();
  expect(document.activeElement).toBe(document.querySelector('.mc-row[aria-checked="true"]'));
});

test("a selected maker stays visible and can be cleared when its last model disappears", () => {
  const models = Array.from({ length: 12 }, (_, i) => model(`a${i}`));
  mount([...models, model("b", "openrouter", "Other"), model("c", "openrouter", "Third")]);
  const click = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!.click();
  click("[data-maker]"); click('[data-value="Other"]');
  expect(document.querySelectorAll(".mc-row")).toHaveLength(1);
  picker.update({ catalog: catalog(models) });
  expect(document.querySelector(".mc-search")).not.toBeNull();
  expect(document.querySelector("[data-maker]")?.textContent).toContain("Other");
  expect(document.querySelectorAll(".mc-row")).toHaveLength(0);
  click("[data-maker]"); click('[data-value=""]');
  expect(document.querySelectorAll(".mc-row")).toHaveLength(12);
});

test("a very long provider name wraps in its row and stays inside a heading of bounded height", () => {
  const css = (file: string) => readFileSync(`src/main/${file}`, "utf8").replace(/\r\n/g, "\n");
  const bounded = "max-height: round(down, 50vh - var(--window-controls-height) - var(--sp-5), 1lh);";
  expect(css("providers.css")).toContain(`\n.pv-editor > .cs-dlg-head > h2 { ${bounded} overflow-y: auto; }\n`);
  expect(css("model-picker.css")).toContain(`\n.mc-pane-head h3 { ${bounded} margin: 0; overflow-x: hidden; overflow-y: auto; overflow-wrap: anywhere;`);
  expect(css("styles.css")).toContain("\n.slist > :is(.row-model, .svc-row:has(.mp-slot)) > .lbl { overflow-wrap: anywhere; }\n");
  expect(css("styles.css")).toContain("\n  .slist > :is(.row-model, .svc-row:has(.mp-slot)) { flex-direction: column; align-items: stretch; }\n");
  expect(css("services.css")).toContain("\n.svc-card > .row:not(:has(.mp-slot)) > .lbl { flex: 0 0 auto; min-width: 0; }\n");
});

test("refresh preserves the open sort and maker choice and returns focus to the current chip", () => {
  const models = Array.from({ length: 15 }, (_, i) => model("model-" + i, "openrouter", ["One", "Two", "Three"][i % 3]));
  mount(models);
  for (const [filter, value] of [["sort", "price"], ["maker", "Two"]]) {
    const chip = () => document.querySelector<HTMLButtonElement>(`[data-${filter}]`)!;
    const choice = () => document.querySelector<HTMLButtonElement>(`#app-popover [data-value="${value}"]`)!;
    chip().click();
    choice().focus();
    picker.update({ catalog: catalog([...models].reverse()) });
    expect(chip().getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(choice());
    const label = choice().querySelector(".mt")!.textContent;
    choice().click();
    expect(chip().querySelector("span")!.textContent).toBe(label);
    expect(document.activeElement).toBe(chip());
    expect(chip().getAttribute("aria-expanded")).toBe("false");
  }
  expect(document.querySelectorAll(".mc-row")).toHaveLength(5);
});

test("search text never adds a maker filter on refresh", () => {
  const models = Array.from({ length: 13 }, (_, i) => model("model-" + i));
  mount(models);
  const search = document.querySelector<HTMLInputElement>(".mc-search")!;
  search.value = "model-1";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  expect(document.querySelector("[data-maker]")).toBeNull();
  picker.update({ catalog: catalog(models) });
  expect(document.querySelector(".mc-tools")).toBeTruthy();
  expect(document.querySelector("[data-maker]")).toBeNull();
  expect(document.querySelectorAll(".mc-row")).toHaveLength(4);
});

test("a short catalog keeps one search field above the list through maker changes", () => {
  const models = Array.from({ length: 12 }, (_, i) => model("model-" + i, "openrouter", ["One", "Two", "Three"][i % 3]));
  mount(models);
  picker.close();
  picker.open("model");
  const search = document.querySelector<HTMLInputElement>(".mc-tools .mc-search")!;
  expect(search).not.toBeNull();
  const click = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!.click();
  click("[data-maker]"); click('[data-value="Two"]');
  search.focus(); search.setSelectionRange(1, 3);
  picker.update({ catalog: catalog(models) });
  expect(document.querySelectorAll(".mc-search")).toHaveLength(1);
  expect(document.querySelector(".mc-tools .mc-search")).toBe(search);
  expect(document.activeElement).toBe(search);
  expect([search.selectionStart, search.selectionEnd]).toEqual([1, 3]);
  search.value = ""; search.dispatchEvent(new Event("input", { bubbles: true }));
  expect(document.querySelector(".mc-tools .mc-search")).toBe(search);
  expect(document.querySelectorAll(".mc-row")).toHaveLength(4);
  click("[data-maker]"); click('[data-value=""]');
  expect(document.querySelector(".mc-tools")).toBeNull();
  expect(document.querySelectorAll(".mc-row")).toHaveLength(12);
});
test("a chooser whose page is drawn again is taken over by the new picker, the same dialog with what was typed and focused", () => {
  const stars = model("openai/star-me"), others = Array.from({ length: 13 }, (_, i) => model(`openai/m${i}`));
  const first = document.createElement("div"); document.body.append(first);
  const chooseOld = vi.fn(), chooseNew = vi.fn(), favoriteOld = vi.fn(), favoriteNew = vi.fn();
  const options = { role: "answer" as const, key: "answer", current: "openai/m0", catalog: catalog([...others, stars]), label: "Answer" };
  picker = mountModelPicker(first, { ...options, onChoose: chooseOld, onFavorite: favoriteOld }); picker.open();
  const dialog = document.querySelector<HTMLElement>(".model-chooser")!;
  const search = dialog.querySelector<HTMLInputElement>(".mc-search")!;
  search.value = "m"; search.dispatchEvent(new Event("input", { bubbles: true }));
  const list = dialog.querySelector<HTMLElement>(".mc-scroll")!;
  list.scrollTop = 40;
  const star = dialog.querySelector<HTMLButtonElement>('[data-star="openai/star-me"]')!;
  star.focus(); star.click();
  expect(favoriteOld).toHaveBeenCalledWith("openai/star-me", true);
  const removed: Node[] = [];
  const watch = new MutationObserver(records => records.forEach(record => removed.push(...record.removedNodes)));
  watch.observe(document.body, { childList: true });
  first.remove();
  const second = document.createElement("div"); document.body.append(second);
  picker = mountModelPicker(second, { ...options, favorites: ["openai/star-me"], onChoose: chooseNew, onFavorite: favoriteNew });
  removed.push(...watch.takeRecords().flatMap(record => [...record.removedNodes])); watch.disconnect();
  expect(removed.filter(node => (node as Element).classList?.contains("mb-scrim"))).toEqual([]);
  expect(document.querySelectorAll(".model-chooser")).toHaveLength(1);
  expect(document.querySelector(".model-chooser")).toBe(dialog);
  expect(dialog.querySelector('[data-star="openai/star-me"]')).toBe(star);
  expect(document.activeElement).toBe(star);
  expect(dialog.querySelector(".mc-search")).toBe(search);
  expect(search.value).toBe("m");
  expect(list.scrollTop).toBe(40);
  star.click();
  expect(favoriteNew).toHaveBeenCalledWith("openai/star-me", false);
  expect(favoriteOld).toHaveBeenCalledTimes(1);
  search.value = "m1"; search.dispatchEvent(new Event("input", { bubbles: true }));
  expect(dialog.querySelector('[data-model="openai/star-me"]')).toBeNull();
  dialog.querySelector<HTMLButtonElement>('[data-model="openai/m1"]')!.click();
  dialog.querySelector<HTMLButtonElement>('[data-dlg="use"]')!.click();
  expect(chooseNew).toHaveBeenCalledWith("openai/m1");
  expect(chooseOld).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(second.querySelector(".mp-trigger"));
});
test("an open filter menu stays with a chooser that is taken over and answers to the new picker", () => {
  const models = Array.from({ length: 13 }, (_, i) => model(`openai/m${i}`));
  const first = document.createElement("div"); document.body.append(first);
  const options = { role: "answer" as const, key: "answer", current: "openai/m0", catalog: catalog(models), label: "Answer", onChoose: vi.fn() };
  picker = mountModelPicker(first, options); picker.open();
  document.querySelector<HTMLButtonElement>(".model-chooser [data-sort]")!.click();
  expect(document.querySelector("#app-popover")).not.toBeNull();
  first.remove();
  const second = document.createElement("div"); document.body.append(second);
  picker = mountModelPicker(second, options);
  expect(document.querySelector("#app-popover")).not.toBeNull();
  [...document.querySelectorAll<HTMLButtonElement>('#app-popover [data-value="newest"]')][0]!.click();
  picker.update({});
  expect(document.querySelector(".model-chooser [data-sort]")!.textContent).toContain(t("picker.sortNewest"));
});
