import "./skill-report.css";
import { getLocale, t } from "./i18n";
import { tokenCount } from "./spend-parts";
import { membersSkillReport } from "./api";
import { describeError } from "./format";
import { followRichScroll } from "./message-rich";
import { esc, toaster } from "./ui";

export interface SkillReportRow { name: string; plugin?: string; tokens: number; described: boolean; uses: number }
export interface SkillReport { budget: number; tokens: number; skills: SkillReportRow[] }

const share = (n: number, whole: number): string => (whole > 0 ? Math.min(100, (n / whole) * 100) : 0).toFixed(2);

export function skillReportHTML(report: SkillReport): string {
  const title = t("skillReport.title");
  const head = `<div class="sr-head"><strong>${esc(title)}</strong>` +
    `<span>${esc(t("skillReport.budget", { p0: tokenCount(report.tokens), p1: tokenCount(report.budget) }))}</span></div>`;
  if (!report.skills.length) return `<section class="sr-card" aria-label="${esc(title)}">${head}<p class="sr-note">${esc(t("skillReport.none"))}</p></section>`;
  const whole = Math.max(report.budget, report.tokens);
  const most = Math.max(1, ...report.skills.map(row => row.tokens));
  const never = (row: SkillReportRow): string => (row.uses ? "" : " data-never");
  const uses = (row: SkillReportRow): string =>
    [row.uses ? t(row.uses === 1 ? "skillReport.usesOne" : "skillReport.uses", { p0: new Intl.NumberFormat(getLocale()).format(row.uses) }) : t("skillReport.never"),
      ...(row.described ? [] : [t("skillReport.nameOnly")])].join(" · ");
  const bar = `<div class="sr-bar" aria-hidden="true">` +
    report.skills.map(row => `<i${never(row)} style="width:${share(row.tokens, whole)}%"></i>`).join("") + `</div>`;
  const rows = report.skills.map(row =>
    `<li${never(row)}><span class="sr-name">${esc("/" + row.name)}${row.plugin ? `<small>${esc(row.plugin)}</small>` : ""}</span>` +
    `<span class="sr-cost" aria-hidden="true"><i style="width:${share(row.tokens, most)}%"></i></span>` +
    `<span class="num">${esc(tokenCount(row.tokens))}</span><span class="sr-uses">${esc(uses(row))}</span></li>`).join("");
  const hint = report.skills.some(row => !row.uses) ? `<p class="sr-note">${esc(t("skillReport.hint"))}</p>` : "";
  return `<section class="sr-card" aria-label="${esc(title)}">${head}${bar}<ul class="sr-rows">${rows}</ul>${hint}</section>`;
}

export async function drawSkillReport(slot: HTMLElement, scroller: HTMLElement, member: number, current: () => boolean): Promise<boolean> {
  try {
    const { report } = await membersSkillReport(member);
    if (!current()) return false;
    slot.innerHTML = skillReportHTML(report);
    followRichScroll(scroller);
    scroller.scrollTop = scroller.scrollHeight;
    return true;
  } catch (err) {
    toaster.info(describeError(err));
    return false;
  }
}
