import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { expect, it } from "vitest";
import { cut, makeUpdatePack } from "./make-update-pack.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const noise = (name, blocks) => Buffer.concat(Array.from({ length: blocks }, (_, at) => createHash("sha256").update(`${name} ${at}`).digest()));

it("cuts a file where every released app cuts it", () => {
  const bytes = noise("piece", 12_800), sizes = [];
  for (let from = 0, to; from < bytes.length; from = to) sizes.push((to = cut(bytes, from)) - from);
  expect(sizes).toEqual([69842, 13010, 12366, 97343, 9022, 68261, 35277, 75357, 12376, 9178, 7568]);
});

it("packs every piece once, and the list rebuilds each file from them", () => {
  const folder = mkdtempSync(join(tmpdir(), "raphael-pack-"));
  try {
    const files = { "app.exe": noise("app", 9_000), "core/copy.bin": noise("app", 9_000), "core/empty": Buffer.alloc(0), "core/words.txt": Buffer.from("words") };
    mkdirSync(join(folder, "core"));
    for (const [path, bytes] of Object.entries({ ...files, "uninstall.exe": Buffer.from("left out") })) writeFileSync(join(folder, path), bytes);
    const { index, pack } = makeUpdatePack(folder, ["uninstall.exe"]);
    const places = new Map();
    let end = 0;
    const rebuilt = JSON.parse(index).files.map(({ path, sha256: whole, pieces }) => {
      const bytes = Buffer.concat(pieces.map(([mark, size, packed]) => {
        if (!places.has(mark)) places.set(mark, (end += packed) - packed);
        const piece = inflateRawSync(pack.subarray(places.get(mark), places.get(mark) + packed));
        expect([sha256(piece).slice(0, 32), piece.length]).toEqual([mark, size]);
        return piece;
      }));
      expect(sha256(bytes)).toBe(whole);
      return [path, bytes];
    });
    expect(Object.fromEntries(rebuilt)).toEqual(files);
    expect(pack.length).toBe(end);
    expect(end).toBeLessThan(files["app.exe"].length * 1.01);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
