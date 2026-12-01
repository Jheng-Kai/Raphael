export const chosenOptions = (card: Element): string[] =>
  [...card.querySelectorAll<HTMLElement>('[data-owner-option][aria-checked="true"]')].map(row => row.dataset.ownerOption!);

export function syncQuestionCard(card: Element, busy = false): void {
  const typed = !!card.querySelector<HTMLTextAreaElement>("[data-owner-answer-input]")?.value.trim();
  const pill = card.querySelector<HTMLButtonElement>('[data-owner-answer="text"]');
  if (pill) { pill.hidden = !typed; pill.disabled = busy || !typed; }
  const choices = card.querySelector<HTMLButtonElement>('[data-owner-answer="choices"]');
  if (choices) choices.disabled = busy || (!typed && chosenOptions(card).length === 0);
}
