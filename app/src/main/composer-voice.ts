import { cancelGesture } from "../shared/cancel-gesture";
import { composerVoice, type ComposerVoiceEvent, type VoiceDestination } from "./api";
import { composerWave } from "./composer-wave";
import { describeError } from "./format";
import { t } from "./i18n";
import { ico, patchHTML, sendGlyph, toaster } from "./ui";

export type ComposerTaskState = "idle" | "ack" | "running" | "waiting";

function bindVoiceButton(button: HTMLButtonElement, hold: () => boolean, down: () => void, up: () => void) {
  const doc = button.ownerDocument, view = doc.defaultView!;
  let pointer: number | undefined, key: string | undefined, suppressClick = false;
  const available = () => !button.disabled;
  const releasePointer = (): void => {
    if (pointer === undefined) return;
    pointer = undefined;
    up();
  };
  const releaseKey = (): void => {
    if (key === undefined) return;
    key = undefined;
    up();
  };
  button.addEventListener("pointerdown", event => {
    if (event.button !== 0 || pointer !== undefined || key !== undefined) return;
    suppressClick = false;
    if (!available() || !hold() || button.classList.contains("task-action")) return;
    button.setPointerCapture(event.pointerId);
    suppressClick = true;
    pointer = event.pointerId;
    down();
  });
  for (const end of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
    button.addEventListener(end, event => { if (event.pointerId === pointer) releasePointer(); });
  }
  button.addEventListener("click", event => {
    if (event.detail > 0 && suppressClick) { event.preventDefault(); event.stopImmediatePropagation(); return; }
    if (available() && pointer === undefined && key === undefined) { down(); up(); }
  }, { capture: true });
  button.addEventListener("keydown", event => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    if (!available() || event.repeat || key !== undefined || pointer !== undefined) return;
    key = event.key;
    down();
  });
  const keyUp = (event: KeyboardEvent): void => { if (event.key === key) releaseKey(); };
  const release = (): void => { releasePointer(); releaseKey(); };
  doc.addEventListener("keyup", keyUp);
  view.addEventListener("blur", release);
  return {
    release,
    dispose() {
      doc.removeEventListener("keyup", keyUp);
      view.removeEventListener("blur", release);
    },
  };
}

interface VoiceHost {
  hold(): boolean;
  canStart?(): boolean;
  draw(): void;
  stopTask(): void;
  scope?(): string | object | undefined;
  start?(): VoiceDestination;
  keep?(): boolean;
  prepare?(): Promise<void> | undefined;
  deliver(words: string, keep: boolean): void;
  handOver?(keep: boolean): (speech: string) => void;
  finished?(sent: boolean): void;
}

interface Recording {
  button: HTMLButtonElement;
  scope: string | object;
  phase: "starting" | "listening" | "processing";
  edge: ReturnType<typeof composerVoice>;
  hold: boolean;
  keep: boolean;
  visible: boolean;
  handed?: (speech: string) => void;
  box?: Box;
}

interface Box {
  host: VoiceHost;
  wave: ReturnType<typeof composerWave>;
  detach(): void;
}

let active: Recording | undefined;

function receive(run: Recording, event: ComposerVoiceEvent): void {
  if (active !== run) return;
  const host = run.box?.host;
  if (typeof event !== "string") {
    if ("level" in event) { run.box?.wave.level(event.level); return; }
    if ("notice" in event) { toaster.info(event.notice, run.button); return; }
    if (event.phase === "listening" || event.phase === "processing") {
      if (run.phase !== "processing") run.phase = event.phase;
      host?.draw();
      return;
    }
  }
  active = undefined;
  run.box?.detach();
  const words = typeof event === "string" ? event.trim() : "";
  host?.finished?.(typeof event !== "string" && event.phase === "pasted");
  host?.draw();
  if (run.handed) run.handed(words);
  else if (words) host?.deliver(words, run.keep);
}

function forward(run: Recording, edge: Parameters<Recording["edge"]>[0]): void {
  void run.edge(edge).catch(error => {
    if (active !== run && edge !== "cancel") return;
    if (edge !== "visible" && edge !== "hidden") {
      receive(run, { phase: "failed" });
      if (edge !== "cancel" && edge !== "start") void run.edge("cancel").catch(() => {});
    }
    toaster.info(t("chat.voiceFailed", { p0: describeError(error) }), run.button);
  });
}

function showBox(run: Recording, visible: boolean): void {
  if (run.visible !== visible) {
    run.visible = visible;
    forward(run, visible ? "visible" : "hidden");
  }
  run.box?.wave.show(visible && run.phase !== "starting", run.phase === "processing");
}

export function bindComposerVoice(el: HTMLElement, host: VoiceHost) {
  const button = el.querySelector<HTMLButtonElement>(".cmp-voice")!;
  const send = el.querySelector<HTMLButtonElement>(".cmp-send")!;
  const stop = el.querySelector<HTMLButtonElement>(".cmp-stop")!;
  const keep = el.querySelector<HTMLButtonElement>(".cmp-keep")!;
  const status = el.querySelector<HTMLElement>(".cmp-voice-state")!;
  const wave = composerWave(el.querySelector<HTMLCanvasElement>(".cmp-wave")!);
  const doc = el.ownerDocument, view = doc.defaultView!;
  const scope = () => host.scope ? host.scope() : button;
  const own = () => active?.box === box && active.scope === scope() ? active : undefined;
  let pressed: Recording | undefined, observing: ReturnType<typeof watch> | undefined;
  const box: Box = {
    host, wave,
    detach() {
      observing?.();
      observing = undefined;
      wave.show(false, false);
    },
  };

  function cancel(): void {
    const run = own();
    if (!run) return;
    receive(run, { phase: "cancelled" });
    forward(run, "cancel");
  }

  function watch(run: Recording) {
    let focused = true, inView = true;
    const sync = (): void => {
      if (active === run && run.box === box) showBox(run, !!own() && inView && focused && !doc.hidden && !button.closest("[hidden]"));
    };
    const focus = (): void => { focused = true; sync(); };
    const blur = (): void => { focused = false; sync(); };
    const observer = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
      inView = entries[entries.length - 1]?.isIntersecting ?? false;
      sync();
    }) : undefined;
    observer?.observe(button);
    view.addEventListener("focus", focus);
    view.addEventListener("blur", blur);
    doc.addEventListener("visibilitychange", sync);
    const unregister = cancelGesture(doc).register(() => own() === run ? {
      key: "voice-draft", immediate: true, button, hint: t("common.cancelAgain"), cancel,
    } : null);
    return Object.assign(() => {
      unregister();
      observer?.disconnect();
      view.removeEventListener("focus", focus);
      view.removeEventListener("blur", blur);
      doc.removeEventListener("visibilitychange", sync);
    }, { sync });
  }

  function end(run: Recording, keep: boolean): void {
    if (run.phase === "processing") return;
    run.keep = keep || !!host.keep?.();
    run.phase = "processing";
    host.draw();
    if (run.keep) { forward(run, "keep"); return; }
    const send = (): void => {
      if (active !== run) return;
      if (!run.hold) forward(run, "down");
      forward(run, "up");
    };
    const ready = host.prepare?.();
    if (ready) void ready.then(send);
    else send();
  }

  function down(): void {
    pressed = undefined;
    const current = own();
    if (current) {
      if (current.phase === "listening" && !current.hold) end(current, false);
      return;
    }
    const key = scope();
    if (active || key === undefined || host.canStart?.() === false) return;
    const run: Recording = {
      button, scope: key, box, phase: "starting", visible: true, hold: host.hold(), keep: false,
      edge: composerVoice(event => receive(run, event), host.start?.()),
    };
    active = pressed = run;
    forward(run, "start");
    host.draw();
  }

  function up(): void {
    const run = pressed;
    pressed = undefined;
    if (!run || active !== run || run.phase === "processing") return;
    if (run.hold) end(run, false);
    else forward(run, "up");
  }

  const controls = bindVoiceButton(button, host.hold, down, up);
  stop.addEventListener("click", host.stopTask);
  keep.addEventListener("click", () => {
    const run = own();
    if (run && !run.hold && run.phase === "listening") end(run, true);
  });
  function hint(): string {
    const phase = own()?.phase;
    return phase === "processing" ? t("agent.hearing") : phase === "listening" ? t("agent.listening") : "";
  }

  function setSendable(ready: boolean): void {
    const run = own();
    const hidden = !ready || !!run && run.phase !== "starting", disabled = !ready || !!run;
    if (send.hidden !== hidden) send.hidden = hidden;
    if (send.disabled !== disabled) send.disabled = disabled;
  }

  function draw(task: ComposerTaskState, stopping = false, unavailable = false): void {
    if (active && !active.box && active.scope === scope()) {
      active.box = box;
      active.button = button;
      if (active.phase !== "processing") {
        active.handed?.("");
        active.handed = undefined;
      }
    }
    const run = own(), ready = !!run && run.phase !== "starting";
    el.dataset.taskState = ready ? "recording" : task;
    if (ready) el.dataset.recording = run.phase;
    else delete el.dataset.recording;
    keep.hidden = !ready || run.hold;
    keep.disabled = run?.phase !== "listening";
    keep.dataset.tooltip = t("chat.voiceKeep");
    keep.setAttribute("aria-label", keep.dataset.tooltip);
    stop.hidden = task === "idle" || ready;
    stop.disabled = stop.hidden || stopping || !!run;
    stop.dataset.tooltip = t("rooms.stop");
    stop.setAttribute("aria-label", stopping ? t("rooms.stopping") : stop.dataset.tooltip);
    send.dataset.tooltip = t("chat.send");
    send.setAttribute("aria-label", send.dataset.tooltip);
    patchHTML(button, ready ? sendGlyph() : ico("mic"));
    button.classList.toggle("task-action", ready);
    button.dataset.tooltip = ready ? send.dataset.tooltip : t("agent.voice");
    button.setAttribute("aria-label", button.dataset.tooltip);
    button.setAttribute("aria-pressed", String(run?.phase === "listening"));
    button.disabled = run ? run.phase !== "listening" : unavailable;
    cancelGesture(doc).sync();
    const words = hint();
    if (status.textContent !== words) status.textContent = words;
    if (active?.box === box) {
      observing ??= watch(active);
      observing.sync();
    }
  }
  function leave(): void {
    controls.release();
    if (!active || active.box !== box) return;
    const run = active;
    if (!host.handOver) { cancel(); return; }
    run.handed ??= host.handOver(run.keep || run.phase !== "processing");
    showBox(run, false);
    box.detach();
    run.box = undefined;
  }

  return {
    get phase() { return own()?.phase; },
    get session() { return active?.box === box ? active : undefined; },
    submit(): boolean {
      const run = own();
      if (run?.phase === "listening" && !run.hold) end(run, false);
      return !!run;
    },
    draw, hint, stop, setSendable, leave, release: controls.release,
    dispose() { leave(); controls.dispose(); },
  };
}
