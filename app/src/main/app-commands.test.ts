import { expect, test, vi } from "vitest";
import { appCommandOf, runAppCommand, sentAsMessage } from "./app-commands";

test("an app command is the whole draft, in any case, with spaces around it and nothing else", () => {
  expect(appCommandOf("/usage")).toBe("usage");
  expect(appCommandOf("  /USAGE \n")).toBe("usage");
  expect(appCommandOf("/usage please")).toBeNull();
  expect(appCommandOf("usage")).toBeNull();
  expect(appCommandOf("/use")).toBeNull();
  expect(appCommandOf("/review")).toBeNull();
  expect(appCommandOf("/constructor")).toBeNull();
  expect(appCommandOf(" /Compact ")).toBe("compact");
  expect(appCommandOf("/compact now")).toBeNull();
  expect(appCommandOf("/Skill-Doctor")).toBe("skill-doctor");
  expect(appCommandOf("/skill-")).toBeNull();
});

test("/usage opens Settings › 用量", () => {
  const go = vi.fn(), send = vi.fn(), skillReport = vi.fn();
  runAppCommand("usage", { go, send, skillReport });
  expect(go).toHaveBeenCalledExactlyOnceWith("settings", "usage");
  expect(send).not.toHaveBeenCalled();
});

test("/compact is sent to the member's conversation as the message /compact, and opens nothing", () => {
  const go = vi.fn(), send = vi.fn(), skillReport = vi.fn();
  runAppCommand("compact", { go, send, skillReport });
  expect(send).toHaveBeenCalledExactlyOnceWith("/compact");
  expect(go).not.toHaveBeenCalled();
  expect([sentAsMessage("compact"), sentAsMessage("usage")]).toEqual([true, false]);
});

test("/skill-doctor shows the skill report in the conversation, and sends and opens nothing", () => {
  const go = vi.fn(), send = vi.fn(), skillReport = vi.fn();
  runAppCommand("skill-doctor", { go, send, skillReport });
  expect(skillReport).toHaveBeenCalledOnce();
  expect([go.mock.calls, send.mock.calls, sentAsMessage("skill-doctor")]).toEqual([[], [], false]);
});
