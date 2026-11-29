import { scene, click, wait, waitGone, check, member, rightClick, settings } from "./steps.mjs";

// R-UI-44: a right click anywhere on a row opens the menu of its ⋯, at the pointer. Each scene presses the real right button,
// checks that the menu is the one a click on the ⋯ opens (it closes on the way), and presses again so that the picture shows it.
const column = { action: "member-column", collapsed: false };
const rightClicked = (target, steps = []) => [...steps, rightClick(target), wait("#app-popover"), check("context-menu"), rightClick(target), wait("#app-popover")];
const details = [member(1), { action: "open-details" }];
const keyed = [{ action: "focus", selector: '.mb-col [data-member="2"]' }, { action: "key", key: "F10", shift: true }, wait("#app-popover")];

const paired = { memberTelegram: { 1: { connected: true, enabled: true, running: true, error: null, bot: { username: "raph_bot" }, allowed: [{ user_id: "42", name: "Ann" }], pending: [] } } };
const telegram = '.member-msg section[data-msg-kind="telegram"]';
const unplug = `${telegram} [data-msg="disconnect"]`;
const pairedUser = [...details, wait(`${telegram} .msg-avatar`), check("messaging-paired-aligned")];
const telegramAsk = [click(unplug), wait(".mb-dialog.mb-delete"), check("telegram-disconnect-ask")];

export default [
  scene("context-menu-member", "A right click on a member's row opens the menu of its ⋯ at the pointer", rightClicked('.mb-col [data-member-item="2"]', [column])),
  scene("context-menu-conversation", "A right click on Raphael's header opens the menu of its ⋯: 清除對話", rightClicked(".mb-chat > .mb-head .ra-tools", [member(0)])),
  scene("context-menu-routine", "A direct routine row opens it to read without another menu", [...details, click(".mb-det .mb-rt"), wait(".rv-dialog"), check("level-routine")]),
  scene("context-menu-connection", "A right click on a custom server's header opens the menu of its ⋯: test, edit and delete", rightClicked(".cs-page .cs-head", [
    ...settings("connections"), click('[data-conn="connected"]'), click('[data-conn="open"][data-id="notes"]'), wait(".cs-page .cs-head"),
  ])),
  scene("context-menu-message", "A right click on Raphael's answer opens the menu of its ⋯", rightClicked(".ra .chat-message[data-reply]")),
  scene("context-menu-key", "Shift+F10 on a focused member row opens the menu of its ⋯ under that button", [column, ...keyed, check("context-menu-key"), ...keyed]),
  scene("messaging-paired-aligned", "Telegram shows two aligned rows and one red unplug; right-clicking either row opens no menu", [
    ...pairedUser, rightClick(`${telegram} .msg-bot`), check("telegram-no-context-menu"),
    rightClick(`${telegram} .msg-who`), check("telegram-no-context-menu"), rightClick(unplug), check("telegram-no-context-menu"),
  ], paired),
  scene("telegram-disconnect-ask", "The Telegram unplug opens the shared red confirmation", [...pairedUser, ...telegramAsk], paired),
  scene("telegram-disconnected", "Cancelling keeps the Telegram connection; confirming returns the member to setup", [
    ...pairedUser, ...telegramAsk, click('.mb-delete [data-dlg="cancel"]'), waitGone(".mb-delete"),
    check("messaging-paired-aligned"), ...telegramAsk, click('.mb-delete [data-dlg="delete"]'),
    wait('.member-msg [data-intent="setup-telegram"]:enabled'), check("telegram-disconnected"),
  ], paired),
];
