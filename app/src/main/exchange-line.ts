import { COUNT, eventPeopleHTML } from "./event-line";
import { peerCountLink } from "./handoff-line";
import { t } from "./i18n";
import { openPeerChat, peerTasks, type PeerChatView, peerCount, peerKey, peerStateWords } from "./peer-chat";
import type { TurnLook } from "./timeline";
import type { AgentTurn, HandoffView } from "./types";
import { esc } from "./ui";

export function exchangeView(turn: AgentTurn): HandoffView {
  const replies = (turn.messages ?? []).filter((message) => message.kind === "reply" && message.text.trim()).map((message) => message.text.trim());
  const answer = replies.length ? replies.join("\n\n") : turn.text.trim();
  const running = turn.status === "running" || turn.status === "queued";
  const inform_only = turn.route === "note" || turn.route === "note_read";
  const state = inform_only ? "done" : running ? "running" : turn.status === "confirm" ? "waiting" : answer ? "done" : "failed";
  const last = turn.messages?.length ? turn.messages[turn.messages.length - 1]!.at_ms : turn.created_at_ms;
  return {
    ...(inform_only ? { inform_only } : {}), task_id: null, source_turn_id: turn.id, work_turn_id: turn.id, member_id: turn.member_id ?? 0, member_name: "",
    from_member_id: turn.peer_id ?? 0, stage_id: "", mode: "consult", state, reason: null,
    created_at_ms: turn.created_at_ms, ready_at_ms: turn.created_at_ms, started_at_ms: turn.created_at_ms,
    finished_at_ms: running ? null : last, dispatch_policy: "immediate", result: answer, request: turn.question.trim(), evidence: [],
  };
}

export function peerMessages(turn: AgentTurn): HandoffView[] {
  const exchanges = [...(turn.handoffs ?? []), ...(turn.scope === "exchange" ? [exchangeView(turn)] : [])];
  return exchanges.map(item => item.inform_only ? {
    ...item, request: "", result: item.request ?? "", member_name: "",
    member_id: item.from_member_id, from_member_id: item.member_id,
  } : item);
}

export function openExchange(...args: Parameters<typeof openPeerChat>): PeerChatView | null {
  const view = openPeerChat(...args);
  if (!view) return null;
  const [, trigger, all] = args;
  let heading: HTMLElement | null = null;
  const senderFirst = () => {
    const pill = view.el.querySelector<HTMLElement>(".peer-pill");
    if (!pill || heading === pill) return;
    heading = pill;
    const keys = trigger.dataset.peerKeys ?? "";
    const first = peerTasks(keys, all())?.tasks.find(task => keys.split(" ").includes(peerKey(task)));
    const people = pill.querySelectorAll<HTMLElement>(".peer-person");
    if (!first?.inform_only || people.length !== 2) return;
    const [receiver, sender] = [people[0]!, people[1]!];
    pill.prepend(sender);
    pill.append(receiver);
    const title = [sender, receiver].map(person => person.querySelector("b")!.textContent).join(" ⇄ ");
    pill.setAttribute("aria-label", title);
    view.el.setAttribute("aria-label", title);
  };
  senderFirst();
  return { ...view, update() { view.update(); senderFirst(); } };
}

export function receivedLineHTML(turn: AgentTurn, look: TurnLook): string {
  const views = [...(look.exchangeTogether ?? []), turn].map(exchangeView), view = views[views.length - 1]!, peer = view.from_member_id;
  const person = { name: look.memberName?.(peer) ?? "", face: look.memberFace?.(peer) ?? "", accent: look.memberAccent?.(peer) };
  const count = peerCount(views);
  const state = view.state === "done" ? "" : peerStateWords(view);
  const keys = [...new Set(views.map(peerKey))].join(" ");
  return `<div class="handoff-event exchange-event" data-exchange="${esc(turn.id)}" data-state="${esc(view.state)}">` +
    eventPeopleHTML(t("handoff.group", { p0: COUNT, p1: "\u00000\u0000" }), [person], state, peerCountLink(count, keys)) + `</div>`;
}
