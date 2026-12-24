// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { openRoomThread } from "./room-thread";
import { richFieldOf } from "./composer-rich-field";
import { mountPages } from "./page-card";
import * as locale from "./i18n";
import * as avatar from "./avatar";
import { cancelGesture } from "../shared/cancel-gesture";
import type { AppContext, MembersList } from "./types";

const api = vi.hoisted(() => ({ core: vi.fn(), roomMessages: vi.fn() }));
vi.mock("./api", () => api);
afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });

test("closing a side thread releases its theme, composer, questions and page listeners and preserves its draft", async () => {
  const observe = vi.spyOn(MutationObserver.prototype, "observe");
  const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
  const release = vi.fn();
  const track = (subscribe: (fn: () => void) => () => void) => (fn: () => void) => {
    const stop = subscribe(fn);
    return () => { release(fn); stop(); };
  };
  const subscribeLocale = track(locale.onLocaleChange), subscribeAvatar = track(avatar.onAvatarChange);
  const watchLocale = vi.spyOn(locale, "onLocaleChange").mockImplementation(subscribeLocale);
  const watchAvatar = vi.spyOn(avatar, "onAvatarChange").mockImplementation(subscribeAvatar);
  const cancel = cancelGesture(), register = cancel.register.bind(cancel);
  const unregister = vi.fn();
  vi.spyOn(cancel, "register").mockImplementation(target => {
    const stop = register(target);
    return () => { unregister(); stop(); };
  });
  const host = document.body.appendChild(document.createElement("section"));
  const unsubscribe = vi.fn();
  const app = { onEvent: () => unsubscribe } as unknown as AppContext;
  const people = { members: [], groups: [] } as unknown as MembersList;
  api.core.mockImplementation(async method => method === "rooms.thread_open" ? { thread_id: 7 } : { questions: [] });
  api.roomMessages.mockResolvedValue({ messages: [] });
  for (const round of [1, 2]) {
    const close = await openRoomThread(host, app, 3, 4, people, vi.fn());
    const input = host.querySelector<HTMLTextAreaElement>(".cmp-input")!;
    const field = richFieldOf(input)!;
    if (round === 1) input.value = "Draft"; else expect(input.value).toBe("Draft");
    close(); close();
    expect(field.editor.isDestroyed).toBe(true);
    expect(unsubscribe).toHaveBeenCalledTimes(round);
    expect(unregister).toHaveBeenCalledTimes(round);
    expect(host.querySelector(".room-side-thread")).toBeNull();
  }
  const themes = observe.mock.contexts.filter((_, i) => observe.mock.calls[i]![0] === document.documentElement);
  expect(themes.length).toBeGreaterThanOrEqual(4);
  for (const theme of themes) expect(disconnect.mock.contexts).toContain(theme);
  expect(watchLocale).toHaveBeenCalled();
  expect(watchAvatar).toHaveBeenCalled();
  for (const [callback] of [...watchLocale.mock.calls, ...watchAvatar.mock.calls]) expect(release).toHaveBeenCalledWith(callback);
  api.core.mockClear();
  window.dispatchEvent(new Event("raphael:action-mode"));
  expect(api.core).not.toHaveBeenCalled();
});

test("disposing a page host ends a pending card wait and removes the window message listener", async () => {
  const stage = document.body.appendChild(document.createElement("main"));
  const thread = stage.appendChild(document.createElement("ol"));
  thread.className = "thread";
  const listen = vi.spyOn(window, "addEventListener");
  const host = mountPages(thread, { place: () => false });
  const message = listen.mock.calls.find(([type]) => type === "message");
  const done = vi.fn(), shown = host.show("pending", "Pending", done);
  host.dispose(); host.dispose();
  expect(await shown).toBe(false);
  expect(done).toHaveBeenCalledOnce();
  expect((message?.[2] as AddEventListenerOptions).signal?.aborted).toBe(true);
  expect(host.shown()).toBeNull();
});
