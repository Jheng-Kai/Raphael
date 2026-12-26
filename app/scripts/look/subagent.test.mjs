// @vitest-environment happy-dom
import fixture from "./fixture.json";
import { afterEach, expect, it, vi } from "vitest";
import { subagentConversation } from "../../src/main/api";
import { delegateGroupHTML } from "../../src/main/delegate-line";
import { setLocale } from "../../src/main/i18n";
import { openMemberConversation } from "../../src/main/subagent-chat";
import { checkRendered } from "./checks.mjs";
import { installMock } from "./mock-ipc.js";
import scenes from "./scenes/delegate.mjs";

vi.mock("../../src/main/api", async original => ({ ...await original(), subagentConversation: vi.fn() }));

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  subagentConversation.mockReset();
});

it.each(scenes)("draws and checks $name through the conversation reads", async scene => {
  setLocale("zh-TW");
  const target = {};
  const { data } = installMock(fixture, scene, target);
  const call = (method, params) => target.__TAURI_INTERNALS__.invoke("core_call", { method, params });
  const { turns } = await call("agent.history.list", { member_id: 0, conversation_id: data.turns[0].conversation_id });
  expect(turns).toHaveLength(1);
  expect(turns[0].delegates[0]).not.toHaveProperty("goal");
  subagentConversation.mockImplementation((conversation_id, turn_id, task_id) => call("agent.history.subagent", { conversation_id, turn_id, task_id }));
  const host = document.createElement("div");
  host.className = "ra-col";
  document.body.append(host);
  host.innerHTML = delegateGroupHTML(turns[0]);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 40));
  vi.spyOn(Element.prototype, "checkVisibility").mockReturnValue(true);
  const press = scene.steps.find(step => step.action === "click");
  if (!press) {
    expect(checkRendered(scene.name).check).toBe(scene.name);
    expect(subagentConversation).not.toHaveBeenCalled();
    host.querySelector(".event-count").remove();
    expect(() => checkRendered(scene.name)).toThrow(/count opens/);
    return;
  }
  const view = openMemberConversation(host, host.querySelector(press.selector), () => turns,
    () => ({ name: "June", face: "<i class=av></i>", accent: "var(--accent)" }), null, () => undefined, () => {});
  try {
    await vi.waitFor(() => expect(host.querySelector("[data-subagent-steps]")).toBeTruthy());
    expect(subagentConversation).toHaveBeenCalledTimes(1);
    const { number } = checkRendered(scene.name);
    const asked = view.el.querySelector("[data-subagent-asked]").textContent;
    expect(asked).toContain(data.delegateSample.goals[number - 1]);
    expect(asked).toContain(data.delegateSample.context);
    if (scene.name === "subagent-waiting") {
      const { questions } = await call("background.questions.list", { member_id: 0 });
      expect(questions[0].task_id).toBe(turns[0].delegates[number - 1].task_id);
    }
    view.el.querySelector(".subagent-pill b").remove();
    expect(() => checkRendered(scene.name)).toThrow(/member heads/);
  } finally {
    view.close();
  }
});
