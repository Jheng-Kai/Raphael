export function fileText(data: ArrayBuffer): string {
  const [a, b] = new Uint8Array(data, 0, Math.min(2, data.byteLength));
  const encoding = a === 0xfe && b === 0xff ? "utf-16be" : a === 0xff && b === 0xfe ? "utf-16le" : "utf-8";
  const text = new TextDecoder(encoding).decode(data);
  if (text.includes("\0")) throw new Error("Binary text");
  return text;
}
