// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
const api = vi.hoisted(() => ({ core:vi.fn(), agentAskText:vi.fn(), settingsGet:vi.fn(), settingsSet:vi.fn(), desktopWallpaper:vi.fn(), desktopTeach:vi.fn(), desktopStatus:vi.fn(), desktopOpen:vi.fn(), desktopRenew:vi.fn(), desktopControl:vi.fn(), desktopClose:vi.fn(), ownerClipboardSequence:vi.fn() }));
vi.mock("./api", () => api);
import { mountDesktopViewer, type DesktopState } from "./desktop-viewer";
import { setLocale } from "./i18n";

const running: DesktopState = { state: "running", ready: true, control: "member" };
let host: HTMLElement, mounted: ReturnType<typeof mountDesktopViewer>, panelOpen = false;
const resized = new Map<Element, () => void>();
const flush = async (): Promise<void> => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const panel = (): HTMLElement => host.querySelector(".desktop-panel")!;
const press = (name: string): void => panel().querySelector<HTMLButtonElement>(`[data-desktop="${name}"]`)!.click();
const answer = (state: string, extra = {}): void => { window.dispatchEvent(new MessageEvent("message", { source: host.querySelector("iframe")!.contentWindow, origin: "http://127.0.0.1:5000", data: { type: "raphael-desktop", state, ...extra } })); };
async function holdControl(status: DesktopState): Promise<void> {
  api.desktopStatus.mockResolvedValue(status); api.desktopRenew.mockResolvedValue(status);
  api.desktopControl.mockResolvedValue({ ...status, control: "owner" });
  panelOpen = true; mounted.show(); await flush();
  Object.defineProperty(host.querySelector("iframe")!, "contentWindow", { value: { postMessage: vi.fn() }, configurable: true });
  answer("connected"); answer("painted"); press("enlarge"); await flush(); press("take"); await flush();
  answer("interactive", { held: true }); await flush();
}
beforeEach(() => {
  vi.useFakeTimers(); vi.resetAllMocks(); setLocale("zh-TW"); panelOpen = false; resized.clear();
  vi.stubGlobal("ResizeObserver", class { constructor(private tell: () => void) {} observe(target: Element): void { resized.set(target, this.tell); } disconnect(): void {} unobserve(): void {} });
  api.core.mockResolvedValue({}); api.settingsGet.mockResolvedValue({ settings: { computer_ssh_alias: "" } });
  api.desktopClose.mockResolvedValue({}); api.ownerClipboardSequence.mockResolvedValue(null);
  api.desktopOpen.mockResolvedValue({ session: "one", url: "http://127.0.0.1:5000/one/vnc.html" });
  host = document.createElement("aside"); host.innerHTML = '<div class="mb-det-scroll"></div><ol></ol>'; document.body.append(host);
  mounted = mountDesktopViewer(host, () => 1, { timeline: host.querySelector("ol")!, conversation: () => 11, name: () => "Sample", openPanel: () => { panelOpen = true; }, panelVisible: () => panelOpen });
});
afterEach(async () => { mounted.hide(true); await flush(); document.body.replaceChildren(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

test("controls that do not fit the foot's one row move into More, the label gives up its words next, and a narrow window keeps two rows", async () => {
  let room = 1000;
  const widths = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("desktop-dock")) return this.querySelector("[data-compact]") ? 370 : 453;
    if (this.classList.contains("desktop-actions")) return this.querySelector('[data-desktop="discard-teach"]:not([data-in-menu])') ? 326 : 155;
    return 0;
  });
  const client = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("desktop-shell") ? room : 0; });
  try {
    await holdControl({ ...running, teaching: { id: "demo", state: "draft", text: "Draft" } });
    const shell = panel().querySelector<HTMLElement>(".desktop-shell")!;
    const discard = panel().querySelector<HTMLElement>('[data-desktop="discard-teach"]')!;
    const at = (width: number) => {
      room = width; resized.get(shell)!();
      return [discard.hasAttribute("data-in-menu"), !!panel().querySelector(".desktop-mode[data-compact]"), shell.hasAttribute("data-two-rows")];
    };
    expect(at(1000)).toEqual([false, false, false]);
    expect(at(700)).toEqual([true, false, false]);
    panel().querySelector<HTMLButtonElement>('[data-desktop="menu"]')!.click();
    expect([...document.querySelectorAll<HTMLElement>("#app-popover [data-pick]")].map(item => item.dataset.pick)).toEqual(["teach", "discard", "send-file"]);
    expect(at(1000)).toEqual([false, false, false]);
    expect(document.querySelector("#app-popover")).toBeNull();
    expect(at(600)).toEqual([true, true, false]);
    expect(at(448)).toEqual([false, true, true]);
    expect(at(1000)).toEqual([false, false, false]);
    expect(panel().querySelector("[data-measure]")).toBeNull();
    at(700);
    panel().querySelector<HTMLButtonElement>('[data-desktop="menu"]')!.click();
    document.querySelector<HTMLButtonElement>('#app-popover [data-pick="discard"]')!.click(); await flush();
    expect(api.desktopTeach).toHaveBeenLastCalledWith({ action: "discard", member_id: 1, id: "demo" });
    expect(panel().querySelector(".desktop-bar")!.hasAttribute("data-chip-scroll")).toBe(false);
  } finally { widths.mockRestore(); client.mockRestore(); }
});

test("the lines under the large screen are a tab stop only while they are higher than their box", async () => {
  let content = 40;
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("desktop-notes") ? content : 0; });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("desktop-notes") ? 56 : 0; });
  await holdControl(running);
  const notes = panel().querySelector<HTMLElement>(".desktop-notes")!;
  const line = notes.querySelector<HTMLElement>(".desktop-request")!;
  const say = async (height: number, words: string): Promise<boolean> => {
    content = height; line.hidden = false; line.textContent = words; await flush();
    return notes.hasAttribute("tabindex");
  };
  expect(notes.hasAttribute("tabindex")).toBe(false);
  expect(await say(40, "One line")).toBe(false);
  expect(await say(90, "A request long enough to scroll")).toBe(true);
  expect(notes.tabIndex).toBe(0);
  expect(await say(40, "One line again")).toBe(false);
});
