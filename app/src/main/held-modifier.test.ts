import { expect, test } from "vitest";
import { emptyHotkeyState, reduceHotkey, type WindowHotkey } from "./window-hotkeys";

const bindings = {
  dictation_keys: ["AltRight"], paste_last_keys: ["AltRight+V"], agent_keys: ["AltRight+Space"], tidy_keys: ["AltRight+T"],
};

function held(keys: string[], agent = bindings.agent_keys): WindowHotkey[] {
  let state = emptyHotkeyState();
  const sent: WindowHotkey[] = [];
  const press = (code: string, type: "keydown" | "keyup"): void => {
    const result = reduceHotkey(state, { code, type, repeat: false, altGraph: false }, { ...bindings, agent_keys: agent }, false, true);
    state = result.state;
    sent.push(...result.actions);
  };
  press("AltRight", "keydown");
  for (const code of keys) press(code, "keydown");
  for (const code of keys) press(code, "keyup");
  press("AltRight", "keyup");
  return sent;
}

test.each(["ArrowLeft", "Backspace", "Minus", "ShiftLeft+ArrowLeft"])("the dictation key held for %s is no tap of it", keys => {
  for (const agent of [bindings.agent_keys, ["F9"], []]) {
    expect(held(keys.split("+"), agent)).toEqual(["dictation_prefix_down", "dictation_prefix_used", "dictation_prefix_up"]);
  }
});

test("a tap of the dictation key is told on its release, whatever key asks Raphael", () => {
  for (const agent of [bindings.agent_keys, ["F9"], []]) {
    expect(held([], agent)).toEqual(["dictation_prefix_down", "dictation_prefix_up"]);
  }
});

test("the app's own chords still answer while the dictation key is held", () => {
  expect(held(["Space"])).toEqual(["dictation_prefix_down", "agent_down", "agent_up", "dictation_prefix_up"]);
  expect(held(["KeyV"])).toEqual(["dictation_prefix_down", "paste_last", "dictation_prefix_up"]);
});
