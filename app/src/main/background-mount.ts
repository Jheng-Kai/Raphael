import { type Asker, type BackgroundQuestions, createBackgroundQuestions } from "./background-questions";

export interface BackgroundQuestionsMount {
  memberId: number;
  asker(): Asker;
  changed(): void;
}

interface Mounted {
  questions: BackgroundQuestions;
  current: BackgroundQuestionsMount;
}

const mounted = new WeakMap<HTMLElement, Mounted>();

export function mountBackgroundQuestions(slot: HTMLElement, o: BackgroundQuestionsMount): BackgroundQuestions {
  let entry = mounted.get(slot);
  if (!entry) {
    const made: Mounted = {
      current: o,
      questions: createBackgroundQuestions({
        memberId: () => made.current.memberId,
        asker: () => made.current.asker(),
        changed: () => made.current.changed(),
      }),
    };
    entry = made;
    mounted.set(slot, entry);
    slot.replaceChildren(entry.questions.element);
  } else if (entry.current.memberId !== o.memberId) {
    entry.current = o;
    entry.questions.reset();
  } else {
    entry.current = o;
    entry.questions.redraw();
  }
  void entry.questions.load();
  return entry.questions;
}
