import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Window, type HTMLInputElement, type HTMLTextAreaElement } from "happy-dom";
import { afterEach, expect, test, vi } from "vitest";

const pages = readFileSync(resolve(import.meta.dirname, "../../../core/src/raphael_core/agent/pages.py"), "utf8");
const opening = 'FRAME_NAVIGATION + """';
const helper = pages.slice(pages.indexOf(opening) + opening.length, pages.indexOf('</script>"""'));
const windows: Window[] = [];

afterEach(() => {
  for (const page of windows.splice(0)) page.close();
  vi.useRealTimers();
});

function reopen(html: string, values?: string[], saved?: unknown) {
  vi.useFakeTimers();
  const states: unknown[] = [];
  const parent = { postMessage(message: { type: string; state: unknown }) {
    if (message.type === "state") states.push(structuredClone(message.state));
  } };
  function load(state?: unknown) {
    const page = new Window({ settings: { disableErrorCapturing: true } });
    windows.push(page);
    page.document.body.innerHTML = html;
    const fields = Array.from(page.document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea"));
    for (const field of fields) {
      const matches = field.matches.bind(field);
      field.matches = selector => matches(selector.replace(/\[type=(\w+) i\]/g, '[type="$1" i]'));
    }
    Object.assign(page, { __raphaelState: state });
    new Function("page", "host", "start", "cancel",
      `with (page) { ((parent, setTimeout, clearTimeout) => { ${helper} })(host, start, cancel) }`)(page, parent, setTimeout, clearTimeout);
    page.document.dispatchEvent(new page.Event("DOMContentLoaded", { bubbles: true }));
    page.dispatchEvent(new page.Event("load"));
    return { page, fields };
  }
  if (!values) return load(saved).fields.map(field => field.value);
  const { page, fields } = load();
  fields.forEach((field, index) => {
    field.value = values[index];
    field.dispatchEvent(new page.Event("input", { bubbles: true }));
  });
  vi.advanceTimersByTime(401);
  expect(states).toHaveLength(1);
  return load(states[0]).fields.map(field => field.value);
}

test("fields with the same name reopen with their own values", () => {
  expect(reopen('<input name="amount"><input name="amount">', ["12", "34"])).toEqual(["12", "34"]);
});

test("fields with different names reopen with their own values", () => {
  expect(reopen('<input name="first"><input name="second">', ["12", "34"])).toEqual(["12", "34"]);
});

test("the first field with a repeated name reads the value saved by an earlier version", () => {
  expect(reopen('<input name="amount"><input name="amount" value="initial">', undefined,
    { fields: { "name:amount": "12" } })).toEqual(["12", "initial"]);
});

test("a repeated name stays separate from a literal numbered name and a field with an id", () => {
  const html = '<input name="qty"><input name="qty" id="total"><input name="qty"><input name="qty:1"><input name="qty">';
  const values = ["12", "99", "34", "56", "78"];
  expect(reopen(html, values)).toEqual(values);
});
