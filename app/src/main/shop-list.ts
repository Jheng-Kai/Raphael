import { isLocalAddress, messageUrl } from "./markdown-text";
import { QUOTE_MAX_CHARS } from "./message-quote";
import { imageAt, type MessageBlock } from "./message-blocks";

export interface ListedProduct {
  title: string;
  price: string;
  about: string;
  store: string;
  url: string;
  line: string;
}

const number = String.raw`\p{Nd}+(?:[.,'’\u066b\u066c\u202f\u00a0 ]\p{Nd}+)*`;
let priceStart: RegExp;

function pricePattern(): RegExp {
  const signs = new Set<string>();
  for (const currency of Intl.supportedValuesOf("currency")) {
    signs.add(currency);
    for (const [locale, currencyDisplay] of [["en", "narrowSymbol"], ["en-GB", "symbol"], ["ja", "symbol"]] as const) {
      const symbol = new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay })
        .formatToParts(1).find(part => part.type === "currency");
      if (symbol) signs.add(symbol.value);
    }
  }
  const escaped = [...signs].sort((a, b) => b.length - a.length).map(sign => sign.replace(/[.*+?${}()|[\]\\]/g, "\\$&"));
  const sign = String.raw`(?:\p{Sc}|${escaped.join("|")})`;
  const dash = String.raw`\s*[-–—~～]\s*`;
  const prefix = String.raw`${sign}\s*${number}(?:${dash}(?:${sign}\s*)?${number})?`;
  const suffix = String.raw`${number}(?:${dash}${number})?\s*${sign}(?![A-Za-z])`;
  const lead = String.raw`[^\p{Nd}\p{P}\p{Sc}]{1,12}?(?=[^\p{Nd}\p{P}]*\p{Sc}|${number}\s*\p{Sc})`;
  return new RegExp(`^(?:${lead})??(?:${prefix}|${suffix})`, "u");
}

const separator = /^\s*[,，、:：;；·]?\s*/u;
const file = /\.(?:pdf|docx?|xlsx?|pptx?|odt|rtf|txt|csv|json|xml|md|zip|rar|gz|7z|dmg|exe|pkg|apk|png|svg|jpe?g|gif|webp|avif|mp[34]|mov|wav|webm)$/i;

function listedItem(source: string): ListedProduct | null {
  if (source.length > QUOTE_MAX_CHARS || !source.startsWith("[") || source.includes("\n")) return null;
  const link = imageAt("!" + source, 0);
  if (!link?.label.trim() || /[[\]]/.test(link.label) || !/^https:\/\//i.test(link.target)) return null;
  const url = messageUrl(link.target);
  if (!url || isLocalAddress(url)) return null;
  const page = new URL(url);
  try {
    if (file.test(decodeURIComponent(page.pathname))) return null;
  } catch { return null; }
  const tail = source.slice(link.end - 1).replace(/\*\*/g, "").replace(separator, "").trimEnd();
  if (tail.includes("](")) return null;
  const amount = /\p{Nd}/u.test(tail) && (priceStart ??= pricePattern()).exec(tail);
  const end = amount ? tail.slice(amount[0].length).search(/,(?!\p{Nd})|:\s|[，、;；：·]|\s+[—–]\s/u) : -1;
  const price = !amount ? "" : end < 0 ? tail : tail.slice(0, amount[0].length + end).trimEnd();
  const about = tail.slice(price.length).replace(separator, "").replace(/^[—–]\s+/u, "");
  const title = link.label.trim();
  return { title, price, about, store: page.hostname.replace(/^www\./, ""), url, line: [title, tail, link.target].filter(Boolean).join("\n") };
}

export function listProducts(block: MessageBlock): ListedProduct[] | null {
  if (block.type !== "list" || block.fragment || block.items.length < 2 || block.items.length > 12) return null;
  const products: ListedProduct[] = [];
  for (const item of block.items) {
    const child = item.blocks[0];
    if (item.task || item.goesOn || item.blocks.length !== 1 || child?.type !== "text") return null;
    const product = listedItem(child.source);
    if (!product) return null;
    products.push(product);
  }
  return products.some(product => product.price) ? products : null;
}
