import { bareUrl, messageUrl } from "./message-content";

export interface LinkRange { start: number; end: number }

export function shortenLinks(text: string): string {
  return text;
}

export function linkRanges(text: string): LinkRange[] {
  const ranges: LinkRange[] = [];
  for (const match of text.matchAll(/https?:\/\//gi)) {
    if (ranges.length && match.index < ranges[ranges.length - 1]!.end) continue;
    const address = bareUrl(text.slice(match.index));
    if (messageUrl(address)) ranges.push({ start: match.index, end: match.index + address.length });
  }
  return ranges;
}

const OPEN_END = /(?:^|\n)(?: *(?:[-+*]|\d{1,9}[.)])(?: \[[ xX]\])? | *>)$/;

export function wholeLinks(text: string): string {
  for (let next = text.replace(OPEN_END, ""); next !== text; next = text.replace(OPEN_END, "")) text = next;
  return text;
}
