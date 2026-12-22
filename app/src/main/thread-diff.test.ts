// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { faceHTML } from "./members";
import { mountShimmers } from "./shimmer";
import { followSlimeRoster, setSlimeState } from "./slime";
import { patchThread, threadLineIdentity } from "./thread-diff";
import { carryMoved } from "./typed-carry";

const line = (member: { id: number; name: string; avatar?: string }, words = "Reading"): string =>
  `<li class="tn" data-key="turn:1"><div class="ra-body"><div class="chat-message">The reply</div>` +
  `<div class="live-presence" role="status">${faceHTML(member, 28, { moving: true })}<span class="live-action shimmer">${words}</span></div></div></li>`;

test("when only the live line's words change they are swapped in place, under the same moving light, whose copy follows them", () => {
  const ada = { id: 331, name: "Ada", avatar: "slime:horn-lavender" };
  const thread = document.createElement("ul"), drawn = new WeakMap<Element, string>();
  document.body.append(thread);
  patchThread(thread, [{ key: "turn:1", html: line(ada, "Reading") }], drawn);
  const row = thread.firstElementChild!, label = row.querySelector<HTMLElement>(".live-action")!;
  mountShimmers(label);
  const light = label.querySelector(".shimmer-mask");
  patchThread(thread, [{ key: "turn:1", html: line(ada, "Writing a&amp;b") }], drawn);
  expect(thread.firstElementChild).toBe(row);
  expect([row.querySelector(".live-action"), label.textContent, label.querySelector(".shimmer-mask"), label.querySelector<HTMLElement>(".shimmer-copy")?.dataset.words]).toEqual([label, "Writing a&b", light, "Writing a&b"]);
  expect(row.querySelector<HTMLElement>(".live-presence")!.dataset.tooltip).toBe("Writing a&b");
  thread.remove();
});

test("a line keeps its identity when only the state or the words of a member's face change", () => {
  const ada = { id: 331, name: "Ada", avatar: "slime:horn-lavender" };
  followSlimeRoster([{ id: 331, activity: "thinking" }]);
  const thinking = line(ada);
  followSlimeRoster([{ id: 331, activity: "working", activity_label: "Reading sample.md" }]);
  setSlimeState(331, "working", "Reading sample.md");
  const working = line(ada);
  expect(working).not.toBe(thinking);
  expect(threadLineIdentity(working)).toBe(threadLineIdentity(thinking));
  expect(threadLineIdentity(line(ada, "Writing"))).not.toBe(threadLineIdentity(working));
  expect(threadLineIdentity(line({ ...ada, id: 332 }))).not.toBe(threadLineIdentity(working));
  expect(threadLineIdentity(line({ ...ada, avatar: "slime:horn-sash-blue" }))).not.toBe(threadLineIdentity(working));
  const still = (label: string): string => { setSlimeState(333, "idle", label); return `<li class="tn">${faceHTML({ id: 333, name: "Bo" }, 28)}</li>`; };
  expect(threadLineIdentity(still("one"))).toBe(threadLineIdentity(still("two")));
  expect(still("one")).not.toBe(still("two"));
});

test("what is typed into a card stays, with the caret, when its card moves to another line", () => {
  const key = '<div class="secret-card"><input data-secret-input="k1"><button data-act="card-save" disabled></button></div>';
  const mail = '<div data-mail-card="m1" data-mail-state="draft"><textarea data-mail-field="body">Dear Ann</textarea></div>';
  const thread = document.createElement("ul"), drawn = new WeakMap<Element, string>();
  document.body.append(thread);
  const draw = (lines: [string, string][]): boolean => patchThread(thread, lines.map(([key, html]) => ({ key, html: `<li>${html}</li>` })), drawn, { moved: carryMoved });
  draw([["turn:1", `The first half ${key}${mail}`]]);
  const secret = (): HTMLInputElement => thread.querySelector("[data-secret-input]")!, body = (): HTMLTextAreaElement => thread.querySelector("[data-mail-field]")!;
  secret().value = "typed-so-far"; body().value = "Dear Ann, thank you"; body().focus(); body().setSelectionRange(4, 4);
  draw([["turn:1", "The first half"], ["turn:2", "A colleague's message"], ["turn:1:after:2", key + mail]]);
  expect([secret().value, body().value, document.activeElement === body(), body().selectionStart]).toEqual(["typed-so-far", "Dear Ann, thank you", true, 4]);
  expect(thread.querySelector<HTMLButtonElement>("[data-act]")!.disabled).toBe(false);
  draw([["turn:1", `The first half ${key}${mail}`]]);
  expect([secret().value, body().value]).toEqual(["typed-so-far", "Dear Ann, thank you"]);
  thread.remove();
});
