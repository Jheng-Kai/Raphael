// @vitest-environment happy-dom
// 服務 in Settings › tools: the clean list of capabilities, the switch of each, the page of a
// capability (opened in the tab in place of the list) with the list of its services and the page of
// one service, and what its buttons and fields send. The core is faked; a key typed here must leave
// the field the moment it is sent, and be drawn nowhere.
import { navInputs, pressLayer } from "./test-support/nav-layer-input";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { setLocale, t } from "./i18n";
import { registerDismissal } from "./dismissals";
import { clearLayerForward } from "./nav-history";

const api = vi.hoisted(() => ({
  servicesStatus: vi.fn(), servicesSetKey: vi.fn(), servicesClearKey: vi.fn(),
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
  serviceRows,
  servicesHTML,
  servicesPageOpen,
} from "./services";
import { bindTabPages } from "./pages/settings";
import type { BrainSettings, ServicesStatus } from "./types";
import { ico, toaster } from "./ui";
import { genericGlyph } from "./service-mark";

interface Over {
  search?: string;
  read?: string;
  braveKey?: boolean;
  jinaKey?: boolean;
  urlSet?: boolean;
  model?: string;
  sees?: boolean;
  enabled?: Partial<Record<Capability, boolean>>;
}

/** A status of the core: Brave chosen for the search, with no key; Jina for the pages; PDFs read here. */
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
        const expected = ico(row.id === "builtin" ? "monitor" : row.id === "same" ? "sparkle" : "bot");
        const drawn = document.createElement("template"); drawn.innerHTML = expected;
        expect(picture.querySelector("svg")?.innerHTML, row.id).toBe(drawn.content.querySelector("svg")!.innerHTML);
      }
    }
  }
  expect([...seen].sort()).toEqual(brands.sort());
});

const PICKER = '<span class="mp-slot" data-model-picker="vision"></span>';
const BRAIN = { agent_model: "openai/gpt-6-luna", searxng_url: "https://searx.example" } as BrainSettings;
const view = (over: Partial<ServicesView> = {}): ServicesView => ({ ...emptyServicesView(), status: status(), ...over });
const draw = (over: Partial<ServicesView> = {}, brain: BrainSettings | null = BRAIN): string => servicesHTML(view(over), PICKER, brain);
/** The page of a capability (or of one of its services), which stands in the tab in place of the list. */
const pageOf = (kind: Capability, service: string | null = null, over: Partial<ServicesView> = {}, brain: BrainSettings | null = BRAIN): string =>
  draw({ open: { kind, service }, ...over }, brain);

/** What a sighted reader sees: the text outside the tags. */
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
  // no movement is asked for: a dialog goes at once
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
});
afterEach(() => {
  setLocale("zh-TW");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the list", () => {
  const html = draw();
  const rows = (out: string): string[] => out.split('<div class="row" data-svc="open"').slice(1);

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
    expect(now).toEqual(["正在用 Brave", "正在用 Jina", "正在用 gpt-6-luna", "正在用 內建", "正在用 Edge TTS"]);
    expect(draw({ status: status({ model: "anthropic/claude-haiku-5.5" }) })).toContain(`<div class="d">${t("services.nowUsing", { p0: "claude-haiku-5.5" })}</div>`);
    expect(draw({}, { ...BRAIN, agent_model: "cli:claude:opus" })).not.toContain("cli:");
  });

  test("names the model as people read it when the catalogue names it, and the search 「尚未設定」 while none is set up (R-COPY-04, R-DEFAULT-02)", () => {
    const names = (id: string): string => (id === "openai/gpt-6-sol" ? "GPT-6 Sol" : id);
    const sol = servicesHTML(view({ status: status({ model: "openai/gpt-6-sol" }) }), PICKER, BRAIN, names);
    expect(sol).toContain(`<div class="d">${t("services.nowUsing", { p0: "GPT-6 Sol" })}</div>`);
    expect(sol).not.toContain("gpt-6-sol");
    // with no service chosen, the core says "none": the row says it is not set up, and nothing is marked in use
    const none = servicesHTML(view({ status: status({ search: "none" }) }), PICKER, BRAIN);
    expect(none).toContain(`<div class="d">${t("services.nowNone")}</div>`);
    expect(none).not.toContain("正在用 none");
    expect(none).not.toContain('role="img" aria-label="使用中"');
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
    // the settings are the freshest: a switch just turned shows at once, before the status is read again
    expect(states(draw({}, { ...BRAIN, web_read_enabled: false }))).toEqual(["true", "false", "true", "true", "true"]);
  });

  test("while the core has not said, the rows are there, from the settings, and the switches wait", () => {
    const loading = servicesHTML(emptyServicesView(), PICKER, { ...BRAIN, web_search_service: "tavily" });
    expect(loading).toContain(`<div class="d">${t("services.nowUsing", { p0: "Tavily" })}</div>`);
    expect(loading).toContain(`<div class="d">${t("services.readAbout")}</div>`);
    expect([...loading.matchAll(/class="tg"[^>]*>/g)].every((m) => m[0].includes(" disabled"))).toBe(true);
    expect(visible(servicesHTML({ ...emptyServicesView(), status: "failed" }, PICKER, null))).toContain("無法讀取服務設定");
  });

  test("is named in the three languages", () => {
    setLocale("en");
    expect(draw()).toContain("<h2>Services</h2>");
    expect([...draw().matchAll(/<div class="t">(.*?)<\/div>/g)].map((m) => m[1])).toEqual(["Web search", "Read web pages", "Images", "PDFs", "Speech output"]);
    expect(draw()).toContain('aria-label="Turn on Web search"');
    setLocale("ja");
    expect(draw()).toContain("<h2>サービス</h2>");
    expect(draw()).toContain('aria-label="ウェブ検索 をオンにする"');
  });

  test("never shows a key: whatever the status holds besides, no key is drawn", () => {
    const leaky = status({ braveKey: true }) as unknown as { search: { options: Record<string, unknown>[] } };
    leaky.search.options[1].key = "BSA-secret-key";
    const out = servicesHTML({ ...emptyServicesView(), status: leaky as unknown as ServicesStatus, open: { kind: "search", service: "brave" } }, PICKER, BRAIN);
    expect(out).not.toContain("BSA-secret-key");
  });
});

// The previous voice feature stays retired. Fish Audio belongs to Speech output only.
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
    expect(search({}).map((r) => [r.id, r.usable])).toEqual([["openrouter", true], ["brave", false], ["tavily", false], ["exa", false], ["searxng", false]]);
    expect(search({ braveKey: true, urlSet: true }).filter((r) => r.usable).map((r) => r.id)).toEqual(["openrouter", "brave", "searxng"]);
    expect(serviceRows("read", status(), BRAIN).find((r) => r.id === "jina")!.usable).toBe(true); // its key is optional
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
    expect(html).toContain('<h2 class="cs-dlg-name" id="svc-dlg-title">搜尋網路</h2>');
    // nothing covers the settings and nothing is dimmed
    expect(html).not.toMatch(/cs-scrim|role="dialog"|aria-modal|data-trap|data-dialog/);
    // the list is not drawn under it: the page takes its place
    expect(html).not.toContain("data-svc-section");
    expect(draw()).not.toContain("svc-page");
  });

  test("the tab knows a page is open, for any capability, and not otherwise", () => {
    expect(servicesPageOpen(view())).toBe(false);
    expect(servicesPageOpen(null)).toBe(false);
    for (const { kind } of CAPABILITIES) expect(servicesPageOpen(view({ open: { kind, service: null } })), kind).toBe(true);
    expect(servicesPageOpen(view({ open: { kind: "search", service: "brave" } }))).toBe(true);
  });

  test("has a back button, the icon and name, a switch, and the settings' close that the tab hands it", () => {
    const close = '<button type="button" data-act="close" data-k="settings-close">x</button>';
    const d = servicesHTML(view({ open: { kind: "search", service: null } }), PICKER, BRAIN, undefined, close);
    // the back button of the list leaves the page: it is what a step back of the tab presses
    expect(d).toMatch(/<div class="svc-view"><div class="cs-dlg-head svc-head"><button type="button" class="btn icon back-button" aria-label="返回" title="返回"[^>]*data-svc="close"[^>]*data-k="svc-close"[^>]*data-page-back>/);
    expect(d).toContain('<span class="ic svc-ic md" aria-hidden="true"><svg');
    expect(d).toMatch(/role="switch" aria-checked="true" aria-label="開啟 搜尋網路" data-svc="toggle" data-id="search" data-k="svc-dlg-toggle"/);
    // back, then the name, then the switch, then the close of the settings at the end of the same row
    const at = (needle: string): number => d.indexOf(needle);
    expect(at('data-k="svc-close"')).toBeLessThan(at(`id="svc-dlg-title"`));
    expect(at(`id="svc-dlg-title"`)).toBeLessThan(at('data-k="svc-dlg-toggle"'));
    expect(at('data-k="svc-dlg-toggle"')).toBeLessThan(at('data-k="settings-close"'));
    // without a close handed in, the page has none of its own: only the back button leaves it
    expect(pageOf("search")).not.toContain("close-button");
  });

  test("lists the services under 「已安裝」, each a mark, a name with its state, what choosing it means, a chevron; a check on the one in use only", () => {
    const d = pageOf("search");
    expect(d).toContain('<h3 class="svc-h">已安裝</h3>');
    const rows = d.split('<div class="cs-item svc-srv"').slice(1);
    expect(rows.map((r) => /<span class="nm">([^<]*)/.exec(r)![1])).toEqual(["OpenRouter", "Brave", "Tavily", "Exa", "SearXNG"]);
    expect(rows.map((r) => /<span class="svc-tag">(.*?)<\/span>/.exec(r)?.[1])).toEqual(["共用金鑰", "需要金鑰", "需要金鑰", "需要金鑰", "需要網址"]);
    // every choice says in one line what it costs and needs
    expect(rows.every((r) => /<span class="ds">[^<]{8,}<\/span>/.test(r))).toBe(true);
    expect(rows[0]).toContain("不用另外申請");
    expect(rows[0]).toMatch(/^ data-svc="service" data-service="openrouter">/);
    expect(rows[0]).toMatch(/<button type="button" class="btn cs-open" data-svc="service" data-service="openrouter" data-k="svc-svc:openrouter"/);
    expect(rows[0]).toContain('class="mono md logo-mono"');
    expect(rows[2]).toContain('class="mono md logo-art"');
    expect(rows[3]).toContain('class="mono md logo-art"'); // Exa has its own mark
    expect(rows.every((r) => /<span class="chev" aria-hidden="true"><svg/.test(r))).toBe(true);
    // the check is on Brave, the one in use
    expect(rows.map((r) => r.includes('role="img" aria-label="使用中"'))).toEqual([false, true, false, false, false]);
  });

  test("a note says 已設定 for a service that has its key, and 免金鑰 for Jina without one", () => {
    expect(pageOf("search", null, { status: status({ braveKey: true, urlSet: true }) })).toMatch(/Brave<span class="svc-tag">已設定<\/span>[\s\S]*SearXNG<span class="svc-tag">已設定</);
    const read = pageOf("read");
    expect(read).toMatch(/內建<span class="svc-tag">本機</);
    expect(read).toMatch(/Jina<span class="svc-tag">免金鑰</);
  });

  test("the pages, PDFs and images list their own services", () => {
    const names = (kind: Capability): string[] => [...pageOf(kind).matchAll(/class="cs-item svc-srv"[\s\S]*?<span class="nm">([^<]*)/g)].map((m) => m[1]);
    expect(names("read")).toEqual(["內建", "Jina", "Firecrawl", "Tavily"]);
    expect(names("pdf")).toEqual(["內建", "OpenRouter"]);
    expect(names("vision")).toEqual(["與回答模型相同", "指定模型"]);
    expect(pageOf("vision")).toMatch(/與回答模型相同<span class="svc-tag">gpt-6-luna<\/span>/);
  });

  test("is in the three languages", () => {
    setLocale("en");
    expect(pageOf("pdf")).toContain("<h3 class=\"svc-h\">Installed</h3>");
    expect(pageOf("pdf")).toContain("Built-in");
    setLocale("ja");
    expect(pageOf("pdf")).toContain("インストール済み");
    expect(pageOf("pdf")).toContain("内蔵");
  });

  test("while the core has not said, the page says so; a failure says so", () => {
    expect(visible(pageOf("search", null, { status: "loading" }))).toContain("讀取中");
    expect(visible(pageOf("search", null, { status: "failed" }))).toContain("無法讀取服務設定");
  });

  test("the way in and out of a page is drawn once, for the drawing that follows the change", () => {
    expect(pageOf("search", "brave", { slide: "in" })).toContain('<div class="svc-view slide-in">');
    expect(pageOf("search", null, { slide: "out" })).toContain('<div class="svc-view slide-out">');
    expect(pageOf("search", "brave")).toContain('<div class="svc-view">');
  });
});

describe("the page of one service", () => {
  test("has a back button to the list and the service's name, and the settings' close the tab hands it", () => {
    const d = pageOf("search", "brave");
    expect(d).toMatch(/<div class="cs-dlg-head svc-head sub"><button type="button" class="btn icon back-button" aria-label="返回" title="返回"[^>]*data-svc="back"[^>]*data-k="svc-back"[^>]*data-page-back>/);
    expect(d).toContain('<h2 class="cs-dlg-name" id="svc-dlg-title">Brave</h2>');
    expect(d).not.toContain("已安裝");
    // only the list's back button closes the page; this one goes up one level
    expect(d).not.toContain('data-svc="close"');
    const close = '<button type="button" data-act="close" data-k="settings-close">x</button>';
    const withClose = servicesHTML(view({ open: { kind: "search", service: "brave" } }), PICKER, BRAIN, undefined, close);
    expect(withClose.indexOf('data-k="svc-back"')).toBeLessThan(withClose.indexOf('data-k="settings-close"'));
  });

  /** The page's cards in the DOM: each card's rows by their label, and every button of the page. */
  const parsed = (html: string) => {
    const doc = document.createElement("div");
    doc.innerHTML = html;
    const cards = [...doc.querySelectorAll<HTMLElement>(".svc-card")].map(card => ({
      el: card,
      rows: [...card.children].map(child => ({ el: child as HTMLElement, label: child.querySelector(":scope > .lbl")?.textContent ?? null })),
    }));
    return { doc, cards, primaries: [...doc.querySelectorAll(".btn.pri")] };
  };

  test("an unset required key has a password field and Save in its card row", () => {
    const { cards, doc } = parsed(pageOf("search", "brave"));
    expect(cards).toHaveLength(1);
    expect(cards[0]!.rows.map(row => row.label)).toEqual(["API 金鑰"]);
    const control = cards[0]!.rows[0]!.el.querySelector(":scope > .ctl")!;
    expect(control.querySelector(`input#${keyInputId("brave")}`)?.getAttribute("type")).toBe("password");
    // the save stands beside the field in the same row, as an ordinary button: the page's one primary is the use action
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
    // the same icon the connected accounts have, red, named for the service
    const plug = document.createElement("div");
    plug.innerHTML = ico("unplug");
    expect(remove.innerHTML).toBe(plug.innerHTML);
    expect(remove.classList.contains("danger")).toBe(true);
    expect(remove.getAttribute("aria-label")).toBe("移除 Brave");
    expect(doc.querySelector(`#${keyInputId("brave")}`)).toBeNull();
    // no word button and no bordered pill beside them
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
        // head, then what the service is, then the cards, then the foot; nothing else stands between
        const order = [...doc.querySelector(".svc-view")!.children].map(child => child.className.split(" ")[0]);
        expect(order[0], `${kind}:${option.id}`).toBe("cs-dlg-head");
        const head = doc.querySelector(".svc-head")!;
        expect(head.querySelector(".back-button + .ic + #svc-dlg-title"), `${kind}:${option.id}`).not.toBeNull();
        expect(head.querySelector(".ic > .mono"), `${kind}:${option.id}`).not.toBeNull();
        expect(order[order.length - 1], `${kind}:${option.id}`).toBe("action-row");
        expect(order.filter(name => name === "svc-card"), `${kind}:${option.id}`).toHaveLength(cards.length);
        const firstCard = order.indexOf("svc-card");
        if (firstCard !== -1) expect(order.slice(firstCard, -1).every(name => name === "svc-card" || name === "svc-note"), `${kind}:${option.id}`).toBe(true);
        for (const card of cards) {
          expect(card.rows.length, `${kind}:${option.id}`).toBeGreaterThan(0);
          for (const row of card.rows) expect(row.el.className.includes("row") || row.el.matches(".svc-tested, .svc-note"), `${kind}:${option.id} ${row.el.className}`).toBe(true);
          // each row has its label at the left and its control at the right
          for (const row of card.rows.filter(row => row.el.matches(".row"))) {
            expect([...row.el.children].map(child => child.className)).toEqual(["lbl", "ctl"]);
          }
        }
        // one button style per row, and at most the foot's one primary
        expect(primaries.length, `${kind}:${option.id}`).toBeLessThanOrEqual(1);
        for (const primary of primaries) expect(primary.closest(".svc-acts"), `${kind}:${option.id}`).not.toBeNull();
        expect(doc.querySelectorAll(".svc-acts > *").length, `${kind}:${option.id}`).toBe(1);
      }
    }
  });

  test("Use is the only primary action and is disabled when the service is unavailable or busy", () => {
    const use = (html: string): string => /<button[^>]*data-svc="use"[^>]*>/.exec(html)![0];
    // Brave has no key: not usable, so it is not in use either, and its button waits
    expect(use(pageOf("search", "brave"))).toContain(" disabled");
    expect(use(pageOf("search", "brave"))).toContain('class="btn pri"');
    // Brave with a key but the search is off: it can be used (turns it on)
    expect(use(pageOf("search", "brave", { status: status({ braveKey: true, enabled: { search: false } }) }))).not.toContain(" disabled");
    // OpenRouter needs nothing: it can be chosen
    expect(use(pageOf("search", "openrouter"))).not.toContain(" disabled");
    // while something is on its way nothing is pressed twice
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

  test("the image pages explain the shared answer model and put the dedicated model picker in a row", () => {
    const same = pageOf("vision", "same", { status: status({ model: "anthropic/claude-haiku-5.5" }) });
    expect(same).toMatch(/data-svc="use" data-service="same"[^>]*>使用 與回答模型相同</);
    expect(same).toContain('<p class="cs-desc svc-why">');
    // the one in use says so, quietly
    expect(visible(pageOf("vision", "same"))).toContain("使用中");
    expect(pageOf("vision", "same")).not.toContain('data-svc="use"');
    expect(same).not.toContain("data-model-picker");
    const model = pageOf("vision", "model");
    expect(parsed(model).cards[0]!.rows.map(row => row.label)).toEqual(["模型"]);
    expect(model).toContain(`<div class="svc-pick">${PICKER}</div>`);
    expect(model).not.toContain("<input");
    expect(model).toContain('<h2 class="cs-dlg-name" id="svc-dlg-title">指定模型</h2>');
  });

  test("uses text buttons, icon buttons in rows and the shared header icon buttons", () => {
    for (const d of [pageOf("search", "brave"), pageOf("search", "searxng"), pageOf("search", "brave", { status: status({ braveKey: true }) })]) {
      for (const tag of buttons(d)) expect(tag).toMatch(/class="btn(?: icon(?: (?:back|close)-button|(?: danger)? row(?: svc-remove)?)?| pri)?"/);
    }
  });
});

describe("what the section does", () => {
  /** The panel as settings.ts holds it: the settings change as `changeSetting` is called, and the page is drawn from them. */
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
        // the panel's drawing, as settings.ts does it: the HTML anew (a field's draft is not kept here), then the tab's pages bound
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
  /** The page of a capability, while one stands in the tab. */
  const dlg = (host: HTMLElement): HTMLElement | null => host.querySelector("#svc-dialog");
  const titleOf = (host: HTMLElement): string => host.querySelector("#svc-dlg-title")?.textContent ?? "";
  /** The page opened at `kind`, with the core's status read. */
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
      // the page stands where the list stood: the rows are gone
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
    // from the list the step back leaves the page for the list of the tab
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
    expect(host.querySelector(".svc-view")!.className).toBe("svc-view slide-in"); // in the one drawing that follows the click
    expect(host.querySelector(".svc-srv")).toBeNull();
    press(host, '[data-k="svc-back"]');
    expect(titleOf(host)).toBe("搜尋網路");
    expect(host.querySelectorAll(".svc-srv")).toHaveLength(5);
    expect(document.activeElement).toBe(host.querySelector('[data-k="svc-svc:brave"]') ?? document.body);
  });

  test("the page of a service slides in once: the drawing that follows the click has the movement", async () => {
    api.servicesStatus.mockResolvedValue(status());
    const drawn: string[] = [];
    const host = document.createElement("div");
    document.body.append(host);
    const panel = createServices({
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
    expect(drawn[drawn.length - 1]).toContain("svc-view slide-in");
    press(host, '[data-k="svc-back"]');
    expect(drawn[drawn.length - 1]).toContain("svc-view slide-out");
    press(host, '[data-k="svc-svc:brave"]');
    host.innerHTML = servicesHTML(panel.view(), PICKER, BRAIN);
    expect(host.innerHTML).not.toContain("slide-");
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
    expect(titleOf(host)).toBe("搜尋網路"); // one level up, the page itself still open
    expect(esc().defaultPrevented).toBe(true);
    expect(dlg(host)).toBeNull();
    // with nothing open Esc is left to the settings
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
    // the back button keeps the edited field the same way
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
    // a menu or dialog over the settings takes the key first: the page leaves it alone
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
    host.querySelector<HTMLElement>(".svc-h")!.click();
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
    expect(drawn[drawn.length - 1]).toContain("svc-view slide-in");
    press(host, '[data-svc="close"]');
    // no timer is waited for: the list is back in the very drawing that follows the press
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
    expect(dlg(host)).toBeNull(); // the switch does not open the page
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
    api.servicesStatus.mockResolvedValue(status({ enabled: { search: false } })); // Brave chosen, no key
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
    expect(titleOf(host)).toBe("Brave"); // not usable: the page of the service in use
    expect(changeSetting).not.toHaveBeenCalled();
    const usable = await opened("pdf", { enabled: { pdf: false } });
    press(usable.host, '[data-k="svc-dlg-toggle"]');
    await flush();
    expect(usable.changeSetting).toHaveBeenCalledWith("pdf_enabled", true);
    expect(titleOf(usable.host)).toBe("讀 PDF"); // it stays on the page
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
    press(host, '[data-k="svc-use"]'); // now in use and on: the foot says so and holds no button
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

  test("「儲存」 sends the key to the vault and empties the field at once, before the core answers", async () => {
    const { host, panel } = await opened("search");
    press(host, '[data-k="svc-svc:brave"]');
    let answer!: (value: { ok: boolean }) => void;
    api.servicesSetKey.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const field = host.querySelector<HTMLInputElement>(`#${keyInputId("brave")}`)!;
    field.value = "  BSA-typed-key  ";
    press(host, '[data-svc="save"][data-service="brave"]');
    expect(api.servicesSetKey).toHaveBeenCalledWith("brave", "BSA-typed-key");
    expect(field.value).toBe("");
    // the page holds the key nowhere while it is on its way
    expect(host.innerHTML).not.toContain("BSA-typed-key");
    expect(JSON.stringify(panel.view())).not.toContain("BSA-typed-key");
    api.servicesStatus.mockResolvedValue(status({ braveKey: true }));
    answer({ ok: true });
    await flush();
    expect(host.querySelector('[data-svc-line="brave"]')!.textContent).toBe("API 金鑰已設定");
    expect(host.innerHTML).not.toContain("BSA-typed-key");
    expect(toaster.info).not.toHaveBeenCalled();
    expect(titleOf(host)).toBe("Brave"); // it stays on the page of the service
  });

  test("Enter in the field sends it too; nothing typed sends nothing, and a key of any length is sent", async () => {
    const { host } = await opened("search");
    press(host, '[data-k="svc-svc:brave"]');
    api.servicesSetKey.mockResolvedValue({ ok: true });
    const field = (): HTMLInputElement => host.querySelector<HTMLInputElement>(`#${keyInputId("brave")}`)!;
    field().value = "   ";
    field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(api.servicesSetKey).not.toHaveBeenCalled();
    expect(field().value).toBe(""); // even a key that is not sent leaves the field
    field().value = "jina-or-brave";
    field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(api.servicesSetKey).toHaveBeenCalledWith("brave", "jina-or-brave");
  });

  test("a key the core refuses is said, and the field stays empty", async () => {
    const { host } = await opened("search");
    press(host, '[data-k="svc-svc:brave"]');
    api.servicesSetKey.mockRejectedValue("the key is too long");
    host.querySelector<HTMLInputElement>(`#${keyInputId("brave")}`)!.value = "BSA-bad";
    press(host, '[data-svc="save"]');
    await flush();
    expect(toaster.info).toHaveBeenCalled();
    expect(host.querySelector<HTMLInputElement>(`#${keyInputId("brave")}`)!.value).toBe("");
    expect(host.innerHTML).not.toContain("BSA-bad");
  });

  test("the red unplug icon asks in the shared confirmation, then deletes the key from the vault", async () => {
    const { host } = await opened("search", { braveKey: true });
    press(host, '[data-k="svc-svc:brave"]');
    api.servicesClearKey.mockResolvedValue({ ok: true });
    api.servicesStatus.mockResolvedValue(status());
    press(host, '[data-svc="clear"][data-service="brave"]');
    await flush();
    // The shared red confirmation names the service and the removal.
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
    pressLayer(input); // Brave's page to the list
    expect(titleOf(host)).toBe("搜尋網路");
    pressLayer(input); // the list to the tab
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
    // forward reopens Tavily, the page just left, and nothing of the Brave page that was left before it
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
    // forward has nothing to reopen: the page stays
    pressLayer("mouse", "forward");
    expect(titleOf(host)).toBe("Brave");
    pressLayer("mouse");
    expect(titleOf(host)).toBe("搜尋網路");
  });

  test("SearXNG's address is saved with settings.set, and only an http(s) one", async () => {
    const { host, changeSetting } = await opened("search", { search: "searxng" });
    press(host, '[data-k="svc-svc:searxng"]');
    const field = host.querySelector<HTMLInputElement>("#svc-url")!;
    field.value = "ftp://searx.local";
    press(host, '[data-svc="url"]');
    await flush();
    expect(changeSetting).not.toHaveBeenCalled();
    expect(toaster.info).toHaveBeenCalledWith("網址要以 http:// 或 https:// 開頭");
    host.querySelector<HTMLInputElement>("#svc-url")!.value = " http://192.168.1.5:8080 ";
    press(host, '[data-svc="url"]');
    await flush();
    expect(changeSetting).toHaveBeenCalledWith("searxng_url", "http://192.168.1.5:8080");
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

test("a capability row on the Tools home fills its card under the pointer, as Team skills' rows do", async () => {
  const [{ readFileSync }, { join }] = await Promise.all([import("node:fs"), import("node:path")]);
  const css = readFileSync(join(__dirname, "services.css"), "utf8");
  expect(css).toMatch(/\[data-svc-section\] \.slist > \.row\[data-svc="open"\]:hover::after \{ background: var\(--hover\); \}/);
  expect(css).toMatch(/\.row\[data-svc="open"\]::after \{[^}]*display: block;[^}]*inset: 0 calc\(-1 \* var\(--slist-pad\)\)/);
  // The settings hide every row's ::before after the first (the lines between rows), so the fill never uses it:
  // with ::before only the first row filled under the pointer.
  expect(css).not.toMatch(/\.row\[data-svc="open"\][^{]*::before/);
});
