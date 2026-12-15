import type { AppContext } from "./types";
export function openMemberThread(app: AppContext, memberId: number, turnId?: number): void {
  app.go("agent");
  window.dispatchEvent(new CustomEvent("raphael:open-member", { detail: { memberId, turnId } }));
}
