import { pointerMoved } from "./focus-keys";
import { lookAgain } from "./slime-eyes";

const keyOf = (row: HTMLElement): string =>
  row.getAttributeNames().filter(name => name.startsWith("data-") && name !== "data-lit").map(name => `${name}=${row.getAttribute(name)}`).join();

export function litRows(rows: HTMLElement): { drawn(words: string): void; key(event: KeyboardEvent): boolean } {
  let asked: string | null = null, chosen = "";
  const all = (): HTMLButtonElement[] => Array.from(rows.querySelectorAll<HTMLButtonElement>(":scope > button"));
  const light = (row: HTMLElement | undefined): void => {
    for (const other of all()) other.toggleAttribute("data-lit", other === row);
    chosen = row ? keyOf(row) : "";
    lookAgain();
  };
  const onRow = (event: Event): void => {
    const row = (event.target as Element).closest("button");
    if (row) light(row);
  };
  rows.addEventListener("focusin", onRow);
  rows.addEventListener("pointermove", event => { if (pointerMoved(event)) onRow(event); });
  return {
    drawn(words) {
      const found = all(), same = words.trim() === asked;
      asked = words.trim();
      light((same ? found.find(row => keyOf(row) === chosen) : undefined) ?? found[0]);
    },
    key(event) {
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      const target = event.target as Element;
      if ((!step && event.key !== "Enter") || !(target instanceof HTMLInputElement || rows.contains(target))) return false;
      const found = all(), at = found.findIndex(row => row.hasAttribute("data-lit"));
      if (!step) { found[at]?.click(); return true; }
      const next = found[(at + step + found.length) % found.length];
      next?.focus();
      next?.scrollIntoView?.({ block: "nearest" });
      return true;
    },
  };
}
