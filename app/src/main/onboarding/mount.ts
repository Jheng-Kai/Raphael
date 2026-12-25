import { deferRepaint } from "../composition";
import { keepView } from "../repaint";
import { bindLayerCancels, bindNavLayer, LayerViews } from "../nav-layers";
import { onLocaleChange, t } from "../i18n";
import { Emblem } from "../../overlay/emblem";

import * as api from "../api";
import { createCliBrains } from "../cli-brains";
import { createProviders } from "../providers";
import { describeError } from "../format";
import { wireKeyField } from "../keyfield";
import { UI_LANGUAGES } from "../pages/settings-view";
import { languageButtonHTML, openLanguagePicker } from "../language-picker";
import { dictationLanguagesFor } from "../languages";
import type { InventoryView } from "../apps-inventory";
import { storePlugin } from "../plugins-data";
import { composioKeyProblem, ownServerApps, ownServerForm } from "../connections";
import { openConnectionSetup } from "../connection-setup";
import { modelRowHTML, mountModelPicker, type ModelPickerLook, modelDisplayName } from "../model-picker";
import { createServices, onboardingAbilitiesHTML, syncServiceSaves } from "../services";
import { cleanName, isMemberNameTaken, primaryIdOf, RAPHAEL_ID } from "../members";
import { pickSlime } from "../slime";
import { selectSlimeTab, slimeKeys } from "../slime-tabs";
import type { AppContext, BrainSettings, MainEvent, ModelCatalog, StoreService } from "../types";
import { clearFieldError, actionRow, closeMenu, esc, backButton, centrePlaceholder, iconButton, openMenuOnArrow, swapHTML, toaster } from "../ui";
import { SERVICES_WAIT_MS, mergeServices, within } from "./helpers";
import { type FlowState, initialState, isLast, reduce } from "./flow";
import {
  type ComposioView, DEMOS, abilitiesHTML, demoAsk, demoReply, emptyComposioView, firstFaceHTML, firstSlimeHTML, servicesHTML, servicesListHTML, toolsHTML, toolsListHTML, welcomeHTML,
} from "./screens";

const EMBLEM_PX = 96;

export interface GuideResult {
  finished: boolean;
}

export interface GuideOptions {
  onDone: (result: GuideResult) => void;
}

function focusSelector(host: HTMLElement): string {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !host.contains(active)) return "";
  if (active.id) return `#${active.id}`;
  if (active.dataset.k) return `[data-k="${active.dataset.k}"]`;
  if (active.dataset.ob && active.dataset.id) return `[data-ob="${active.dataset.ob}"][data-id="${active.dataset.id}"]`;
  return active.dataset.ob ? `[data-ob="${active.dataset.ob}"]` : "";
}

export function mountOnboarding(root: HTMLElement, options: GuideOptions, app: AppContext): void {
  let flow: FlowState = initialState();
  const steps = new LayerViews(flow.step);
  bindNavLayer(root, () => {}, {
    active: () => !destroyed,
    step: direction => {
      if (finishing) return true;
      const show = (): void => { steps.step(direction, step => { flow = { ...flow, step }; render(); }); };
      const at = flow;
      if (flow.step === "slime" && direction !== "back") void keepFirst().then(kept => { if (kept && flow === at) show(); });
      else show();
      return true;
    },
  });
  let finishing = false;
  let destroyed = false;
  const lifetime = new AbortController();
  const { signal } = lifetime;

  let toolsQuery = "";

  const START_LOOK = "slime:blue-plain";
  let firstName = "";
  let firstSlime = START_LOOK;
  let firstId: number | null = null;
  let firstKept: { name: string; avatar: string } | null = null;
  let firstRead = false;
  let firstSaving = false;

  let services: StoreService[] | "loading" | "failed" = "loading";
  let servicesLoaded = false;
  let servicesReading = false;
  let servicesRead = 0;
  let inventory: InventoryView = "loading";
  let inventoryRead = 0;
  const ownServers = new Map<string, string>();
  const savedServers = new Map<string, string>();
  let inventoryChanged = false;
  let waitingService: { id: string } | null = null;
  let connectFailed: string | null = null;
  let query = "";
  let composio: ComposioView = emptyComposioView();
  let composioError: (() => string) | null = null;
  let serverEntry: { id: string; busy: boolean } | null = null;
  let serverError: (() => string) | null = null;
  const servicesView = () => ({
    services, inventory, savedServers, waiting: waitingService?.id ?? null, failed: connectFailed, query,
    composio: { ...composio, error: composioError?.() ?? null },
    server: serverEntry ? { ...serverEntry, error: serverError?.() ?? null } : null,
  });

  let emblem: Emblem | null = null;

  let brain: BrainSettings | null = null;
  let catalog: ModelCatalog | null | "loading" = "loading";
  const abilities = createServices({
    root, signal,
    visible: () => !destroyed && flow.step === "abilities",
    redraw: () => {
      if (!destroyed && flow.step === "abilities") repaintBody();
    },
    brain: () => brain,
    changeSetting: async (key, value) => {
      try {
        brain = (await api.settingsSet(key, value)).settings;
      } catch (err) {
        toaster.info(describeError(err));
      }
    },
  });
  const visionLook = (): ModelPickerLook => {
    const status = abilities.view().status;
    return {
      role: "vision",
      key: "svc-vision",
      label: t("services.vision"),
      current: (typeof status === "object" ? status.vision.model : null) ?? brain?.vision_model ?? "",
      catalog: typeof catalog === "object" ? catalog : null,
      providers: providers.view().providers,
      loading: catalog === "loading",
      favorites: brain?.model_favorites?.answer ?? [],
      lead: { id: "", name: t("services.sameAsAnswer"), source: "" },
      showPrice: false,
      disabled: brain === null,
    };
  };

  const accounts = createCliBrains({
    visible: () => !destroyed && flow.step === "tools",
    redraw: () => {
      if (!destroyed && flow.step === "tools") repaintBody();
    },
  });

  const providers = createProviders({
    root,
    visible: () => !destroyed && flow.step === "tools",
    redraw: () => {
      if (!destroyed && flow.step === "tools") repaintBody();
    },
  });

  const device = () => app.device();

  function bodyHTML(): string {
    switch (flow.step) {
      case "welcome":
        return welcomeHTML();
      case "slime":
        return firstSlimeHTML({ name: firstName, avatar: firstSlime, busy: firstSaving });
      case "tools":
        return toolsHTML(accounts.view(), accountsError(), providers.view(), toolsQuery);
      case "services":
        return servicesHTML(servicesView());
      case "abilities":
        return abilitiesHTML(abilitiesInnerHTML());
    }
  }

  const abilitiesInnerHTML = (): string => onboardingAbilitiesHTML(abilities.view(), modelRowHTML(visionLook(), "", { label: t("speech.model"), cls: "svc-row" }), brain, id => modelDisplayName(typeof catalog === "object" ? catalog : null, id));

  const accountsError = (): string => accounts.view().chatgptError;

  function footHTML(): string {
    const waiting = finishing || (flow.step === "slime" && (firstSaving || !cleanName(firstName)));
    const next = ` data-ob="next"${waiting ? " disabled" : ""}`;
    if (flow.step === "welcome") {
      return actionRow({ cls: "ob-actions", primary: { label: esc(t("onboarding.start")), attrs: next } });
    }
    const last = isLast(flow), label = last ? "onboarding.finish" : "onboarding.next";
    return `<div class="action-row ob-actions ob-pair">` +
      backButton(t("onboarding.back"), ' data-ob="back"', "ob-prev") +
      iconButton(last ? "check" : "play", t(label), next, `pri ob-go${last ? "" : " ob-tri"}`) + `</div>`;
  }

  function paintFoot(): void {
    const foot = root.querySelector<HTMLElement>(".ob-foot");
    if (foot) foot.innerHTML = footHTML();
  }

  function bindEditors(): void {
    bindLayerCancels(root, '[data-ob="key-cancel"], [data-ob="composio-cancel"], [data-ob="server-cancel"]');
  }

  function render(): void {
    closeMenu();
    stopEmblem();
    stopTyping();
    root.dataset.step = flow.step;
    const language = flow.step === "welcome" ? `<div class="ob-lang">${languageButtonHTML(UI_LANGUAGES, device().ui_language, ' data-ob="lang"')}</div>` : "";
    root.innerHTML =
      `<div class="ob-card">${language}<div class="ob-pane">` +
      `<div class="ob-body"><div class="ob-col">${bodyHTML()}</div></div>` +
      `<div class="ob-foot">${footHTML()}</div>` +
      `</div></div>`;
    enterScreen();
    bindEditors();
    centreFirstName();
    mountVisionPicker();
    showEmblem();
    startTyping();
  }

  function stopEmblem(): void {
    emblem?.dispose();
    emblem = null;
  }

  let typing: ReturnType<typeof setTimeout> | undefined;
  function stopTyping(): void { clearTimeout(typing); typing = undefined; }
  function startTyping(): void {
    const typed = flow.step === "welcome" ? root.querySelector<HTMLElement>("[data-ob-typed]") : null;
    const reply = root.querySelector<HTMLElement>("[data-ob-reply]");
    if (!typed || !reply || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let index = 0, shown = 0;
    const later = (ms: number, then: () => void): void => { typing = setTimeout(() => { if (!destroyed && typed.isConnected) then(); }, ms); };
    const typeNext = (): void => {
      const ask = [...demoAsk(DEMOS[index]!)];
      if (shown < ask.length) { shown++; typed.textContent = ask.slice(0, shown).join(""); later(70, typeNext); return; }
      reply.textContent = demoReply(DEMOS[index]!);
      reply.classList.add("is-on");
      later(2600, erase);
    };
    const erase = (): void => {
      reply.classList.remove("is-on");
      const ask = [...demoAsk(DEMOS[index]!)];
      if (shown > 0) { shown--; typed.textContent = ask.slice(0, shown).join(""); later(28, erase); return; }
      index = (index + 1) % DEMOS.length;
      later(380, typeNext);
    };
    typed.textContent = "";
    reply.textContent = "";
    later(700, typeNext);
  }

  function showEmblem(): void {
    const canvas = flow.step === "welcome" ? root.querySelector<HTMLCanvasElement>("canvas.ob-emb") : null;
    if (!canvas || typeof canvas.getContext !== "function") return;
    emblem = new Emblem(canvas, EMBLEM_PX, { base: 0.05, surface: "transparent" });
    emblem.set("steady");
    emblem.appear();
  }

  function keepInputs(host: HTMLElement) {
    const restore = keepView(host, focusSelector(host), [".ob-body"]);
    const typed = Array.from(host.querySelectorAll<HTMLInputElement>("input[id]"), input => [input.id, input.value] as const);
    return () => {
      for (const [id, value] of typed) {
        const input = host.querySelector<HTMLInputElement>(`#${CSS.escape(id)}`);
        if (input) input.value = value;
      }
      restore();
    };
  }

  function repaintBody(): void {
    const col = root.querySelector<HTMLElement>(".ob-col");
    if (!col || deferRepaint(repaintBody, col)) return;
    const restore = keepInputs(col);
    closeMenu();
    const abilitiesHost = flow.step === "abilities" ? col.querySelector<HTMLElement>("[data-ob-abilities]") : null;
    if (abilitiesHost) swapHTML(abilitiesHost, abilitiesInnerHTML());
    else col.innerHTML = bodyHTML();
    bindEditors();
    restore();
    syncServiceSaves(col);
    centreFirstName();
    mountVisionPicker();
  }

  function centreFirstName(): void {
    const field = root.querySelector<HTMLInputElement>("#ob-first-name");
    if (field) centrePlaceholder(field);
  }

  function mountVisionPicker(): void {
    const slot = flow.step === "abilities" ? root.querySelector<HTMLElement>('[data-model-picker="vision"]') : null;
    if (slot) mountModelPicker(slot, { ...visionLook(), onChoose: (id) => void abilities.chooseVision(id) });
  }

  function enterScreen(): void {
    switch (flow.step) {
      case "welcome":
        break;
      case "slime":
        void readFirst();
        break;
      case "tools":
        accounts.start();
        void providers.load();
        break;
      case "services":
        if (services === "failed" || (!servicesLoaded && !servicesReading)) void loadServices();
        else if (refreshInventory()) repaintBody();
        break;
      case "abilities":
        void loadAbilities();
        break;
    }
    root.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
  }

  function goNext(): void {
    if (destroyed) return;
    const after = reduce(flow, { type: "NEXT" });
    if (after === flow) return;
    flow = after;
    steps.visit(flow.step);
    render();
  }

  async function next(): Promise<void> {
    if (finishing || destroyed) return;
    if (flow.step !== "welcome" && isLast(flow)) {
      await finish();
      return;
    }
    if (flow.step === "slime") {
      const at = flow;
      if (!(await keepFirst())) return;
      if (flow !== at) return;
    }
    goNext();
  }

  async function readFirst(): Promise<void> {
    if (firstRead) return;
    firstRead = true;
    try {
      const roster = await api.membersList(), chief = primaryIdOf(roster);
      const first = chief === null ? undefined : roster.members.find((member) => member.id === chief);
      if (destroyed || !first) return;
      firstId = first.id;
      firstKept = { name: first.name, avatar: first.avatar ?? "" };
      if (!firstName && !isMemberNameTaken(first.name, [])) firstName = first.name;
      if (first.avatar?.startsWith("slime:") && firstSlime === START_LOOK) firstSlime = first.avatar;
    } catch {
      return;
    }
    if (destroyed || flow.step !== "slime") return;
    const field = root.querySelector<HTMLInputElement>("#ob-first-name");
    if (field && !field.value) field.value = firstName;
    repaintBody();
    paintFoot();
  }

  async function keepFirst(): Promise<boolean> {
    const name = cleanName(firstName);
    if (!name || firstSaving) return false;
    if (firstKept && firstKept.name === name && (firstKept.avatar || START_LOOK) === firstSlime) return true;
    if (isMemberNameTaken(name, [])) { toaster.info(t("members.nameTaken", { p0: name })); return false; }
    firstSaving = true;
    const field = root.querySelector<HTMLInputElement>("#ob-first-name");
    if (field) field.disabled = true;
    paintFoot();
    try {
      if (firstId === null) firstId = (await api.membersCreate({ name, avatar: firstSlime })).member.id;
      else await api.membersUpdate(firstId, { name, avatar: firstSlime });
      firstKept = { name, avatar: firstSlime };
      return !destroyed;
    } catch (err) {
      toaster.info(describeError(err));
      return false;
    } finally {
      firstSaving = false;
      if (!destroyed && flow.step === "slime") {
        paintFoot();
        const field = root.querySelector<HTMLInputElement>("#ob-first-name");
        if (field) field.disabled = false;
      }
    }
  }

  function back(): void {
    if (flow.step === "welcome") return;
    steps.step("back", step => { flow = { ...flow, step }; render(); });
  }

  async function greetFromRaphael(): Promise<void> {
    const { settings } = await api.settingsGet();
    if (settings.agent_model?.split("?effort=")[0]) await api.membersGreet(RAPHAEL_ID);
  }

  async function finish(): Promise<void> {
    finishing = true;
    paintFoot();
    try {
      await app.setDevice({ onboarded: true });
    } catch (err) {
      toaster.info(describeError(err));
      finishing = false;
      paintFoot();
      return;
    }
    void greetFromRaphael().catch(() => undefined);
    leave({ finished: true });
  }

  function leave(result: GuideResult): void {
    destroy();
    options.onDone(result);
  }

  function destroy(): void {
    destroyed = true;
    abilities.reset();
    closeMenu();
    stopEmblem();
    stopTyping();
    accounts.stop();
    stopEvents();
    stopLocale();
    lifetime.abort();
    delete root.dataset.step;
    root.replaceChildren();
  }

  async function pasteInto(inputId: string, submit: (text: string) => Promise<void>): Promise<void> {
    const input = root.querySelector<HTMLInputElement>(`#${inputId}`);
    if (input?.value.trim()) {
      void submit(input.value);
      return;
    }
    let copied: string;
    try {
      copied = await api.clipboardText();
    } catch {
      input?.focus();
      toaster.info(t("common.keyPasteHint"));
      return;
    }
    if (copied.trim()) {
      void submit(copied);
    } else {
      input?.focus();
      toaster.info(t("onboarding.clipboardEmpty"));
    }
  }

  function refreshInventory(): boolean {
    if (!inventoryChanged || destroyed || flow.step !== "services" || waitingService || serverEntry?.busy) return false;
    void readInventory();
    return true;
  }

  async function readInventory(): Promise<void> {
    inventoryChanged = false;
    const mine = ++inventoryRead;
    inventory = "loading";
    let next: InventoryView;
    try {
      next = await within(api.integrationsInventory(), SERVICES_WAIT_MS);
    } catch {
      next = "failed";
    }
    if (destroyed || mine !== inventoryRead) return;
    savedServers.clear();
    inventory = next;
    if (flow.step === "services" && Array.isArray(services) && services.some(service => service.server_id)) repaintBody();
  }

  async function loadServices(): Promise<void> {
    void readInventory();
    const mine = ++servicesRead;
    servicesReading = true;
    if (!Array.isArray(services)) {
      services = "loading";
      if (flow.step === "services") repaintBody();
    }
    try {
      const [builtin, status] = await Promise.allSettled([within(api.integrationsCatalog(), SERVICES_WAIT_MS), within(api.connectorsStatus(), SERVICES_WAIT_MS)]);
      if (destroyed || mine !== servicesRead) return;
      if (builtin.status !== "fulfilled") throw builtin.reason;
      composio = { ...composio, configured: status.status === "fulfilled" ? status.value.composio_configured : null };
      let managed: StoreService[] = [];
      if (status.status === "fulfilled" && status.value.composio_configured) {
        try {
          managed = (await within(api.connectorsCatalog(), SERVICES_WAIT_MS)).items.map((item) => {
            const service = storePlugin(item, status.value.connectors);
            const existing = status.value.connectors.find(c => c.id === `composio:${item.slug}`);
            return existing ? { ...service, server_id: existing.id } : service;
          });
        } catch {
        }
        if (destroyed || mine !== servicesRead) return;
      }
      services = mergeServices(builtin.value.services, ownServerApps(id => ownServers.get(id) ?? null), managed);
      servicesLoaded = true;
    } catch {
      if (mine !== servicesRead) return;
      if (!Array.isArray(services)) services = "failed";
    }
    servicesReading = false;
    if (!destroyed && flow.step === "services") repaintBody();
  }

  async function connectService(id: string): Promise<void> {
    const entry = Array.isArray(services) ? services.find((s) => s.id === id) : undefined;
    if (!entry || waitingService) return;
    const attempt = { id };
    waitingService = attempt;
    connectFailed = null;
    repaintBody();
    try {
      const result = entry.source
        ? await (entry.server_id ? api.connectorsConnect(id, undefined, [], true) : api.connectorsConnect(id))
        : await api.integrationsConnect(entry.server_id ? { id: entry.server_id } : { catalog_id: id });
      if (waitingService !== attempt) return;
      if (result.connected) {
        const serverId = "server" in result ? result.server.id : (result.connector?.id ?? `composio:${id}`);
        added(id, serverId);
      } else if (result.error !== "cancelled") {
        connectFailed = t("onboarding.connFailed");
      }
    } catch (err) {
      if (waitingService !== attempt) return;
      connectFailed = describeError(err);
    }
    waitingService = null;
    refreshInventory();
    if (!destroyed && flow.step === "services") repaintBody();
  }

  function added(id: string, serverId: string): void {
    if (destroyed) return;
    if (Array.isArray(services) && services.some(service => service.id === id && !service.server_id)) savedServers.set(id, serverId);
    void readInventory();
    if (Array.isArray(services)) services = services.map((s) => (s.id === id ? { ...s, server_id: serverId } : s));
  }

  async function setUpService(id: string): Promise<void> {
    const entry = Array.isArray(services) ? services.find((s) => s.id === id) : undefined;
    if (!entry || waitingService || (entry.needs !== "key" && entry.needs !== "own_app")) return;
    await openConnectionSetup({ slug: entry.id, name: entry.name, needs: entry.needs }, {
      connect: async (fields) => {
        try {
          const result = await api.connectorsConnect(entry.id, fields);
          if (result.connected) added(id, result.connector?.id ?? `composio:${id}`);
          return result;
        } catch (error) {
          return { connected: false, error: error instanceof Error ? error.message : "error" };
        }
      },
    });
    if (!destroyed && flow.step === "services") repaintBody();
  }

  async function addServer(): Promise<void> {
    const entry = serverEntry && Array.isArray(services) ? services.find((s) => s.id === serverEntry!.id) : undefined;
    const form = entry ? ownServerForm(entry.id) : null;
    if (!entry || !form || serverEntry!.busy) return;
    const urlInput = root.querySelector<HTMLInputElement>("#ob-server-url");
    const tokenInput = root.querySelector<HTMLInputElement>("#ob-server-token");
    const url = urlInput?.value.trim() ?? "";
    if (!url) {
      serverError = () => t("conn.form.needUrl");
      repaintBody();
      root.querySelector<HTMLInputElement>("#ob-server-url")?.focus();
      return;
    }
    const token = tokenInput?.value.trim() ?? "";
    serverEntry = { ...serverEntry!, busy: true };
    serverError = null;
    repaintBody();
    try {
      const server = { name: form.name, transport: "http" as const, url, headers: token ? [{ name: form.header, value: `${form.prefix}${token}` }] : [] };
      const result = entry.server_id ? await api.integrationsUpdate(entry.server_id, server) : await api.integrationsAdd(server);
      ownServers.set(entry.id, result.server.id);
      added(entry.id, result.server.id);
      serverEntry = null;
    } catch (err) {
      serverEntry = { ...serverEntry!, busy: false };
      serverError = () => describeError(err);
      refreshInventory();
    }
    if (!destroyed && flow.step === "services") repaintBody();
  }

  async function submitComposioKey(text: string): Promise<void> {
    const typed = text.trim();
    if (!typed || composio.busy) return;
    composio = { ...composio, busy: true };
    composioError = null;
    repaintBody();
    try {
      await api.connectorsSetKey(typed);
      composio = { configured: true, entering: false, busy: false, error: null };
      if (!destroyed) await loadServices();
      return;
    } catch (error) {
      const kind = error instanceof Error ? error.message : "";
      composio = { ...composio, busy: false };
      composioError = () => composioKeyProblem(kind);
    }
    if (!destroyed && flow.step === "services") repaintBody();
  }

  async function loadAbilities(): Promise<void> {
    const [settings] = await Promise.allSettled([api.settingsGet(), abilities.load()]);
    if (destroyed) return;
    if (settings.status === "fulfilled") brain = settings.value.settings;
    if (flow.step === "abilities") repaintBody();
    if (catalog === "loading") {
      try {
        catalog = await api.modelsCatalog();
      } catch {
        catalog = null;
      }
      if (!destroyed && flow.step === "abilities") repaintBody();
    }
  }

  function onAppEvent(event: MainEvent): void {
    if (destroyed) return;
    accounts.followEvent(event);
    if (event.type === "ConnectionsChanged" || event.type === "ConnectionLost") {
      inventoryChanged = true;
      refreshInventory();
    }
  }
  const stopEvents = app.onEvent(onAppEvent);

  root.addEventListener("click", (e) => {
    if (destroyed) return;
    const target = e.target as Element;

    const language = target.closest<HTMLElement>('[data-ob="lang"]');
    if (language) {
      openLanguagePicker(language, UI_LANGUAGES, device().ui_language, (value) => {
        void app.setDevice({ ui_language: value as "zh-TW" | "en" | "ja" })
          .then(() => api.settingsSet("languages", dictationLanguagesFor(value)).catch(() => undefined))
          .catch((err) => toaster.info(describeError(err)));
      });
      return;
    }
    if (flow.step === "abilities" && abilities.click(target)) return;
    if (target.closest(".sel")) return;

    if (flow.step === "tools" && target.closest("button[data-chatgpt], button[data-cli], button[data-chatgpt-disconnect], button[data-cli-disconnect]")) {
      void accounts.click(target);
      return;
    }
    if (flow.step === "tools" && providers.click(target)) return;
    const picker = flow.step === "slime" ? target.closest<HTMLElement>(".ob-first-picker") : null;
    if (picker) {
      const press = target.closest<HTMLElement>("button");
      if (!press || firstSaving) return;
      if (press.dataset.slimeTab) { selectSlimeTab(picker, press.dataset.slimeTab); return; }
      const slime = pickSlime(press);
      if (!slime) return;
      firstSlime = slime;
      const face = root.querySelector<HTMLElement>("[data-ob-face]");
      if (face) face.innerHTML = firstFaceHTML(firstSlime);
      return;
    }

    const button = target.closest<HTMLElement>("[data-ob]");
    switch (button?.dataset.ob) {
      case "next":
        void next();
        break;
      case "back":
        back();
        break;
      case "conn-login":
        void connectService(button.dataset.service ?? "");
        break;
      case "conn-cancel":
        if (!waitingService) break;
        void api.integrationsConnectCancel().catch(error => toaster.info(describeError(error)));
        waitingService = null;
        refreshInventory();
        connectFailed = null;
        repaintBody();
        break;
      case "retry-inventory":
        void readInventory();
        repaintBody();
        break;
      case "conn-reload":
        void loadServices();
        break;
      case "conn-setup":
        void setUpService(button.dataset.service ?? "");
        break;
      case "composio-open":
        composio = { ...composio, entering: true };
        composioError = null;
        repaintBody();
        root.querySelector<HTMLElement>("#ob-composio-input")?.focus();
        break;
      case "composio-cancel":
        composio = { ...composio, entering: false };
        composioError = null;
        repaintBody();
        break;
      case "composio-paste":
        if (!composio.busy) void pasteInto("ob-composio-input", submitComposioKey);
        break;
      case "server-open":
        serverEntry = { id: button.dataset.service ?? "", busy: false };
        serverError = null;
        repaintBody();
        root.querySelector<HTMLElement>("#ob-server-url")?.focus();
        break;
      case "server-cancel":
        serverEntry = null;
        serverError = null;
        repaintBody();
        break;
      case "server-add":
        void addServer();
        break;
    }
  }, { signal });

  root.addEventListener("mousedown", (e) => {
    if (!destroyed && (e.target as Element | null)?.closest?.(".ob-fl, .ob-first-face")) e.preventDefault();
  }, { signal });

  root.addEventListener("keydown", (e) => {
    if (destroyed) return;
    if (flow.step === "tools" && providers.key(e)) return;
    if (flow.step === "abilities" && abilities.key(e)) return;
    const picker = flow.step === "slime" ? root.querySelector<HTMLElement>(".ob-first-picker") : null;
    if (picker && slimeKeys(picker, e)) { e.preventDefault(); return; }
    if (flow.step === "slime" && e.key === "Enter" && !e.isComposing && (e.target as HTMLElement | null)?.id === "ob-first-name") {
      e.preventDefault();
      void next();
      return;
    }
    openMenuOnArrow(e);
  }, { signal });
  root.addEventListener("change", (e) => {
    if (!destroyed && flow.step === "tools" && e.target instanceof Element) void providers.change(e.target);
  }, { signal });
  root.addEventListener("input", (e) => {
    if (destroyed || !(e.target instanceof Element)) return;
    if (flow.step === "tools") providers.input(e.target);
    if (!(e.target instanceof HTMLInputElement)) return;
    if (flow.step === "slime" && e.target.id === "ob-first-name") {
      const ready = !!cleanName(firstName);
      firstName = e.target.value;
      if (ready !== !!cleanName(firstName)) paintFoot();
    }
    if (flow.step === "tools" && e.target.id === "ob-tools-find") {
      toolsQuery = e.target.value;
      const list = root.querySelector<HTMLElement>("[data-ob-tools]");
      if (list) list.innerHTML = toolsListHTML(accounts.view(), providers.view(), toolsQuery);
    }
    if (flow.step === "services" && e.target.matches("#ob-server-url, #ob-server-token, #ob-composio-input")) {
      const server = e.target.id !== "ob-composio-input";
      if (server) serverError = null;
      else composioError = null;
      const field = server ? root.querySelector<HTMLInputElement>("#ob-server-url")! : e.target;
      clearFieldError(field, field.closest(".ob-tile")?.querySelector(".ob-err"));
    }
    if (flow.step === "services" && e.target.id === "ob-find") {
      query = e.target.value;
      const list = root.querySelector<HTMLElement>("[data-ob-services-list]");
      if (list) {
        const restore = serverEntry ? keepInputs(list) : null;
        list.innerHTML = servicesListHTML(servicesView());
        restore?.();
      }
    }
  }, { signal });
  wireKeyField(root, { inputId: "ob-composio-input", pasteSelector: '[data-ob="composio-paste"]', submit: (value) => void submitComposioKey(value), signal });
  root.addEventListener("keydown", (e) => {
    const target = e.target as HTMLElement | null;
    if (destroyed || e.key !== "Enter" || e.isComposing || (target?.id !== "ob-server-url" && target?.id !== "ob-server-token")) return;
    e.preventDefault();
    void addServer();
  }, { signal });

  function changeLocale(): void {
    if (destroyed || deferRepaint(changeLocale, root)) return;
    const restore = keepInputs(root);
    render();
    restore();
  }
  const stopLocale = onLocaleChange(changeLocale);

  void loadServices();
  render();
}
