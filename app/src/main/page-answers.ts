import { cardFailureReason } from "./card";
import { t } from "./i18n";
import { pageAnswerFor } from "./owner-questions";

interface AnswerWords {
  text: string;
  pageId?: string;
}

export interface SentAnswer {
  question: NonNullable<ReturnType<typeof pageAnswerFor>>;
  words: AnswerWords;
  failure?: { reason: string | null; closed?: boolean };
  live?: () => void;
  kept?: () => void;
}

function sameWords(sent: SentAnswer, draft: AnswerWords): boolean {
  return sent.words.text === draft.text && sent.words.pageId === draft.pageId;
}

export function keepPageAnswer(draft: AnswerWords & { answer?: SentAnswer }, save: () => void): void {
  const sent = draft.answer;
  if (!sent || sent.failure) return;
  sent.kept = () => {
    if (draft.answer !== sent) return;
    if (!sent.failure) delete draft.answer;
    if (!sent.failure && sameWords(sent, draft)) {
      draft.text = "";
      delete draft.pageId;
    }
    save();
  };
}

interface Composer {
  words(): AnswerWords;
  answerText(): string | null;
  clear(): void;
  changed(): void;
  settled(refresh: boolean): void;
  failed(reason: string | null, retry?: () => void): void;
}

async function deliver(sent: SentAnswer, text: string): Promise<void> {
  try {
    if (!await sent.question.submit(text)) sent.failure = { reason: null, closed: true };
  } catch (error) { sent.failure = { reason: cardFailureReason(error) ?? null }; }
  const finish = sent.live ?? sent.kept;
  delete sent.live;
  delete sent.kept;
  finish?.();
}

export function pageAnswers(thread: HTMLElement, composer: Composer) {
  let current: SentAnswer | undefined, closedQuestion: string | undefined;
  function showFailure(sent: SentAnswer): void {
    if (sent.failure?.closed) {
      closedQuestion = sent.question.id;
      composer.failed(t("backend.questionGone"));
      return;
    }
    composer.failed(sent.failure!.reason, () => {
      const text = composer.answerText();
      if (text) submit(sent.question, text);
      else restore(sent);
    });
  }
  function restore(sent?: SentAnswer): void {
    if (current) delete current.live;
    current = sent;
    if (!sent) return;
    if (sent.failure) return showFailure(sent);
    sent.live = () => {
      if (!sent.failure) {
        closedQuestion = sent.question.id;
        current = undefined;
        if (sameWords(sent, composer.words())) composer.clear();
      } else showFailure(sent);
      composer.settled(!sent.failure || !!sent.failure.closed);
      composer.changed();
    };
  }
  function submit(question: SentAnswer["question"], text: string): void {
    if (current && !current.failure) return;
    const sent = { question, words: composer.words() };
    restore(sent);
    composer.changed();
    void deliver(sent, text);
  }
  return {
    restore,
    dismiss() { if (current?.failure) current = undefined; },
    get sent() { return current; },
    get pending() { return !!current && !current.failure; },
    send(pageId: string, text: string): boolean {
      if (current && !current.failure) return true;
      const question = pageAnswerFor(thread, pageId);
      if (!question || question.id === closedQuestion) return false;
      submit(question, text);
      return true;
    },
  };
}
