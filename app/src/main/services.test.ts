// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { navInputs, pressLayer } from "./test-support/nav-layer-input";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { setLocale, t } from "./i18n";
import { registerDismissal } from "./dismissals";
import { clearLayerForward } from "./nav-history";

const api = vi.hoisted(() => ({
  servicesStatus: vi.fn(), servicesSetKey: vi.fn(), servicesClearKey: vi.fn(), keychainAskAgain: vi.fn(),
  speechModels: vi.fn(), speechVoices: vi.fn(), speechTest: vi.fn(),
}));
const dialogs = vi.hoisted(() => ({ confirmDelete: vi.fn() }));
vi.mock("./api", () => api);
vi.mock("./member-dialogs", async original => ({ ...(await original<typeof import("./member-dialogs")>()), confirmDelete: dialogs.confirmDelete }));
vi.mock("./ui", async (original) => ({ ...(await original<typeof import("./ui")>()), toaster: { info: vi.fn() } }));

import {
  CAPABILITIES,
  type Capability,
  type ServicesView,
  canTurnOn,
  createServices,
  emptyServicesView,
  isOn,
  isServiceUrl,
  keyInputId,
  onboardingAbilitiesHTML,
  serviceRows,
  servicesHTML,
  servicesPageOpen,
} from "./services";
import { bindTabPages } from "./pages/settings";
import type { BrainSettings, ServicesStatus, SpeechProvider } from "./types";
import { ico, row, toaster } from "./ui";
import { genericGlyph } from "./service-mark";

interface Over {
  search?: string;
  choice?: string;
  read?: string;
  braveKey?: boolean;
  jinaKey?: boolean;
  urlSet?: boolean;
  model?: string;
  sees?: boolean;
  enabled?: Partial<Record<Capability, boolean>>;
}

function status(over: Over = {}): ServicesStatus {
  const on = (kind: Capability, fallback = true): boolean => over.enabled?.[kind] ?? fallback;
  return {
    speech: { enabled: on("speech"), service: "edge", options: [
      { id: "edge", name: "Edge TTS", needs_key: false, has_key: false, key_optional: false,
        voices: [], default_voice: "", models: ["edge-tts"] },
    ] },
    search: {
      enabled: on("search"),
      service: over.search ?? "brave",
      choice: over.choice ?? over.search ?? "brave",
      options: [
        { id: "openrouter", needs_key: false, has_key: false, key_optional: false },
        { id: "brave", needs_key: true, has_key: over.braveKey ?? false, key_optional: false },
        { id: "tavily", needs_key: true, has_key: false, key_optional: false },
        { id: "exa", needs_key: true, has_key: false, key_optional: false },
        { id: "searxng", needs_key: false, has_key: false, key_optional: false, url_set: over.urlSet ?? false },
      ],
    },
    read: {
      enabled: on("read"),
      service: over.read ?? "jina",
      options: [
        { id: "builtin", needs_key: false, has_key: false, key_optional: false },
        { id: "jina", needs_key: false, has_key: over.jinaKey ?? false, key_optional: true },
        { id: "firecrawl", needs_key: true, has_key: false, key_optional: false },
        { id: "tavily", needs_key: true, has_key: false, key_optional: false },
      ],
    },
    pdf: {
      enabled: on("pdf"),
      service: "builtin",
      options: [
        { id: "builtin", needs_key: false, has_key: false, key_optional: false },
        { id: "openrouter", needs_key: false, has_key: false, key_optional: false },
      ],
    },
    vision: { enabled: on("vision"), model: over.model ?? "", resolved_model: over.model || "openai/gpt-6-luna", supports_images: over.sees ?? true },
  };
}

test("every service row has its brand mark or a meaningful local icon, never an initial", () => {
  const brands = ["openrouter", "brave", "tavily", "exa", "searxng", "jina", "firecrawl"];
  const seen = new Set<string>();
  for (const kind of ["search", "read", "pdf", "vision"] as const) {
    const host = document.createElement("div");
    host.innerHTML = pageOf(kind);
    for (const row of serviceRows(kind, status(), BRAIN)) {
      const picture = host.querySelector(`[data-service="${row.id}"] .ic`)!;
      expect(picture.querySelector("svg, img"), row.id).not.toBeNull();
      expect(picture.textContent, row.id).toBe("");
      if (brands.includes(row.id)) {
        expect(row.mark, row.id).toBe(row.id);
        seen.add(row.id);
      } else {
        const expected = ico(row.id === "builtin" ? "monitor" : ["same", "auto"].includes(row.id) ? "sparkle" : "bot");
        const drawn = document.createElement("template"); drawn.innerHTML = expected;
        expect(picture.querySelector("svg")?.innerHTML, row.id).toBe(drawn.content.querySelector("svg")!.innerHTML);
      }
    }
  }
  expect([...seen].sort()).toEqual(brands.sort());
});

test("every outside service, the voices too, wears its maker's logo, and only Raphael's own choices draw an icon of the app", () => {
  const voices: SpeechProvider[] = ["edge", "openai", "elevenlabs", "fish_audio", "gemini"];
  const all = status();
  all.speech = { ...all.speech!, options: voices.map((id) => ({ id, name: id, needs_key: false, has_key: false, key_optional: false, voices: [], default_voice: "", models: [] })) };
  const own = ["builtin", "same", "model", "auto"];
  let outside = 0;
  for (const { kind } of CAPABILITIES) {
    const host = document.createElement("div");
    host.innerHTML = pageOf(kind, null, { status: all });
    for (const row of serviceRows(kind, all, BRAIN)) {
      const picture = host.querySelector(`[data-service="${row.id}"] .ic`)!;
      if (own.includes(row.id)) {
        expect(picture.querySelector(".logo, .logo-generic"), row.id).toBeNull();
        continue;
      }
      outside += 1;
      expect(picture.querySelector(".logo"), `${kind} ${row.id}`).not.toBeNull();
      expect(picture.querySelector(".logo-generic"), `${kind} ${row.id}`).toBeNull();
      const page = document.createElement("div");
      page.innerHTML = pageOf(kind, row.id, { status: all });
      expect(page.querySelector(".page-bar-t > .ic .logo"), `${kind} ${row.id} page`).not.toBeNull();
    }
  }
  expect(outside).toBe(14);
});

const PICKER = '<span class="mp-slot" data-model-picker="vision"></span>';
const VISION_ROW = row("模型", '<span class="mp-from">OpenRouter</span>', PICKER, { cls: "svc-row" });
const BRAIN = { agent_model: "openai/gpt-6-luna", searxng_url: "https://searx.example" } as BrainSettings;
const view = (over: Partial<ServicesView> = {}): ServicesView => ({ ...emptyServicesView(), status: status(), ...over });
const draw = (over: Partial<ServicesView> = {}, brain: BrainSettings | null = BRAIN): string => servicesHTML(view(over), VISION_ROW, brain);
const pageOf = (kind: Capability, service: string | null = null, over: Partial<ServicesView> = {}, brain: BrainSettings | null = BRAIN): string =>
  draw({ open: { kind, service }, ...over }, brain);

const visible = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const buttons = (html: string): string[] => [...html.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]);
const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

test("a service added by a newer core gets the generic app mark instead of an initial", () => {
  const newer = status();
  newer.search.options.push({ id: "future-search", needs_key: false, has_key: false, key_optional: false });
  const host = document.createElement("div");
  host.innerHTML = pageOf("search", null, { status: newer });
  const picture = host.querySelector('[data-service="future-search"] .ic')!;
  expect(picture.textContent).toBe("");
  expect(picture.querySelector("path")?.getAttribute("d")).toBe(/d="([^"]+)"/.exec(genericGlyph())![1]);
  expect(picture.innerHTML).not.toContain(ico("plug"));
});

beforeEach(() => {
  document.body.innerHTML = "";
  for (const fn of Object.values(api)) fn.mockReset();
  dialogs.confirmDelete.mockReset().mockResolvedValue(true);
  vi.mocked(toaster.info).mockReset();
  clearLayerForward();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
});
afterEach(() => {
  setLocale("zh-TW");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the list", () => {
  const html = draw();
  const rows = (out: string): string[] => out.split('<div class="row row-open" data-svc="open"').slice(1);

  test("the Services section groups the five capabilities in a shared settings card", () => {
    expect(html).toContain(`<section class="sgroup" data-svc-section><h2>${t("services.title")}</h2><div class="slist">`);
    expect(rows(html)).toHaveLength(5);
    const names = [...html.matchAll(/<div class="t">(.*?)<\/div>/g)].map((m) => m[1]);
    expect(names).toEqual(CAPABILITIES.map(entry => entry.label()));
  });

  test("a capability row has a label and status on the left and a switch and chevron on the right", () => {
    const [search] = rows(html);
    expect(search).toContain(`<div class="lbl"><div class="t">${t("services.search")}</div><div class="d">${t("services.nowUsing", { p0: "Brave" })}</div></div>`);
    expect(search).toMatch(/<div class="ctl"><button[^>]+class="tg" role="switch" aria-checked="true"[^>]+data-k="svc-toggle:search"[^>]*>.*<\/button><button[^>]+class="btn icon row"[^>]+data-k="svc-open:search"><svg/);
    expect(search.match(/<button/g)).toHaveLength(2);
    expect(search).not.toContain("aria-haspopup");
  });

  test("says which service is in use for each; for images, the model that really reads them, never a raw brain id", () => {
    const now = [...html.matchAll(/<div class="d">(.*?)<\/div>/g)].map((m) => m[1]);
    expect(now).toEqual(["正在用 Brave", "正在用 Jina", "正在用 gpt-6-luna", "正在用內建", "正在用 Edge TTS"]);
    expect(draw({ status: status({ model: "anthropic/claude-haiku-5.5" }) })).toContain(`<div class="d">${t("services.nowUsing", { p0: "claude-haiku-5.5" })}</div>`);
    expect(draw({}, { ...BRAIN, agent_model: "cli:claude:opus" })).not.toContain("cli:");
  });

  test("names the model as people read it when the catalogue names it, and the search 「自動」 until the owner picks a service (R-COPY-04, R-DEFAULT-02)", () => {
    const names = (id: string): string => (id === "openai/gpt-6-sol" ? "GPT-6 Sol" : id);
    const sol = servicesHTML(view({ status: status({ model: "openai/gpt-6-sol" }) }), PICKER, BRAIN, names);
    expect(sol).toContain(`<div class="d">${t("services.nowUsing", { p0: "GPT-6 Sol" })}</div>`);
    expect(sol).not.toContain("gpt-6-sol");
    const automatic = servicesHTML(view({ status: status({ search: "exa-free", choice: "auto" }) }), PICKER, BRAIN);
    expect(automatic).toContain(`<div class="d">${t("services.nowUsing", { p0: "自動" })}</div>`);
    expect(automatic).not.toContain("exa-free");
  });

  test("is clean: no dropdown, no field, no text button, no helper paragraph, and no key or address anywhere", () => {
    const section = draw({}, { ...BRAIN, searxng_url: "https://searx.example/secret" });
    expect(section).not.toContain("<input");
    expect(section).not.toContain('class="sel');
    expect(section).not.toContain('class="btn"');
    expect(section).not.toMatch(/<p[ >]/);
    expect(section).not.toContain("secret");
    expect(section).not.toContain("data-model-picker");
    for (const tag of buttons(section)) expect(tag).toMatch(/class="(btn icon row|tg)"/);
    expect(section).not.toContain('role="dialog"');
  });

  test("the switches show what is on: the core's word, and the settings' where the window has them", () => {
    const states = (out: string): string[] => [...out.matchAll(/aria-checked="(true|false)"/g)].map((m) => m[1]);
    expect(states(html)).toEqual(["true", "true", "true", "true", "true"]);
    expect(states(draw({ status: status({ enabled: { search: false, pdf: false } }) }))).toEqual(["false", "true", "true", "false", "true"]);
    expect(states(draw({}, { ...BRAIN, web_read_enabled: false }))).toEqual(["true", "false", "true", "true", "true"]);
  });

  test("while the core has not said, the rows are there, from the settings, and the switches wait", () => {
    const loading = servicesHTML(emptyServicesView(), PICKER, { ...BRAIN, web_search_service: "tavily" });
    expect(loading).toContain(`<div class="d">${t("services.nowUsing", { p0: "Tavily" })}</div>`);
    expect(loading).toContain(`<div class="d">${t("services.readAbout")}</div>`);
    expect([...loading.matchAll(/class="tg"[^>]*>/g)].every((m) => m[0].includes(" disabled"))).toBe(true);
    expect(visible(servicesHTML({ ...emptyServicesView(), status: "failed" }, PICKER, null))).toContain("讀不到服務設定");
  });

  test("is named in the three languages", () => {
    setLocale("en");
    expect(draw()).toContain("<h2>Services</h2>");
    expect([...draw().matchAll(/<div class="t">(.*?)<\/div>/g)].map((m) => m[1])).toEqual(["Web search", "Read web pages", "Images", "PDFs", "Speech output"]);
    expect(draw()).toContain('aria-label="Turn on Web search"');
    setLocale("ja");
    expect(draw()).toContain("<h2>サービス</h2>");
    expect(draw()).toContain('aria-label="ウェブ検索をオンにする"');
  });

  test("never shows a key: whatever the status holds besides, no key is drawn", () => {
    const leaky = status({ braveKey: true }) as unknown as { search: { options: Record<string, unknown>[] } };
    leaky.search.options[1].key = "BSA-secret-key";
    const out = servicesHTML({ ...emptyServicesView(), status: leaky as unknown as ServicesStatus, open: { kind: "search", service: "brave" } }, PICKER, BRAIN);
    expect(out).not.toContain("BSA-secret-key");
  });
});

test("Settings offers no voice service and no Fish Audio", () => {
  expect(CAPABILITIES.map((entry) => entry.kind)).toEqual(["search", "read", "vision", "pdf", "speech"]);
  expect(CAPABILITIES.some((entry) => (entry.kind as string) === "voice")).toBe(false);
  const html = servicesHTML(view(), PICKER, BRAIN);
  expect(html).not.toMatch(/data-id="voice"|svc-open:voice|svc-toggle:voice/);
  expect(html).not.toMatch(/Fish ?Audio|語音服務|Speech service/i);
  const opened = servicesHTML(view({ open: { kind: "search", service: null } }), PICKER, BRAIN);
  expect(opened).not.toMatch(/fish|svc-voice-id|data-svc="try"/i);
  for (const { kind } of CAPABILITIES.filter(entry => entry.kind !== "speech")) {
    const list = servicesHTML(view({ open: { kind, service: null } }), PICKER, BRAIN);
    expect(list, kind).not.toMatch(/fish/i);
  }
});

describe("what a capability stands on", () => {
  test("a service is usable when it has what it needs: a key or SearXNG's address", () => {
    const search = (over: Over) => serviceRows("search", status(over), BRAIN);
    expect(search({}).map((r) => [r.id, r.usable])).toEqual([["auto", true], ["openrouter", true], ["brave", false], ["tavily", false], ["exa", false], ["searxng", false]]);
    expect(search({ braveKey: true, urlSet: true }).filter((r) => r.usable).map((r) => r.id)).toEqual(["auto", "openrouter", "brave", "searxng"]);
    expect(serviceRows("read", status(), BRAIN).find((r) => r.id === "jina")!.usable).toBe(true);
  });

  test("the vision has 「與回答模型相同」 and 「指定模型」, which is usable once a model is chosen and reads images", () => {
    expect(serviceRows("vision", status(), BRAIN).map((r) => [r.id, r.chosen, r.usable])).toEqual([["same", true, true], ["model", false, false]]);
    const chosen = serviceRows("vision", status({ model: "anthropic/claude-haiku-5.5" }), BRAIN);
    expect(chosen.map((r) => [r.id, r.chosen, r.usable])).toEqual([["same", false, true], ["model", true, true]]);
    expect(serviceRows("vision", status({ model: "x/blind", sees: false }), BRAIN)[1].usable).toBe(false);
  });

  test("the switch can turn on only what is usable", () => {
    expect(canTurnOn("search", status(), BRAIN)).toBe(false);
    expect(canTurnOn("search", status({ braveKey: true }), BRAIN)).toBe(true);
    expect(canTurnOn("pdf", status(), BRAIN)).toBe(true);
    expect(canTurnOn("search", null, BRAIN)).toBe(false);
  });

  test("on is the settings' word, else the core's, else the default (on)", () => {
    expect(isOn("search", null, null)).toBe(true);
    expect(isOn("pdf", status({ enabled: { pdf: false } }), null)).toBe(false);
    expect(isOn("pdf", status({ enabled: { pdf: false } }), { ...BRAIN, pdf_enabled: true })).toBe(true);
  });
});

describe("the page of a capability", () => {
  test("stands in the tab in place of the list: a page named by the capability, with no scrim and no dialog", () => {
    const html = pageOf("search");
    expect(html).toMatch(/^<section class="svc-page" id="svc-dialog" data-svc-page="search" data-page-forward="search" data-tab-page aria-labelledby="svc-dlg-title" tabindex="-1">/);
    expect(html).toContain('<h2 id="svc-dlg-title">搜尋網路</h2>');
    expect(html).not.toMatch(/cs-scrim|role="dialog"|aria-modal|data-trap|data-dialog/);
    expect(html).not.toContain("data-svc-section");
    expect(draw()).not.toContain("svc-page");
  });

  test("the tab knows a page is open, for any capability, and not otherwise", () => {
    expect(servicesPageOpen(view())).toBe(false);
    expect(servicesPageOpen(null)).toBe(false);
    for (const { kind } of CAPABILITIES) expect(servicesPageOpen(view({ open: { kind, service: null } })), kind).toBe(true);
    expect(servicesPageOpen(view({ open: { kind: "search", service: "brave" } }))).toBe(true);
  });

  test("has a back button, the name with no icon before it and a switch, and leaves the close to the dialog", () => {
    const d = pageOf("search");
    expect(d).toMatch(/<div class="svc-view"><header class="page-bar"><button type="button" class="btn icon back-button" aria-label="返回" title="返回"[^>]*data-svc="close"[^>]*data-k="svc-close"[^>]*data-page-back>/);
    expect(d).toMatch(/data-page-back>[\s\S]*?<\/button><div class="page-bar-t"><h2 id="svc-dlg-title">搜尋網路<\/h2><\/div><div class="page-bar-act">/);
    expect(d).not.toContain("svc-ic");
    expect(d).toMatch(/role="switch" aria-checked="true" aria-label="開啟搜尋網路" data-svc="toggle" data-id="search" data-k="svc-dlg-toggle"/);
    const at = (needle: string): number => d.indexOf(needle);
    expect(at('data-k="svc-close"')).toBeLessThan(at(`id="svc-dlg-title"`));
    expect(at(`id="svc-dlg-title"`)).toBeLessThan(at('data-k="svc-dlg-toggle"'));
    expect(d).not.toContain("close-button");
  });

  test("lists the services under 「已安裝」, each a mark, a name with its state, what choosing it means, a chevron; a check on the one in use only", () => {
    const d = pageOf("search");
    expect(d).toContain('<section class="sgroup" data-svc-providers><h2>已安裝</h2><div class="slist">');
    const rows = d.split('<button type="button" class="btn row row-open svc-srv"').slice(1);
    expect(rows.map((r) => /<span class="nm">([^<]*)/.exec(r)![1])).toEqual(["自動", "OpenRouter", "Brave", "Tavily", "Exa", "SearXNG"]);
    expect(rows.map((r) => /<span class="svc-tag">(.*?)<\/span>/.exec(r)?.[1])).toEqual([undefined, "共用金鑰", "需要金鑰", "需要金鑰", "需要金鑰", "需要網址"]);
    expect(rows.every((r) => /<span class="d">[^<]{8,}<\/span>/.test(r))).toBe(true);
    expect(rows[1]).toContain("不用另外申請");
    expect(rows[1]).toMatch(/^ data-svc="service" data-service="openrouter" data-k="svc-svc:openrouter">/);
    expect(rows[1]).toContain('class="mono md logo-mono"');
    expect(rows[3]).toContain('class="mono md logo-art"');
    expect(rows[4]).toContain('class="mono md logo-art"');
    expect(rows.every((r) => /<span class="chev" aria-hidden="true"><svg/.test(r))).toBe(true);
    expect(rows.map((r) => r.includes('role="img" aria-label="使用中"'))).toEqual([false, false, true, false, false, false]);
  });

  test("a note says 已設定 for a service that has its key, and 免金鑰 for Jina without one", () => {
    expect(pageOf("search", null, { status: status({ braveKey: true, urlSet: true }) })).toMatch(/Brave<\/span><span class="svc-tag">已設定<\/span>[\s\S]*SearXNG<\/span><span class="svc-tag">已設定</);
    const read = pageOf("read");
    expect(read).toMatch(/內建<\/span><span class="svc-tag">本機</);
    expect(read).toMatch(/Jina<\/span><span class="svc-tag">免金鑰</);
  });

  test("the pages, PDFs and images list their own services", () => {
    const names = (kind: Capability): string[] => [...pageOf(kind).matchAll(/class="btn row row-open svc-srv"[\s\S]*?<span class="nm">([^<]*)/g)].map((m) => m[1]);
    expect(names("read")).toEqual(["內建", "Jina", "Firecrawl", "Tavily"]);
    expect(names("pdf")).toEqual(["內建", "OpenRouter"]);
    expect(names("vision")).toEqual(["與回答模型相同", "指定模型"]);
    expect(pageOf("vision")).toMatch(/與回答模型相同<\/span><span class="svc-tag">gpt-6-luna<\/span>/);
  });

  test("every capability uses one shared Settings card of provider buttons", () => {
    for (const { kind } of CAPABILITIES) {
      const page = document.createElement("div");
      page.innerHTML = pageOf(kind);
      expect(page.querySelector(".cs-list, .cs-item"), kind).toBeNull();
      const card = page.querySelector("[data-svc-providers] > h2 + .slist")!;
      expect(card.children.length, kind).toBeGreaterThan(0);
      expect([...card.children].every(row => row.matches('button.row.row-open[data-svc="service"]')), kind).toBe(true);
      expect(page.querySelector('.page-bar-act [role="switch"]'), kind).not.toBeNull();
    }
  });

  test("is in the three languages", () => {
    setLocale("en");
    expect(pageOf("pdf")).toContain("<h2>Installed</h2>");
    expect(pageOf("pdf")).toContain("Built-in");
    setLocale("ja");
    expect(pageOf("pdf")).toContain("インストール済み");
    expect(pageOf("pdf")).toContain("内蔵");
  });

  test("while the core has not said, the page's place moves; a failure says so", () => {
    expect(pageOf("search", null, { status: "loading" })).toContain('<div class="page-loading" role="status" aria-label="讀取中…">');
    expect(visible(pageOf("search", null, { status: "failed" }))).toContain("讀不到服務設定");
  });

  test("a page is drawn with no way in of its own: it appears at once", () => {
    expect(pageOf("search", "brave")).toContain('<div class="svc-view">');
    expect(pageOf("search", null)).toContain('<div class="svc-view">');
    expect(readFileSync(join(__dirname, "services.css"), "utf8")).not.toMatch(/animation: svc-(?:in|out)|translateX/);
  });
});

describe("the page of one service", () => {
  test("has a back button to the list and the service's name after its mark, and leaves the close to the dialog", () => {
    const d = pageOf("search", "brave");
    expect(d).toMatch(/<header class="page-bar"><button type="button" class="btn icon back-button" aria-label="返回" title="返回"[^>]*data-svc="back"[^>]*data-k="svc-back"[^>]*data-page-back>/);
    expect(d).toMatch(/<div class="page-bar-t"><span class="ic">.*?<\/span><h2 id="svc-dlg-title">Brave<\/h2><\/div><\/header>/s);
    expect(d).not.toContain("已安裝");
    expect(d).not.toContain('data-svc="close"');
    expect(d).not.toContain("close-button");
  });

  const parsed = (html: string) => {
    const doc = document.createElement("div");
    doc.innerHTML = html;
    const cards = [...doc.querySelectorAll<HTMLElement>(".svc-card")].map(card => ({
      el: card,
      rows: [...card.children].map(child => ({ el: child as HTMLElement, label: child.querySelector(":scope > .lbl > .t")?.textContent ?? null })),
    }));
    return { doc, cards, primaries: [...doc.querySelectorAll(".btn.pri")] };
  };

  test("an unset required key has a password field and Save in its card row", () => {
    const { cards, doc } = parsed(pageOf("search", "brave"));
    expect(cards).toHaveLength(1);
    expect(cards[0]!.rows.map(row => row.label)).toEqual(["API 金鑰"]);
    const control = cards[0]!.rows[0]!.el.querySelector(":scope > .ctl")!;
    expect(control.querySelector(`input#${keyInputId("brave")}`)?.getAttribute("type")).toBe("password");
    expect(control.querySelector('button[data-svc="save"][data-service="brave"]')?.className).toBe("btn");
    expect(control.children).toHaveLength(2);
    expect(doc.querySelectorAll(".svc-line")).toHaveLength(0);
  });

  test("a stored key shows muted status, a replace icon and the red unplug icon", () => {
    const { cards, doc } = parsed(pageOf("search", "brave", { status: status({ braveKey: true }) }));
    const control = cards[0]!.rows[0]!.el.querySelector(":scope > .ctl")!;
    expect([...control.children].map(child => child.className)).toEqual(["val", "btn icon row", "btn icon danger row svc-remove"]);
    expect(control.querySelector(".val")?.textContent).toBe("已設定");
    expect(control.querySelector('[data-svc="replace"]')?.getAttribute("aria-label")).toBe("更換");
    const remove = control.querySelector('[data-svc="clear"][data-service="brave"]')!;
    const plug = document.createElement("div");
    plug.innerHTML = ico("unplug");
    expect(remove.innerHTML).toBe(plug.innerHTML);
    expect(remove.classList.contains("danger")).toBe(true);
    expect(remove.getAttribute("aria-label")).toBe("移除 Brave");
    expect(doc.querySelector(`#${keyInputId("brave")}`)).toBeNull();
    expect(control.querySelectorAll(".btn:not(.icon)")).toHaveLength(0);
    expect(doc.querySelector(".action-destructive")).toBeNull();
  });

  test("replacing a key opens its field, Save and Cancel in the row", () => {
    const { cards } = parsed(pageOf("search", "brave", { status: status({ braveKey: true }), replaceKey: "brave" }));
    const control = cards[0]!.rows[0]!.el.querySelector(":scope > .ctl")!;
    expect([...control.children].map(child => child.tagName + "." + child.className)).toEqual(["LABEL.field", "BUTTON.btn", "BUTTON.btn icon row"]);
    expect(control.querySelector('[data-svc="cancel-replace"]')).not.toBeNull();
  });

  test("Jina's key is optional: its row says so", () => {
    expect(parsed(pageOf("read", "jina")).cards[0]!.rows[0]!.label).toBe("API 金鑰（選填）");
    expect(pageOf("read", "jina", { status: status({ jinaKey: true }) })).toContain('data-svc="clear" data-service="jina"');
  });

  test("a service that takes no key has no card; SearXNG has its address in a row", () => {
    expect(parsed(pageOf("pdf", "openrouter")).cards).toHaveLength(0);
    const { cards } = parsed(pageOf("search", "searxng"));
    expect(cards).toHaveLength(1);
    expect(cards[0]!.rows.map(row => row.label)).toEqual(["SearXNG 網址"]);
    const searx = pageOf("search", "searxng");
    expect(searx).toContain('id="svc-url" type="text" value="https://searx.example"');
    expect(searx).toContain('data-svc="url" data-service="searxng"');
    expect(searx).not.toContain('type="password"');
  });

  test("every provider page is its cards in order, then the one primary use action at the foot", () => {
    for (const { kind } of CAPABILITIES) {
      for (const option of kind === "vision" ? [{ id: "same" }, { id: "model" }] : status()[kind]!.options) {
        const html = pageOf(kind, option.id);
        const { doc, cards, primaries } = parsed(html);
        const order = [...doc.querySelector(".svc-view")!.children].map(child =>
          child.matches(".slist.svc-card") ? "svc-card" : child.classList[0]);
        expect(order[0], `${kind}:${option.id}`).toBe("page-bar");
        const head = doc.querySelector(".page-bar")!;
        expect(head.querySelector(".back-button + .page-bar-t > .ic + #svc-dlg-title"), `${kind}:${option.id}`).not.toBeNull();
        expect(head.querySelector(".ic > .mono"), `${kind}:${option.id}`).not.toBeNull();
        expect(order[order.length - 1], `${kind}:${option.id}`).toBe("action-row");
        expect(order.filter(name => name === "svc-card"), `${kind}:${option.id}`).toHaveLength(cards.length);
        const firstCard = order.indexOf("svc-card");
        if (firstCard !== -1) expect(order.slice(firstCard, -1).every(name => name === "svc-card" || name === "svc-note"), `${kind}:${option.id}`).toBe(true);
        for (const card of cards) {
          expect(card.rows.length, `${kind}:${option.id}`).toBeGreaterThan(0);
          for (const row of card.rows) expect(row.el.className.includes("row") || row.el.matches(".svc-tested, .svc-note"), `${kind}:${option.id} ${row.el.className}`).toBe(true);
          for (const row of card.rows.filter(row => row.el.matches(".row"))) {
            expect([...row.el.children].map(child => child.className)).toEqual(["lbl", "ctl"]);
          }
        }
        expect(primaries.length, `${kind}:${option.id}`).toBeLessThanOrEqual(1);
        for (const primary of primaries) expect(primary.closest(".svc-acts"), `${kind}:${option.id}`).not.toBeNull();
        expect(doc.querySelectorAll(".svc-acts > *").length, `${kind}:${option.id}`).toBe(1);
      }
    }
  });

  test("Use is the only primary action and is disabled when the service is unavailable or busy", () => {
    const use = (html: string): string => /<button[^>]*data-svc="use"[^>]*>/.exec(html)![0];
    expect(use(pageOf("search", "brave"))).toContain(" disabled");
    expect(use(pageOf("search", "brave"))).toContain('class="btn pri"');
    expect(use(pageOf("search", "brave", { status: status({ braveKey: true, enabled: { search: false } }) }))).not.toContain(" disabled");
    expect(use(pageOf("search", "openrouter"))).not.toContain(" disabled");
    expect(use(pageOf("search", "openrouter", { busy: "switch" }))).toContain(" disabled");
  });

  test("the provider in use shows status in place of the footer button", () => {
    const d = pageOf("search", "brave", { status: status({ braveKey: true }) });
    const { doc } = parsed(d);
    expect(doc.querySelector(".svc-acts")!.textContent).toBe("使用中");
    expect(doc.querySelector(".svc-acts .svc-inuse")?.getAttribute("role")).toBe("status");
    expect(doc.querySelector('.svc-acts button, [data-svc="use"]')).toBeNull();
    expect(doc.querySelectorAll(".btn.pri")).toHaveLength(0);
  });

  test("an image page's note about the answer model starts on the explanation's edge", () => {
    const css = readFileSync(`${import.meta.dirname}/services.css`, "utf8").replace(/\r\n/g, "\n");
    expect(css).toContain(".svc-view > .missing-note { margin: 0; padding-inline: calc(var(--card-pad) + var(--hair)); }");
  });

  test("the image pages explain the shared answer model and put the dedicated model picker in a row", () => {
    const same = pageOf("vision", "same", { status: status({ model: "anthropic/claude-haiku-5.5" }) });
    expect(same).toMatch(/data-svc="use" data-service="same"[^>]*>使用這個模型</);
    expect(same).toContain('<p class="cs-desc svc-why">');
    expect(visible(pageOf("vision", "same"))).toContain("使用中");
    expect(pageOf("vision", "same")).not.toContain('data-svc="use"');
    expect(same).not.toContain("data-model-picker");
    const model = pageOf("vision", "model");
    expect(parsed(model).cards[0]!.rows.map(row => row.label)).toEqual(["模型"]);
    expect(model).toContain(`<div class="d"><span class="mp-from">OpenRouter</span></div></div><div class="ctl">${PICKER}</div></div></div>`);
    expect(model).not.toContain("<input");
    expect(model).toContain('<h2 id="svc-dlg-title">指定模型</h2>');
  });

  test("uses text buttons, icon buttons in rows and the shared header icon buttons", () => {
    for (const d of [pageOf("search", "brave"), pageOf("search", "searxng"), pageOf("search", "brave", { status: status({ braveKey: true }) })]) {
      for (const tag of buttons(d)) expect(tag).toMatch(/class="btn(?: icon(?: (?:back|close)-button|(?: danger)? row(?: svc-remove)?| field-eye)?| pri)?"/);
    }
  });
});

describe("what the section does", () => {
  function mount(settings: Partial<BrainSettings> = {}, changeSetting?: (key: keyof BrainSettings, value: string | boolean) => Promise<void>) {
    const host = document.createElement("div");
    document.body.append(host);
    const brain: BrainSettings = { ...BRAIN, ...settings };
    const change = vi.fn(async (key: keyof BrainSettings, value: string | boolean) => {
      if (changeSetting) await changeSetting(key, value);
      (brain as unknown as Record<string, unknown>)[key] = value;
    });
    const panel = createServices({
      root: host,
      visible: () => true,
      redraw: () => {
        host.innerHTML = servicesHTML(panel.view(), PICKER, brain);
        bindTabPages(host, key => panel.showNavView(key));
      },
      brain: () => brain,
      changeSetting: change,
    });
    host.addEventListener("click", (e) => panel.click(e.target as Element));
    host.addEventListener("keydown", (e) => panel.key(e));
    return { host, panel, brain, changeSetting: change };
  }
  const press = (host: HTMLElement, selector: string): void => host.querySelector<HTMLElement>(selector)!.click();
  const typed = (field: HTMLInputElement, value: string): void => {
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const dlg = (host: HTMLElement): HTMLElement | null => host.querySelector("#svc-dialog");
  const titleOf = (host: HTMLElement): string => host.querySelector("#svc-dlg-title")?.textContent ?? "";
  async function opened(kind: Capability, over: Over = {}, settings: Partial<BrainSettings> = {}) {
    api.servicesStatus.mockResolvedValue(status(over));
    const m = mount(settings);
    await m.panel.load();
    press(m.host, `[data-k="svc-open:${kind}"]`);
    return m;
  }

  test("reads the status and draws the list", async () => {
    api.servicesStatus.mockResolvedValue(status());
    const { host, panel } = mount();
    await panel.load();
    expect(host.querySelectorAll("[data-svc-section] .slist > .row")).toHaveLength(5);
    expect(dlg(host)).toBeNull();
  });

  test("the row opens its page, by its name or by its chevron or anywhere on it but the switch", async () => {
    for (const [target, kind, title] of [
      ['.row[data-id="read"] .t', "read", t("services.read")],
      ['[data-k="svc-open:pdf"]', "pdf", t("services.pdf")],
      ['.row[data-id="vision"] .d', "vision", t("services.vision")],
    ] as const) {
      api.servicesStatus.mockResolvedValue(status());
      const { host, panel } = mount();
      await panel.load();
      press(host, target);
      expect(titleOf(host), kind).toBe(title);
      expect(dlg(host)!.getAttribute("data-svc-page")).toBe(kind);
      expect(host.querySelector("[data-svc-section]")).toBeNull();
    }
  });

  test.each(navInputs)("%s retraces a service inside its page, and then the page, one level at a time", async input => {
    const { host } = await opened("search");
    press(host, '[data-k="svc-svc:brave"]');
    pressLayer(input);
    expect(host.querySelector(".svc-srv")).not.toBeNull();
    pressLayer(input, "forward");
    expect(titleOf(host)).toBe("Brave");
    pressLayer(input);
    expect(titleOf(host)).toBe("搜尋網路");
    pressLayer(input);
    expect(dlg(host)).toBeNull();
    expect(host.querySelectorAll("[data-svc-section] .slist > .row")).toHaveLength(5);
  });

  test("a step back is held while a field of the page is being edited", async () => {
    const { host } = await opened("search");
    press(host, '[data-k="svc-svc:brave"]');
    host.querySelector<HTMLInputElement>(`#${keyInputId("brave")}`)!.value = "typed-but-not-sent";
    pressLayer("mouse");
    expect(titleOf(host)).toBe("Brave");
    expect(document.activeElement).toBe(host.querySelector(`#${keyInputId("brave")}`));
  });

  test("a click on a service opens its page, the back chevron returns to the list with the focus on the service", async () => {
    const { host } = await opened("search");
    expect(host.querySelector(".svc-srv")).not.toBeNull();
    press(host, '[data-k="svc-svc:brave"]');
    expect(titleOf(host)).toBe("Brave");
    expect(host.querySelector(".svc-view")!.className).toBe("svc-view");
    expect(host.querySelector(".svc-srv")).toBeNull();
    press(host, '[data-k="svc-back"]');
    expect(titleOf(host)).toBe("搜尋網路");
    expect(host.querySelectorAll(".svc-srv")).toHaveLength(6);
    expect(document.activeElement).toBe(host.querySelector('[data-k="svc-svc:brave"]') ?? document.body);
  });

  test("the page of a service appears at once, on the way in and on the way back", async () => {
    api.servicesStatus.mockResolvedValue(status());
    const drawn: string[] = [];
    const host = document.createElement("div");
    document.body.append(host);
    const panel = createServices({
      root: host,
      visible: () => true,
      redraw: () => {
        drawn.push(servicesHTML(panel.view(), PICKER, BRAIN));
        host.innerHTML = drawn[drawn.length - 1]!;
      },
      brain: () => BRAIN,
      changeSetting: vi.fn(),
    });
    host.addEventListener("click", (e) => panel.click(e.target as Element));
    await panel.load();
    press(host, '[data-k="svc-open:search"]');
    press(host, '[data-k="svc-svc:brave"]');
    expect(drawn[drawn.length - 1]).toContain('<div class="svc-view">');
    press(host, '[data-k="svc-back"]');
    expect(drawn[drawn.length - 1]).toContain('<div class="svc-view">');
    expect(drawn.join("")).not.toContain("slide-");
  });

  test("the back button of the list closes the page at once and the focus goes back to the row", async () => {
    const { host } = await opened("search");
    press(host, '[data-svc="close"]');
    expect(dlg(host)).toBeNull();
    expect(document.activeElement).toBe(host.querySelector('[data-k="svc-open:search"]') ?? document.body);
  });

  test("Esc goes back from a service's page to the list, and from the list closes the page", async () => {
    const { host } = await opened("search");
    const esc = (): KeyboardEvent => {
      const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      host.querySelector("#svc-dialog")!.dispatchEvent(event);
      return event;
    };
    press(host, '[data-k="svc-svc:brave"]');
    expect(esc().defaultPrevented).toBe(true);
    expect(titleOf(host)).toBe("搜尋網路");
    expect(esc().defaultPrevented).toBe(true);
    expect(dlg(host)).toBeNull();
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    host.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  test("Esc keeps a page whose field is being edited", async () => {
    const { host } = await opened("search");
    press(host, '[data-k="svc-svc:brave"]');
    const field = host.querySelector<HTMLInputElement>(`#${keyInputId("brave")}`)!;
    field.value = "typed-but-not-sent";
    host.querySelector("#svc-dialog")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(titleOf(host)).toBe("Brave");
    expect(document.activeElement).toBe(field);
    press(host, '[data-svc="back"]');
    expect(titleOf(host)).toBe("Brave");
  });

  test("Esc inside a settings window that is not the top layer does nothing; as the top layer it goes back", async () => {
    api.servicesStatus.mockResolvedValue(status());
    const modal = document.createElement("div");
    modal.className = "modal";
    document.body.append(modal);
    const { host, panel } = mount();
    modal.append(host);
    await panel.load();
    press(host, '[data-k="svc-open:search"]');
    const esc = (): KeyboardEvent => {
      const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      host.querySelector("#svc-dialog")!.dispatchEvent(event);
      return event;
    };
    const above = document.createElement("div");
    document.body.append(above);
    const dropModal = registerDismissal(modal, () => {});
    const dropAbove = registerDismissal(above, () => {});
    expect(esc().defaultPrevented).toBe(false);
    expect(dlg(host)).not.toBeNull();
    dropAbove();
    expect(esc().defaultPrevented).toBe(true);
    expect(dlg(host)).toBeNull();
    dropModal();
  });

  test("a click inside the page, on no control, leaves it open: there is no dimmed part to close it", async () => {
    const { host } = await opened("search");
    host.querySelector<HTMLElement>("[data-svc-providers] > h2")!.click();
    expect(dlg(host)).not.toBeNull();
    expect(host.querySelector(".cs-scrim")).toBeNull();
  });

  test("it opens and closes with no movement of its own, even when movement is allowed: the way in is drawn once, the way out is at once", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    api.servicesStatus.mockResolvedValue(status());
    const drawn: string[] = [];
    const host = document.createElement("div");
    document.body.append(host);
    const panel = createServices({
      root: host, visible: () => true,
      redraw: () => { drawn.push(servicesHTML(panel.view(), PICKER, BRAIN)); host.innerHTML = drawn[drawn.length - 1]!; },
      brain: () => BRAIN, changeSetting: vi.fn(),
    });
    host.addEventListener("click", (e) => panel.click(e.target as Element));
    await panel.load();
    press(host, '[data-k="svc-open:search"]');
    expect(drawn.filter((html) => html.includes('data-svc-page="search"'))).toHaveLength(1);
    expect(drawn[drawn.length - 1]).toContain('<div class="svc-view">');
    press(host, '[data-svc="close"]');
    expect(dlg(host)).toBeNull();
    expect(host.querySelector(".leaving")).toBeNull();
    expect(drawn[drawn.length - 1]).not.toContain("slide-");
    expect(host.querySelectorAll("[data-svc-section] .slist > .row")).toHaveLength(5);
  });

  test("the switch turns a capability off and on again, sending the setting, and reads the status again", async () => {
    api.servicesStatus.mockResolvedValue(status({ read: "builtin" }));
    const { host, panel, changeSetting } = mount();
    await panel.load();
    press(host, '[data-k="svc-toggle:read"]');
    await flush();
    expect(changeSetting).toHaveBeenLastCalledWith("web_read_enabled", false);
    expect(host.querySelector('[data-k="svc-toggle:read"]')!.getAttribute("aria-checked")).toBe("false");
    expect(dlg(host)).toBeNull();
    press(host, '[data-k="svc-toggle:read"]');
    await flush();
    expect(changeSetting).toHaveBeenLastCalledWith("web_read_enabled", true);
    expect(host.querySelector('[data-k="svc-toggle:read"]')!.getAttribute("aria-checked")).toBe("true");
    expect(api.servicesStatus).toHaveBeenCalledTimes(3);
  });

  test("every switch is its own setting", async () => {
    api.servicesStatus.mockResolvedValue(status({ search: "openrouter", braveKey: true }));
    const { host, panel, changeSetting } = mount();
    await panel.load();
    for (const kind of ["search", "read", "vision", "pdf"] as const) {
      press(host, `[data-k="svc-toggle:${kind}"]`);
      await flush();
    }
    expect(changeSetting.mock.calls.map((c) => c[0])).toEqual(["web_search_enabled", "web_read_enabled", "vision_enabled", "pdf_enabled"]);
    expect(changeSetting.mock.calls.every((c) => c[1] === false)).toBe(true);
  });

  test("the switch of a capability that cannot be used yet opens the page on that service's settings instead", async () => {
    api.servicesStatus.mockResolvedValue(status({ enabled: { search: false } }));
    const { host, panel, changeSetting } = mount();
    await panel.load();
    press(host, '[data-k="svc-toggle:search"]');
    await flush();
    expect(changeSetting).not.toHaveBeenCalled();
    expect(titleOf(host)).toBe("Brave");
    expect(host.querySelector(`#${keyInputId("brave")}`)).not.toBeNull();
  });

  test("the switch on the page does the same, on the page", async () => {
    const { host, changeSetting } = await opened("search", { enabled: { search: false } });
    press(host, '[data-k="svc-dlg-toggle"]');
    await flush();
    expect(titleOf(host)).toBe("Brave");
    expect(changeSetting).not.toHaveBeenCalled();
    const usable = await opened("pdf", { enabled: { pdf: false } });
    press(usable.host, '[data-k="svc-dlg-toggle"]');
    await flush();
    expect(usable.changeSetting).toHaveBeenCalledWith("pdf_enabled", true);
    expect(titleOf(usable.host)).toBe("讀 PDF");
  });

  test("「使用」 makes the service the one in use and turns the capability on", async () => {
    const { host, changeSetting } = await opened("search", { enabled: { search: false } });
    api.servicesStatus.mockResolvedValue(status({ search: "openrouter", enabled: { search: true } }));
    press(host, '[data-k="svc-svc:openrouter"]');
    press(host, '[data-k="svc-use"]');
    await flush();
    expect(changeSetting.mock.calls).toEqual([["web_search_service", "openrouter"], ["web_search_enabled", true]]);
  });

  test("「使用」 on a service that is chosen but off only turns it on; on one that is in use it does nothing", async () => {
    const { host, changeSetting } = await opened("search", { search: "brave", braveKey: true, enabled: { search: false } });
    press(host, '[data-k="svc-svc:brave"]');
    press(host, '[data-k="svc-use"]');
    await flush();
    expect(changeSetting.mock.calls).toEqual([["web_search_enabled", true]]);
    api.servicesStatus.mockResolvedValue(status({ braveKey: true }));
    await flush();
    changeSetting.mockClear();
    press(host, '[data-k="svc-use"]');
    await flush();
    expect(changeSetting).not.toHaveBeenCalled();
    expect(host.querySelector('[data-svc="use"]')).toBeNull();
    expect(host.querySelector(".svc-acts")!.textContent).toBe("使用中");
  });

  test("「使用」 cannot be pressed on a service that cannot be used", async () => {
    const { host, changeSetting } = await opened("search");
    press(host, '[data-k="svc-svc:tavily"]');
    expect(host.querySelector('[data-k="svc-use"]')!.hasAttribute("disabled")).toBe(true);
    press(host, '[data-k="svc-use"]');
    await flush();
    expect(changeSetting).not.toHaveBeenCalled();
  });

  test("看圖片: 「與回答模型相同」 is the empty model, and the picker's choice is the vision_model setting", async () => {
    const { host, panel, changeSetting } = await opened("vision", { model: "anthropic/claude-haiku-5.5" });
    press(host, '[data-k="svc-svc:same"]');
    press(host, '[data-k="svc-use"]');
    await flush();
    expect(changeSetting).toHaveBeenCalledWith("vision_model", "");
    await panel.chooseVision("google/gemini-4-flash");
    await panel.chooseVision("");
    expect(changeSetting.mock.calls.filter((c) => c[0] === "vision_model")).toEqual([["vision_model", ""], ["vision_model", "google/gemini-4-flash"], ["vision_model", ""]]);
  });

  test("「儲存」 sends the key to the vault, keeps it in its field until the core answers, and shows it saved", async () => {
    const { host, panel } = await opened("search");
    press(host, '[data-k="svc-svc:brave"]');
    let answer!: (value: { ok: boolean }) => void;
    api.servicesSetKey.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const field = host.querySelector<HTMLInputElement>(`#${keyInputId("brave")}`)!;
    typed(field, "  BSA-typed-key  ");
    press(host, '[data-svc="save"][data-service="brave"]');
    expect(api.servicesSetKey).toHaveBeenCalledWith("brave", "BSA-typed-key");
    expect(host.querySelector<HTMLInputElement>(`#${keyInputId("brave")}`)!.value).toBe("BSA-typed-key");
    expect(host.innerHTML).not.toContain("BSA-typed-key");
    expect(JSON.stringify(panel.view())).not.toContain("BSA-typed-key");
    api.servicesStatus.mockResolvedValue(status({ braveKey: true }));
    answer({ ok: true });
    await flush();
    expect(host.querySelector('[data-svc-line="brave"]')!.textContent).toBe("API 金鑰已設定");
    expect(host.innerHTML).not.toContain("BSA-typed-key");
    expect(toaster.info).not.toHaveBeenCalled();
    expect(titleOf(host)).toBe("Brave");
  });

  test("「儲存」 waits, disabled, until something is typed, for a key and for an address", async () => {
    const { host } = await opened("search");
    press(host, '[data-k="svc-svc:brave"]');
    const save = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>('[data-svc="save"]')!;
    const field = host.querySelector<HTMLInputElement>(`#${keyInputId("brave")}`)!;
    expect(save().disabled).toBe(true);
    typed(field, "   ");
    expect(save().disabled).toBe(true);
    typed(field, "BSA-1");
    expect(save().disabled).toBe(false);
    typed(field, "");
    expect(save().disabled).toBe(true);
    const address = await opened("search", { search: "searxng" });
    press(address.host, '[data-k="svc-svc:searxng"]');
    const url = address.host.querySelector<HTMLInputElement>("#svc-url")!;
    const saveUrl = (): HTMLButtonElement => address.host.querySelector<HTMLButtonElement>('[data-svc="url"]')!;
    typed(url, "");
    expect(saveUrl().disabled).toBe(true);
    typed(url, "http://searx.local");
    expect(saveUrl().disabled).toBe(false);
  });

  test("Enter in the field sends it too; nothing typed sends nothing, and a key of any length is sent", async () => {
    const { host } = await opened("search");
    press(host, '[data-k="svc-svc:brave"]');
    api.servicesSetKey.mockResolvedValue({ ok: true });
    const field = (): HTMLInputElement => host.querySelector<HTMLInputElement>(`#${keyInputId("brave")}`)!;
    field().value = "   ";
    field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(api.servicesSetKey).not.toHaveBeenCalled();
    field().value = "jina-or-brave";
    field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(api.servicesSetKey).toHaveBeenCalledWith("brave", "jina-or-brave");
  });

  test("a key the core refuses is said, and stays in its field to be checked and fixed", async () => {
    const { host } = await opened("search");
    press(host, '[data-k="svc-svc:brave"]');
    api.servicesSetKey.mockRejectedValue("the key is too long");
    typed(host.querySelector<HTMLInputElement>(`#${keyInputId("brave")}`)!, "BSA-bad");
    press(host, '[data-svc="save"]');
    await flush();
    const said = host.querySelector('[data-svc-line="brave"] + .svc-tested.err[role="alert"]')!;
    expect(said.textContent!.trim()).not.toBe("");
    expect(said.querySelector("button")).toBeNull();
    expect(toaster.info).not.toHaveBeenCalled();
    expect(host.querySelector<HTMLInputElement>(`#${keyInputId("brave")}`)!.value).toBe("BSA-bad");
    expect(host.innerHTML).not.toContain("BSA-bad");
    press(host, '[data-svc="back"]');
    host.querySelector<HTMLInputElement>(`#${keyInputId("brave")}`)!.value = "";
    press(host, '[data-svc="back"]');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    press(host, '[data-k="svc-svc:brave"]');
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  test.each([
    ["[-32602] Invalid params: key must be a key (characters)", "金鑰不能空白，也不能換行"],
    ["[-32603] The key could not be stored", "沒有存成功，請再試一次"],
  ])("a failed save says its own cause: %s", async (error, words) => {
    const { host } = await opened("search");
    press(host, '[data-k="svc-svc:brave"]');
    api.servicesSetKey.mockRejectedValue(error);
    typed(host.querySelector<HTMLInputElement>(`#${keyInputId("brave")}`)!, "BSA-1");
    press(host, '[data-svc="save"]');
    await flush();
    expect(host.querySelector(".svc-card > .svc-tested.err")?.textContent).toBe(words);
  });

  test("a save the Keychain refused says so under the key and asks again, then saves the same typed key, however often it is refused", async () => {
    const { host } = await opened("search");
    press(host, '[data-k="svc-svc:brave"]');
    const field = () => host.querySelector<HTMLInputElement>(`#${keyInputId("brave")}`)!;
    api.keychainAskAgain.mockResolvedValue({ refused: false });
    api.servicesSetKey.mockRejectedValueOnce("[-32603] The key could not be stored: keychain_refused")
      .mockRejectedValueOnce("[-32603] The key could not be stored: keychain_refused").mockResolvedValue({ ok: true });
    typed(field(), "BSA-typed-key");
    press(host, '[data-svc="save"]');
    await flush();
    for (const after of [status(), status({ braveKey: true })]) {
      expect(host.querySelector(".svc-card > .svc-tested.err span")?.textContent).toBe("鑰匙圈沒有允許，金鑰還沒存起來。");
      expect(field().value).toBe("BSA-typed-key");
      expect(host.innerHTML).not.toContain("BSA-typed-key");
      api.servicesStatus.mockResolvedValue(after);
      press(host, '[data-svc="keychain"]');
      await flush();
    }
    expect(api.keychainAskAgain).toHaveBeenCalledTimes(2);
    expect(api.servicesSetKey.mock.calls).toEqual([["brave", "BSA-typed-key"], ["brave", "BSA-typed-key"], ["brave", "BSA-typed-key"]]);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('[data-svc-line="brave"] .val')?.textContent).toBe("已設定");
    expect(toaster.info).not.toHaveBeenCalled();
  });

  test("a removal that failed is said under the key, and after the Keychain is asked again it removes the key without a second question", async () => {
    const { host } = await opened("search", { braveKey: true });
    press(host, '[data-k="svc-svc:brave"]');
    api.keychainAskAgain.mockResolvedValue({ refused: false });
    api.servicesClearKey.mockRejectedValueOnce("[-32603] The key could not be removed")
      .mockRejectedValueOnce("[-32603] The key could not be removed: keychain_refused").mockResolvedValue({ ok: true });
    const said = () => host.querySelector('[data-svc-line="brave"] + .svc-tested.err');
    press(host, '[data-svc="clear"]');
    await flush();
    expect(said()?.textContent).toBe("沒有成功，請再按一次");
    press(host, '[data-svc="clear"]');
    await flush();
    expect(said()?.querySelector("span")?.textContent).toBe("讀不到金鑰，鑰匙圈沒有允許");
    api.servicesStatus.mockResolvedValue(status());
    press(host, '[data-svc="keychain"]');
    await flush();
    expect(api.servicesClearKey).toHaveBeenCalledTimes(3);
    expect(dialogs.confirmDelete).toHaveBeenCalledTimes(2);
    expect(said()).toBeNull();
    expect(toaster.info).not.toHaveBeenCalled();
  });

  test("the words and the button stay when asking the Keychain again fails", async () => {
    const { host } = await opened("search");
    press(host, '[data-k="svc-svc:brave"]');
    api.servicesSetKey.mockRejectedValue("[-32603] The key could not be stored: keychain_refused");
    api.keychainAskAgain.mockRejectedValue(new Error("core gone"));
    typed(host.querySelector<HTMLInputElement>(`#${keyInputId("brave")}`)!, "BSA-1");
    press(host, '[data-svc="save"]');
    await flush();
    press(host, '[data-svc="keychain"]');
    await flush();
    expect(api.servicesSetKey).toHaveBeenCalledOnce();
    expect(host.querySelector<HTMLButtonElement>('[data-svc="keychain"]')!.disabled).toBe(false);
  });

  test("the red unplug icon asks in the shared confirmation, then deletes the key from the vault", async () => {
    const { host } = await opened("search", { braveKey: true });
    press(host, '[data-k="svc-svc:brave"]');
    api.servicesClearKey.mockResolvedValue({ ok: true });
    api.servicesStatus.mockResolvedValue(status());
    press(host, '[data-svc="clear"][data-service="brave"]');
    await flush();
    expect(dialogs.confirmDelete).toHaveBeenCalledTimes(1);
    const [name, options] = dialogs.confirmDelete.mock.calls[0]!;
    expect(name).toBe("Brave");
    expect(options).toEqual({ words: { title: "移除 Brave 的金鑰？", hint: expect.stringContaining("Brave"), action: "移除" } });
    expect(api.servicesClearKey).toHaveBeenCalledWith("brave");
    expect(host.querySelector(`#${keyInputId("brave")}`)).not.toBeNull();
    expect(toaster.info).not.toHaveBeenCalled();
  });

  test("a removal that is not confirmed deletes nothing", async () => {
    const { host } = await opened("search", { braveKey: true });
    press(host, '[data-k="svc-svc:brave"]');
    dialogs.confirmDelete.mockResolvedValue(false);
    press(host, '[data-svc="clear"][data-service="brave"]');
    await flush();
    expect(api.servicesClearKey).not.toHaveBeenCalled();
    expect(host.querySelector(`#${keyInputId("brave")}`)).toBeNull();
  });

  test("Cancel waits while a replacement key is being saved", async () => {
    const { host } = await opened("search", { braveKey: true });
    press(host, '[data-k="svc-svc:brave"]');
    press(host, '[data-svc="replace"]');
    const cancel = () => host.querySelector<HTMLButtonElement>('[data-svc="cancel-replace"]')!;
    let fail!: () => void;
    api.servicesSetKey.mockReturnValueOnce(new Promise((_, reject) => { fail = () => reject(new Error("unavailable")); }));
    typed(host.querySelector<HTMLInputElement>("#svc-key-brave")!, "example");
    press(host, '[data-svc="save"]');
    expect(cancel().disabled).toBe(true);
    cancel().click();
    expect(host.querySelector<HTMLInputElement>("#svc-key-brave")!.value).toBe("example");
    fail();
    await flush();
    expect(cancel().disabled).toBe(false);
    expect(host.querySelector<HTMLInputElement>("#svc-key-brave")!.value).toBe("example");
    cancel().click();
    expect(host.querySelector("#svc-key-brave")).toBeNull();
  });

  test("the pencil opens the key's field in the row, and the cancel icon puts the row back", async () => {
    const { host } = await opened("search", { braveKey: true });
    press(host, '[data-k="svc-svc:brave"]');
    press(host, '[data-svc="replace"]');
    expect(host.querySelector(`#${keyInputId("brave")}`)).not.toBeNull();
    expect(document.activeElement).toBe(host.querySelector(`#${keyInputId("brave")}`));
    expect(host.querySelector('[data-svc="replace"]')).toBeNull();
    press(host, '[data-svc="cancel-replace"]');
    expect(host.querySelector(`#${keyInputId("brave")}`)).toBeNull();
    expect(host.querySelector('[data-svc-line="brave"] .val')?.textContent).toBe("已設定");
  });

  test.each(navInputs)("%s: forward after back reopens the page the step closed, one level at a time", async input => {
    const { host } = await opened("search");
    press(host, '[data-k="svc-svc:brave"]');
    pressLayer(input);
    expect(titleOf(host)).toBe("搜尋網路");
    pressLayer(input);
    expect(dlg(host)).toBeNull();
    pressLayer(input, "forward");
    expect(titleOf(host)).toBe("搜尋網路");
    expect(host.querySelector(".svc-srv")).not.toBeNull();
    pressLayer(input, "forward");
    expect(titleOf(host)).toBe("Brave");
    expect(host.querySelector(`#${keyInputId("brave")}`)).not.toBeNull();
  });

  test("the back arrow pressed by hand leaves the same trail for a step forward as a step back does", async () => {
    const { host } = await opened("search");
    press(host, '[data-k="svc-svc:openrouter"]');
    press(host, '[data-k="svc-back"]');
    expect(titleOf(host)).toBe("搜尋網路");
    pressLayer("mouse", "forward");
    expect(titleOf(host)).toBe("OpenRouter");
  });

  test("Esc is a step back too: forward reopens what it closed", async () => {
    const { host } = await opened("search");
    press(host, '[data-k="svc-svc:brave"]');
    host.querySelector("#svc-dialog")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(titleOf(host)).toBe("搜尋網路");
    pressLayer("keyboard", "forward");
    expect(titleOf(host)).toBe("Brave");
  });

  test("choosing another service after a step back clears forward", async () => {
    const { host } = await opened("search");
    press(host, '[data-k="svc-svc:brave"]');
    pressLayer("mouse");
    press(host, '[data-k="svc-svc:tavily"]');
    pressLayer("mouse");
    expect(titleOf(host)).toBe("搜尋網路");
    pressLayer("mouse", "forward");
    expect(titleOf(host)).toBe("Tavily");
    expect(() => pressLayer("mouse", "forward")).not.toThrow();
    expect(titleOf(host)).toBe("Tavily");
  });

  test("a back arrow that closes nothing keeps nothing for forward", async () => {
    const { host } = await opened("search");
    press(host, '[data-k="svc-svc:brave"]');
    host.querySelector<HTMLInputElement>(`#${keyInputId("brave")}`)!.value = "typed-but-not-sent";
    press(host, '[data-svc="back"]');
    expect(titleOf(host)).toBe("Brave");
    host.querySelector<HTMLInputElement>(`#${keyInputId("brave")}`)!.value = "";
    pressLayer("mouse", "forward");
    expect(titleOf(host)).toBe("Brave");
    pressLayer("mouse");
    expect(titleOf(host)).toBe("搜尋網路");
  });

  test("SearXNG's address is saved with settings.set, and only an http(s) one", async () => {
    const { host, changeSetting } = await opened("search", { search: "searxng" });
    press(host, '[data-k="svc-svc:searxng"]');
    const field = host.querySelector<HTMLInputElement>("#svc-url")!;
    typed(field, "ftp://searx.local");
    press(host, '[data-svc="url"]');
    await flush();
    expect(changeSetting).not.toHaveBeenCalled();
    expect(toaster.info).not.toHaveBeenCalled();
    expect(host.querySelector('[data-svc-line="searxng"] + .svc-tested.err')?.textContent).toBe("網址要以 http:// 或 https:// 開頭");
    expect(host.querySelector<HTMLInputElement>("#svc-url")!.value).toBe("ftp://searx.local");
    expect(document.activeElement).toBe(host.querySelector("#svc-url"));
    typed(host.querySelector<HTMLInputElement>("#svc-url")!, " http://192.168.1.5:8080 ");
    press(host, '[data-svc="url"]');
    await flush();
    expect(changeSetting).toHaveBeenCalledWith("searxng_url", "http://192.168.1.5:8080");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(api.servicesSetKey).not.toHaveBeenCalled();
  });

  test("reset drops the page, and a status that comes in late is ignored", async () => {
    const { host, panel } = await opened("search");
    panel.reset();
    expect(panel.view().open).toBeNull();
    let late!: (value: ServicesStatus) => void;
    api.servicesStatus.mockReturnValue(new Promise((resolve) => (late = resolve)));
    const reading = panel.load();
    panel.reset();
    late(status({ search: "tavily" }));
    await reading;
    expect(host.innerHTML).toContain("Brave");
  });

  test("an address is blank or http(s)", () => {
    expect(isServiceUrl("")).toBe(true);
    expect(isServiceUrl("https://searx.example/search")).toBe(true);
    expect(isServiceUrl("http://localhost:8888")).toBe(true);
    expect(isServiceUrl("searx.example")).toBe(false);
    expect(isServiceUrl("javascript:alert(1)")).toBe(false);
    expect(isServiceUrl("file:///C:/x")).toBe(false);
  });
});

describe("the search page", () => {
  const shown = (over: Partial<ServicesView> = {}): string => visible(pageOf("search", null, { status: status({ choice: "auto" }), ...over }));

  test("automatic comes first, is always usable and says where the search words go without a key (R-SEARCH-03)", () => {
    setLocale("en");
    const rows = serviceRows("search", status({ choice: "auto" }), BRAIN);
    expect(rows[0]).toMatchObject({ id: "auto", chosen: true, usable: true });
    expect(rows.filter((row) => row.chosen)).toHaveLength(1);
    expect(shown()).toContain("the search words go to Exa, then Parallel, for free and without a key");
    expect(shown({ status: status({ search: "searxng" }) })).not.toContain("the search words go to");
    expect(shown({ status: status({ choice: "auto", enabled: { search: false } }) })).not.toContain("the search words go to");
    expect(canTurnOn("search", status({ choice: "auto" }), BRAIN)).toBe(true);
  });

  test("it lists the services only, no members and nothing to test (R-SEARCH-03)", () => {
    const host = document.createElement("div");
    host.innerHTML = pageOf("search", null, { status: status({ choice: "auto" }) });
    expect(host.querySelectorAll(".sgroup")).toHaveLength(1);
    expect([...host.querySelectorAll("[data-svc]")].map((node) => node.getAttribute("data-svc")).filter((act) => act !== "service")).toEqual(["close", "toggle"]);
  });
});

describe("services that cannot be read", () => {
  const brain = BRAIN;
  const card = (html: string): HTMLElement => {
    const host = document.createElement("div");
    host.innerHTML = html;
    return host;
  };
  test.each(["settings", "a service page", "the guide"] as const)("are one card with Retry in place of the rows: %s", (where) => {
    const failed: Partial<ServicesView> = { status: "failed" };
    const host = card(where === "settings" ? draw(failed, brain) : where === "a service page" ? pageOf("search", null, failed, brain)
      : onboardingAbilitiesHTML(view(failed), VISION_ROW, brain));
    expect(host.querySelectorAll(".unread-card")).toHaveLength(1);
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(host.querySelector(".unread-card span")!.textContent).toBe(t("services.loadFailed"));
    expect(host.querySelector('.unread-card [data-svc="retry"]')!.textContent).toBe(t("providers.retry"));
    expect(host.querySelector(".svc-row, .slist, .cs-list")).toBeNull();
  });

  test("Retry reads again and keeps the keyboard's place", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const panel = createServices({ root: host, visible: () => true, redraw: () => { host.innerHTML = servicesHTML(panel.view(), VISION_ROW, brain); }, brain: () => brain, changeSetting: async () => undefined });
    host.addEventListener("click", (event) => panel.click(event.target as Element));
    api.servicesStatus.mockRejectedValueOnce(new Error("fixture")).mockResolvedValue(status());
    await panel.load();
    const retry = host.querySelector<HTMLButtonElement>('[data-svc="retry"]')!;
    retry.focus();
    retry.click();
    await vi.waitFor(() => expect(host.querySelector(".unread-card")).toBeNull());
    expect(host.querySelectorAll("[data-svc-section] .slist > .row")).toHaveLength(5);
    await vi.waitFor(() => expect(document.activeElement?.closest("[data-svc-section]")).not.toBeNull());
    host.remove();
  });
});
