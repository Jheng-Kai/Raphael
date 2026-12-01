import { bindNavFrame, bindNavLayer, keepEditedField } from "./nav-layers";
import { visibilityGate, windowVisible } from "./window-visibility";
/** One persistent noVNC stream shared by the card, preview and takeover. */
import { noticeHTML } from "./missing";
import * as api from "./api";
import { getLocale, onLocaleChange, t } from "./i18n";
import { esc, ico, backButton as roundBackButton, iconButton, btn, patchHTML, sel, closeMenu, openMenu, openMenuOnArrow, menuIsOpenFor, type Choice } from "./ui";
import { openActions } from "./member-column";
import { FILE_MAX_BYTES, fileMime, storeUpload } from "./attachments";
import "./desktop-viewer.css";
import { mountHostBrowserToolbar, type HostBrowserModel } from "./host-browser-toolbar";
import { mountDesktopTimeline, desktopWorkText, type DesktopWork } from "./desktop-timeline";
import { mountMemberResources } from "./member-profile-resources";
import { cardFailure } from "./card";
import { askInChat } from "./chat-ask";
import { mountComputerLocation } from "./computer-location";
import { mountComputerLifecycle } from "./computer-lifecycle";
import { computerStateLabel, computerStateText, computerUpdateLine } from './computer-state';

type ComputerTransport = "host" | "docker";

export interface DesktopState {
  lifecycle?: "waking" | "updating" | "repairing";
  host?: string;
  target?: string;
  mode?: "shared" | "per-bot";
  idle_minutes?: number;
  repair_revision?: number;
  state: "absent" | "unavailable" | "missing" | "stopped" | "incompatible" | "running" | "starting" | "building" | "preparing";
  ready: boolean;
  image?: boolean;
  /** The preparation under way makes the computer again on a newer image (R-COMP-UPDATE-01). */
  update?: boolean;
  control: "member" | "owner";
  progress?: string;
  error?: string;
  works?: DesktopWork[];
  transport?: ComputerTransport | "idle";
  host_request?: DesktopWork;
  /** Chrome is choosing the page's client certificate by itself, with no window (R-COMP-CERT-02): the site, and whether macOS
   *  may ask the owner about the certificate's key, which is said once. */
  signing_in?: { host: string; keychain: boolean };
  preview_allowed?: boolean;
  teaching?: api.TeachingDraft;
  teach_available?: boolean;
}
export interface DesktopSession { session: string; url: string }
/** Asleep and woken by one press on the screen: an engine, image or remote failure names its own way back instead. */
export function isAsleep(state: DesktopState | undefined): boolean {
  return !!state && !state.lifecycle && (state.state === 'stopped' || state.state === 'missing' && state.image !== false)
    && state.error !== 'docker_stopped' && state.error !== 'remote_unavailable';
}
const STATUS_KEY = { stopped: "desktop.stopped", unavailable: "desktop.unavailable", connecting: "desktop.connecting", starting: "desktop.starting", building: "desktop.building", preparing: "desktop.preparing", owner: "desktop.owner", member: "desktop.member" } as const;
/** R-UI-92: the computer's default picture at a moment, light by day (06:00 to 17:59) and dark by night, as wallpaper.py
 * chooses it in the computer. The computer's clock runs in the zone this window tells the core with members.viewing
 * (its own Intl zone, the zone of its Date), so the window's local hour is the computer's hour. */
export function defaultWallpaper(at: number): string {
  const hour = new Date(at).getHours();
  return `/wallpapers/${hour >= 6 && hour < 18 ? "day" : "night"}.jpg`;
}

export function preparationHTML(state: DesktopState, face = ""): string {
  const stages = ["starting", "building", "preparing"] as const;
  const at = stages.indexOf(state.state as typeof stages[number]);
  const percent = state.progress?.match(/\b(\d{1,3}(?:\.\d+)?)%/);
  const value = percent ? Math.min(100, Number(percent[1])) : undefined;
  const character = document.createElement('template');
  character.innerHTML = face;
  const identity = character.content.querySelector('[data-presence-member]')?.getAttribute('data-presence-member') ?? '';
  for (const node of character.content.querySelectorAll<HTMLElement>('.av')) node.style.removeProperty('--av');
  for (const node of character.content.querySelectorAll('[data-presence-member], [data-tooltip]')) { node.removeAttribute('data-presence-member'); node.removeAttribute('data-tooltip'); }
  // The computer's boot face is a picture of the slime like every face outside the member list and the thinking line
  //; it no longer works while the computer starts.
  const label = esc(t(STATUS_KEY[stages[Math.max(0, at)]]));
  return `<div class="desktop-preparation" role="status"><div class="desktop-boot-face" data-k="desktop-face-${esc(identity)}" aria-hidden="true">${character.innerHTML}</div>` +
    `<p class="desktop-stage">${esc(computerStateText(state))}</p>` +
    (value === undefined ? "" : `<progress aria-label="${label}" max="100" value="${value}"></progress>`) +
    // R-UI-93: only a first build says how long it can take.
    (state.state === "building" ? `<p class="desktop-first-build">${esc(t("desktop.firstBuild"))}</p>` : "") +
    `</div>`;
}

export function mountDesktopViewer(host: HTMLElement, member: () => number,
  options: { timeline: HTMLElement; conversation: () => number | undefined; name: () => string; face?(): string; closePanel?(): void; openPanel(): void; panelVisible(): boolean; detailsOpen?(): boolean; status?(active: boolean): void; changed?(): void; stop?(turnId: number): Promise<unknown>; trySkill?(text: string): void; showConversation?(): void; chooseComputer?(transport: ComputerTransport): Promise<void> }): { show(): void; hide(closePreview?: boolean): void; refresh(): void; refreshStatus(): void; sync(): void; carry(before: Element): void; takeover(): void; watch(): void; expanded(): boolean; waitingForOwner(turnId: number): boolean; computerSettings: HTMLElement; settingsShown(): void } {
  const panel = document.createElement("section");
  panel.className = "desktop-panel"; panel.id = 'member-computer-panel'; panel.setAttribute('role', 'tabpanel'); panel.setAttribute('aria-labelledby', 'member-tab-computer'); panel.hidden = true;
  // The larger view fills the window and folds back
  // from beside the window buttons. Everything about the computer sits in one foot directly under the screen and
  // as wide as it: one quiet line of state above the pill, and a demonstration's actions beside the pill. The
  // skill review and the file changes take the screen's own place, so the foot never moves.
  panel.innerHTML = `<div class="desktop-takeover-bar" hidden>${roundBackButton(t("members.panelBack"), ' data-desktop="back" hidden')}${iconButton("shrink", t("desktop.collapse"), ' data-desktop="collapse" hidden')}</div><div class="desktop-shell">` +
    `<div class="desktop-stand"><div class="desktop-screen"><img class="desktop-wallpaper" alt=""><img class="desktop-last" alt="" hidden><div class="desktop-placeholder"></div>${btn("", "sm", ' data-desktop="retry" hidden')}` +
    `<iframe referrerpolicy="no-referrer" sandbox="allow-scripts allow-same-origin" hidden></iframe>` +
    `<button type="button" class="btn desktop-open" data-desktop="enlarge" hidden><span class="desktop-open-pill">${ico("open")}<span></span></span></button></div>` +
    `<div class="desktop-under"><p class="desktop-docker-setup" hidden></p><p class="desktop-caption" role="status" hidden></p></div></div><div class="desktop-review" hidden></div>` +
    `<div class="desktop-foot"><div class="desktop-notes"><p class="desktop-request" role="status" hidden></p><p class="desktop-notice" role="status" hidden></p><p class="desktop-recording" role="status" hidden></p><div class="desktop-teach-missing" hidden></div><div class="desktop-try" hidden><input class="mb-fin" data-teach-input maxlength="4000">${btn("", "sm", ' data-desktop="try-teach"')}</div></div>` +
    `<div class="desktop-bar"><div class="desktop-dock"><div class="desktop-mode"><span class="desktop-mode-label" role="status">${ico("eye")}<span></span></span>${btn("", "sm", ' data-desktop="take" hidden')}${btn("", "sm", ' data-desktop="return"')}</div>${iconButton("more", t("chat.more"), ' data-desktop="menu" aria-haspopup="menu" aria-expanded="false"')}</div>` +
    `<div class="desktop-actions">${btn("", "sm danger", ' data-desktop="discard-teach" hidden')}${btn("", "sm", ' data-desktop="teach"')}</div></div></div></div>`;
  const computerSettings = document.createElement("div");
  computerSettings.className = "ms-computer-settings";
  computerSettings.innerHTML =
    `<section class="ms-section" data-k="ms-computer"><div class="slist ms-list">` +
    `<div class="row ms-row"><span class="ms-label" data-computer-label></span><div class="desktop-computer-choice"></div></div>` +
    `<div class="row ms-row"><span class="ms-label" data-computer-state-label></span><span class="ms-computer-state" data-computer-state-text role="status"></span></div>` +
    `<p class="desktop-docker-setup" hidden></p><p class="ms-computer-note" data-computer-update role="status" hidden></p></div></section>` +
    `<section class="ms-section" data-k="ms-computer-maintenance" hidden></section>`;
  const choice = computerSettings.querySelector<HTMLElement>(".desktop-computer-choice")!;
  const lifecycleControls = computerSettings.querySelector<HTMLElement>('[data-k="ms-computer-maintenance"]')!;
  const under = panel.querySelector<HTMLElement>(".desktop-under")!;
  const status = computerSettings.querySelector<HTMLElement>("[data-computer-state-text]")!;
  const setupNotes = [panel, computerSettings].map(root => root.querySelector<HTMLElement>(".desktop-docker-setup")!);
  let choosing = false;
  let requested: { transport: ComputerTransport; status?: DesktopState; checking?: boolean } | undefined;
  const location = mountComputerLocation(draw);
  const actual = (): ComputerTransport | "idle" => state?.transport ?? (state && (state.state !== "absent" || state.error === "docker_missing") ? "docker" : "idle");
  const selected = () => requested?.transport ?? actual();
  const dockerLabel = (alias: string) => t("memberComputer.dockerLocation", {p0: alias || t("desktop.locationLocal")});
  const selectedValue = () => selected() === "docker" ? location.alias() ? "docker-remote" : "docker-local" : selected();
  const choices = () => [
    { value: "host", label: t("memberComputer.host") },
    ...(selected() !== "docker" ? [{ value: "docker", label: t("memberComputer.docker") }] : [
      { value: "docker-local", label: dockerLabel("") },
      ...(location.alias() ? [{ value: "docker-remote", label: dockerLabel(location.alias()) }] : []),
    ]),
  ];
  async function checkDocker(): Promise<void> {
    const choice = requested;
    if (choice?.transport !== "docker" || choice.checking) return;
    choice.checking = true;
    try {
      choice.status = await api.desktopStatus(member(), options.conversation(), "docker");
      if (requested === choice) draw();
    } catch { /* The viewer's own status poll reports connection failures. */ }
    finally { choice.checking = false; }
  }
  async function choose(transport: ComputerTransport, local = false): Promise<void> {
    if (!options.chooseComputer || choosing || !local && transport === selected()) return;
    const id = member(), conversation = options.conversation(), current = generation;
    const here = () => member() === id && options.conversation() === conversation && generation === current;
    const before = requested;
    choosing = true;
    draw();
    try {
      if (local) await location.useLocal();
      if (!here()) return;
      requested = { transport };
      draw();
      void checkDocker();
      if (!local || actual() !== "docker") await options.chooseComputer(transport);
      if (here()) { clearTimeout(timer); void poll(); }
    } catch {
      if (here()) {
        requested = before;
      }
    } finally {
      choosing = false;
      draw();
    }
  }
  choice.addEventListener("keydown", openMenuOnArrow);
  choice.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-computer-choice]");
    if (!button || button.disabled) return;
    const docker = selected() === "docker";
    openMenu(button, choices(), selectedValue(), value => {
      if (value === "host" || value === "docker") void choose(value);
      if (value === "docker-local" && location.alias()) void choose("docker", true);
    }, undefined, docker && location.ready() ? [{ label: t("desktop.sshAlias"), run() {
      closeMenu();
      location.open(button, () => {
        if (requested?.transport === "docker") { requested = { transport: "docker" }; void checkDocker(); }
        else if (selected() === "docker") { clearTimeout(timer); void poll(); }
      });
    } }] : []);
  });
  for (const note of setupNotes) {
    note.addEventListener("click", event => {
      if (selected() !== "docker" || !(event.target as Element).closest("[data-docker-help]")) return;
      askInChat(member(), "setup-docker");
      if (computerSettings.contains(note)) options.showConversation?.();
    });
  }
  const frameTemplate = panel.querySelector<HTMLIFrameElement>('iframe')!;
  frameTemplate.remove();
  function newFrame(): HTMLIFrameElement {
    const screen = frameTemplate.cloneNode() as HTMLIFrameElement;
    screen.dataset.desktopStream = "";
    bindNavFrame(screen, panel);
    return screen;
  }
  let frame = newFrame();
  let browserModel: HostBrowserModel | undefined;
  const browserToolbar = mountHostBrowserToolbar(panel.querySelector(".desktop-screen")!, (action, id) => {
    if (session && state?.transport === "host") {
      frame.contentWindow?.postMessage({ type: "raphael-desktop-browser-action", action, id }, new URL(session.url).origin);
    }
  }, async file => {
    // A file the owner chose for a page's file chooser goes through the upload store, as a dropped file does.
    const held = session;
    if (!held || file.size > FILE_MAX_BYTES) throw new Error("not stored");
    const stored = await storeUpload(file, fileMime(file), () => session === held);
    if (!stored.stored_id) throw new Error("not stored");
    return stored.stored_id;
  });
  const tabBar = host.querySelector('.mb-tabs');
  if (tabBar) tabBar.after(panel); else (host.querySelector('.mb-det-scroll') ?? host).prepend(panel);
  const take = panel.querySelector<HTMLButtonElement>('[data-desktop="take"]')!;
  const action = panel.querySelector<HTMLButtonElement>('[data-desktop="return"]')!;
  const retry = panel.querySelector<HTMLButtonElement>('[data-desktop="retry"]')!;
  const placeholder = panel.querySelector<HTMLElement>('.desktop-placeholder')!;
  const stateContent = document.createElement('div'); stateContent.className = 'desktop-state-content';
  const stateActions = document.createElement('div'); stateActions.className = 'desktop-state-actions';
  const stateRecovery = document.createElement('span'); stateRecovery.className = 'desktop-state-recovery';
  stateActions.append(retry, stateRecovery); placeholder.append(stateContent, stateActions);
  const enlarge = panel.querySelector<HTMLButtonElement>('[data-desktop="enlarge"]')!;
  const screen = panel.querySelector<HTMLElement>('.desktop-screen')!;
  const modePill = panel.querySelector<HTMLElement>(".desktop-mode")!;
  const modeLabel = panel.querySelector<HTMLElement>('.desktop-mode-label')!;
  const takeoverBar = panel.querySelector<HTMLElement>('.desktop-takeover-bar')!;
  const collapseButton = panel.querySelector<HTMLButtonElement>('[data-desktop="collapse"]')!;
  const backButton = panel.querySelector<HTMLButtonElement>('[data-desktop="back"]')!;
  /** The larger view's fold back and Back sit in the window's own top strip, beside its buttons: the
   *  strip paints above every page, so a button left in the panel would be under it. */
  function placeStripButtons(expanded: boolean): void {
    const strip = document.querySelector<HTMLElement>('.window-chrome'), controls = strip?.querySelector('.window-controls');
    if (expanded && strip && controls) {
      if (collapseButton.nextElementSibling !== controls) controls.before(collapseButton);
      if (backButton.parentElement !== strip) strip.prepend(backButton);
    } else if (collapseButton.parentElement !== takeoverBar || backButton.parentElement !== takeoverBar) {
      takeoverBar.prepend(backButton, collapseButton);
    }
  }
  const notice = panel.querySelector<HTMLElement>('.desktop-notice')!;
  function showNotice(message: string): void { notice.textContent = message; notice.hidden = false; }
  function reportProblem(problem: string, observed = state): void {
    if (!observed || observed.transport === 'idle') return;
    void api.core('computer.viewer_status', {
      member_id: member(), conversation_id: options.conversation(), viewer_problem: problem,
      observed_transport: observed.transport ?? 'docker', observed_target: observed.target,
    }).catch(() => {});
  }
  const teach = panel.querySelector<HTMLButtonElement>('[data-desktop="teach"]')!;
  const discardTeach = panel.querySelector<HTMLButtonElement>('[data-desktop="discard-teach"]')!;
  const review = panel.querySelector<HTMLElement>('.desktop-review')!;
  const tryHost = panel.querySelector<HTMLElement>('.desktop-try')!;
  const tryInput = tryHost.querySelector<HTMLInputElement>('[data-teach-input]')!;
  let demonstration: api.TeachingDraft | undefined, skillName = "";
  let skillEditor: ReturnType<typeof mountMemberResources> | undefined;
  let teachingBusy = false, drafting = false;
  const timeline = mountDesktopTimeline(options.timeline);
  let visible = false, generation = 0, timer: ReturnType<typeof setTimeout> | undefined, watching = false;
  let drawn = "", drawnInline: Element | null = null, suspended = false, closePanelOnReturn = false;
  let returnedRequests: string[] = [];
  let state: DesktopState | undefined, session: DesktopSession | undefined;
  /** Status and the stream are each tied to the conversation that asked for them. */
  let stateMember: number | undefined, stateConversation: number | undefined;
  let maintenance: { member: number; phase: NonNullable<DesktopState['lifecycle']> } | undefined;
  const maintenanceState = () => selected() === "docker" && actual() === "docker" && !choosing ? state : undefined;
  const lifecycle = mountComputerLifecycle(lifecycleControls, member, maintenanceState, async (action, captured) => {
    const id = member();
    const operation = { member: id, phase: (action === 'update' ? 'updating' : action === 'repair' ? 'repairing' : 'waking') as NonNullable<DesktopState['lifecycle']> };
    maintenance = operation;
    if (state) state = { ...state, lifecycle: operation.phase }; draw();
    closeStream();
    const current = generation;
    try {
      const next = await api.desktopMaintain(id, action, captured, action === 'reset');
      if (id === member() && current === generation) update(next);
    } catch {
      if (id === member() && current === generation) reportProblem("complete computer maintenance", captured);
    } finally { if (maintenance === operation) maintenance = undefined; if (id === member() && current === generation) { if (state) state = {...state, lifecycle: undefined}; draw(); if (state?.state === 'running' && active()) void openStream(); } }
  }, draw);
  let connected = false, painted = false, interactive = false, changing = false, loading = false, opening = false, takeOnConnect = false, waking = false;
  /** A stream that has not shown a picture this long is out of reach, with a retry. */
  const STALL_MS = 20_000;
  let stalled = false, everPainted = false, retryAt = 0, stallTimer: ReturnType<typeof setTimeout> | undefined;
  /** A lease the screen has not confirmed (its `interactive` answer) this long was not taken: say so and go back to watching. */
  const TAKE_MS = 6_000;
  let takeTimer: ReturnType<typeof setTimeout> | undefined;
  const clearTakeTimer = (): void => { clearTimeout(takeTimer); takeTimer = undefined; };
  let releaseAfterControl: DesktopSession | undefined;
  let closePending: Promise<unknown> = Promise.resolve(), clickedAt = 0;
  // Nothing is painted until the read answers, so the default picture never flashes under the owner's.
  let ownWallpaper: string | undefined, wallpaperKnown = false, wallpaperRead: Promise<void> | undefined;
  const readWallpaper = (): void => {
    wallpaperRead ??= Promise.resolve().then(() => api.desktopWallpaper())
      .then(result => { ownWallpaper = result?.image; }, () => {})
      .then(() => { wallpaperKnown = true; draw(); });
  };
  // Left for a moment, the stream stays: coming back then costs no reconnect at all.
  const LINGER_MS = 120_000;
  const lastFrames = new Map<number, string>();
  let lingering: ReturnType<typeof setTimeout> | undefined, streamMember: number | undefined, streamConversation: number | undefined;
  const last = panel.querySelector<HTMLImageElement>('.desktop-last')!;
  const waiting = (): DesktopWork[] => state?.host_request ? [state.host_request] : (state?.works ?? []).filter(work => work.state === "waiting_control");
  const pending = (): DesktopWork | undefined => waiting()[0];
  const waitingTurns = (): string => [...new Set(waiting().map(work => work.turn_id))].sort((a,b) => a-b).join(",");
  const waitingRequests = (): string[] => waiting().map(work => work.request_id || work.id);
  const inlineSelector = "[data-card-desktop-screen], [data-card-screen]";
  const inlineScreen = () => [...options.timeline.querySelectorAll<HTMLElement>(inlineSelector)].find(screen => !screen.closest('[hidden]'));
  type KeptView = {
    member: number; conversation: number | undefined; session: DesktopSession; frame: HTMLIFrameElement; state: DesktopState;
    connected: boolean; painted: boolean; interactive: boolean; changing: boolean; watching: boolean; closePanelOnReturn: boolean; expanded: boolean;
    renewing: boolean;
  };
  const keptViews = new Set<KeptView>();
  let keptTimer: ReturnType<typeof setInterval> | undefined;
  const keptFor = (opened: DesktopSession) => [...keptViews].find(view => view.session === opened);
  const keptForPlace = () => [...keptViews].find(view => view.member === member() && view.conversation === options.conversation());
  const visibleTarget = (): boolean => visible && options.panelVisible() && state?.state === 'running' && !!state.target;
  const sameTarget = (a: DesktopState, b: DesktopState): boolean =>
    (a.transport ?? 'docker') === (b.transport ?? 'docker') && (a.host ?? '') === (b.host ?? '')
    && (a.target === b.target || a.transport !== 'host' && (!a.target || !b.target));
  const active = (): boolean => visible && (options.panelVisible() || panel.hasAttribute('data-expanded') || !!inlineScreen());
  const send = (held: boolean): void => { if (session) frame.contentWindow?.postMessage({ type:"raphael-desktop-control", held }, new URL(session.url).origin); };
  let frameExpanded: boolean | undefined;
  function setFrameExpanded(expanded: boolean): void {
    if (!session || expanded === frameExpanded) return;
    frameExpanded = expanded;
    frame.contentWindow?.postMessage({ type: "raphael-desktop-expanded", expanded }, new URL(session.url).origin);
  }
  // The live view draws its screen to a picture only while this panel shows one (the stream then plays in a chat
  // card): a picture every few seconds is work a view that is watched live does not need.
  let framesOn = false;
  const askFrames = (on: boolean): void => {
    if (on === framesOn || !session) return;
    framesOn = on;
    frame.contentWindow?.postMessage({ type: "raphael-desktop-frames", on }, new URL(session.url).origin);
  };

  function paint<T extends object, K extends keyof T>(target: T, key: K, value: T[K]): void {
    if (target[key] !== value) target[key] = value;
  }
  // R-UI-71: a renewal that changes nothing on screen writes nothing, attributes included.
  function attr(target: Element, name: string, value: string): void {
    if (target.getAttribute(name) !== value) target.setAttribute(name, value);
  }

  function draw(): void {
    const inline = inlineScreen();
    // A closed panel with no card on screen shows no face, and building one on every render is most of a draw.
    const face = inline || options.panelVisible() || panel.hasAttribute('data-expanded') ? options.face?.() ?? "" : "";
    const fallback = defaultWallpaper(Date.now());
    const signature = JSON.stringify([visible, options.panelVisible(), member(), state, requested?.transport, requested?.status, choosing, connected, painted, interactive, changing, watching, opening, stalled, suspended, demonstration, skillName, teachingBusy, drafting, !!skillEditor, review.hidden, panel.hasAttribute('data-expanded'), options.name(), face.replace(/--slime-(?:delay|since):[^;"\s]+;?| data-slime-mounted="[\d.]+"/g, ""), getLocale(), location.ready(), location.alias(), session, lastFrames.get(member()), fallback, wallpaperKnown, !!ownWallpaper]);
    if (signature === drawn && inline === drawnInline) return;
    drawn = signature; drawnInline = inline ?? null;
    paint(panel, "hidden", !visible || !state);
    const expanded = panel.hasAttribute('data-expanded');
    // A certificate sign-in is feedback for the page being watched. Image progress belongs to settings.
    const caption = panel.querySelector<HTMLElement>('.desktop-caption')!, signing = state?.transport === "host" ? state.signing_in : undefined;
    const imageUpdate = computerUpdateLine(state);
    const captionText = signing ? t(signing.keychain ? "memberComputer.certificateAutoKeychain" : "memberComputer.certificateAuto", { p0: signing.host }) : "";
    paint(caption, 'textContent', captionText); paint(caption, 'hidden', !captionText);
    caption.toggleAttribute('data-certificate', !!signing);
    options.status?.(state?.state === "running");
    paint(frame, "title", t("desktop.open"));
    const asleep = isAsleep(state);
    attr(enlarge, 'aria-label', t(asleep ? "desktop.wake" : "desktop.openLarger"));
    enlarge.toggleAttribute('data-asleep', asleep);
    paint(enlarge.querySelector<HTMLElement>('.desktop-open-pill > span')!, 'textContent', t("desktop.openShort"));
    // The one line of a notice stands under the small screen, and among the larger view's quiet lines above its pill.
    if (expanded && notice.parentElement === under) panel.querySelector('.desktop-recording')!.before(notice);
    else if (!expanded && notice.parentElement !== under) under.append(notice);
    const transport = selected();
    const selectedState = requested?.status ?? (transport === actual() ? state : undefined);
    const dockerMissing = transport === "docker" && selectedState?.error === "docker_missing";
    const setup = dockerMissing ? `<span>${esc(t("memberComputer.dockerRequired"))}</span> ${btn(esc(t("memberComputer.setupHelp", { p0: options.name() })), "desktop-docker-help", ' data-docker-help data-k="docker-help"')}` : "";
    for (const note of setupNotes) {
      paint(note, "hidden", !dockerMissing || note.parentElement === under && expanded);
      patchHTML(note, setup);
    }
    const choiceLabel = t("memberComputer.mode");
    paint(computerSettings.querySelector<HTMLElement>("[data-computer-label]")!, "textContent", choiceLabel);
    paint(computerSettings.querySelector<HTMLElement>("[data-computer-state-label]")!, "textContent", t("memberComputer.status"));
    paint(status, "textContent", computerStateLabel(selectedState));
    const updateNote = computerSettings.querySelector<HTMLElement>("[data-computer-update]")!;
    paint(updateNote, "textContent", imageUpdate);
    paint(updateNote, "hidden", !imageUpdate);
    if (options.chooseComputer) {
      patchHTML(choice, sel([{ value: "idle", label: choiceLabel }, ...choices()], selectedValue(), choiceLabel,
        ` data-computer-choice data-k="computer-choice"${location.ready() ? " data-location-ready" : ""}${choosing || state?.control === "owner" ? " disabled" : ""}`));
    }
    lifecycle.draw(maintenanceState());
    placeStripButtons(expanded);
    attr(collapseButton, 'title', t('desktop.collapse')); attr(collapseButton, 'aria-label', t('desktop.collapse'));
    paint(collapseButton, 'hidden', !expanded);
    paint(panel.querySelector<HTMLElement>('.desktop-takeover-bar')!, 'hidden', !expanded);
    paint(backButton, 'hidden', !skillEditor || review.hidden);
    const request = panel.querySelector<HTMLElement>('.desktop-request')!;
    paint(request, "hidden", !pending()); paint(request, "textContent", pending() ? desktopWorkText(pending()!) : "");
    panel.toggleAttribute("data-request", !!pending());
    const running = state?.state === "running", owner = state?.control === "owner";
    const live = !!running && connected;
    const destination = !expanded && inline && state?.transport !== 'host' && !options.panelVisible() ? inline : screen;
    const screenInput = visible && live && expanded && interactive && review.hidden;
    attr(enlarge, 'title', t(asleep ? "desktop.wake" : "desktop.openLarger"));
    const recording = demonstration && ["recording", "full"].includes(demonstration.state);
    panel.toggleAttribute('data-teaching', !!recording || drafting || !!demonstration);
    paint(teach, "textContent", t(drafting ? "teach.drafting" : recording ? "teach.stop" : demonstration ? "teach.review" : "teach.start"));
    paint(teach, "disabled", teachingBusy || changing || !demonstration && (!running || !connected || !!pending() || state?.teach_available === false));
    // While the draft is written the line above the pill says so; the button would only repeat it.
    paint(teach, "hidden", !!skillEditor || drafting);
    const missing = panel.querySelector<HTMLElement>('.desktop-teach-missing')!;
    paint(missing, "hidden", state?.teach_available !== false);
    patchHTML(missing, state?.teach_available === false ? noticeHTML('member_computer', 'computer', 'computer') : '');
    paint(discardTeach, "textContent", t("teach.discard")); paint(discardTeach, "hidden", !demonstration || !!skillEditor); paint(discardTeach, "disabled", teachingBusy && !drafting);
    const warning = panel.querySelector<HTMLElement>('.desktop-recording')!;
    paint(warning, "hidden", !recording && !drafting); paint(warning, "textContent", t(drafting ? "teach.drafting" : demonstration?.state === "full" ? "teach.full" : "teach.warning"));
    const tryButton = tryHost.querySelector<HTMLButtonElement>('button')!;
    paint(tryButton, "textContent", t("teach.try")); paint(tryInput, "placeholder", t("teach.input")); attr(tryInput, 'aria-label', t("teach.input"));
    paint(tryHost, "hidden", !skillName);
    const preparing = state && (!!state.lifecycle || ["starting", "building", "preparing"].includes(state.state));
    const label = preparing ? state!.state as "starting" | "building" | "preparing" : !running ? state?.transport === "host" || state?.transport === "idle" ? "idle" : state?.state === "stopped" || state?.state === "missing" ? "stopped" : "unavailable" : !connected && !suspended ? "connecting" : owner ? "owner" : "member";
    paint(panel.dataset, "desktopState", label);
    paint(panel.dataset, "interactive", String(interactive));
    // 你正在控制 only once the screen itself says the owner's input reaches it; until then 正在接手. Watching is view-only whoever holds the lease.
    // A press the core is still deciding (`changing`) is a take too: until it answers the pill says so, and if the core
    // refuses it the pill watches again with the button, however the press began.
    const mode = !watching && (owner || changing) ? interactive ? "operating" : "taking" : "watching";
    paint(modeLabel.querySelector('span')!, "textContent", t(mode === "operating" ? "desktop.operating" : mode === "taking" ? "desktop.taking" : "desktop.watching"));
    paint(modePill, "hidden", !expanded);
    paint(modeLabel.dataset, "mode", mode);
    // The owner can take over whenever the pill says 觀看中, whoever the core says holds the lease: a pill that watches always offers the way out of it.
    // A demonstration that is not being recorded (an interrupted recording the core recovered from the member's home, a draft nobody reviewed) holds nothing: it never hides the button (only the skill review, which takes the screen's place, does), and holding the computer shows its Discard and Review.
    paint(take, "textContent", t("desktop.take")); paint(take, "hidden", !expanded || mode !== "watching" || !running || !!recording || !review.hidden); paint(take, "disabled", changing || !connected);
    paint(frame, "hidden", !running || !painted);
    paint(frame.style, "pointerEvents", screenInput ? "auto" : "none");
    paint(frame, "tabIndex", screenInput ? 0 : -1);
    paint(action, "textContent", t(pending() ? "desktop.done" : "desktop.release")); paint(action, "hidden", !expanded || watching || !!recording || !owner && !(expanded && pending()));
    paint(panel.querySelector<HTMLElement>('[data-desktop="menu"]')!, "hidden", !expanded || watching || state?.transport === 'host'); paint(action, "disabled", changing);
    // A sleeping computer: its face and one short line, and the whole screen wakes it.
    paint(retry, "textContent", t(state?.error === 'docker_stopped' ? 'desktop.startDocker' : state?.state === 'missing' && state.image === false ? 'desktop.prepareImage' : "desktop.retry"));
    // One press on the screen starts it, whatever stopped it (the cover's click below); no button is drawn on it.
    paint(retry, "hidden", true); paint(retry, "disabled", opening);
    paint(enlarge, 'hidden', expanded || !!preparing || (state?.transport === 'host' || state?.transport === 'idle') && !running);
    paint(enlarge, 'disabled', asleep && opening);
    const source = ownWallpaper ?? fallback;
    const paintWallpaper = (image: HTMLImageElement): void => {
      if (wallpaperKnown && image.getAttribute('src') !== source) image.setAttribute('src', source);
      image.toggleAttribute('data-own', !!ownWallpaper);
    };
    const wallpaper = panel.querySelector<HTMLImageElement>('.desktop-wallpaper')!;
    // Keep the wallpaper underneath while the painted iframe fades in.
    paintWallpaper(wallpaper);
    // The small picture is a card in the conversation; the larger view and the Computer tab are the stream itself.
    const hostView = state?.transport === "host";
    browserToolbar.draw(hostView && running ? browserModel : undefined, owner);
    askFrames(!!running && connected && !!inline && !expanded && !owner && (hostView || !pending()));
    const preview = lastFrames.get(member());
    const picture = running && !stalled && (!connected || !hostView && inline && !expanded) ? preview : undefined;
    paint(last, "hidden", !picture);
    if (picture && last.src !== picture) paint(last, "src", picture);
    paint(placeholder, "hidden", (!!running && connected) || (!!picture && !stalled));
    // Nothing is written or drawn over a computer that is not showing its screen, asleep, starting or stopped: the wallpaper alone, and a press anywhere starts it. Its state stays in the panel's data and labels.
    patchHTML(stateContent, '');
    patchHTML(stateRecovery, '');
    if (!running && frame.hasAttribute('src')) { frame.remove(); frame.removeAttribute('src'); connected = painted = interactive = false; }
    if (running && session && !frame.hasAttribute('src') && active()) { paint(frame, "src", session.url); panel.querySelector('.desktop-screen')!.append(frame); }
    if (inline) {
      let background = inline.querySelector<HTMLImageElement>(':scope > .desktop-wallpaper');
      if (!background) { background = document.createElement('img'); background.className = 'desktop-wallpaper'; background.alt = ''; inline.prepend(background); }
      paintWallpaper(background);
      if (hostView) {
        let thumbnail = inline.querySelector<HTMLImageElement>(':scope > .desktop-last');
        if (!thumbnail) { thumbnail = document.createElement('img'); thumbnail.className = 'desktop-last'; thumbnail.alt = ''; inline.append(thumbnail); }
        paint(thumbnail, "hidden", !preview);
        if (preview && thumbnail.src !== preview) paint(thumbnail, "src", preview);
      }
      let waiting = inline.querySelector<HTMLElement>(':scope > .desktop-placeholder');
      if (!waiting) { waiting = document.createElement('div'); waiting.className = 'desktop-placeholder'; inline.append(waiting); }
      paint(waiting, 'hidden', !!running && connected);
      patchHTML(waiting, stateContent.innerHTML);
      inline.toggleAttribute("data-owner-control", !!owner);
      const cover = inline.querySelector<HTMLButtonElement>(":scope > button"); if (cover) paint(cover, "hidden", !!owner);
    }
    if (frame.hasAttribute('src') && frame.parentElement !== destination) {
      if ('moveBefore' in destination && frame.isConnected) destination.moveBefore(frame, destination.firstChild);
      else {
        // Reparenting an iframe reloads it on WebKit. Keep the wallpaper up for the new document.
        if (frame.isConnected && painted) {
          painted = false;
          frame.hidden = true;
        }
        destination.prepend(frame);
      }
    }
    setFrameExpanded(expanded);
  }
  function closeLease(opened: DesktopSession, ordered = true): void {
    const pending = (ordered ? closePending : Promise.resolve()).then(() => api.desktopClose(opened.session)).catch(() => {});
    if (ordered) closePending = pending;
  }
  function closeStream(keepExpanded = false, orderedClose = true): void {
    clearTimeout(lingering); clearTimeout(stallTimer); clearTakeTimer(); stalled = false; retryAt = 0;
    opening = changing = false; paint(notice, "hidden", true);
    if (state?.transport === 'host' && streamMember !== undefined) lastFrames.delete(streamMember);
    generation++; takeOnConnect = false; releaseAfterControl = undefined; watching = false; send(false); framesOn = false; frameExpanded = undefined; frame.remove(); frame.removeAttribute('src'); connected = painted = interactive = false;
    const previous = session; session = undefined;
    browserModel = undefined;
    browserToolbar.draw(undefined);
    if (previous) closeLease(previous, orderedClose);
    if (keepExpanded && panel.hasAttribute('data-expanded')) {
      watching = true;
      document.documentElement.setAttribute('data-desktop-watch', '');
    } else {
      panel.removeAttribute('data-expanded'); document.documentElement.removeAttribute('data-desktop-expanded');
      document.documentElement.removeAttribute('data-desktop-watch'); placeStripButtons(false);
    }
  }
  function forgetKept(view: KeptView, close: boolean): void {
    keptViews.delete(view);
    if (!keptViews.size) { clearInterval(keptTimer); keptTimer = undefined; }
    if (close) { view.frame.remove(); closeLease(view.session); }
  }
  function renewKept(): void {
    if (!host.isConnected) { for (const view of keptViews) forgetKept(view, true); return; }
    if (!windowVisible()) return;
    for (const view of keptViews) {
      if (view.renewing || view.changing) continue;
      view.renewing = true;
      void api.desktopRenew(view.session.session).then(next => {
        if (!keptViews.has(view)) return;
        if (next.state !== 'running' || !sameTarget(view.state, next)) { forgetKept(view, true); return; }
        view.state = next;
        if (next.control !== 'owner') { view.interactive = false; view.watching = true; }
      }).catch(() => { if (keptViews.has(view)) forgetKept(view, true); })
        .finally(() => { view.renewing = false; });
    }
  }
  /** The frame stays connected to its document so a hidden view keeps its authenticated socket. */
  function keepStream(): boolean {
    const expanded = panel.hasAttribute('data-expanded');
    if (!session || !state || streamMember === undefined || !expanded && !interactive && !changing) return false;
    setFrameExpanded(false);
    parkFrame();
    frame.blur();
    frame.hidden = frame.inert = true;
    frame.style.pointerEvents = 'none';
    const view = {member:streamMember, conversation:streamConversation, session, frame, state,
      connected, painted, interactive, changing, watching, closePanelOnReturn, expanded, renewing:false};
    keptViews.add(view);
    keptTimer ??= setInterval(renewKept, 5000);
    frame = newFrame();
    session = undefined;
    closeStream();
    renewKept();
    return true;
  }
  function restoreStream(): boolean {
    const view = keptForPlace();
    if (!view || !visible) return false;
    forgetKept(view, false);
    ({frame, session, state, connected, painted, interactive, changing, watching, closePanelOnReturn} = view);
    frame.inert = false;
    streamMember = stateMember = view.member;
    streamConversation = stateConversation = view.conversation;
    everPainted = painted;
    if (!changing && state.control !== 'owner') watching = true;
    demonstration = state.teaching;
    timeline.update(state);
    document.documentElement.toggleAttribute('data-desktop-watch', watching);
    frameExpanded = undefined;
    expand(view.expanded, false);
    if (view.expanded && connected && state.control === 'owner' && !watching && !changing) send(true);
    if (state.transport === "host") frame.contentWindow?.postMessage({ type: "raphael-desktop-browser-refresh" }, new URL(session.url).origin);
    // The member selector finishes drawing its default tab in the same turn.
    queueMicrotask(() => { if (visible && session === view.session && !options.panelVisible()) options.openPanel(); });
    return true;
  }
  /** A plain preview can go away; the enlarged view owns its stream until explicitly folded or returned. */
  function leave(closePreview = false): void {
    if (keepStream()) return;
    if (closePreview || panel.hasAttribute('data-expanded')) { closeStream(); return; }
    if (!session) return;
    if (state?.transport === 'host') {
      // A watching Chrome lease owns no input. Its token can close while the same page opens in a new lease.
      closeStream(false, state.control === 'owner' || interactive || changing);
      return;
    }
    clearTimeout(lingering);
    lingering = setTimeout(closeStream, LINGER_MS);
  }
  /** The PC clipboard's change number when it last matched the computer's (a paste handed it over, or a copy brought it back). */
  let syncedClipboard: number | null | undefined;
  const holding = (held: DesktopSession): boolean => session === held && interactive && state?.control === 'owner';
  /** The owner's own Ctrl+V in the live screen: their clipboard text goes to the computer's clipboard through the core, and the
   *  screen's page then sends the paste's keys. Only while they hold this screen; a member at work, or the owner only watching,
   *  reads nothing of their clipboard. A clipboard they have not changed since it last matched the computer's is not sent: the
   *  computer pastes its own, which may hold a copy made in it (R-PASTE-01). */
  async function answerPaste(id: unknown): Promise<void> {
    if (typeof id !== 'number' || !session || !interactive || state?.control !== 'owner') return;
    const target = frame.contentWindow, origin = new URL(session.url).origin, held = session;
    let text: string | null = null, sequence: number | null = null;
    try { [text, sequence] = await Promise.all([api.ownerClipboardText(), api.ownerClipboardSequence().catch(() => null)]); } catch { text = null; }
    // Control may have ended, or the screen changed, while the clipboard was read: then it is told nothing.
    if (!holding(held)) return;
    if (state?.transport === 'host') {
      target?.postMessage({ type: 'raphael-desktop-paste', id, text }, origin);
      return;
    }
    if (sequence !== null && sequence === syncedClipboard) text = null;
    else if (text) {
      const handed = await api.desktopClipboard(held.session, 'put', text).catch(() => undefined);
      if (!holding(held)) return;
      if (handed?.put) syncedClipboard = sequence;
    }
    target?.postMessage({ type: 'raphael-desktop-paste', id, text }, origin);
  }
  /** The owner's own copy key in the screen they hold: what the computer copied comes to their PC's clipboard (R-PASTE-02). */
  async function bringCopy(): Promise<void> {
    if (!session || !interactive || state?.control !== 'owner') return;
    const held = session;
    const taken = await api.desktopClipboard(held.session, 'take').catch(() => undefined);
    if (taken?.copied && session === held) syncedClipboard = await api.ownerClipboardSequence().catch(() => null);
  }
  /** Files the owner dropped on the screen or chose for it: each goes into the computer's team folder, and one quiet line says
   *  where (R-COMP-FILE-01). Watching is enough. */
  async function sendFiles(files: readonly File[]): Promise<void> {
    const held = session;
    if (!held) return;
    notice.hidden = true;
    for (const file of files) {
      if (!file.size || file.size > FILE_MAX_BYTES) continue;
      try {
        const stored = await storeUpload(file, fileMime(file), () => session === held);
        if (!stored.stored_id) throw new Error('not stored');
        const placed = await api.desktopPutFile(held.session, stored.stored_id, file.name);
        if (session === held) showNotice(t('desktop.filePlaced', { p0: placed.name }));
      } catch {
        if (session === held) reportProblem("send a file to the virtual machine");
      }
    }
  }
  const picker = document.createElement('input');
  picker.type = 'file'; picker.multiple = true; picker.hidden = true;
  picker.addEventListener('change', () => { const files = [...picker.files ?? []]; picker.value = ''; void sendFiles(files); });
  panel.append(picker);
  // A drop on the screen while only watching lands here (the stream takes no pointer then); while held, the page passes it on.
  const screenBox = panel.querySelector<HTMLElement>('.desktop-screen')!;
  screenBox.addEventListener('dragover', event => {
    if (!session || state?.transport === 'host' || !event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'copy';
  });
  screenBox.addEventListener('drop', event => {
    if (!session || state?.transport === 'host' || !event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault(); event.stopPropagation();
    void sendFiles([...event.dataTransfer.files]);
  });
  function message(event: MessageEvent): void {
    if (!session || event.source !== frame.contentWindow || event.origin !== new URL(session.url).origin) {
      if (event.data?.type !== 'raphael-desktop') return;
      const kept = [...keptViews].find(view => event.source === view.frame.contentWindow && event.origin === new URL(view.session.url).origin);
      if (!kept) return;
      if (event.data.state === 'connected') { kept.connected = true; kept.painted = false; }
      if (event.data.state === 'painted') kept.painted = true;
      if (event.data.state === 'interactive') kept.interactive = event.data.held === true && kept.state.control === 'owner';
      if (event.data.state === 'disconnected' || event.data.state === 'unreachable') forgetKept(kept, true);
      return;
    }
    if (event.data?.type === 'raphael-desktop-paste-request') { void answerPaste(event.data.id); return; }
    if (event.data?.type === 'raphael-desktop-copied') { void bringCopy(); return; }
    if (event.data?.type === 'raphael-desktop-files') {
      const files = Array.isArray(event.data.files) ? event.data.files.filter((file: unknown): file is File => file instanceof File) : [];
      void sendFiles(files);
      return;
    }
    if (event.data?.type !== 'raphael-desktop') return;
    if (event.data.state === "browser" && state?.transport === "host") {
      browserModel = event.data.model;
      browserToolbar.draw(browserModel, state?.control === "owner");
      return;
    }
    if (event.data.state === "browser-action") {
      browserToolbar.result(event.data.id, event.data.ok === true);
      return;
    }
    if (event.data.state === "select") {
      if (state?.transport === "host" && interactive && state.control === "owner") offerChoice(event.data);
      return;
    }
    if (event.data.state === "pressed") {
      if (menuIsOpenFor(frame)) closeMenu();
      return;
    }
    if (event.data.state === 'frame') {
      if (state?.control === 'owner' || pending() && state?.transport !== 'host') return;
      if (typeof event.data.image === 'string' && event.data.image.startsWith('data:image/jpeg;base64,') && streamMember !== undefined && lastFrames.get(streamMember) !== event.data.image) { lastFrames.set(streamMember, event.data.image); draw(); }
      return;
    }
    if (event.data.state === 'interactive') {
      interactive = panel.hasAttribute('data-expanded') && !watching && event.data.held === true && state?.control === 'owner';
      if (!interactive && menuIsOpenFor(frame)) closeMenu();
      // The page focuses its own input once the lease is confirmed: an open dialog takes the keys back.
      if (interactive) { clearTakeTimer(); browserToolbar.focusDialog(); }
      if (interactive && clickedAt) panel.dataset.controlLatencyMs = String(performance.now() - clickedAt);
    } else if (event.data.state === 'input-accepted') {
      if (interactive && clickedAt) { panel.dataset.acceptedInputLatencyMs = String(performance.now() - clickedAt); clickedAt = 0; }
    } else if (event.data.state === 'input') {
      if (interactive) panel.dataset.inputLatencyMs = String(event.data.latencyMs);
    } else if (event.data.state === 'painted') {
      painted = true;
      clearTimeout(stallTimer); stalled = false; everPainted = true;
    } else if (['connected', 'disconnected', 'unreachable'].includes(event.data.state)) {
      connected = event.data.state === 'connected';
      painted = false;
      // Ask a new document for its current presentation mode and thumbnail settings.
      if (connected) { frameExpanded = undefined; drawn = ""; framesOn = false; }
      if (!connected) {
        // A stream that ends before it ever showed the screen, or says it cannot reach it, is out of reach: it waits for
        // a retry instead of reopening on every poll.
        const unreached = event.data.state === 'unreachable' || !everPainted;
        interactive = false; closeStream(true); if (state) state = { ...state, control:'member' };
        if (unreached) { stalled = true; retryAt = Date.now() + pollDelay; reportProblem("show the screen"); }
        if (state?.transport === 'host') void poll();
      }
      // Only a fresh takeover click can acquire input after the new stream connects.
    }
    draw();
    if (connected && takeOnConnect) { takeOnConnect = false; void control(true); }
  }
  window.addEventListener('message', message);
  function offerChoice(data: { options?: unknown; selected?: unknown; box?: unknown }): void {
    const held = session, box = data.box as Record<string, unknown> | null | undefined;
    const sides = box && typeof box === 'object' ? (['left', 'top', 'width', 'height'] as const).map(side => box[side]) : [];
    if (!held || !Array.isArray(data.options) || sides.length !== 4 || !sides.every(side => typeof side === 'number' && Number.isFinite(side))) return;
    const [left, top, width, height] = sides as number[];
    const choices = data.options.slice(0, 500).flatMap((option: unknown, index): Choice[] => {
      const { label, group, disabled } = (option ?? {}) as { label?: unknown; group?: unknown; disabled?: unknown };
      if (typeof label !== 'string' || disabled === true) return [];
      return [{ value: String(index), label: label.slice(0, 200), ...(typeof group === 'string' && group ? { group: group.slice(0, 200) } : {}) }];
    });
    if (!choices.length) return;
    const screen = frame;
    openMenu(screen, choices, String(data.selected), value => {
      if (session !== held || screen !== frame || !interactive) return;
      screen.focus();
      screen.contentWindow?.postMessage({ type: 'raphael-desktop-select', index: Number(value) }, new URL(held.url).origin);
    }, undefined, [], { placement: 'below', anchorRect: () => {
      const outer = screen.getBoundingClientRect();
      return new DOMRect(outer.left + left, outer.top + top, width, height);
    } });
  }
  async function openStream(): Promise<void> {
    if (session || keptForPlace() || opening || suspended || stalled && (!visibleTarget() || Date.now() < retryAt)
      || maintenance?.member === member() || !active()) return;
    if (state?.transport === "host" && state.state !== "running" || state?.transport === "idle") return;
    opening = true;
    const current = generation, id = member(), conversation = options.conversation();
    const observed = state;
    const here = () => current === generation && id === member() && conversation === options.conversation();
    try {
      await closePending;
      if (!here() || !active()) return;
      const opened = await api.desktopOpen(id, { conversation_id: conversation,
        ...(observed?.transport === "host" ? { transport: "host", target_id: observed.target } as const : {}) });
      if (!here() || !active()) { await api.desktopClose(opened.session); return; }
      session = opened; streamMember = id; streamConversation = conversation;
      clearTimeout(stallTimer); stalled = false; everPainted = false;
      stallTimer = setTimeout(() => {
        if (session !== opened || painted) return;
        if (visibleTarget()) closeStream(true);
        stalled = true; retryAt = Date.now() + pollDelay;
        reportProblem("show the screen"); draw();
      }, STALL_MS);
    } catch {
      if (here()) {
        takeOnConnect = false; stalled = observed?.transport === "host" || visibleTarget();
        retryAt = Date.now() + pollDelay;
        if (waking) { waking = false; if (state) state = { ...state, lifecycle: undefined }; }
        reportProblem("show the screen", observed);
        if (observed?.transport === "host") {
          const latest = await api.desktopStatus(id, conversation).catch(() => undefined);
          if (latest && here()) {
            opening = false;
            update(latest);
          }
        }
      }
    }
    finally { if (current === generation) { opening = false; draw(); } }
  }
  function parkFrame(): void {
    const destination = panel.querySelector<HTMLElement>('.desktop-screen')!;
    if (frame.parentElement === destination || !frame.hasAttribute('src')) return;
    if (destination.moveBefore && frame.isConnected) destination.moveBefore(frame, destination.firstChild);
    else destination.prepend(frame);
  }
  function update(next: DesktopState): void {
    if (state && !sameTarget(state, next)) {
      lastFrames.delete(member());
      closeStream(next.state === 'running');
      opening = false;
      stalled = suspended = false;
    }
    if (requested?.transport === next.transport && (next.transport !== "docker" || (next.host ?? "") === location.alias())) requested = undefined;
    const beganWork = next.transport === 'host'
      ? next.state === 'running' && !next.host_request && next.works?.length && next.target !== state?.target
      : state && !state.works?.some(work => work.state === 'running') && next.works?.some(work => work.state === 'running');
    if (beganWork) options.openPanel();
    const previousWaiting = waitingTurns();
    if (!next.host_request && !next.works?.some(work => work.state === "waiting_control")) parkFrame();
    // A refused stream needs a new lease, with a delay before retrying a visible target.
    if (next.state === 'running' && next.error === 'viewer_unreachable' && !stalled) {
      closeStream(true); stalled = true; retryAt = Date.now() + pollDelay;
    }
    if (session && next.state !== 'running') closeStream();
    // A status read taken before the wake press landed must not put the screen back to sleep.
    if (waking && next.state !== 'stopped' && next.state !== 'missing') waking = false;
    state = maintenance?.member === member() ? { ...next, lifecycle: maintenance.phase } : waking ? { ...next, lifecycle: 'waking' } : next;
    stateMember = member(); stateConversation = options.conversation();
    if (next.error && !['docker_missing', 'docker_stopped', 'disabled'].includes(next.error) && !maintenance && !waking &&
        stateProblem !== next.error) reportProblem("show the screen", next);
    stateProblem = next.error;
    if (pending() && next.transport !== "host") lastFrames.delete(member());
    // A lease the core no longer gives this view (handed back, idle, replaced) is not input: the screen goes view-only.
    if (interactive && state.control !== 'owner') { interactive = false; send(false); }
    if (suspended && waitingRequests().some(request => !returnedRequests.includes(request))) suspended = false;
    if (next.state !== 'running') connected = painted = interactive = false;
    timeline.update(next);
    if (previousWaiting !== waitingTurns()) options.changed?.();
    if (next.teaching && !teachingBusy) demonstration = next.teaching;
    // Looking never starts a computer: only a running one is streamed, and only a press starts one.
    if (maintenance?.member !== member() && active() && next.state === 'running') void openStream();
    draw();
  }
  /** R-COMP-SWITCH-01: the old view may stay connected, but only its own conversation may paint it. */
  const foreign = (): boolean => !!session && (streamMember !== member() || streamConversation !== options.conversation())
    || stateMember !== undefined && (stateMember !== member() || stateConversation !== options.conversation());
  let pollDelay = 2000;
  let stateProblem: string | undefined;
  const pollGate = visibilityGate(() => { clearTimeout(timer); void poll(); }, () => host.isConnected && (visible || !!session));
  async function poll(): Promise<void> {
    if ((!visible && !session) || loading || (changing && session) || !windowVisible()) return;
    // A lingering stream of the member open before a switch is never renewed as the new member's.
    if (foreign()) { refreshPanel(); return; }
    loading = true;
    let current = generation;
    const id = member(), conversation = options.conversation(), opened = session;
    const here = () => (visible || session) && current === generation && id === member() && conversation === options.conversation();
    try {
      // The core renews a connected lease from the authenticated socket and live work metadata.
      const next = opened ? await api.desktopRenew(opened.session).catch(async error => {
        if (!here()) throw error;
        closeStream(true); current = generation;
        return api.desktopStatus(id, conversation);
      }) : await api.desktopStatus(id, conversation);
      if (here()) {
        pollDelay = JSON.stringify(next) === JSON.stringify(state) ? Math.min(10_000, pollDelay * 2) : 2000;
        update(next);
        void checkDocker();
      }
    } catch {
      if (here()) {
        closeStream();
        reportProblem("show the screen");
        update({ transport: state?.transport, state: state?.transport === 'host' ? 'absent' : 'unavailable', ready:false, control:'member' });
      }
    } finally { loading = false; if (visible || session) { clearTimeout(timer); timer = setTimeout(pollGate.run, pollDelay); } }
  }
  async function control(held: boolean, answerRequest = true): Promise<boolean> {
    if (!session || changing || held && (!connected || !panel.hasAttribute('data-expanded'))) return false;
    changing = true; notice.hidden = true; clearTakeTimer();
    // A renewal started before this click must not overwrite the new lease state.
    const current = ++generation, opened = session, request = answerRequest ? pending()?.request_id : undefined;
    if (held) { clickedAt = performance.now(); delete panel.dataset.controlLatencyMs; delete panel.dataset.acceptedInputLatencyMs; }
    interactive = false; if (!held) send(false); draw();
    try {
      const next = request ? await api.desktopControl(opened.session, held, request) : await api.desktopControl(opened.session, held);
      if (session !== opened) {
        const kept = keptFor(opened);
        if (kept) { kept.state = next; kept.watching = !held || next.control !== 'owner'; }
        return false;
      }
      update(next);
      const canInput = held && panel.hasAttribute('data-expanded') && next.control === 'owner';
      send(canInput);
      if (canInput && visible && !browserToolbar.focusDialog() && document.activeElement !== frame) frame.focus({ preventScroll:true });
      if (canInput && !interactive) takeTimer = setTimeout(() => {
        takeTimer = undefined;
        if (session === opened && state?.control === 'owner' && !interactive) void takeFailed(opened);
      }, TAKE_MS);
      return true;
    } catch {
      if (current === generation) {
        send(!held && panel.hasAttribute('data-expanded') && state?.control === 'owner');
        reportProblem("pass control through the viewer");
        cardFailure(options.timeline.querySelector('.desktop-takeover-card, .computer-card'), () => { if (held) void control(true); else if (answerRequest) void handback(); else void release(false); }, undefined, t(held ? 'memberComputer.takeFailed' : 'memberComputer.returnFailed'));
      }
      return false;
    } finally {
      const kept = keptFor(opened);
      if (kept) kept.changing = false;
      if (session === opened) {
        changing = false;
        if (releaseAfterControl === opened) {
          releaseAfterControl = undefined;
          void releaseFolded(opened);
        }
        draw();
      }
    }
  }
  /** The core gave the lease but the screen never took the owner's input: give the lease back without counting it as
   *  done (no request id) and watch again, where Take control tries once more. */
  async function takeFailed(opened: DesktopSession): Promise<void> {
    const current = ++generation;
    interactive = false; send(false);
    try {
      const next = await api.desktopControl(opened.session, false);
      if (current === generation && session === opened) update(next);
    } catch { /* the next renewal says who holds it */ }
    if (current !== generation || session !== opened) return;
    watching = true; document.documentElement.toggleAttribute('data-desktop-watch', panel.hasAttribute('data-expanded'));
    reportProblem("pass control through the viewer");
    draw();
  }
  const expand = (on: boolean, openPanel = true): void => {
    if (on && openPanel && !panel.hasAttribute('data-expanded')) { closePanelOnReturn = !(options.detailsOpen?.() ?? options.panelVisible()); options.openPanel(); }
    panel.toggleAttribute('data-expanded', on);
    // Back folds the view, as Escape and the shrink button do; folding never ends control. Forward opens it again.
    if (on) bindNavLayer(panel, collapse, {
      active: () => panel.hasAttribute('data-expanded'),
      step: direction => {
        if (direction !== 'forward' || !skillEditor || !review.hidden) return false;
        review.hidden = false;
        draw();
        review.querySelector('textarea')?.focus();
        return true;
      },
      restore: () => () => enlarge.click(),
    });
    document.documentElement.toggleAttribute('data-desktop-expanded', on);
    document.documentElement.toggleAttribute('data-desktop-watch', on && watching);
    draw();
  };
  async function releaseFolded(opened: DesktopSession): Promise<void> {
    if (state?.control !== 'owner') return;
    if (await control(false, false) || session !== opened) return;
    // Closing a lease also releases its input without completing a takeover request.
    closeStream();
    if (options.panelVisible() && state?.state === 'running') void openStream();
    draw();
  }
  function collapse(): void {
    if (!panel.hasAttribute('data-expanded')) return;
    const opened = session;
    const keepPanel = takeOnConnect || changing || state?.control === 'owner' && !watching;
    takeOnConnect = false;
    if (keepPanel && opened) {
      watching = true;
      interactive = false;
      frame.blur();
      if (changing) releaseAfterControl = opened;
      else void releaseFolded(opened);
    }
    expand(false);
    if (closePanelOnReturn && !keepPanel) { closePanelOnReturn = false; options.closePanel?.(); }
  }
  /** The press that wakes a sleeping computer; it reads 正在喚醒 until the core reports it awake. */
  function wake(): void {
    if (!state || opening) return;
    suspended = false; closeStream();
    waking = true; state = { ...state, lifecycle: 'waking' }; draw();
    void openStream();
  }
  // Opening never waits for the stream: a screen that is still connecting opens large and connects there.
  enlarge.addEventListener('click', () => {
    if (isAsleep(state)) { wake(); return; }
    // A stopped engine, a missing image or a failure: the same one press starts it again.
    if (state && state.state !== 'running') { if (!opening && !state.lifecycle) retry.click(); return; }
    if (state?.state !== 'running') return;
    if (stalled) { retry.click(); return; }
    suspended = false;
    if (!interactive && !changing && takeTimer === undefined) watching = true;
    expand(true);
    if (!connected) void openStream();
  });
  collapseButton.addEventListener('click', collapse);
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented && panel.hasAttribute('data-expanded') && review.hidden) {
      event.preventDefault(); collapse();
    }
  });
  function clearReview(): void { skillEditor?.destroy(); skillEditor = undefined; review.replaceChildren(); review.hidden = true; }
  async function discardRecording(id = member(), recording = demonstration): Promise<void> {
    if (!recording) return;
    const current = ++generation;
    await api.desktopTeach({action:'discard', member_id:id, id:recording.id});
    if (current !== generation || member() !== id) return;
    demonstration = undefined; clearReview(); if (state) state = {...state,control:'member'}; send(false); interactive = false; draw();
    await handback();
  }
  function editDraft(draft: api.TeachingDraft): void {
    clearReview(); demonstration = draft; review.hidden = false;
    const id = member(), conversation = options.conversation();
    skillEditor = mountMemberResources(review, {memberId:id,tab:'skills',standalone:true,draft:{text:draft.text,
      async save(text) {
        ++generation;
        const result = await api.desktopTeach({action:'save',member_id:id,id:draft.id,text});
        if (member() !== id || options.conversation() !== conversation) return;
        demonstration = undefined; skillName = result.skill?.name ?? ''; clearReview(); draw(); tryInput.focus();
      },
      discard: () => discardRecording(id,draft),
    }});
    draw(); review.querySelector('textarea')?.focus();
  }
  teach.addEventListener('click', () => {
    if (teachingBusy || teach.disabled) return;
    if (skillEditor) { review.hidden = false; draw(); review.querySelector('textarea')?.focus(); return; }
    const opened = session, id = member(), conversation = options.conversation();
    const action = demonstration ? ['recording','full'].includes(demonstration.state) ? 'stop' : demonstration.state === 'draft' ? 'read' : 'draft' : 'start';
    if (action === 'start' && !opened) return;
    const current = ++generation;
    teachingBusy = true; drafting = action === 'stop' || action === 'draft'; notice.hidden = true;
    if (action === 'stop' && demonstration) { demonstration = {...demonstration,state:'stopped'}; interactive = false; send(false); if (state) state = {...state,control:'member'}; }
    draw();
    void (async () => {
      try {
        const result = await api.desktopTeach(action === 'start' || action === 'stop' ? {action,session:opened!.session} : {action,member_id:id,id:demonstration!.id});
        if (current !== generation || member() !== id || options.conversation() !== conversation || session !== opened) return;
        demonstration = result;
        if (action === 'start') { skillName = ''; state = {...state!,control:'owner'}; expand(true); send(true); }
        else { state = {...state!,control:'member'}; interactive = false; send(false); editDraft(result); }
      } catch {
        if (current !== generation) return;
        if (action === 'stop' && demonstration) { demonstration = {...demonstration,state:'stopped'}; interactive = false; send(false); if (state) state = {...state,control:'member'}; }
        reportProblem("complete a demonstration");
      }
      finally { if (current === generation) { teachingBusy = drafting = false; draw(); } }
    })();
  });
  discardTeach.addEventListener('click', () => {
    if (teachingBusy && !drafting) return;
    teachingBusy = true; drafting = false; draw();
    void discardRecording().catch(() => { reportProblem("complete a demonstration"); }).finally(() => { teachingBusy = false; draw(); });
  });
  tryHost.querySelector('button')!.addEventListener('click', () => {
    const value = tryInput.value.trim();
    if (!value || !skillName) { tryInput.focus(); return; }
    const prompt = t('teach.tryPrompt',{name:skillName,input:value});
    void handback().then(returned => {
      if (!returned) return;
      skillName = ''; tryInput.value = ''; draw(); options.trySkill?.(prompt);
    });
  });
  function acquire(enlarged = false): void {
    if (!enlarged && !panel.hasAttribute('data-expanded')) return;
    if (watching) { watching = false; document.documentElement.removeAttribute('data-desktop-watch'); }
    suspended = false; takeOnConnect = true;
    if (enlarged) expand(true);
    if (connected) { takeOnConnect = false; void control(true); } else if (state?.state === 'running') void openStream();
  }
  take.addEventListener('click', () => acquire());
  async function handback(): Promise<boolean> {
    if (changing) return false;
    const opened = session, id = member(), conversation = options.conversation();
    const needsReturn = !!pending() || state?.control === 'owner';
    returnedRequests = waitingRequests();
    suspended = true;
    const handedBack = await control(false);
    if (session !== opened || member() !== id || options.conversation() !== conversation) return false;
    if ((!handedBack && needsReturn) || state?.control === 'owner') { suspended = false; return false; }
    const hostView = state?.transport === 'host';
    expand(false); review.hidden = true;
    if (hostView) suspended = false; else closeStream();
    if (closePanelOnReturn) { closePanelOnReturn = false; options.closePanel?.(); }
    // The panel that stays open is a preview of a computer that runs: it streams again at once. `suspended` only keeps a
    // returned request's card from reopening its stream, and a visible panel is not that card (otherwise a black
    // frame with only 開啟 would show after control ended).
    if (options.panelVisible()) { suspended = false; if (state?.state === 'running') void openStream(); }
    draw(); return true;
  }
  /** 停止 hands the computer back and nothing else: the larger view stays open on the same stream, watching, with Take
   *  control offered again. Only 我完成了, which answers a
   *  sign-in request, goes back to the conversation (handback). */
  async function release(answerRequest = true): Promise<void> {
    if (changing || !session) return;
    const opened = session;
    watching = true; document.documentElement.toggleAttribute('data-desktop-watch', panel.hasAttribute('data-expanded'));
    await control(false, answerRequest);
    if (session !== opened) return;
    // The core refused: the owner still holds the computer, so the pill goes back to saying so and the screen takes their input again.
    if (panel.hasAttribute('data-expanded') && state?.control === 'owner') { watching = false; document.documentElement.removeAttribute('data-desktop-watch'); send(true); }
    draw();
  }
  action.addEventListener('click', () => { void (pending() ? handback() : release()); });
  options.timeline.addEventListener('click', event => {
    const target = event.target as Element;
    const button = target.closest<HTMLButtonElement>('[data-card-desktop]');
    if (!button || button.disabled) return;
    // A sign-in is no work for a small picture: the
    // card's screen and its 接手 open the same stream in the larger view and take control there; 我完成了 in its pill
    // gives the request back.
    else if (button.dataset.cardDesktop === 'take') { visible = true; acquire(true); }
    else if (button.dataset.cardDesktop === 'return') void handback();
    else {
      const work = pending();
      if (work) void options.stop?.(work.turn_id).catch(() => cardFailure(button.closest('.conversation-card'), () => button.click(), undefined, t('memberComputer.stopFailed')));
    }
  });
  retry.addEventListener('click', () => {
    if (state?.error !== 'docker_stopped') { suspended = false; closeStream(); void openStream(); return; }
    const id = member(), current = generation, capturedHost = state.host ?? '';
    opening = true; state = {...state, lifecycle:'waking'}; draw();
    void api.core<DesktopState>('computer.viewer_status', {member_id:id, start_docker:true, host:capturedHost})
      .then(next => { if (id === member() && current === generation) { update(next); showNotice(t('desktop.dockerReady')); } })
      .catch(() => { if (id === member() && current === generation) { if (state) state = {...state, lifecycle:undefined}; reportProblem("show the screen"); } })
      .finally(() => { if (current === generation) { opening = false; draw(); } });
  });
  panel.querySelector('[data-desktop="menu"]')!.addEventListener('click', event => openActions(event.currentTarget as HTMLElement, [
    { id: 'teach', label: teach.textContent ?? t('teach.start'), icon: 'steps' },
    { id: 'send-file', label: t('desktop.sendFile'), icon: 'attach' },
  ], id => { if (id === 'send-file') picker.click(); else teach.click(); }));
  bindNavLayer(review, () => backButton.click(), {
    step: () => state?.control === 'owner' || keepEditedField(review),
    restore: () => () => {
      if (!skillEditor) return;
      review.hidden = false;
      draw();
      review.querySelector('textarea')?.focus();
    },
  });
  backButton.addEventListener('click', () => {
    review.hidden = true;
    draw();
  });
  onLocaleChange(draw);
  function refreshPanel(): void {
    // Back to the conversation whose stream is still open: nothing to reconnect.
    if (session && streamMember === member() && streamConversation === options.conversation()) { clearTimeout(lingering); draw(); return; }
    if (!keepStream()) closeStream();
    requested = undefined; opening = false; notice.hidden = true; suspended = false; pollDelay = 2000; clearReview(); demonstration = undefined; skillName = ''; teachingBusy = drafting = waking = false; state = undefined; stateMember = stateConversation = undefined; stateProblem = undefined; timeline.clear(); clearTimeout(timer);
    if (!restoreStream()) draw();
    if (visible) void poll();
  }
  return {
    show() {
      visible = true;
      if (foreign()) refreshPanel();
      if (!session) restoreStream();
      if (options.panelVisible()) void location.refresh().then(draw);
      suspended = false; pollDelay = 2000; clearTimeout(lingering); clearTimeout(timer); readWallpaper(); draw(); void poll();
    },
    hide(closePreview = false) {
      location.hide(); visible = false; leave(closePreview); timeline.clear(); draw();
    },
    refresh: refreshPanel,
    refreshStatus: pollGate.run,
    sync() {
      if (foreign()) refreshPanel();
      if (!options.panelVisible()) {
        // The SSH locations popover can also open from member settings.
        if (!choice.isConnected || choice.closest('[hidden]')) location.hide();
        keepStream();
      } else if (!session) restoreStream();
      timeline.sync();
      if (!active() && session) leave();
      else { clearTimeout(lingering); if (active() && state?.state === 'running') void openStream(); }
      draw();
    },
    carry(before) { if (before.contains(frame)) parkFrame(); },
    takeover() { visible = true; acquire(true); void poll(); },
    /** The panel's computer row was pressed: a sleeping or stopped computer is started, a running one opens in the larger view. */
    watch() { visible = true; enlarge.click(); },
    expanded: () => panel.hasAttribute('data-expanded'),
    computerSettings,
    settingsShown() { if (!location.ready()) void location.refresh().then(draw); draw(); },
    waitingForOwner: turnId => waiting().some(work => work.turn_id === turnId),
  };
}
