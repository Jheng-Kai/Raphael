import { expect, test, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: class { constructor(readonly onmessage: (speech: string) => void) {} } }));
import { agentAskText, agentRetract, agentSendNow, agentVoice, agentVoiceDraft } from "./api";

test("the composer carries its member through the main-window voice command", async () => {
  await agentVoice("down", 3, 32);
  expect(invoke).toHaveBeenLastCalledWith("window_hotkey", { kind: "agent_down", memberId: 3, conversationId: 32 });
  await agentVoice("up", 3, 32);
  expect(invoke).toHaveBeenLastCalledWith("window_hotkey", { kind: "agent_up", memberId: 3, conversationId: 32 });
  await agentVoice("down", 0, 2);
  expect(invoke).toHaveBeenLastCalledWith("window_hotkey", { kind: "agent_down", memberId: 0, conversationId: 2 });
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

test("a page draft requests only the transcript for its conversation", async () => {
  const receive = vi.fn();
  await agentVoiceDraft(3, 32, receive);
  expect(invoke).toHaveBeenLastCalledWith("agent_voice_composed", {
    memberId: 3, conversationId: 32, text: "", draft: expect.objectContaining({ onmessage: receive }),
  });
});
