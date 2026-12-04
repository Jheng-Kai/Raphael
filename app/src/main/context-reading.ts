import type { ContextRequest, ConversationContext } from "./usage-analytics-types";

export interface ContextReading {
  read(conversation: number | undefined, stamp: string): void;
  current(): ContextRequest | null | undefined;
}

export function createContextReading(o: {
  usageContext(conversation: number): Promise<ConversationContext>;
  changed?(): void;
}): ContextReading {
  let shown: ContextRequest | null | undefined = null, conversation: number | undefined, stamp = "", asked = 0;
  const show = (next: ContextRequest | null | undefined): void => { shown = next; o.changed?.(); };
  return {
    current: () => shown,
    read(next, nextStamp) {
      if (next === conversation && nextStamp === stamp) return;
      if (next !== conversation) show(next === undefined ? null : undefined);
      conversation = next;
      stamp = nextStamp;
      const mine = ++asked;
      if (next === undefined) return;
      void o.usageContext(next).then((reading) => {
        if (mine !== asked || reading.conversation_id !== conversation) return;
        show(reading.request);
      }, () => {
        if (mine !== asked || shown !== undefined) return;
        show(null);
      });
    },
  };
}
