// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createPhoneSettings, phoneHTML, type PhoneView } from "./phone-settings";
import { DONE_MS } from "./phone-pairing";
import { setLocale, t } from "./i18n";
import { keepView } from "./repaint";
import { toaster } from "./ui";

const api = vi.hoisted(() => ({ phoneControl: vi.fn() }));
vi.mock("./api", async original => ({ ...await original<object>(), ...api }));

const NOW = Date.UTC(2026, 0, 1);
const phone = { key: "device", name: "<Desk>", seen: 10000 };
const off: PhoneView = { enabled: false, awake: false, phones: [] };
const empty: PhoneView = { enabled: true, awake: false, phones: [] };
const paired: PhoneView = { ...empty, phones: [{ ...phone, online: true }] };
const code = (text: string, expires = Date.now() + 180_000): Partial<PhoneView> => ({ qr: `<svg>${text}</svg>`, code: text, expires });

const page = (view: PhoneView): HTMLElement => {
  const root = document.createElement("div");
  root.innerHTML = phoneHTML(view);
  return root;
};

let server: PhoneView;
let issued = 0;
let root: HTMLElement;
let settings: ReturnType<typeof createPhoneSettings>;
let hidden = false;
let reduced = false;
const animations: { el: Element; frames: Keyframe[]; ms: number }[] = [];

function answer(action: string, key: string): PhoneView {
  if (action === "pair") server = { ...server, pending: undefined, ...code(`code-${++issued}`) };
  if (action === "cancel" || action === "deny") server = { ...server, pending: undefined, qr: undefined, code: undefined, expires: undefined };
  if (action === "allow") server = { ...server, pending: undefined, phones: [...server.phones, { key, name: server.pending!.name, seen: NOW, online: true }] };
  if (action === "remove") server = { ...server, phones: server.phones.filter(item => item.key !== key) };
  if (action === "enable" || action === "disable") server = { ...server, enabled: action === "enable" };
  return structuredClone(server);
}

const flush = () => vi.advanceTimersByTimeAsync(0);
const find = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const dialog = () => document.querySelector<HTMLElement>(".pp-dialog");
const stage = () => find(".pp-stage");
const actions = () => api.phoneControl.mock.calls.map(call => call[0] as string);
const press = async (selector: string) => { find(selector).click(); await flush(); };
const asking = async (name = "<Phone>") => {
  server = { ...server, qr: undefined, code: undefined, expires: undefined, pending: { key: "new", name } };
  settings.refresh();
  await flush();
};
const visibility = async (value: boolean) => {
  hidden = value;
  document.dispatchEvent(new Event("visibilitychange"));
  await flush();
};
const open = async (view: PhoneView = empty) => {
  server = structuredClone(view);
  settings.show(true);
  await flush();
};
const slime = (): string => { const { slimeStill, state } = document.querySelector<HTMLElement>(".pp-slime .slime-surface")!.dataset; return slimeStill === undefined ? state! : "still"; };
const pairing = async (view: PhoneView = empty) => {
  await open(view);
  find('[data-k="phone-pair"]').focus();
  await press('[data-k="phone-pair"]');
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  setLocale("en");
  issued = 0;
  hidden = false;
  reduced = false;
  animations.length = 0;
  server = structuredClone(empty);
  api.phoneControl.mockReset().mockImplementation(async (action: string, key = "") => answer(action, key));
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: reduced && query.includes("reduced-motion"), addEventListener() {}, removeEventListener() {} }));
  Element.prototype.checkVisibility = () => true;
  Element.prototype.animate = function (this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
    animations.push({ el: this, frames, ms: options.duration as number });
    return {} as Animation;
  } as typeof Element.prototype.animate;
  root = document.createElement("div");
  document.body.append(root);
  settings = createPhoneSettings(root, () => {
    const restore = keepView(root, ["data-k"]);
    root.innerHTML = phoneHTML(settings.view());
    restore();
  });
});

afterEach(() => {
  settings.show(false);
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("the page shows only the switch while off and then an empty list or one row per phone with its state", () => {
  setLocale("en");
  expect(page(off).querySelectorAll(".row")).toHaveLength(1);
  expect(page({ ...off, phones: [phone] }).querySelector("[data-phone-section]")).toBeNull();
  const none = page(empty);
  expect(none.querySelector('[data-phone="awake"]')).not.toBeNull();
  expect(none.textContent).toContain(t("phone.none"));
  expect(none.querySelectorAll('[data-phone="pair"]')).toHaveLength(1);
  expect(none.querySelector('[data-phone="pair"]')!.classList.contains("pri")).toBe(true);
  const html = phoneHTML({ ...empty, phones: [phone, { key: "b", name: "B", seen: 10000, online: true }] });
  expect(html).toContain("&lt;Desk&gt;");
  const list = page({ ...empty, phones: [phone, { key: "b", name: "B", seen: 10000, online: true }] });
  const [away, here] = [...list.querySelectorAll("[data-phone-row]")];
  expect(away!.textContent).toContain(t("phone.seen", { p0: "" }).trim());
  expect(away!.querySelector(".dot")).toBeNull();
  expect(here!.querySelector(".dot.ok")).not.toBeNull();
  expect(here!.textContent).toContain(t("phone.connected"));
  expect(list.querySelector('[data-phone="pair"]')!.getAttribute("aria-label")).toBe(t("phone.pair"));
  expect(page({ ...empty, failed: true }).textContent).toContain(t("cards.failed"));
  expect(page({ ...empty, awake: true }).querySelector('[data-phone="sleep"]')).not.toBeNull();
});

test("removing a phone asks first from its menu and leaves the focus on the pair button", async () => {
  await open(paired);
  await press("[data-phone-more]");
  const item = find("#app-popover .menu-action");
  expect(item.textContent).toContain(t("account.remove"));
  expect(item.classList.contains("danger")).toBe(true);
  item.click();
  await flush();
  expect(find(".mb-confirm h2").textContent).toContain("<Desk>");
  expect(actions()).not.toContain("remove");
  await press('.mb-confirm [data-dlg="delete"]');
  expect(api.phoneControl).toHaveBeenCalledWith("remove", "device");
  expect(root.querySelector("[data-phone-row]")).toBeNull();
  expect(document.activeElement).toBe(find('[data-k="phone-pair"]'));
});

test("switching on brings the section in and ordinary redraws move nothing", async () => {
  await open(off);
  await press('[data-phone="enable"]');
  expect(animations.map(a => [a.el.hasAttribute("data-phone-section"), a.ms])).toEqual([[true, 160]]);
  animations.length = 0;
  settings.refresh();
  await flush();
  expect(animations).toEqual([]);
});

test("the dialog holds the focus and shows the code over its real time and copies exactly what the picture holds", async () => {
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
  await pairing();
  expect(dialog()!.contains(document.activeElement)).toBe(true);
  expect(dialog()!.querySelector("h2")!.textContent).toBe(t("phone.pair"));
  expect(decodeURIComponent(find<HTMLImageElement>(".pp-qr").src)).toContain("<svg>code-1</svg>");
  expect(find(".pp-slime svg.slime")).not.toBeNull();
  expect(find(".pp-ring path").style.animationDelay).toBe("-0ms");
  await press('[data-dlg="copy"]');
  expect(copied).toEqual(["code-1"]);
  settings.refresh();
  await flush();
  expect(issued).toBe(1);
});

test("a code that runs out is renewed by itself while the window is shown and only on return while it is hidden", async () => {
  await pairing();
  await vi.advanceTimersByTimeAsync(180_000);
  expect(issued).toBe(2);
  expect(animations[animations.length - 1]!.ms).toBe(420);
  expect(animations[animations.length - 1]!.frames[0]).toMatchObject({ filter: "blur(7px)" });
  await visibility(true);
  await vi.advanceTimersByTimeAsync(400_000);
  expect(issued).toBe(2);
  server = { ...server, qr: undefined, code: undefined, expires: undefined };
  settings.refresh();
  await flush();
  expect(issued).toBe(2);
  await visibility(false);
  expect(issued).toBe(3);
});

test("a phone that asks is named with Deny before Allow and denial or its leaving brings a fresh code", async () => {
  await pairing();
  await asking();
  expect(stage().hasAttribute("data-asked")).toBe(true);
  expect(find(".pp-name").textContent).toBe("<Phone>");
  expect(find(".pp-name").children).toHaveLength(0);
  const answers = [...document.querySelectorAll(".pp-choice .btn")].map(el => el.textContent);
  expect(answers).toEqual([t("cards.pairDeny"), t("cards.pairAllow")]);
  expect(document.activeElement).toBe(find('[data-dlg="deny"]'));
  await press('[data-dlg="deny"]');
  expect(api.phoneControl).toHaveBeenCalledWith("deny", "new");
  expect(issued).toBe(2);
  expect(stage().dataset.phase).toBe("code");
  await asking();
  server = { ...server, pending: undefined };
  settings.refresh();
  await flush();
  expect(issued).toBe(3);
  expect(stage().hasAttribute("data-asked")).toBe(false);
});

test("a refused Allow says the usual failure and leaves the choice open", async () => {
  const info = vi.spyOn(toaster, "info").mockImplementation(() => {});
  await pairing();
  await asking();
  api.phoneControl.mockImplementation(async (action: string, key = "") => {
    if (action === "allow") throw new Error("window not focused");
    return answer(action, key);
  });
  await press('[data-dlg="allow"]');
  expect(info).toHaveBeenCalledWith(t("cards.failed"));
  expect(stage().dataset.phase).toBe("request");
  expect(find<HTMLButtonElement>('[data-dlg="allow"]').disabled).toBe(false);
  info.mockRestore();
});

test("the code turns into the slime, which jumps once allowed, then the dialog closes onto the new row, which enters from above", async () => {
  await pairing();
  expect(slime()).toBe("still");
  await asking();
  expect(slime()).toBe("idle");
  await press('[data-dlg="allow"]');
  expect(stage().dataset.phase).toBe("allowed");
  expect(slime()).toBe("done");
  expect(find(".pp-done").hidden).toBe(false);
  expect(find(".pp-done").textContent).toContain(t("phone.connected"));
  expect(animations.filter(a => a.el.matches("[data-phone-row]"))).toEqual([]);
  animations.length = 0;
  await vi.advanceTimersByTimeAsync(DONE_MS);
  expect(dialog()).toBeNull();
  expect(animations.map(a => [a.el.getAttribute("data-phone-row"), a.ms])).toEqual([["new", 260]]);
  expect(document.activeElement).toBe(find('[data-phone-more="new"]'));
  expect(actions()).not.toContain("cancel");
});

test("closing at any step cancels the pairing and gives the focus back to the button that opened it", async () => {
  const ways = [
    () => find('.pp-dialog [data-dlg="close"]').click(),
    () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    () => { const scrim = find(".mb-scrim"); for (const type of ["pointerdown", "click"]) scrim.dispatchEvent(new MouseEvent(type, { bubbles: true })); },
  ];
  await open(empty);
  for (const [index, close] of ways.entries()) {
    find('[data-k="phone-pair"]').focus();
    await press('[data-k="phone-pair"]');
    if (index === 1) await asking();
    api.phoneControl.mockClear();
    close();
    await flush();
    expect(dialog(), String(index)).toBeNull();
    expect(actions()).toEqual(["cancel"]);
    expect(document.activeElement === find('[data-k="phone-pair"]'), String(index)).toBe(true);
  }
});

test("leaving the page or closing the window closes the dialog and nothing that arrives later reopens it", async () => {
  for (const leave of [() => settings.show(false), () => settings.closePairing()]) {
    await pairing();
    api.phoneControl.mockClear();
    leave();
    await flush();
    expect(dialog()).toBeNull();
    expect(actions()).toContain("cancel");
    server = { ...empty, pending: { key: "late", name: "Late" } };
    settings.refresh();
    await flush();
    await vi.advanceTimersByTimeAsync(400_000);
    expect(dialog()).toBeNull();
    expect(actions()).not.toContain("pair");
    settings.show(false);
  }
});

test("a code that arrives after the dialog closed is cancelled and shows nowhere", async () => {
  await open(empty);
  let finish!: (view: PhoneView) => void;
  api.phoneControl.mockImplementation((action: string, key = "") => action === "pair"
    ? new Promise<PhoneView>(resolve => { finish = resolve; })
    : Promise.resolve(answer(action, key)));
  await press('[data-k="phone-pair"]');
  await press('.pp-dialog [data-dlg="close"]');
  api.phoneControl.mockClear();
  finish({ ...empty, ...code("late") });
  await flush();
  expect(actions()).toEqual(["cancel"]);
  expect(dialog()).toBeNull();
});

test("a failure inside the dialog replaces the code and can be tried again", async () => {
  await open(empty);
  api.phoneControl.mockRejectedValueOnce(new Error("offline"));
  await press('[data-k="phone-pair"]');
  expect(stage().dataset.phase).toBe("failed");
  expect(find(".pp-failed").textContent).toContain(t("cards.failed"));
  await press('[data-dlg="retry"]');
  expect(stage().dataset.phase).toBe("code");
  expect(find(".pp-failed").hidden).toBe(true);
});

test("with reduced motion there are only short fades and the ring steps", async () => {
  reduced = true;
  await pairing();
  const ring = () => find(".pp-ring path");
  expect(ring().classList.contains("is-running")).toBe(false);
  expect(ring().style.strokeDashoffset).toBe("0");
  await vi.advanceTimersByTimeAsync(90_000);
  expect(ring().style.strokeDashoffset).toBe("463");
  await asking();
  await press('[data-dlg="allow"]');
  expect(animations.length).toBeGreaterThan(0);
  for (const { frames, ms } of animations) {
    expect(ms).toBe(150);
    expect(frames).toEqual([{ opacity: 0.25 }, { opacity: 1 }]);
  }
});
