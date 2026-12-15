// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { stepOpenLayer } from "./dismissals";
import { clearLayerForward } from "./nav-history";
import { openDialog } from "./member-dialogs";
import { openMemberCreator } from "./member-creator";
import { installNavInput } from "./nav-input";
import { bindNavLayer, layerMark } from "./nav-layers";
import { PlaceHistory, stepPlace, type MainPlace } from "./place-history";
import { sendNavInput } from "./test-support/nav-layer-input";

const a: MainPlace = { page: "member", member: 1, conversation: 11 };
const b: MainPlace = { page: "member", member: 2, conversation: 22 };
const c: MainPlace = { page: "room", room: 3 };
const dictation: MainPlace = { page: "dictation" };
const exists = () => true;
afterEach(() => { clearLayerForward(); document.body.replaceChildren(); });

test("places step back and forward, and a new switch drops forward entries", () => {
  const history = new PlaceHistory();
  for (const place of [a, b, c]) history.arrive(place);
  expect(history.step("back", exists)).toEqual(b);
  expect(history.step("back", exists)).toEqual(a);
  expect(history.step("forward", exists)).toEqual(b);
  history.arrive({ ...b });
  expect(history.step("forward", exists)).toEqual(c);
  expect(history.step("back", exists)).toEqual(b);
  history.arrive(dictation);
  expect(history.step("forward", exists)).toBeUndefined();
  expect(history.step("back", exists)).toEqual(b);
});

test("history is bounded and skips deleted members, rooms and conversations in either direction", () => {
  const deletedConversation: MainPlace = { page: "member", member: 1, conversation: 12 };
  const history = new PlaceHistory(5);
  for (const place of [dictation, a, b, deletedConversation, c, dictation]) history.arrive(place);
  const stillExists = (place: MainPlace) => place.page === "dictation" || (place.page === "member" && place.conversation === a.conversation);
  expect(history.step("back", stillExists)).toEqual(a);
  expect(history.step("back", exists)).toBeUndefined();
  expect(history.step("forward", stillExists)).toEqual(dictation);
});

test("receiving a conversation ID identifies the original visit to that member", () => {
  const history = new PlaceHistory();
  history.arrive({ page: "member", member: a.member });
  history.arrive(b);
  history.resolveConversation(a.member, a.conversation!);
  expect(history.step("back", exists)).toEqual(a);
  expect(history.step("forward", exists)).toEqual(b);
});

test("mouse Back closes the dialog alone and Forward reopens it", () => {
  const history = new PlaceHistory();
  history.arrive(a);
  history.arrive(b);
  const show = vi.fn();
  const dialog = openDialog({ title: "Settings", body: "", actions: {}, onAct() {} });
  const stop = installNavInput(window, direction => {
    stepPlace(direction, history, { layer: stepOpenLayer, exists, show });
  });
  try {
    sendNavInput("mouse", "back");
    expect(dialog.el.isConnected).toBe(false);
    expect(show).not.toHaveBeenCalled();
    sendNavInput("mouse", "forward");
    expect(dialog.el.isConnected).toBe(true);
    sendNavInput("mouse", "back");
    expect(show).not.toHaveBeenCalled();
    sendNavInput("mouse", "back");
    expect(show).toHaveBeenCalledExactlyOnceWith(a);
  } finally { stop(); dialog.close(); }
});

test("mouse Back and Forward follow the order in which a panel opened and places changed", () => {
  const history = new PlaceHistory();
  const panel = document.body.appendChild(document.createElement("aside"));
  let open = false;
  const openPanel = (): void => { open = true; bindNavLayer(panel, () => { open = false; }, { active: () => open }); };
  const show = vi.fn();
  const stop = installNavInput(window, direction => stepPlace(direction, history, { layer: stepOpenLayer, exists, show }));
  try {
    history.arrive(dictation, layerMark());
    history.arrive(a, layerMark());
    openPanel();
    history.arrive(b, layerMark());
    sendNavInput("mouse", "back");
    expect(show).toHaveBeenLastCalledWith(a);
    expect(open).toBe(true);
    sendNavInput("mouse", "forward");
    expect(show).toHaveBeenLastCalledWith(b);
    expect(open).toBe(true);
    sendNavInput("mouse", "back");
    sendNavInput("mouse", "back");
    expect(open).toBe(false);
    expect(show).toHaveBeenCalledTimes(3);
    sendNavInput("mouse", "back");
    expect(show).toHaveBeenLastCalledWith(dictation);

    history.arrive(c, layerMark());
    openPanel();
    sendNavInput("mouse", "back");
    expect(open).toBe(false);
    expect(show).toHaveBeenCalledTimes(4);
    sendNavInput("mouse", "back");
    expect(show).toHaveBeenLastCalledWith(dictation);
    expect(show).toHaveBeenCalledTimes(5);
  } finally { stop(); }
});

test("a panel open before the first place still closes on mouse Back", () => {
  const history = new PlaceHistory();
  const panel = document.body.appendChild(document.createElement("aside"));
  let open = true;
  bindNavLayer(panel, () => { open = false; }, { active: () => open });
  history.arrive(a, layerMark());
  const show = vi.fn();
  stepPlace("back", history, { layer: stepOpenLayer, exists, show });
  expect(open).toBe(false);
  expect(show).not.toHaveBeenCalled();
});

test("mouse Back keeps the member maker draft and Forward restores the clean maker tab", () => {
  const options = { groupId: null, taken: [], create: vi.fn() };
  const maker = openMemberCreator(options);
  maker.el.querySelector<HTMLInputElement>("#mb-new-name")!.value = "Robin";
  maker.el.querySelector<HTMLButtonElement>('[data-slime-tab="purple"]')!.click();
  const stop = installNavInput(window, stepOpenLayer);
  try {
    sendNavInput("mouse", "back");
    expect(maker.el.isConnected).toBe(true);
    const field = maker.el.querySelector<HTMLInputElement>("#mb-new-name")!;
    expect(field.value).toBe("Robin");
    expect(document.activeElement).toBe(field);
    field.value = "";
    sendNavInput("mouse", "back");
    expect(maker.el.isConnected).toBe(false);
    sendNavInput("mouse", "forward");
    expect(maker.el.isConnected).toBe(true);
    expect(document.querySelector('.cr-dialog [data-slime-tab="purple"]')?.getAttribute("aria-selected")).toBe("true");
  } finally { stop(); maker.close(); }
});
