import { t } from "./i18n";
import { exchangeTurn, ownerTurn, sourceOf } from "./conversation";
import type { AgentTurn } from "./types";
import { btn, esc, ico, iconBtn } from "./ui";

export function ownerMessageTurn(turn: AgentTurn): boolean {
  return ownerTurn(turn) && !exchangeTurn(turn) && sourceOf(turn) !== "connector" && !turn.setup && turn.route !== "greeting"
    && (turn.question.trim() !== "" || (turn.attachments?.length ?? 0) > 0);
}

export function answeredTurn(turn: AgentTurn): boolean {
  if (turn.held_media) return true;
  const lines = (turn.messages ?? []).filter(line => !line.opening);
  if (lines.some(line => (line.kind === "reply" || line.kind === "media") && line.text.trim() !== "")) return true;
  return !lines.some(line => line.kind === "reply") && turn.status !== "confirm" && turn.route !== "draft" && turn.text.trim() !== "";
}

export function gaveTurn(turn: AgentTurn): boolean {
  return answeredTurn(turn) || !!turn.member_reactions?.length || !!(turn.drafts?.length || turn.pages?.length || turn.templates?.length) ||
    !!turn.owner_questions?.some(question => question.kind === "ask_owner" && question.state === "answered" && question.result?.by_member == null);
}

export function lastOwnerTurnId(turns: readonly AgentTurn[], later = false): number | undefined {
  if (later) return undefined;
  for (let i = turns.length - 1; i >= 0; i--) if (ownerMessageTurn(turns[i]!)) return turns[i]!.id;
  return undefined;
}

export const earlierVersion = (turn: AgentTurn): boolean => (turn.version ?? 1) < (turn.versions ?? 1);

export const ownerEditable = (turn: AgentTurn, last: boolean): boolean =>
  last && ownerMessageTurn(turn) && turn.status !== "queued" && !turn.steering && !earlierVersion(turn);

export interface OwnerEditing {
  turnId: number;
  text: string;
  missing: readonly { name: string }[];
  sendable: boolean;
}

export function ownerEditorHTML(editing: OwnerEditing, files: string, quote: string): string {
  const chips = editing.missing.map((file, index) => `<span class="cmp-chip" data-missing><span class="cmp-chip-t">${esc(file.name)} · ${esc(t("chat.reattach"))}</span>` +
    `<button type="button" class="chip-x" data-act="drop-edit-missing" data-index="${index}" aria-label="${esc(t("agent.unattach"))}" title="${esc(t("agent.unattach"))}">${ico("x")}</button></span>`).join("");
  const bubble = `<div class="bubble"><div class="message-text">` +
    `<textarea class="msg-editor-input" data-edit-input rows="1" aria-label="${esc(t("chat.edit"))}">${esc(editing.text)}</textarea></div>` +
    `<div class="msg-editor-under">${chips ? `<div class="msg-editor-files">${chips}</div>` : ""}` +
    `<div class="msg-editor-actions">${btn(`<span>${esc(t("common.cancel"))}</span>`, "sm", ' data-act="edit-cancel"')}${btn(esc(t("chat.send")), "sm pri", ` data-act="edit-send"${editing.sendable ? "" : " disabled"}`)}</div></div></div>`;
  return quote + (files ? `<div class="owner-content">${files}${bubble}</div>` : bubble);
}

export function carryEditor(before: Element, after: Element): () => void {
  const old = before.querySelector<HTMLTextAreaElement>("[data-edit-input]"), fresh = after.querySelector<HTMLTextAreaElement>("[data-edit-input]");
  if (!old || !fresh) return () => {};
  fresh.value = old.value;
  const focused = old === document.activeElement, start = old.selectionStart, end = old.selectionEnd;
  return () => {
    if (!focused) return;
    fresh.focus({ preventScroll: true });
    fresh.setSelectionRange(start, end);
  };
}

export function versionPagerHTML(turn: AgentTurn): string {
  const versions = turn.versions ?? 1;
  if (versions < 2) return "";
  const shown = Math.min(Math.max(turn.version ?? versions, 1), versions);
  const step = (icon: "left" | "right", label: string, act: string, off: boolean): string =>
    iconBtn(icon, label, ` data-act="${act}"${off ? " disabled" : ""}`).replace(" title=", " data-tooltip=");
  return `<div class="msg-versions" role="group" aria-label="${esc(t("chat.versions"))}" data-version="${shown}" data-versions="${versions}">` +
    step("left", t("chat.versionPrevious"), "version-previous", shown <= 1) +
    `<span class="msg-versions-count" aria-live="polite">${shown}/${versions}</span>` +
    step("right", t("chat.versionNext"), "version-next", shown >= versions) + `</div>`;
}
