import { chooseTab, drawTeams, filterChoices, filterValues, reportHTML, showRows, type ReportPeople } from "./report-page";
import { setPhoneOwner } from "./report-phone-app";
import { setPhoneLocale } from "./report-phone-i18n";
import { mountChartHover } from "./report-chart";
import type { Report } from "./types";

export interface PhoneReport {
  title: string;
  report: Report;
  people: readonly { id: number; name: string; colour: string }[];
  locale: string;
  theme: "light" | "dark";
  owner?: string;
}

let root: HTMLElement | null = null;
let current: { report: Report; people: ReportPeople } | null = null;
let drawnWidth = 0;

function peopleOf(list: PhoneReport["people"]): ReportPeople {
  const found = new Map(list.map(person => [person.id, person]));
  return { nameOf: id => found.get(id)?.name ?? "", colorOf: id => found.get(id)?.colour ?? "var(--text-3)" };
}

function layout(force = false): void {
  const width = root?.querySelector<HTMLElement>(".rp-body")?.clientWidth || root?.clientWidth || window.innerWidth;
  if (!root || !current || (!force && width === drawnWidth)) return;
  drawnWidth = width;
  drawTeams(root, current.report, width, current.people);
}

function selects(view: HTMLElement): void {
  for (const button of view.querySelectorAll<HTMLButtonElement>("[data-report-filter]")) {
    const box = button.closest<HTMLElement>(".rp-table-box")!;
    const select = document.createElement("select");
    select.className = "sel";
    select.setAttribute("aria-label", button.getAttribute("aria-label") ?? "");
    select.append(...filterChoices(filterValues(box)).map(choice =>
      Object.assign(document.createElement("option"), { value: choice.value, textContent: choice.label })));
    select.addEventListener("change", () => { box.dataset.filter = select.value; showRows(box); });
    button.replaceWith(select);
  }
}

function press(event: Event): void {
  const target = event.target as Element;
  const goto = target.closest<HTMLAnchorElement>("[data-report-goto]");
  if (goto) {
    event.preventDefault();
    root!.querySelector(`#${goto.dataset.reportGoto}`)?.scrollIntoView({ block: "start" });
    return;
  }
  const link = target.closest<HTMLAnchorElement>("a[data-report-link]");
  if (link) {
    event.preventDefault();
    window.parent.postMessage({ raphaelPage: 1, type: "open", url: link.getAttribute("href") }, "*");
    return;
  }
  const tab = target.closest<HTMLElement>("[data-report-tab]");
  if (tab) chooseTab(tab);
}

function touch(event: PointerEvent): void {
  if (event.pointerType !== "touch") return;
  const { clientX, clientY, pointerType } = event;
  event.target!.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX, clientY, pointerType }));
}

function mount(): HTMLElement {
  if (root?.isConnected) return root;
  root = document.createElement("div");
  root.className = "rp-phone";
  root.addEventListener("click", press);
  root.addEventListener("pointerdown", touch);
  mountChartHover(root, index => {
    const section = current?.report.sections[index];
    return section?.kind === "chart" ? section : null;
  }, () => current!.people);
  document.body.replaceChildren(root);
  window.addEventListener("resize", () => layout());
  return root;
}

export function draw({ title, report, people, locale, theme, owner }: PhoneReport): void {
  setPhoneLocale(locale);
  setPhoneOwner(owner);
  document.documentElement.dataset.theme = theme;
  document.title = title;
  const view = mount();
  current = { report, people: peopleOf(people) };
  view.innerHTML = `<article class="rp-doc">${reportHTML(title, report, current.people)}</article>`;
  selects(view);
  layout(true);
}

declare global {
  interface Window { raphaelReport?: { draw: typeof draw } }
}

window.raphaelReport = { draw };
