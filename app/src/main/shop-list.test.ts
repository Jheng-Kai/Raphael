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

test("a size may stand before the price, and a full stop ends it", () => {
  const list = read("｜500ml、$1,099。彈蓋，好開", "｜約 500 mL，定價 $700。附茶隔", " | 1.2 kg, 0.5 L, 15 €. Firm", "｜500ml。目前售完");
  expect(list?.map(item => [item.price, item.about])).toEqual([
    ["$1,099", "500ml · 彈蓋，好開"], ["定價 $700", "約 500 mL · 附茶隔"], ["15 €", "1.2 kg, 0.5 L · Firm"], ["", "500ml。目前售完"],
  ]);
});

test("ratings, counts and words before a number make no price", () => {
  for (const tail of [", fits ALL 12 colours", "：4.7 分，約 290 元起，開到 21:30", ", sold 300 for $9", ", free delivery on orders over $50"]) expect(read(tail, tail), tail).toBeNull();
});
