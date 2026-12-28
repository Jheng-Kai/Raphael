import { vi } from "vitest";
import type { composerVoice, ComposerVoiceEvent } from "../api";

export function recording() {
  let report!: (event: ComposerVoiceEvent) => void;
  const edge = vi.fn<ReturnType<typeof composerVoice>>().mockResolvedValue(undefined);
  return {
    edge,
    open(receive: typeof report) { report = receive; return edge; },
    close() { report?.({ phase: "cancelled" }); },
    send(event: ComposerVoiceEvent) { report(event); },
  };
}
