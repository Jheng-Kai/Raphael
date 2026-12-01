export type ClearedData = "dictation" | "conversation";

export class Cleared {
  private readonly handlers = new Set<{ what: ClearedData; forget: () => void }>();

  on(what: ClearedData, forget: () => void): () => void {
    const handler = { what, forget };
    this.handlers.add(handler);
    return () => void this.handlers.delete(handler);
  }

  say(what: ClearedData): void {
    for (const handler of [...this.handlers]) {
      if (handler.what !== what) continue;
      try {
        handler.forget();
      } catch (err) {
        console.warn("cleared: a page could not forget what was cleared", err);
      }
    }
  }
}
