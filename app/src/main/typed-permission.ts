import { agentQuestionAnswer, core, permissionAnswer } from "./api";
import { getLocale, t } from "./i18n";
import { afterCardAnswer } from "./message-rich";
import type { AgentTurn, AgentQuestion } from "./types";

const selector = '[data-permission-card][data-card-state="pending"], [data-bgq-card], .ask-card-host[data-id]:not([hidden])';

export function typedPermission(root: HTMLElement, scroller: HTMLElement, input: HTMLTextAreaElement, notice: () => void) {
  const shown = new Map<string, number>();
  const present = () => {
    const cards = new Map<string, HTMLElement>();
    for (const card of root.querySelectorAll<HTMLElement>(selector)) {
      const id = card.dataset.permissionCard || card.dataset.bgqCard || card.dataset.id!;
      if (!id || card.closest("[hidden]")) continue;
      cards.set(id, card);
      if (!shown.has(id)) shown.set(id, Date.now());
    }
    for (const id of shown.keys()) if (!cards.has(id)) shown.delete(id);
    return cards;
  };
  const observer = new MutationObserver(present);
  observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden", "data-id", "data-card-state"] });
  let draft: { id: string; digest?: string } | null | undefined;
  let sending = false;
  input.addEventListener("composer-draft-restored", () => { draft = input.value ? null : undefined; });
  input.addEventListener("input", () => {
    if (!input.value) { draft = undefined; return; }
    if (draft !== undefined) return;
    const cards = present(), [entry] = cards;
    draft = entry && cards.size === 1 ? { id: entry[0], digest: entry[1].dataset.digest } : null;
  });
  const waiting = (turns: AgentTurn[]) => turns.find(turn => turn.permissions?.some(card => card.state === "pending") || hasOffer(turn));
  const answer = async (member: number, conversation: number | undefined, turns: AgentTurn[], reveal: (id: number) => Promise<void>, clear: () => void): Promise<boolean> => {
    const text = input.value, cards = present(), [first] = cards, pending = waiting(turns);
    const id = draft?.id, card = id ? cards.get(id) : undefined;
    const rect = card?.getBoundingClientRect(), box = scroller.getBoundingClientRect();
    const visible = card && rect && (!scroller.contains(card) || rect.bottom > box.top && rect.top < box.bottom);
    const armed = !!(card && visible && id && Date.now() - shown.get(id)! >= 600 && card.dataset.digest === draft?.digest);
    const params = { member_id: member, conversation_id: conversation, language: getLocale(), text, ...draft, armed };
    sending = true;
    try {
      const response = await core<{ route: string; digest?: string }>("agent.permission_input", params);
      if (response.route === "message") return input.value !== text;
      if (response.route === "hold" || !card || !id) {
        if (pending && !first) await reveal(pending.id);
        (first ?? [...present()][0])?.[1].scrollIntoView({ block: "nearest" });
        notice();
        return true;
      }
      if (response.route === "ask") {
        if (input.value !== text || !card.isConnected) return true;
        await agentQuestionAnswer(id, true, false, undefined, undefined, { ...params, digest: response.digest });
      }
      afterCardAnswer(scroller, card);
      if (input.value === text) clear();
      return true;
    } catch {
      notice();
      return true;
    } finally {
      sending = false;
    }
  };
  return (...args: Parameters<typeof answer>): Promise<boolean> | null => {
    if (sending) return Promise.resolve(true);
    if (input.value.length > 80 || !present().size && !draft && !waiting(args[2])) return null;
    return answer(...args);
  };
}


export function openQuestion(q: AgentQuestion): AgentQuestion {
  const always = typeof q.always === "string" && q.always !== "" ? q.always : undefined;
  return { ...q, always, tier: always ? "T2" : q.tier };
}

export function askLabels(q: AgentQuestion | null): { yes: string; no: string; always: string | null } {
  const always = q?.always ? q.always : null;
  return {
    yes: (always !== null && q?.yes) || t("local.allow"),
    no: (always !== null && q?.no) || t("perm.deny"),
    always,
  };
}

export const hasOffer = (turn: AgentTurn): boolean => !!turn.task?.routine_permissions?.some(row => row.state === "pending");

export function refreshOffers(turns: AgentTurn[], schedule: (delay: number) => void): void {
  let next = Infinity;
  for (const turn of turns) for (const row of turn.task?.routine_permissions ?? []) {
    if (row.state === "pending") next = Math.min(next, row.expires_at_ms);
  }
  if (Number.isFinite(next)) schedule(next - Date.now());
}

export async function answerRow(act: HTMLElement, choice: "allow" | "always" | "deny", reload: () => Promise<unknown>) {
  const id = act.dataset.card ?? "";
  const row = act.closest<HTMLElement>("[data-permission-card]");
  const digest = row?.dataset.digest ?? "";
  if (act.dataset.source !== "routine") return permissionAnswer(choice, id, digest);
  try {
    await core("agent.permission_input", { offer: Number(row?.dataset.offer), id, digest, choice });
  } finally {
    await reload();
  }
}
