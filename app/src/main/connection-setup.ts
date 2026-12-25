import "./connection-setup.css";
import { cardAttempt, cardDisclosureHTML, cardFailure, cardFailureReason, holdCard } from "./card";
import * as api from "./api";
import { getLocale, t } from "./i18n";
import { loadingHTML } from "./loading";
import { type Dialog, openDialog } from "./member-dialogs";
import type { ToolkitPlan } from "./plugins-data";
import type { AppNeeds, ConnectGuide } from "./types";
import { btn, copyButton, copyLabel, esc, ico, revealButton, setFieldDisabled, st, toaster } from "./ui";

export interface SetupTarget {
  slug: string;
  name: string;
  needs: Exclude<AppNeeds, "sign_in">;
}

export interface SetupHooks {
  connect(fields: Record<string, string>): Promise<{ connected: boolean; error?: string }>;
  composioKey?(): void;
}

export function carryInlineSetup(before: Element, after: Element): () => void {
  const pairs = [...before.querySelectorAll<HTMLElement>("[data-inline-setup]")].flatMap(old => {
    const fresh = [...after.querySelectorAll<HTMLElement>("[data-inline-setup]")].find(slot => slot.dataset.inlineSetup === old.dataset.inlineSetup &&
      slot.dataset.toolkit === old.dataset.toolkit && slot.dataset.needs === old.dataset.needs && slot.dataset.guide === old.dataset.guide);
    return fresh && old.querySelector("[data-setup-field]") ? [{old, fresh}] : [];
  });
  return () => { for (const {old, fresh} of pairs) {
    const parent = fresh.parentElement!;
    if (parent.moveBefore && old.isConnected) parent.moveBefore(old, fresh); else parent.insertBefore(old, fresh);
    fresh.remove();
    const trigger = parent.querySelector<HTMLElement>('[data-act="card-setup"]'); if (trigger) trigger.hidden = true;
  } };
}

export function mountInlineConnectionSetup(thread: HTMLElement,
  connect: (id: string, fields: Record<string, string>) => Promise<{ connected: boolean; error?: string }>): { disconnect(): void } {
  const loaded = new WeakSet<Element>();
  const plans = new WeakMap<Element, ToolkitPlan>();
  let active = true;
  const act = (button: HTMLElement, action: () => Promise<unknown>): void => {
    const failed = cardAttempt(thread, button);
    void Promise.resolve(action()).catch(error => failed(cardFailureReason(error)));
  };
  const serverPlan = (slot: HTMLElement): ToolkitPlan | null => {
    if (slot.dataset.needs !== "own_server" && slot.dataset.needs !== "own_google") return null;
    let fields: ToolkitPlan["fields"] = [];
    try {
      const given = JSON.parse(slot.dataset.serverFields ?? "[]") as Partial<ToolkitPlan["fields"][number]>[];
      fields = given.filter(field => typeof field.name === "string" && typeof field.label === "string")
        .map(field => ({ name: field.name!, label: field.label!, description: field.description ?? "", required: field.required !== false, secret: !!field.secret, default: null }));
    } catch { }
    return { slug: slot.dataset.toolkit ?? "", name: slot.dataset.name ?? "", needs: "key", scheme: "own_server", fields, redirect_url: null, guide_url: null, app_url: null };
  };
  const load = async (slot: HTMLElement): Promise<void> => {
    if (loaded.has(slot)) return;
    loaded.add(slot);
    try {
      const server = serverPlan(slot);
      const plan = server ?? await api.connectorsToolkit(slot.dataset.toolkit ?? "");
      if (!active || !slot.isConnected) return;
      plans.set(slot, plan);
      if (slot.dataset.needs === "own_google") return;
      if (server) {
        inlineForm(slot, plan);
        slot.innerHTML = fieldsHTML(plan, oneField(plan)) + `<div class="card-actions">${btn(esc(t("card.keySave")), "sm pri", " data-inline-submit")}</div>` +
          cardDisclosureHTML(`setup-${slot.dataset.inlineSetup}`, whereHTML(plan, guideOf(slot), true), t("setup.where"), t("setup.where"));
        const old = slot.closest("[data-connector]")?.querySelector<HTMLElement>('[data-act="card-setup"]');
        if (old) old.hidden = true;
        return;
      }
      inlineForm(slot, plan);
      slot.innerHTML = fieldsHTML(plan, oneField(plan)) + `<div class="card-actions">${btn(esc(t("card.keySave")), "sm pri", " data-inline-submit")}</div>` +
        `<p class="card-shield">${ico("lock")}<span>${esc(t(plan.needs === "own_app" ? "setup.keepApp" : "setup.keepKey"))}</span></p>` +
        cardDisclosureHTML(`setup-${slot.dataset.inlineSetup}`, whereHTML(plan, guideOf(slot), true) + redirectHTML(plan), t("setup.where"), t("setup.where"));
      const old = slot.closest("[data-connector]")?.querySelector<HTMLElement>('[data-act="card-setup"]');
      if (old) old.hidden = true;
    } catch (error) {
      if (active && slot.isConnected) cardFailure(slot.closest(".conversation-card"), () => { loaded.delete(slot); void load(slot); }, undefined, cardFailureReason(error));
    }
  };
  const guide = async (slot: HTMLElement): Promise<void> => {
    if (loaded.has(slot)) return;
    loaded.add(slot);
    const name = slot.dataset.secretGuide ?? "";
    try {
      const direct = /^https:\/\//.test(name) ? name : undefined;
      const plan = direct ? undefined : await api.connectorsToolkit(name.toLowerCase().replace(/[^a-z0-9_-]/g, ""));
      if (!active || !slot.isConnected) return;
      const url = direct ?? plan?.guide_url;
      if (url && /^https:\/\//.test(url)) {
        slot.innerHTML = btn(`${ico("external")}${esc(t("setup.guideOpen", { p0: plan?.name ?? name }))}`, "sm", " data-secret-guide-open");
        const button = slot.querySelector("button")!;
        button.addEventListener("click", () => act(button, () => api.openExternalUrl(url)));
      }
    } catch { }
  };
  const scan = (): void => {
    for (const slot of thread.querySelectorAll<HTMLElement>("[data-inline-setup]")) void load(slot);
    for (const slot of thread.querySelectorAll<HTMLElement>("[data-secret-guide]")) void guide(slot);
  };
  const clicked = (event: Event): void => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-inline-submit],[data-dlg]");
    const slot = button?.closest<HTMLElement>("[data-inline-setup]");
    const plan = slot && plans.get(slot);
    if (!button || !slot || !plan || button.disabled) return;
    if (!button.hasAttribute("data-inline-submit")) {
      const url = button.dataset.dlg === "guide" ? plan.guide_url : button.dataset.dlg === "source" ? guideOf(slot)?.source : null;
      if (url && /^https:\/\//.test(url)) act(button, () => api.openExternalUrl(url));
      const text = button.dataset.dlg === "copy" ? button.dataset.copy ?? plan.redirect_url : null;
      if (text) act(button, () => copyButton(button, text));
      return;
    }
    const inputs = [...slot.querySelectorAll<HTMLInputElement>("[data-setup-field]")];
    const missing = inputs.find(input => plan.fields.find(field => field.name === input.dataset.setupField)?.required && !input.value.trim());
    if (missing) { missing.focus(); return; }
    const report = cardAttempt(thread, button), answered = holdCard(thread, button);
    const values = Object.fromEntries(inputs.map(input => [input.dataset.setupField!, input.value]));
    inputs.forEach(input => setFieldDisabled(input, true));
    button.disabled = true;
    const failed = (message?: string): void => {
      inputs.forEach(input => setFieldDisabled(input, false)); button.disabled = false;
      answered();
      report(message);
    };
    void connect(slot.dataset.inlineSetup!, values).then(result => {
      if (result.connected) answered();
      else failed(failureText(plan.name, result.error ?? ""));
    }, error => failed(cardFailureReason(error)));
  };
  const entered = (event: KeyboardEvent): void => {
    if (event.key !== "Enter" || event.isComposing) return;
    const field = (event.target as Element).closest("[data-setup-field]");
    const submit = field?.closest("[data-inline-setup]")?.querySelector<HTMLButtonElement>("[data-inline-submit]");
    if (!submit) return;
    event.preventDefault();
    submit.click();
  };
  thread.addEventListener("click", clicked);
  thread.addEventListener("keydown", entered);
  const observer = new MutationObserver(scan); observer.observe(thread, { childList: true, subtree: true }); scan();
  return { disconnect() { active = false; observer.disconnect(); thread.removeEventListener("click", clicked); thread.removeEventListener("keydown", entered); } };
}

function failureText(name: string, kind: string): string {
  switch (kind) {
    case "needs_key":
    case "needs_own_app": return t("setup.errMissing");
    case "key_rejected": return t("setup.errKey", { p0: name });
    case "missing_key":
    case "auth": return t("setup.errComposio");
    case "busy": return t("card.busy");
    case "denied": return t("conn.loginFail.denied");
    case "timeout": return t("conn.loginFail.timeout");
    default: return t("plugins.connectFailed");
  }
}

const linkRow = (label: string, act: string): string =>
  `<p class="cn-link">${btn(`${ico("external")}${esc(label)}`, "sm", ` data-dlg="${act}"`)}</p>`;

function guideOf(slot: HTMLElement): ConnectGuide | null {
  try {
    const guide = (JSON.parse(slot.dataset.guide ?? "null") ?? {}) as Partial<ConnectGuide>;
    const steps = Array.isArray(guide.steps) ? guide.steps.filter(step => typeof step === "string" && step.trim()) : [];
    const source = typeof guide.source === "string" && /^https:\/\//.test(guide.source) ? guide.source : "";
    return steps.length && source ? { steps, source } : null;
  } catch { return null; }
}

const hostOf = (url: string): string => { try { return new URL(url).hostname; } catch { return url; } };

function whereHTML(plan: ToolkitPlan, guide: ConnectGuide | null = null, inline = false): string {
  const steps = guide ? `<ol class="cn-steps">${guide.steps.map(step => `<li>${esc(step)}</li>`).join("")}</ol>${linkRow(hostOf(guide.source), "source")}` : "";
  const link = plan.guide_url ? linkRow(t("setup.guideOpen", { p0: plan.name }), "guide") : "";
  return steps || link ? `<section class="cn-where">${inline ? "" : `<h3>${esc(t("setup.where"))}</h3>`}${steps}${link}</section>` : "";
}

const redirectHTML = (plan: ToolkitPlan): string => plan.needs === "own_app" && plan.redirect_url
  ? `<div class="cn-redirect"><span class="cn-label">${esc(t("setup.redirect"))}</span>` +
    `<div class="cn-redirect-row"><input class="field code" readonly spellcheck="false" aria-label="${esc(t("setup.redirect"))}" value="${esc(plan.redirect_url)}" data-setup-redirect>` +
    btn(copyLabel(t("setup.copy"), true), "sm", ' data-dlg="copy"') + `</div></div>` : "";

function fieldsHTML(plan: ToolkitPlan, labelAsPlaceholder = false): string {
  const hints = getLocale().startsWith("en");
  return `<div class="cn-fields">${plan.fields.map((field, index) =>
    `<label class="cn-field"><span class="cn-label">${esc(field.label)}${field.required ? "" : ` <i>(${esc(t("setup.optional"))})</i>`}</span>` +
    (hints && field.description ? `<span class="cn-hint" title="${esc(field.description)}">${esc(field.description)}</span>` : "") +
    (field.secret ? `<span class="field">` : "") +
    `<input${field.secret ? "" : ' class="field"'} type="${field.secret ? "password" : "text"}" data-setup-field="${esc(field.name)}"` +
    `${field.default || labelAsPlaceholder ? ` placeholder="${esc(field.default || field.label)}"` : ""} autocomplete="${field.secret ? "new-password" : "off"}"` +
    ` spellcheck="false" autocapitalize="off"${index === 0 ? " data-setup-first" : ""}>${field.secret ? `${revealButton()}</span>` : ""}</label>`).join("")}</div>`;
}

const oneField = (plan: ToolkitPlan): boolean => plan.fields.length === 1;

function inlineForm(slot: HTMLElement, plan: ToolkitPlan): void {
  slot.classList.add("inline-connection-setup");
  slot.classList.toggle("is-row", oneField(plan));
}

function formHTML(plan: ToolkitPlan): string {
  const own = plan.needs === "own_app";
  return `<div class="cn-setup">` +
    `<p class="cn-lead">${esc(t(own ? "setup.leadOwnApp" : "setup.leadKey", { p0: plan.name }))}</p>` +
    whereHTML(plan) + redirectHTML(plan) + fieldsHTML(plan) +
    `<p class="cn-keep">${ico("lock")}<span>${esc(t(own ? "setup.keepApp" : "setup.keepKey"))}</span></p>` +
    `<div data-setup-status aria-live="polite"></div></div>`;
}

export function openConnectionSetup(target: SetupTarget, hooks: SetupHooks): Promise<boolean> {
  return new Promise((resolve) => {
    let plan: ToolkitPlan | null = null;
    let busy = false;
    let done = false;
    const status = (dialog: Dialog): HTMLElement | null => dialog.el.querySelector<HTMLElement>("[data-setup-status]");
    const add = (dialog: Dialog): HTMLButtonElement | null => dialog.el.querySelector<HTMLButtonElement>('[data-dlg="add"]');
    const say = (dialog: Dialog, html: string): void => {
      const slot = status(dialog);
      if (slot) slot.innerHTML = html;
    };
    const note = (kind: "err" | "idle", text: string, action = ""): string => `<div class="note" role="${kind === "err" ? "alert" : "status"}">${st(kind, text)}${action}</div>`;

    const load = async (dialog: Dialog): Promise<void> => {
      const body = dialog.el.querySelector<HTMLElement>(".mb-dlg-body")!;
      body.innerHTML = loadingHTML(t("setup.loading", { p0: target.name }));
      if (add(dialog)) add(dialog)!.disabled = true;
      try {
        plan = await api.connectorsToolkit(target.slug);
      } catch {
        plan = null;
        if (dialog.el.isConnected) body.innerHTML = `<div class="cn-setup"><div class="note" role="alert">${st("err", t("setup.loadFailed", { p0: target.name }))}` +
          `${btn(esc(t("plugins.retry")), "sm", ' data-dlg="retry"')}</div></div>`;
        return;
      }
      if (!dialog.el.isConnected) return;
      body.innerHTML = formHTML(plan);
      if (add(dialog)) add(dialog)!.disabled = false;
      body.querySelector<HTMLInputElement>("[data-setup-first]")?.focus();
    };

    const submit = async (dialog: Dialog): Promise<void> => {
      if (busy || !plan) return;
      const inputs = [...dialog.el.querySelectorAll<HTMLInputElement>("[data-setup-field]")];
      let values: Record<string, string> | null = Object.fromEntries(inputs.map(input => [input.dataset.setupField ?? "", input.value.trim()]));
      const empty = plan.fields.find(field => field.required && !values![field.name]);
      if (empty) {
        values = null;
        say(dialog, note("err", t("setup.errMissing")));
        inputs.find(input => input.dataset.setupField === empty.name)?.focus();
        return;
      }
      for (const input of inputs) setFieldDisabled(input, true);
      busy = true;
      const own = plan.needs === "own_app";
      if (add(dialog)) { add(dialog)!.disabled = true; add(dialog)!.textContent = t("setup.adding"); }
      say(dialog, note("idle", t(own ? "setup.browser" : "setup.adding")));
      let result: { connected: boolean; error?: string };
      try {
        result = await hooks.connect(values);
      } catch (error) {
        result = { connected: false, error: error instanceof Error ? error.message : "error" };
      }
      values = null;
      busy = false;
      if (result.connected) {
        done = true;
        dialog.close();
        return;
      }
      if (!dialog.el.isConnected) return;
      for (const input of inputs) setFieldDisabled(input, false);
      if (add(dialog)) { add(dialog)!.disabled = false; add(dialog)!.textContent = t("conn.join"); }
      const kind = result.error ?? "error";
      const composio = (kind === "missing_key" || kind === "auth") && hooks.composioKey;
      say(dialog, note("err", failureText(target.name, kind), composio ? btn(esc(t("plugins.configure")), "sm", ' data-dlg="composio"') : ""));
      inputs.find(input => input.type === "password")?.focus();
    };

    const open = (url: string | null): void => {
      if (url) void api.openExternalUrl(url).catch(() => toaster.info(t("plugins.connectFailed")));
    };

    const dialog = openDialog({
      title: t("setup.title", { p0: target.name }),
      cls: "cn-setup-dialog",
      blockNavigation: true,
      body: loadingHTML(t("setup.loading", { p0: target.name })),
      actions: { secondary: btn(esc(t("common.cancel")), "", ' data-dlg="cancel"'), primary: { label: esc(t("conn.join")), attrs: ' data-dlg="add" disabled' } },
      canClose: () => !busy,
      onEnter: (dialog) => { void submit(dialog); },
      onAct(act, _target, dialog) {
        if (act === "add") void submit(dialog);
        else if (act === "guide") open(plan?.guide_url ?? null);
        else if (act === "copy" && plan?.redirect_url) void copyButton(_target, plan.redirect_url);
        else if (act === "retry") void load(dialog);
        else if (act === "composio") { dialog.close(); hooks.composioKey?.(); }
        else if (act === "cancel" && !busy) dialog.close();
      },
      onClose: () => resolve(done),
    });
    void load(dialog);
  });
}
