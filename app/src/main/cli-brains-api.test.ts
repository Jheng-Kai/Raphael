import { expect, test, vi } from "vitest";
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn(async () => ({})) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: class {} }));
import { brainsCli, brainsCliLogin } from "./api";

test("CLI discovery crosses only the named main-window RPC", async () => {
  invoke.mockResolvedValueOnce({ clis: [] });
  expect(await brainsCli()).toEqual({ clis: [] });
  expect(invoke).toHaveBeenLastCalledWith("core_call", { method: "brains.cli", params: {} });
});
test("an explicit CLI retry asks the shell for a fresh reading without sending any credentials", async () => {
  invoke.mockResolvedValueOnce({ clis: [] });
  expect(await brainsCli(true)).toEqual({ clis: [] });
  expect(invoke).toHaveBeenLastCalledWith("core_call", { method: "brains.cli", params: { refresh: true } });
});
test("login sends only the selected CLI id", async () => {
  invoke.mockResolvedValueOnce({ started: true });
  expect(await brainsCliLogin("claude")).toEqual({ started: true });
  expect(invoke).toHaveBeenLastCalledWith("core_call", { method: "brains.cli_login", params: { id: "claude" } });
});
test("a sign-in that ran out is started again, and the one this app started can be cancelled, through the same method", async () => {
  invoke.mockResolvedValueOnce({ started: true });
  await brainsCliLogin("claude", { again: true });
  expect(invoke).toHaveBeenLastCalledWith("core_call", { method: "brains.cli_login", params: { id: "claude", again: true } });
  invoke.mockResolvedValueOnce({ started: true });
  await brainsCliLogin("codex", { cancel: true });
  expect(invoke).toHaveBeenLastCalledWith("core_call", { method: "brains.cli_login", params: { id: "codex", cancel: true } });
});
