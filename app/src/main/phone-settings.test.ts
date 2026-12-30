import { expect, test } from "vitest";
import { phoneHTML } from "./phone-settings";
import { setLocale, t } from "./i18n";

test("pairing names the phone and keeps the decision in the window", () => {
  setLocale("en");
  const view = { enabled: true, awake: false, phones: [{ key: "device", name: "<Desk>", seen: 10000 }] };
  const html = phoneHTML({ ...view, pending: { name: "<Phone>", key: "new" } });
  expect(html).toContain("&lt;Phone&gt;");
  expect(html.indexOf(t("cards.pairDeny"))).toBeLessThan(html.indexOf(t("cards.pairAllow")));
  expect(html).toContain('class="btn danger"');
  expect(html).not.toContain("title=");
  expect(html).toContain('data-phone="disable"');
  expect(phoneHTML({ ...view, awake: true })).toContain('data-phone="sleep"');
  expect(phoneHTML({ ...view, qr: "<svg/>" })).toContain("data:image/svg+xml,");
  expect(phoneHTML({ ...view, enabled: false })).not.toContain('data-phone="pair"');
});
