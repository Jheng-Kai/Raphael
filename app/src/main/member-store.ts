import { searchOnCommit } from "./composition";
import { useLive } from "./live-size";
import "./member-store.css";
import * as api from "./api";
import { t } from "./i18n";
import { loadingHTML } from "./loading";
import { type Dialog, openDialog } from "./member-dialogs";
import { openTemplateGallery, previewTemplate, templateRequests } from "./member-templates";
import { slimeFaceHTML } from "./slime";
import type { Member, NewMember } from "./types";
import { btn, esc, ico } from "./ui";
import { findsName } from "./find-match";

export interface CatalogEntry {
  id: string; name: string; creator: string; category: string; summary: string; avatar: string; featured: boolean;
}
const categories = ["engineering", "sales", "marketing", "design", "personal", "hr", "product", "operations"] as const;
const categoryKeys = {engineering:"store.engineering",sales:"store.sales",marketing:"store.marketing",design:"store.design",personal:"store.personal",hr:"store.hr",product:"store.product",operations:"store.operations"} as const;

export function openMemberStore(o: { groupId: number | null; create(member: NewMember): Promise<Member | null> }): Dialog {
  const previews = templateRequests();
  const dialog = openDialog({
    onDetach: () => { previews.cancel(); release(); },
    onResume: () => { release = useLive("--side-live", scrim); resume(); },
    title: t("store.title"), cls: "store-dialog", body: `<section class="member-store"></section>`, actions: {}, onAct() {},
  });
  const scrim = dialog.el.closest<HTMLElement>(".mb-scrim")!;
  scrim.classList.add("store-scrim");
  dialog.el.querySelector(".mb-dlg-head")!.setAttribute("data-window-drag", "");
  let release = useLive("--side-live", scrim);
  const resume = mountMemberStore(dialog.el.querySelector<HTMLElement>(".member-store")!, o.create, o.groupId, () => dialog.close(), previews);
  dialog.el.querySelector<HTMLElement>("[data-store-search]")!.focus({ preventScroll: true });
  return dialog;
}

function mountMemberStore(root: HTMLElement, create: (member: NewMember) => Promise<Member | null>, groupId: number | null, done: () => void, previews: ReturnType<typeof templateRequests>): () => void {
  let deferred = false;
  let entries: CatalogEntry[] = [], category = "", query = "", offline = false, closed = false;
  root.innerHTML =
    `<div class="store-bar"><label class="field search">${ico("search")}<input data-store-search type="search" autocomplete="off" spellcheck="false" placeholder="${esc(t("store.search"))}" aria-label="${esc(t("store.search"))}"></label>${btn(esc(t("template.gallery")), "", ' data-dlg="templates"')}</div>` +
    `<div class="store-categories" role="group" aria-label="${esc(t("store.categories"))}">${["", ...categories].map(id => btn(esc(id ? t(categoryKeys[id as typeof categories[number]]) : t("store.all")), "sm", ` data-dlg="category" data-category="${id}" aria-pressed="${!id}"`)).join("")}</div>` +
    `<div class="store-results" aria-live="polite">${loadingHTML(t("store.loading"))}</div>`;
  const search = root.querySelector<HTMLInputElement>("[data-store-search]")!;
  const templates = root.querySelector<HTMLElement>('[data-dlg="templates"]')!;
  function standAlone(): void {
    const heading = root.closest(".mb-dialog")?.querySelector(".mb-dlg-head h2");
    if (!heading || templates.previousElementSibling === heading) return;
    const typing = document.activeElement === search || document.activeElement === document.body;
    root.querySelector<HTMLElement>(".store-bar")!.hidden = true;
    root.toggleAttribute("data-closed", true);
    heading.after(templates);
    templates.addEventListener("click", () => openTemplateGallery(create, groupId, done));
    if (typing) templates.focus({ preventScroll: true });
  }
  root.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLElement>("[data-dlg]");
    if (!button) return;
    const action = button.dataset.dlg;
    if (action === "category") {category = button.dataset.category!; draw();}
    if (action === "templates") { previews.cancel(); openTemplateGallery(create, groupId, done); }
    if (action === "store-preview") {
      const entry = entries.find(e => e.id === button.dataset.id)!;
      void previews.start(button, current => previewTemplate(null, `slime:${entry.avatar}`, create, groupId, done, entry.id, {current}));
    }
  });
  function draw(): void {
    previews.cancel();
    deferred = !root.isConnected;
    if (deferred) return;
    for (const chip of root.querySelectorAll<HTMLElement>("[data-category]")) chip.setAttribute("aria-pressed", String(chip.dataset.category === category));
    const filtered = entries.filter(e => (!category || e.category === category) && (`${e.name} ${e.creator} ${e.summary}`.toLocaleLowerCase().includes(query) || findsName([e.name, e.creator], query)));
    const emptyCard = (text: string, attrs = ""): string => `<div class="slist"><p class="store-empty"${attrs}>${esc(text)}</p></div>`;
    const card = (e: CatalogEntry): string => `<article class="store-entry">${slimeFaceHTML({id:-1,avatar:`slime:${e.avatar}`}, 40)}<div><h3>${esc(e.name)}</h3><p class="note">${esc(t("store.creator", {p0:e.creator}))}</p><p class="store-summary" title="${esc(e.summary)}">${esc(e.summary)}</p></div>${btn(esc(t("template.import")), "sm", ` data-dlg="store-preview" data-id="${esc(e.id)}"`)}</article>`;
    const featured = !category && !query ? filtered.filter(e => e.featured) : [];
    for (const control of root.querySelectorAll<HTMLElement>(".field, .store-categories")) control.hidden = closed;
    if (closed) { standAlone(); root.querySelector(".store-results")!.innerHTML = emptyCard(t("store.notOpen"), " data-store-closed"); return; }
    root.querySelector(".store-results")!.innerHTML = (offline && entries.length ? `<p class="note">${esc(t("store.cached"))}</p>` : "") +
      (featured.length ? `<h3>${esc(t("store.featured"))}</h3><div class="store-featured">${featured.map(card).join("")}</div>` : "") +
      (filtered.length ? `<h3>${esc(t("store.all"))}</h3><div class="store-grid">${filtered.map(card).join("")}</div>` : emptyCard(t("store.empty")));
  }
  searchOnCommit(search, () => { query = search.value.trim().toLocaleLowerCase(); draw(); });
  void api.core<{entries: CatalogEntry[]; offline: boolean; open?: boolean}>("members.template", {action:"catalog"}).then(result => {entries = result.entries; offline = result.offline; closed = result.open === false; draw();}).catch(() => {offline = true; draw();});
  return () => { if (deferred) draw(); };
}
