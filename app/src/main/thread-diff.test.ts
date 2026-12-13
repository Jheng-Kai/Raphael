// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { faceHTML } from "./members";
import { followSlimeRoster, setSlimeState } from "./slime";
import { patchThread, threadLineIdentity } from "./thread-diff";

const line = (member: { id: number; name: string; avatar?: string }, words = "Reading"): string =>
  `<li class="tn" data-key="turn:1"><div class="ra-body"><div class="chat-message">The reply</div>` +
  `<div class="live-presence" role="status">${faceHTML(member, 28, { moving: true })}<span class="live-action shimmer">${words}</span></div></div></li>`;

test("when only the live line's words change they are swapped in place and the flowing light stays on them", () => {
  const ada = { id: 331, name: "Ada", avatar: "slime:horn-lavender" };
  const thread = document.createElement("ul"), drawn = new WeakMap<Element, string>();
  document.body.append(thread);
  patchThread(thread, [{ key: "turn:1", html: line(ada, "Reading") }], drawn);
  const row = thread.firstElementChild!, label = row.querySelector<HTMLElement>(".live-action")!;
  const light = Object.assign(document.createElement("span"), { className: "shimmer-mask" });
  label.append(light);
  patchThread(thread, [{ key: "turn:1", html: line(ada, "Writing a&amp;b") }], drawn);
  expect(thread.firstElementChild).toBe(row);
  expect([row.querySelector(".live-action"), label.firstChild!.textContent, label.textContent, light.parentElement]).toEqual([label, "Writing a&b", "Writing a&b", label]);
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
