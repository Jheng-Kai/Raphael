import { t } from "./i18n";

import { GB, MB, describeError, formatNumber } from "./format";
import type { MainEvent, ModelsStatus } from "./types";

export interface ModelsApi {
  status(): Promise<ModelsStatus>;
  ensure(names: string[]): Promise<{ ok: boolean }>;
}

export type ModelPhase =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "downloading"; done: number; total: number }
  | { kind: "installing" }
  | { kind: "ready" }
  | { kind: "failed"; reason: string };

const EXPECTED_BYTES: Record<string, number> = {
  "silero-vad": 2_313_101,
  "qwen3-asr": 878_702_423,
};

interface Seen {
  done: number;
  total: number;
}

export function downloadPhase(names: string[], seen: ReadonlyMap<string, Seen>): ModelPhase {
  let done = 0;
  let total = 0;
  let fetched = 0;
  for (const name of names) {
    const report = seen.get(name);
    const size = report?.total || EXPECTED_BYTES[name] || 0;
    const have = Math.min(report?.done ?? 0, size);
    done += have;
    total += size;
    if (report && report.total > 0 && report.done >= report.total) fetched++;
  }
  if (names.length > 0 && fetched === names.length) return { kind: "installing" };
  return { kind: "downloading", done, total };
}

export function formatProgress(done: number, total: number): string {
  if (total >= GB / 2) return `${formatNumber(done / GB, 1)} / ${formatNumber(total / GB, 1)} GB`;
  return `${formatNumber(done / MB)} / ${formatNumber(total / MB)} MB`;
}

export async function resumeModels(api: ModelsApi, warn: (message: string) => void): Promise<void> {
  const download = new ModelDownload(api);
  await download.start();
  const { phase } = download;
  if (phase.kind === "failed") warn(`could not fetch the speech models: ${phase.reason}`);
}

export class ModelDownload {
  private current: ModelPhase = { kind: "idle" };
  private running: Promise<void> | null = null;
  private names: string[] = [];
  private seen = new Map<string, Seen>();

  constructor(
    private readonly api: ModelsApi,
    private readonly onChange: (phase: ModelPhase) => void = () => {},
  ) {}

  get phase(): ModelPhase {
    return this.current;
  }

  start(): Promise<void> {
    if (this.running) return this.running;
    if (this.current.kind === "ready") return Promise.resolve();
    this.running = this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  handle(event: MainEvent): void {
    if (event.type !== "ModelProgress" || !this.names.includes(event.name)) return;
    if (this.current.kind !== "downloading" && this.current.kind !== "installing") return;
    this.seen.set(event.name, { done: event.done, total: event.total });
    this.set(downloadPhase(this.names, this.seen));
  }

  private async run(): Promise<void> {
    this.names = [];
    this.seen = new Map();
    this.set({ kind: "checking" });
    try {
      const { models } = await this.api.status();
      const missing = models.filter((m) => !m.ready).map((m) => m.name);
      if (missing.length === 0) {
        this.set({ kind: "ready" });
        return;
      }
      this.names = missing;
      this.set(downloadPhase(missing, this.seen));
      const { ok } = await this.api.ensure(missing);
      this.set(ok ? { kind: "ready" } : { kind: "failed", get reason() { return t("models.001"); } });
    } catch (err) {
      this.set({ kind: "failed", get reason() { return describeError(err); } });
    }
  }

  private set(phase: ModelPhase): void {
    this.current = phase;
    this.onChange(phase);
  }
}
