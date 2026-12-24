import * as api from "./api";
import { t } from "./i18n";
import { spinnerHTML } from "./loading";
import { describeError } from "./format";
import { openDialog } from "./member-dialogs";
import { btn, esc } from "./ui";

export function openMcpImport(discover: boolean, changed: () => void): void {
  let revision = 0, busy = false;
  const dialog = openDialog({
    title: t(discover ? "mcp.fromApps" : "mcp.paste"), cls: "mcp-dialog",
    body: (discover ? `<p class="dlg-sub">${esc(t("mcp.importHint"))}</p>` : `<label class="fld"><span class="flabel">${esc(t("mcp.json"))}</span><textarea class="field" data-mcp-json rows="5" spellcheck="false" placeholder='{"mcpServers": {}}'></textarea></label>`) + `<div data-mcp-preview role="status"></div>`,
    actions: { secondary: btn(t("mcp.preview"), "", ' data-dlg="preview"'), primary: { label: t("mcp.import"), attrs: ' data-dlg="import" disabled' } },
    onAct(act) { if (act === "preview") void read(); else if (act === "import") void save(); },
    canClose: () => !busy,
    onClose() { if (field) field.value = ""; },
  });
  const field = dialog.el.querySelector<HTMLTextAreaElement>("[data-mcp-json]");
  const previewButton = dialog.el.querySelector<HTMLButtonElement>('[data-dlg="preview"]')!;
  const status = dialog.el.querySelector<HTMLElement>("[data-mcp-preview]")!;
  const add = dialog.el.querySelector<HTMLButtonElement>('[data-dlg="import"]')!;
  const choices = () => Array.from(status.querySelectorAll<HTMLInputElement>("[data-mcp-candidate]"));
  function sync(): void {
    previewButton.disabled = busy;
    add.disabled = busy || !choices().some(input => input.checked);
  }
  field?.addEventListener("input", () => {
    revision++;
    status.replaceChildren();
    sync();
  });
  status.addEventListener("change", sync);
  async function read(): Promise<void> {
    if (busy) return;
    const mine = revision;
    busy = true;
    status.innerHTML = spinnerHTML();
    sync();
    try {
      const preview = field ? await api.integrationsPreview(field.value) : await api.integrationsDiscover();
      if (revision !== mine) return;
      status.innerHTML = preview.candidates.length ? `<div class="mcp-candidates">` + preview.candidates.map(c =>
        `<label><input type="checkbox" data-mcp-candidate value="${esc(c.id)}" checked><span><strong>${esc(c.name)}</strong><small>${esc(c.source)}</small><code>${esc(c.transport === "http" ? c.url : [c.command, ...c.args].join(" "))}</code></span></label>`).join("") + `</div>` : `<p>${esc(t("mcp.nothing"))}</p>`;
      if (preview.rejected) status.innerHTML += `<p>${esc(t("mcp.skipped"))}: ${preview.rejected}</p>`;
    } catch (error) {
      if (revision === mine) status.textContent = describeError(error);
    } finally {
      busy = false;
      sync();
    }
  }
  async function save(): Promise<void> {
    if (busy) return;
    const inputs = choices();
    const ids = inputs.filter(input => input.checked).map(input => input.value);
    if (!ids.length) return;
    status.querySelector('[role="alert"]')?.remove();
    busy = true;
    if (field) field.readOnly = true;
    for (const input of inputs) input.disabled = true;
    sync();
    try {
      await api.integrationsImport(ids);
    } catch (error) {
      const notice = document.createElement("p");
      notice.setAttribute("role", "alert");
      notice.textContent = describeError(error);
      status.append(notice);
      return;
    } finally {
      busy = false;
      if (field) field.readOnly = false;
      for (const input of inputs) input.disabled = false;
      sync();
    }
    dialog.close();
    changed();
  }
  if (discover) void read();
}
