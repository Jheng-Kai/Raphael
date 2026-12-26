import { expect, test } from "vitest";
import { parseMessageBlocks } from "./message-blocks";
import { listProducts } from "./shop-list";

const read = (...tails: string[]) => listProducts(parseMessageBlocks(tails.map((tail, i) => `- [Item ${i}](https://example.org/${i})${tail}`).join("\n"))[0]!);

test("a price stays readable when it is bold, a range or has a short word before it", () => {
  const list = read("，約 **NT$199–219**：記憶泡棉通用款，最省", "，**NT$499**：有絨面", ", around $20, soft", ": from 15 €: firm");
  expect(list?.map(item => [item.price, item.about])).toEqual([
    ["約 NT$199–219", "記憶泡棉通用款，最省"], ["NT$499", "有絨面"], ["around $20", "soft"], ["from 15 €", "firm"],
  ]);
  expect(list?.[0]!.line).not.toContain("**");
});

test("ratings, counts and words before a number make no price", () => {
  for (const tail of [", fits ALL 12 colours", "：4.7 分，約 290 元起，開到 21:30", ", sold 300 for $9", ", free delivery on orders over $50"]) expect(read(tail, tail), tail).toBeNull();
});
