export type Stage = "transcribing" | "cleaning" | "done";

export interface ProgressReport {
  stage: Stage;
  done: number;
  total: number;
  audioSeconds: number;
}

export const ARC = {
  transcribing: [0, 0.6],
  cleaning: [0.6, 0.95],
} as const;

export const expectedCleanupSeconds = (audioSeconds: number): number =>
  1.5 + 0.02 * (Number.isFinite(audioSeconds) && audioSeconds > 0 ? audioSeconds : 0);

export function cleaningEstimate(t: number, expected: number): number {
  if (!(t > 0)) return 0;
  return 1 - Math.pow(0.1, t / expected);
}

const FOLLOW = 0.12;

const ORDER: Record<Stage, number> = { transcribing: 0, cleaning: 1, done: 2 };

export class ProgressArc {
  private stage: Stage | null = null;
  private counted = 0;
  private cleaningFor = 0;
  private expected = expectedCleanupSeconds(0);
  private value = 0;

  get active(): boolean {
    return this.stage !== null;
  }

  get currentStage(): Stage | null {
    return this.stage;
  }

  get fraction(): number {
    return this.stage === null ? 0 : this.value;
  }

  report(r: ProgressReport): void {
    if (this.stage !== null && ORDER[r.stage] < ORDER[this.stage]) return;
    const entering = this.stage !== r.stage;
    this.stage = r.stage;
    if (r.stage === "transcribing") {
      const total = Number.isFinite(r.total) && r.total > 0 ? r.total : 0;
      const done = Number.isFinite(r.done) && r.done > 0 ? Math.min(r.done, total) : 0;
      const share = total === 0 ? 1 : done / total;
      this.counted = Math.max(this.counted, ARC.transcribing[0] + (ARC.transcribing[1] - ARC.transcribing[0]) * share);
    } else if (r.stage === "cleaning") {
      if (entering) {
        this.cleaningFor = 0;
        this.expected = expectedCleanupSeconds(r.audioSeconds);
      }
    } else {
      this.value = 1;
    }
  }

  reset(): void {
    this.stage = null;
    this.counted = 0;
    this.cleaningFor = 0;
    this.value = 0;
  }

  private target(): number {
    switch (this.stage) {
      case null:
        return 0;
      case "transcribing":
        return this.counted;
      case "cleaning": {
        const share = cleaningEstimate(this.cleaningFor, this.expected);
        const [from, to] = ARC.cleaning;
        return Math.max(this.counted, from + (to - from) * share);
      }
      case "done":
        return 1;
    }
  }

  advance(dt: number): void {
    if (this.stage === null || !(dt > 0)) return;
    if (this.stage === "cleaning") this.cleaningFor += dt;
    const target = this.target();
    const next = this.value + (target - this.value) * (1 - Math.exp(-dt / FOLLOW));
    this.value = Math.min(1, Math.max(this.value, next));
  }
}
