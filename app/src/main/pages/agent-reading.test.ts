// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { Cleared } from "../cleared";
import { mountEdge } from "../edge-drag";
import { openGroupChat } from "../group-chats";
import type { AppContext } from "../types";
import { createAgent } from "./agent";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => ({})), convertFileSrc: (path: string) => path, Channel: class {} }));
vi.mock("../api", async original => ({
  ...await original<typeof import("../api")>(),
  membersList: async () => ({ members: [0, 3, 4].map(id => ({ id, name: `Member ${id}`, instructions: "", role: "", avatar: "", group_id: null, position: id })), groups: [] }),
  roomsList: async () => ({ rooms: [1, 2].map(id => ({ id, name: `Room ${id}`, member_ids: [3, 4], created: 1, is_team: 0 })) }),
  roomMessages: async () => ({ messages: [] }),
  agentHistoryList: async () => ({ turns: [] }),
  agentQuestionOpen: async () => null,
  core: async () => ({ questions: [] }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function mount() {
  const app = { go: vi.fn(), device: () => ({}), onEvent: () => () => {}, undo: { begin: vi.fn() }, cleared: new Cleared() } as unknown as AppContext;
  const agent = createAgent(app);
  document.body.append(agent.el);
  agent.el.hidden = false;
  agent.show();
  await vi.waitFor(() => expect(agent.el.querySelector('.mb-col [data-member="3"]')).not.toBeNull());
  return agent;
}

function hold(pane: HTMLElement, release: boolean) {
  const scroll = pane.querySelector<HTMLElement>(".ra-scroll")!;
  scroll.hidden = false;
  Object.defineProperties(scroll, { clientWidth: { value: 600 }, clientHeight: { value: 400 }, scrollHeight: { value: 400 } });
  scroll.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400);
  const thread = scroll.querySelector(".thread")!;
  const turns = Array.from({ length: 25 }, (_, index) => {
    const turn = document.createElement("li");
    turn.getBoundingClientRect = () => new DOMRect(0, (index - 24) * 300, 600, 300);
    return turn;
  });
  thread.replaceChildren(...turns);
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0, now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now += 4);
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => { frames.set(++id, run); return id; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const edge = document.body.appendChild(document.createElement("div"));
  edge.setPointerCapture = vi.fn();
  edge.hasPointerCapture = () => true;
  edge.releasePointerCapture = vi.fn();
  const resize = vi.fn(), done = vi.fn();
  const unmount = mountEdge(edge, { label: "Width", grow: 1, width: () => 300, fixed: () => 0, resize, done });
  const press = (type: string, clientX: number) => edge.dispatchEvent(new PointerEvent(type, { pointerId: 1, button: 0, clientX }));
  press("pointerdown", 300);
  press("pointermove", 340);
  if (release) press("pointerup", 340);
  expect(pane.hasAttribute("data-dragging")).toBe(true);
  const queued = [...frames.keys()];
  expect(queued.length).toBeGreaterThan(0);
  return () => {
    expect(pane.hasAttribute("data-dragging")).toBe(false);
    expect(turns.some(turn => turn.hasAttribute("data-far") || turn.hasAttribute("data-settled") || turn.style.getPropertyValue("contain-intrinsic-size"))).toBe(false);
    expect(queued.some(frame => frames.has(frame))).toBe(false);
    expect(document.querySelector(".edge-shield, .is-dragging")).toBeNull();
    press("pointerup", 360);
    expect(resize).toHaveBeenCalledTimes(release ? 1 : 0);
    expect(done).toHaveBeenCalledTimes(release ? 1 : 0);
    unmount();
  };
}

test.each(["member", "room", "page", "window"])("leaving a member conversation for another %s stops the reading hold", async route => {
  const agent = await mount();
  try {
    const stopped = hold(agent.el.querySelector(".mb-chat")!, route !== "room");
    if (route === "member") agent.el.querySelector<HTMLElement>('.mb-col [data-member="3"]')!.click();
    if (route === "room") void openGroupChat(1);
    if (route === "page") agent.hide();
    if (route === "window") {
      vi.spyOn(document, "hidden", "get").mockReturnValue(true);
      document.dispatchEvent(new Event("visibilitychange"));
    }
    stopped();
  } finally { agent.hide(); }
});

test.each(["member", "room", "page"])("leaving a room for another %s stops the reading hold", async route => {
  const agent = await mount();
  try {
    await openGroupChat(1);
    await vi.waitFor(() => expect(agent.el.querySelector(".au-room-heading")!.textContent).toContain("Room 1"));
    const stopped = hold(agent.el.querySelector(".au-room-pane")!, route !== "page");
    if (route === "member") agent.el.querySelector<HTMLElement>('.mb-col [data-member="3"]')!.click();
    if (route === "room") void openGroupChat(2);
    if (route === "page") agent.hide();
    stopped();
  } finally { agent.hide(); }
});
