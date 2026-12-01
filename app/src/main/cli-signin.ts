import * as api from "./api";
import { CLIS } from "./cli-brains";
import { RERUNNABLE, type SigninPhase } from "./timeline";
import type { AgentTurn, CliBrainId } from "./types";

const POLL_MS = 1500;
const GIVE_UP_MS = 10 * 60_000;

export function signinRetry(turn: AgentTurn): { kind: "core" } | { kind: "ask" } {
  return turn.task && RERUNNABLE.has(turn.task.state) ? { kind: "core" } : { kind: "ask" };
}

export interface CliSigninHost {
  phases: Map<number, SigninPhase>;
  redraw(): void;
  retry(turnId: number): Promise<void>;
  read?(): ReturnType<typeof api.brainsCli>;
}

export function createCliSignin(host: CliSigninHost) {
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  const read = host.read ?? (() => api.brainsCli());
  const stop = (turnId: number): void => {
    const timer = timers.get(turnId);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(turnId);
  };
  const settle = (turnId: number, phase: SigninPhase | null): void => {
    stop(turnId);
    if (phase) host.phases.set(turnId, phase); else host.phases.delete(turnId);
    host.redraw();
  };

  async function follow(turnId: number, cli: CliBrainId, startedAt: number): Promise<void> {
    if (host.phases.get(turnId) !== "waiting") return;
    let row;
    try { row = (await read()).clis.find((item) => item.id === cli); } catch { row = undefined; }
    if (host.phases.get(turnId) !== "waiting") return;
    if (row && !row.signing_in) {
      if (row.login_result === "done") {
        settle(turnId, "done");
        try { await host.retry(turnId); } finally { settle(turnId, null); }
      } else settle(turnId, row.login_result === "stopped" ? "stopped" : null);
      return;
    }
    if (Date.now() - startedAt > GIVE_UP_MS) {
      void api.brainsCliLogin(cli, { cancel: true }).catch(() => undefined);
      settle(turnId, null);
      return;
    }
    timers.set(turnId, setTimeout(() => void follow(turnId, cli, startedAt), POLL_MS));
  }

  return {
    async start(turnId: number, cli: CliBrainId): Promise<void> {
      if (host.phases.get(turnId) === "waiting") return;
      settle(turnId, "waiting");
      try {
        await api.brainsCliLogin(cli, { again: true });
      } catch {
        settle(turnId, "stopped");
        return;
      }
      timers.set(turnId, setTimeout(() => void follow(turnId, cli, Date.now()), POLL_MS));
    },
    async cancel(turnId: number, cli: CliBrainId): Promise<void> {
      settle(turnId, null);
      await api.brainsCliLogin(cli, { cancel: true }).catch(() => undefined);
    },
    async install(cli: CliBrainId): Promise<void> {
      const known = CLIS.find((item) => item.id === cli);
      if (known) await api.openExternalUrl(known.install).catch(() => undefined);
    },
    dispose(): void { for (const turnId of [...timers.keys()]) stop(turnId); },
  };
}
