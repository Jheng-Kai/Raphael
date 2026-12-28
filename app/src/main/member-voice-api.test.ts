import { expect, test, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: class { readonly id = 93; constructor(readonly onmessage: (speech: string) => void) {} } }));
import { agentAskText, agentRetract, agentSendNow, composerVoice } from "./api";

test("one recording channel keeps the address of a private conversation across both edges", async () => {
  for (const memberId of [3, 0]) {
    const target = { memberId, conversationId: 32 };
    const receive = vi.fn(), voice = composerVoice(receive, target);
    await voice("start");
    expect(invoke).toHaveBeenLastCalledWith("window_hotkey", {
      kind: "agent_down", ...target, composer: { id: 93, draft: expect.objectContaining({ onmessage: receive }) },
    });
    await voice("up");
    expect(invoke).toHaveBeenLastCalledWith("window_hotkey", { kind: "agent_up", ...target, composer: { id: 93 } });
  }
});

test("typed requests carry correlation, replacement and quote separately from the text", async () => {
  const quote = { text: "Selected passage", author: "Teacher" };
  await agentAskText("Explain", [], 3, { requestId: "one", replaceTurnId: 17, quote });
  expect(invoke).toHaveBeenLastCalledWith("agent_ask_text", { text: "Explain", memberId: 3, requestId: "one", replaceTurnId: 17, quote });
  await agentRetract("one", 3, 18);
  expect(invoke).toHaveBeenLastCalledWith("agent_retract", { sessionId: "one", memberId: 3, turnId: 18 });
});

test("send now names the queued message, its member and its turn in one core call", async () => {
  await agentSendNow("queued-b", 3, 12);
  expect(invoke).toHaveBeenLastCalledWith("core_call", { method: "agent.history.send_now", params: { session_id: "queued-b", member_id: 3, turn_id: 12 } });
});

test("asking for a draft and moving the meter only name the recording", async () => {
  const voice = composerVoice(vi.fn(), { memberId: 3, conversationId: 32 });
  for (const visible of [false, true]) {
    await voice(visible ? "visible" : "hidden");
    expect(invoke).toHaveBeenLastCalledWith("window_hotkey", { composer: { id: 93, visible } });
  }
  await voice("keep");
  expect(invoke).toHaveBeenLastCalledWith("window_hotkey", { composer: { id: 93, keep: true } });
});

test("a box sends only its own reply channel and id through the window voice command", async () => {
  const receive = vi.fn();
  const voice = composerVoice(receive);
  await voice("start");
  expect(invoke).toHaveBeenLastCalledWith("window_hotkey", {
    kind: "agent_down", composer: { id: 93, draft: expect.objectContaining({ id: 93, onmessage: receive }) },
  });
  for (const [edge, kind] of [["up", "agent_up"], ["down", "agent_down"], ["cancel", "cancel"]] as const) {
    await voice(edge);
    expect(invoke).toHaveBeenLastCalledWith("window_hotkey", { kind, composer: { id: 93 } });
  }
});
