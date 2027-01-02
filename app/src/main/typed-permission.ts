import { agentQuestionAnswer, core } from "./api";
import { readDraftWords, writeDraftWords } from "./composer-drafts";
import { getLocale, t } from "./i18n";
import { afterCardAnswer } from "./message-rich";
import type { AgentTurn, AgentQuestion } from "./types";

const selector = '[data-permission-card][data-card-state="pending"], [data-bgq-card], .ask-card-host[data-id]:not([hidden])';

const sending = new Map<string, { tail: Promise<void>; texts: string[] }>();

export function returnUnjudged(box: "member:" | "side:", key: string): void {
  if (sending.has(key)) return;
  const saved = readDraftWords("checking:" + key);
  if (!saved) return;
  const current = readDraftWords(box + key);
  writeDraftWords(box + key, { ...current, text: [current?.text, saved.text].filter(Boolean).join("\n\n") });
  writeDraftWords("checking:" + key);
}

export function typedPermission(root: HTMLElement, scroller: HTMLElement, input: HTMLTextAreaElement, notice: () => void, panel?: () => string | undefined) {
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
  input.addEventListener("composer-draft-restored", () => { draft = input.value ? null : undefined; });
  input.addEventListener("input", () => {
    if (!input.value) { draft = undefined; return; }
    if (draft !== undefined) return;
    const cards = present(), [entry] = cards;
    draft = entry && cards.size === 1 ? { id: entry[0], digest: entry[1].dataset.digest } : null;
  });
  const waiting = (turns: AgentTurn[]) => turns.find(turn => turn.permissions?.some(card => card.state === "pending") || hasOffer(turn));
  function send(member: number, conversation: number | undefined, turns: AgentTurn[], reveal: (id: number) => Promise<void>,
                ordinary: () => Promise<void>, restore: () => void = () => {}, request?: string) {
    const chat_id = panel?.();
    const key = member + ":" + (conversation ?? "main") + (chat_id ? ":" + chat_id : "");
    const text = input.value, cards = present(), [first] = cards, pending = waiting(turns);
    const judging = !!(cards.size || draft || pending);
    if (!judging && !sending.has(key)) return null;
    const id = draft?.id, card = id ? cards.get(id) : undefined;
    const rect = card?.getBoundingClientRect(), box = scroller.getBoundingClientRect();
    const visible = card && rect && (!scroller.contains(card) || rect.bottom > box.top && rect.top < box.bottom);
    const armed = !!(cards.size === 1 && card && visible && id && Date.now() - shown.get(id)! >= 600 && card.dataset.digest === draft?.digest);
    const title = card?.closest(".conversation-card")?.querySelector(".card-title")?.textContent ?? card?.querySelector(".card-title")?.textContent;
    const params = { member_id: member, conversation_id: conversation, ...(chat_id ? { chat_id } : {}), language: getLocale(), text, request, title, ...draft, armed };
    const queue = sending.get(key) ?? { tail: Promise.resolve(), texts: [] as string[] };
    sending.set(key, queue);
    const save = () => writeDraftWords("checking:" + key, { text: queue.texts.join("\n\n") });
    queue.texts.push(text);
    save();
    async function decide(): Promise<(() => Promise<void>) | undefined> {
      if (!judging) return ordinary;
      let route = "hold";
      try {
        const response = await core<{ route: string; token?: string }>("agent.permission_input", params);
        route = response.route;
        if (route === "ask" && id && response.token) {
          await agentQuestionAnswer(id, true, false, undefined, undefined, { token: response.token });
          route = (await core<{ route: string }>("agent.permission_input", { settle: response.token })).route;
        }
      } catch { route = "hold"; }
      if (route === "message") return ordinary;
      if (route === "hold") {
        restore();
        if (pending && !first) await reveal(pending.id);
        (first ?? [...present()][0])?.[1].scrollIntoView({ block: "nearest" });
        notice();
      } else if (card) afterCardAnswer(scroller, card);
      return undefined;
    }
    const judged = queue.tail.then(decide).finally(() => {
      queue.texts.shift();
      save();
      if (!queue.texts.length) sending.delete(key);
    });
    const done = judged.then(message => message?.());
    queue.tail = judged.then(() => {}, () => {});
    return done;
  }
  return Object.assign(send, { dispose: () => observer.disconnect() });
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
  try {
    await core("agent.permission_input", { offer: Number(row?.dataset.offer), id, digest, choice });
  } finally {
    await reload();
  }
}
