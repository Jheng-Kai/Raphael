import { agentHistoryList } from "../api";
import { pageCardsHTML } from "../page-card";
import type { ThreadLine } from "../thread-diff";
import type { TranscriptWindow } from "../transcript-window";
import type { AgentTurn } from "../types";
import type { HistoryPage } from "./agent-history";

export interface LibraryPage { id: string; title: string; conversation?: number; turn?: number }

export class LibraryVisit {
  spoke = false;
  private source?: AgentTurn;

  constructor(
    readonly page: LibraryPage,
    readonly member: number,
    readonly conversation: number | undefined,
    readonly window: ReturnType<TranscriptWindow["snapshot"]>,
    readonly top: number,
    readonly bottom: boolean,
    readonly anchor?: number,
  ) {}

  get destination(): number | undefined { return this.page.conversation ?? this.conversation; }

  get revision(): number | undefined { return this.source?.pages?.find(item => item.id === this.page.id)?.rev; }

  refresh(page: HistoryPage): void {
    if (this.page.turn !== undefined && page.removed_ids?.includes(this.page.turn)) this.source = undefined;
    else this.source = page.turns.find(item => item.id === this.page.turn) ?? this.source;
  }

  async readCard(turns: AgentTurn[]): Promise<void> {
    const id = this.page.turn;
    if (id === undefined) return;
    this.source = turns.find(turn => turn.id === id);
    if (this.source) return;
    const result = await agentHistoryList({ member_id: this.member, conversation_id: this.destination, before_id: id + 1, limit: 1 });
    this.source ??= result.turns.find(turn => turn.id === id);
  }

  keepCard(lines: ThreadLine[], mounted: AgentTurn[], turns: AgentTurn[]): void {
    const { turn, id } = this.page;
    this.source = turns.find(item => item.id === turn) ?? this.source;
    if (!this.source || mounted.some(item => item.id === turn)) return;
    const pages = this.source.pages?.filter(page => page.id === id);
    if (pages?.length) lines.push({ key: `library:${id}`, html: `<li hidden>${pageCardsHTML({ ...this.source, pages })}</li>` });
  }
}
