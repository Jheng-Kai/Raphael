import { closeHistory, isHistoryTransaction, redoDepth, undoDepth } from "@tiptap/pm/history";
import { cardFailure, cardHTML } from "./card";
import * as api from "./api";
import { pageAnswers, type SentAnswer } from "./page-answers";
import { cancelGesture } from "../shared/cancel-gesture";
import "../shared/cancel-gesture.css";
import "../shared/task-action.css";
import { bindComposerHistory } from "./composer-history";
import { mountRichField, richFieldOf } from "./composer-rich-field";
import { bindComposerLearning, learnComposerCorrections } from "./composer-learning";
import { cancelFile, composerFiles, filePreview, filesReady, type DraftAttachment } from "./composer-files";
import { base64Of, bindFilePaste, draftFileHTML, fileKind } from "./attachments";
import { wholeLinks } from "./composer-links";
import { describeError } from "./format";
import { getLocale, onLocaleChange, t } from "./i18n";
import type { WireAttachment } from "./types";
import { CHECK, closeMenu, esc, ico, iconButton, openPopover, patchHTML, pointMenu, sendGlyph, toaster } from "./ui";
import { SEP, openActions, type ActionItem } from "./member-column";
import { copyPicture, copyStoredPicture } from "./picture-message";
import { openMediaLightbox } from "./media-lightbox";
import { appendSpeech } from "./spoken-draft";
import { pendingSend } from "./composer-send";
import { chipSteps } from "./chip-scroll";
import { confirmDelete } from "./member-dialogs";
import "./agent.css";

export type ComposerTaskState = "idle" | "ack" | "running" | "waiting" | "recording";

export function bindComposerPrediction(input: HTMLTextAreaElement) {
  const field = richFieldOf(input)!;
  let text = "", revision = 0, composing = false;
  const clear = (): void => {
    revision++;
    text = "";
    field.setPrediction("");
  };
  input.addEventListener("composer-draft-restored", clear, true);
  input.addEventListener("compositionstart", () => { composing = true; field.setPrediction(""); }, true);
  input.addEventListener("compositionend", () => { composing = false; field.setPrediction(text); });
  const empty = (): boolean => !composing && !input.disabled && !input.readOnly && input.value === "";
  input.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || composing) return;
    if (event.key === "Escape") clear();
    if (event.key !== "Tab" || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || !text || !empty()) return;
    event.preventDefault();
    const accepted = text;
    const { view } = field;
    view.dispatch(view.state.tr.insertText(accepted).scrollIntoView());
  }, true);
  return {
    clear, empty,
    get revision() { return revision; },
    show(words: string) { text = words; if (!composing) field.setPrediction(words); },
  };
}

export function bindPageComposer(input: HTMLTextAreaElement) {
  const composer = input.closest<HTMLFormElement>(".composer")!;
  const note = composer.querySelector<HTMLElement>(".cmp-page-note")!;
  const { editor, view } = richFieldOf(input)!;
  let pageId: string | undefined;
  const pageChanges = new Map<number, { before?: string; after?: string }>();
  editor.on("beforeTransaction", ({ transaction, nextState }) => {
    if (!pageChanges.size || !transaction.docChanged) return;
    const before = undoDepth(editor.state), after = undoDepth(nextState);
    if (isHistoryTransaction(transaction)) {
      const change = pageChanges.get(Math.max(before, after));
      if (change) pageId = after < before ? change.before : change.after;
      return;
    }
    if (redoDepth(editor.state)) for (const at of pageChanges.keys()) if (at > before) pageChanges.delete(at);
    if (after < before) {
      const dropped = before + 1 - after;
      for (const [at, change] of [...pageChanges]) {
        pageChanges.delete(at);
        if (at > dropped) pageChanges.set(at - dropped, change);
      }
    }
  });
  const draw = (): void => {
    if (pageId && !input.value.trim()) {
      const depth = undoDepth(view.state);
      if (depth) pageChanges.set(depth, { before: pageId });
      pageId = undefined;
    }
    if (note.hidden === !!pageId) note.hidden = !pageId;
  };
  const translate = (): void => {
    const label = t("page.composerNote");
    note.textContent = label;
    note.title = label;
  };
  input.addEventListener("input", draw);
  input.addEventListener("composer-history-reset", () => { pageChanges.clear(); draw(); });
  input.addEventListener("composer-draft-restored", () => { pageChanges.clear(); pageId = undefined; draw(); });
  const dispose = onLocaleChange(translate);
  translate();
  return {
    dispose,
    get pageId() { return input.value.trim() ? pageId : undefined; },
    restore(id?: string) { pageChanges.clear(); pageId = id; draw(); },
    place(id: string, text: string): boolean {
      if (!input.isConnected || input.disabled || input.readOnly || composer.closest("[hidden]")) return false;
      const words = input.value, end = words.length;
      view.dispatch(closeHistory(view.state.tr));
      input.setRangeText((words && !words.endsWith("\n") ? "\n" : "") + text, end, end, "end");
      view.dispatch(closeHistory(view.state.tr));
      pageChanges.set(undoDepth(view.state), { before: pageId, after: id });
      pageId = id;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
      return true;
    },
  };
}

export function drawTaskSlot(el: HTMLElement, state: ComposerTaskState, stopping = false): void {
  el.dataset.taskState = state;
  const button = el.querySelector<HTMLButtonElement>(".cmp-voice")!, sends = state === "recording";
  button.classList.toggle("task-action", state !== "idle");
  button.dataset.tooltip = state === "idle" ? button.getAttribute("aria-label") ?? t("agent.voice") : t(sends ? "chat.send" : "rooms.stop");
  if (state !== "idle") {
    patchHTML(button, sends ? sendGlyph() : ico("stop"));
    button.setAttribute("aria-label", t(sends ? "chat.send" : stopping ? "rooms.stopping" : "rooms.stop"));
    button.removeAttribute("title");
    button.disabled = stopping && !sends;
  }
  cancelGesture(el.ownerDocument).sync();
}

export function openWaitingFileMenu(chip: HTMLElement, at: { x: number; y: number }, file: WireAttachment & { pending?: boolean }, remove: () => void): void {
  const anchor = chip.querySelector<HTMLButtonElement>("button")!, ready = !file.pending && !!(file.data || file.stored_id);
  const composer = chip.closest<HTMLElement>(".composer") ?? undefined;
  const id = chip.querySelector<HTMLElement>("[data-file]")?.dataset.file;
  const chips = () => [...composer?.querySelectorAll<HTMLElement>(".cmp-file .cmp-chip") ?? []];
  const start = chips().indexOf(chip);
  const index = () => {
    const at = chips().findIndex(item => item.querySelector<HTMLElement>("[data-file]")?.dataset.file === id);
    return at < 0 ? start : at;
  };
  const target = (at: number) => {
    const items = chips();
    return items[Math.min(at, items.length - 1)]?.querySelector("button") ?? composer?.querySelector<HTMLElement>(".cmp-input") ?? undefined;
  };
  const items: (ActionItem | typeof SEP)[] = [];
  if (ready && fileKind(file.mime) === "image") items.push({ id: "copy", label: t("chat.copyImage"), icon: "copy" });
  if (ready) items.push({ id: "save", label: t("chat.saveFileAs"), icon: "download" }, SEP);
  items.push({ id: "remove", label: t("agent.unattach"), icon: "x" });
  pointMenu(anchor, { ...at, returnTo: () => anchor.isConnected ? anchor : target(index()) });
  openActions(anchor, items, pick => {
    if (pick === "remove") {
      const at = index();
      remove();
      target(at)?.focus();
      return;
    }
    const done = pick === "copy"
      ? file.data ? copyPicture(async () => ({ mime: file.mime, data: file.data })) : copyStoredPicture(file.stored_id!, file.name)
      : file.data ? api.savePicture(file.name, Uint8Array.from(atob(file.data), c => c.charCodeAt(0))) : api.saveAttachment(file.stored_id!, file.name);
    void done.catch(error => toaster.info(describeError(error), composer));
  });
}

export function composerHTML(folder = false): string {
  return `<div class="cmp-quote" hidden></div><div class="cmp-files" data-chip-row><div class="cmp-file" data-chip-scroll hidden></div>${chipSteps()}</div><div class="cmp-row">` +
    `<div class="cmp-field"><div class="cmp-input"></div></div>` +
    `<div class="cmp-bar"><button type="button" class="btn cmp-attach"${folder ? ' aria-haspopup="menu" aria-expanded="false"' : ' data-act="attach"'}>${ico("plus")}</button>` +
    `<button type="button" class="btn sm cmp-mode" aria-haspopup="dialog" aria-expanded="false" data-mode="direct">${ico(MODES.direct.icon)}<span></span></button>` +
    (folder ? `<button type="button" class="btn sm cmp-work cmp-folder" aria-haspopup="menu" aria-expanded="false" hidden>${ico("folder")}<span class="owner-data"></span></button>` : "") +
    `<span class="cmp-model"></span>` +
    `<span class="cmp-pair">` +
    iconButton("send", t("chat.send"), " disabled", "cmp-send task-action").replace('type="button"', 'type="submit"').replace(" title=", " data-tooltip=").replace(ico("send"), sendGlyph()) +
    `<button type="button" class="btn cmp-voice" data-act="voice"></button></span></div></div><p class="cmp-page-note hint" role="status" hidden></p><input class="cmp-picker" type="file" multiple hidden>`;
}

const MODE_CHANGED = "raphael:action-mode";
let modeWrites = Promise.resolve(), pendingModes = 0;
type ActionMode = "direct" | "ask" | "plan" | "bypass";
const MODES = {
  ask: { name: "chat.modeAsk", hint: "chat.modeAskHint", icon: "hand" },
  plan: { name: "chat.modePlan", hint: "chat.modePlanHint", icon: "scroll" },
  direct: { name: "chat.modeDirect", hint: "chat.modeDirectHint", icon: "zap" },
  bypass: { name: "chat.modeBypass", hint: "chat.modeBypassHint", icon: "warning" },
} as const;
export function bindActionMode(button: HTMLElement): () => void {
  let mode: ActionMode = "direct", revision = 0;
  let menu: HTMLElement | null = null;
  const name = (value: ActionMode): string => t(MODES[value].name);
  const draw = (): void => {
    button.querySelector("span")!.textContent = name(mode);
    button.setAttribute("aria-label", `${t("chat.beforeAct")}: ${name(mode)}`);
    for (const row of menu?.querySelectorAll<HTMLElement>("[data-mode]") ?? []) {
      const checked = row.dataset.mode === mode;
      if (row.getAttribute("aria-checked") === String(checked)) continue;
      row.setAttribute("aria-checked", String(checked));
      if (checked) row.insertAdjacentHTML("beforeend", check());
      else row.querySelector(".cb-check")?.remove();
    }
    if (button.dataset.mode !== mode) {
      button.dataset.mode = mode;
      const icon = button.querySelector("svg");
      if (icon) icon.outerHTML = ico(MODES[mode].icon);
    }
  };
  const choose = (value: ActionMode): void => {
    const origin = button.closest<HTMLElement>(".composer") ?? undefined;
    pendingModes++;
    modeWrites = modeWrites.then(async () => {
      try {
        const saved = await api.core<{ settings?: { action_mode?: ActionMode } }>("settings.set", { key: "action_mode", value });
        window.dispatchEvent(new CustomEvent(MODE_CHANGED, { detail: saved?.settings?.action_mode ?? value }));
      } catch (error) { toaster.info(describeError(error), origin); }
      finally { pendingModes--; }
    });
  };
  const read = async (event?: Event): Promise<void> => {
    const mine = ++revision;
    try {
      const next = event instanceof CustomEvent ? event.detail as ActionMode :
        (await api.core<{ settings: { action_mode?: ActionMode } }>("settings.get"))?.settings?.action_mode ?? "direct";
      if (mine === revision) { mode = next; draw(); }
    } catch { }
  };
  const check = () => `<span class="cb-check" aria-hidden="true">${CHECK}</span>`;
  const rows = (): string => (Object.keys(MODES) as ActionMode[]).map(value =>
    `<button type="button" role="radio" class="cb-row" data-mode="${value}" aria-checked="${value === mode}">${ico(MODES[value].icon)}<span class="cb-name"><b>${esc(name(value))}</b><small>${esc(t(MODES[value].hint))}</small></span>` +
    `${value === mode ? check() : ""}</button>`).join("");
  button.addEventListener("click", event => {
    event.stopPropagation();
    if (menu?.isConnected) { closeMenu(); return; }
    const title = esc(t("chat.beforeAct"));
    menu = openPopover(button, `<div class="cb-modes"><header class="cb-head"><h3><span>${title}</span></h3></header><div class="cb-list" role="radiogroup" aria-label="${title}">${rows()}</div></div>`,
      { className: "menu cb-menu", role: "dialog", label: t("chat.beforeAct"), placement: "start",
      navigation: { restore: () => () => { if (button.isConnected && !button.closest("[hidden], [inert]")) button.click(); } },
      onClose: () => { menu = null; } });
    menu.addEventListener("click", picked => {
      const row = (picked.target as Element).closest<HTMLElement>("[data-mode]");
      if (!row) return;
      const value = row.dataset.mode as ActionMode;
      closeMenu(); button.focus({ preventScroll: true });
      if (value !== "bypass" || (mode === "bypass" && !pendingModes)) { choose(value); return; }
      void confirmDelete("", { words: { title: t("chat.bypassConfirmTitle"), hint: t("chat.bypassConfirmHint"), action: t("chat.bypassConfirmAction") } })
        .then(yes => { if (yes) choose("bypass"); if (button.isConnected) button.focus({ preventScroll: true }); });
    });
    menu.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
  });
  const stopLocale = onLocaleChange(draw);
  window.addEventListener(MODE_CHANGED, read);
  draw(); void read();
  return () => {
    revision++;
    window.removeEventListener(MODE_CHANGED, read);
    stopLocale();
    if (menu?.isConnected) closeMenu();
  };
}

const NAME_KEPT_EM = 6;

export function permissionWordFits(row: { room: number; fixed: number; gaps: number; modeWide: number; modelNeed: number; shown: boolean }): boolean {
  return row.room + (row.shown ? 0.5 : -1) >= row.fixed + row.gaps + row.modeWide + row.modelNeed;
}

function fitComposerRow(bar: HTMLElement): () => void {
  if (typeof ResizeObserver !== "function") return () => {};
  const mode = bar.querySelector<HTMLElement>(".cmp-mode")!, word = mode.querySelector<HTMLElement>("span")!, model = bar.querySelector<HTMLElement>(".cmp-model")!;
  const work = [...bar.querySelectorAll<HTMLElement>(".cmp-work")];
  const labels = work.map(button => button.querySelector<HTMLElement>("span")!);
  const width = (element: Element): number => element.getBoundingClientRect().width;
  const wide = (button: HTMLElement, label: HTMLElement, hidden: boolean): number =>
    width(button) + (hidden && width(button) > 0 ? (parseFloat(getComputedStyle(button).columnGap) || 0) + width(label) : 0);
  const fit = (): void => {
    if (!bar.isConnected || !bar.clientWidth) return;
    const hidden = mode.hasAttribute("data-word-hidden");
    const modeWide = wide(mode, word, hidden) + work.reduce((sum, button, index) => sum + wide(button, labels[index], hidden), 0);
    const trigger = model.querySelector<HTMLElement>(".mp-trigger"), name = trigger?.querySelector<HTMLElement>(".mp-tname");
    let modelNeed = 0;
    if (trigger && name) {
      const whole = name.scrollWidth > name.clientWidth + 0.5 ? name.scrollWidth : width(name);
      modelNeed = width(trigger) - width(name) + Math.min(whole, NAME_KEPT_EM * parseFloat(getComputedStyle(name).fontSize));
    }
    const shown = [...bar.children].filter(child => width(child) > 0);
    const fixed = shown.filter(child => child !== mode && child !== model && !work.includes(child as HTMLElement)).reduce((sum, child) => sum + width(child), 0);
    const gaps = (shown.length - 1) * (parseFloat(getComputedStyle(bar).columnGap) || 0);
    const fits = permissionWordFits({ room: bar.clientWidth, fixed, gaps, modeWide, modelNeed, shown: !hidden });
    if (fits === hidden) mode.toggleAttribute("data-word-hidden", !fits);
    for (const button of work) button.toggleAttribute("data-word-hidden", !fits);
  };
  const sizes = new ResizeObserver(fit);
  for (const element of [bar, word, model, ...work, ...labels]) sizes.observe(element);
  const changes = new MutationObserver(fit);
  for (const element of [mode, model, ...work]) changes.observe(element, { childList: true, subtree: true, characterData: true, attributes: work.includes(element), attributeFilter: work.includes(element) ? ["hidden"] : undefined });
  return () => { sizes.disconnect(); changes.disconnect(); };
}

export function bindComposerRow(form: HTMLElement): () => void {
  const dispose = fitComposerRow(form.querySelector<HTMLElement>(".cmp-bar")!);
  const engage = (): void => { if (!form.hasAttribute("data-engaged")) form.dataset.engaged = ""; };
  form.addEventListener("pointerdown", engage);
  form.addEventListener("keydown", engage);
  form.addEventListener("focusout", event => { if (!form.contains(event.relatedTarget as Node | null)) delete form.dataset.engaged; });
  return dispose;
}

export function wavBytes(channels: readonly Float32Array[], rate: number): Uint8Array {
  const length = channels[0]?.length ?? 0, bytes = new Uint8Array(44 + length * 2), view = new DataView(bytes.buffer);
  const text = (at: number, value: string): void => { for (let i=0;i<value.length;i++) bytes[at+i]=value.charCodeAt(i); };
  text(0,"RIFF"); view.setUint32(4,bytes.length-8,true); text(8,"WAVEfmt ");view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,rate,true);view.setUint32(28,rate*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);text(36,"data");view.setUint32(40,length*2,true);
  for(let i=0;i<length;i++){const sample=Math.max(-1,Math.min(1,channels.reduce((sum,c)=>sum+c[i],0)/channels.length));view.setInt16(44+i*2,sample*(sample<0?32768:32767),true);}
  return bytes;
}

export function composerFailure(el: HTMLElement, failure: { reason: string | null; retry?(): void } | undefined, dismiss: () => void): void {
  el.querySelector(".composer-failure")?.remove();
  if (!failure) return;
  const failed = document.createElement("div");
  failed.className = "composer-failure";
  if (!failure.reason) failed.setAttribute("role", "alert");
  const { retry, reason } = failure;
  failed.innerHTML = cardHTML({ title: t("cards.yourMessage"), status: "failed", statusText: t("cards.sendFailed"), failure: !retry && reason || undefined });
  el.prepend(failed);
  if (retry) cardFailure(failed.firstElementChild, () => { dismiss(); retry(); }, dismiss, reason);
  else failed.querySelector(".card-close")!.addEventListener("click", dismiss);
}

interface ComposerPages {
  thread: HTMLElement;
  opened(): string | undefined;
  settled(refresh: boolean): void;
}

export function createChatComposer(options: { placeholder(): string; history?(): Promise<readonly string[]>; handOver?(): (speech: string) => void; send(text: string, files: WireAttachment[]): Promise<void>; pages?: ComposerPages; quoteId?(): number | undefined; stopTask?(): Promise<void> }) {
  const el=document.createElement("form");el.className="composer";el.noValidate=true;el.innerHTML=composerHTML();
  const input=mountRichField(el.querySelector<HTMLElement>(".cmp-input")!),send=el.querySelector<HTMLButtonElement>(".cmp-send")!,voice=el.querySelector<HTMLButtonElement>(".cmp-voice")!,picker=el.querySelector<HTMLInputElement>(".cmp-picker")!;
  const learning = bindComposerLearning(input), pageDraft = bindPageComposer(input);
  bindComposerHistory(input, () => options.history?.() ?? Promise.resolve([]), pageDraft);
  const answerPage = () => pageDraft.pageId ?? options.pages?.opened();
  let disposed = false;
  let taskRun=0, discardVoice=false, transcribing=false;
  let speaking: { handed?(speech: string): void } = {};
  let revision=0, taskState: ComposerTaskState = "idle", stoppingTask = false;
  el.addEventListener("click",e=>e.stopPropagation());
  type DraftFile = { id: number; wire: DraftAttachment; readonly pending?: boolean };
  let fileId = 0;
  const identify = (wire: DraftAttachment): DraftFile => ({ wire, id: ++fileId, get pending() { return wire.pending; } });
  const attachments = () => files.map(file => file.wire);
  let files:DraftFile[]=[],drawnFiles:DraftFile[]|null=null,busy=false,recording=false,starting=false,stream:MediaStream|undefined,recorder:MediaRecorder|undefined;
  const reads = composerFiles(el, (wire, failed) => {
    if (failed) files = files.filter(file => file.wire !== wire);
    drawnFiles = null;
    draw();
  });
  const pending = pendingSend(send, () => ({ files, text: input.value, visit: revision, quote: options.quoteId?.(), draftPage: pageDraft.pageId, openPage: options.pages?.opened() }));
  const syncSend = (): void => {
    const disabled = busy || !!answers?.pending || recording || starting || (!input.value.trim() && !files.length);
    if (send.disabled !== disabled) send.disabled = disabled;
    pending.sync();
  };
  const draw=():void=>{if(disposed)return;input.placeholder=options.placeholder();input.setAttribute("aria-label",input.placeholder);syncSend();if(!recording&&!transcribing&&taskState==="idle")patchHTML(voice,ico("mic"));voice.setAttribute("aria-label",t(recording?"rooms.stopVoice":"agent.voice"));voice.setAttribute("aria-pressed",String(recording));voice.disabled=starting||transcribing||(busy&&!transcribing);drawTaskSlot(el,recording||transcribing?"recording":taskState,stoppingTask);voice.disabled ||= starting||transcribing;el.querySelector(".cmp-attach")!.setAttribute("aria-label",t("agent.attach"));drawFiles();};
  const fileChips = new Map<number, HTMLElement>();
  const releaseChip = (id: number, chip: HTMLElement): void => {
    if (chip.dataset.preview) URL.revokeObjectURL(chip.dataset.preview);
    chip.remove();
    fileChips.delete(id);
  };
  const drawFiles = (): void => {
    if (drawnFiles === files) return;
    drawnFiles = files;
    reads.watch(attachments());
    const chips = el.querySelector<HTMLElement>(".cmp-file")!;
    chips.hidden = !files.length;
    for (const [id, chip] of fileChips) if (!files.some(file => file.id === id)) releaseChip(id, chip);
    for (const { id, wire, pending } of files) {
      let chip = fileChips.get(id);
      if (!chip) {
        chip = document.createElement("span");
        chip.className = "cmp-chip";
        chip.innerHTML = draftFileHTML({ ...wire, size: wire.size ?? Math.round(wire.data.length * 0.75) }, `data-file="${id}" aria-label="${esc(t("agent.unattach"))}"`);
        const thumb = chip.querySelector<HTMLImageElement>(".cmp-thumb");
        if (thumb) {
          const preview = filePreview(wire);
          if (preview) { thumb.src = preview; chip.dataset.preview = preview; }
          else if (wire.stored_id) void api.attachmentSource(wire.stored_id).then(url => { if (thumb.isConnected) thumb.src = url; }).catch(() => {});
          else thumb.src = `data:${wire.mime};base64,${wire.data}`;
        }
        fileChips.set(id, chip);
        chips.append(chip);
      }
      if (pending) chip.setAttribute("aria-busy", "true");
      else {
        chip.removeAttribute("aria-busy");
        if (chip.dataset.preview && wire.data) {
          chip.querySelector<HTMLImageElement>(".cmp-thumb")!.src = `data:${wire.mime};base64,${wire.data}`;
          URL.revokeObjectURL(chip.dataset.preview);
          delete chip.dataset.preview;
        }
      }
      chip.querySelector(".chip-x")!.setAttribute("aria-label", t("agent.unattach"));
    }
  };
  const addFiles = (list: readonly File[]): void => {
    const added = reads.add(list, attachments(), file => file);
    if (!added.length) return;
    files = [...files, ...added.map(identify)];
    draw();
  };
  const fit=():void=>{draw();};
  const settleFailure = (): void => { answers?.dismiss(); el.querySelector(".composer-failure")?.remove(); };
  const showFailure = (reason: string | null = null, retry = () => el.requestSubmit()): void => {
    composerFailure(el, { retry, reason }, settleFailure);
  };
  const giveBack = (text: string, back: WireAttachment[], pageId = pageDraft.pageId, failed = true): void => {
    input.value = [input.value, text].filter(Boolean).join("\n\n");
    pageDraft.restore(pageId);
    files = [...files, ...back.map(identify)];
    if (failed) showFailure();
    fit();
  };
  const words = () => ({ text: input.value, pageId: pageDraft.pageId });
  const answers = options.pages && pageAnswers(options.pages.thread, {
    words, answerText: () => wholeLinks(input.value).trim(), changed: fit, settled: options.pages.settled,
    failed: (reason, retry) => composerFailure(el, { reason, retry }, settleFailure),
    clear() {
      void learnComposerCorrections(learning.take(input.value));
      input.value = "";
      input.dispatchEvent(new Event("composer-draft-restored"));
    },
  });
  el.addEventListener("submit", e => {
    e.preventDefault();
    if (disposed || send.disabled || pending.defer(filesReady(attachments()), () => el.requestSubmit())) return;
    settleFailure();
    const text = input.value, snapshot = attachments(), submitted = revision;
    const sourcePage = pageDraft.pageId, page = answerPage();
    if (page && !snapshot.length && !options.quoteId?.() && answers?.send(page, wholeLinks(text).trim())) return;
    const dictation = learning.snapshot(), corrections = learning.take(text);
    input.value = ""; files = [];
    input.dispatchEvent(new Event("composer-draft-restored"));
    if (options.stopTask) taskState = "ack";
    fit();
    void options.send(wholeLinks(text).trim(), snapshot).then(() => {
      void learnComposerCorrections(corrections);
    }).catch(() => {
      if (submitted !== revision) return;
      if (!learning.snapshot()) learning.restore(dictation);
      giveBack(text, snapshot, sourcePage);
    }).finally(() => { if (submitted === revision) { fit(); input.focus(); } });
  });
  input.addEventListener("input", syncSend);
  input.addEventListener("keydown",e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229){e.preventDefault();el.requestSubmit();}});
  el.querySelector<HTMLElement>(".cmp-attach")!.addEventListener("click",()=>{picker.value="";picker.click();});
  const stopMode = bindActionMode(el.querySelector<HTMLElement>(".cmp-mode")!), stopRow = bindComposerRow(el);
  const chips = el.querySelector<HTMLElement>(".cmp-file")!;
  const removeFile = (id: number): void => {
    const removed = files.find(file => file.id === id);
    if (removed) cancelFile(removed.wire);
    files = files.filter(file => file.id !== id);
    draw();
  };
  chips.addEventListener("click", event => {
    const target = event.target as Element;
    const picture = target.closest<HTMLElement>(".cmp-pic");
    if (picture) {
      const src = picture.querySelector("img")?.getAttribute("src");
      if (src) openMediaLightbox(picture, src);
      return;
    }
    const button = target.closest<HTMLElement>("[data-file]");
    if (button) removeFile(Number(button.dataset.file));
  });
  chips.addEventListener("contextmenu", event => {
    const chip = (event.target as Element).closest<HTMLElement>(".cmp-chip");
    const id = Number(chip?.querySelector<HTMLElement>("[data-file]")?.dataset.file);
    const file = files.find(item => item.id === id);
    if (!chip || !file) return;
    event.preventDefault();
    openWaitingFileMenu(chip, { x: event.clientX, y: event.clientY }, { ...file.wire, pending: file.pending }, () => removeFile(id));
  });
  picker.addEventListener("change",()=>addFiles([...picker.files??[]]));bindFilePaste(input,addFiles,fit,()=>files.map(file=>file.wire.name));
  const release=():void=>{stream?.getTracks().forEach(track=>track.stop());stream=undefined;recording=false;draw();};
  const stop=():void=>{if(recorder?.state==="recording")recorder.stop();};
  const cancelVoice=():void=>{if(!starting&&!recording&&!transcribing)return;taskRun++;discardVoice=true;starting=false;transcribing=false;busy=false;stop();release();};
  const leaveVoice = (): void => {
    if (!transcribing || !options.handOver) { cancelVoice(); return; }
    taskRun++; busy = transcribing = false;
    speaking.handed = options.handOver();
    draw();
  };
  const say = (text: string): void => {
    appendSpeech(input, text);
    learning.seed(input.value, text);
  };
  voice.addEventListener("click",()=>{
    if(transcribing)return;
    if(taskState!=="idle"){if(stoppingTask)return;stoppingTask=true;draw();void options.stopTask?.().catch(error=>toaster.info(describeError(error),el)).finally(()=>{stoppingTask=false;draw();});return;}
    if(recording){stop();return;}if(starting)return;
    starting=true;const run=++taskRun, destinationRevision=revision;
    draw();void(async()=>{
      const acquired=await navigator.mediaDevices.getUserMedia({audio:true});
      if(run!==taskRun||destinationRevision!==revision){acquired.getTracks().forEach(track=>track.stop());return;}
      stream=acquired;
      const chunks:Blob[]=[];recorder=new MediaRecorder(stream);
      recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
      recorder.onerror=()=>{if(run!==taskRun)return;discardVoice=true;stop();release();toaster.info(t("rooms.voiceFailed"),el);};
      recorder.onstop=()=>{
        if(run!==taskRun)return;
        release();if(discardVoice){discardVoice=false;return;}
        let handedOff=false;
        const speech: typeof speaking = speaking = {}, cancelled = (): boolean => run !== taskRun && !speech.handed;
        busy=true;transcribing=true;draw();
        void(async()=>{
          const audio=new AudioContext();
          try{
            const decoded=await audio.decodeAudioData(await new Blob(chunks).arrayBuffer());
            if(cancelled())return;
            const data=wavBytes(Array.from({length:decoded.numberOfChannels},(_,i)=>decoded.getChannelData(i)),decoded.sampleRate);
            const result=await api.roomTranscribe(base64Of(data),getLocale());
            if(cancelled())return;
            if(speech.handed){speech.handed(result.text.trim());if(!result.text.trim())toaster.info(t("chat.voiceEmpty"),el);return;}
            if(result.text.trim()){say(result.text);fit();}
            busy=false;transcribing=false;draw();
            if(result.text.trim()){handedOff=true;if(!pageDraft.pageId)el.requestSubmit();}else toaster.info(t("chat.voiceEmpty"),el);
          }finally{await audio.close();}
        })().catch(error=>{if(cancelled())return;speech.handed?.("");toaster.info(t("chat.voiceFailed",{p0:describeError(error)}),el);}).finally(()=>{if(run===taskRun){if(!handedOff)busy=false;transcribing=false;draw();}});
      };
      discardVoice=false;recorder.start(1000);recording=true;
    })().catch(error=>{if(run!==taskRun)return;release();toaster.info(error instanceof DOMException && error.name==="NotAllowedError" ? t("chat.microphoneDenied") : describeError(error),el);}).finally(()=>{if(run===taskRun)starting=false;draw();});
  });
  const stopCancel = cancelGesture().register(() => !pending.busy && (starting || recording || transcribing || taskState !== "idle") ? { key: `composer:${revision}:${taskRun}:${recording}:${transcribing}`, immediate: starting || recording || transcribing, button: voice, hint: t("common.cancelAgain"), cancel: () => { if(starting||recording||transcribing)cancelVoice();else voice.click(); } } : null);
  const stopLocale = onLocaleChange(() => { drawnFiles = null; draw(); });
  draw();
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    pending.cancel();
    leaveVoice(); answers?.restore(); revision++;
    reads.watch([]);
    for (const [id, chip] of fileChips) releaseChip(id, chip);
    stopCancel(); stopLocale(); stopRow(); stopMode(); pageDraft.dispose();
    richFieldOf(input)?.destroy();
  };
  function snapshot() {
    return {
      text: input.value, files: attachments(),
      ...(pageDraft.pageId ? { pageId: pageDraft.pageId } : {}),
      ...(answers?.sent ? { answer: answers.sent } : {}),
      ...(el.querySelector(".composer-failure") ? { failed: true } : {}),
    };
  }
  function setDraft(text: string, draftFiles: WireAttachment[] = [], pageId?: string, failed = false, answer?: SentAnswer): void {
    leaveVoice();
    learning.clear();
    revision++;
    settleFailure();
    input.dispatchEvent(new Event("composer-draft-restored"));
    input.value = text;
    pageDraft.restore(pageId);
    files = draftFiles.map(identify);
    answers?.restore(answer);
    if (failed && !answer) showFailure();
    fit();
    input.setSelectionRange(text.length, text.length);
  }
  return {
    el, input, draw, dispose, addFiles, giveBack, placePageText: pageDraft.place, snapshot, setDraft, say,
    get visit() { return revision; },
    setTaskState(state: ComposerTaskState) {
      if (taskState === "idle" && state !== "idle") cancelVoice();
      taskState = state;
      draw();
    },
    stopVoice: leaveVoice, pageChanged: pending.sync,
    leave() {
      leaveVoice(); answers?.restore(); pending.cancel(); reads.watch([]);
      files = [];
      drawFiles();
    },
  };
}
