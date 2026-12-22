import { chosenOptions, syncQuestionCard } from "./owner-question-sync";

const kept = new Map<string, { text: string; chosen: string[] }>();
const fieldOf = (card: Element): HTMLTextAreaElement | null => card.querySelector("[data-owner-answer-input]");

export const dropAnswer = (id: string): void => { kept.delete(id); };

export function keepAnswer(card: HTMLElement): void {
  const text = fieldOf(card)?.value ?? "", chosen = chosenOptions(card);
  if (text || chosen.length) kept.set(card.dataset.ownerQuestion!, { text, chosen });
  else dropAnswer(card.dataset.ownerQuestion!);
}

export function returnAnswers(thread: Element): void {
  if (!kept.size) return;
  for (const card of thread.querySelectorAll<HTMLElement>("[data-owner-question][data-card-state]")) {
    const id = card.dataset.ownerQuestion!, answer = kept.get(id), field = fieldOf(card);
    if (!answer) continue;
    if (card.dataset.cardState !== "asked") { dropAnswer(id); continue; }
    if (field?.value || chosenOptions(card).length) continue;
    for (const row of card.querySelectorAll<HTMLElement>('[data-owner-option][role="checkbox"]')) row.setAttribute("aria-checked", String(answer.chosen.includes(row.dataset.ownerOption!)));
    if (field) { field.value = answer.text; field.style.height = "auto"; field.style.height = `${field.scrollHeight}px`; }
    syncQuestionCard(card);
  }
}
