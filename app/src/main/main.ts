import { watchWindowVisibility } from "./window-visibility";
import { onLocaleChange, setLocale, t } from "./i18n";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";

import { loadGlyphTexture } from "../overlay/emblem";
import { dropEchoTitles } from "./message-tooltip";
import * as api from "./api";
import "./slime.css";
import "./member-profile.css";
import "./card.css";
import "../shared/cancel-gesture.css";
import "../shared/task-action.css";
import "./composer-rich.css";
import "./agent.css";
import "./message-rich.css";
import "./missing.css";
import "./page-card.css";
import "./page-view.css";
import "./report-page.css";
import "./model-picker.css";
import "./avatar.css";
import "./connection-setup.css";
import "./automations.css";
import "./conversations.css";
import "./members.css";
import { configureRooms } from "./group-chats";
import { createAgent } from "./pages/agent";
import { createDictionary } from "./pages/dictionary";
import { createHistory } from "./pages/history";
import { createDictationOverview } from "./pages/dictation-overview";
import { createDictation } from "./pages/dictation";
import { createSettings } from "./pages/settings";
import { isDictationPage, resolvePage, START_PAGE } from "./navigation-pages";
import { applyAppearance } from "./owner-settings";
import { DeviceState } from "./device";
import { resumeModels } from "./models";
import { speechInUse } from "./hotkey-recording";
import { mountOnboarding } from "./onboarding";
import { tellNews } from "./whats-new";
import { createTour, type Tour } from "./tour";
import { fitGuideWindow, releaseGuideWindow } from "./guide-window";
import { clearLayerForward, setLayerPlace, type NavStep } from "./nav-history";
import { layerMark } from "./nav-layers";
import { PlaceHistory, stepPlace, type MainPlace } from "./place-history";
import { frameNavigation, hasOpenLayer, stepOpenLayer } from "./dismissals";
import { installNavInput, installNavNotes } from "./nav-input";
import { createSidebar } from "./sidebar";
import { setOwnerProfile } from "./owner-avatar";
import { setReplySpeechEnabled } from "./reply-speech";
import { emblemTextureArrived, loadAvatar } from "./avatar";
import { followDictation, installWindowHotkeys } from "./window-hotkeys";
import { installFocusKeys } from "./focus-keys";
import { installContextMenus } from "./context-menu";
import { installLinkOpener } from "./link-opener";
import { prefetchEmojiWhenIdle } from "./emoji-data";
import { fixedDevicePatch } from "./device-fixed";
import { followTrackpad } from "./trackpad";
import { followTray, isTrayAction } from "./tray-open";
import { followTemplateFile, openPendingTemplate, type TemplateOpenTarget } from "./template-open";
import { followConversationChrome, installWindowChrome, labelWindowControls, showMaximized } from "./window-chrome";
import { IS_MAC, markPlatform } from "../shared/platform";
import { guardImeKeys } from "../shared/ime";
import { setVideoBase } from "./timeline";
import { sizeFieldsByScript } from "../shared/field-sizing";
import { installWindowZoom } from "./window-zoom";
import { setPageZoom } from "./frame-zoom";
import { followDisplay, followWindowScale } from "./pixel-grid";
import { followPaneWidth } from "./pane-width";
import { stopOffscreenSlimes } from "./slime-offscreen";
import { watchChipRows } from "./chip-scroll";
import { markScrolling, markUnder } from "./scroll-marks";
import type { PageArgument, AppContext, DeviceSettings, MainEvent, MainPageId, Page, PageId } from "./types";
import { Undoable } from "./undo";
import { Cleared } from "./cleared";
import { leave, setToastPlace, toaster } from "./ui";
import { firstViewShown, holdOptionalReads, optionalRead } from "./startup-reads";
import { recallOwner, rememberOwner } from "./startup-snapshot";
import { accessibilityTeller, bindMissing, clearCoreDown, databaseRecovery, mountDatabaseRecovery, mountNewerDataUpdate, noticeHTML, showCoreDown, type DatabaseRecovery } from "./missing";
import { followDeviceLogin } from "./device-login";
import "./styles.css";
import "./sidebar.css";

guardImeKeys();
sizeFieldsByScript();
markScrolling(document);
markUnder(document);

const GLYPH_URL = "/brand/glyph-ring.png";

const DEFAULT_DEVICE: DeviceSettings = {
  dictation: true,
  dictation_keys: ["AltRight"],
  dictation_mode: "toggle",
  paste_last_keys: ["AltRight+V"],
  agent_keys: ["AltRight+Space"],
  tidy_keys: ["AltRight+T"],
  microphone: null,
  emblem_size: 120,
  subtitles: "on",
  appearance: "system",
  ui_language: "zh-TW",
  autostart: true,
  auto_learn: false,
  detailed_analysis: false,
  onboarded: false,
  tour_offered: false,
};

const RESHOW_MS = 1000;


const prefersDark = matchMedia("(prefers-color-scheme: dark)");
const device = new DeviceState(
  DEFAULT_DEVICE,
  { get: api.deviceSettingsGet, set: api.deviceSettingsSet },
  () => {
    applyTheme();
    setLocale(device.get().ui_language);
    window.dispatchEvent(new Event("raphael:device"));
  },
);

function applyTheme(): void {
  const { appearance } = device.get();
  applyAppearance(appearance, prefersDark.matches);
}
prefersDark.addEventListener("change", applyTheme);

function mountWindowChrome(): void {
  markPlatform();
  const chrome = document.getElementById("window-chrome")!;
  followConversationChrome(document.getElementById("main")!, chrome);
  followPaneWidth(document.getElementById("main")!);
  const translate = (): void =>
    labelWindowControls(chrome, {
      controls: t("window.controls"),
      minimize: t("window.minimize"),
      maximize: t("window.maximize"),
      close: t("window.close"),
    });
  translate();
  onLocaleChange(translate);
  try {
    installWindowChrome(document, getCurrentWindow(), ({ maximized, fullscreen }) => {
      document.documentElement.dataset.windowMaximized = String(maximized);
      document.documentElement.toggleAttribute("data-window-fullscreen", fullscreen);
      showMaximized(chrome, maximized);
    });
  } catch (error) {
    console.warn("main: window controls are unavailable outside Tauri", error);
  }
  try {
    const webview = getCurrentWebview();
    const gridZoom = IS_MAC ? followWindowScale(getCurrentWindow()) : null;
    if (!gridZoom) followDisplay();
    installWindowZoom(window, async factor => {
      await webview.setZoom(factor);
      if (gridZoom) { setPageZoom(factor); gridZoom(factor); }
    });
  } catch (error) {
    console.warn("main: window zoom is unavailable outside Tauri", error);
  }
}

async function start(): Promise<void> {
  holdOptionalReads();
  applyTheme();
  installFocusKeys(document);
  let deviceRead = false;
  try {
    await device.refresh();
    deviceRead = true;
  } catch (err) {
    console.error("main: could not read the device settings", err);
  }
  const fixed = deviceRead ? fixedDevicePatch(device.get()) : null;
  if (fixed) void device.set(fixed).catch((err) => console.error("main: could not keep the fixed device settings", err));
  installWindowHotkeys(() => device.get());
  void loadGlyphTexture(GLYPH_URL).then(image => emblemTextureArrived(!!image));

  installContextMenus(document);
  installLinkOpener();
  dropEchoTitles(document);
  prefetchEmojiWhenIdle();

  const listeners = new Set<(event: MainEvent) => void>();
  let tour: Tour | null = null;
  const ctx: AppContext = {
    go,
    showDay(date) {
      history.setDay(date);
      go("history");
    },
    device: () => device.get(),
    refreshDevice: () => device.refresh(),
    setDevice: (patch) => device.set(patch),
    onEvent(handler) {
      listeners.add(handler);
      return () => void listeners.delete(handler);
    },
    undo: new Undoable(toaster),
    cleared: new Cleared(),
    closeSettings: () => closeSettings(),
  };

  bindMissing(document, go);
  const history = createHistory(ctx);
  const dictionary = createDictionary(ctx);
  const overview = createDictationOverview(ctx);
  const placeHistory = new PlaceHistory();
  let stepping = false;
  const dictation = createDictation(ctx, { overview, history, dictionary }, tab => {
    clearLayerForward();
    dictation.setTab(tab);
    main.scrollTop = 0;
  });
  const agent = createAgent(ctx, {
    changed: notePlace,
    resolved: (member, conversation) => placeHistory.resolveConversation(member, conversation),
  });
  const settings = createSettings(ctx);
  configureRooms(ctx);
  const pages: Record<MainPageId | "settings", Page> = { dictation, agent, settings };

  const nav = document.getElementById("nav")!;
  const main = document.getElementById("main")!;
  const guide = document.getElementById("ob")!;
  createSidebar(nav, agent.sidebar, ctx);
  watchWindowVisibility();
  stopOffscreenSlimes(document.body);
watchChipRows(document.body);
  void loadAvatar(api.avatarGet);
  void agent.loadSidebar();
  nav.addEventListener("click", (e) => {
    if ((e.target as Element).closest("[data-connect-apps]")) { go("settings", "connections"); return; }
  });
  async function refreshOwner(): Promise<void> {
    try {
      const { settings: value } = await api.settingsGet();
      setOwnerProfile(value);
      rememberOwner(value);
      setReplySpeechEnabled(value.speech_enabled !== false);
      void optionalRead(() => settings.preload());
    } catch (err) {
      const recovery = databaseRecovery(err);
      if (recovery) {
        showStartupFailure("database_recovery", recovery);
        return;
      }
      if ((err instanceof Error ? err.message : err) === "[1007] newer_database") {
        showStartupFailure("newer_database");
        return;
      }
      setTimeout(() => void refreshOwner(), 1000);
    }
  }
  ctx.onEvent(event => { if (event.type === "SettingsChanged") void refreshOwner(); });
  const owner = recallOwner();
  if (owner) setOwnerProfile(owner);
  void refreshOwner();
  for (const page of Object.values(pages)) if (page !== settings) main.append(page.el);
  document.getElementById("window-chrome")!.before(settings.el);

  let current: MainPageId | null = null;
  let settingsOpen = false;
  let dictationEnabled = device.get().dictation !== false;
  setToastPlace(() => JSON.stringify(settingsOpen ? ["settings", settings.pane()]
    : !guide.hidden ? ["guide"]
    : current === "agent" ? [current, agent.currentChatPlace(), agent.conversationShown(), agent.settingsOf()]
    : [current, current === "dictation" ? dictation.tab() : null]));
  tour = createTour({ ...ctx, isConversation: () => current === "agent" && guide.hidden && !settingsOpen && agent.conversationShown(),
    practiseKeys: on => void api.hotkeysPractice(on).catch(error => console.warn("tour: the keys could not be practised", error)),
    rehearse: (prefix, text) => void api.overlayRehearse(prefix, text).catch(error => console.warn("tour: the corner could not answer", error)) });
  let opener: HTMLElement | null = null;
  let shownAt = 0;
  let agentPageTold = false;
  function tellAgentPage(): void {
    tour?.conversationChanged();
    const shown = current === "agent" && !settingsOpen && guide.hidden !== false && agent.settingsOf() === null;
    if (shown === agentPageTold) return;
    agentPageTold = shown;
    void api.agentPageShown(shown).catch(() => {});
  }

  const tellAccessibility = accessibilityTeller(() => speechInUse(device.get()) && guide.hidden && current !== null && (current !== "agent" || agent.placeKnown()));
  window.addEventListener("focus", tellAccessibility);

  function notePlace(): void {
    toaster.sync();
    if (stepping || !current || !guide.hidden || current === "agent" && !agent.placeKnown()) return;
    const place: MainPlace = current === "agent" ? agent.currentChatPlace() : { page: current };
    if (placeHistory.arrive(place, layerMark())) clearLayerForward();
    setLayerPlace(placeHistory.currentVisit());
    tellAccessibility();
  }

  function step(direction: NavStep): void {
    notePlace();
    stepping = true;
    try {
      stepPlace(direction, placeHistory, {
        layer: (direction, since) => !!tour?.navigate(direction) || stepOpenLayer(direction, since) || !guide.hidden,
        leave: () => current === "agent" && agent.keepNavigationPlace(),
        exists: place => place.page === "member" || place.page === "room" ? agent.chatPlaceExists(place)
          : dictationEnabled || !isDictationPage(place.page),
        show(place) {
          setLayerPlace(placeHistory.currentVisit());
          if (place.page === "member" || place.page === "room") {
            agent.showChatPlace(place);
            if (current !== "agent") showPage("agent");
          } else showPage(place.page);
        },
      });
    } finally { stepping = false; }
  }

  installNavInput(window, step, hasOpenLayer);
  window.addEventListener("message", event => {
    const direction = frameNavigation(event);
    if (direction) step(direction);
  });
  installNavNotes(window, clearLayerForward);

  function go(id: PageId, arg?: PageArgument): void {
    clearLayerForward();
    if (id === "settings") openSettings(arg?.startsWith("draft:") ? undefined : arg);
    else showPage(id, arg?.startsWith("draft:") || id === "agent" && (arg === "computer" || arg === "raphael" || isTrayAction(arg) || arg?.startsWith("member-settings:")) ? arg : undefined);
    notePlace();
  }

  function showPage(target: Exclude<PageId, "settings">, arg?: PageArgument, dismissSettings = true): void {
    const { page: id, tab } = resolvePage(target, dictationEnabled);
    if (settingsOpen && dismissSettings) closeSettings(false);
    if (current && current !== id) pages[current].hide();
    if (tab) dictation.setTab(tab, false);
    current = id;
    for (const page of Object.values(pages)) if (page !== settings) page.el.hidden = page.id !== id;
    main.scrollTop = 0;
    shownAt = performance.now();
    void pages[id].show(arg);
    tellAgentPage();
  }

  let speechDownloadGeneration = 0;
  let stoppingSpeechDownloads = Promise.resolve();
  let speechOn = speechInUse(device.get());

  async function resumeSpeechModels(): Promise<void> {
    const generation = speechDownloadGeneration;
    const wanted = () => speechOn && generation === speechDownloadGeneration;
    await stoppingSpeechDownloads;
    if (!wanted()) return;
    await resumeModels({
      status: api.modelsStatus,
      ensure: names => wanted() ? api.modelsEnsure(names) : Promise.resolve({ ok: true }),
    }, message => { if (wanted()) console.warn("main:", message); });
  }

  window.addEventListener("raphael:device", () => {
    const enabled = device.get().dictation !== false;
    if (enabled !== dictationEnabled) {
      dictationEnabled = enabled;
      if (!enabled && current === "dictation") {
        showPage(START_PAGE, undefined, false);
        notePlace();
      }
    }
    const speech = speechInUse(device.get());
    if (speech === speechOn) return;
    speechOn = speech;
    speechDownloadGeneration++;
    if (speech) {
      if (guide.hidden) void resumeSpeechModels();
      return;
    }
    stoppingSpeechDownloads = api.modelsCancelEnsure().then(() => {}, error => {
      console.warn("main: could not stop automatic speech downloads", error);
    });
  });

  let stopLeaving: (() => void) | null = null;

  function openSettings(pane?: PageArgument): void {
    if (settingsOpen) {
      if (pane?.startsWith("repair:") || pane?.startsWith("skill:")) void settings.show(pane);
      return;
    }
    settingsOpen = true;
    stopLeaving?.();
    stopLeaving = null;
    document.documentElement.dataset.windowModal = "true";
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    settings.el.hidden = false;
    document.querySelector<HTMLElement>(".wbody")!.inert = true;
    void settings.show(pane);
    tellAgentPage();
  }

  function closeSettings(restoreFocus = true): void {
    if (!settingsOpen) return;
    settingsOpen = false;
    delete document.documentElement.dataset.windowModal;
    settings.hide();
    stopLeaving = leave(settings.el, 140, () => {
      settings.el.hidden = true;
      stopLeaving = null;
    });
    document.querySelector<HTMLElement>(".wbody")!.inert = false;
    if (restoreFocus) opener?.focus();
    opener = null;
    tellAgentPage();
  }

  const comeBack = (): void => {
    if (!current || document.hidden || settingsOpen || performance.now() - shownAt < RESHOW_MS) return;
    if (current !== "dictation" || dictation.tab() === "overview") return;
    shownAt = performance.now();
    void (dictation.tab() === "history" ? history : dictionary).show();
  };
  window.addEventListener("focus", comeBack);
  document.addEventListener("visibilitychange", () => {
    console.info(`main page: document ${document.visibilityState}`);
    if (!document.hidden) comeBack();
  });


  const tray = { inGuide: () => !guide.hidden, go };
  ctx.onEvent(event => followTray(event, tray));
  ctx.onEvent(followTrackpad);

  const templateFile: TemplateOpenTarget = {
    inGuide: () => !guide.hidden,
    take: api.memberTemplatePending,
    go,
    review: (text) => void window.dispatchEvent(new CustomEvent("raphael:template-file", { detail: text })),
  };
  ctx.onEvent((event) => followTemplateFile(event, templateFile));

  const readVideoBase = (): void => {
    if (IS_MAC) api.pagesVideoBase().then(({ base }) => setVideoBase(base), () => setVideoBase(null));
  };
  readVideoBase();
  api.subscribeMainEvents((event) => {
    if (event.type === "CoreReady") { console.info("main page: CoreReady"); readVideoBase(); clearCoreDown(); }
    if (event.type === "SetupMissing") showCoreDown(event.missing);
    followDeviceLogin(event);
    if (event.type === "Dictation") followDictation(event.phase, event.agent);
    if (event.type === "DictationPasted" && dictationEnabled) {
      document.activeElement?.dispatchEvent(new CustomEvent("dictation-pasted", { detail: event.text, bubbles: true }));
    }
    listeners.forEach((handler) => handler(event));
  }).catch((err) => {
    console.warn("main: no events from the app", err);
  });

  function startGuide(): void {
    document.documentElement.dataset.windowLayout = "onboarding";
    document.querySelector<HTMLElement>(".wbody")!.hidden = true;
    guide.hidden = false;
    const strip = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--window-controls-height")) || 32;
    const room = async (): Promise<{ width: number; height: number } | null> => {
      const screen = await currentMonitor();
      return screen ? { width: screen.workArea.size.width / screen.scaleFactor, height: screen.workArea.size.height / screen.scaleFactor } : null;
    };
    try { void fitGuideWindow(getCurrentWindow(), strip, document.documentElement, room).catch((err) => console.warn("main: the guide window keeps its size", err)); }
    catch (err) { console.warn("main: no native window for the guide", err); }
    tellAgentPage();
    mountOnboarding(
      guide,
      {
        onDone: () => {
          void releaseGuideWindow().catch((err) => console.warn("main: the window did not get its size back", err));
          guide.hidden = true;
          showPages();
          tellAgentPage();
          go(START_PAGE);
          firstViewShown();
          tour?.offerOnce();
          void openPendingTemplate(templateFile).catch((err) => console.warn("main: the opened template file was not shown", err));
          void resumeSpeechModels();
        },
      },
      ctx,
    );
  }

  const news = (firstRun: boolean): void => void tellNews(firstRun).catch((err) => console.warn("main: the news of this version was not shown", err));
  if (deviceRead && !device.get().onboarded) {
    startGuide();
    news(true);
  } else {
    showPages();
    go(START_PAGE);
    firstViewShown();
    if (deviceRead && device.get().onboarded) {
      tour?.offerOnce();
      if (device.get().tour_offered) news(false);
    }
    void openPendingTemplate(templateFile).catch((err) => console.warn("main: the opened template file was not shown", err));
    void resumeSpeechModels();
  }
}

function showPages(): void {
  document.documentElement.dataset.windowLayout = "main";
  document.querySelector<HTMLElement>(".wbody")!.hidden = false;
}

function showStartupFailure(requirement: "startup" | "newer_database" | "database_recovery", recovery?: DatabaseRecovery): void {
  firstViewShown();
  document.getElementById("ob")!.hidden = true;
  showPages();
  const main = document.getElementById("main");
  if (requirement === "newer_database" || requirement === "database_recovery") {
    document.getElementById("nav")!.hidden = true;
    if (main && !main.classList.contains("startup-failed")) {
      main.classList.add("startup-failed");
      if (recovery) mountDatabaseRecovery(main, recovery);
      else mountNewerDataUpdate(main);
    }
    return;
  }
  main?.insertAdjacentHTML("afterbegin", noticeHTML(requirement));
}

mountWindowChrome();
start().catch((err) => {
  console.error("main: could not start", err);
  showStartupFailure("startup");
});
