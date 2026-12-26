import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const SMALLEST = 8 * 1024;
const LARGEST = 128 * 1024;
const SPREAD = 15;

const GEAR = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = Math.imul(byte + 1, 0x9e3779b1);
  value = Math.imul(value ^ (value >>> 15), 0x85ebca77);
  return value ^ (value >>> 13);
});

export function cut(bytes, from) {
  const end = Math.min(bytes.length, from + LARGEST);
  let roll = 0;
  for (let at = from + SMALLEST; at < end; at++) {
    roll = ((roll << 1) + GEAR[bytes[at]]) >>> 0;
    if (roll >>> (32 - SPREAD) === 0) return at + 1;
  }
  return end;
}

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function listed(folder, inside = "") {
  return readdirSync(join(folder, inside), { withFileTypes: true }).flatMap(entry => {
    const path = inside ? `${inside}/${entry.name}` : entry.name;
    return entry.isDirectory() ? listed(folder, path) : [path];
  });
}

export function makeUpdatePack(folder, leaveOut = []) {
  const sizes = new Map(), packed = [];
  const files = listed(folder).filter(path => !leaveOut.includes(path)).sort().map(path => {
    const at = join(folder, path), kind = lstatSync(at);
    if (kind.isSymbolicLink()) return { path, link: readlinkSync(at) };
    const bytes = readFileSync(at), pieces = [];
    for (let from = 0, to; from < bytes.length; from = to) {
      to = cut(bytes, from);
      const piece = bytes.subarray(from, to), mark = sha256(piece).slice(0, 32);
      if (!sizes.has(mark)) {
        const small = deflateRawSync(piece, { level: 9 });
        sizes.set(mark, small.length);
        packed.push(small);
      }
      pieces.push([mark, piece.length, sizes.get(mark)]);
    }
    return { path, sha256: sha256(bytes), mode: kind.mode & 0o777, pieces };
  });
  return { index: JSON.stringify({ files }) + "\n", pack: Buffer.concat(packed) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [folder, output, ...leaveOut] = process.argv.slice(2);
  if (!folder || !output) throw new Error("Usage: node scripts/make-update-pack.mjs FOLDER OUTPUT [FILE TO LEAVE OUT ...]");
  const { index, pack } = makeUpdatePack(folder, leaveOut);
  writeFileSync(`${output}.files.json`, index);
  writeFileSync(`${output}.pack`, pack);
  console.log(`${output}: index ${index.length} bytes, pack ${pack.length} bytes`);
}
