import { carryInlineSetup } from "./connection-setup";
import { carryMail } from "./mail-card";
import { carryTyped } from "./secret-card";

export function carryMoved(before: Element, after: Element, active: Element | null): void {
  for (const restore of [carryTyped(before, after, active), carryMail(before, after, active), carryInlineSetup(before, after)]) restore();
}
