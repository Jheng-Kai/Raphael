// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { dialogStops } from "./dialog-focus";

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
