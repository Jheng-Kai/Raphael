// Settings: flat panes on the left. 用量 has two views, 概覽 and 分析; a link to 用量 opens it at 概覽.
// This file holds what the panel knows and what it does; settings-view.ts draws each tab
// from a snapshot of it. A change takes effect at once; there is no save button. The settings of
// the brain (the monthly limit, models, languages, speech-to-text, how Raphael answers) go to the core with
// `settings.set`; the settings of this computer (hotkeys, microphone, emblem, theme, autostart) go
// to the Rust side with `device_settings_set`. What is always wanted (pausing the music while
// Raphael listens) has no switch: it is simply on. Learning from corrections asks the cleanup
// model, so it is a device setting (`auto_learn`), off until the owner turns it on.

import { setReplySpeechEnabled } from "../reply-speech";
import { editProjectFolders, folderName, readProjects, rememberProject } from "../project-folders";
import type { FolderInfo } from "../types";
import { clearLayerForward, type NavStep } from "../nav-history";
import { closeLayerBack, bindLayerCancels, bindNavLayer, bindPageForward, keepEditedField } from "../nav-layers";

/**
 * Every page drawn inside a tab (`data-tab-page`) joins the shared way back on its own: a step back (a side button,
 * Alt+Left) presses the page's back arrow (`data-page-back`), one level at a time, and never closes Settings while a page
 * is open. A step forward after one back reopens the page the arrow closed, as a browser does (`bindPageForward`): a page that
 * names itself with `data-page-forward`, and a `reopen` that shows a page by that name, get it without code of their own.
 */
export function bindTabPages(root: ParentNode, reopen?: (key: string) => void): void {
  for (const page of root.querySelectorAll<HTMLElement>("[data-tab-page]")) {
    const back = page.querySelector<HTMLElement>("[data-page-back]");
    if (back) bindNavLayer(page, () => back.click(), { step: direction => direction === "back" && keepEditedField(page) });
  }
  bindPageForward(root, reopen);
}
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
import { UPDATE_STATUS_MS } from "../updates";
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
import { type Dialog, confirmDelete } from "../member-dialogs";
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
  replay,
  selText,
  setMeter,
  swapHTML,
  toaster,
} from "../ui";
import { AUTO_MICROPHONE } from "../microphone";
import { optionalRead } from "../startup-reads";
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
  localView,
  priceTexts,
  priceMarkup,
  retentionChoices,
  retentionOf,
  sttEngine,
  sttModel,
} from "./settings-view";

interface FocusStop { focus(): void }

/** A retention the dropdown can send: a whole number of days. */
const RETENTION_VALUES = /^[1-9]\d*$/;

/**
 * Keep settings and the window controls in one loop without entering the inert main page: the
 * panel first and the window controls last, as they are in the document. `start` is where the
 * panel opens with the focus (its heading), which has nothing before it either.
 */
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

/**
 * Whether a key pressed while the settings are open is theirs: it comes from the panel or the
 * window's own controls (`owners`), or from `nowhere`, the body and the document, where the focus
 * falls when the element that had it is drawn away. The page under the panel is inert, so a key
 * from nowhere can only be meant for the settings.
 */
export function ownsSettingsKey(target: Node | null, owners: readonly (Node | null | undefined)[], nowhere: readonly (Node | null)[]): boolean {
  if (target === null) return false;
  return nowhere.includes(target) || owners.some((owner) => owner?.contains(target) === true);
}

/**
 * Draws the tab list again with `paint` and gives the focus back to the tab that had it, now a new
 * button for the same tab: without it the focus falls to the body when the list is drawn anew.
 * A list that did not have the focus does not take it.
 */
export function repaintKeepingFocus(list: HTMLElement, active: Element | null, paint: () => void): void {
  const pane = active !== null && list.contains(active) ? (active as HTMLElement).dataset?.pane : undefined;
  paint();
  // The tabs' ids are plain words (`SettingsPane`), so the selector needs no escaping.
  if (pane !== undefined) list.querySelector<HTMLElement>(`[data-pane="${pane}"]`)?.focus();
}

/** A dropdown's menu: what it offers, what is chosen, what choosing does, small print above the choices and actions below them. */
interface MenuSpec { choices: Choice[]; current: string; pick: (value: string) => void; head?: string; actions?: MenuAction[] }

/** The settings panel, which also says which tab is open. */
export interface SettingsPage extends Page {
  /** The tab that is open; while the panel is closed, the one it was left at. */
  pane(): SettingsPane;
  /** Reads ahead, so that the first opening has nothing to wait for either. */
  preload(): Promise<void>;
  /** What the open tab shows inside it, in words the way back keeps (a sub-tab, a dialog, an app's page); "" for the tab alone. */
  navView(): string;
  /** Puts the panel at tab `pane` showing what `navView` named, as the presses that lead there do. */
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
    `<div class="modal-body"></div>` +
    `</div>`;
  const body = el.querySelector<HTMLElement>(".modal-body")!;
  // A page title that is its way back (the chevron and the words, one control) goes back through that same button.
  body.addEventListener("click", event => {
    const target = event.target as Element;
    if (target.closest(".back-button")) return;
    target.closest(".back-title")?.querySelector<HTMLButtonElement>(".back-button:not(:disabled)")?.click();
  });
  const navList = el.querySelector<HTMLElement>(".set-list")!;
  let pane: SettingsPane = "general";
  let usageTab: UsageTab = "overview";
  const usageHost = document.createElement("div");
  usageHost.dataset.usageHost = "";
  let usage: UsageAnalyticsMount | null = null;
  let usageRefresh: Promise<void> | null = null;
  let usageAgain = false;

  let brain: BrainSettings | null = null;
  let projectDetails = new Map<string, FolderInfo>(), projectRead = 0;
  let update: api.UpdateView | null = null;
  let checkingUpdate = false;
  let updateTimer: ReturnType<typeof setTimeout> | undefined;
  const aboutVisible = (): boolean => visible && pane === "about";
  function watchWaitingUpdate(): void {
    clearTimeout(updateTimer);
    if (!aboutVisible() || update?.state !== "waiting") return;
    const waiting = update;
    updateTimer = setTimeout(async () => {
      if (!aboutVisible() || update !== waiting || checkingUpdate) return;
      try {
        const status = await api.updateControl("status");
        if (!aboutVisible() || update !== waiting || checkingUpdate) return;
        if (status.state !== "waiting") {
          update = status;
          render();
        }
      } catch { /* Keep waiting while native services are unavailable. */ }
      watchWaitingUpdate();
    }, UPDATE_STATUS_MS);
  }
  async function checkUpdate(action: "check" | "install" | "cancel" = "check"): Promise<void> {
    if (checkingUpdate) return;
    clearTimeout(updateTimer);
    checkingUpdate = true;
    if (action !== "cancel") update = {state: action === "check" ? "checking" : "downloading", version: update?.version ?? "", notes: update?.notes ?? "", error: ""};
    if (visible) render();
    try { update = await api.updateControl(action); }
    catch { update = {state:"error", version:"", notes:"", error:"feed"}; }
    finally {
      checkingUpdate = false;
      if (visible) render();
      watchWaitingUpdate();
    }
  }
  const ownerControls = createOwnerControls(settings => { brain = settings; if (visible) render(); });
  let hasKey = false;
  let openrouter: Status["openrouter"] | null = null;
  let spend: Status["spend"] | null = null;
  /** OpenRouter's catalog of models, with their prices: being read (`loading`), read, or not to be had (`failed`). */
  let catalog: ModelCatalog | "loading" | "failed" = "loading";
  let catalogLoads = 0;
  /** The pickers of the model rows (and of 服務's 看圖片) on the tab that is drawn (settings-view.ts draws their buttons). */
  const pickers = new Map<PickerRole | "quick", ModelPicker>();
  /** The speech models of this computer, and the download of one that is under way. */
  let localModels: LocalModel[] | "loading" | "failed" = "loading";
  let localLoads = 0;
  let localDownload: { name: string; done: number; total: number } | null = null;
  let devices: AudioDevices | null = null;
  let altgr = false;
  /** macOS's answer for the microphone (null on Windows, or before it is read): the meter opens it only once allowed. */
  let microphone: import("../types").MicrophonePermission | null = null;
  let accessibility: boolean | null = null;
  let version = "";
  /** 編輯快捷鍵, while it is open over the 聽寫 tab: it goes with Settings. */
  let keysDialog: Dialog | null = null;
  /** The languages the core offers (`languages.list`); null while unknown or when it cannot say. */
  let languageGroups: LanguageGroup[] | null = null;
  let languagePanel: HTMLElement | null = null;
  /** The search for microphones that 「重新搜尋麥克風」 started is under way. */
  let searchingMicrophones = false;
  let visible = false;
  let readOnce = false, preloading = false, connectionsWarmed = false;
  let stopOutside = (): void => {};
  let loading = false;
  let loads = 0;
  /** The 「連接」 tab: it keeps its own state and asks to be drawn again. 「試試看」 leaves for the 拉斐爾 page with a draft. */
  const connections = createConnections({
    root: el,
    visible: () => visible && pane === "connections",
    redraw: () => render(),
    tryPrompt: (text) => app.go("agent", `draft:${text}`),
    askConnect: (slug, name) => { app.go("agent", "raphael"); askInChat(RAPHAEL_ID, `connect-app:${slug}`, name); },
  });
  app.onEvent((event) => connections.followEvent(event));
  const rules = createRules({ visible: () => visible && pane === "safety", redraw: () => render() });
  // A Composio key replaced or removed in the vault: Connect apps reads its connections and catalog again (#320).
  const vault = createVault(el, () => { if (visible && pane === "safety") render(); }, () => { void connections.keyReplaced(); });
  // What is no skill leaves the importer for Raphael's own conversation, handed over in the owner's words (R-SKILL-28).
  const skillLibrary = createSkillLibrary(el, () => { if (visible && pane === "skills") render(); }, () => body, (words, attachments) => {
    if (askPending(RAPHAEL_ID, "import-skill")) return false;
    app.go("agent", "raphael");
    askInChat(RAPHAEL_ID, "import-skill", "", { words, attachments });
    return true;
  });
  const services = createServices({ root: el, visible: () => visible && pane === "tools", redraw: () => render(), brain: () => brain, changeSetting: (key, value) => changeBrain(key, value) });
  const cliBrains = createCliBrains({ visible: () => visible, redraw: () => render() });
  const providers = createProviders({ root: el, visible: () => visible && pane === "models", redraw: () => render() });
  /** 用量 › 分析: its period, its groupings and what the core read for each period (usage-analysis.ts). */
  const analysis = createUsageAnalysis({
    api: { usageAnalytics: (range) => api.usageAnalytics(range), membersList: () => api.membersList(getLocale()) },
    redraw: () => { if (visible && pane === "usage" && usageTab === "analysis") render(); },
  });
  // 分析's charts answer the pointer and the keys: the day under them says what it cost or counted.
  bindUsageReadings(el);
  /** The monthly limit's popover, from the gear of 這個月's card: a change is stored at once (usage-cap.ts). */
  const cap = createUsageCap({ limit: () => limitOf(view()), save: (limit) => changeBrain("monthly_limit_usd", limit) });
  app.onEvent((event) => {
    providers.followEvent(event);
    skillLibrary.follow(event);
    // Closed too: Settings open at once on what they hold, and a choice made at the composer must already be in it.
    if (event.type === "SettingsChanged") void api.settingsGet().then(result => { brain = result.settings; if (visible) { render(); void refreshProjectDetails(); } }, () => {});
    cliBrains.followEvent(event);
    if (event.type === "ProvidersChanged") void loadCatalog(true);
    // A QuotaChanged while this page's own reading is under way is that reading's own finding (the core tells every
    // reader when a live read changed the windows): it brings the numbers, and asking again would start a second read.
    if (event.type === "QuotaChanged" && (backgroundRead || usageRefresh)) return;
    if (event.type === "ProvidersChanged" || event.type === "AgentTurn" || event.type === "QuotaChanged" || event.type === "RoutinesChanged" || event.type === "Dictation" && event.phase === "pasted") refreshUsage();
  });

  // ---------- drawing ----------

  /** What the tabs are drawn from, as the panel knows it now. */
  const view = (): SettingsView => ({
    update, projectDetails,
    pane, usageTab, analysis: analysis.view(), device: app.device(), brain, hasKey, openrouter, spend, catalog: typeof catalog === "object" ? catalog : knownCatalog() ?? catalog, devices, altgr, microphone, accessibility, version,
    languageGroups, now: Date.now(),
    connections: connections.view(), rules: rules.view(), vault: vault.view(), skillLibrary: skillLibrary.view(), services: services.view(), providers: providers.view(), cliBrains: cliBrains.view(), localModels, localDownload,
  });

  /** The item at the foot of the microphones' menu that looks for them again. */
  const searchAction = (anchor: HTMLElement): MenuAction => ({
    label: searchingMicrophones ? t("settings.searchingMicrophones") : t("action.refreshMicrophones"),
    icon: "refresh",
    busy: searchingMicrophones,
    run: () => void searchMicrophones(anchor),
  });

  /** Opens `menu` under `anchor`, or draws it again there. */
  const showMenu = (anchor: HTMLElement, menu: MenuSpec): void =>
    openMenu(anchor, menu.choices, menu.current, menu.pick, menu.head, menu.actions);

  /** The menu of each `sel` (by its `data-k`): what it offers, what is chosen and what choosing does. */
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
      case "ui-language":
        return {
          choices: UI_LANGUAGES,
          current: d.ui_language,
          pick: (value) => { if (isUiLocale(value)) void changeDevice({ ui_language: value }); },
        };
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

  /** Shows the prices where they go, without drawing the page again (a key being typed stays). */
  function paintPrices(): void {
    const texts = priceTexts(view());
    el.querySelectorAll<HTMLElement>("[data-price]").forEach((node) => {
      node.innerHTML = priceMarkup(node.dataset.price ?? "", texts[node.dataset.price ?? ""] ?? "");
    });
  }

  /** The button whose menu or panel is open, by what the page calls it. */
  function openAnchorKey(): string | undefined {
    const anchor = Array.from(el.querySelectorAll<HTMLElement>(".sel")).find(menuIsOpenFor);
    return anchor?.dataset.k;
  }

  // 模型 and 用量 are kept between openings: the providers, the models' catalogue, this computer's speech models and the
  // usage. A change the core tells of (a provider added) reads again at once, and each opening of Settings reads it all
  // again (`refreshInBackground`).
  let providersRead = false;
  async function loadProviders(force = false): Promise<void> {
    if (providersRead && !force) return;
    await providers.load();
    providersRead = providers.view().state === "ready";
  }
  const usageMount = (): UsageAnalyticsMount =>
    usage ??= mountUsageAnalytics(usageHost, { usageAllowances: api.usageAllowances, chatgptStatus: api.chatgptStatus, statusGet: api.statusGet, openExternalUrl: api.openExternalUrl });
  /** The models' catalogue and the speech models opened again within this long of a good reading are not read again. */
  const REFRESH_REUSE_MS = 30_000;
  let backgroundRead: Promise<void> | null = null, backgroundReadAt = -Infinity;
  /**
   * Every opening of Settings, on whatever tab, reads 模型 and 用量 again at once and unseen, so that the allowances are
   * current when they are reached: what was last known stays on the page, and a new value replaces it in place (the
   * pieces draw only what changed). No spinner, no toast; a reading that fails leaves what is shown. An opening while
   * one is under way joins it. The allowances are asked at every opening, however soon after the last (a reset must show at the next opening); only the catalogue and the speech models
   * are reused soon after a good reading. No model turn is spent: `usage.allowances` asks Codex's app-server for its
   * windows, and has Claude's and Antigravity's from what their turns reported.
   */
  function refreshInBackground(): Promise<void> {
    if (backgroundRead) return backgroundRead;
    // The first mount reads for itself; later ones are read again.
    const first = usage === null, mount = usageMount();
    const others = Date.now() - backgroundReadAt >= REFRESH_REUSE_MS;
    const reading = (async () => {
      const results = await Promise.allSettled([others ? loadCatalog(true) : Promise.resolve(), others ? loadLocalModels() : Promise.resolve(), first ? mount.ready : mount.refresh()]);
      if (others && catalog !== "failed" && providers.view().state !== "failed" && results.every(result => result.status === "fulfilled")) backgroundReadAt = Date.now();
    })().finally(() => { backgroundRead = null; });
    backgroundRead = reading;
    return reading;
  }

  /** Coalesce activity bursts and wait for the first reading before refreshing it. */
  function refreshUsage(): void {
    if (!usage || !visible || pane !== "usage" || usageTab !== "overview") return;
    usageAgain = true;
    if (usageRefresh) return;
    const current = usage;
    usageRefresh = (async () => {
      await current.ready;
      while (usage === current && usageAgain && visible && pane === "usage" && usageTab === "overview") {
        usageAgain = false;
        // A background reading that fails keeps what is shown; only the page's refresh says it failed.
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
    const ownerDrafts = Array.from(el.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-owner]:not(:disabled)')).filter(input => input === active).map(input => [input.dataset.owner!, input.value] as const);
    // The monthly limit's popover stays open over a redraw, on the gear drawn again (usage-cap.ts).
    const capOpen = cap.open();
    // What is being typed in 服務's fields stays through a drawing (a status that came in, say): it
    // is carried from the old field to the new one here, and kept nowhere else.
    const serviceDrafts = Array.from(el.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('.svc-card input, .pv-field input:not([type="file"]), .pv-field textarea')).filter(input => !input.disabled && input.value !== input.defaultValue).map((input) => [input.id, input.value] as const);
    // A menu that is open stays open when the page is drawn again (a status that came in, say).
    const openK = openAnchorKey();
    const scroll = body.scrollTop;
    body.setAttribute("aria-busy", String(loading && pane !== "about"));
    // Only what changed moves: a list drawn again stands still, a switch that was turned slides.
    // The allowances own their reading; keep that live subtree out of page HTML redraws.
    usageHost.remove();
    // What a vault entry's page holds is drawn again as it was typed.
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
    // Before the focus goes back by `data-k`, which the pickers' buttons have too.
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
    el.querySelectorAll<HTMLElement>("[data-pane]").forEach((b) => b.setAttribute("aria-current", b.dataset.pane === pane ? "page" : "false"));
    // 連結應用程式 is a dialog of its own: no list of Settings beside it (R-UI-111).
    if ((el.dataset.standalone ?? "") !== (pane === STANDALONE_PANE ? pane : "")) {
      if (pane === STANDALONE_PANE) el.dataset.standalone = pane; else delete el.dataset.standalone;
    }

    if (focused) el.querySelector<HTMLElement>(`[data-k="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    else if (focusedId) el.querySelector<HTMLElement>(`#${CSS.escape(focusedId)}`)?.focus({ preventScroll: true });
    if (openK) {
      const anchor = el.querySelector<HTMLElement>(`.sel[data-k="${openK}"]`);
      const menu = menuFor(openK);
      if (anchor && openK === "languages") openLanguages(anchor);
      else if (anchor && menu) showMenu(anchor, menu);
    }
    if (capOpen) cap.follow(body.querySelector<HTMLElement>('[data-act="usage-cap"]'));
    // The row of category chips never wraps: those that do not fit are in 更多, so it is fitted to the width the dialog has.
    if (pane === "connections") connections.painted();
    if (pane === "skills") skillLibrary.painted();
    if (pane === "safety") vault.painted();
    const renderedPane = pane;
    bindTabPages(body, key => showPaneView(renderedPane, key));
  }

  // ---------- the tabs ----------

  /** The flat list of Settings tabs. */
  function paintNav(): void {
    // A tab chosen with Enter is drawn anew here: the keyboard stays on it, and Esc still closes.
    repaintKeepingFocus(navList, document.activeElement, () => { navList.innerHTML = paneListHTML(); });
    navList.querySelectorAll<HTMLElement>("[data-pane]").forEach((b) => b.setAttribute("aria-current", b.dataset.pane === pane ? "page" : "false"));
  }

  function translateNav(): void {
    el.querySelector(".modal-nav")!.setAttribute("aria-label", t("nav.settings"));
    paintNav();
  }
  translateNav();

  /** Goes to a tab: what the tab before it had open is dropped, and the new one comes in. */
  /** 連接其他來源 in a model's choice: the ways to connect a source that can do that feature, subscriptions first
   *  (providers.ts directory). The answer and quick questions take every way. */
  function connectSource(role = ""): void {
    openPane("models");
    void loadProviders().then(() => { if (visible) providers.openRepair(role ? `connect:${role}` : "connect"); });
  }

  function openPane(next: SettingsPane, tab?: UsageTab): void {
    closeMenu();
    // A vault entry's page with a change not saved asks first; the pane opens once it is saved or left.
    if (pane === "safety" && canonicalPane(next) !== pane && vault.dirty()) { vault.leave(() => openPane(next, tab)); return; }
    if (canonicalPane(next) !== pane) clearLayerForward();
    // 用量 opens at 概覽 unless the way in names its view: it never stays on what was looked at last.
    if (tab) usageTab = tab;
    else if (canonicalPane(next) === "usage" && canonicalPane(next) !== pane) usageTab = "overview";
    pane = canonicalPane(next);
    if (pane === "about") void checkUpdate();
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
    void refreshProjectDetails();
    body.scrollTop = 0;
    paintNav();
    replay(body, "pane-in");
  }

  /** Goes to 用量's other view; 分析 reads its period again, showing what it last read until the answer comes. */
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

  // ---------- the languages ----------

  /** Opens the one picker of the languages and their variants under the dropdown of the row. */
  function openLanguages(anchor: HTMLElement): void {
    const panel = openPopover(anchor, languagePanelHTML(languageGroups, languagesOf(view())), {
      className: "menu lang-panel",
      role: "dialog",
      label: t("transcription.title"),
      onKey: languageKey,
    });
    languagePanel = panel;
    panel.addEventListener("click", (e) => {
      const chip = (e.target as Element).closest<HTMLElement>("[data-variant-menu]");
      if (chip) { openVariants(chip); return; }
      const item = (e.target as Element).closest<HTMLElement>(".lang-item");
      if (item?.dataset.language) void pickLanguage(item.dataset.language, false);
    });
    (panel.querySelector<HTMLElement>('[aria-pressed="true"], .lang-item') ?? panel).focus();
    if (languageGroups === null) void loadLanguages();
  }

  /** Opens the variants of a chosen language beside the picker, from the chip at the end of its row. */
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

  /** Right on a chip opens its variants, as a menu row with a submenu would. */
  function languageKey(e: KeyboardEvent): boolean {
    const active = document.activeElement as HTMLElement | null;
    if (e.key !== "ArrowRight" || !active?.dataset.variantMenu || !languagePanel?.contains(active)) return false;
    openVariants(active);
    return true;
  }

  /** Shows the chosen languages on the dropdown, and in the picker if it is open (keeping the focus). */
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

  /** Chooses or drops a language; the dropdown shows it at once, and goes back if the core refuses. */
  async function pickLanguage(id: string, variant: boolean): Promise<void> {
    const before = languagesOf(view());
    const result = variant
      ? chooseLanguageVariant(languageGroups ?? [], before, id)
      : toggleTranscriptionLanguage(languageGroups ?? [], before, id);
    if (!result.ok) {
      toaster.info(result.reason);
      return;
    }
    // The picker can redraw once it is the active popover, and its new rows replace the submenu's anchor.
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

  /** Reads the list of languages (again, when the picker is opened without one). */
  async function loadLanguages(): Promise<void> {
    try {
      languageGroups = (await api.languagesList()).groups;
    } catch {
      return; // the picker says the list cannot be had
    }
    if (visible) paintLanguages();
  }

  // ---------- changes ----------

  async function refreshProjectDetails(): Promise<void> {
    if (!visible || pane !== "general") return;
    const asked = ++projectRead;
    const details = await readProjects(brain?.project_folders ?? []);
    if (asked !== projectRead) return;
    projectDetails = details;
    if (visible && pane === "general") render();
  }

  function changeProjects(edit: (settings: BrainSettings) => Promise<BrainSettings>): void {
    void editProjectFolders(edit).then(settings => {
      brain = settings;
      render();
      void refreshProjectDetails();
    }).catch(error => toaster.info(describeError(error)));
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

  /**
   * A cloud model chosen in the speech-to-text picker sets the model, then the engine to the cloud
   * (the local model is kept for a return to this computer). In that order, a model the core refuses
   * leaves the engine as it was.
   */
  async function changeStt(value: string): Promise<void> {
    try {
      if (value !== sttModel(view())) brain = (await api.settingsSet("stt_cloud_model", value)).settings;
      if (sttEngine(view()) !== "cloud") brain = (await api.settingsSet("stt_engine", "cloud")).settings;
    } catch (err) {
      toaster.info(describeError(err));
    }
    render();
  }

  /**
   * Reads OpenRouter's catalog of models. The page is shown at once with 「價格載入中…」; the prices and
   * the pickers' lists go in when it comes, without drawing the page again (a key being typed stays).
   * A chosen model that OpenRouter no longer lists went back to its default: that is told, and drawn.
   */
  async function loadCatalog(force = false): Promise<void> {
    const request = ++catalogLoads;
    let next: ModelCatalog | "failed";
    try {
      [next] = await Promise.all([api.modelsCatalog(), loadProviders(force)]);
    } catch {
      // keep a catalog read earlier; else say that the prices cannot be had
      next = typeof catalog === "object" ? catalog : "failed";
    }
    if (typeof next === "object") rememberCatalog(next);
    // As the speech models: the newest read is kept even while Settings is closed, and only drawn while it is open.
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

  /** What the picker of `role` is drawn from now. */
  const lookFor = (role: PickerRole | "quick"): ModelPickerLook => role === "quick" ? quickPickerLook(view()) : (role === "vision" ? visionPickerLook(view()) : modelPickerLook(view(), role));

  // ---------- the speech models of this computer ----------

  /** Reads the catalogue (`models.local`); one that is not to be had is said in the local tab. */
  async function loadLocalModels(): Promise<void> {
    // The newest read wins, whether or not Settings is open: a read the warm-up started while it was closed is kept, or
    // the list said 正在載入 for good, since a reopening within REFRESH_REUSE_MS does not read again.
    const request = ++localLoads;
    let next: LocalModel[] | "failed";
    try {
      const listing = await api.modelsLocal();
      next = listing.models;
      // With the cloud in use the core says which model backs it up, which a failed delete may have changed.
      if (brain && brain.stt_engine !== "local" && listing.fallback !== undefined) brain = { ...brain, stt_local_model: listing.fallback };
    } catch {
      next = Array.isArray(localModels) ? localModels : "failed";
    }
    if (request !== localLoads) return;
    localModels = next;
    if (visible) paintLocal();
  }

  /** The speech-to-text picker and the price under its row follow the local models. */
  function paintLocal(): void {
    paintPrices();
    pickers.get("stt")?.update({ local: localView(view()) });
  }

  const localTitle = (name: string): string => (Array.isArray(localModels) ? localModels.find((m) => m.name === name)?.title : undefined) ?? name;

  /**
   * The user chose a model of the catalogue (and, if it had to be downloaded, said yes to its size).
   * The core downloads it, with progress that arrives as events, and only then makes it the local
   * engine: a download that fails or is cancelled leaves the engine in use as it was.
   */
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
      // the list stays as it was
    }
    if (visible) paintLocal();
  }

  async function cancelLocal(): Promise<void> {
    try {
      await api.modelsLocalCancel();
    } catch {
      // the download goes on; the user can press the button again
    }
  }

  async function deleteLocal(name: string): Promise<void> {
    try {
      const reply = await api.modelsLocalDelete(name);
      // Deleting the model that backed up the cloud names another, or none, in its place.
      if (brain && reply.fallback !== undefined) brain = { ...brain, stt_local_model: reply.fallback };
    } catch {
      toaster.info(t("local.deleteFailed", { p0: localTitle(name) }));
    }
    await loadLocalModels();
  }

  /** The progress of the download under way. */
  function followDownload(event: MainEvent): void {
    if (event.type !== "ModelProgress" || localDownload?.name !== event.name) return;
    localDownload = { name: event.name, done: event.done, total: event.total };
    pickers.get("stt")?.update({ local: localView(view()) });
  }
  app.onEvent(followDownload);

  /**
   * Makes the pickers of the model rows work, on the buttons settings-view.ts drew, and the 看圖片
   * picker of 服務, whose stars are the answer model's (`visionPickerLook`).
   */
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

  /** The saving of favourites, one after the other, so that a quick second star is not saved before the first. */
  let savingFavorites: Promise<void> = Promise.resolve();

  /**
   * A star pressed in a picker. The picker shows it at once; here it is saved (the whole map: the core
   * keeps the favourites of every role in one setting). A refusal puts the list back as it was.
   */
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
      // 看圖片 shows the answer model's stars.
      if (role === "answer") pickers.get("vision")?.update({ favorites: brain?.model_favorites?.answer ?? [] });
      if (role === "answer") pickers.get("quick")?.update({ favorites: brain?.model_favorites?.answer ?? [] });
    });
    return savingFavorites;
  }

  /** A model chosen in a picker (a local speech model is chosen in its own tab: `useLocal`). */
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

  // ---------- the microphone and its level ----------

  // After a core restart the app switches the new core's monitoring back on by itself.
  const monitor = new MonitorSwitch(api.audioMonitor);
  /** The window is in use. It is taken to be, until it says otherwise: the page was just opened by a person. */
  let windowFocused = true;
  let microphoneTimer: ReturnType<typeof setInterval> | undefined;

  /**
   * The microphone is listened to while the page is on screen and the window is in use, and on a Mac only once the owner has
   * allowed it: the meter never brings up macOS's question (測試麥克風 does).
   */
  function syncMonitor(): void {
    const want = visible && pane === "dictation" && !document.hidden && windowFocused && (microphone === null || microphone === "allowed");
    monitor.set(want);
    if (want && microphoneTimer === undefined) {
      microphoneTimer = setInterval(() => {
        // a search that 「重新搜尋麥克風」 started is not overtaken by a quicker, plainer read
        const anchor = el.querySelector<HTMLElement>('[data-k="mic"]');
        if (anchor && !searchingMicrophones) void refreshMicrophones(anchor, false);
      }, 750);
    } else if (!want) {
      clearInterval(microphoneTimer);
      microphoneTimer = undefined;
      microphoneReads++;
      // No more levels come: the meter would stay lit at the last one.
      onLevel(0);
    }
  }

  function onLevel(value: number): void {
    setMeter(el.querySelector(".mic-ctl .meter"), value);
  }

  /** Which reading of the microphones is the latest, so that an older, slower one is dropped. */
  let microphoneReads = 0;

  /**
   * Reads the microphones again when their menu is opened: a headset may have been plugged in, or
   * the Windows default changed, since the page was shown. The menu is already open with the list
   * there was; if the new list differs, the menu and the button's own label are drawn again.
   */
  async function refreshMicrophones(anchor: HTMLElement, refresh = true): Promise<void> {
    const mine = ++microphoneReads;
    let fresh: AudioDevices;
    try {
      fresh = await api.audioDevices(refresh);
    } catch {
      return; // the list there was stays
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

  /**
   * 「重新搜尋麥克風」: reads the microphones again while the menu stays open, its item saying that it
   * searches, and then shows the list that was found (the same one, if nothing was plugged in).
   */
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

  // ---------- events ----------

 el.addEventListener("click", (e) => {
    const target = e.target as Element;
    if (ownerControls.click(target)) return;
    if (target.closest('.tg[data-k="auto-learn"]')) {
      void changeDevice({ auto_learn: !app.device().auto_learn });
      return;
    }
    if (target.closest('.tg[data-k="auto-update"]')) {
      void changeDevice({ auto_update: !app.device().auto_update }).then(() => { if (app.device().auto_update) void checkUpdate(); });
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
    // the vault and the skill library open their own dropdowns' menus (vault.ts, skill-library.ts)
    const choose = target.closest<HTMLElement>(".sel");
    if (choose?.dataset.k === "routine-timezone") { openTimezoneMenu(choose, brain?.routine_timezone ?? "", value => void changeBrain("routine_timezone", value)); return; }
    if (choose && !choose.closest(".vault, .skl, #svc-dialog")) {
      if (menuIsOpenFor(choose)) {
        closeMenu();
        return;
      }
      if (choose.dataset.k === "languages") {
        openLanguages(choose);
        return;
      }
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
      case "project-add":
        void api.pickOutputFolder().then(path => {
          if (path !== null) changeProjects(current => rememberProject(current, path));
        }).catch(error => toaster.info(describeError(error)));
        break;
      case "project-remove": {
        const button = target.closest<HTMLElement>("[data-project]")!;
        const path = brain?.project_folders?.[Number(button.dataset.project)];
        if (path === undefined) break;
        // The row's × (R-UI-56): ask before removing the folder from the list.
        const name = projectDetails.get(path)?.name ?? folderName(path);
        void confirmDelete(name, { quiet: true, words: { title: t("confirm.removeTitle", { p0: name }), hint: t("projectFolders.removeHint"), action: t("projectFolders.remove") } }).then(yes => {
          if (yes) changeProjects(async current => (await api.settingsSet("project_folders",
            (current.project_folders ?? []).filter(project => project !== path))).settings);
        });
        break;
      }
      case "update-check": void checkUpdate(); break;
      case "update-install": void checkUpdate("install"); break;
      case "update-cancel": void checkUpdate("cancel"); break;
      case "update-releases":
        void api.openExternalUrl("https://github.com/Jheng-Kai/Raphael/releases").catch(error => toaster.info(describeError(error)));
        break;
      case 'copy-code':
        void copyButton(target.closest<HTMLElement>('[data-act="copy-code"]')!, target.closest('.message-code')?.querySelector('code')?.textContent ?? '').catch(error => toaster.info(describeError(error)));
        break;
      case "close":
        backSettings();
        break;
      case "mic-ask": {
        // The owner's own press: macOS asks, once, and the meter opens when they allow it.
        const button = target.closest<HTMLButtonElement>('[data-act="mic-ask"]');
        if (button) button.disabled = true;
        void api.microphoneAsk().catch(() => false).then(() => readMicrophone()).finally(() => { if (button?.isConnected) button.disabled = false; });
        break;
      }
      case "keys-edit":
        keysDialog = openShortcutEditor(app, () => { if (visible) render(); });
        break;
      case "help":
        void api.openExternalUrl("https://github.com/Jheng-Kai/Raphael/issues").catch(error => toaster.info(describeError(error)));
        break;
      case "license":
        e.preventDefault();
        toaster.info(t("settings.085"));
        break;
    }
  });

  // `change` comes when a field loses focus or Enter is pressed: no save button needed. The key is
  // the exception: it is sent by Enter or 貼上 only, never by leaving the field (keyfield.ts), so
  // that 取消 after typing a replacement does not store it.
  // 關於我 folds back to its first lines when it is left (owner-settings.css).
  el.addEventListener("focusout", (e) => { if (e.target instanceof HTMLTextAreaElement && e.target.dataset.owner === "owner_about") e.target.scrollTop = 0; });
  el.addEventListener("change", (e) => {
    void ownerControls.change(e.target as Element);
    void providers.change(e.target as Element);
  });
  // A long list of apps draws its next rows as it is scrolled (scroll does not bubble: the capture phase sees it).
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
  // Menus consume their own Escape; the panel and native window controls share one Tab loop.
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
      // A dialog over the settings (a service of 連接) keeps the focus to itself.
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

  /** Reads macOS's answer for the microphone again; the page and the meter follow a change. */
  async function readMicrophone(): Promise<void> {
    const value = await api.microphonePermission().catch(() => microphone);
    if (value === microphone) return;
    microphone = value;
    if (visible) render();
    syncMonitor();
  }

  const onFocus = (): void => {
    windowFocused = true;
    syncMonitor();
    // Back from System Settings: a microphone allowed there opens the meter at once, and Accessibility given there
    // takes its note away (R-PRIV-AX-01).
    if (visible && pane === "dictation") {
      void readMicrophone();      void api.accessibilityAccess().then((value) => {
        if (value === accessibility || !visible) return;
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

  /** Reads what the settings show; the returned step keeps it and says whether anything changed. */
  async function readSettings(): Promise<() => boolean> {
    const [brainResult, keyResult, statusResult, devicesResult, altgrResult, versionResult, languagesResult, microphoneResult, accessibilityResult] = await Promise.allSettled([
      api.settingsGet(),
      api.secretsStatus(),
      api.statusGet(),
      api.audioDevices(),
      api.keyboardHasAltgr(),
      getVersion(),
      api.languagesList(),
      api.microphonePermission(),
      api.accessibilityAccess(),
      // Read again: the settings may have changed since the window started. `refreshDevice` puts
      // the answer in `app.device()` itself, or drops it if a newer read or write overtook it.
      app.refreshDevice(),
    ]);
    return () => {
      const before = JSON.stringify([brain, hasKey, openrouter, spend, devices, altgr, microphone, accessibility, version, languageGroups]);
      brain = brainResult.status === "fulfilled" ? brainResult.value.settings : null;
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
      // Escape or the close on a vault entry's page with a change not saved: the dialog asks, and Settings closes once it is
      // saved or left.
      if (direction === "back" && pane === "safety" && vault.dirty()) { vault.leave(() => closeLayerBack(() => app.closeSettings(), settingsNavigation)); return true; }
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
  /** Puts the panel at tab `next` showing what `navView` named. */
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
      // Connect apps opens on what it already holds: its lists, the store and Composio's catalog are read once the app
      // is idle after launch, not when the owner first asks for them. Opening reads them again quietly.
      if (!connectionsWarmed) {
        connectionsWarmed = true;
        // After the first view, and one read at a time with the other optional reads (startup-reads.ts).
        const warm = (): void => {
          if (!(visible && pane === "connections")) void optionalRead(() => connections.load());
          // The models' usage too, once after launch.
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
      stopOutside = registerDismissal(el.querySelector<HTMLElement>(".modal")!, () => app.closeSettings(), undefined, undefined, settingsNavigation);
      cliBrains.start();
      document.addEventListener("keydown", settingsKey);
      const mine = ++loads;
      loading = !readOnce;
      // the first tab, unless the way in knows better (the report that says there is no key goes to the key)
      pane = open && PANES.some((p) => p.id === canonicalPane(open as SettingsPane)) ? canonicalPane(open as SettingsPane) : "general";
      // Every opening starts afresh: 用量 at 概覽.
      usageTab = "overview";
      connections.reset();
      rules.reset();
      vault.reset();
      skillLibrary.reset();
      services.reset();
      providers.reset();
      if (pane === "about") void checkUpdate();
      if (pane === "connections") void connections.load();
      if (pane === "safety") { void rules.load(); void vault.load(); }
      if (pane === "skills") void skillLibrary.load(skillId);
      if (pane === "tools") void services.load();
      if (pane === "models") void loadProviders();
      // At once, whatever the tab: the allowances are current by the time they are reached.
      void refreshInBackground();
      body.scrollTop = 0;
      closeMenu();
      render();
      paintNav();
      el.querySelector<HTMLElement>("#set-title")?.focus();
      const apply = await readSettings();
      if (mine !== loads || !visible) return;
      // Nothing is redrawn under the owner's hands unless the read found something new.
      if (apply() || loading) { loading = false; render(); }
      void refreshProjectDetails();
      // The microphone's answer is known now: the meter follows it.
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
            // A feature with no model: its own row, and its choice open.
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
            // A saved key that Composio refused is replaced where saved keys are kept: 安全 › 保管箱 (#320).
            openPane("safety");
            await vault.editComposio();
          }
        } else if (target === "relogin") {
          // `repair:relogin:composio:<slug>`: the notice of a lost connection signs in to that app again, on its own page.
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
      // On the allowances' own tab the opening waits for their first reading; elsewhere it never waits for them.
      if (pane === "usage" && usageTab === "overview") await usage?.ready;
    },
    hide() {
      visible = false;
      clearTimeout(updateTimer);
     stopOutside();
      for (const picker of pickers.values()) picker.close();
      cliBrains.stop();
      // The usage stays mounted with what it last read: the next opening reads it again, unseen (`refreshInBackground`).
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
