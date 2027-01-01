// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  RESIZE_SETTLE_MS,
  followConversationChrome,
  installWindowChrome,
  labelWindowControls,
  showMaximized,
  type WindowChromeWindow,
} from "./window-chrome";

function fixture(initiallyMaximized = false, initiallyFullscreen = false) {
  const target = new EventTarget();
  let maximized = initiallyMaximized;
  let fullscreen = initiallyFullscreen;
  let resized: Parameters<WindowChromeWindow["onResized"]>[0] | undefined;
  const stop = vi.fn();
  const calls: string[] = [];
  const states: boolean[] = [];
  const full: boolean[] = [];
  const window: WindowChromeWindow = {
    minimize: async () => { calls.push("minimize"); },
    toggleMaximize: async () => { calls.push("maximize"); maximized = !maximized; },
    close: async () => { calls.push("close"); },
    startDragging: async () => { calls.push("drag"); },
    startResizeDragging: async (direction) => { calls.push(`resize:${direction}`); },
    isMaximized: async () => maximized,
    isFullscreen: async () => fullscreen,
    onResized: async (handler) => { resized = handler; return stop; },
  };
  const errors: unknown[] = [];
  const dispose = installWindowChrome(target, window, (state) => { states.push(state.maximized); full.push(state.fullscreen); }, (error) => errors.push(error));
  const dispatch = (type: string, kind: "minimize" | "maximize" | "close" | "drag" | "interactive" | "resize", detail = 1, button = 0) => {
    const node = {
      dataset: { windowAction: kind, windowResize: "SouthEast" },
      closest: (selector: string) => {
        if (selector === "[data-window-action]") return ["minimize", "maximize", "close"].includes(kind) ? node : null;
        if (selector === "[data-window-resize]") return kind === "resize" ? node : null;
        if (selector === "[data-window-drag]") return kind === "drag" || kind === "interactive" ? node : null;
        return kind === "interactive" || ["minimize", "maximize", "close"].includes(kind) ? node : null;
      },
    };
    const event = new Event(type, { cancelable: true });
    Object.defineProperty(event, "target", { value: node });
    Object.assign(event, { detail, button });
    target.dispatchEvent(event);
    return event;
  };
  return {
    calls, states, full, window, errors, dispose, dispatch, stop, resize: (height = 760) => resized?.({ payload: { height } }),
    setMaximized: (state: boolean) => { maximized = state; }, setFullscreen: (state: boolean) => { fullscreen = state; },
  };
}

const settle = async () => { await Promise.resolve(); await Promise.resolve(); };

test("member settings keep the shared flat caption buttons over the cover (R-UI-141)", () => {
  const css = readFileSync(join(import.meta.dirname, "member-settings.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const [, selector, declarations] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/\.window-controls\b/.test(selector!)) continue;
    expect(declarations, selector!.trim()).not.toMatch(/(?:^|;)\s*(?:background(?:-[\w-]+)?|border(?:-[\w-]+)?-radius)\s*:/i);
  }
});

test("the store page takes the pointer under the window strip as a member's page does, until a dialog opens over it", async () => {
  const main = document.createElement("main"), chrome = document.createElement("div");
  const store = document.createElement("div"), dialog = document.createElement("div");
  store.className = "mb-scrim store-scrim"; dialog.className = "mb-scrim";
  const stop = followConversationChrome(main, chrome);
  try {
    expect(chrome.hasAttribute("data-conversation-drag")).toBe(false);
    document.body.append(store);
    await vi.waitFor(() => expect(chrome.hasAttribute("data-conversation-drag")).toBe(true));
    document.body.append(dialog);
    await vi.waitFor(() => expect(chrome.hasAttribute("data-conversation-drag")).toBe(false));
    dialog.remove();
    await vi.waitFor(() => expect(chrome.hasAttribute("data-conversation-drag")).toBe(true));
  } finally { stop(); store.remove(); dialog.remove(); }
});

test("the frame gives the active conversation header, or a member's page laid over it, room to receive clicks", async () => {
  const main = document.createElement("main"), chrome = document.createElement("div");
  main.innerHTML = '<div class="page-agent"><section class="mb-chat"><header class="mb-head"></header></section><section class="mb-chat au-room-pane" hidden><header class="mb-head"></header></section><div class="ms-pane" hidden></div></div>';
  const [member, room] = main.querySelectorAll<HTMLElement>(".mb-chat");
  const stop = followConversationChrome(main, chrome);
  try {
    expect(chrome.hasAttribute("data-conversation-drag")).toBe(true);
    main.querySelector<HTMLElement>(".page-agent")!.dataset.det = "open";
    await vi.waitFor(() => expect(chrome.hasAttribute("data-conversation-details")).toBe(true));
    main.querySelector<HTMLElement>(".ms-pane")!.hidden = false;
    await settle();
    expect(chrome.hasAttribute("data-conversation-drag")).toBe(true);
    expect(chrome.hasAttribute("data-conversation-details")).toBe(false);
    main.querySelector<HTMLElement>(".ms-pane")!.hidden = true;
    await vi.waitFor(() => expect(chrome.hasAttribute("data-conversation-details")).toBe(true));
    member!.hidden = true;
    await vi.waitFor(() => expect(chrome.hasAttribute("data-conversation-drag")).toBe(false));
    room!.hidden = false;
    await vi.waitFor(() => expect(chrome.hasAttribute("data-conversation-drag")).toBe(true));
  } finally { stop(); }
});

describe("main window chrome", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("buttons request minimize, maximize and close while a keyboard click remains usable", async () => {
    const app = fixture();
    await settle();
    app.dispatch("click", "minimize", 0);
    app.dispatch("click", "maximize", 0);
    await settle();
    app.dispatch("click", "close", 0);
    expect(app.calls).toEqual(["minimize", "maximize", "close"]);
    expect(app.states).toEqual([false, true]);
    app.dispose();
  });

  test("only a primary press on empty drag space starts dragging", async () => {
    const app = fixture();
    app.dispatch("mousedown", "interactive");
    app.dispatch("mousedown", "close");
    app.dispatch("mousedown", "drag", 1, 2);
    const press = app.dispatch("mousedown", "drag");
    expect(app.calls).toEqual(["drag"]);
    expect(press.defaultPrevented).toBe(true);
    app.dispose();
  });

  test("the second titlebar press maximizes once even when dblclick also arrives", async () => {
    const app = fixture();
    app.dispatch("mousedown", "drag", 1);
    app.dispatch("mousedown", "drag", 2);
    app.dispatch("dblclick", "drag", 2);
    await settle();
    expect(app.calls).toEqual(["drag", "maximize"]);
    expect(app.states[app.states.length - 1]).toBe(true);
    app.dispatch("dblclick", "interactive", 2);
    expect(app.calls).toEqual(["drag", "maximize"]);
    app.dispose();
  });

  test("a standalone double click also toggles maximize", async () => {
    const app = fixture();
    app.dispatch("dblclick", "drag", 2);
    expect(app.calls).toEqual(["maximize"]);
    app.dispose();
  });

  test.each(["interactive", "maximize"] as const)("a second click that falls on the titlebar after the first one pressed a control (%s) leaves the window as it is", async (control) => {
    const app = fixture(true);
    await settle();
    app.dispatch("mousedown", control, 1);
    app.calls.length = 0;
    app.dispatch("mousedown", "drag", 2);
    app.dispatch("dblclick", "drag", 2);
    await settle();
    expect(app.calls).not.toContain("maximize");
    app.calls.length = 0;
    app.dispatch("mousedown", "drag", 1);
    app.dispatch("mousedown", "drag", 2);
    app.dispatch("dblclick", "drag", 2);
    await settle();
    expect(app.calls).toEqual(["drag", "maximize"]);
    app.dispose();
  });

  test("resize events update restore state and maximized windows reject edge dragging", async () => {
    vi.useFakeTimers();
    const app = fixture();
    await settle();
    app.dispatch("mousedown", "resize");
    expect(app.calls).toEqual(["resize:SouthEast"]);
    app.setMaximized(true);
    app.resize();
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    app.dispatch("mousedown", "resize");
    expect(app.calls).toEqual(["resize:SouthEast"]);
    expect(app.states).toEqual([false, true]);
    app.dispose();
    expect(app.stop).toHaveBeenCalledOnce();
    app.dispatch("click", "close");
    expect(app.calls).toEqual(["resize:SouthEast"]);
  });

  test("a burst of resizes asks the window once, after it settles, and redraws the controls only when the state changed", async () => {
    vi.useFakeTimers();
    const app = fixture();
    await settle();
    const readState = vi.spyOn(app.window, "isMaximized");
    for (let i = 0; i < 30; i++) {
      app.resize();
      await vi.advanceTimersByTimeAsync(16);
    }
    expect(readState).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    expect(readState).toHaveBeenCalledTimes(1);
    expect(app.states).toEqual([false]);
    app.setMaximized(true);
    app.resize();
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    expect(readState).toHaveBeenCalledTimes(2);
    expect(app.states).toEqual([false, true]);
    app.resize();
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    expect(readState).toHaveBeenCalledTimes(3);
    expect(app.states).toEqual([false, true]);
    expect(app.calls).toEqual([]);
    app.dispose();
  });

  test("full screen is told once, and is over as soon as the window shrinks on its way out, while macOS still says it is full", async () => {
    vi.useFakeTimers();
    const app = fixture();
    await settle();
    const step = async (said: boolean, height: number): Promise<void> => {
      app.setFullscreen(said);
      app.resize(height);
      await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    };
    for (let round = 0; round < 2; round++) {
      app.full.length = 0;
      await step(true, 1080);
      await step(true, 1080);
      expect(app.full).toEqual([true]);
      await step(true, 760);
      expect(app.full).toEqual([true, false]);
      await step(false, 760);
      await step(false, 1048);
      expect(app.full).toEqual([true, false]);
    }
    app.dispose();
  });

  test("a window that is already full screen when the page loads is told so, and leaves it when macOS says so", async () => {
    vi.useFakeTimers();
    const app = fixture(false, true);
    await settle();
    expect(app.full).toEqual([true]);
    app.setFullscreen(false);
    app.resize();
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    expect(app.full).toEqual([true, false]);
    app.dispose();
  });

  test("the button that changes the state redraws the controls at once, and the resizes it causes add nothing", async () => {
    vi.useFakeTimers();
    const app = fixture();
    await settle();
    app.dispatch("click", "maximize", 0);
    await settle();
    expect(app.states).toEqual([false, true]);
    app.resize();
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    expect(app.states).toEqual([false, true]);
    app.dispose();
  });

  test("a resize that is still settling when the window chrome goes away reads nothing", async () => {
    vi.useFakeTimers();
    const app = fixture();
    await settle();
    const readState = vi.spyOn(app.window, "isMaximized");
    app.resize();
    app.dispose();
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS * 2);
    expect(readState).not.toHaveBeenCalled();
  });

  test("failed window requests are reported without leaving an unhandled rejection", async () => {
    const app = fixture();
    const error = new Error("window unavailable");
    app.window.close = async () => { throw error; };
    app.dispatch("click", "close");
    await settle();
    expect(app.errors).toEqual([error]);
    app.dispose();
  });

  test("a resize subscription completed after disposal is immediately removed", async () => {
    const app = fixture();
    app.dispose();
    await settle();
    expect(app.stop).toHaveBeenCalledOnce();
    expect(app.states).toEqual([]);
  });
});

describe("window control names", () => {
  const labels = { controls: "Window controls", minimize: "Minimize", maximize: "Maximize", close: "Close window" };

  function frame() {
    const make = () => {
      const attributes: Record<string, string> = {};
      return { attributes, title: "", setAttribute: (name: string, value: string) => { attributes[name] = value; } };
    };
    const nodes = {
      ".window-controls": make(),
      '[data-window-action="minimize"]': make(),
      '[data-window-action="maximize"]': make(),
      '[data-window-action="close"]': make(),
    };
    const chrome = { querySelector: (selector: string) => nodes[selector as keyof typeof nodes] ?? null } as unknown as ParentNode;
    return { chrome, nodes };
  }

  test("each control is named, and its tooltip says the same", () => {
    const { chrome, nodes } = frame();
    labelWindowControls(chrome, labels);
    expect(nodes[".window-controls"].attributes["aria-label"]).toBe("Window controls");
    for (const action of ["minimize", "maximize", "close"] as const) {
      const button = nodes[`[data-window-action="${action}"]`];
      expect(button.attributes["aria-label"]).toBe(labels[action]);
      expect(button.title).toBe(labels[action]);
    }
  });

  test("the maximize button keeps its name whatever the window does; aria-pressed carries the state", () => {
    const { chrome, nodes } = frame();
    const maximize = nodes['[data-window-action="maximize"]'];
    labelWindowControls(chrome, labels);
    for (const maximized of [true, false, true]) {
      showMaximized(chrome, maximized);
      expect(maximize.attributes["aria-pressed"]).toBe(String(maximized));
      labelWindowControls(chrome, labels);
      expect(maximize.attributes["aria-label"]).toBe("Maximize");
      expect(maximize.title).toBe("Maximize");
    }
  });

  test("a frame that lacks a control is left as it is", () => {
    const chrome = { querySelector: () => null } as unknown as ParentNode;
    expect(() => {
      labelWindowControls(chrome, labels);
      showMaximized(chrome, true);
    }).not.toThrow();
  });
});
