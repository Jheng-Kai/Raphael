import { t } from "./i18n";
import { openDialog } from "./member-dialogs";
import { enter, play } from "./phone-motion";
import type { PhoneView } from "./phone-settings";
import { RAPHAEL_SLIME } from "./raphael";
import { parseSlime, slimeSVG, type SlimeState } from "./slime";
import { btn, copyButton, copyLabel, esc, ico, reducedMotion, toaster } from "./ui";

const LIFE_MS = 180_000;
const RING = 926;
const STEP_MS = 10_000;
export const DONE_MS = 1750;

export interface PairingHost {
  opener: HTMLElement;
  ask(action: string, key?: string): Promise<PhoneView>;
  closed(allowed: string | null): void;
}

export interface Pairing {
  update(view: PhoneView): void;
  close(): void;
}

type Phase = "loading" | "code" | "request" | "allowed" | "failed";

let latest = 0;

const slimeHTML = (state?: SlimeState): string =>
  `<span class="av mb-av mb-av-slime" aria-hidden="true">${slimeSVG(parseSlime(RAPHAEL_SLIME)!, state ? { state, moving: true } : {})}</span>`;

const bodyHTML = (): string =>
  `<div class="pp-stage" data-phase="loading">` +
    `<div class="pp-plate"><img class="pp-qr" width="216" height="216" alt="${esc(t("phone.pair"))}" hidden><span class="pp-badge"></span></div>` +
    `<svg class="pp-ring" viewBox="0 0 248 248" aria-hidden="true"><path d="M31 2H217A29 29 0 0 1 246 31V217A29 29 0 0 1 217 246H31A29 29 0 0 1 2 217V31A29 29 0 0 1 31 2Z" pathLength="${RING}"></path></svg>` +
    `<div class="pp-slime">${slimeHTML()}</div>` +
    `<div class="pp-failed" role="alert" hidden><span>${esc(t("cards.failed"))}</span>${btn(esc(t("cards.retry")), "", ' data-dlg="retry"')}</div>` +
  `</div>` +
  `<div class="pp-copy">${btn(copyLabel(t("phone.copy")), "pp-copy-btn", ' data-dlg="copy" disabled')}</div>` +
  `<div class="pp-request" hidden><div class="pp-name"></div>` +
    `<div class="pp-choice">${btn(esc(t("cards.pairDeny")), "", ' data-dlg="deny"')}${btn(esc(t("cards.pairAllow")), "pri", ' data-dlg="allow"')}</div>` +
    `<div class="pp-done" role="status" hidden><span class="pp-tick">${ico("check")}</span>${esc(t("phone.connected"))}</div>` +
  `</div>`;

export function openPairing(host: PairingHost): Pairing {
  const mine = ++latest;
  let open = true, phase: Phase = "loading", code = "", expires = 0, asked = "", allowed: string | null = null;
  let renewing = false, deciding = false, overdue = false;
  let expiry: ReturnType<typeof setTimeout> | undefined, done: ReturnType<typeof setTimeout> | undefined, steps: ReturnType<typeof setInterval> | undefined;

  const dialog = openDialog({
    opener: host.opener, title: t("phone.pair"), cls: "pp-dialog", body: bodyHTML(), actions: {},
    onAct(act, target) {
      if (act === "copy" && code) void copyButton(target, code);
      else if (act === "retry") { setPhase("loading"); dialog.el.focus({ preventScroll: true }); void fetchCode(); }
      else if (act === "allow" || act === "deny") void decide(act);
    },
    onClose() {
      open = false;
      stopCode();
      clearTimeout(done);
      document.removeEventListener("visibilitychange", onVisibility);
      if (phase !== "allowed") void host.ask("cancel").catch(() => {});
      host.closed(allowed);
    },
  });
  const find = <T extends Element = HTMLElement>(selector: string): T => dialog.el.querySelector<T>(selector)!;
  const stage = find(".pp-stage"), picture = find<HTMLImageElement>(".pp-qr"), slime = find(".pp-slime");
  const copy = find<HTMLButtonElement>('[data-dlg="copy"]'), copyRow = find(".pp-copy"), request = find(".pp-request");
  const choice = find(".pp-choice"), answers = [...choice.querySelectorAll<HTMLButtonElement>("button")];

  function setPhase(next: Phase): void {
    phase = next;
    stage.dataset.phase = next;
    const asking = next === "request" || next === "allowed";
    stage.toggleAttribute("data-asked", asking);
    slime.innerHTML = slimeHTML(next === "request" ? "idle" : next === "allowed" ? "done" : undefined);
    find(".pp-failed").hidden = next !== "failed";
    copyRow.hidden = asking;
    request.hidden = !asking;
    choice.hidden = next !== "request";
    find(".pp-done").hidden = next !== "allowed";
    copy.disabled = next !== "code";
  }

  function stopCode(): void {
    clearTimeout(expiry);
    clearInterval(steps);
    overdue = false;
  }

  function runRing(): void {
    const ring = find<SVGPathElement>(".pp-ring path").cloneNode() as SVGPathElement;
    find(".pp-ring path").replaceWith(ring);
    const passed = (): number => Math.min(LIFE_MS, Math.max(0, LIFE_MS - (expires - Date.now())));
    clearInterval(steps);
    if (!reducedMotion()) {
      ring.classList.add("is-running");
      ring.style.animationDelay = `-${passed()}ms`;
      return;
    }
    const step = (): void => { ring.style.strokeDashoffset = String(Math.round(RING * passed() / LIFE_MS)); };
    step();
    steps = setInterval(step, STEP_MS);
  }

  function showCode(view: PhoneView): void {
    if (phase === "code" && view.code === code) return;
    const renewed = code !== "";
    stopCode();
    code = view.code!;
    expires = view.expires!;
    picture.src = `data:image/svg+xml,${encodeURIComponent(view.qr ?? "")}`;
    picture.hidden = false;
    picture.classList.remove("is-renewing");
    setPhase("code");
    if (renewed) play(picture, [{ filter: "blur(7px)", opacity: 0.2 }, { filter: "none", opacity: 1 }], 420);
    runRing();
    expiry = setTimeout(lapsed, Math.max(0, expires - Date.now()));
  }

  function lapsed(): void {
    if (document.hidden) overdue = true;
    else void fetchCode();
  }

  function onVisibility(): void {
    if (!document.hidden && phase === "code" && (overdue || Date.now() >= expires)) void fetchCode();
  }

  function fail(): void {
    stopCode();
    code = "";
    setPhase("failed");
  }

  async function fetchCode(): Promise<void> {
    if (renewing) return;
    renewing = true;
    stopCode();
    if (code) picture.classList.add("is-renewing");
    copy.disabled = true;
    try {
      const next = await host.ask("pair");
      renewing = false;
      if (!open) {
        if (latest === mine) void host.ask("cancel").catch(() => {});
      } else if (next.code && (phase === "loading" || phase === "code")) showCode(next);
    } catch {
      renewing = false;
      if (open && (phase === "loading" || phase === "code")) fail();
    }
  }

  function morph(change: () => void): void {
    const before = stage.getBoundingClientRect().top;
    change();
    play(stage, [{ transform: `translateY(${before - stage.getBoundingClientRect().top}px)` }, { transform: "none" }], 420);
  }

  function ask(pending: NonNullable<PhoneView["pending"]>): void {
    find(".pp-name").textContent = pending.name;
    asked = pending.key;
    if (phase === "request") return;
    stopCode();
    morph(() => setPhase("request"));
    enter(request, "translateY(6px)", 420);
    answers[0]!.focus({ preventScroll: true });
  }

  function freshCode(): void {
    code = "";
    picture.hidden = true;
    picture.removeAttribute("src");
    const inside = dialog.el.contains(document.activeElement);
    setPhase("loading");
    if (inside) dialog.el.focus({ preventScroll: true });
    void fetchCode();
  }

  function connected(key: string): void {
    allowed = key;
    setPhase("allowed");
    dialog.el.focus({ preventScroll: true });
    enter(find(".pp-done"), "translateY(4px)", 260);
    done = setTimeout(() => dialog.close(), DONE_MS);
  }

  async function decide(action: "allow" | "deny"): Promise<void> {
    if (deciding || phase !== "request") return;
    const key = asked;
    deciding = true;
    for (const button of answers) button.disabled = true;
    const release = (): void => {
      deciding = false;
      for (const button of answers) button.disabled = false;
    };
    try {
      await host.ask(action, key);
      if (!open) return;
      release();
      if (action === "allow") connected(key);
      else freshCode();
    } catch {
      if (!open) return;
      release();
      toaster.info(t("cards.failed"));
      answers[action === "allow" ? 1 : 0]!.focus({ preventScroll: true });
      void host.ask("status").then(update, () => {});
    }
  }

  function update(view: PhoneView): void {
    if (!open || deciding || phase === "allowed") return;
    if (!view.enabled) dialog.close();
    else if (view.pending) ask(view.pending);
    else if (phase === "request") freshCode();
    else if (view.code && view.expires) showCode(view);
    else if (phase === "code") lapsed();
  }

  document.addEventListener("visibilitychange", onVisibility);
  void fetchCode();
  return { update, close: () => dialog.close() };
}
