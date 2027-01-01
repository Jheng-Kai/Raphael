import type { agentHistoryList, AgentHistoryQuery } from "../api";
import { mergeTurns, oldestId, refreshTurns, threadOrder } from "../conversation";
import { sameWire } from "../thread-render";
import { TranscriptWindow, TRANSCRIPT_WINDOW } from "../transcript-window";
import type { AgentTurn } from "../types";

export const PAGE_SIZE = 50;

export type HistoryPage = Awaited<ReturnType<typeof agentHistoryList>>;

export class HistoryRange {
  before?: number;
  after = 0;
  more = false;
  browsing = false;

  rows(page: HistoryPage, retracted: (turn: AgentTurn) => boolean): AgentTurn[] {
    const first = page.delta ? this.before : undefined;
    const last = page.has_more ? page.next_after_id : undefined;
    return page.turns.filter(turn => (first === undefined || turn.id >= first) && (last === undefined || turn.id <= last)
      && !retracted(turn));
  }

  through(id: number, page: HistoryPage, retracted: (turn: AgentTurn) => boolean): AgentTurn[] {
    this.after = id;
    this.browsing = this.more = true;
    return this.apply([], { before_id: id + 1 }, page, this.rows(page, retracted));
  }

  apply(loaded: AgentTurn[], query: AgentHistoryQuery, page: HistoryPage, got: AgentTurn[]): AgentTurn[] {
    if (query.before_id !== undefined) {
      const first = oldestId(page.turns);
      this.before = page.turns.length === PAGE_SIZE && first !== undefined && first < query.before_id ? first : undefined;
      return mergeTurns(loaded, got);
    }
    if (page.delta) {
      this.after = page.next_after_id ?? Math.max(this.after, ...page.turns.map(turn => turn.id));
      this.more = !!page.has_more;
      if (!this.more) this.browsing = false;
      const removed = new Set(page.removed_ids);
      const updates = new Map(got.map(turn => [turn.id, turn]));
      return mergeTurns(loaded.filter(turn => !removed.has(turn.id)).map(turn => updates.get(turn.id) ?? turn), got);
    }
    this.after = Math.max(0, ...page.turns.map(turn => turn.id));
    const target = query.around_id;
    if (target !== undefined) {
      const earlier = page.turns.filter(turn => turn.id <= target);
      this.before = earlier.length === PAGE_SIZE ? oldestId(earlier) : undefined;
      this.more = page.turns.length - earlier.length === PAGE_SIZE;
      this.browsing = this.more;
      return threadOrder(got);
    }
    this.more = false;
    this.browsing = false;
    const next = refreshTurns(loaded, got, PAGE_SIZE);
    if (!next.keptOlder) this.before = page.turns.length === PAGE_SIZE || page.trimmed ? oldestId(page.turns) : undefined;
    return next.turns;
  }
}

export class PagedTranscript extends TranscriptWindow {
  constructor(private readonly hasMore: () => boolean, private readonly readMore: () => Promise<void>, private readonly draw: () => void) {
    super();
  }

  override get after(): number { return super.after || Number(this.hasMore()); }

  override focus(key: string, keys?: string[]): boolean {
    if (keys && !this.hasMore() && keys.slice(-TRANSCRIPT_WINDOW.initial).includes(key)) {
      return super.focus(keys[keys.length - 1]!, keys);
    }
    return super.focus(key, keys);
  }

  override later(): boolean {
    const moved = super.after > 0 && super.later();
    if (super.after < TRANSCRIPT_WINDOW.step && this.hasMore()) void this.extend(!moved);
    return moved;
  }

  private async extend(waiting: boolean): Promise<void> {
    const edge = this.snapshot().end;
    await this.readMore();
    if (waiting && edge !== undefined && this.snapshot().end === edge && super.after && super.later()) this.draw();
  }
}

export class TurnRevisions {
  private readonly revisions = new WeakMap<AgentTurn, number>();
  private readonly versions = new Map<number, { turn: AgentTurn; revision: number }>();
  private revision = 0;

  source(turn: AgentTurn): AgentTurn | number { return this.revisions.get(turn) ?? turn; }

  stamp(items: AgentTurn[]): string {
    const ids = new Set(items.map(turn => turn.id));
    for (const id of this.versions.keys()) if (!ids.has(id)) this.versions.delete(id);
    return items.map(turn => {
      let revision = this.revisions.get(turn);
      if (revision === undefined) {
        const previous = this.versions.get(turn.id);
        revision = previous && sameWire(previous.turn, turn) ? previous.revision : ++this.revision;
        this.revisions.set(turn, revision);
        this.versions.set(turn.id, { turn, revision });
      }
      return `${turn.id}:${revision}:${turn.messages?.length ?? 0}`;
    }).join(",");
  }
}
