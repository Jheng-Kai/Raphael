import { always, eventually, type Formula, next, now, weighted } from "@antithesishq/bombadil";
import { actions, extract, type Point } from "@antithesishq/bombadil/browser";
import { clicks, inputs, lastAction, scroll } from "@antithesishq/bombadil/browser/defaults/actions";

export { noUncaughtExceptions, noUnhandledPromiseRejections } from "@antithesishq/bombadil/browser/defaults/properties";
export { clicks, inputs, scroll };

type Box = { left: number; top: number; right: number; bottom: number };

const view = extract((state) => {
  const boxOf = (element: Element | null) => {
    if (!element) return [];
    const { left, top, right, bottom } = element.getBoundingClientRect();
    return right > left && bottom > top ? [{ left, top, right, bottom }] : [];
  };
  const scroller = state.document.querySelector(".mb-chat:not([hidden]) .ra-scroll");
  const area = scroller?.getBoundingClientRect();
  const opening = scroller?.classList.contains("is-opening") ?? false;
  const hit = area ? state.document.elementFromPoint((area.left + area.right) / 2, (area.top + area.bottom) / 2) : null;
  const shown = scroller instanceof HTMLElement && scroller.clientHeight > 0 && !!hit
    && (scroller.contains(hit) || (opening && hit.contains(scroller)));
  const line = shown ? scroller.querySelector(".thread-new")?.getBoundingClientRect() : undefined;
  return {
    member: state.document.querySelector('.mb-col [data-member][aria-current="true"]')?.getAttribute("data-member") ?? null,
    conversation: shown ? {
      box: boxOf(scroller)[0] ?? null,
      opening,
      gap: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
      top: scroller.scrollTop,
      turns: scroller.querySelectorAll(".thread > .tn").length,
      atUnreadLine: !!line && !!area && Math.abs(line.top - area.top - 24) <= 1,
    } : null,
    edges: [".side-edge", ".det-edge"].flatMap((selector) => boxOf(state.document.querySelector(selector))),
    members: [...state.document.querySelectorAll(".mb-col .mb-item")].flatMap(boxOf),
  };
});

const middle = (box: Box): Point => ({ x: Math.round((box.left + box.right) / 2), y: Math.round((box.top + box.bottom) / 2) });
const inside = (point: Point, box: Box) => point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom;
const atBottom = () => {
  const conversation = view.current.conversation;
  return conversation !== null && !conversation.opening && conversation.gap <= 1;
};
const atBottomOrHidden = () => view.current.conversation === null || atBottom();
const settledInView = () => view.current.conversation !== null && !view.current.conversation.opening;
const placed = () => atBottom() || view.current.conversation?.atUnreadLine === true;
const scrolled = () => {
  const action = lastAction.current;
  return action !== null && typeof action === "object" && ("ScrollUp" in action || "ScrollDown" in action);
};
const draggedFrom = () => {
  const action = lastAction.current;
  return action !== null && typeof action === "object" && "MouseDrag" in action ? action.MouseDrag.from : null;
};

export const edgeDrags = actions(() => view.current.edges.flatMap((edge) => [-160, -60, 60, 160].map((distance) => {
  const from = middle(edge);
  return { MouseDrag: { from, to: { x: Math.max(0, from.x + distance), y: from.y }, steps: [3, 12] as [number, number], delayMillis: [0, 30] as [number, number] } };
})));

export const memberDrags = actions(() => {
  const items = view.current.members;
  return items.flatMap((from, i) => items.filter((_, j) => j !== i).map((to) => (
    { MouseDrag: { from: middle(from), to: middle(to), steps: [6, 16] as [number, number], delayMillis: [5, 25] as [number, number] } })));
});

export const conversationScrolls = actions(() => {
  const box = view.current.conversation?.box;
  if (!box) return [];
  const origin = middle(box);
  return [300, 1200, 6000].flatMap((distance) => [{ ScrollUp: { origin, distance } }, { ScrollDown: { origin, distance } }]);
});

export const viewports = weighted([
  [3, { SetViewport: { width: [960, 1600], height: [600, 1000] } }],
  [1, { SetViewport: { width: [640, 959], height: [480, 720] } }],
]);

export const theAppOpensAConversation = eventually(() => view.current.member !== null).within(2, "seconds");

export const latestMessageStaysAtBottom = always(() => {
  const before = view.current;
  return now(atBottom)
    .and(next(() => {
      const action = lastAction.current, from = draggedFrom();
      const resized = action !== null && typeof action === "object" && "SetViewport" in action;
      const dragged = from !== null && [...before.edges, ...before.members].some((box) => inside(from, box));
      const grew = view.current.member === before.member && (view.current.conversation?.turns ?? 0) > (before.conversation?.turns ?? 0);
      return resized || dragged || grew;
    }))
    .implies(next(() => atBottomOrHidden() || scrolled()));
});

const firstSight = (): Formula => now(() => settledInView() ? placed() || scrolled() : next(firstSight()));

export const anOpenedConversationShowsItsLatestMessage = always(() => {
  const before = view.current.member;
  return next(() => view.current.member !== null && view.current.member !== before)
    .implies(next(firstSight().and(eventually(() => view.current.conversation?.opening !== true).within(2, "seconds"))));
});

export const draggingAnEdgeOrAMemberLeavesTheConversationStill = always(() => {
  const before = view.current;
  return next(() => {
    const from = draggedFrom();
    if (from === null) return true;
    const onMember = before.members.some((box) => inside(from, box));
    if (!onMember && !before.edges.some((box) => inside(from, box))) return true;
    const after = view.current;
    if (after.member !== before.member) return false;
    const kept = before.conversation, current = after.conversation;
    return !onMember || kept === null || kept.opening || kept.gap <= 1 || current?.top === kept.top;
  });
});
