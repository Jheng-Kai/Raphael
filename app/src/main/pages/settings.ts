import { setReplySpeechEnabled } from "../reply-speech";
import { clearLayerForward, type NavStep } from "../nav-history";
import { closeLayerBack, bindLayerCancels, bindNavLayer, bindPageForward, keepEditedField } from "../nav-layers";

export function bindTabPages(root: ParentNode, reopen?: (key: string) => void): void {
  for (const page of root.querySelectorAll<HTMLElement>("[data-tab-page]")) {
    const back = page.querySelector<HTMLElement>("[data-page-back]");
    if (back) bindNavLayer(page, () => back.click(), { step: direction => direction === "back" && keepEditedField(page) });
  }
  bindPageForward(root, reopen);
}
import { openLanguagePicker } from "../language-picker";
import { openTimezoneMenu } from "../timezones";
import { knownCatalog, rememberCatalog } from "../brain-lists";
import { getLocale, isUiLocale, onLocaleChange, t } from "../i18n";
import { createOwnerControls } from "../owner-settings";

import { getVersion } from "@tauri-apps/api/app";
import * as api from "../api";
import "../member-panel.css";
import "../settings-polish.css";
import "../connections.css";
import "../services.css";
import "../providers.css";
import "../safety-rules.css";
import { createRules } from "../safety-rules";
import { createVault } from "../vault";
import { createSkillLibrary } from "../skill-library";
import { createConnections } from "../connections";
import { askInChat, askPending } from "../chat-ask";
import { RAPHAEL_ID } from "../members";
import { DICTATION_MODES, isDictationMode } from "../dictation";
import { describeError } from "../format";
import {
  type LanguageGroup,
  chooseLanguageVariant,
  languagePanelHTML,
  variantMenuHTML,
  languageSummary,
  toggleTranscriptionLanguage,
} from "../languages";
import { openShortcutEditor } from "../shortcut-editor";
import { speechInUse } from "../hotkey-recording";
import type { Dialog } from "../member-dialogs";
import { isTopLayer, registerDismissal } from "../dismissals";
import { type ModelPicker, type ModelPickerLook, type PickerRole, mountModelPicker, priceHTML, replacementNotices, splitEffort, withFavorite } from "../model-picker";
import { createServices } from "../services";
import { createCliBrains } from "../cli-brains";
import { createProviders } from "../providers";
import { mountUsageAnalytics, type UsageAnalyticsMount } from "../usage-analytics";
import { bindUsageReadings, createUsageAnalysis } from "../usage-analysis";
import { createUsageCap } from "../usage-cap";
import { MonitorSwitch } from "../monitor";
import type { AppContext, AudioDevices, BrainSettings, DeviceSettings, LocalModel, MainEvent, ModelCatalog, ModelRole, Page, PageArgument, SettingsPane, Status } from "../types";
import {
  type Choice,
  type MenuAction,
  closeMenu,
  closeSubmenus,
  copyButton,
  esc,
  menuIsOpenFor,
  openMenu,
  openMenuOnArrow,
  openPopover,
  placeMenu,
  selText,
  setMeter,
  swapHTML,
  toaster,
} from "../ui";
import { AUTO_MICROPHONE } from "../microphone";
import { optionalRead } from "../startup-reads";
import { markScrolled } from "../scroll-marks";
import {
  APPEARANCES,
  quickModels,
  quickPickerLook,
  WORKER_COST_CAPS,
  workerCostCap,
  MODEL_ROWS,
  mediaRowPrice,
  canonicalPane,
  PANES,
  STANDALONE_PANE,
  SIZES,
  type SettingsView,
  type UsageTab,
  limitOf,
  UI_LANGUAGES,
  languagesOf,
  loadingHTML,
  settingsMicrophones,
  modelPickerLook,
  visionPickerLook,
  paneHTML,
  paneListHTML,
  paneTitle,
  settingsCloseHTML,
  localView,
  priceTexts,
  priceMarkup,
  retentionChoices,
  retentionOf,
  sttEngine,
  sttModel,
} from "./settings-view";

interface FocusStop { focus(): void }

const RETENTION_VALUES = /^[1-9]\d*$/;

export function trapSettingsFocus(
  event: Pick<KeyboardEvent, "shiftKey" | "preventDefault">,
  items: readonly FocusStop[],
  focused: FocusStop | null,
  start: FocusStop | null = null,
): void {
  if (items.length === 0) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (event.shiftKey && (focused === first || (start !== null && focused === start))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && focused === last) {
    event.preventDefault();
    first.focus();
  }
}

export function ownsSettingsKey(target: Node | null, owners: readonly (Node | null | undefined)[], nowhere: readonly (Node | null)[]): boolean {
  if (target === null) return false;
  return nowhere.includes(target) || owners.some((owner) => owner?.contains(target) === true);
}

export function repaintKeepingFocus(list: HTMLElement, active: Element | null, paint: () => void): void {
  const pane = active !== null && list.contains(active) ? (active as HTMLElement).dataset?.pane : undefined;
  paint();
  if (pane !== undefined) list.querySelector<HTMLElement>(`[data-pane="${pane}"]`)?.focus();
}

interface MenuSpec { choices: Choice[]; current: string; pick: (value: string) => void; head?: string; actions?: MenuAction[] }

export interface SettingsPage extends Page {
  pane(): SettingsPane;
  preload(): Promise<void>;
  navView(): string;
  showNavView(pane: SettingsPane, key: string): void;
}
export function createSettings(app: AppContext): SettingsPage {
  const el = document.createElement("div");
  el.className = "modal-scrim";
  el.dataset.page = "settings";
  el.hidden = true;
  el.innerHTML =
    `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="set-title">` +
    `<nav class="modal-nav" aria-label="${esc(t("nav.settings"))}">` +
    `<div class="set-list"></div>` +
    `</nav>` +
    settingsCloseHTML() +
    `<div class="modal-bar" aria-hidden="true"><span></span></div>` +
    `<div class="modal-body"></div>` +
    `</div>`;
  const frame = el.querySelector<HTMLElement>(".modal")!;
  const barTitle = el.querySelector<HTMLElement>(".modal-bar > span")!;
  const body = el.querySelector<HTMLElement>(".modal-body")!;
  const followScroll = markScrolled(body, frame);
  const navList = el.querySelector<HTMLElement>(".set-list")!;
  let pane: SettingsPane = "general";
  let usageTab: UsageTab = "overview";
  const usageHost = document.createElement("div");
  usageHost.dataset.usageHost = "";
  let usage: UsageAnalyticsMount | null = null;
  let usageRefresh: Promise<void> | null = null;
  let usageAgain = false;

  let brain: BrainSettings | null = null;
  const ownerControls = createOwnerControls(settings => { brain = settings; if (visible) render(); });
  let hasKey = false;
  let openrouter: Status["openrouter"] | null = null;
  let spend: Status["spend"] | null = null;
  let catalog: ModelCatalog | "loading" | "failed" = "loading";
  let catalogLoads = 0;
  const pickers = new Map<PickerRole | "quick", ModelPicker>();
  let localModels: LocalModel[] | "loading" | "failed" = "loading";
  let localLoads = 0;
  let localDownload: { name: string; done: number; total: number } | null = null;
  let devices: AudioDevices | null = null;
  let altgr = false;
  let microphone: import("../types").MicrophonePermission | null = null;
  let accessibility: api.AccessNeeded | null = null;
  let keychainRefused = false;
  let keepAwake: boolean | null = null;
  let awakeSaving = false;
  let awakeAsk = 0;
  let version = "";
  let keysDialog: Dialog | null = null;
  let languageGroups: LanguageGroup[] | null = null;
  let languagePanel: HTMLElement | null = null;
  let searchingMicrophones = false;
  let visible = false;
  let readOnce = false, preloading = false, connectionsWarmed = false;
  let stopOutside = (): void => {};
  let loading = false;
  let loads = 0;
  const connections = createConnections({
    root: el,
    visible: () => visible && pane === "connections",
    redraw: () => render(),
    tryPrompt: (text) => app.go("agent", `draft:${text}`),
    askConnect: (slug, name) => { app.go("agent", "raphael"); askInChat(RAPHAEL_ID, `connect-app:${slug}`, name); },
    askIcon: (name) => {
      app.go("agent", "raphael");
      void api.agentAskText(t("mcp.iconRequest", { p0: name }), [], RAPHAEL_ID).catch((error) => toaster.info(describeError(error)));
    },
  });
  app.onEvent((event) => connections.followEvent(event));
  const rules = createRules({ visible: () => visible && pane === "safety", redraw: () => render() });
  const vault = createVault(el, () => { if (visible && pane === "safety") render(); }, () => { void connections.keyReplaced(); });
  const skillLibrary = createSkillLibrary(el, () => { if (visible && pane === "skills") render(); }, () => body, (words, attachments) => {
    if (askPending(RAPHAEL_ID, "import-skill")) return false;
    app.go("agent", "raphael");
    askInChat(RAPHAEL_ID, "import-skill", "", { words, attachments });
    return true;
  });
  const services = createServices({ root: el, visible: () => visible && pane === "tools", redraw: () => render(), brain: () => brain, changeSetting: (key, value) => changeBrain(key, value) });
  const cliBrains = createCliBrains({ visible: () => visible, redraw: () => render() });
  const providers = createProviders({ root: el, visible: () => visible && pane === "models", redraw: () => render() });
  const analysis = createUsageAnalysis({
    api: { usageAnalytics: (range) => api.usageAnalytics(range), usageByTool: (range) => api.usageByTool(range), membersList: () => api.membersList(getLocale()) },
    redraw: () => { if (visible && pane === "usage" && usageTab === "analysis") render(); },
  });
  bindUsageReadings(el);
  const cap = createUsageCap({ limit: () => limitOf(view()), save: (limit) => changeBrain("monthly_limit_usd", limit) });
  app.onEvent((event) => {
    providers.followEvent(event);
    skillLibrary.follow(event);
    if (event.type === "SettingsChanged") void api.settingsGet().then(result => { brain = result.settings; if (visible) render(); }, () => {});
    cliBrains.followEvent(event);
    if (event.type === "KeychainRefused" && !keychainRefused) { keychainRefused = true; if (visible && pane === "models") render(); }
    if (event.type === "ProvidersChanged") void loadCatalog(true);
    if (event.type === "QuotaChanged" && (backgroundRead || usageRefresh)) return;
    if (event.type === "ProvidersChanged" || event.type === "AgentTurn" || event.type === "QuotaChanged" || event.type === "RoutinesChanged" || event.type === "Dictation" && event.phase === "pasted") refreshUsage();
  });

  const view = (): SettingsView => ({
    pane, usageTab, analysis: analysis.view(), device: app.device(), brain, hasKey, openrouter, spend, catalog: typeof catalog === "object" ? catalog : knownCatalog() ?? catalog, devices, altgr, microphone, accessibility, keychainRefused, keepAwake, keepAwakeSaving: awakeSaving, version,
    languageGroups, now: Date.now(),
    connections: connections.view(), rules: rules.view(), vault: vault.view(), skillLibrary: skillLibrary.view(), services: services.view(), providers: providers.view(), cliBrains: cliBrains.view(), localModels, localDownload,
  });

  const searchAction = (anchor: HTMLElement): MenuAction => ({
    label: searchingMicrophones ? t("settings.searchingMicrophones") : t("action.refreshMicrophones"),
    icon: "refresh",
    busy: searchingMicrophones,
    run: () => void searchMicrophones(anchor),
  });

  const showMenu = (anchor: HTMLElement, menu: MenuSpec): void =>
    openMenu(anchor, menu.choices, menu.current, menu.pick, menu.head, menu.actions);

  const searchMenus: Record<string, (anchor: HTMLElement, query?: string) => void> = {
    "ui-language": (anchor, query) => openLanguagePicker(anchor, UI_LANGUAGES, view().device.ui_language, value => { if (isUiLocale(value)) void changeDevice({ ui_language: value }); }, undefined, query),
    "routine-timezone": (anchor, query) => openTimezoneMenu(anchor, brain?.routine_timezone ?? "", value => void changeBrain("routine_timezone", value), query),
  };

  function menuFor(k: string): MenuSpec | null {
    const v = view();
    const d = v.device;
    switch (k) {
      case "mic": {
        const anchor = el.querySelector<HTMLElement>('.sel[data-k="mic"]');
        return {
          choices: settingsMicrophones(v),
          current: d.microphone ?? AUTO_MICROPHONE,
          pick: (value) => void changeDevice({ microphone: value === AUTO_MICROPHONE ? null : value }),
          actions: anchor ? [searchAction(anchor)] : [],
        };
      }
      case "worker-cap":
        return {
          choices: WORKER_COST_CAPS,
          current: workerCostCap(v),
          pick: (value) => {
            const cap = Number(value);
            if (WORKER_COST_CAPS.some((c) => c.value === value) && cap !== (brain?.worker_cost_cap_usd ?? 0.2)) void changeBrain("worker_cost_cap_usd", cap);
          },
        };
      case "mode":
        return {
          choices: DICTATION_MODES,
          current: d.dictation_mode,
          pick: (value) => {
            if (isDictationMode(value) && value !== app.device().dictation_mode) void changeDevice({ dictation_mode: value });
          },
        };
      case "appearance":
        return {
          choices: APPEARANCES,
          current: d.appearance,
          pick: (value) => { if (APPEARANCES.some(c => c.value === value)) void changeAppearance(value); },
        };
      case "retention":
        return {
          choices: retentionChoices(v),
          current: retentionOf(v),
          pick: (value) => {
            if (RETENTION_VALUES.test(value) && value !== retentionOf(view())) void changeBrain("history_retention_days", Number(value));
          },
        };
      case "size":
        return {
          choices: SIZES,
          current: String(d.emblem_size),
          pick: (value) => {
            if (SIZES.some((c) => c.value === value) && value !== String(app.device().emblem_size)) {
              void changeDevice({ emblem_size: Number(value) as DeviceSettings["emblem_size"] });
            }
          },
        };
      default:
        return rules.menuFor(k) ?? connections.menuFor(k) ?? analysis.menuFor(k);
    }
  }

  function paintPrices(): void {
    const texts = priceTexts(view());
    el.querySelectorAll<HTMLElement>("[data-price]").forEach((node) => {
      node.innerHTML = priceMarkup(node.dataset.price ?? "", texts[node.dataset.price ?? ""] ?? "");
    });
  }

  function openAnchorKey(): string | undefined {
    const anchor = Array.from(el.querySelectorAll<HTMLElement>(".sel")).find(menuIsOpenFor);
    return anchor?.dataset.k;
  }

  let providersRead = false;
  async function loadProviders(force = false): Promise<void> {
    if (providersRead && !force) return;
    await providers.load();
    providersRead = providers.view().state === "ready";
  }
  const usageMount = (): UsageAnalyticsMount =>
    usage ??= mountUsageAnalytics(usageHost, { usageAllowances: api.usageAllowances, chatgptStatus: api.chatgptStatus, statusGet: api.statusGet, openExternalUrl: api.openExternalUrl });
  const REFRESH_REUSE_MS = 30_000;
  let backgroundRead: Promise<void> | null = null, backgroundReadAt = -Infinity;
  function refreshInBackground(): Promise<void> {
    if (backgroundRead) return backgroundRead;
    const first = usage === null, mount = usageMount();
    const others = Date.now() - backgroundReadAt >= REFRESH_REUSE_MS;
    const reading = (async () => {
      const results = await Promise.allSettled([others ? loadCatalog(true) : Promise.resolve(), others ? loadLocalModels() : Promise.resolve(), first ? mount.ready : mount.refresh()]);
      if (others && catalog !== "failed" && providers.view().state !== "failed" && results.every(result => result.status === "fulfilled")) backgroundReadAt = Date.now();
    })().finally(() => { backgroundRead = null; });
    backgroundRead = reading;
    return reading;
  }

  function refreshUsage(): void {
    if (!usage || !visible || pane !== "usage" || usageTab !== "overview") return;
    usageAgain = true;
    if (usageRefresh) return;
    const current = usage;
    usageRefresh = (async () => {
      await current.ready;
      while (usage === current && usageAgain && visible && pane === "usage" && usageTab === "overview") {
        usageAgain = false;
        await current.refresh().catch(() => {});
      }
    })().finally(() => { if (usage === current) usageRefresh = null; });
  }

  function render(): void {
    const active = document.activeElement as HTMLElement | null;
    const usageFocus = active && usageHost.contains(active) ? active : null;
    const focused = active?.dataset?.k;
    const focusedId = active?.id;
    const ownerFocus = active?.dataset?.owner;
    const caret = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? [active.selectionStart, active.selectionEnd] : [null, null];
    const ownerDrafts = Array.from(el.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-owner]:not(:disabled)')).filter(input => input === active).map(input => [input.dataset.owner!, input.value] as const);
    const capOpen = cap.open();
    const serviceDrafts = Array.from(el.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('.svc-card input, .pv-field input:not([type="file"]), .pv-field textarea')).filter(input => !input.disabled && input.value !== input.defaultValue).map((input) => [input.id, input.value] as const);
    const openK = openAnchorKey();
    const query = document.querySelector<HTMLInputElement>("#app-popover [data-choice-search]")?.value;
    const scroll = body.scrollTop;
    body.setAttribute("aria-busy", String(loading && pane !== "about"));
    usageHost.remove();
    if (pane === "safety") vault.keep();
    swapHTML(body, `<div class="set-content">${pane !== "about" && loading ? loadingHTML(view()) : paneHTML(view())}</div>`);
    const slot = body.querySelector<HTMLElement>("[data-usage-host]");
    if (slot) {
      slot.replaceWith(usageHost);
      if (usageFocus?.isConnected) usageFocus.focus({ preventScroll: true });
    }
    bindLayerCancels(body, '[data-act="key-cancel"]');
    const ruleField = body.querySelector<HTMLElement>("#rule-edit");
    if (ruleField) bindNavLayer(ruleField, rules.cancelEdit, { step: direction => { if (direction === "back") ruleField.focus(); return true; } });
    mountPickers();
    for (const [key, value] of ownerDrafts) {
      const input = el.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-owner="${key}"]`);
      if (input && !input.disabled) input.value = value;
    }
    if (ownerFocus) el.querySelector<HTMLElement>(`[data-owner="${ownerFocus}"]`)?.focus({ preventScroll: true });
    for (const [id, value] of serviceDrafts) {
      const input = id ? el.querySelector<HTMLInputElement>(`#${CSS.escape(id)}`) : null;
      if (input && !input.disabled) input.value = value;
    }
    body.scrollTop = scroll;
    const paged = body.querySelector(".page-bar") !== null;
    frame.toggleAttribute("data-paged", paged);
    barTitle.textContent = paged || body.querySelector("[data-stick]") ? "" : paneTitle(pane);
    followScroll();
    el.querySelectorAll<HTMLElement>("[data-pane]").forEach((b) => b.setAttribute("aria-current", b.dataset.pane === pane ? "page" : "false"));
    if ((el.dataset.standalone ?? "") !== (pane === STANDALONE_PANE ? pane : "")) {
      if (pane === STANDALONE_PANE) el.dataset.standalone = pane; else delete el.dataset.standalone;
    }

    if (focused) el.querySelector<HTMLElement>(`[data-k="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    else if (focusedId) el.querySelector<HTMLElement>(`#${CSS.escape(focusedId)}`)?.focus({ preventScroll: true });
    const back = document.activeElement;
    if (back !== active && (back instanceof HTMLInputElement || back instanceof HTMLTextAreaElement) && caret[0] !== null && caret[1] !== null && back.selectionStart !== null) back.setSelectionRange(Math.min(caret[0], back.value.length), Math.min(caret[1], back.value.length));
    if (openK) {
      const anchor = el.querySelector<HTMLElement>(`.sel[data-k="${openK}"]`);
      const menu = menuFor(openK);
      if (anchor && openK === "languages") openLanguages(anchor);
      else if (anchor && searchMenus[openK]) searchMenus[openK](anchor, query);
      else if (anchor && menu) showMenu(anchor, menu);
    }
    if (capOpen) cap.follow(body.querySelector<HTMLElement>('[data-act="usage-cap"]'));
    if (pane === "connections") connections.painted();
    if (pane === "skills") skillLibrary.painted();
    if (pane === "safety") vault.painted();
    const renderedPane = pane;
    bindTabPages(body, key => showPaneView(renderedPane, key));
  }

  function paintNav(): void {
    repaintKeepingFocus(navList, document.activeElement, () => { navList.innerHTML = paneListHTML(); });
    navList.querySelectorAll<HTMLElement>("[data-pane]").forEach((b) => b.setAttribute("aria-current", b.dataset.pane === pane ? "page" : "false"));
  }

  function translateNav(): void {
    el.querySelector(".modal-nav")!.setAttribute("aria-label", t("nav.settings"));
    for (const name of ["aria-label", "title"]) el.querySelector(".modal-x")!.setAttribute(name, t("common.close"));
    paintNav();
  }
  translateNav();

  function connectSource(role = ""): void {
    openPane("models");
    void loadProviders().then(() => { if (visible) providers.openRepair(role ? `connect:${role}` : "connect"); });
  }

  function openPane(next: SettingsPane, tab?: UsageTab): void {
    closeMenu();
    if (pane === "safety" && canonicalPane(next) !== pane && vault.dirty()) { vault.leave(() => openPane(next, tab)); return; }
    if (canonicalPane(next) !== pane) clearLayerForward();
    if (tab) usageTab = tab;
    else if (canonicalPane(next) === "usage" && canonicalPane(next) !== pane) usageTab = "overview";
    pane = canonicalPane(next);
    if (pane === "connections") void connections.load();
    else connections.reset();
    if (pane === "safety") { void rules.load(); void vault.load(); }
    else { rules.reset(); vault.reset(); }
    if (pane === "skills") void skillLibrary.load();
    else skillLibrary.reset();
    services.reset();
    providers.reset();
    if (pane === "tools") void services.load();
    if (pane === "models") void loadProviders();
    if (pane === "usage" && usageTab === "analysis") void analysis.load();
    syncMonitor();
    body.scrollTop = 0;
    render();
    body.scrollTop = 0;
    paintNav();
  }

  function switchUsageTab(next: UsageTab): void {
    if (next === usageTab) return;
    clearLayerForward();
    closeMenu();
    usageTab = next;
    render();
    body.scrollTop = 0;
    body.querySelector<HTMLElement>(`[data-usage-tab="${next}"]`)?.focus({ preventScroll: true });
    if (next === "analysis") void analysis.load();
  }

  onLocaleChange(() => {
    translateNav();
    if (visible) render();
  });

  function openLanguages(anchor: HTMLElement): void {
    const panel = openPopover(anchor, languagePanelHTML(languageGroups, languagesOf(view())), {
      className: "menu lang-panel",
      role: "dialog",
      label: t("transcription.title"),
      onKey: languageKey,
    });
    languagePanel = panel;
    panel.addEventListener("scroll", (e) => {
      const list = e.target as HTMLElement;
      list.toggleAttribute("data-under", list.scrollTop > 0);
    }, true);
    panel.addEventListener("click", (e) => {
      const chip = (e.target as Element).closest<HTMLElement>("[data-variant-menu]");
      if (chip) { openVariants(chip); return; }
      const item = (e.target as Element).closest<HTMLElement>(".lang-item");
      if (item?.dataset.language) void pickLanguage(item.dataset.language, false);
    });
    (panel.querySelector<HTMLElement>('[aria-pressed="true"], .lang-item') ?? panel).focus();
    if (languageGroups === null) void loadLanguages();
  }

  function openVariants(chip: HTMLElement): void {
    const groupId = chip.dataset.variantMenu!;
    const group = languageGroups?.find((g) => g.id === groupId);
    const sub = openPopover(chip, variantMenuHTML(languageGroups ?? [], languagesOf(view()), groupId), {
      className: "menu menu-submenu lang-variant-menu",
      role: "menu",
      label: chip.getAttribute("aria-label") ?? group?.name,
      placement: "beside",
    });
    sub.addEventListener("click", (e) => {
      const item = (e.target as Element).closest<HTMLElement>("[data-variant]");
      if (!item) return;
      closeSubmenus();
      void pickLanguage(item.dataset.variant!, true);
      languagePanel?.querySelector<HTMLElement>(`[data-variant-menu="${CSS.escape(groupId)}"]`)?.focus({ preventScroll: true });
    });
    (sub.querySelector<HTMLElement>('[aria-checked="true"]') ?? sub.querySelector<HTMLElement>("[data-variant]"))?.focus();
  }

  function languageKey(e: KeyboardEvent): boolean {
    const active = document.activeElement as HTMLElement | null;
    if (e.key !== "ArrowRight" || !active?.dataset.variantMenu || !languagePanel?.contains(active)) return false;
    openVariants(active);
    return true;
  }

  function paintLanguages(): void {
    const button = el.querySelector<HTMLElement>('[data-k="languages"]');
    if (!button) return;
    const chosen = languagesOf(view());
    const summary = languageSummary(languageGroups ?? [], chosen);
    button.querySelector("span")!.textContent = summary;
    button.title = summary;
    button.setAttribute("aria-label", t("transcription.label", { p0: summary }));
    if (!languagePanel || !menuIsOpenFor(button)) return;
    const active = document.activeElement as HTMLElement | null;
    let again: string | null = null;
    if (active && languagePanel.contains(active)) {
      if (active.dataset.variantMenu) again = `[data-variant-menu="${CSS.escape(active.dataset.variantMenu)}"]`;
      else if (active.dataset.language) again = `[data-language="${CSS.escape(active.dataset.language)}"]`;
    }
    languagePanel.innerHTML = languagePanelHTML(languageGroups, chosen);
    placeMenu();
    (again ? languagePanel.querySelector<HTMLElement>(again) : null)?.focus();
  }

  async function pickLanguage(id: string, variant: boolean): Promise<void> {
    const before = languagesOf(view());
    const result = variant
      ? chooseLanguageVariant(languageGroups ?? [], before, id)
      : toggleTranscriptionLanguage(languageGroups ?? [], before, id);
    if (!result.ok) {
      toaster.info(result.reason);
      return;
    }
    closeSubmenus();
    if (brain) brain = { ...brain, languages: result.languages };
    paintLanguages();
    try {
      brain = (await api.settingsSet("languages", result.languages)).settings;
    } catch (err) {
      if (brain) brain = { ...brain, languages: before };
      toaster.info(describeError(err));
    }
    if (visible) paintLanguages();
  }

  async function loadLanguages(): Promise<void> {
    try {
      languageGroups = (await api.languagesList()).groups;
    } catch {
      return;
    }
    if (visible) paintLanguages();
  }

  async function changeBrain(key: keyof BrainSettings, value: string | number | boolean | string[] | null): Promise<void> {
    try {
      brain = (await api.settingsSet(key, value)).settings;
      if (key === "speech_enabled") setReplySpeechEnabled(brain.speech_enabled !== false);
      if (spend) spend = { ...spend, limit_usd: brain.monthly_limit_usd };
    } catch (err) {
      toaster.info(describeError(err));
    }
    render();
  }

  async function changeStt(value: string): Promise<void> {
    try {
      if (value !== sttModel(view())) brain = (await api.settingsSet("stt_cloud_model", value)).settings;
      if (sttEngine(view()) !== "cloud") brain = (await api.settingsSet("stt_engine", "cloud")).settings;
    } catch (err) {
      toaster.info(describeError(err));
    }
    render();
  }

  async function loadCatalog(force = false): Promise<void> {
    const request = ++catalogLoads;
    let next: ModelCatalog | "failed";
    try {
      [next] = await Promise.all([api.modelsCatalog(), loadProviders(force)]);
    } catch {
      next = typeof catalog === "object" ? catalog : "failed";
    }
    if (typeof next === "object") rememberCatalog(next);
    if (request !== catalogLoads) return;
    catalog = next;
    if (!visible) return;
    if (typeof next === "object" && next.replaced.length > 0) {
      if (brain) for (const r of next.replaced) brain = { ...brain, [r.key]: r.default };
      for (const message of replacementNotices(next)) toaster.info(message);
      render();
      return;
    }
    paintPrices();
    for (const role of ["image", "video"] as const) {
      const price = body.querySelector<HTMLElement>(`[data-media-price="${role}"]`);
      if (price) price.innerHTML = priceHTML(mediaRowPrice(view(), role));
    }
    for (const [role, picker] of pickers) picker.update(lookFor(role));
  }

  const lookFor = (role: PickerRole | "quick"): ModelPickerLook => role === "quick" ? quickPickerLook(view()) : (role === "vision" ? visionPickerLook(view()) : modelPickerLook(view(), role));

  async function loadLocalModels(): Promise<void> {
    const request = ++localLoads;
    let next: LocalModel[] | "failed";
    try {
      const listing = await api.modelsLocal();
      next = listing.models;
      if (brain && brain.stt_engine !== "local" && listing.fallback !== undefined) brain = { ...brain, stt_local_model: listing.fallback };
    } catch {
      next = Array.isArray(localModels) ? localModels : "failed";
    }
    if (request !== localLoads) return;
    localModels = next;
    if (visible) paintLocal();
  }

  function paintLocal(): void {
    paintPrices();
    pickers.get("stt")?.update({ local: localView(view()) });
  }

  const localTitle = (name: string): string => (Array.isArray(localModels) ? localModels.find((m) => m.name === name)?.title : undefined) ?? name;

  async function useLocal(name: string): Promise<void> {
    const model = Array.isArray(localModels) ? localModels.find((m) => m.name === name) : undefined;
    if (model && !model.ready) {
      localDownload = { name, done: 0, total: 0 };
      paintLocal();
    }
    try {
      const result = await api.modelsLocalUse(name);
      if (result.ok) brain = result.settings;
    } catch {
      toaster.info(t("local.failed", { p0: localTitle(name) }));
    }
    localDownload = null;
    try {
      localModels = (await api.modelsLocal()).models;
    } catch {
    }
    if (visible) paintLocal();
  }

  async function cancelLocal(): Promise<void> {
    try {
      await api.modelsLocalCancel();
    } catch {
    }
  }

  async function deleteLocal(name: string): Promise<void> {
    try {
      const reply = await api.modelsLocalDelete(name);
      if (brain && reply.fallback !== undefined) brain = { ...brain, stt_local_model: reply.fallback };
    } catch {
      toaster.info(t("local.deleteFailed", { p0: localTitle(name) }));
    }
    await loadLocalModels();
  }

  function followDownload(event: MainEvent): void {
    if (event.type !== "ModelProgress" || localDownload?.name !== event.name) return;
    localDownload = { name: event.name, done: event.done, total: event.total };
    pickers.get("stt")?.update({ local: localView(view()) });
  }
  app.onEvent(followDownload);

  function mountPickers(): void {
    pickers.clear();
    const v = view();
    const quick = body.querySelector<HTMLElement>('[data-row="quick-model"] .mp-slot');
    if (quick) pickers.set("quick", mountModelPicker(quick, {
      ...quickPickerLook(v),
      onSources: () => connectSource("quick"),
      onChoose: (id) => {
        const chosen = splitEffort(id, quickModels(view()));
        void changeBrain("quick_model", chosen.model).then(() => chosen.effort ? changeBrain("quick_effort", chosen.effort) : undefined);
      },
      onFavorite: (id, on) => void changeFavorite("answer", id, on),
      onCliAction: (id) => {
        const button = document.createElement("button"); button.dataset.cli = id;
        void cliBrains.click(button);
      },
      onChatgpt: (action) => {
        const button = document.createElement("button"); button.dataset.chatgpt = action;
        void cliBrains.click(button);
      },
    }));
    const vision = body.querySelector<HTMLElement>('[data-model-picker="vision"]');
    if (vision) {
      pickers.set(
        "vision",
        mountModelPicker(vision, {
          ...visionPickerLook(v),
          onSources: connectSource,
          onChoose: (id) => void services.chooseVision(id),
          onFavorite: (id, on) => void changeFavorite("answer", id, on),
        }),
      );
    }
    for (const { role } of MODEL_ROWS) {
      const slot = body.querySelector<HTMLElement>(`[data-row]:not([data-row="quick-model"]) [data-model-picker="${role}"]`);
      if (slot) {
        pickers.set(
          role,
          mountModelPicker(slot, {
            ...modelPickerLook(v, role),
            onSources: () => connectSource(role),
            onCliAction: (id) => {
              const button = document.createElement("button"); button.dataset.cli = id;
              void cliBrains.click(button);
            },
            onChatgpt: (action) => {
              const button = document.createElement("button"); button.dataset.chatgpt = action;
              void cliBrains.click(button);
            },
            onChoose: (id) => void chooseModel(role, id),
            onFavorite: (id, on) => void changeFavorite(role === "image" || role === "video" ? "answer" : role, id, on),
            onUseLocal: (name) => void useLocal(name),
            onCancelLocal: () => void cancelLocal(),
            onDeleteLocal: (name) => void deleteLocal(name),
          }),
        );
      }
    }
  }

  let savingFavorites: Promise<void> = Promise.resolve();

  function changeFavorite(role: ModelRole, id: string, on: boolean): Promise<void> {
    const asked = brain?.model_favorites ?? {};
    const next = { ...asked, [role]: withFavorite(asked[role] ?? [], id, on) };
    if (brain) brain = { ...brain, model_favorites: next };
    savingFavorites = savingFavorites.then(async () => {
      try {
        brain = (await api.settingsSet("model_favorites", next)).settings;
      } catch (err) {
        toaster.info(describeError(err));
        if (brain) brain = { ...brain, model_favorites: asked };
      }
      pickers.get(role)?.update({ favorites: brain?.model_favorites?.[role] ?? [] });
      if (role === "answer") pickers.get("vision")?.update({ favorites: brain?.model_favorites?.answer ?? [] });
      if (role === "answer") pickers.get("quick")?.update({ favorites: brain?.model_favorites?.answer ?? [] });
    });
    return savingFavorites;
  }

  function chooseModel(role: ModelRole | "image" | "video", id: string): Promise<void> {
    if (role === "image" || role === "video") return changeBrain(role === "image" ? "image_model" : "video_model", id);
    if (role === "stt") return changeStt(id);
    return changeBrain("cleanup_model", id);
  }

  async function changeAppearance(value: string): Promise<void> {
    try {
      await app.setDevice({ appearance: value as DeviceSettings["appearance"] });
    } catch (error) { toaster.info(describeError(error)); }
    render();
  }

  async function changeDevice(patch: Partial<DeviceSettings>): Promise<void> {
    try {
      await app.setDevice(patch);
    } catch (err) {
      toaster.info(describeError(err));
    }
    render();
  }

  const monitor = new MonitorSwitch(api.audioMonitor);
  let windowFocused = true;
  let microphoneTimer: ReturnType<typeof setInterval> | undefined;

  function syncMonitor(): void {
    const want = visible && pane === "dictation" && speechInUse(app.device())
      && !document.hidden && windowFocused && (microphone === null || microphone === "allowed");
    monitor.set(want);
    if (want && microphoneTimer === undefined) {
      microphoneTimer = setInterval(() => {
        const anchor = el.querySelector<HTMLElement>('[data-k="mic"]');
        if (anchor && !searchingMicrophones) void refreshMicrophones(anchor, false);
      }, 750);
    } else if (!want) {
      clearInterval(microphoneTimer);
      microphoneTimer = undefined;
      microphoneReads++;
      onLevel(0);
    }
  }

  function onLevel(value: number): void {
    setMeter(el.querySelector(".mic-ctl .meter"), value);
  }

  let microphoneReads = 0;

  async function refreshMicrophones(anchor: HTMLElement, refresh = true): Promise<void> {
    const mine = ++microphoneReads;
    let fresh: AudioDevices;
    try {
      fresh = await api.audioDevices(refresh);
    } catch {
      return;
    }
    if (mine !== microphoneReads || !visible) return;
    const before = JSON.stringify(settingsMicrophones(view()));
    devices = fresh;
    const choices = settingsMicrophones(view());
    if (JSON.stringify(choices) === before) return;
    const current = app.device().microphone ?? AUTO_MICROPHONE;
    const label = anchor.querySelector("span");
    const { shown, full } = selText(choices.find((c) => c.value === current), current);
    if (label) label.textContent = shown;
    anchor.title = full;
    const menu = menuFor("mic");
    if (menu && menuIsOpenFor(anchor)) showMenu(anchor, menu);
  }

  async function searchMicrophones(anchor: HTMLElement): Promise<void> {
    if (searchingMicrophones) return;
    const redraw = (): void => {
      const menu = menuFor("mic");
      if (menu && menuIsOpenFor(anchor)) showMenu(anchor, menu);
    };
    searchingMicrophones = true;
    redraw();
    await refreshMicrophones(anchor);
    searchingMicrophones = false;
    redraw();
  }

 el.addEventListener("click", (e) => {
    const target = e.target as Element;
    if (ownerControls.click(target)) return;
    if (target.closest('.tg[data-k="next-message-prediction"]')) {
      if (brain) void changeBrain("next_message_prediction", brain.next_message_prediction === false);
      return;
    }
    if (target.closest('.tg[data-k="memory-background"]')) {
      if (brain) void changeBrain("memory_background", brain.memory_background === false);
      return;
    }
    const awake = target.closest<HTMLButtonElement>('.tg[data-k="keep-awake"]');
    if (awake) {
      if (keepAwake === null || awakeSaving) return;
      awakeSaving = true;
      const ask = ++awakeAsk;
      paintAwake();
      void api.keepAwakeSet(!keepAwake).catch(error => {
        if (visible && pane === "general") toaster.info(describeError(error));
        return api.keepAwakeGet().catch(() => null);
      }).then(value => {
        awakeSaving = false;
        if (ask === awakeAsk) keepAwake = value;
        paintAwake();
      });
      return;
    }
    if (target.closest('.tg[data-k="auto-learn"]')) {
      void changeDevice({ auto_learn: !app.device().auto_learn });
      return;
    }
    if (target.closest('.tg[data-k="dictation-enabled"]')) {
      void changeDevice({ dictation: app.device().dictation === false }).then(() => {
        if (speechInUse(app.device())) void readMicrophone();
        syncMonitor();
      });
      return;
    }
    if (target.closest('.tg[data-k="detailed-analysis"]')) {
      void changeDevice({ detailed_analysis: !app.device().detailed_analysis });
      return;
    }
    const usageView = target.closest<HTMLElement>("[data-usage-tab]");
    if (usageView) { switchUsageTab(usageView.dataset.usageTab === "analysis" ? "analysis" : "overview"); return; }
    const paneButton = target.closest<HTMLElement>("[data-pane]");
    if (paneButton) {
      openPane(paneButton.dataset.pane as SettingsPane);
      return;
    }
    if (pane === "usage" && analysis.click(target)) return;

    if (target.closest("[data-cli], [data-cli-disconnect], [data-chatgpt], [data-chatgpt-disconnect]")) { void cliBrains.click(target); return; }
    if (providers.click(target)) return;
    const choose = target.closest<HTMLElement>(".sel");
    if (choose && !choose.closest(".vault, .skl, #svc-dialog")) {
      if (menuIsOpenFor(choose)) {
        closeMenu();
        return;
      }
      if (choose.dataset.k === "languages") {
        openLanguages(choose);
        return;
      }
      const searchMenu = searchMenus[choose.dataset.k ?? ""];
      if (searchMenu) { searchMenu(choose); return; }
      const menu = menuFor(choose.dataset.k ?? "");
      if (menu) showMenu(choose, menu);
      if (choose.dataset.k === "mic") void refreshMicrophones(choose);
      return;
    }

    if (connections.click(target) || rules.click(target) || services.click(target)) return;

    if (target.closest('.tg[data-k="autostart"]')) {
      void changeDevice({ autostart: !app.device().autostart });
      return;
    }

    if (target.closest('.tg[data-k="subtitles"]')) {
      void changeDevice({ subtitles: app.device().subtitles === "off" ? "on" : "off" });
      return;
    }

    const act = target.closest<HTMLElement>("[data-act]")?.dataset.act;
    switch (act) {
      case "usage-cap": {
        const gear = target.closest<HTMLButtonElement>('[data-act="usage-cap"]');
        if (gear && !gear.disabled) cap.toggle(gear);
        break;
      }
      case 'copy-code':
        void copyButton(target.closest<HTMLElement>('[data-act="copy-code"]')!, target.closest('.message-code')?.querySelector('code')?.textContent ?? '').catch(error => toaster.info(describeError(error)));
        break;
      case "close":
        backSettings();
        break;
      case "mic-ask": {
        if (!speechInUse(app.device())) break;
        const button = target.closest<HTMLButtonElement>('[data-act="mic-ask"]');
        if (button) button.disabled = true;
        void api.microphoneAsk().catch(() => false).then(() => readMicrophone()).finally(() => { if (button?.isConnected) button.disabled = false; });
        break;
      }
      case "keys-edit":
        keysDialog = openShortcutEditor(app, () => { if (visible) render(); });
        break;
      case "keychain-ask": {
        const button = target.closest<HTMLButtonElement>('[data-act="keychain-ask"]')!;
        if (button.disabled) break;
        button.disabled = true;
        void api.keychainAskAgain().then(({ refused }) => { keychainRefused = refused; if (visible) render(); }, () => { if (button.isConnected) button.disabled = false; });
        break;
      }
      case "help":
        void api.openExternalUrl("https://github.com/Jheng-Kai/Raphael/issues").catch(error => toaster.info(describeError(error)));
        break;
      case "license":
        e.preventDefault();
        toaster.info(t("settings.085"));
        break;
    }
  });

  el.addEventListener("focusout", (e) => { if (e.target instanceof HTMLTextAreaElement && e.target.dataset.owner === "owner_about") e.target.scrollTop = 0; });
  el.addEventListener("change", (e) => {
    void ownerControls.change(e.target as Element);
    void providers.change(e.target as Element);
  });
  el.addEventListener("scroll", (e) => { if (pane === "connections" && e.target instanceof Element) connections.scrolled(e.target); }, true);
  el.addEventListener("input", (e) => {
    const input = e.target as HTMLInputElement;
    providers.input(input);
    void (connections.input(input) || rules.input(input));
  });
  navList.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    const tabs = Array.from(navList.querySelectorAll<HTMLElement>("[data-pane]"));
    const index = tabs.indexOf(e.target as HTMLElement);
    if (index < 0) return;
    e.preventDefault();
    const step = e.key === "ArrowDown" ? 1 : -1;
    tabs[(index + step + tabs.length) % tabs.length].focus();
  });
  el.addEventListener("keydown", (e) => {
    const tab = (e.target as Element).closest<HTMLElement>("[data-usage-tab]");
    if (!e.altKey && !e.ctrlKey && !e.metaKey && tab && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
      e.preventDefault();
      switchUsageTab(e.key === "Home" ? "overview" : e.key === "End" ? "analysis" : usageTab === "overview" ? "analysis" : "overview");
      return;
    }
    void (connections.key(e) || rules.key(e) || services.key(e) || providers.key(e));
  });
  const settingsKey = (e: KeyboardEvent): void => {
    const chrome = document.getElementById("window-chrome");
    if (!visible || !(e.target instanceof Node) || !ownsSettingsKey(e.target, [el, chrome], [document.body, document.documentElement])) return;
    if (openMenuOnArrow(e)) return;
    if (e.key === "Escape" && isTopLayer(el.querySelector(".modal")) && !e.defaultPrevented) {
      e.preventDefault();
      backSettings();
    } else if (e.key === "Tab") {
      const selector = "button:not([disabled]):not([tabindex='-1']), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex='0']";
      const active = document.activeElement as HTMLElement | null;
      const trap = el.querySelector<HTMLElement>("[data-trap]");
      if (trap) {
        const inside = Array.from(trap.querySelectorAll<HTMLElement>(selector)).filter((item) => item.offsetParent !== null);
        if (!active || !trap.contains(active)) {
          e.preventDefault();
          (inside[0] ?? trap).focus();
          return;
        }
        trapSettingsFocus(e, inside, active, trap);
        return;
      }
      const items = [
        ...Array.from(el.querySelectorAll<HTMLElement>(selector)),
        ...Array.from(chrome?.querySelectorAll<HTMLElement>(selector) ?? []),
      ].filter((item) => item.offsetParent !== null);
      trapSettingsFocus(e, items, active, el.querySelector<HTMLElement>("#set-title"));
    }
  };

  async function readMicrophone(): Promise<void> {
    const value = await api.microphonePermission().catch(() => microphone);
    if (value === microphone || !speechInUse(app.device())) return;
    microphone = value;
    if (visible) render();
    syncMonitor();
  }

  const onFocus = (): void => {
    windowFocused = true;
    syncMonitor();
    if (visible && pane === "dictation") {
      if (speechInUse(app.device())) void readMicrophone();
      void api.accessibilityAccess().then((value) => {
        if (value?.list === accessibility?.list || !visible) return;
        accessibility = value;
        render();
      }).catch(() => {});
    }
  };
  const onBlur = (): void => {
    windowFocused = false;
    syncMonitor();
  };
  const onVisibility = (): void => syncMonitor();
  let stopEvents: (() => void) | null = null;

  function paintAwake(): void {
    const toggle = el.querySelector<HTMLButtonElement>('.tg[data-k="keep-awake"]');
    if (!toggle) return;
    toggle.setAttribute("aria-checked", String(keepAwake === true));
    toggle.disabled = keepAwake === null || awakeSaving;
  }

  function readAwake(): void {
    if (awakeSaving) return;
    const ask = ++awakeAsk;
    void api.keepAwakeGet().catch(() => null).then(value => {
      if (ask !== awakeAsk) return;
      keepAwake = value;
      paintAwake();
    });
  }

  async function readSettings(): Promise<() => boolean> {
    readAwake();
    const known = brain;
    const [brainResult, keyResult, statusResult, devicesResult, altgrResult, versionResult, languagesResult, microphoneResult, accessibilityResult] = await Promise.allSettled([
      api.settingsGet(),
      api.secretsStatus(),
      api.statusGet(),
      api.audioDevices(),
      api.keyboardHasAltgr(),
      getVersion(),
      api.languagesList(),
      speechInUse(app.device()) ? api.microphonePermission() : Promise.resolve(null),
      api.accessibilityAccess(),
      app.refreshDevice(),
    ]);
    return () => {
      const before = JSON.stringify([brain, hasKey, openrouter, spend, devices, altgr, microphone, accessibility, version, languageGroups]);
      if (brain === known) brain = brainResult.status === "fulfilled" ? brainResult.value.settings : null;
      hasKey = keyResult.status === "fulfilled" && keyResult.value.has_key;
      openrouter = statusResult.status === "fulfilled" ? statusResult.value.openrouter : null;
      spend = statusResult.status === "fulfilled" ? statusResult.value.spend : null;
      devices = devicesResult.status === "fulfilled" ? devicesResult.value : null;
      altgr = altgrResult.status === "fulfilled" && altgrResult.value;
      microphone = microphoneResult.status === "fulfilled" ? microphoneResult.value : null;
      accessibility = accessibilityResult.status === "fulfilled" ? accessibilityResult.value : null;
      version = versionResult.status === "fulfilled" ? versionResult.value : "";
      if (languagesResult.status === "fulfilled") languageGroups = languagesResult.value.groups;
      if (brainResult.status === "fulfilled") readOnce = true;
      return before !== JSON.stringify([brain, hasKey, openrouter, spend, devices, altgr, microphone, accessibility, version, languageGroups]);
    };
  }

  const settingsNavigation = {
    step(direction: NavStep): boolean {
      const panel = el.querySelector<HTMLElement>(".modal")!;
      if (direction === "back" && pane === "safety" && vault.dirty()) { vault.leave(() => closeLayerBack(() => app.closeSettings(), settingsNavigation)); return true; }
      if (direction === "back" && pane === "connections" && connections.keepForm()) return true;
      return direction === "back" && keepEditedField(panel, 'input:not([type="search"]):not(#conn-search), textarea, select');
    },
    restore() {
      const tab = pane, usage = usageTab;
      const restoreConnections = tab === "connections" ? connections.restoreList() : undefined;
      return () => {
        app.go("settings", tab);
        if (tab === "usage") switchUsageTab(usage);
        restoreConnections?.();
      };
    },
  };
  function showPaneView(next: SettingsPane, key: string): void {
    if (canonicalPane(next) !== pane) openPane(next);
    if (pane === "models") providers.showNavView(key);
    else if (pane === "usage") switchUsageTab(key === "analysis" ? "analysis" : "overview");
    else if (pane === "tools") services.showNavView(key);
    else if (pane === "connections") connections.showNavView(key);
  }
  function backSettings(): void {
    if (!settingsNavigation.step("back")) closeLayerBack(() => app.closeSettings(), settingsNavigation);
  }

  return {
    id: "settings",
    el,
    pane: () => pane,
    navView() {
      if (pane === "models") return providers.navView();
      if (pane === "usage") return usageTab;
      if (pane === "tools") return services.navView();
      if (pane === "connections") return connections.navView();
      return "";
    },
    showNavView: showPaneView,
    async preload() {
      if (readOnce || preloading) return;
      preloading = true;
      try { const apply = await readSettings(); if (!visible) apply(); }
      finally { preloading = false; }
      if (!connectionsWarmed) {
        connectionsWarmed = true;
        const warm = (): void => {
          if (!(visible && pane === "connections")) void optionalRead(() => connections.load());
          if (!visible) void optionalRead(() => refreshInBackground());
        };
        if (typeof requestIdleCallback === "function") requestIdleCallback(warm, { timeout: 3000 }); else setTimeout(warm, 1500);
      }
    },
    async show(open?: PageArgument) {
      const skillId = open?.startsWith("skill:") ? Number(open.slice(6)) : null;
      if (skillId !== null) open = "skills";
      const repair = open?.startsWith("repair:") ? open.split(":").slice(1) : null;
      if (repair?.[0] === "computer") { app.closeSettings(); app.go("agent", "computer"); return; }
      if (repair) open = ({ search: "tools", read: "tools", vision: "tools", pdf: "tools", store: "connections", relogin: "connections" } as Record<string, SettingsPane>)[repair[0]] ?? repair[0] as SettingsPane;
      visible = true;
      stopOutside();
      stopOutside = registerDismissal(el.querySelector<HTMLElement>(".modal")!, backSettings, undefined, undefined, { ...settingsNavigation, back: () => app.closeSettings() });
      cliBrains.start();
      document.addEventListener("keydown", settingsKey);
      const mine = ++loads;
      loading = !readOnce;
      pane = open && PANES.some((p) => p.id === canonicalPane(open as SettingsPane)) ? canonicalPane(open as SettingsPane) : "general";
      usageTab = "overview";
      connections.reset();
      rules.reset();
      vault.reset();
      skillLibrary.reset();
      services.reset();
      providers.reset();
      if (pane === "connections") void connections.load();
      if (pane === "safety") { void rules.load(); void vault.load(); }
      if (pane === "skills") void skillLibrary.load(skillId);
      if (pane === "tools") void services.load();
      if (pane === "models") void loadProviders();
      void refreshInBackground();
      body.scrollTop = 0;
      closeMenu();
      render();
      paintNav();
      el.querySelector<HTMLElement>("#set-title")?.focus();
      const apply = await readSettings();
      if (mine !== loads || !visible) return;
      if (apply() || loading) { loading = false; render(); }
      syncMonitor();
      if (repair) {
        const [target, resource] = repair;
        if (["search", "read", "vision", "pdf"].includes(target)) {
          await services.load();
          if (mine !== loads || !visible) return;
          services.openRepair(target as "search" | "read" | "vision" | "pdf", ["searxng", "tavily", "brave", "exa", "jina", "firecrawl"].includes(resource) ? resource : null);
          el.querySelector<HTMLElement>('#svc-dialog input, #svc-dialog button')?.focus();
        } else if (target === "models") {
          await loadProviders();
          if (mine !== loads || !visible) return;
          if (resource === "image" || resource === "video") {
            const control = el.querySelector<HTMLElement>(`[data-row="${resource}-model"] [data-k="${resource}-model"]`);
            control?.scrollIntoView({block: "center"}); control?.focus({preventScroll: true});
          } else if (resource === "quick" || resource === "cleanup" || resource === "stt") {
            const trigger = el.querySelector<HTMLButtonElement>(`[data-row="${({ quick: "quick-model", cleanup: "model", stt: "stt-model" })[resource]}"] .mp-trigger`);
            trigger?.scrollIntoView({block: "center"}); trigger?.focus({preventScroll: true}); trigger?.click();
          } else if (resource === "chatgpt") {
            const card = el.querySelector<HTMLElement>('[data-chatgpt-card]');
            card?.scrollIntoView({block: "center"}); card?.querySelector<HTMLElement>('button')?.focus();
          } else providers.openRepair(resource);
        } else if (target === "store") {
          await connections.load();
          if (mine !== loads || !visible) return;
          const add = el.querySelector<HTMLButtonElement>('[data-conn="configure-composio"]');
          if (add && (resource === "composio" || resource === "google")) add.click();
          else if (resource === "composio" && connections.view().configured) {
            openPane("safety");
            await vault.editComposio();
          }
        } else if (target === "relogin") {
          await connections.load();
          if (mine !== loads || !visible) return;
          connections.relogin(repair.slice(1).join(":"));
        }
      }
      if (!el.contains(document.activeElement)) el.querySelector<HTMLElement>("#set-title")?.focus();

      stopEvents?.();
      const stopLevels = app.onEvent((event) => {
        if (event.type === "Level") onLevel(event.value);
      });
      windowFocused = true;
      window.addEventListener("focus", onFocus);
      window.addEventListener("blur", onBlur);
      document.addEventListener("visibilitychange", onVisibility);
      stopEvents = () => {
        stopLevels();
        window.removeEventListener("focus", onFocus);
        window.removeEventListener("blur", onBlur);
        document.removeEventListener("visibilitychange", onVisibility);
      };
      syncMonitor();
      if (pane === "usage" && usageTab === "overview") await usage?.ready;
    },
    hide() {
      visible = false;
     stopOutside();
      for (const picker of pickers.values()) picker.close();
      cliBrains.stop();
      usageHost.remove();
      connections.reset();
      rules.reset();
      vault.reset();
      skillLibrary.reset();
      services.reset();
      providers.reset();
      document.removeEventListener("keydown", settingsKey);
      loading = false;
      loads++;
      closeMenu();
      keysDialog?.close();
      keysDialog = null;
      stopEvents?.();
      stopEvents = null;
      syncMonitor();
    },
  };
}
