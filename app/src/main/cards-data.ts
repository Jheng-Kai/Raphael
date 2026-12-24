import { formatPercent } from "./format";
import { balanceLine, gameLine, positionLine, priceChange, quoteLine, ranges, spendingLine, transactionLine,
  type DataCard, type Finance, type Game, type Quote, type Team } from "../shared/cards-data";
import { getLocale, t } from "./i18n";
import { pointAttrs } from "./message-point";
import { esc, ico } from "./ui";
import "./cards-data.css";

const labels = {
  holdings: "forms.holdings", spending: "forms.spending", balances: "forms.balances", transactions: "forms.transactions",
  checking: "forms.checking", savings: "forms.savings", credit_card: "forms.credit_card", cash: "forms.cash",
  live: "forms.live", final: "forms.final", postponed: "forms.postponed", canceled: "forms.canceled",
} as const;

const fmt = (n: number | null, signed = false): string => n === null ? "—" :
  n.toLocaleString(getLocale(), { maximumFractionDigits: 12, signDisplay: signed ? "exceptZero" : "auto" });
const when = (value: string) => new Date(value).toLocaleString(getLocale(), { dateStyle: "medium", timeStyle: "short" });
const head = (label: string, controls = "") => `<header class="rich-head"><span>${esc(label)}</span>${controls}</header>`;
const point = (name: string, line: string) => ` role="button" tabindex="0"${pointAttrs(name, line)}`;
const label = (name: string, note: string) => `<span class="data-label"><strong>${esc(name)}</strong><small>${esc(note)}</small></span>`;
const stat = (name: string, value: string) => `<div><dt>${esc(name)}</dt><dd>${esc(value)}</dd></div>`;
const change = (q: Quote): string => {
  const delta = priceChange(q);
  return `${delta.mark} ${fmt(delta.amount)} (${formatPercent(delta.percent, 12)})`;
};

function expandable(name: string, line: string, row: string, detail: string, open = false): string {
  return `<div class="data-item"><div class="data-summary">` +
    `<button type="button" class="btn data-toggle" data-rich-act="card-detail" aria-expanded="${open}">${row}${ico("down")}</button>` +
    `<span class="btn sm data-quote"${point(name, line)} aria-label="${esc(t("chat.quote"))} · ${esc(name)}">${ico("quote")}</span></div>` +
    `<div class="card-detail"${open ? "" : " hidden"}>${detail}</div></div>`;
}

function points(values: number[]): string {
  const low = Math.min(...values), high = Math.max(...values);
  if (values.length === 1) return "0,50 600,50";
  return values.map((v, i) => {
    const y = high === low ? 50 : 96 - (v - low) / (high - low) * 92;
    return `${(i * 600 / (values.length - 1)).toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
}

function plot(values: number[], cls: string): string {
  return `<svg class="${cls}" viewBox="0 0 600 100" preserveAspectRatio="none" aria-hidden="true"><polyline vector-effect="non-scaling-stroke" points="${points(values)}"/></svg>`;
}

function stockDetail(q: Quote, source: string, single: boolean): string {
  const pills = ranges.map(range => {
    const values = q.series[range];
    return `<button type="button" class="btn sm" data-rich-act="card-range" data-range="${range}" aria-pressed="${range === "1D"}" ` +
      `data-plot="${points(values)}" data-max="${fmt(Math.max(...values))}" data-min="${fmt(Math.min(...values))}">${range}</button>`;
  }).join("");
  const values = q.series["1D"];
  const stats = [
    stat(t("forms.open"), fmt(q.open)), stat(t("forms.dayRange"), `${fmt(q.high)} / ${fmt(q.low)}`),
    stat(t("forms.previous"), fmt(q.previous)), stat(t("forms.volume"), fmt(q.volume)),
    stat(t("forms.yearRange"), `${fmt(q.yearHigh)} / ${fmt(q.yearLow)}`),
  ];
  return `<div class="stock-price"${single ? point(q.name, quoteLine(q)) : ""}><b>${fmt(q.price)}</b> ${esc(q.currency)}<span>${change(q)}</span></div>` +
    `<div class="data-pills">${pills}</div><div class="stock-plot">${plot(values, "stock-chart")}` +
    `<span aria-live="polite"><span class="stock-max">${fmt(Math.max(...values))}</span><span class="stock-min">${fmt(Math.min(...values))}</span></span></div>` +
    `<dl class="data-stats">${stats.join("")}</dl><footer class="wx-foot"><span>${esc(source)}</span><span>${esc(t("forms.updated", { p0: when(q.updated) }))}</span></footer>`;
}

function stocks(card: Extract<DataCard, { kind: "stock" }>): string {
  const first = card.quotes[0];
  if (card.quotes.length === 1) return head([first.name, first.symbol, first.exchange, first.currency].join(" · ")) +
    `<div class="card-detail">${stockDetail(first, card.source, true)}</div>`;
  return head(t("forms.stock")) + card.quotes.map((q, i) => expandable(q.name, quoteLine(q),
    label(q.name, `${q.symbol} · ${q.exchange}`) + plot(q.series["1D"], "stock-spark") +
    `<span class="data-amount">${fmt(q.price)} ${esc(q.currency)}<small>${change(q)}</small></span>`,
    stockDetail(q, card.source, false), i === 0)).join("");
}

function finance(card: Finance): string {
  let rows = "", controls = "";
  if (card.kind === "holdings") {
    rows = card.rows.map(r => {
      const gain = fmt(r.gain, true) + (r.percent === null ? "" : ` (${formatPercent(r.percent, 12, true)})`);
      const stats = stat(t("forms.value"), fmt(r.value)) + stat(t("forms.shares"), fmt(r.shares)) +
        stat(t("forms.avgCost"), fmt(r.avgCost)) + stat(t("forms.gain"), gain);
      return expandable(r.name, positionLine(r), label(r.name, r.symbol) +
        `<span class="data-amount">${fmt(r.value)}<small>${gain}</small></span>`, `<dl class="data-stats">${stats}</dl>`);
    }).join("");
  } else if (card.kind === "spending") {
    controls = `<div class="data-pills">${card.rows.map((r, i) =>
      `<button type="button" class="btn sm" data-rich-act="card-filter" data-category="${i}" aria-pressed="false">${esc(r.category)}</button>`).join("")}</div>`;
    rows = card.rows.map(r =>
      `<div class="data-row spending-row"${point(r.category, spendingLine(r))}><span>${esc(r.category)}</span><b>${fmt(r.amount)}</b>` +
      `<small>${formatPercent(r.share, 12)}</small><span class="spending-bar"><i style="width:${r.share}%"></i></span></div>`).join("");
  } else if (card.kind === "balances") {
    rows = card.rows.map(r => `<div class="data-row"${point(r.name, balanceLine(r))}>${label(r.name, t(labels[r.kind]))}<b>${fmt(r.balance)}</b></div>`).join("");
  } else {
    rows = card.rows.map((r, i) => {
      const hidden = i >= 10 ? " hidden" : "";
      const day = card.rows[i - 1]?.date === r.date ? "" :
        `<h4 class="transaction-day"${hidden}>${esc(new Date(r.date + "T12:00:00").toLocaleDateString(getLocale(), { dateStyle: "medium" }))}</h4>`;
      return day + `<div class="data-row transaction-row"${point(r.merchant, transactionLine(r))}${hidden}>${label(r.merchant, r.category)}` +
        `<span class="data-amount">${fmt(r.amount, true)}${r.amount > 0 ? `<small>${esc(t("forms.income"))}</small>` : ""}</span></div>`;
    }).join("");
    if (card.rows.length > 10) rows += `<button type="button" class="btn sm" data-rich-act="card-more">${esc(t("forms.more"))}</button>`;
  }
  return head([t(labels[card.kind]), card.period].filter(Boolean).join(" · "), controls) +
    `<div class="data-total"><b>${fmt(card.total)}</b> ${esc(card.currency ?? "")}</div>` + rows;
}

function team(row: Team): string {
  const img = row.logo ? `<img class="score-logo" loading="lazy" referrerpolicy="no-referrer" alt="" src="${esc(row.logo)}">` : "";
  return `<span class="score-team"><span class="score-badge" aria-hidden="true">${esc([...row.name.trim()][0])}${img}</span>` +
    `<span>${esc(row.name)}</span><b>${row.score ?? ""}</b></span>`;
}

function gameRow(game: Game): string {
  const status = game.status === "scheduled" ? `<time datetime="${esc(game.start)}">${esc(when(game.start))}</time>` :
    esc([t(labels[game.status]), game.detail].filter(Boolean).join(" · "));
  return `<div class="data-row score-row"${point(game.teams.map(row => row.name).join(" / "), gameLine(game))}>` +
    `<div>${game.teams.map(team).join("")}</div><div class="score-status" data-status="${game.status}">${status}` +
    `${game.venue ? `<small>${esc(game.venue)}</small>` : ""}</div></div>`;
}

export function dataCardHTML(card: DataCard): string {
  if (card.kind === "stock") return stocks(card);
  if (card.kind === "scores") return head(card.league) + card.games.map(gameRow).join("");
  return finance(card);
}

export function cardAction(block: HTMLElement, target: HTMLElement): void {
  if (target.dataset.richAct === "card-detail") {
    const detail = target.closest(".data-item")!.querySelector<HTMLElement>(".card-detail")!;
    detail.hidden = !detail.hidden;
    target.setAttribute("aria-expanded", String(!detail.hidden));
  } else if (target.dataset.richAct === "card-range") {
    const detail = target.closest(".card-detail")!;
    for (const pill of detail.querySelectorAll("[data-range]")) pill.setAttribute("aria-pressed", String(pill === target));
    detail.querySelector(".stock-chart polyline")!.setAttribute("points", target.dataset.plot!);
    detail.querySelector(".stock-max")!.textContent = target.dataset.max!;
    detail.querySelector(".stock-min")!.textContent = target.dataset.min!;
  } else if (target.dataset.richAct === "card-filter") {
    const pills = [...block.querySelectorAll<HTMLButtonElement>("[data-category]")];
    const selected = (button: HTMLButtonElement) => button.getAttribute("aria-pressed") === "true";
    target.setAttribute("aria-pressed", String(target.getAttribute("aria-pressed") !== "true"));
    const count = pills.filter(selected).length;
    pills.forEach(pill => { pill.disabled = count >= 5 && !selected(pill); });
    block.querySelectorAll<HTMLElement>(".spending-row").forEach((row, i) => { row.hidden = count > 0 && !selected(pills[i]); });
  } else if (target.dataset.richAct === "card-more") {
    block.querySelectorAll<HTMLElement>(".transaction-row, .transaction-day").forEach(row => { row.hidden = false; });
    target.hidden = true;
    block.querySelectorAll<HTMLElement>(".transaction-row")[10]?.focus({ preventScroll: true });
  }
}
