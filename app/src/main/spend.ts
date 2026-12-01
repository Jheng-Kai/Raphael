import { formatLimit, formatUsd } from "./format";
import { esc } from "./ui";

export const WARN_FROM = 0.8;

export const spentShare = (month: number, limit: number): number => (limit > 0 ? month / limit : 1);

export function spendVisual(month: number, limit: number): string {
  const used = spentShare(month, limit);
  const width = (Math.min(1, Math.max(0, used)) * 100).toFixed(1);
  return (
    `<div class="spend"><div class="bar"><i class="${used >= WARN_FROM ? "warn" : ""}" style="width:${width}%"></i></div>` +
    `<span class="val num">${esc(formatUsd(month))} / ${esc(formatLimit(limit))}</span></div>`
  );
}

export function spendMini(month: number, limit: number): string {
  const used = spentShare(month, limit);
  const width = (Math.min(1, Math.max(0, used)) * 100).toFixed(1);
  return (
    `<div class="bar thin"><i class="${used >= WARN_FROM ? "warn" : ""}" style="width:${width}%"></i></div>` +
    `<div class="usage-num num">${esc(formatUsd(month))} / ${esc(formatLimit(limit))}</div>`
  );
}
