import { keepView } from "./repaint";
import { deferRepaint } from "./composition";
import { rememberLayerBack } from "./nav-history";
import { bindNavLayer } from "./nav-layers";
import "./composer-brain.css";
import * as api from "./api";
import { t } from "./i18n";
import {
  chooserSources, effortOf, effortSliderHTML, modelPickerHTML, modelPickerSelection, modelRefWith, moveEffortSlider, offersEffort, orderedEfforts, pickerModelsFor, buttonFaceHTML,
  sourceMarkHTML, concreteModel, chooserPrice, usableFor, reasonText, fitFor, effortText, refsOf, sourceConnected, holdsCurrent, connectionSource, type ChooserSource, type ModelPickerLook,
} from "./model-picker";
import { knownCatalog, knownClis, rememberCatalog, rememberClis } from "./brain-lists";
import { RAPHAEL_ID } from "./members";
import type { BrainSettings, CatalogModel, ChatGptStatus, CliBrain, MainEvent, Member, ModelCatalog, ModelProvider } from "./types";
import { CHECK, btn, closeMenu, closeMenuAndFocus, esc, ico, backButton, openPopover, patchHTML, placeMenu, toaster } from "./ui";
import { describeError } from "./format";
import { optionalRead } from "./startup-reads";
import { findsName } from "./find-match";

const SEARCH_FROM = 12;
const GROUPS = ["subscriptions", "api", "local"] as const;
const MODEL_WAIT_TRIES = 20, MODEL_WAIT_MS = 2000;
const PICKED = "raphael:member-model";
const CHANGES: readonly MainEvent["type"][] = ["SettingsChanged", "BrainsChanged", "ProvidersChanged"];
type View = "now" | "models" | "sources";
const defaultLevel = (model: CatalogModel): string => model.default_effort ?? orderedEfforts(model.reasoning_efforts ?? [])[0] ?? "";

export interface ComposerBrainHost {
  onEvent?: (handler: (event: MainEvent) => void) => unknown;
  changed?: () => void;
}

const addSourceHTML = (cls: string): string =>
  btn(`${ico("plus")}<span>${esc(t("providers.add"))}</span>`, cls, ' data-missing-repair="models" data-missing-resource="connect"');

export function mountComposerBrain(slot: HTMLElement, member: () => Member, host: ComposerBrainHost = {}): { draw(): void; reload(): void; answerChosen(): boolean | undefined; fastOff(): string; destroy(): void } {
  let catalog: ModelCatalog | null = knownCatalog(), clis: CliBrain[] = knownClis(), answerModel = "", settingsRead = false, generation = 0;
  let providers: ModelProvider[] | undefined, chatgpt: ChatGptStatus | null | undefined;
  let menu: HTMLElement | null = null, source = "", query = "", view: View = "now";
  let modelTries = 0, modelTimer: ReturnType<typeof setTimeout> | undefined;
  let paintedWho: string | null = null, paintedDepth: string | null = null, paintedBody: string | null = null;
  let favorites: readonly string[] = [], fastMembers: readonly number[] = [];
  const wanted = new Map<number, { model: string }>(), refusals = new Map<number, number>();

  const look = (): ModelPickerLook => {
    const who = member(), own = wanted.get(who.id)?.model ?? ((who.id !== RAPHAEL_ID && who.model) || answerModel);
    return { role: "answer", current: own, catalog, clis, providers, chatgpt, label: t("members.brain"), key: "composer-brain" };
  };
  const chosen = (): { model: CatalogModel | undefined; effort: string } => {
    const o = look(), models = pickerModelsFor(o);
    const model = models.find(item => item.id === concreteModel(o, models));
    const stored = effortOf(o.current, models);
    return { model, effort: stored && offersEffort(model, stored) ? stored : model?.default_effort ?? "" };
  };

  const fastSource = (): CliBrain | undefined => clis.find(cli => cli.id === chosen().model?.id.split(":")[1]);
  const fastOn = (): boolean => !!chosen().model?.fast && fastMembers.includes(member().id);
  const fastRuns = (): boolean => fastOn() && !fastSource()?.fast_off;

  function paintButton(): void {
    const button = slot.querySelector<HTMLButtonElement>(".mp-trigger");
    if (!button) return;
    const face = buttonFaceHTML(look()), { model, effort } = chosen();
    const level = model?.reasoning_efforts?.length && effort ? effortText(effort) : "";
    const persistent = effort === "persistent", fast = fastRuns();
    const label = [face.label, level, fast ? t("chooser.fast") : ""].filter(Boolean).join(" · ");
    const stamp = JSON.stringify([face.inner, label, persistent, fast]);
    if (button.dataset.painted === stamp) return;
    button.dataset.painted = stamp;
    button.innerHTML = face.inner;
    button.setAttribute("aria-label", label);
    if (!look().current.split("?effort=")[0]) { const nameEl = button.querySelector(".mp-tname"); if (nameEl) nameEl.textContent = t("models.choose"); }
    if (fast) button.querySelector(".mp-ttext")?.insertAdjacentHTML("beforebegin", `<span class="cb-zap" aria-hidden="true">${ico("zap")}</span>`);
    if (level) button.querySelector(".mp-ttext")?.insertAdjacentHTML("afterend", `<span class="mp-tlevel"${persistent ? " data-persistent" : ""}>${esc(level)}</span>`);
  }

  function toggleFast(): void {
    const id = member().id;
    const next = fastMembers.includes(id) ? fastMembers.filter(item => item !== id) : [...fastMembers, id];
    fastMembers = next;
    generation++;
    paintButton(); paintMenu(); host.changed?.();
    const opened = menu;
    void api.settingsSet("fast_members", next).catch(error => refused(opened, error));
  }

  function refused(opened: HTMLElement | null, error: unknown): void {
    if (opened && opened === menu) closeMenuAndFocus(slot.querySelector<HTMLElement>(".mp-trigger")!);
    toaster.info(describeError(error), slot.closest<HTMLElement>(".composer") ?? undefined);
    void reload();
  }

  const fastOff = (): string => (fastOn() && fastSource()?.fast_off) || "";

  function fastTip(): string {
    return fastOff() ? t("chooser.fast") : `${t("chooser.fast")}\n${t(fastSource()?.id === "claude" ? "chooser.fastBilled" : "chooser.fastPlan")}`;
  }

  let modelWrites = Promise.resolve();
  async function write(who: Member, model: string): Promise<void> {
    if (who.id !== RAPHAEL_ID) { await api.membersUpdate(who.id, { model }); return; }
    const result = await api.settingsSet("agent_model", model);
    answerModel = result.settings.agent_model ?? model;
  }

  function save(model: string, then?: () => void): void {
    const who = member(), opened = menu, choice = { model }, refusedBefore = refusals.get(who.id) ?? 0;
    wanted.set(who.id, choice);
    generation++;
    paintButton(); paintMenu();
    modelWrites = modelWrites.then(async () => {
      if ((refusals.get(who.id) ?? 0) !== refusedBefore) return;
      try {
        await write(who, model);
        if (who.id !== RAPHAEL_ID) who.model = model;
        if (wanted.get(who.id) === choice) wanted.delete(who.id);
        if (member().id === who.id) {
          generation++;
          if (who.id !== RAPHAEL_ID) member().model = model;
          if (opened === menu) then?.();
        }
        paintButton(); paintMenu(); host.changed?.();
        window.dispatchEvent(new Event(PICKED));
      } catch (error) {
        refusals.set(who.id, refusedBefore + 1);
        wanted.delete(who.id);
        refused(opened, error);
      }
    });
  }

  function starred(): CatalogModel[] {
    const all = pickerModelsFor(look());
    const seen = new Set<string>();
    return favorites.flatMap(id => all.filter(row => refsOf(row).includes(id) && usableFor(row, "answer"))).filter(row => !seen.has(row.id) && !!seen.add(row.id));
  }

  function answering(): ChooserSource[] {
    const o = look(), sources = chooserSources(o);
    return GROUPS.flatMap(group => sources.filter(item => item.group === group && (item.cli?.available || item.models.length || holdsCurrent(o, item))));
  }

  function currentSource(sources: ChooserSource[]): ChooserSource | undefined {
    const { model } = chosen();
    const o = look();
    return sources.find(item => holdsCurrent(o, item)) ?? sources.find(item => model && item.models.some(row => row.id === model.id)) ?? (o.current ? undefined : sources[0]);
  }

  function rowsOf(item: ChooserSource): CatalogModel[] {
    const now = chosen().model?.id, liked = starred().filter(row => item.models.some(other => other.id === row.id));
    const head = [...liked, ...item.models.filter(row => row.id === now && !liked.some(other => other.id === now))];
    const order = item.group === "subscriptions" ? item.models : [...item.models].sort((a, b) => (b.created_at_ms ?? 0) - (a.created_at_ms ?? 0));
    const rest = order.filter(row => !head.some(other => other.id === row.id));
    return [...head, ...rest.filter(row => usableFor(row, "answer")), ...rest.filter(row => !usableFor(row, "answer"))];
  }

  function rowsHTML(item: ChooserSource | undefined): string {
    const all = pickerModelsFor(look()), checked = chosen().model?.id;
    const row = (model: CatalogModel): string => {
      const words = !usableFor(model, "answer") ? reasonText(fitFor(model, "answer").reason) || t("missing.modelFormat") : chooserPrice(model, all, "answer");
      return `<button type="button" role="radio" class="cb-row" data-model="${esc(model.id)}" aria-checked="${model.id === checked}"${usableFor(model, "answer") ? "" : " disabled"}>` +
        `<span class="cb-name"><b>${esc(model.name)}</b>${words ? `<small>${esc(words)}</small>` : ""}</span>${model.id === checked ? `<span class="cb-check" aria-hidden="true">${CHECK}</span>` : ""}</button>`;
    };
    const empty = `<p class="cb-empty">${esc(t("chooser.empty"))}</p>`;
    if (!item) return empty;
    if ((item.cli || item.group === "subscriptions") && !item.models.length) {
      return modelTries < MODEL_WAIT_TRIES ? `<p class="cb-empty" role="status">${esc(t("chooser.readingModels"))}</p>`
        : `<div class="cb-empty"><p>${esc(t("chooser.modelsFailed"))}</p><button type="button" class="btn sm" data-cb-act="retry">${esc(t("page.retry"))}</button></div>`;
    }
    if (query.trim()) return item.models.filter(model => findsName([model.name, model.provider, model.id], query)).map(row).join("") || empty;
    return rowsOf(item).map(row).join("") || empty;
  }

  const headHTML = (title: string): string =>
    `<header class="cb-head">${backButton(t("chooser.back"), ' data-cb-act="back"', "cb-back")}<h3>${title}</h3></header>`;

  function modelsHTML(sources: ChooserSource[]): string {
    const item = sources.find(row => row.id === source);
    const title = item ? `<button type="button" class="menu-action cb-switch" data-cb-act="sources" aria-label="${esc(t("chooser.switchSource", { p0: item.name }))}">${sourceMarkHTML(item)}<span>${esc(item.name)}</span>${ico("down")}</button>`
      : `<span>${esc(t("chooser.title"))}</span>`;
    return headHTML(title) +
      ((item?.models.length ?? 0) > SEARCH_FROM || query ? `<label class="lang-search">${ico("search")}<input type="search" class="cb-search" autocomplete="off" spellcheck="false" aria-label="${esc(t("chooser.search"))}" placeholder="${esc(t("chooser.search"))}" value="${esc(query)}"></label>` : "") +
      `<div class="cb-list" role="radiogroup" aria-label="${esc(t("chooser.title"))}">${rowsHTML(item)}</div>`;
  }

  function sourcesHTML(sources: ChooserSource[]): string {
    const now = currentSource(sources)?.id, o = look();
    const rows = sources.map(item => {
      const words = sourceConnected(o, item) ? t(item.group === "subscriptions" ? "brains.subscription" : item.group === "local" ? "providers.local" : "providers.apiKey") : t("chooser.off", { p0: item.name });
      return `<button type="button" class="menu-action cb-source" data-cb-source="${esc(item.id)}" aria-pressed="${item.id === now}">${sourceMarkHTML(item)}` +
        `<span class="cb-name"><b>${esc(item.name)}</b><small${sourceConnected(o, item) ? "" : ' class="is-off"'}>${esc(words)}</small></span>` +
        `${item.id === now ? `<span class="cb-check" aria-hidden="true">${CHECK}</span>` : ""}</button>`;
    }).join("");
    return headHTML(`<span>${esc(t("chooser.rail"))}</span>`) + `<div class="cb-list cb-sources">${rows}</div>` + addSourceHTML("cb-add");
  }

  function depthHTML(): string {
    if (modelPickerSelection(look()).off) return "";
    const { model, effort } = chosen(), levels = model?.reasoning_efforts ?? [];
    if (!levels.length && !model?.persistent) return "";
    const on = effort === "persistent";
    const persist = model?.persistent
      ? `<button type="button" class="menu-action cb-persist" data-cb-act="persistent" aria-pressed="${on}" aria-label="${esc(t("chooser.persistent"))}" title="${esc(`${t("chooser.persistent")}\n${t("chooser.persistentNote")}`)}">${ico("infinity")}</button>`
      : "";
    return `<div class="cb-ruler">${effortSliderHTML(on ? [] : levels, on ? "" : effort, false)}${persist}</div>`;
  }

  function fastHTML(): string {
    return chosen().model?.fast && settingsRead
      ? `<button type="button" class="menu-action cb-fast${fastOn() && !fastRuns() ? " is-off" : ""}" data-cb-act="fast" aria-pressed="${fastOn()}" aria-label="${esc(t("chooser.fast"))}" title="${esc(fastTip())}">${ico("zap")}</button>`
      : "";
  }

  function levelHTML(): string {
    const { model, effort } = chosen();
    if (!model?.reasoning_efforts?.length && effort !== "persistent") return "";
    return `<span class="cb-effort">${effort ? esc(effortText(effort)) : ""}</span>`;
  }

  function resetHTML(): string {
    const { model, effort } = chosen();
    if (!model || !effort || effort === defaultLevel(model) || (!model.reasoning_efforts?.length && effort !== "persistent")) return "";
    return `<button type="button" class="menu-action cb-reset" data-cb-act="reset" aria-label="${esc(t("chooser.reset"))}" title="${esc(t("chooser.reset"))}">${ico("rotateCounterClockwise")}</button>`;
  }

  function togglePersistent(): void {
    const { model, effort } = chosen();
    if (model) save(modelRefWith(model, effort === "persistent" ? defaultLevel(model) : "persistent"));
  }

  function nowHTML(sources: ChooserSource[]): string {
    if (!sources.length) {
      return `<div class="cb-none"><b>${esc(t("chooser.noSource"))}</b><small>${esc(t("chooser.noSourceNote"))}</small>${addSourceHTML("pri sm cb-add-first")}</div>`;
    }
    const o = look(), { name, off, source: words, connection = "" } = modelPickerSelection(o), item = off ? connectionSource(o, connection) : currentSource(sources);
    const mark = sourceMarkHTML(item ?? { id: "", name: "", kind: "", group: "api", models: [] });
    return `<div class="cb-now-top">` +
      (off ? `<button type="button" class="menu-action cb-src" data-cb-act="sources" aria-label="${esc(t("chooser.rail"))}">${mark}</button>` : fastHTML()) +
      `<button type="button" class="menu-action cb-pick" data-cb-act="models">` +
      (off ? "" : levelHTML()) +
      `<span class="cb-pick-name">${off ? "" : mark}<span class="cb-pick-model">${esc(o.current.split("?effort=")[0] ? name : t("chooser.title"))}</span>${ico("right")}</span>` +
      (off ? `<small class="is-off">${esc(words)}</small>` : "") +
      `</button>${off ? "" : resetHTML()}</div>` +
      (off ? btn(esc(t("providers.connect")), "pri sm cb-connect", ` data-missing-repair="models" data-missing-resource="${esc(connection)}"`) : "");
  }

  function waitForModels(sources: ChooserSource[]): void {
    clearTimeout(modelTimer);
    const item = sources.find(row => row.id === source);
    if (!menu?.isConnected || view !== "models" || !item?.cli?.available || item.models.length || modelTries >= MODEL_WAIT_TRIES) return;
    modelTimer = setTimeout(() => { modelTries++; void reload(); }, MODEL_WAIT_MS);
  }

  function paintMenu(): void {
    if (!menu?.isConnected || deferRepaint(paintMenu, menu)) return;
    const sources = answering();
    if (!sources.some(row => row.id === source)) source = (currentSource(sources) ?? sources[0])?.id ?? "";
    const held = document.activeElement instanceof HTMLElement && menu.contains(document.activeElement) ? document.activeElement : null;
    const heldKey = held?.dataset.cbAct ? `[data-cb-act="${CSS.escape(held.dataset.cbAct)}"]` : held?.matches(".mc-range") ? ".mc-range" : held?.dataset.cbSource !== undefined ? `[data-cb-source="${CSS.escape(held.dataset.cbSource)}"]` : held?.dataset.model !== undefined ? `[data-model="${CSS.escape(held.dataset.model)}"]` : held?.matches(".cb-search") ? ".cb-search" : null;
    const body = menu.querySelector<HTMLElement>(".cb-body")!;
    const sameList = body.dataset.view === view && body.dataset.source === source;
    const restore = keepView(menu, heldKey ?? "", sameList ? [".cb-list"] : []);
    body.dataset.view = view;
    body.dataset.source = source;
    body.hidden = view === "now";
    const now = menu.querySelector<HTMLElement>(".cb-now")!;
    now.hidden = view !== "now";
    now.toggleAttribute("data-fast", fastRuns());
    now.toggleAttribute("data-persistent", chosen().effort === "persistent");
    const listing = view === "models" ? modelsHTML(sources) : view === "sources" ? sourcesHTML(sources) : "";
    if (listing !== paintedBody) body.innerHTML = paintedBody = listing;
    const who = nowHTML(sources), slider = sources.length ? depthHTML() : "";
    if (who !== paintedWho) menu.querySelector<HTMLElement>(".cb-now-who")!.innerHTML = paintedWho = who;
    if (slider !== paintedDepth) paintDepth(paintedDepth = slider);
    if (!restore() && heldKey) menu.querySelector<HTMLElement>(view === "now" ? ".cb-pick" : ".cb-back")?.focus({ preventScroll: true });
    placeMenu();
    markMore(menu.querySelector<HTMLElement>(".cb-list"));
    waitForModels(sources);
  }

  function paintDepth(html: string): void {
    const depth = menu!.querySelector<HTMLElement>(".cb-depth-slot")!;
    patchHTML(depth, html);
    const range = depth.querySelector<HTMLInputElement>(".mc-range");
    if (range) range.value = range.getAttribute("value")!;
  }

  function markMore(list: HTMLElement | null): void {
    list?.toggleAttribute("data-more", list.scrollTop + list.clientHeight < list.scrollHeight - 1);
  }

  let trail: { view: View; source: string }[] = [];
  function resetMenuViews(): void {
    view = "now";
    trail = [];
  }
  function visit(next: View, picked = source): void {
    trail.push({ view, source });
    source = picked;
    turnTo(next);
  }
  function open(button: HTMLButtonElement): void {
    source = ""; query = ""; modelTries = 0; view = "now"; paintedWho = paintedDepth = paintedBody = null;
    menu = openPopover(button, `<div class="cb-body" hidden></div><div class="cb-now"><div class="cb-now-who"></div><div class="cb-depth-slot"></div></div>`,
      { className: "menu cb-menu", role: "dialog", label: t("chooser.title"), placement: "above", navigation: { restore: () => () => { if (button.isConnected) open(button); } }, onClose: () => { menu = null; clearTimeout(modelTimer); } });
    resetMenuViews();
    bindNavLayer(menu, back, { active: () => view !== "now" });
    menu.addEventListener("click", click);
    menu.addEventListener("input", input);
    menu.addEventListener("change", change);
    menu.addEventListener("scroll", event => { if ((event.target as Element).matches(".cb-list")) markMore(event.target as HTMLElement); }, true);
    paintMenu();
    menu.querySelector<HTMLElement>(".mc-range:not(:disabled), .cb-pick, .cb-add-first")?.focus({ preventScroll: true });
    void reload();
  }

  function turnTo(next: View): void {
    view = next; query = "";
    paintMenu();
    const selected = next === "models" ? menu?.querySelector<HTMLElement>('.cb-list [aria-checked="true"]') : next === "sources" ? menu?.querySelector<HTMLElement>('.cb-source[aria-pressed="true"]') : null;
    selected?.scrollIntoView?.({ block: "nearest" });
    (selected ?? menu?.querySelector<HTMLElement>(next === "now" ? ".cb-pick" : ".cb-back"))?.focus({ preventScroll: true });
  }

  function back(): void {
    const step = trail[trail.length - 1];
    if (view === "now" || !step) return;
    const opened = view, selected = source;
    rememberLayerBack(() => {
      trail.pop(); source = step.source; turnTo(step.view);
      if (opened === "sources" && step.view === "models") menu?.querySelector<HTMLElement>(".cb-switch")?.focus({ preventScroll: true });
    }, () => {
      trail.push(step); source = selected; turnTo(opened);
    });
  }

  function click(event: Event): void {
    if ((event.target as Element).closest("[data-missing-repair]")) { setTimeout(closeMenu); return; }
    const target = (event.target as Element).closest<HTMLElement>("[data-cb-source], [data-model], [data-cb-act]");
    if (!target || (target as HTMLButtonElement).disabled) return;
    const act = target.dataset.cbAct;
    if (act === "back") { back(); return; }
    if (act === "models") { const sources = answering(); visit("models", (currentSource(sources) ?? sources[0])?.id ?? ""); return; }
    if (act === "sources") {
      const at = trail.findIndex(step => step.view === "sources");
      if (at > 0) trail.length = at - 1;
      visit("sources");
      return;
    }
    if (act === "retry") { modelTries = 0; paintMenu(); void reload("retry"); return; }
    if (act === "fast") { toggleFast(); return; }
    if (act === "persistent") { togglePersistent(); return; }
    if (act === "reset") { const { model } = chosen(); if (model) saveDepth(defaultLevel(model)); return; }
    if (target.dataset.cbSource !== undefined) {
      modelTries = 0;
      visit("models", target.dataset.cbSource);
      return;
    }
    if (target.dataset.model === undefined) return;
    const row = pickerModelsFor(look()).find(item => item.id === target.dataset.model);
    if (!row) return;
    const { effort } = chosen(), levels = row.reasoning_efforts ?? [];
    save(modelRefWith(row, levels.includes(effort) ? effort : row.default_effort ?? orderedEfforts(levels)[0] ?? ""), resetMenuViews);
  }

  function saveDepth(effort: string): void {
    const { model } = chosen();
    if (model) save(modelRefWith(model, effort));
  }

  function input(event: Event): void {
    const field = event.target as HTMLInputElement;
    if (field.matches(".cb-search")) {
      query = field.value;
      const list = menu?.querySelector<HTMLElement>(".cb-list");
      if (list) { list.innerHTML = rowsHTML(answering().find(row => row.id === source)); paintedBody = null; placeMenu(); markMore(list); }
    } else if (field.matches(".mc-range")) {
      const level = moveEffortSlider(field), title = menu?.querySelector<HTMLElement>(".cb-effort");
      if (title && level) title.textContent = effortText(level);
    }
  }

  function change(event: Event): void {
    const field = event.target as HTMLInputElement;
    if (field.matches(".mc-range")) saveDepth(moveEffortSlider(field));
  }

  function draw(): void {
    if (!slot.querySelector(".mp-trigger")) {
      slot.innerHTML = modelPickerHTML(look());
      const button = slot.querySelector<HTMLButtonElement>(".mp-trigger")!;
      button.setAttribute("aria-haspopup", "dialog");
      button.addEventListener("click", event => {
        event.stopPropagation();
        if (menu?.isConnected) closeMenu(); else open(button);
      });
    }
    paintButton();
    paintMenu();
  }

  async function reload(mode: "normal" | "optional" | "retry" = "normal"): Promise<void> {
    const mine = ++generation;
    const optional = <T>(method: string): Promise<T> => mode === "optional" ? optionalRead(() => api.core<T>(method)) : api.core<T>(method);
    const [catalogResult, cliResult, settingsResult, providersResult, chatgptResult] = await Promise.allSettled([
      optional<ModelCatalog>("models.catalog"),
      mode === "retry" ? api.brainsCli(true) : optional<{ clis: CliBrain[] }>("brains.cli"),
      api.core<{ settings: BrainSettings }>("settings.get"),
      optional<{ providers: ModelProvider[] }>("providers.list"),
      optional<ChatGptStatus>("chatgpt.status"),
    ]);
    if (mine !== generation) return;
    if (catalogResult.status === "fulfilled" && Array.isArray(catalogResult.value?.llm)) { catalog = catalogResult.value; rememberCatalog(catalog); }
    if (cliResult.status === "fulfilled") { clis = cliResult.value?.clis ?? []; rememberClis(clis); }
    if (providersResult.status === "fulfilled" && Array.isArray(providersResult.value?.providers)) providers = providersResult.value.providers;
    if (chatgptResult.status === "fulfilled") chatgpt = chatgptResult.value ?? null;
    if (settingsResult.status === "fulfilled") {
      const settings = settingsResult.value?.settings;
      answerModel = settings?.agent_model ?? "";
      settingsRead = true;
      favorites = settings?.model_favorites?.answer ?? [];
      fastMembers = settings?.fast_members ?? [];
    }
    draw();
    host.changed?.();
  }
  const stopEvents = host.onEvent?.(event => { if (CHANGES.includes(event.type)) void reload("optional"); });
  window.addEventListener(PICKED, draw);
  draw(); void reload("optional");
  const answerChosen = (): boolean | undefined => settingsRead ? !!answerModel.split("?effort=")[0] : undefined;
  const destroy = (): void => {
    generation++;
    clearTimeout(modelTimer);
    if (typeof stopEvents === "function") stopEvents();
    window.removeEventListener(PICKED, draw);
    if (menu?.isConnected) closeMenu();
  };
  return { draw, reload: () => void reload(), answerChosen, fastOff, destroy };
}
