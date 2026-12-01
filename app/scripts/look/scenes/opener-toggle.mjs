import { scene, click, wait, check, focus, hover, key, member, rightClick, watchOpens, pressOpener, accountMenu } from "./steps.mjs";

const column = { action: "member-column", collapsed: false };
const details = [member(1), { action: "open-details" }, wait(".mb-det:not([hidden])")];
const reply = ".ra .chat-message[data-reply]";

const toggle = (name, description, before, opener, opened, thing, options = {}) => scene(`opener-toggle-${name}`, description, [
  ...before,
  watchOpens(thing, { gone: options.gone ?? thing, over: options.over ?? "control", ...(options.attribute ? { attribute: options.attribute } : {}) }),
  click(opener), wait(opened), pressOpener(opener), check(`opener-toggle-${name}`),
], options.fixture);

export default [
  toggle("connect-apps", "With 「連接應用程式」 open, a press on the sidebar's 「連接應用程式」 behind the scrim closes it and does not open it again", [],
    "#nav .sidebar-apps", '.modal-scrim[data-standalone="connections"] .modal-body .cs', ":root[data-window-modal]", { over: "scrim", attribute: "data-window-modal" }),
  scene("opener-toggle-settings", "With Settings open (from the account menu), a press on the face behind the scrim closes it and does not open the menu or Settings again", [
    watchOpens(":root[data-window-modal]", { gone: ":root[data-window-modal]", over: "scrim", attribute: "data-window-modal" }),
    accountMenu("settings"), wait(".modal-scrim [data-pane]"), pressOpener("#nav .sidebar-account"), check("opener-toggle-settings")]),
  toggle("account-menu", "The owner's face opens the account menu and a second press on the face closes it", [],
    "#nav .sidebar-account", "#app-popover.account-menu", "#app-popover"),
  toggle("add-menu", "The sidebar's + opens its menu and a second press on the + closes it", [column],
    '#nav [data-col="add"]', "#app-popover", "#app-popover"),
  scene("opener-toggle-member-maker", "With 新增角色 open, a press on the sidebar's + behind the scrim closes it and does not open the menu or the dialog again",
    [column, watchOpens(".cr-dialog", { gone: ".cr-dialog", over: "scrim" }), click('#nav [data-col="add"]'), click('#app-popover [data-pick="member"]'), wait(".cr-dialog"), pressOpener('#nav [data-col="add"]'), check("opener-toggle-member-maker")]),
  (scene => ({ ...scene, steps: scene.steps.map(step => ({ ...step, wide: true })) }))(toggle("search-card", "The sidebar's search button opens the search card and a second press closes it", [column],
    '#nav [data-col="search"]', ".side-search", ".side-search")),
  toggle("model-menu", "The composer's model button opens its card and a second press closes it", [member(1)],
    ".composer .cmp-model .mp-trigger", ".cb-menu .cb-now", ".cb-menu"),
  toggle("permission-menu", "The composer's permission button opens its card and a second press closes it", [member(1)],
    ".composer .cmp-mode", ".cb-menu .cb-modes", ".cb-menu"),
  toggle("slime-picker", "The face button in a member's details opens the slime picker and a second press closes it", details,
    '.mb-panel-identity [data-det="avatar"]', ".mb-avpop", ".mb-avpop"),
  toggle("message-menu", "A reply's ⋯ opens its menu and a second press on the ⋯ closes it", [hover(reply)],
    `${reply} [data-act="more-message"]`, "#app-popover", "#app-popover"),
  toggle("reaction-bar", "A reply's react button opens the five reactions and a second press on it closes them", [hover(reply)],
    `${reply} [data-act="react-message"]`, "#app-popover.reaction-bar", "#app-popover"),
  scene("opener-toggle-emoji-picker", "A reply's react button opens the bar, the bar's + opens every emoji, and a press on the react button closes the picker",
    [hover(reply), watchOpens("#app-popover.emoji-picker", { gone: "#app-popover" }), click(`${reply} [data-act="react-message"]`), click('#app-popover [data-quick="+"]'),
      wait("#app-popover.emoji-picker .emoji-cell"), pressOpener(`${reply} [data-act="react-message"]`), check("opener-toggle-emoji-picker")]),
  scene("opener-toggle-details", "The header's conversation button opens the details and a second press on it closes them",
    [member(1), { action: "close-details-if-open" }, watchOpens(".mb-det:not([hidden])", { gone: ".mb-det:not([hidden])" }), click(".conversation-trigger"),
      wait(".mb-det:not([hidden])"), pressOpener(".conversation-trigger"), check("opener-toggle-details")]),
  scene("opener-toggle-row-menu", "With a row's menu open from a right click, a left press on the same row closes it and opens that row",
    [column, watchOpens("#app-popover"), rightClick('.mb-col [data-member-item="2"]'), wait("#app-popover"), click('.mb-col [data-member="2"]'), check("opener-toggle-row-menu")]),
  scene("opener-toggle-row-again", "A second right click on the same row closes its menu and opens it again where the pointer is",
    [column, watchOpens("#app-popover"), rightClick('.mb-col [data-member-item="2"]'), wait("#app-popover"), rightClick('.mb-col [data-member-item="2"]'), check("opener-toggle-row-again")]),
  scene("opener-toggle-keyboard", "Enter and Space on a + that has its menu open close the menu and do not open it again",
    [column, watchOpens("#app-popover"), focus('#nav [data-col="add"]'), key("Enter"), wait("#app-popover"), focus('#nav [data-col="add"]'), key("Enter"),
      key("Space"), wait("#app-popover"), focus('#nav [data-col="add"]'), key("Space"), check("opener-toggle-keyboard")]),
];
