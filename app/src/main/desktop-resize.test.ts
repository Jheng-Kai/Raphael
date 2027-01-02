// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
const api = vi.hoisted(() => ({ core: vi.fn(), settingsGet: vi.fn(), desktopWallpaper: vi.fn(), desktopStatus: vi.fn(), desktopOpen: vi.fn(), desktopRenew: vi.fn(), desktopControl: vi.fn(), desktopClose: vi.fn(), ownerClipboardSequence: vi.fn() }));
vi.mock("./api", () => api);
import { mountDesktopViewer, type DesktopState } from "./desktop-viewer";
import { setPageZoom } from "./frame-zoom";
import { setLocale } from "./i18n";

const chrome: DesktopState = { state: "running", ready: true, control: "member", transport: "host", target: "tab" };
const picture = "data:image/jpeg;base64,AAAA", origin = "http://127.0.0.1:5000";
let host: HTMLElement, mounted: ReturnType<typeof mountDesktopViewer>, panelOpen = false;
const resized = new Map<Element, () => void>(), post = vi.fn();
const flush = async (): Promise<void> => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const frame = (): HTMLIFrameElement => host.querySelector("iframe")!;
const last = (): HTMLImageElement => host.querySelector(".desktop-panel .desktop-screen > .desktop-last")!;
const hear = (data: object): void => { window.dispatchEvent(new MessageEvent("message", { source: frame().contentWindow, origin, data })); };
const answer = (state: string, extra = {}): void => hear({ type: "raphael-desktop", state, ...extra });
const asked = (type: string): object[] => post.mock.calls.map(([data]) => data as { type: string }).filter(data => data.type === type);
const pictures = (): object[] => asked("raphael-desktop-frames");
const resize = (): void => resized.get(frame())!();
async function connect(state: DesktopState = chrome): Promise<void> {
  api.desktopStatus.mockResolvedValue(state); api.desktopRenew.mockResolvedValue(state);
  panelOpen = true; mounted.show(); await flush();
  Object.defineProperty(frame(), "contentWindow", { value: { postMessage: post }, configurable: true });
  answer("connected"); await flush();
}
async function stream(state: DesktopState = chrome): Promise<void> {
  await connect(state);
  answer("painted"); await flush();
}

beforeEach(() => {
  vi.useFakeTimers(); vi.resetAllMocks(); setLocale("zh-TW"); panelOpen = false; resized.clear();
  vi.stubGlobal("ResizeObserver", class { constructor(private tell: () => void) {} observe(target: Element): void { resized.set(target, this.tell); } disconnect(): void {} unobserve(): void {} });
  api.core.mockResolvedValue({}); api.settingsGet.mockResolvedValue({ settings: { computer_ssh_alias: "" } });
  api.desktopClose.mockResolvedValue({}); api.ownerClipboardSequence.mockResolvedValue(null);
  api.desktopOpen.mockResolvedValue({ session: "one", url: `${origin}/one/host.html` });
  host = document.createElement("aside"); host.innerHTML = '<div class="det-edge"></div><div class="mb-det-scroll"></div><ol></ol>'; document.body.append(host);
  mounted = mountDesktopViewer(host, () => 1, { timeline: host.querySelector("ol")!, conversation: () => 11, name: () => "Sample", openPanel: () => { panelOpen = true; }, panelVisible: () => panelOpen });
});
afterEach(async () => { mounted.hide(true); await flush(); setPageZoom(1); document.body.replaceChildren(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

test.each([["the panel's edge is pressed", () => host.querySelector(".det-edge")!.dispatchEvent(new Event("pointerdown", { bubbles: true }))], ["its frame changes size", resize]])(
  "when %s, the last picture lies under the live screen until the size rests", async (_name, begin) => {
    await stream();
    expect([pictures(), last().hidden]).toEqual([[], true]);
    begin();
    expect(pictures()).toEqual([{ type: "raphael-desktop-frames", on: true }]);
    answer("frame", { image: picture });
    expect([last().hidden, last().getAttribute("src")]).toEqual([false, picture]);
    for (let i = 0; i < 10; i++) { vi.advanceTimersByTime(200); resize(); }
    expect([pictures().length, last().hidden]).toEqual([1, false]);
    vi.advanceTimersByTime(300);
    expect(pictures()).toEqual([{ type: "raphael-desktop-frames", on: true }, { type: "raphael-desktop-frames", on: false }]);
    expect(last().hidden).toBe(true);
    expect(frame().hidden).toBe(false);
  });

test("a press beside the panel's edge asks for no picture, and none is asked for while the owner is in control", async () => {
  await stream();
  host.querySelector(".mb-det-scroll")!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(pictures()).toEqual([]);
  mounted.hide(true); await flush(); post.mockClear();
  await stream({ ...chrome, control: "owner" });
  resize();
  expect(pictures()).toEqual([]);
});

test("a width told while the frame changes size never decides the zoom, which is measured once the size rests", async () => {
  await stream();
  Object.defineProperty(frame(), "clientWidth", { value: 520, configurable: true });
  vi.stubGlobal("devicePixelRatio", 1.3);
  setPageZoom(1.3);
  const zoom = (): string => document.documentElement.style.getPropertyValue("--frame-zoom");
  const measured = asked("raphael-desktop-measure").length;
  resize();
  hear({ type: "raphael-desktop-size", pixels: 400 * 1.3 });
  expect([zoom(), asked("raphael-desktop-measure").length]).toEqual(["1", measured]);
  vi.advanceTimersByTime(300);
  expect(asked("raphael-desktop-measure").length).toBe(measured + 1);
  hear({ type: "raphael-desktop-size", pixels: 520 * 1.3 });
  expect(zoom()).toBe("1");
  hear({ type: "raphael-desktop-size", pixels: 520 });
  expect(zoom()).toBe("1.3");
});

test("before its first picture a screen is measured at every size at once and its answer decides the zoom", async () => {
  await connect();
  Object.defineProperty(frame(), "clientWidth", { value: 520, configurable: true });
  vi.stubGlobal("devicePixelRatio", 1.3);
  setPageZoom(1.3);
  const measured = asked("raphael-desktop-measure").length;
  resize();
  expect([asked("raphael-desktop-measure").length, pictures(), last().hidden]).toEqual([measured + 1, [], true]);
  hear({ type: "raphael-desktop-size", pixels: 520 });
  expect(document.documentElement.style.getPropertyValue("--frame-zoom")).toBe("1.3");
});
