import { scene, check, member, wait } from "./steps.mjs";

const NOW_S = 1792807200;
const warn = event => ({ action: "main-event", event: { type: "QuotaWarning", ...event } });

export default [
  scene("quota-warning", "A subscription window nine-tenths used is said in the top row of the conversation's composer, where the conversation shows a spent window, with a × that closes it: which one, what is left, when it resets",
    [member(1), check("quota-warning-before"), warn({ provider: "codex", period: "fiveHour", remaining_percent: 8, resets_at: NOW_S + 3 * 3600 + 900 }),
      wait(".quota-chips .quota-warning"), check("quota-warning")]),
];
