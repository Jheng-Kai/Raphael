export const stableClick = (selector, then = []) => ({ action: "stable-click", selector, then });
export const click = selector => ({ action: "click", selector });
export const hover = selector => ({ action: "hover", selector });
export const pressAt = (selector, x, y, expect, contains) => ({ action: "click-position", selector, x, y, expect, ...(contains ? { contains } : {}) });
export const pressThrough = (selector, x, y, events, expect, contains) => ({ action: "press-through", selector, x, y, events, expect, ...(contains ? { contains } : {}) });
export const hold = (selector, ms = 500) => ({ action: "hold", selector, ms });
export const drag = (selector, dx, options = {}) => ({ action: "drag", selector, dx, ...options });
export const wide = step => ({ ...step, wide: true });
export const type = (selector, text) => ({ action: "type", selector, text });
export const typing = (selector, ...parts) => ({ action: "typing", selector, parts });
export const wait = (selector, timeout) => ({ action: "wait", selector, ...(timeout ? { timeout } : {}) });
export const waitGone = selector => ({ action: "wait-gone", selector });
export const codexArrives = () => ({ action: "codex-arrives" });
export const cliSigninEnds = (cli, outcome) => ({ action: "cli-signin-ends", cli, outcome });
export const check = name => ({ action: "check", name });
export const computerLibraryAnchor = [
  click('#member-tab-library'), wait('.mb-det .lib-filters'), check('computer-library-anchor'),
];
export const sideButton = button => ({ action: "side-button", button });
export const navKey = direction => ({ action: "nav-key", direction });
export const focus = selector => ({ action: "focus", selector });
export const key = value => ({ action: "key", key: value });
export const findKey = () => ({ action: "key", key: "f", ctrl: true });
export const ime = (selector, sequence) => ({ action: "ime", selector, sequence });
export const lookCall = (name, ...args) => ({ action: "look-call", name, args });
export const waitCall = (method, holding) => ({ action: "wait-call", method, ...(holding ? { holding } : {}) });
export const frameScroll = deltaY => ({ action: "frame-scroll", deltaY });
export const frameExpect = (text, scrollAtLeast) => ({ action: "frame-expect", ...(text ? { text } : {}), ...(scrollAtLeast !== undefined ? { scrollAtLeast } : {}) });
export const frameCheck = name => ({ action: "frame-check", name });
export const pageBand = (where, side) => ({ action: "page-band", where, ...(side ? { side } : {}) });
export const pageCovered = where => ({ action: "page-covered", where });
export const scroll = selector => ({ action: "scroll", selector });
export const waitScrollEnd = selector => ({ action: "wait-scroll-end", selector });
export const rightClick = selector => ({ action: "right-click", selector });
export const watchOpens = (selector, options = {}) => ({ action: "watch-opens", selector, ...options });
export const pressOpener = selector => ({ action: "press-opener", selector });
export const accountMenu = item => ({ action: "account-menu", ...(item ? { item } : {}) });
export const raphael = () => ({ action: "raphael" });
export const page = name => name === "agent" ? raphael() : accountMenu(name);
const SECTION_OF = { appearance: ".appearance-settings" };
export const settings = pane => {
  if (pane === "connections") return [click("#nav .sidebar-apps"), wait(".modal-scrim[data-standalone=\"connections\"] .modal-body .cs"), check("settings-shell")];
  const tab = SECTION_OF[pane] ? "general" : pane;
  return [page("settings"), wait(".modal-scrim [data-pane]"), check("settings-shell"), click(`.modal-scrim [data-pane="${tab}"]`), wait(`.modal-scrim [data-pane="${tab}"][aria-current="page"]`),
    ...(SECTION_OF[pane] ? [scroll(`.modal-scrim ${SECTION_OF[pane]}`)] : [])];
};
export const scene = (name, description, steps = [], fixture = {}) => ({ name, description, steps, fixture });

export const member = id => ({ action: "member", id });
export const paste = (selector, contents) => ({ action: "clipboard-paste", selector, ...contents });
export const dropFile = (selector, name, options = {}) => ({ action: "file-drop", selector, name, ...options });
export const room = id => ({ action: "room", id });
export const newRoom = () => ({ action: "new-room" });
export const search = text => ({ action: "search", text });
