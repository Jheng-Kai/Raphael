import { keepView } from "./repaint";
import { connectorsSetKey, connectorsStatus, core } from "./api";
import { composioKeyProblem } from "./connections";
import { t } from "./i18n";
import type { MessageKey } from "./i18n/zh-TW";
import { actionRow, backButton, btn, dotted, esc, fieldHTML, ico, iconButton, note, openMenu, pageBar, st, tabs } from "./ui";
import { libraryLabelHTML } from "./skill-library";
import { confirmDelete, openDialog } from "./member-dialogs";
import { bindNavLayer } from "./nav-layers";
import "./automations.css";
import "./skill-library.css";
import "./vault.css";

export type EntryKind = "login" | "contact" | "card" | "key";
export interface VaultEntry { id: string; kind: EntryKind; label: string; hint: string; origin: string; system?: "composio" }
interface Preview { token: string; entries: { id: number; label: string; origin: string }[]; rejected: number }
export interface VaultView {
  entries: VaultEntry[]; filter: string; loaded: boolean; loadFailed?: boolean; error: string; busy: boolean; working?: "save" | "confirm" | "remove" | "import";
  editing: VaultEntry | null; kind: EntryKind | null; preview: (Preview & { selected: Set<number> }) | null;
  composioApps?: boolean;
  values?: Record<string, string> | null;
  revealed?: string[];
  draft?: Record<string, string> | null;
}
export const emptyVaultView = (): VaultView => ({ entries: [], filter: "all", loaded: false, error: "", busy: false, editing: null, kind: null, preview: null });
const kinds = ["login", "contact", "card"] as const;
const KIND_ICONS = { login: "globe", contact: "person", card: "wallet", key: "lock" } as const;
const privateFields = { login: ["username", "password"], contact: ["name", "address", "phone", "email"], card: ["name", "number", "expiry", "cvc"], key: ["value"] } as const;
const COMPOSIO = "composio";
const composioEntry = (): VaultEntry => ({ id: COMPOSIO, kind: "key", label: "Composio", hint: t("vault.composioHint"), origin: "", system: "composio" });
const words = {
  title: "vault.title", about: "vault.about", all: "vault.all", login: "vault.login", contact: "vault.contact", card: "vault.card", key: "vault.key",
  new: "vault.new", empty: "vault.empty", label: "vault.label", hint: "vault.hint", site: "vault.site",
  username: "vault.username", password: "vault.password",
  name: "vault.name", address: "vault.address", phone: "vault.phone", email: "vault.email", number: "vault.number", expiry: "vault.expiry", cvc: "vault.cvc",
  save: "vault.save", edit: "vault.edit", remove: "vault.remove", cancel: "vault.cancel",
  import: "vault.import", preview: "vault.preview", previewAbout: "vault.previewAbout", error: "vault.error", loadFailed: "vault.loadFailed", cardNotice: "vault.cardNotice", busy: "vault.busy",
  value: "vault.key", show: "vault.showValue", hide: "vault.hideValue", back: "chooser.back",
} as const satisfies Record<string, MessageKey>;
const word = (key: keyof typeof words): string => t(words[key]);
const SPINNER = `<span class="spin" aria-hidden="true"></span>`;
const working = (v: VaultView, name: NonNullable<VaultView["working"]>): { attrs: string; mark: string } =>
  v.working === name ? { attrs: ' aria-busy="true"', mark: SPINNER } : { attrs: "", mark: "" };
const errorHTML = (v: VaultView): string => v.error ? note(st("err", v.error), ' role="alert"') : "";
const saidHTML = (v: VaultView): string => v.busy ? `<p role="status" class="vault-said">${esc(word("busy"))}</p>` : "";
const action = (v: VaultView, name: "import" | "new" | "cancel" | "confirm", kind = ""): string => {
  const busy = name === "import" || name === "confirm" ? working(v, name) : { attrs: "", mark: "" };
  return btn(word(name === "confirm" ? "import" : name) + busy.mark, kind, ` data-vault="${name}" data-k="vault-${name}"${v.busy ? " disabled" : ""}${busy.attrs}`);
};
const pickRow = (lead: string, text: string, on: boolean, attrs: string): string =>
  btn(`${lead}<span class="room-row-name">${text}</span><span class="room-row-mark" data-check aria-hidden="true">${on ? ico("check") : ""}</span>`,
    "room-row", ` data-vault="pick" aria-pressed="${on}"${attrs}`);
const secretHTML = (field: string, label: string, value: string, shown: boolean, disabled: string, invalid = false): string =>
  `<div class="vault-secret"><span class="vault-field-label">${esc(label)}</span><span class="field vault-secret-field">` +
  `<input id="vault-value-${field}" type="${shown ? "text" : "password"}" value="${esc(value)}" aria-label="${esc(label)}" autocomplete="off" spellcheck="false"${invalid ? ' aria-invalid="true"' : ""}${disabled}>` +
  iconButton(shown ? "eyeOff" : "eye", word(shown ? "hide" : "show"), ` data-vault="reveal" data-field="${field}" data-k="vault-reveal-${field}" aria-pressed="${shown}"${disabled}`, "vault-eye") + `</span></div>`;
const labelledHTML = (label: string, value: string, id: string, disabled: boolean): string =>
  `<div class="vault-secret"><span class="vault-field-label">${esc(label)}</span>${fieldHTML("", value, { id, label, disabled })}</div>`;

function pageHTML(v: VaultView): string {
  const editing = v.editing, kind = v.kind!, composio = editing?.system === "composio";
  const draft = v.draft ?? null, values = { ...(v.values ?? {}), ...(draft ?? {}) }, shown = new Set(v.revealed ?? []);
  const title = composio ? "Composio" : editing ? editing.label : `${word("new")} · ${word(kind)}`;
  const disabled = v.busy ? " disabled" : "";
  const removing = working(v, "remove"), saving = working(v, "save");
  const remove = editing ? iconButton("trash", word("remove"), ' data-vault="remove" data-k="vault-remove"' + disabled + removing.attrs, "", { danger: true }).replace("</button>", removing.mark + "</button>") : "";
  const head = pageBar(backButton(word("back"), ' data-vault="cancel" data-k="vault-back"' + disabled),
    `<h1 class="vault-page-name" id="set-title" tabindex="-1">${esc(title)}</h1>`, remove);
  const save = actionRow({ cls: "vault-actions cs-dlg-act", primary: { label: esc(word("save")) + saving.mark, attrs: ' data-vault="save" data-k="vault-save"' + disabled + saving.attrs } });
  const status = saidHTML(v);
  if (editing && v.values === null) return `<section class="vault vault-page" data-trap aria-labelledby="set-title">${head}${status}${v.error ? `<div class="vault-unread">${errorHTML(v)}</div>` : `<p class="dim">${esc(word("busy"))}</p>`}</section>`;
  const body = composio
    ? `<p class="dim">${esc(t("missing.composioGuide"))}</p>` +
      (v.composioApps ? `<p class="dim" data-k="vault-composio-note">${esc(t("conn.keyReplaceNote"))}</p>` : "") +
      secretHTML("value", t("plugins.keyPrompt"), values.value ?? "", shown.has("value"), disabled, !!v.error)
    : labelledHTML(word("label"), draft?.label ?? editing?.label ?? "", "vault-label", v.busy) + labelledHTML(word("hint"), draft?.hint ?? editing?.hint ?? "", "vault-hint", v.busy) +
      (kind === "login" ? (editing ? (editing.origin ? `<div class="vault-secret"><span class="vault-field-label">${esc(word("site"))}</span><p class="vault-site">${esc(editing.origin)}</p></div>` : "")
        : labelledHTML(word("site"), draft?.origin ?? "", "vault-origin", v.busy)) : "") +
      (editing || kind !== "key" ? privateFields[kind].map(field => secretHTML(field, word(field), values[field] ?? "", shown.has(field), disabled)).join("") : "") +
      (kind === "card" ? `<p class="dim">${esc(word("cardNotice"))}</p>` : "");
  return `<section class="vault vault-page" data-trap aria-labelledby="set-title"${composio ? ' data-vault-system="composio"' : ""}>${head}${status}<div class="vault-form">${body}${errorHTML(v)}${save}</div></section>`;
}

const rowHTML = (e: VaultEntry, disabled: string): string =>
  `<div class="row row-open skl-entry skl-pack vault-row" data-vault-row="${esc(e.id)}">` +
  `<button type="button" class="btn skl-open" data-vault="edit" data-id="${esc(e.id)}"${disabled}><span class="vault-tile" aria-hidden="true">${ico(KIND_ICONS[e.kind])}</span>${libraryLabelHTML(e.label, dotted([e.origin, e.hint].filter(Boolean).join(" · ")))}<span class="chev" aria-hidden="true">${ico("right")}</span></button></div>`;

const lastRead = new Map<string, number>();
const countOf = (entries: VaultEntry[], id: string): number => entries.filter(entry => id === "all" || entry.kind === id).length;

export function vaultHTML(v: VaultView): string {
  if (v.kind) return pageHTML(v);
  const disabled = v.busy ? " disabled" : "";
  const rows = v.entries.filter(e => v.filter === "all" || e.kind === v.filter).map(entry => rowHTML(entry, disabled)).join("");
  const filters: ("all" | EntryKind)[] = ["all", ...kinds, ...(v.entries.some(e => e.kind === "key") ? ["key" as const] : [])];
  const preview = v.preview ? `<div class="vault-editor" data-trap><h3>${esc(word("preview"))}</h3><p class="dim">${esc(word("previewAbout"))}</p>` +
    `<p>${esc(t("vault.rejected", { count: v.preview.rejected }))}</p><div class="vault-preview" role="group" aria-label="${esc(word("preview"))}">` + v.preview.entries.map(row =>
      pickRow("", `<strong>${esc(row.label)}</strong><small>${esc(row.origin)}</small>`, v.preview!.selected.has(row.id), ` data-vault-import="${row.id}" data-k="vault-import-${row.id}"${disabled}`)).join("") +
    `</div><div class="vault-actions">${action(v, "cancel")}${action(v, "confirm", "pri")}</div></div>` : "";
  const failed = v.loadFailed ? `<div class="empty-card vault-failed" role="alert"><span>${esc(word("loadFailed"))}</span>${btn(esc(t("members.profile.retry")), "sm", ' data-vault="retry" data-k="vault-retry"' + disabled)}</div>` : "";
  return `<section class="vault" aria-label="${esc(word("title"))}"><div class="vault-heading"><div class="vault-words"><h2>${esc(word("title"))}</h2><p class="dim">${esc(word("about"))}</p></div>` +
    `<div class="vault-actions">${action(v, "import")}${action(v, "new")}</div></div><input type="file" id="vault-file" accept=".csv,text/csv" hidden${disabled}>` +
    errorHTML(v) + saidHTML(v) + preview +
    (v.loaded || !v.loadFailed ? tabs(filters.map(id => ({ id, label: word(id), count: v.loaded ? countOf(v.entries, id) : "\u2007".repeat(String(lastRead.get(id) ?? 0).length), attrs: ` data-vault="filter" data-kind="${id}" data-k="vault-filter-${id}"${disabled}` })), v.filter, { kind: "filter", label: word("title"), plain: true }) : "") +
    (failed ? `<div class="vault-list">${failed}</div>` : "") +
    (failed && !rows ? "" : `<div class="vault-list${rows ? " slist skl" : ""}">${rows || `<p class="empty-card">${esc(v.loaded ? word("empty") : word("busy"))}</p>`}</div>`) + `</section>`;
}

export function createVault(root: HTMLElement, redraw: () => void, onComposioChanged: () => void = () => {}) {
  const state = emptyVaultView();
  let epoch = 0;
  let revealRequest = 0;
  const load = async (): Promise<void> => {
    const request = ++epoch;
    if (state.loadFailed) { state.loadFailed = false; redraw(); }
    try {
      const [result, composio] = await Promise.all([core<{ entries: VaultEntry[] }>("vault.list"), connectorsStatus().catch(() => null)]);
      if (request !== epoch) return;
      state.entries = composio?.composio_configured ? [composioEntry(), ...result.entries] : result.entries;
      if (state.filter === "key" && !state.entries.some(entry => entry.kind === "key")) state.filter = "all";
      state.composioApps = !!composio?.connectors.some(c => c.kind === "composio");
      state.loaded = true;
      for (const id of ["all", "login", "contact", "card", "key"]) lastRead.set(id, countOf(state.entries, id));
    } catch { if (request === epoch) state.loadFailed = true; }
    if (request === epoch) redraw();
  };
  const retry = async (button: HTMLElement): Promise<void> => {
    const held = button === document.activeElement;
    await load();
    if (held && document.activeElement === document.body) root.querySelector<HTMLElement>(`[data-vault="${state.loadFailed ? "retry" : "import"}"]`)?.focus({ preventScroll: true });
  };
  const close = (): void => {
    revealRequest++;
    root.querySelectorAll<HTMLInputElement>("[id^='vault-value-']").forEach(input => { input.value = ""; });
    if (state.preview) void core("vault.cancel", { token: state.preview.token }).catch(() => {});
    state.preview = null; state.kind = null; state.editing = null; state.error = "";
    state.values = undefined; state.revealed = []; state.draft = null;
  };
  const typed = (id: string): string => root.querySelector<HTMLInputElement>(`#vault-${id}`)?.value ?? "";
  const fieldsOf = (): readonly string[] => !state.kind ? [] : state.editing?.system ? ["value"] : privateFields[state.kind];
  const current = (): Record<string, string> => Object.fromEntries(fieldsOf().map(field => [field, typed(`value-${field}`)]));
  const keepTyped = (): void => {
    if (!state.kind || state.values === null || !root.querySelector(".vault-form")) return;
    state.draft = { ...current(), ...(state.editing?.system ? {} : { label: typed("label"), hint: typed("hint"), origin: typed("origin") }) };
  };
  const dirty = (): boolean => {
    if (!state.kind || state.values === null || !root.querySelector(".vault-form")) return false;
    const entry = state.editing, before = state.values ?? {}, now = current();
    if (fieldsOf().some(field => (now[field] ?? "") !== (before[field] ?? ""))) return true;
    if (entry?.system) return false;
    return typed("label") !== (entry?.label ?? "") || typed("hint") !== (entry?.hint ?? "") || (!entry && typed("origin") !== "");
  };
  const run = async (working: NonNullable<VaultView["working"]>, operation: () => Promise<unknown>, problem = (_error: unknown) => word("error")): Promise<boolean> => {
    const active = document.activeElement;
    const restore = active?.closest(".vault") && root.contains(active) ? keepView(root, ["data-k", "id"], [".vault-preview"]) : null;
    const entry = state.editing?.id;
    const fallback = state.kind ? '[data-vault="new"]' : '[data-vault="import"]';
    state.busy = true; state.working = working; state.error = "";
    redraw();
    let done = false;
    try { await operation(); done = true; }
    catch (error) { state.error = problem(error); }
    finally { state.busy = false; state.working = undefined; redraw(); }
    if (restore && document.activeElement === document.body && !restore()) {
      const row = entry && root.querySelector<HTMLElement>(`[data-vault="edit"][data-id="${CSS.escape(entry)}"]`);
      (row || root.querySelector<HTMLElement>(fallback))?.focus({ preventScroll: true });
    }
    return done;
  };
  const open = async (id: string): Promise<void> => {
    close();
    const entry = state.entries.find(e => e.id === id);
    if (!entry) return;
    state.editing = entry; state.kind = entry.kind; state.values = null;
    const request = revealRequest;
    redraw();
    try {
      const values = entry.system === "composio"
        ? { value: (await core<{ key: string }>("connectors.reveal_key")).key ?? "" }
        : (await core<{ values: Record<string, string> }>("vault.reveal", { id })).values;
      if (request !== revealRequest) return;
      state.values = values;
    } catch {
      if (request !== revealRequest) return;
      state.error = word("loadFailed");
    }
    redraw();
    root.querySelector<HTMLElement>(entry.system ? "#vault-value-value" : "#vault-label")?.focus();
  };
  const saveComposio = async (): Promise<boolean> => {
    const key = typed("value-value").trim();
    keepTyped();
    if (!key) { root.querySelector<HTMLInputElement>("#vault-value-value")?.focus(); return false; }
    if (key === (state.values?.value ?? "")) { close(); redraw(); return true; }
    return run("save", async () => {
      await connectorsSetKey(key);
      close(); onComposioChanged(); await load();
    }, error => composioKeyProblem(error instanceof Error ? error.message : ""));
  };
  const save = async (): Promise<boolean> => {
    if (!state.kind) return false;
    if (state.editing?.system === "composio") return saveComposio();
    const kind = state.kind, before = state.values ?? {}, values = current();
    keepTyped();
    const changed = privateFields[kind].some(field => (values[field] ?? "") !== (before[field] ?? ""));
    const params = { kind, label: typed("label"), hint: typed("hint"), origin: typed("origin"),
      ...(state.editing ? { id: state.editing.id, ...(changed ? { values, exact: true } : {}) } : kind === "key" ? {} : { values }) };
    return run("save", async () => { await core(state.editing ? "vault.update" : "vault.add", params); close(); await load(); });
  };
  let asking = false;
  const leave = (then: () => void = () => {}): void => {
    if (state.busy) return;
    if (!dirty()) { close(); redraw(); then(); return; }
    if (asking) return;
    asking = true;
    openDialog({
      title: t("vault.unsavedTitle"), body: `<p>${esc(t("vault.unsavedHint"))}</p>`, describedByBody: true, cls: "mb-confirm vault-unsaved",
      actions: { secondary: btn(esc(t("vault.discard")), "", ' data-dlg="discard"'), primary: { label: esc(word("save")), attrs: ' data-dlg="save"' } },
      onClose: () => { asking = false; },
      onAct(act, _target, dialog) {
        dialog.close();
        if (act === "discard") { close(); redraw(); then(); }
        else if (act === "save") void save().then(saved => { if (saved) then(); });
      },
    });
  };
  const remove = (): void => {
    const entry = state.editing;
    if (!entry) return;
    keepTyped();
    const composio = entry.system === "composio";
    void confirmDelete(entry.label, { words: { title: t("vault.removeTitle", { p0: entry.label }), hint: t(composio ? "vault.composioRemoveHint" : "vault.removeHint"), action: word("remove") } }).then(yes => {
      if (!yes || state.editing !== entry) return;
      if (composio) void run("remove", async () => { await connectorsSetKey(""); close(); onComposioChanged(); await load(); });
      else void run("remove", async () => { await core("vault.remove", { id: entry.id }); close(); await load(); });
    });
  };
  root.addEventListener("click", event => {
    const target = (event.target as Element).closest<HTMLElement>("[data-vault]");
    if (!target || state.busy) return;
    const name = target.dataset.vault;
    if (name === "retry") void retry(target);
    else if (name === "pick" && state.preview) {
      const id = Number(target.dataset.vaultImport), selected = state.preview.selected;
      const on = !selected.has(id);
      if (on) selected.add(id); else selected.delete(id);
      target.setAttribute("aria-pressed", String(on));
      target.querySelector("[data-check]")!.innerHTML = on ? ico("check") : "";
    } else if (name === "reveal") {
      const field = target.dataset.field!, input = root.querySelector<HTMLInputElement>(`#vault-value-${field}`);
      const shown = target.getAttribute("aria-pressed") !== "true";
      if (input) input.type = shown ? "text" : "password";
      target.setAttribute("aria-pressed", String(shown));
      target.setAttribute("aria-label", word(shown ? "hide" : "show")); target.setAttribute("title", word(shown ? "hide" : "show"));
      target.innerHTML = ico(shown ? "eyeOff" : "eye");
      state.revealed = shown ? [...new Set([...(state.revealed ?? []), field])] : (state.revealed ?? []).filter(f => f !== field);
    } else if (name === "filter") { state.filter = target.dataset.kind!; redraw(); }
    else if (name === "new") openMenu(target, kinds.map(value => ({ value, label: word(value) })), "", value => {
      close(); state.kind = value as EntryKind; state.values = {}; redraw(); root.querySelector<HTMLInputElement>("#vault-label")?.focus();
    });
    else if (name === "cancel") leave();
    else if (name === "edit") void open(target.dataset.id!);
    else if (name === "remove") remove();
    else if (name === "import") root.querySelector<HTMLInputElement>("#vault-file")?.click();
    else if (name === "save") void save();
    else if (name === "confirm" && state.preview) {
      const { token, entries, selected } = state.preview;
      const params = { token, ids: entries.map(row => row.id).filter(id => selected.has(id)) };
      void run("confirm", async () => { const result = await core<{ saved: number; remaining: number }>("vault.import", params); close(); if (result.remaining) state.error = t("vault.partial", { count: result.saved }); await load(); });
    }
  });
  root.addEventListener("change", event => {
    const input = event.target as HTMLInputElement;
    if (state.busy || input.id !== "vault-file" || !input.files?.[0]) return;
    const file = input.files[0];
    const request = epoch;
    input.value = "";
    close();
    void run("import", async () => {
      if (file.size > 2_000_000) throw new Error("csv_too_large");
      const preview = await core<Preview>("vault.preview", { csv: await file.text() });
      if (request === epoch) state.preview = { ...preview, selected: new Set(preview.entries.map(row => row.id)) };
      else await core("vault.cancel", { token: preview.token });
    });
  });
  return {
    view: (): VaultView => state, load, reset: (): void => { epoch++; close(); },
    dirty,
    keep: keepTyped,
    leave,
    painted(): void {
      const page = root.querySelector<HTMLElement>(".vault-page");
      if (page) bindNavLayer(page, () => leave(), { step: direction => {
        if (direction !== "back") return false;
        if (state.busy) return true;
        if (!dirty()) return false;
        leave();
        return true;
      } });
    },
    paged: (): boolean => state.kind !== null,
    editComposio: async (): Promise<void> => { await load(); if (state.entries.some(e => e.id === COMPOSIO)) await open(COMPOSIO); },
  };
}
