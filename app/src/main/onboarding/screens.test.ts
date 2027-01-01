// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { CLIS, emptyCliBrainsView, type CliBrainsView } from "../cli-brains";
import { setLocale, t } from "../i18n";
import type { CliBrain, ModelProvider, ProviderKind, StoreService } from "../types";
import { emptyProvidersView } from "../providers";
import { ownServerApps } from "../connections";
import { type ComposioView, type ServicesState, abilitiesHTML, emptyComposioView, matchServices, serviceTilesHTML, servicesHTML, toolCards, toolsHTML, welcomeHTML } from "./screens";

const pendingServices = { inventory: "loading" as const, savedServers: new Map<string, string>(), waiting: null, failed: null };
const WORDS = { "zh-TW": "", en: "", ja: "" };
const service = (id: string, name: string, over: Partial<StoreService> = {}): StoreService => ({
  id, name, publisher: "", url: "", category: "", icon: null, popular: true,
  summary: WORDS, about: WORDS, examples: { "zh-TW": [], en: [], ja: [] }, server_id: null, ...over,
});
const cli = (id: CliBrain["id"], over: Partial<CliBrain> = {}): CliBrain => ({
  id, name: id, installed: true, logged_in: true, disconnected: false, available: true, version: "1.2.3", login_command: "", models: [], ...over,
});
const accounts = (over: Partial<CliBrainsView> = {}): CliBrainsView => ({
  ...emptyCliBrainsView(), state: "ready", clis: [cli("claude"), cli("codex", { available: false, logged_in: false }), cli("gemini", { installed: false, available: false })], ...over,
});

const dom = (html: string): HTMLElement => {
  const host = document.createElement("div");
  host.innerHTML = html;
  return host;
};
const items = (host: HTMLElement): string[] => [...host.querySelectorAll<HTMLElement>(".ob-tile")].map((el) => el.dataset.item!);

beforeEach(() => setLocale("en"));
afterEach(() => setLocale("zh-TW"));

describe("every screen", () => {
  test("is real buttons and the app's own switches: no native select and no link-looking text", () => {
    const html = [
      welcomeHTML(),
      toolsHTML(accounts()),
      servicesHTML({ ...pendingServices, services: [service("notion", "Notion")] }),
      abilitiesHTML('<section class="sgroup svc"></section>'),
    ].join("");
    expect(html).not.toMatch(/<select|class="link"|<a /);
    expect(html).not.toContain("title=");
  });

  test("has a headline of its own and no line of purpose under it", () => {
    for (const html of [toolsHTML(accounts()), servicesHTML({ ...pendingServices, services: "loading" }), abilitiesHTML("")]) {
      const host = dom(html);
      expect(host.querySelectorAll("h2")).toHaveLength(1);
      expect(host.querySelector(".ob-sub, .ob-line")).toBeNull();
    }
  });

  test("three of the team's characters float by each step's title, others on every step and in other places, as decoration only", () => {
    const seen = new Set<string>(), places = new Set<string>();
    for (const html of [toolsHTML(accounts()), servicesHTML({ ...pendingServices, services: "loading" }), abilitiesHTML("")]) {
      const host = dom(html);
      const floaters = host.querySelector(".ob-floaters")!;
      expect(floaters.getAttribute("aria-hidden")).toBe("true");
      expect(floaters.querySelectorAll(".slime-surface")).toHaveLength(3);
      for (const slime of floaters.querySelectorAll<HTMLElement>(".ob-fl")) { seen.add(slime.innerHTML); places.add(slime.getAttribute("style")!); }
      expect(host.querySelector("h2")!.closest(".ob-floaters")).toBeNull();
      expect(host.querySelector(".ob-aside, .ob-say, .ob-bar-steps, [role=progressbar]")).toBeNull();
    }
    expect(seen.size).toBe(9);
    expect(places.size).toBe(9);
  });
});

describe("the welcome", () => {
  test("shows exactly the slime, the name and the start button, and nothing of the old page", () => {
    const host = dom(welcomeHTML());
    expect([...host.children].map((el) => el.tagName)).toEqual(["H2", "BUTTON"]);
    const [title, start] = host.children as unknown as [HTMLElement, HTMLElement];
    expect(title.getAttribute("tabindex")).toBe("-1");
    expect(title.textContent).toBe("Raphael");
    expect(title.children).toHaveLength(1);
    expect(title.querySelectorAll('.av[aria-hidden="true"] .slime-surface')).toHaveLength(1);
    expect(start.dataset.ob).toBe("next");
    expect(start.textContent).toBe(t("onboarding.start"));
    expect(host.querySelector("canvas, p, .ob-floaters, .sel, .lang-btn, label")).toBeNull();
  });

  test("keeps its name in every language", () => {
    for (const locale of ["zh-TW", "ja", "en"] as const) {
      setLocale(locale);
      expect(dom(welcomeHTML()).querySelector("h2")!.textContent).toBe("Raphael");
    }
  });
});

describe("step 1: the AI tools", () => {
  test("is a store: every AI agent first, in one order for everyone, then the rest by kind, every tile alike with one control", () => {
    const host = dom(toolsHTML(accounts()));
    expect([...host.querySelectorAll("[data-ob-group]")].map((el) => el.getAttribute("data-ob-group"))).toEqual(["agents"]);
    expect(items(host.querySelector<HTMLElement>('[data-ob-group="agents"]')!)).toEqual(["chatgpt", ...CLIS.map((known) => known.id)]);
    expect([...host.querySelectorAll(".ob-section")].map((el) => el.textContent)).toEqual(["AI agents"]);
    for (const el of host.querySelectorAll(".ob-tile")) expect(el.querySelector(".ob-ctl")!.children.length).toBeGreaterThan(0);
    expect(host.querySelector(".ob-tile.wide, .ob-grid.two")).toBeNull();
    expect(host.querySelector('.ob-find input#ob-tools-find[aria-label]')).not.toBeNull();
  });

  test("what one owner has set up never moves a tile", () => {
    const none = items(dom(toolsHTML(accounts({ clis: [cli("claude", { available: false }), cli("codex", { available: false }), cli("gemini", { available: false })] }))));
    const all = items(dom(toolsHTML(accounts({ chatgpt: { signed_in: true, email: "me@example.test", plan_scope_granted: true }, clis: [cli("claude"), cli("codex"), cli("gemini")] }))));
    expect(all).toEqual(none);
  });

  test("the search finds tools by name, forgiving a typo, in one grid", () => {
    const host = dom(toolsHTML(accounts(), emptyProvidersView(), "codx"));
    expect(items(host)[0]).toBe("codex");
    expect(items(host)).not.toContain("openrouter");
    expect(host.querySelector("[data-ob-found]")).not.toBeNull();
    expect(dom(toolsHTML(accounts(), emptyProvidersView(), "zzzz")).querySelector(".ob-state")!.textContent).toBe("No tool matches");
  });

  test("each tile is one row: its mark in a square, a name over one line, the control on the right", () => {
    const host = dom(toolsHTML(accounts({ chatgpt: { signed_in: true, email: "someone.with.a.long.address@example.test", plan_scope_granted: true } })));
    for (const el of host.querySelectorAll(".ob-tile")) {
      expect([...el.children].map((child) => child.className)).toEqual(["ob-ic", "ob-tx", "ob-ctl"]);
      expect(el.querySelectorAll(".ob-tx > span")).toHaveLength(2);
    }
    expect(host.querySelector('[data-item="chatgpt"] .ds')!.textContent).toBe("someone.with.a.long.address@example.test");
  });

  test("what is ready says so and has the check; what is not has the button the account controller listens to", () => {
    const host = dom(toolsHTML(accounts()));
    const control = (id: string) => host.querySelector(`[data-item="${id}"] .ob-ctl`)!;
    expect(control("claude").querySelector('.ob-tick[role="img"]')!.getAttribute("aria-label")).toBe("Signed in");
    expect(control("claude").querySelector("button")).toBeNull();
    expect(host.querySelector('[data-item="claude"].on .ob-tick')).not.toBeNull();
    expect(host.querySelector('[data-item="codex"]')!.classList.contains("on")).toBe(false);
    expect(control("chatgpt").querySelector('button[data-chatgpt="sign-in"]')).not.toBeNull();
    expect(control("codex").querySelector('button[data-cli="codex"]')?.textContent).toBe("Connect");
    expect(control("gemini").querySelector('button[data-cli="gemini"]')?.textContent).toBe("Install guide");
  });

  test("ChatGPT signed in shows the account; signing in offers to cancel", () => {
    const signed = toolCards(accounts({ chatgpt: { signed_in: true, email: "me@example.test", plan_scope_granted: true } }))[0];
    expect(signed.ready).toBe(true);
    expect(signed.line).toContain("me@example.test");
    const signing = toolCards(accounts({ chatgpt: { signed_in: false, signing_in: true } }))[0];
    expect(signing.action?.attrs).toContain('data-chatgpt="cancel"');
  });

  test("the first setup discloses a CLI key before connecting and keeps unknown status distinct", () => {
    const [, key, unknown] = toolCards(accounts({ clis: [
      cli("claude", { pay_per_use: true, available: false }),
      cli("codex", { logged_in: null, available: false }),
    ] }));
    expect(key.line).toBe(t("brains.payPerUse"));
    expect(key.ready).toBe(false);
    expect(key.action?.label).toBe(t("providers.connect"));
    expect(unknown.line).toBe(t("brains.statusUnknown"));
    const connected = toolCards(accounts({ clis: [cli("claude", { pay_per_use: true })] }))[1];
    expect(connected.ready).toBe(true);
    expect(connected.line).toContain(t("brains.payPerUse"));
    expect(connected.action).toBeNull();
  });

  test("nothing can be pressed while the accounts are still being read", () => {
    const cards = toolCards(accounts({ state: "loading", clis: [] }));
    expect(cards.every((card) => card.action === null && !card.ready)).toBe(true);
  });

  test("OpenRouter has no key tile of its own: it is a gateway among the providers, connected in the same editor", () => {
    const host = dom(toolsHTML(accounts({ chatgptError: "Sign-in did not finish" })));
    expect(host.querySelector("#ob-key-input, [data-ob=\"key-replace\"], [data-item=\"openrouter\"]")).toBeNull();
    expect([...host.querySelectorAll('[role="alert"]')].map((el) => el.textContent)).toEqual(["Sign-in did not finish"]);
  });

  test("one tile each: the agents, then every provider of the catalog, the best known official ones first, connected ones to manage, others to connect", () => {
    const kind = (id: string, name: string, group: "official" | "gateway" | "local", available = true) =>
      ({ kind: id, name, group, available, fields: ["key"], default_base_url: null, docs_url: null, local_context_hint: false }) as unknown as ProviderKind;
    const providers = { ...emptyProvidersView(), state: "ready" as const,
      kinds: [kind("ollama", "Ollama", "local"), kind("openrouter", "OpenRouter", "gateway"), kind("xai", "xAI", "official"), kind("google", "Google Gemini", "official"), kind("anthropic", "Anthropic", "official"), kind("openai", "OpenAI", "official"), kind("future", "Future AI", "official", false)],
      providers: [{ id: "p1", kind: "anthropic", name: "Anthropic", enabled: true, status: "ok", models: 3 } as unknown as ModelProvider] };
    const host = dom(toolsHTML(accounts(), providers));
    expect([...host.querySelectorAll("[data-ob-group]")].map((el) => el.getAttribute("data-ob-group"))).toEqual(["agents", "official", "gateway", "local"]);
    expect(items(host.querySelector<HTMLElement>('[data-ob-group="official"]')!)).toEqual(["provider:openai", "provider:anthropic", "provider:google", "provider:future", "provider:xai"]);
    expect(items(host.querySelector<HTMLElement>('[data-ob-group="gateway"]')!)).toEqual(["provider:openrouter"]);
    expect(host.querySelector('[data-item="provider:openrouter"] [data-pv="add"][data-id="openrouter"]')).not.toBeNull();
    expect(items(host.querySelector<HTMLElement>('[data-ob-group="local"]')!)).toEqual(["provider:ollama"]);
    expect(host.querySelector('[data-item="provider:anthropic"].on [data-pv="open"][data-id="p1"]')).not.toBeNull();
    expect(host.querySelector('[data-item="provider:xai"] [data-pv="add"][data-id="xai"]')).not.toBeNull();
    expect(host.querySelector<HTMLButtonElement>('[data-item="provider:future"] [data-pv="add"]')!.disabled).toBe(true);
  });
});

describe("step 2: the services", () => {
  const notion = { id: "n1", name: "Notion", enabled: true, state: "ready" as const, tools: 1, connected: true };
  const view = (over: Partial<ServicesState> = {}): ServicesState => ({
    ...pendingServices,
    services: [service("gmail", "Gmail"), service("notion", "Notion", { server_id: "n1" }), service("slack", "Slack")],
    inventory: { state: "complete", count: 1, apps: [notion] },
    ...over,
  });

  test("a search box and one tile for each service with its mark and name; the whole tile signs in, a connected one has the check", () => {
    const host = dom(servicesHTML(view()));
    expect(host.querySelector('.ob-find input#ob-find[aria-label]')).not.toBeNull();
    expect(items(host).sort()).toEqual(["gmail", "notion", "slack"]);
    for (const el of host.querySelectorAll(".ob-tile")) expect(el.querySelector(".ob-ic .mono")).not.toBeNull();
    const gmail = host.querySelector('button.ob-tile[data-item="gmail"]')!;
    expect(gmail.getAttribute("data-ob")).toBe("conn-login");
    expect(gmail.getAttribute("data-service")).toBe("gmail");
    expect(gmail.getAttribute("aria-label")).toBe("Sign in Gmail");
    expect(gmail.querySelector('.ob-ctl .ob-get[aria-hidden="true"]')!.textContent).toBe("Sign in");
    expect(host.querySelector('[data-item="notion"].on .ob-tick')!.getAttribute("aria-label")).toBe("Connected");
    expect(host.querySelector('[data-item="notion"] button')).toBeNull();
    expect(host.querySelector("[data-ob-services]")!.classList.contains("ob-grid")).toBe(true);
  });

  test("the service tile itself shows progress, saved state or retry until inventory confirms the connection", () => {
    const tile = (inventory: ServicesState["inventory"], saved = false) => {
      const savedServers = saved ? new Map([["notion", "n1"]]) : new Map<string, string>();
      const host = dom(serviceTilesHTML(view({ inventory, savedServers, query: "Notion" })));
      expect(host.querySelector(".on, .ob-tick, [data-ob=conn-login]")).toBeNull();
      return host.querySelector('[data-item="notion"]')!;
    };
    expect(tile("loading").querySelector('.ob-ctl .spin[role="status"]')?.getAttribute("aria-label")).toBe("Loading…");
    expect(tile("loading", true).querySelector('.ds[role="status"]')?.textContent).toBe("Saved");
    const disabled = tile({ state: "complete", count: 0, apps: [{ ...notion, enabled: false, state: "disabled", tools: 0, connected: false }] });
    expect(disabled.querySelector(".ds .dot.idle")).not.toBeNull();
    expect(disabled.querySelector("button, .spin")).toBeNull();
    const missing = tile({ state: "complete", count: 0, apps: [] });
    expect(missing.querySelector('.ds[role="status"]')?.textContent).toBe("Cannot be read");
    expect(missing.querySelector('.ob-ctl [data-ob="retry-inventory"]')?.textContent).toBe("Try again");
    expect(tile("failed", true).querySelector('.ds[role="status"]')?.textContent).toBe("Cannot be read");
  });

  test("service faults use the connection status and offer sign-in, key entry or Retry", () => {
    for (const [state, text, tone, action] of [
      ["needs_sign_in", "Sign-in needed", "warn", "conn-login"],
      ["needs_secret", "Key required", "err", "conn-setup"],
      ["error", "Could not connect", "err", "conn-login"],
      ["unchecked", "Tools not read yet", "", "retry-inventory"],
      ["no_tools", "Every tool is off", "idle", "retry-inventory"],
      ["duplicate", "Same app as another connection", "idle", "retry-inventory"],
      ["unknown", "Cannot be read", "warn", "retry-inventory"],
    ] as const) {
      const services = [service("notion", "Notion", { server_id: "n1", needs: state === "needs_secret" ? "key" : "sign_in" })];
      const inventory = { state: "complete" as const, count: 0, apps: [{ ...notion, state, connected: false }] };
      const host = dom(serviceTilesHTML(view({ services, inventory, query: "Notion" })));
      expect(host.querySelector(".ds")?.textContent).toBe(text);
      if (tone) expect(host.querySelector(`.ds .dot.${tone}`)).toBeTruthy();
      expect(host.querySelector(`[data-ob="${action}"][data-service="notion"]`)).toBeTruthy();
    }
  });

  test("a faulty service says its state on one line and keeps the whole reason in the line's tip and the repair button's description", () => {
    for (const state of ["error", "needs_secret"] as const) {
      const services = [service("notion", "Notion", { server_id: "n1", needs: "key" })];
      const host = dom(serviceTilesHTML(view({ services, inventory: { state: "complete", count: 0, apps: [{ ...notion, state, connected: false }] }, query: "Notion" })));
      const line = host.querySelector<HTMLElement>(".ds.is-state")!;
      expect(line.title).toBe(state === "error" ? "Could not connect" : "A saved key is missing. “Add” sets it up again.");
      const described = host.querySelector('.ob-ctl button')!.getAttribute("aria-describedby")!;
      expect(host.querySelector(`#${described}.ob-sr`)?.textContent).toBe(line.title);
    }
    const css = readFileSync(join(__dirname, "..", "styles.css"), "utf8").replace(/\r\n/g, "\n");
    expect(css).toContain(".ob-tx .ds.is-state .st { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }");
    expect(css).toContain(".ob-tx .ds.is-state:has(> .st) { white-space: nowrap; }");
  });

  test("a failed connection says the server's reason only where it names nothing the first run lacks, and a missing key names its button", () => {
    const why = (state: "error" | "needs_secret", error?: string, needs?: "key") => {
      const services = [service("notion", "Notion", { server_id: "n1", needs, auth: "oauth" })];
      const apps = [{ ...notion, state, connected: false, ...(error ? { error } : {}) }];
      return dom(serviceTilesHTML(view({ services, inventory: { state: "complete", count: 0, apps }, query: "Notion" }))).querySelector(".ob-sr")!.textContent;
    };
    expect(why("error", "timeout")).toBe("Could not connect: No answer in time");
    for (const error of [undefined, "error", "not_found", "protocol", "gone", "future"]) expect(why("error", error), String(error)).toBe("Could not connect");
    expect(why("needs_secret")).toBe("A saved key is missing. “Sign in again” sets it up again.");
  });

  test("a tile's sign-in is drawn as the small button of a faulty tile beside it", () => {
    const services = [service("gmail", "Gmail"), service("notion", "Notion", { server_id: "n1", needs: "sign_in" })];
    const apps = [{ ...notion, state: "needs_sign_in" as const, connected: false }];
    const host = dom(serviceTilesHTML(view({ services, inventory: { state: "complete", count: 0, apps } })));
    expect([...host.querySelectorAll(".ob-ctl > *")].map((control) => ["btn", "sm"].every((name) => control.classList.contains(name)))).toEqual([true, true]);
    const own = readFileSync(join(__dirname, "..", "styles.css"), "utf8").replace(/\r\n/g, "\n");
    expect(own).toContain(".ob-get { white-space: nowrap; }");
  });

  test("Composio's card comes first: it asks to be connected with its apps' marks, opens its key page beside the field, and stays with a check once connected", () => {
    const composio = (over: Partial<ComposioView>): ComposioView => ({ ...emptyComposioView(), configured: false, ...over });
    const host = dom(servicesHTML(view({ composio: composio({}) })));
    expect(host.querySelector('.ob-composio [data-item="composio"].wide [data-ob="composio-open"]')!.textContent).toBe("Connect");
    expect(host.querySelector(".ob-composio .ds")!.textContent).toBe(t("onboarding.composioLine"));
    expect(host.querySelectorAll('.ob-composio .ob-marks[aria-hidden="true"] .mono:not(:has(.logo-generic))')).toHaveLength(4);
    expect(host.querySelector('.ob-composio [data-act="open-url"]')).toBeNull();
    expect(host.querySelector(".ob-composio")!.compareDocumentPosition(host.querySelector("[data-ob-services]")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(host.querySelector("[data-ob-services-title]")!.textContent).toBe("Works without Composio");
    const entering = dom(servicesHTML(view({ composio: composio({ entering: true, error: "That key was refused" }) })));
    expect(entering.querySelector('#ob-composio-input[type="password"]')!.getAttribute("aria-invalid")).toBe("true");
    expect(entering.querySelector<HTMLElement>('.ob-aside-act > button[data-act="open-url"]')!.dataset.url).toBe("https://dashboard.composio.dev/~/project/settings/api-keys");
    expect(entering.querySelector(".ob-aside-act")!.textContent).toBe("Open Composio");
    expect(entering.querySelector(".ob-marks")).toBeNull();
    expect(entering.querySelector('[data-ob="composio-paste"]')).not.toBeNull();
    expect(entering.querySelector('[data-ob="composio-cancel"]')).not.toBeNull();
    expect(entering.querySelector('.ob-composio [data-item="composio"] .ob-ctl > .ob-err[role="alert"]')!.textContent).toBe("That key was refused");
    expect(entering.querySelector(".ob-composio .dot, .ob-composio .ob-alert")).toBeNull();
    const busy = dom(servicesHTML(view({ composio: composio({ entering: true, busy: true }) })));
    expect(busy.querySelector<HTMLButtonElement>('[data-ob="composio-paste"]')!.disabled).toBe(true);
    const set = dom(servicesHTML(view({ composio: composio({ configured: true }) })));
    expect(set.querySelector('.ob-composio [data-item="composio"].on .ob-tick')!.getAttribute("aria-label")).toBe("Connected");
    expect(set.querySelector(".ob-composio .ds")!.textContent).toBe(t("onboarding.composioDone"));
    expect(set.querySelector(".ob-composio button, .ob-composio input, .ob-composio .ob-marks")).toBeNull();
    expect(set.querySelector("[data-ob-services-title]")!.textContent).toBe("Popular");
    expect(dom(servicesHTML(view({ composio: emptyComposioView() }))).querySelector(".ob-composio")).toBeNull();
  });

  test("a search finds every app whatever it asks: a key opens the store's form, an own server is typed in its tile", () => {
    const list = [service("gmail", "Gmail"), service("sentry", "Sentry", { needs: "key", source: "composio" }), ...ownServerApps()];
    const state = (over = {}) => ({ ...pendingServices, services: list, ...over });
    expect(items(dom(servicesHTML(state())))).toEqual(["gmail"]);
    const found = dom(servicesHTML(state({ query: "n8n" })));
    expect(items(found)).toEqual(["n8n"]);
    expect(found.querySelector("[data-ob-services-title]")).toBeNull();
    expect(found.querySelector('[data-item="n8n"] .ds')!.textContent).toBe("Needs your own server");
    expect(found.querySelector('[data-item="n8n"] [data-ob="server-open"][data-service="n8n"]')!.textContent).toBe("Add");
    expect(dom(servicesHTML(state({ query: "sentry" }))).querySelector('[data-item="sentry"] [data-ob="conn-setup"][data-service="sentry"]')).not.toBeNull();
    const open = dom(servicesHTML(state({ query: "n8n", server: { id: "n8n", busy: false, error: "Enter an address" } })));
    expect(open.querySelector('[data-item="n8n"].wide #ob-server-url')!.getAttribute("aria-invalid")).toBe("true");
    expect(open.querySelector('#ob-server-token[type="password"]')).not.toBeNull();
    expect(open.querySelector('[data-ob="server-add"]')).not.toBeNull();
    expect(open.querySelector('[data-ob="server-cancel"]')).not.toBeNull();
    expect(open.querySelector('[data-item="n8n"] .ob-ctl > .ob-err[role="alert"]')!.textContent).toBe("Enter an address");
    expect(open.querySelector(".dot, .ob-alert")).toBeNull();
  });

  test("while one login is open it can be cancelled and the others wait", () => {
    const host = dom(servicesHTML(view({ waiting: "gmail" })));
    expect(host.querySelector('[data-item="gmail"] [data-ob="conn-cancel"]')).not.toBeNull();
    expect(host.querySelector('button.ob-tile[data-item="slack"]')!.hasAttribute("disabled")).toBe(true);
    const line = host.querySelector('[data-item="gmail"] .ds.is-state')!;
    expect(line.getAttribute("title")).toBe(line.textContent);
  });

  test("providers that cannot be read are one card with Retry in the place of their tiles", () => {
    const host = dom(toolsHTML(accounts(), { ...emptyProvidersView(), state: "failed" }));
    const card = host.querySelector("[data-ob-tools]")!.lastElementChild!;
    expect(card.matches('.empty-card.unread-card[role="alert"]')).toBe(true);
    expect(card.querySelector("span")!.textContent).toBe(t("providers.unread"));
    expect(card.previousElementSibling!.matches("h3.ob-section")).toBe(true);
    expect(card.querySelector<HTMLElement>("button")!.dataset.pv).toBe("retry");
    expect(host.querySelector('[data-ob-group="official"]')).toBeNull();
  });

  test("a managed app's tile can stop waiting too", () => {
    const host = dom(servicesHTML(view({ services: [service("gmail", "Gmail", { source: "composio" })], waiting: "gmail" })));
    expect(host.querySelector('[data-ob="conn-cancel"]')!.hasAttribute("disabled")).toBe(false);
  });

  test("loading shows a spinner, a failure offers another try, a login that failed is told", () => {
    expect(dom(servicesHTML({ ...pendingServices, services: "loading" })).querySelector(".spin")).not.toBeNull();
    expect(dom(servicesHTML({ ...pendingServices, services: "failed" })).querySelector('[data-ob="conn-reload"]')).not.toBeNull();
    const told = dom(servicesHTML(view({ services: [service("gmail", "Gmail"), service("slack", "Slack", { needs: "key" }), service("notion", "Notion")], failed: { id: "gmail", words: "The sign-in did not finish" } })));
    expect([...told.querySelectorAll('[role="alert"]')].map(el => [el.closest<HTMLElement>(".ob-tile")?.dataset.item, el.textContent])).toEqual([["gmail", "The sign-in did not finish"]]);
    expect(told.querySelector("[data-ob-services-list]")!.lastElementChild!.hasAttribute("data-ob-services")).toBe(true);
    const keyed = dom(servicesHTML(view({ services: [service("slack", "Slack", { needs: "key" })], query: "slack", failed: { id: "slack", words: "The sign-in did not finish" } })));
    expect(keyed.querySelector('[data-item="slack"] .ds.is-failed[role="alert"]')?.textContent).toBe("The sign-in did not finish");
    expect(dom(servicesHTML({ ...pendingServices, services: "loading" })).querySelector(".ob-find")).toBeNull();
  });

  test("the search narrows the tiles by name or id, ignoring case and spaces, and says when none match", () => {
    const list = [service("gmail", "Gmail"), service("googlecalendar", "Google Calendar"), service("notion", "Notion")];
    expect(matchServices(list, "").map((s) => s.id)).toEqual(["gmail", "googlecalendar", "notion"]);
    expect(matchServices(list, " GOOGLE cal ").map((s) => s.id)).toEqual(["googlecalendar"]);
    expect(matchServices(list, "mail").map((s) => s.id)).toEqual(["gmail"]);
    const host = dom(servicesHTML({ ...pendingServices, services: list, query: "notion" }));
    expect(items(host)).toEqual(["notion"]);
    expect(host.querySelector<HTMLInputElement>("#ob-find")!.value).toBe("notion");
    const none = dom(`<div>${serviceTilesHTML({ ...pendingServices, services: list, query: "zzz" })}</div>`);
    expect(none.querySelector(".ob-tile")).toBeNull();
    expect(none.querySelector(".ob-state")!.textContent).toBe("No service matches");
  });
});

describe("step 3: the abilities", () => {
  test("are Settings › Tools' own rows under the step's title", () => {
    const host = dom(abilitiesHTML('<section class="sgroup svc" data-svc-section><h2>Services</h2><div class="cs-list"></div></section>'));
    expect(host.querySelectorAll("h2")).toHaveLength(2);
    expect(host.querySelector("[data-ob-abilities] [data-svc-section]")).not.toBeNull();
    expect(host.querySelector('button[role="switch"][data-ob="ability"]')).toBeNull();
  });
});

test("in the fixed first-run window the card fills it, so the language menu stands on the window's margin at any zoom", () => {
  const styles = readFileSync(join(__dirname, "..", "styles.css"), "utf8");
  expect(styles).toMatch(/^:root\[data-window-fixed\] \.ob-card \{ width: 100%; height: 100%; /m);
  expect(styles).toMatch(/^\.ob-lang \{ position: absolute; top: var\(--sp-4\); left: var\(--sp-4\); /m);
});

test("the first run keeps its measured sizes", () => {
  const styles = readFileSync(join(__dirname, "..", "styles.css"), "utf8");
  for (const sized of [
    /^\.ob-card \{[^}]*width: min\(1080px, 100%\); height: min\(720px, 100%\);/m,
    /^\.ob-col \{[^}]*width: min\(100%, 640px\);/m,
    /^\.ob\[data-step="welcome"\] \.ob-col \{[^}]*width: min\(100%, 440px\);/m,
    /^\.ob\[data-step="slime"\] \.ob-col \{ width: min\(100%, 520px\); \}/m,
    /^\.ob\[data-step="abilities"\] \.ob-col \{ width: min\(100%, 560px\); \}/m,
    /^\.ob:is\(\[data-step="tools"\], \[data-step="services"\]\) \.ob-col \{ width: min\(100%, 900px\); \}/m,
    /^\.ob-grid \{[^}]*minmax\(256px, 1fr\)\); gap: var\(--sp-2\); \}/m,
    /^\.ob-tile \{[^}]*grid-template-columns: 36px minmax\(0, 1fr\) auto;[^}]*min-height: 60px;/m,
    /^\.ob-ic \{[^}]*width: 36px; height: 36px;/m,
    /^\.ob-foot \.ob-pair \{ --ob-round: 48px;/m,
  ]) expect(styles).toMatch(sized);
});

test("keeps a step's title one size at every height, the way back grey and a way on that cannot be pressed faded", () => {
  const styles = readFileSync(join(__dirname, "..", "styles.css"), "utf8").replace(/\r\n/g, "\n");
  expect(styles.match(/^\s*\.ob-col > h2 \{[^}]*font-size/gm)).toBeNull();
  for (const rule of [
    /^\.ob-foot \.ob-pair \.btn\.icon\.ob-prev \{ background: var\(--fill\); \}/m,
    /^\.ob-foot \.ob-pair \.btn\.icon\.ob-prev:hover:not\(:disabled\) \{ background: var\(--fill-hover\); \}/m,
    /^\.ob-foot \.ob-pair \.btn\.icon\.ob-go:disabled \{ background: color-mix\(in srgb, var\(--accent\) 20%, transparent\); color: var\(--text-3\); \}/m,
  ]) expect(styles).toMatch(rule);
});

test("the buttons beside a tile's fields stand as high as the fields", () => {
  const css = readFileSync(join(__dirname, "..", "styles.css"), "utf8").replace(/\r\n/g, "\n");
  expect(css).toContain(".ob-tile.entry > .ob-ctl:has(> .field) > .btn { min-height: var(--h-field); }");
});

describe("failures in the guide stand on their own tile", () => {
  test("a CLI that did not connect and a ChatGPT sign-in that failed are said on those tiles only", () => {
    const host = dom(toolsHTML(accounts({ failed: "codex", chatgptError: "Sign-in did not finish" })));
    expect([...host.querySelectorAll('[role="alert"]')].map(el => [el.closest("[data-item]")!.getAttribute("data-item"), el.textContent, el.classList.contains("is-failed")]))
      .toEqual([["chatgpt", "Sign-in did not finish", true], ["codex", t("brains.rowFailed"), true]]);
    expect(host.querySelector(".ob-alert")).toBeNull();
  });
});
