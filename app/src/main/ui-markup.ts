import { ICON } from "./icon-set";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => ESCAPES[c]);

export type IconName = keyof typeof ICON;

export const ico = (name: IconName): string =>
  `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICON[name]}</svg>`;

export interface Choice {
  value: string;
  label: string;
  group?: string;
  source?: string;
  aliases?: readonly string[];
  short?: string;
  title?: string;
  detail?: string;
  desc?: string;
  tag?: string;
  trail?: string;
  lead?: string;
  ownerData?: boolean;
  secondary?: { label: string; icon: IconName; run(): void };
}

export const selText = (choice: Choice | undefined, current: string): { shown: string; full: string } => ({
  shown: choice?.short ?? choice?.label ?? current,
  full: choice?.title ?? choice?.label ?? current,
});

export function setSelection(button: HTMLElement, options: Choice[], current: string, label = button.getAttribute("aria-label")): void {
  const { shown, full } = selText(options.find(option => option.value === current), current);
  button.querySelector("span")!.textContent = shown;
  button.title = full;
  if (label !== null) button.setAttribute("aria-label", label);
}

export function sel(options: Choice[], current: string, label: string, attrs = ""): string {
  const { shown, full } = selText(options.find((o) => o.value === current), current);
  return (
    `<button type="button" class="sel" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(label)}" title="${esc(full)}"${attrs}>` +
    `<span>${esc(shown)}</span>${ico("down")}</button>`
  );
}

export interface TabItem {
  id: string;
  label: string;
  count?: number | string;
  attrs?: string;
}

export function tabs(items: TabItem[], selected: string, o: { label: string; kind: "nav" | "filter"; fill?: boolean; plain?: boolean; className?: string; attrs?: string }): string {
  const nav = o.kind === "nav";
  const one = (it: TabItem): string => {
    const on = it.id === selected;
    const state = nav ? `role="tab" aria-selected="${on}"` : `aria-pressed="${on}"`;
    const shown = typeof it.count === "string" ? it.count !== "" : it.count !== undefined && (it.count > 0 || o.plain);
    const n = shown ? `<span class="n">${esc(it.count)}</span>` : "";
    const label = nav ? esc(it.label) : `<span class="tab-label" data-label="${esc(it.label)}"><span>${esc(it.label)}</span></span>`;
    return `<button type="button" class="tab" ${state}${it.attrs ?? ""}>${label}${n}</button>`;
  };
  const cls = nav ? `tabs ${o.plain ? "plain" : "switch"}${o.fill ? " fill" : ""}` : "tabs seg";
  return `<div class="${cls}${o.className ? ` ${o.className}` : ""}" role="${nav ? "tablist" : "group"}" aria-label="${esc(o.label)}"${o.attrs ?? ""}>${items.map(one).join("")}</div>`;
}
