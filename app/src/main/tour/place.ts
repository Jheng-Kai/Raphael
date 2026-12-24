export interface Box { left: number; top: number; width: number; height: number }
export type Side = "right" | "left" | "above" | "below" | "inside";

export interface PlaceInput {
  spot: Box | null;
  view: { width: number; height: number };
  bubble: { width: number; height: number };
  slime: number;
  slimeInset?: number;
  clear?: readonly Box[];
  controls?: readonly Box[];
  slimeFirst?: boolean;
  prefer: readonly Side[];
  align?: "center" | "start";
}

export interface Placement { side: Side; slime: Box; bubble: Box }

export const GROUP_GAP = 8;
export const SPOT_GAP = 12;
export const EDGE = 12;
export const EDGE_TOP = 44;

const ALL: readonly Side[] = ["right", "above", "left", "below", "inside"];

const within = (box: Box, view: PlaceInput["view"]): boolean =>
  box.left >= EDGE - 0.5 && box.top >= EDGE_TOP - 0.5 && box.left + box.width <= view.width - EDGE + 0.5 && box.top + box.height <= view.height - EDGE + 0.5;

export const touches = (a: Box, b: Box): boolean =>
  a.left < b.left + b.width && a.left + a.width > b.left && a.top < b.top + b.height && a.top + a.height > b.top;

const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));

export const groundBox = (slime: Box, inset: number): Box => ({ ...slime, left: slime.left - inset, width: slime.width + 2 * inset });

function group(input: PlaceInput, slimeLeft: number, bubbleTop: number, words: "after" | "before"): Placement & { all: Box } {
  const { slime, bubble, slimeInset = 0 } = input;
  slimeLeft = Math.round(slimeLeft);
  bubbleTop = Math.round(bubbleTop);
  const bubbleLeft = words === "after" ? slimeLeft + slime + GROUP_GAP : slimeLeft - GROUP_GAP - bubble.width;
  const bubbleBox: Box = { left: bubbleLeft, top: bubbleTop, width: bubble.width, height: bubble.height };
  const slimeBox: Box = { left: slimeLeft, top: bubbleTop + bubble.height - slime, width: slime, height: slime };
  const ground = groundBox(slimeBox, slimeInset);
  const left = Math.min(bubbleBox.left, ground.left), right = Math.max(bubbleBox.left + bubbleBox.width, ground.left + ground.width);
  const top = Math.min(bubbleBox.top, slimeBox.top), bottom = Math.max(bubbleBox.top + bubbleBox.height, slimeBox.top + slimeBox.height);
  return { side: "inside", slime: slimeBox, bubble: bubbleBox, all: { left, top, width: right - left, height: bottom - top } };
}

function candidate(side: Side, input: PlaceInput): Placement & { all: Box } {
  const { spot, view, bubble, slime, align = "center", slimeInset = 0 } = input;
  if (!spot) {
    const width = slime + GROUP_GAP + bubble.width;
    const left = Math.round((view.width - width) / 2), top = Math.round((view.height - bubble.height) / 2);
    return { ...group(input, left, top, "after"), side: "inside" };
  }
  const middleY = spot.top + spot.height / 2;
  const vertical = clamp(middleY - bubble.height / 2, EDGE_TOP, Math.max(EDGE_TOP, view.height - EDGE - bubble.height));
  if (side === "right") return { ...group(input, spot.left + spot.width + SPOT_GAP + slimeInset, vertical, "after"), side };
  if (side === "left") {
    const width = input.slimeFirst ? slime + GROUP_GAP + bubble.width : slime + slimeInset;
    return { ...group(input, spot.left - SPOT_GAP - width, vertical, input.slimeFirst ? "after" : "before"), side };
  }
  if (side === "above" || side === "below") {
    const top = side === "above" ? spot.top - SPOT_GAP - bubble.height : spot.top + spot.height + Math.max(SPOT_GAP, slime - bubble.height);
    const slimeLeft = align === "start" ? spot.left : spot.left + spot.width / 2 - slime / 2;
    const after = input.slimeFirst || slimeLeft + slime + GROUP_GAP + bubble.width <= view.width - EDGE;
    const placed = group(input, slimeLeft, top, after ? "after" : "before");
    const minShift = Math.max(-placed.all.left, EDGE - placed.bubble.left, EDGE - placed.slime.left);
    const maxShift = Math.min(view.width - placed.all.left - placed.all.width,
      view.width - EDGE - placed.bubble.left - bubble.width, view.width - EDGE - placed.slime.left - slime);
    const shift = clamp(0, minShift, maxShift);
    return { ...group(input, slimeLeft + shift, top, after ? "after" : "before"), side };
  }
  const right = Math.min(spot.left + spot.width, view.width) - 24, bottom = Math.min(spot.top + spot.height, view.height) - 24;
  const top = Math.max(EDGE_TOP + Math.max(0, slime - bubble.height), bottom - bubble.height);
  return { ...group(input, Math.max(EDGE, right - bubble.width - GROUP_GAP - slime), top, "after"), side };
}

function nearestFree(box: Box, bounds: Box, obstacles: readonly Box[]): Box | undefined {
  const { width, height } = box;
  const right = bounds.left + bounds.width, bottom = bounds.top + bounds.height;
  const lefts = [box.left, bounds.left, right - width];
  const tops = [box.top, bounds.top, bottom - height];
  for (const obstacle of obstacles) {
    lefts.push(Math.floor(obstacle.left - width), Math.ceil(obstacle.left + obstacle.width));
    tops.push(Math.floor(obstacle.top - height), Math.ceil(obstacle.top + obstacle.height));
  }
  let best: Box | undefined;
  let distance = Infinity;
  for (const left of lefts) for (const y of tops) {
    if (left < bounds.left || left + width > right || y < bounds.top || y + height > bottom) continue;
    const next = { ...box, left, top: y };
    if (obstacles.some(obstacle => touches(next, obstacle))) continue;
    const offset = Math.abs(left - box.left) + Math.abs(y - box.top);
    if (offset < distance) { best = next; distance = offset; }
  }
  return best;
}

export function placeAroundLayer(input: PlaceInput, layer: Box, header?: Box): Placement | null {
  const { view, spot } = input;
  const clampArea = (left: number, top: number, right: number, bottom: number): Box => {
    left = Math.ceil(Math.max(EDGE, left));
    top = Math.ceil(Math.max(EDGE_TOP, top));
    return { left, top, width: Math.floor(Math.min(view.width - EDGE, right)) - left,
      height: Math.floor(Math.min(view.height - EDGE, bottom)) - top };
  };
  const right = layer.left + layer.width, bottom = layer.top + layer.height;
  const sides = {
    right: clampArea(right + SPOT_GAP, 0, view.width, view.height),
    left: clampArea(0, 0, layer.left - SPOT_GAP, view.height),
  };
  const sideOrder = input.prefer[0] === "left" ? ["left", "right"] as const : ["right", "left"] as const;
  const areas: [Side, Box][] = [
    ...sideOrder.map(side => [side, sides[side]] as [Side, Box]),
    ...(header ? [["inside", clampArea(header.left, header.top, header.left + header.width, header.top + header.height)] as [Side, Box]] : []),
    ["above", clampArea(0, 0, view.width, layer.top - SPOT_GAP)],
    ["below", clampArea(0, bottom + SPOT_GAP, view.width, view.height)],
  ];
  const obstacles = [...(spot ? [spot] : []), ...(input.clear ?? []), ...(input.controls ?? [])];
  for (const [side, bounds] of areas) {
    const desired = candidate(side, { ...input, spot: layer });
    const free = nearestFree(desired.all, bounds, obstacles);
    if (free) {
      const dx = free.left - desired.all.left, dy = free.top - desired.all.top;
      const shift = (box: Box) => ({ ...box, left: box.left + dx, top: box.top + dy });
      return { side, slime: shift(desired.slime), bubble: shift(desired.bubble) };
    }
  }
  return null;
}

export function placeStacked(input: PlaceInput, strip: Box, against: "left" | "right", foot: number): Placement | null {
  const { bubble, slime, view, spot } = input;
  if (bubble.width > strip.width) return null;
  const bubbleLeft = against === "right" ? strip.left + strip.width - bubble.width : strip.left;
  const middle = spot ? spot.top + spot.height / 2 : view.height / 2;
  const top = Math.round(clamp(middle - (foot + bubble.height) / 2 + foot, EDGE_TOP + foot, view.height - EDGE - bubble.height));
  const slimeLeft = Math.round(against === "right" ? bubbleLeft + bubble.width - slime - 16 : bubbleLeft + 16);
  const placed: Placement = {
    side: against === "right" ? "left" : "right",
    slime: { left: slimeLeft, top: top - foot, width: slime, height: slime },
    bubble: { left: Math.round(bubbleLeft), top, width: bubble.width, height: bubble.height },
  };
  return within(placed.slime, view) && within(placed.bubble, view) ? placed : null;
}

export function placeInside(input: PlaceInput, area: Box): Placement {
  const { view } = input;
  const placed = candidate("inside", { ...input, spot: area });
  const left = Math.max(EDGE, area.left), top = Math.max(EDGE_TOP, area.top);
  const bounds = { left, top, width: Math.min(view.width - EDGE, area.left + area.width) - left, height: Math.min(view.height - EDGE, area.top + area.height) - top };
  const most = (box: Box) => box.width * box.height >= area.width * area.height / 2;
  const free = nearestFree(placed.all, bounds, (input.controls ?? []).filter(box => !most(box)));
  if (!free) return placed;
  const shift = (box: Box) => ({ ...box, left: box.left + free.left - placed.all.left, top: box.top + free.top - placed.all.top });
  return { side: "inside", slime: shift(placed.slime), bubble: shift(placed.bubble) };
}

function placeInWindow(input: PlaceInput, placed: ReturnType<typeof candidate>, obstacles: readonly Box[]): Placement {
  const { view, slimeInset = 0 } = input;
  const bounds = { left: EDGE, top: EDGE_TOP, width: view.width - 2 * EDGE, height: view.height - EDGE_TOP - EDGE };
  const found = nearestFree(placed.all, bounds, obstacles);
  if (found) {
    const shift = (box: Box) => ({ ...box, left: box.left + found.left - placed.all.left, top: box.top + found.top - placed.all.top });
    return { side: "inside", slime: shift(placed.slime), bubble: shift(placed.bubble) };
  }
  const ground = nearestFree(groundBox(placed.slime, slimeInset), bounds, obstacles);
  const bubble = nearestFree(placed.bubble, bounds, ground ? [...obstacles, ground] : obstacles);
  if (ground && bubble) return { side: "inside", slime: { ...ground, left: ground.left + slimeInset, width: input.slime }, bubble };
  return candidate("inside", { ...input, spot: null });
}

export function placeGroup(input: PlaceInput): Placement {
  const order = [...input.prefer, ...ALL.filter(side => !input.prefer.includes(side))].filter(side => side !== "inside");
  const clear = [...(input.clear ?? []), ...(input.controls ?? [])];
  const obstacles = input.spot ? [input.spot, ...clear] : clear;
  const fits = ({ all, slime, bubble }: ReturnType<typeof candidate>) => all.left >= 0 && all.left + all.width <= input.view.width &&
    within(slime, input.view) && within(bubble, input.view) &&
    obstacles.every(box => !touches(groundBox(slime, input.slimeInset ?? 0), box) && !touches(bubble, box));
  const inside = candidate("inside", input);
  if (!input.spot && fits(inside)) return inside;
  for (const side of order) {
    const found = candidate(side, input);
    if (fits(found)) return found;
    if (side === "below") continue;
    for (const box of clear) {
      const top = box.top - SPOT_GAP - found.bubble.height;
      if (top >= found.bubble.top) continue;
      const words = found.slime.left < found.bubble.left ? "after" : "before";
      const raised = { ...group(input, found.slime.left, top, words), side };
      if (fits(raised)) return raised;
    }
  }
  return placeInWindow(input, inside, obstacles);
}
