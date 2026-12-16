import { esc } from "./ui";

export const POINT_LABEL_MAX = 60;
export function pointAttrs(label: string, text: string): string {
  const short = [...label].length > POINT_LABEL_MAX ? `${[...label].slice(0, POINT_LABEL_MAX - 1).join("")}…` : label;
  return ` data-point="${esc(short)}" data-point-text="${esc(text)}"`;
}
