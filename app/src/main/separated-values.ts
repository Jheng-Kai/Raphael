export function* separatedValues(text: string, separator: "," | "\t"): Generator<string[]> {
  let row: string[] = [], start = 0, quoted = false, escaped = false;
  for (let i = 0; i <= text.length; i++) {
    const char = text[i];
    if (i < text.length && quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') { escaped = true; i++; }
        else quoted = false;
      }
      continue;
    }
    if (char === '"' && !text.slice(start, i).trim()) {
      quoted = true;
      start = i + 1;
      continue;
    }
    if (i < text.length && char !== separator && char !== "\n" && char !== "\r") continue;
    if (i === start && !row.length && i === text.length) return;
    const field = text.slice(start, i);
    const value = text[start - 1] === '"' ? field.replace(/"(?=\s*$)/, "") : field;
    row.push(escaped ? value.replace(/""/g, '"') : value);
    escaped = false;
    if (char !== separator) {
      yield row;
      row = [];
      if (char === "\r" && text[i + 1] === "\n") i++;
    }
    start = i + 1;
  }
}
