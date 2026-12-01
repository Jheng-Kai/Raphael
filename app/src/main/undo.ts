import { t } from "./i18n";

import { describeError } from "./format";

export const UNDO_MS = 10_000;

export interface Notifier {
  show(message: string, undo?: () => void): void;
  hide(): void;
}

export interface UndoableAction {
  message: string;
  commit: () => void | Promise<void>;
  restore: () => void;
  failure?: (err: unknown) => string;
}

export class Undoable {
  private current: { action: UndoableAction; timer: ReturnType<typeof setTimeout> } | null = null;

  constructor(private readonly notifier: Notifier) {}

  begin(action: UndoableAction): void {
    this.flush();
    this.notifier.show(action.message, () => this.undo());
    this.current = { action, timer: setTimeout(() => this.flush(), UNDO_MS) };
  }

  undo(): void {
    const current = this.current;
    if (!current) return;
    clearTimeout(current.timer);
    this.current = null;
    this.notifier.hide();
    current.action.restore();
  }

  flush(): void {
    const current = this.current;
    if (!current) return;
    clearTimeout(current.timer);
    this.current = null;
    this.notifier.hide();
    const fail = (err: unknown): void => {
      current.action.restore();
      this.notifier.show(current.action.failure?.(err) ?? t("undo.001", { p0: () => describeError(err) }));
    };
    try {
      const result = current.action.commit();
      if (result instanceof Promise) result.catch(fail);
    } catch (err) {
      fail(err);
    }
  }
}

export class Deletions {
  private clock = 0;
  private readonly confirmed = new Map<number, number>();

  startRead(): number {
    return this.clock;
  }

  confirm(id: number): void {
    this.confirmed.set(id, ++this.clock);
  }

  filter<T extends { id: number }>(read: number, found: readonly T[]): T[] {
    return found.filter((item) => (this.confirmed.get(item.id) ?? 0) <= read);
  }
}

export function debounce<A extends unknown[]>(
  fn: (...args: A) => void,
  ms: number,
): ((...args: A) => void) & { cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wrapped = (...args: A): void => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      fn(...args);
    }, ms);
  };
  wrapped.cancel = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };
  return wrapped;
}
