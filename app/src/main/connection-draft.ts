import { describeError } from "./format";
import { t } from "./i18n";
import type { NewConnection } from "./types";

export interface PairDraft {
  name: string;
  value: string;
}

export function parseMcpPairs(text: string): PairDraft[] {
  return text.split(/\r?\n/).filter(line => line.trim()).map(line => {
    const at = line.indexOf("=");
    if (at < 1) throw new Error(t("mcp.badPair"));
    return { name: line.slice(0, at).trim(), value: line.slice(at + 1) };
  });
}

export interface ConnectionForm {
  id?: string;
  pairLines?: string;
  testReport?: { ok: boolean; text: string };
  testing?: boolean;
  type: "stdio" | "http";
  name: string;
  command: string;
  args: string;
  url: string;
  urlHint?: string;
  busy: boolean;
  error: (() => string) | null;
}

export function draftRequest(f: ConnectionForm): (NewConnection & { id?: string }) | null {
  const name = f.name.trim(), command = f.command.trim(), url = f.url.trim();
  const missing = !name ? "conn.form.needName" : f.type === "stdio" ? !command && "conn.form.needCommand" : !url && "conn.form.needUrl";
  if (missing) {
    f.error = () => t(missing);
    return null;
  }
  try {
    const pairs = parseMcpPairs(f.pairLines ?? "");
    const base = f.id ? { name, id: f.id } : { name };
    return f.type === "stdio"
      ? { ...base, transport: "stdio", command, args: f.args.split(/\r?\n/).map(line => line.trim()).filter(Boolean), env: pairs }
      : { ...base, transport: "http", url, headers: pairs };
  } catch (error) {
    f.error = () => describeError(error);
    return null;
  }
}

export function revealReport(report: HTMLElement): void {
  const body = report.closest<HTMLElement>(".cs-form-body");
  if (!body) return;
  const active = document.activeElement;
  const field = active instanceof HTMLElement && body.contains(active) ? active : null;
  const row = field?.closest(".add-grid > *");
  if (row && row.nextElementSibling !== report) row.after(report);
  const port = body.getBoundingClientRect(), result = report.getBoundingClientRect();
  const focus = field?.getBoundingClientRect();
  if (row && field && focus && result.bottom - focus.top > port.height) {
    const bounds = row.getBoundingClientRect();
    const spaceAbove = result.height + (result.top - bounds.bottom) + focus.bottom - bounds.top;
    if (spaceAbove <= port.height) {
      row.before(report);
      const start = report.getBoundingClientRect().top - port.top;
      body.scrollTop += start < 0 ? start : Math.max(0, field.getBoundingClientRect().bottom - port.bottom);
      return;
    }
  }
  const top = focus?.top ?? result.top;
  const delta = Math.min(result.bottom - port.bottom, top - port.top);
  if (delta > 0 || top < port.top) body.scrollTop += top < port.top ? top - port.top : delta;
}
