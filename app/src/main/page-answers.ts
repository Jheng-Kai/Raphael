import { cardFailureReason } from "./card";
import { t } from "./i18n";
import { pageAnswerFor } from "./owner-questions";

interface Delivery {
  changed(): void;
  accepted(): void;
  failed(reason: string | null, retry: () => void): void;
}

export function pageAnswers(thread: HTMLElement) {
  const pending = new Set<string>();
  function send(pageId: string, text: string, delivery: Delivery): boolean {
    if (pending.has(pageId)) return true;
    const answer = pageAnswerFor(thread, pageId);
    if (!answer) return false;
    const submit = async (): Promise<void> => {
      if (pending.has(pageId)) return;
      pending.add(pageId);
      delivery.changed();
      let accepted = false, reason: string | null = t("backend.questionGone");
      try { accepted = await answer(text); }
      catch (error) { reason = cardFailureReason(error) ?? null; }
      pending.delete(pageId);
      if (accepted) delivery.accepted();
      else delivery.failed(reason, () => { void submit(); });
      delivery.changed();
    };
    void submit();
    return true;
  }
  return { send, busy: (pageId?: string) => !!pageId && pending.has(pageId) };
}
