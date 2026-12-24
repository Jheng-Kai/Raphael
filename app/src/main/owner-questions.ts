import { ownerQuestionAnswer } from "./api";
import { cardAttempt, cardFailureReason, holdCard } from "./card";
import { t } from "./i18n";
import { mountMcpProposals } from "./mcp-proposal";
import { chosenOptions, syncQuestionCard } from "./owner-question-sync";
import { dropAnswer, keepAnswer, returnAnswers } from "./typed-answers";
import type { AgentTurn, OwnerQuestion } from "./types";
import { toaster } from "./ui";

export type LateAnswer = () => { origin?: HTMLElement; giveBack(words: string): void };

export function pageAnswerFor(thread: HTMLElement, pageId: string) {
  const card = thread.querySelector<HTMLElement>(`[data-owner-page="${CSS.escape(pageId)}"][data-card-state="asked"]`);
  const id = card?.dataset.ownerQuestion;
  if (id) return { id, pageId, submit: async (text: string) => (await ownerQuestionAnswer(id, text)).accepted };
}

const rowsOf = (card: Element): HTMLButtonElement[] => [...card.querySelectorAll<HTMLButtonElement>("[data-owner-option], [data-owner-skip]")];

export function mountOwnerQuestions(thread: HTMLElement, changed: () => void, late?: LateAnswer): () => void {
  mountMcpProposals(thread, changed);
  const busy = new Set<string>();
  const observer = new MutationObserver(() => returnAnswers(thread));
  observer.observe(thread, { childList: true, subtree: true });
  thread.addEventListener("keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
    const target = event.target as Element;
    if (target.closest("input,textarea,[contenteditable=true]")) {
      const own = target.closest<HTMLTextAreaElement>("[data-owner-answer-input]");
      const card = own?.closest<HTMLElement>("[data-owner-question][data-card-state=asked]");
      if (own && card && event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        card.querySelector<HTMLButtonElement>('[data-owner-answer="text"]:not([disabled]), [data-owner-answer="choices"]:not([disabled])')?.click();
      }
      return;
    }
    const card = target.closest<HTMLElement>("[data-owner-question][data-card-state=asked]");
    const index = event.key.toUpperCase().charCodeAt(0) - 65;
    if (!card || event.key.length !== 1 || index < 0 || index > 4) return;
    const choice = rowsOf(card)[index];
    if (choice && !choice.disabled) { event.preventDefault(); choice.click(); }
  });
  thread.addEventListener("input", event => {
    const card = (event.target as Element).closest<HTMLElement>("[data-owner-question]");
    if (!card || !(event.target as Element).matches("[data-owner-answer-input]")) return;
    syncQuestionCard(card, busy.has(card.dataset.ownerQuestion!));
    keepAnswer(card);
  });
  thread.addEventListener("click", event => {
    const target = event.target as Element;
    const line = target.closest<HTMLButtonElement>("[data-owner-line]");
    if (line) {
      const text = line.querySelector<HTMLElement>(".question-answer-text")!;
      const open = line.getAttribute("aria-expanded") === "true";
      if (open || text.scrollWidth > text.clientWidth + 1) line.setAttribute("aria-expanded", String(!open));
      return;
    }
    const button = target.closest<HTMLButtonElement>("[data-owner-option],[data-owner-skip],[data-owner-answer]");
    const id = button?.closest<HTMLElement>("[data-owner-question]")?.dataset.ownerQuestion;
    const card = button?.parentElement?.closest<HTMLElement>(".conversation-card, [data-owner-question]");
    if (!button || !card || !id || busy.has(id)) return;
    if (button.dataset.ownerOption !== undefined && card.dataset.ownerMultiple === "true" && button.getAttribute("role") === "checkbox") {
      button.setAttribute("aria-checked", String(button.getAttribute("aria-checked") !== "true"));
      syncQuestionCard(card);
      keepAnswer(button.closest<HTMLElement>("[data-owner-question]")!);
      return;
    }
    const field = card.querySelector<HTMLTextAreaElement>("[data-owner-answer-input]");
    const typed = field?.value.trim() ?? "";
    const answer = button.dataset.ownerAnswer === "cancel" ? null
      : button.hasAttribute("data-owner-skip") ? { skip: true as const }
      : button.dataset.ownerAnswer === "choices" ? [...chosenOptions(card), ...(typed ? [typed] : [])]
      : button.dataset.ownerOption ?? typed;
    if (answer === "" || (Array.isArray(answer) && !answer.length)) return;
    const failed = cardAttempt(thread, button), answered = holdCard(thread, button);
    busy.add(id);
    const held = [...card.querySelectorAll<HTMLButtonElement>("button")].filter(control => !control.disabled);
    held.forEach(control => { control.disabled = true; });
    if (field) field.disabled = true;
    const back = answer === null ? undefined : late?.();
    const words = button.dataset.ownerOption === undefined && !button.hasAttribute("data-owner-skip") ? typed : "";
    void ownerQuestionAnswer(id, answer).then(result => {
      dropAnswer(id); changed();
      if (result?.accepted !== false || !back) return;
      if (words) back.giveBack(words);
      toaster.info(t("backend.questionGone"), back.origin);
    }).catch(error => {
      held.forEach(control => { control.disabled = false; });
      if (field) field.disabled = false;
      syncQuestionCard(card);
      failed(cardFailureReason(error));
    }).finally(() => { busy.delete(id); answered(); });
  });
  return () => observer.disconnect();
}

export const questionWaits = (turns: readonly AgentTurn[], pending: readonly OwnerQuestion[] = []): boolean =>
  [...pending, ...turns.flatMap(turn => turn.owner_questions ?? [])].some(question => question.state === "asked" && question.kind === "ask_owner");
