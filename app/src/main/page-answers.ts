import { cardFailureReason } from "./card";
import { t } from "./i18n";
import { pageAnswerFor } from "./owner-questions";

interface AnswerWords {
  text: string;
  pageId?: string;
}

interface Result {
  accepted: boolean;
  reason: string | null;
}

export interface SentAnswer {
  question: NonNullable<ReturnType<typeof pageAnswerFor>>;
  words: AnswerWords;
  text: string;
  live?: (result: Result) => void;
  kept?: (result: Result) => void;
}

function sameWords(sent: SentAnswer, draft: AnswerWords): boolean {
  return sent.words.text === draft.text && sent.words.pageId === draft.pageId;
}

export function keepPageAnswer(draft: AnswerWords & { answer?: SentAnswer; failed?: boolean }, save: () => void): void {
  const sent = draft.answer;
  if (!sent) return;
  sent.kept = ({ accepted }) => {
    if (draft.answer !== sent) return;
    delete draft.answer;
    if (!accepted) draft.failed = true;
    else if (sameWords(sent, draft)) {
      draft.text = "";
      delete draft.pageId;
    }
    save();
  };
}

interface Composer {
  words(): AnswerWords;
  clear(): void;
  changed(): void;
  settled(accepted: boolean): void;
  failed(reason: string | null, retry: () => void): void;
}

async function deliver(sent: SentAnswer, text: string): Promise<void> {
  let accepted = false, reason: string | null = t("backend.questionGone");
  try { accepted = await sent.question(text); }
  catch (error) { reason = cardFailureReason(error) ?? null; }
  const finish = sent.live ?? sent.kept;
  delete sent.live;
  delete sent.kept;
  finish?.({ accepted, reason });
}

export function pageAnswers(thread: HTMLElement, composer: Composer) {
  let current: SentAnswer | undefined;
  function restore(sent?: SentAnswer): void {
    if (current) delete current.live;
    current = sent;
    if (!sent) return;
    sent.live = ({ accepted, reason }) => {
      current = undefined;
      if (accepted) {
        if (sameWords(sent, composer.words())) composer.clear();
      } else composer.failed(reason, () => submit(sent.question, sent.text));
      composer.settled(accepted);
      composer.changed();
    };
  }
  function submit(question: SentAnswer["question"], text: string): void {
    if (current) return;
    const sent = { question, words: composer.words(), text };
    restore(sent);
    composer.changed();
    void deliver(sent, text);
  }
  return {
    restore,
    get pending() { return current; },
    send(pageId: string, text: string): boolean {
      if (current) return true;
      const question = pageAnswerFor(thread, pageId);
      if (!question) return false;
      submit(question, text);
      return true;
    },
  };
}
