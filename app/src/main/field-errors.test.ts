// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";
import { createRules, rulesHTML } from "./safety-rules";
import { createMessaging, messagingHTML } from "./messaging";

vi.mock("./api", () => ({
  core: async () => ({ rules: [{ id: 1, action: "Send", verdict: "ask", position: 1 }] }),
  telegramStatus: async () => ({ connected: false, bot: null }),
  telegramConnect: async () => ({ ok: false, reason: "invalid_token" }),
}));

const root = document.createElement("div");
const field = (id: string) => root.querySelector<HTMLInputElement>("#" + id)!;
const invalid = (id: string) => [field(id).hasAttribute("aria-invalid"), field(id).closest(".field")!.hasAttribute("data-invalid")];

test("editing a rule clears only its own explanation and invalid state", async () => {
  const rules = createRules({ visible: () => true, redraw: () => { root.innerHTML = rulesHTML(rules.view()); } });
  await rules.load();
  const click = (name: string) => rules.click(root.querySelector(`[data-rule="${name}"]`)!);
  click("edit");
  field("rule-edit").value = "";
  rules.input(field("rule-edit"));
  click("save");
  click("add");
  expect(root.querySelectorAll('[role="alert"]')).toHaveLength(2);
  expect(invalid("rule-new")).toEqual([true, true]);
  rules.input(field("rule-new"));
  expect(invalid("rule-new")).toEqual([false, false]);
  expect(invalid("rule-edit")).toEqual([true, true]);
  expect(root.querySelectorAll('[role="alert"]')).toHaveLength(1);
  rules.input(field("rule-edit"));
  expect(invalid("rule-edit")).toEqual([false, false]);
  expect(root.querySelector('[role="alert"]')).toBeNull();
});

test("editing a refused token clears its alert, invalid field edge and accessibility state", async () => {
  const channel = createMessaging({ visible: () => true, redraw: () => { root.innerHTML = messagingHTML(channel.view()); } });
  await channel.load();
  field("msg-token").value = "example";
  channel.input(field("msg-token"));
  channel.click(root.querySelector('[data-msg="connect"]')!);
  await vi.waitFor(() => expect(invalid("msg-token")).toEqual([true, true]));
  channel.input(field("msg-token"));
  expect(invalid("msg-token")).toEqual([false, false]);
  expect(field("msg-token").closest(".msg")!.querySelector('[role="alert"]')).toBeNull();
  expect(root.querySelector('[data-msg-kind="slack"] [role="alert"]')).toBeTruthy();
  channel.reset();
});
