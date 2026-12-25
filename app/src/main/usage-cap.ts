import { formatLimit, parseLimit } from "./format";
import { t } from "./i18n";
import { type Choice, closeMenu, esc, fieldHTML, menuIsOpenFor, openPopover, patchHTML, placeMenu, tabs, toaster } from "./ui";

export type CapMode = "none" | "set";

export const CAP_MODES = (): Choice[] => [
  { value: "none", label: t("usage.noCap") },
  { value: "set", label: t("usage.setCap") },
];

export function usageCapHTML(o: { mode: CapMode; draft: string; invalid: boolean; failure?: string }): string {
  return `<h3>${esc(t("common.monthlyLimit"))}</h3>` +
    tabs(CAP_MODES().map(mode => ({ id: mode.value, label: mode.label, attrs: ` data-cap-mode="${mode.value}" data-k="usage-cap-mode:${mode.value}"` })),
      o.mode, { label: t("common.monthlyLimit"), kind: "filter" }) +
    (o.mode === "set" ? fieldHTML("", o.draft, { id: "limit-input", pre: "US$", num: true, label: t("common.monthlyLimit"), invalid: o.invalid }) : "") +
    (o.invalid || o.failure ? `<p class="cap-error" role="alert">${esc(o.invalid ? t("common.limitInvalid") : o.failure!)}</p>` : "");
}

export interface UsageCap {
  toggle(anchor: HTMLElement): void;
  open(): boolean;
  follow(anchor: HTMLElement | null): void;
}

export function createUsageCap(o: { limit(): number | null; save(limit: number | null): Promise<string> }): UsageCap {
  let panel: HTMLElement | null = null;
  let mode: CapMode = "none", draft = "", invalid = false, failure = "";
  let refused: number | null | undefined;
  let moving = false;

  const draw = (): void => {
    if (!panel) return;
    patchHTML(panel, usageCapHTML({ mode, draft, invalid, failure }));
    placeMenu();
  };

  const store = (limit: number | null): void => {
    void o.save(limit).then(why => {
      if (!why) return;
      refused = limit;
      if (!panel) { toaster.info(why); return; }
      failure = why;
      const saved = o.limit();
      if (limit === null && saved !== null) { mode = "set"; draft = formatLimit(saved); }
      draw();
    });
  };

  const commit = (again = false): void => {
    if (mode !== "set" || draft.trim() === "") return;
    const limit = parseLimit(draft);
    invalid = limit === null;
    failure = "";
    if (limit === null) { if (panel) draw(); else toaster.info(t("common.limitInvalid")); return; }
    draw();
    if (limit !== o.limit() && (again || limit !== refused)) store(limit);
  };

  function show(anchor: HTMLElement, focus: "choice" | "field" | null): void {
    panel = openPopover(anchor, usageCapHTML({ mode, draft, invalid, failure }), {
      className: "menu usage-cap", role: "dialog", label: t("common.monthlyLimit"),
      anchorRect: () => {
        const gear = anchor.getBoundingClientRect(), card = anchor.closest(".spend-card")?.getBoundingClientRect();
        return card ? new DOMRect(gear.left, card.top, gear.width, card.height) : gear;
      },
      onClose: () => {
        if (moving) return;
        const typed = panel?.querySelector<HTMLInputElement>("#limit-input")?.value;
        panel = null;
        if (typed !== undefined) draft = typed;
        commit();
      },
    });
    const here = panel;
    here.addEventListener("click", (event) => {
      const choose = (event.target as Element).closest<HTMLElement>("[data-cap-mode]");
      const value = choose?.dataset.capMode;
      if (value !== "none" && value !== "set" || value === mode) return;
      mode = value; invalid = false; failure = "";
      if (value === "none") { draft = ""; draw(); focusIn("choice"); if (o.limit() !== null) store(null); }
      else { draft = o.limit() === null ? "" : formatLimit(o.limit()!); draw(); focusIn("field"); }
    });
    here.addEventListener("keydown", (event) => {
      const input = event.target as HTMLInputElement;
      if (input.id === "limit-input" && event.key === "Enter" && !event.isComposing) { event.preventDefault(); draft = input.value; commit(true); }
    });
    here.addEventListener("input", (event) => {
      const input = event.target as HTMLInputElement;
      if (input.id === "limit-input") { draft = input.value; refused = undefined; }
    });
    here.addEventListener("change", (event) => {
      const input = event.target as HTMLInputElement;
      if (input.id === "limit-input") { draft = input.value; commit(); }
    });
    focusIn(focus);
  }

  function focusIn(focus: "choice" | "field" | null): void {
    if (!panel || focus === null) return;
    const target = focus === "field" ? panel.querySelector<HTMLInputElement>("#limit-input") : panel.querySelector<HTMLElement>('[data-cap-mode][aria-pressed="true"]');
    target?.focus({ preventScroll: true });
  }

  return {
    toggle(anchor) {
      if (panel && menuIsOpenFor(anchor)) { closeMenu(); anchor.focus({ preventScroll: true }); return; }
      const limit = o.limit();
      mode = limit === null ? "none" : "set"; draft = limit === null ? "" : formatLimit(limit); invalid = false; failure = ""; refused = undefined;
      show(anchor, "choice");
    },
    open: () => panel !== null,
    follow(anchor) {
      if (!panel) return;
      const active = document.activeElement as HTMLElement | null;
      const focus = active && panel.contains(active) ? (active.id === "limit-input" ? "field" : "choice") : null;
      const input = panel.querySelector<HTMLInputElement>("#limit-input");
      const caret = input && active === input ? [input.selectionStart, input.selectionEnd] as const : null;
      if (input) draft = input.value;
      if (!anchor) { closeMenu(); return; }
      moving = true;
      try { show(anchor, focus); } finally { moving = false; }
      const again = panel?.querySelector<HTMLInputElement>("#limit-input");
      if (again && caret) again.setSelectionRange(caret[0], caret[1]);
    },
  };
}
