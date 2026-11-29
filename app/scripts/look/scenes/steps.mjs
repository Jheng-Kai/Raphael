export const stableClick = (selector, then = []) => ({ action: "stable-click", selector, then });
export const click = selector => ({ action: "click", selector });
export const hover = selector => ({ action: "hover", selector });
/** A real press at a fraction (x, y) of the element, then the page `expect` names must be on screen. */
export const pressAt = (selector, x, y, expect, contains) => ({ action: "click-position", selector, x, y, expect, ...(contains ? { contains } : {}) });
// A press that the core's events straddle: the button goes down on `selector`, `events` arrive and the page draws what they bring, the button comes up.
export const pressThrough = (selector, x, y, events, expect, contains) => ({ action: "press-through", selector, x, y, events, expect, ...(contains ? { contains } : {}) });
export const hold = (selector, ms = 500) => ({ action: "hold", selector, ms });
// A press on `selector` moved `dx` px across and let go there (a pane's edge resizes it, edge-drag.ts). `wide`: only on a desktop-width window, where the list is not a drawer.
export const drag = (selector, dx, options = {}) => ({ action: "drag", selector, dx, ...options });
// A step for the full list only: the rail of faces on a narrow window has no folder headings (driver.mjs `perform`).
export const wide = step => ({ ...step, wide: true });
export const type = (selector, text) => ({ action: "type", selector, text });
// Typed through the real keyboard: strings letter by letter, `{Shift+Enter}`, `{Tab}`, `{Backspace}` as the key pressed (driver.mjs `typing`).
export const typing = (selector, ...parts) => ({ action: "typing", selector, parts });
// `timeout` (ms) for what the app itself waits for before it shows it (the screen's 6 s to confirm a take-over).
export const wait = (selector, timeout) => ({ action: "wait", selector, ...(timeout ? { timeout } : {}) });
export const waitGone = selector => ({ action: "wait-gone", selector });
export const codexArrives = () => ({ action: "codex-arrives" });
// A CLI's sign-in console ended: `done`, or `stopped` as when its window was closed first.
export const cliSigninEnds = (cli, outcome) => ({ action: "cli-signin-ends", cli, outcome });
export const check = name => ({ action: "check", name });
export const computerLibraryAnchor = [
  click('#member-tab-library'), wait('.mb-det .lib-filters'), check('computer-library-anchor'),
];
/** The mouse's side button, back or forward, pressed with the real mouse where the window has nothing to press. */
export const sideButton = button => ({ action: "side-button", button });
export const navKey = direction => ({ action: "nav-key", direction });
export const focus = selector => ({ action: "focus", selector });
export const key = value => ({ action: "key", key: value });
/** Ctrl+F (⌘F): a conversation's search bar, which has no button in the top row. */
export const findKey = () => ({ action: "key", key: "f", ctrl: true });
// What an input method hands the page, in order: `{ compose }` is a composition in progress, `{ commit }` the text it finishes with.
export const ime = (selector, sequence) => ({ action: "ime", selector, sequence });
// What the mock's core does while the scene waits (`window.__look[name](...args)`): `lookCall("updatePage", "page-news")`.
export const lookCall = (name, ...args) => ({ action: "look-call", name, args });
// `holding`: a call whose parameters hold these words (an earlier call of the same method does not count).
export const waitCall = (method, holding) => ({ action: "wait-call", method, ...(holding ? { holding } : {}) });
// A page open in the conversation's place: wheel over it, and what it must show once it has (frame-expect: its words, how far down it is).
export const frameScroll = deltaY => ({ action: "frame-scroll", deltaY });
export const frameExpect = (text, scrollAtLeast) => ({ action: "frame-expect", ...(text ? { text } : {}), ...(scrollAtLeast !== undefined ? { scrollAtLeast } : {}) });
// What the page's own frame shows: a check run inside it (checks.mjs `checkFrame`).
export const frameCheck = name => ({ action: "frame-check", name });
// What the screen shows above ("top") or below ("end") an open page's content, read from a real capture (page-band.mjs).
export const pageBand = (where, side) => ({ action: "page-band", where, ...(side ? { side } : {}) });
// Nothing the page offers to press stands under the composer or the header's buttons: at its "top", at its "end", or what is "stuck" to the window.
export const pageCovered = where => ({ action: "page-covered", where });
export const scroll = selector => ({ action: "scroll", selector });
export const waitScrollEnd = selector => ({ action: "wait-scroll-end", selector });
export const rightClick = selector => ({ action: "right-click", selector });
// R-UI-124: count how many times a thing opens (`selector` drawn, `hidden` lifted, or `attribute` set on it), and press its opener a second time.
// `gone` is what must be absent afterwards; `over` says where that second press should land: "scrim" (a layer over the control) or "control".
export const watchOpens = (selector, options = {}) => ({ action: "watch-opens", selector, ...options });
export const pressOpener = selector => ({ action: "press-opener", selector });
// The owner's face at the sidebar's foot opens the account menu (R-SIDE-01); `item` presses one of its rows: dictation, calendar, settings, or
// usage (when no subscription window is known). The face is the same button in the list and on the rail.
export const accountMenu = item => ({ action: "account-menu", ...(item ? { item } : {}) });
// Raphael's conversation and every other page are rows of the account menu (the calendar opens on today).
export const page = name => name === "agent" ? accountMenu("raphael") : accountMenu(name === "automations" ? "calendar" : name);
// 連結應用程式 is no tab of Settings: its one way in is the sidebar's button, which opens it as a dialog of its own (R-UI-111).
// Appearance is a section of 一般 (the six settings tabs): its scenes open 一般 at that section. Messaging has no section
// there any more: the bots are set up in each member's panel and conversation, so no scene opens it in Settings.
const SECTION_OF = { appearance: ".appearance-settings" };
export const settings = pane => {
  if (pane === "connections") return [click("#nav .sidebar-apps"), wait(".modal-scrim[data-standalone=\"connections\"] .modal-body .cs"), check("settings-shell")];
  const tab = SECTION_OF[pane] ? "general" : pane;
  return [page("settings"), wait(".modal-scrim [data-pane]"), check("settings-shell"), click(`.modal-scrim [data-pane="${tab}"]`), wait(`.modal-scrim [data-pane="${tab}"][aria-current="page"]`),
    ...(SECTION_OF[pane] ? [scroll(`.modal-scrim ${SECTION_OF[pane]}`)] : [])];
};
export const scene = (name, description, steps = [], fixture = {}) => ({ name, description, steps, fixture });

// The compact member/room picker exposes the same destinations as the wide sidebar.
export const member = id => ({ action: "member", id });
// What the clipboard or the mouse hands the page; the events reach the real composer. `{ image }` is a file name, `{ text }` words;
// `{ fill, label }` makes the picture that colour with that label on it (one pixel otherwise), so pictures in a row can be told apart.
export const paste = (selector, contents) => ({ action: "clipboard-paste", selector, ...contents });
export const dropFile = (selector, name, options = {}) => ({ action: "file-drop", selector, name, ...options });
export const room = id => ({ action: "room", id });
export const newRoom = () => ({ action: "new-room" });
export const search = text => ({ action: "search", text });
