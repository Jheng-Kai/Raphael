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
  runAppCommand("usage", { go, send, skillReport, sideChat: vi.fn() });
  expect(go).toHaveBeenCalledExactlyOnceWith("settings", "usage");
  expect(send).not.toHaveBeenCalled();
});

test("/compact is sent to the member's conversation as the message /compact, and opens nothing", () => {
  const go = vi.fn(), send = vi.fn(), skillReport = vi.fn();
  runAppCommand("compact", { go, send, skillReport, sideChat: vi.fn() });
  expect(send).toHaveBeenCalledExactlyOnceWith("/compact");
  expect(go).not.toHaveBeenCalled();
  expect([sentAsMessage("compact"), sentAsMessage("usage")]).toEqual([true, false]);
});

test("/skill-doctor shows the skill report in the conversation, and sends and opens nothing", () => {
  const go = vi.fn(), send = vi.fn(), skillReport = vi.fn();
  runAppCommand("skill-doctor", { go, send, skillReport, sideChat: vi.fn() });
  expect(skillReport).toHaveBeenCalledOnce();
  expect([go.mock.calls, send.mock.calls, sentAsMessage("skill-doctor")]).toEqual([[], [], false]);
});

test("a side command takes only the question following its own slash name", () => {
  const go = vi.fn(), send = vi.fn(), sideChat = vi.fn();
  for (const draft of ["/btw", " /BTW  Which file?\nWhich part?  "]) {
    expect(appCommandOf(draft)).toBe("btw");
    runAppCommand("btw", { go, send, sideChat, skillReport: vi.fn() }, draft);
  }
  expect(sideChat.mock.calls).toEqual([[undefined], ["Which file?\nWhich part?"]]);
  expect([go.mock.calls, send.mock.calls]).toEqual([[], []]);
  expect(["/btween", "/btw?", "Use /btw here"].map(text => appCommandOf(text))).toEqual([null, null, null]);
});
