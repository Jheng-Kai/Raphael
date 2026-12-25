// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { dialogStops, trapDialogTab } from "./dialog-focus";

test("only rendered and enabled dialog controls take part in the focus loop", () => {
  const dialog = document.createElement("div");
  document.body.append(dialog);
  dialog.innerHTML = `<div style="display:none"><button>Hidden</button></div>
    <button disabled tabindex="0">Disabled</button><input type="hidden"><input tabindex="-1">
    <div inert><button>Inert</button></div><button style="visibility:hidden">Invisible</button>
    <input id="field"><button id="fixed" style="position:fixed">Fixed</button>
    <a href="#" id="link">Link</a><div tabindex="0" id="chart"></div>`;
  expect(dialogStops(dialog).map(control => control.id)).toEqual(["field", "fixed", "link", "chart"]);
  dialog.remove();
});

test("a nested dialog with no available controls holds focus until a control returns", () => {
  const dialog = document.createElement("section");
  document.body.append(dialog);
  dialog.innerHTML = '<button disabled>Back</button><button disabled>Save</button>';
  const tab = (shiftKey: boolean) => {
    const event = new KeyboardEvent("keydown", {key: "Tab", shiftKey, cancelable: true});
    trapDialogTab(event, dialog);
    expect(event.defaultPrevented).toBe(true);
  };
  try {
    tab(false);
    expect(document.activeElement).toBe(dialog);
    tab(true);
    expect(document.activeElement).toBe(dialog);
    const [back, save] = dialog.querySelectorAll("button");
    back.disabled = save.disabled = false;
    tab(false);
    expect(document.activeElement).toBe(back);
    dialog.focus();
    tab(true);
    expect(document.activeElement).toBe(save);
  } finally { dialog.remove(); }
});
