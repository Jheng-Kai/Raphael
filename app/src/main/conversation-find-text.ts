interface TextRun { nodes: ChildNode[]; text: string; code?: Element }

const continuations = new WeakMap<HTMLElement, HTMLElement[]>();
const deferredCode = new WeakMap<Element, string>();
const temporaryToggles = new WeakMap<HTMLDetailsElement, boolean>();

export function setCodeColors(code: Element, html: string): void {
  if (code.querySelector("mark[data-find-match]")) deferredCode.set(code, html);
  else code.innerHTML = html;
}

export function setFindDisclosure(group: HTMLDetailsElement, open: boolean): void {
  temporaryToggles.set(group, open);
  group.open = open;
}

export function findToggled(group: HTMLDetailsElement): boolean {
  const open = temporaryToggles.get(group);
  temporaryToggles.delete(group);
  return open === group.open;
}

function findRuns(root: HTMLElement | DocumentFragment): TextRun[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const runs: TextRun[] = [];
  let last: ChildNode | undefined;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text, parent = node.parentElement;
    if (!parent || parent.closest(".table-chart, .message-chart, svg, .rich-head, .rich-note, .diagram-view, .rich-form, .katex-mathml")) continue;
    let hidden = parent.closest("[hidden]");
    if (hidden?.matches(".message-diagram > pre")) hidden = hidden.parentElement?.closest("[hidden]") ?? null;
    while (hidden?.matches(".rich-scroll, tr, tbody, thead") && hidden.closest(".message-table")) {
      hidden = hidden.parentElement?.closest("[hidden]") ?? null;
    }
    const event = parent.closest(".event-line");
    if (!event && (!parent.closest(".message-text, .message-code code, .message-table td, .message-table th") || parent.closest("button, .work-section"))) continue;
    if (hidden && root.contains(hidden) && !(event && hidden.classList.contains("work-body"))) continue;
    const code = parent.closest(".message-code pre code");
    if (code) {
      const run = runs[runs.length - 1];
      if (run?.code === code) {
        run.nodes.push(node);
        run.text += node.data;
      } else runs.push({ nodes: [node], text: node.data, code });
      last = undefined;
      continue;
    }
    const part = parent.matches(".whole-word") ? parent : node;
    if (last && last.nextSibling === part) {
      const run = runs[runs.length - 1]!;
      run.nodes.push(part);
      run.text += node.data;
    } else runs.push({ nodes: [part], text: node.data });
    last = part;
  }
  return runs;
}

export function findTexts(html: string): string[] {
  const template = document.createElement("template");
  template.innerHTML = html;
  return findRuns(template.content).map(run => run.text);
}

export function findPattern(query: string): RegExp {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
}

export function setFindCurrent(mark: HTMLElement, current: boolean): void {
  mark.classList.toggle("is-current", current);
  if (current) mark.setAttribute("aria-current", "true");
  else mark.removeAttribute("aria-current");
  for (const piece of continuations.get(mark) ?? []) piece.classList.toggle("is-current", current);
}

export function markFindRuns(root: HTMLElement, query: string): { marks: HTMLElement[]; clear(): void } {
  const marks: HTMLElement[] = [], restore: (() => void)[] = [];
  const pattern = findPattern(query);
  for (const { nodes, text, code } of findRuns(root)) {
    const matches = text.matchAll(pattern);
    let match = matches.next().value;
    if (!match || !query) continue;
    let offset = 0;
    for (const part of code ? nodes.map(node => [node]) : [nodes]) {
      const end = code ? offset + part[0]!.textContent!.length : text.length;
      let start = offset;
      offset = end;
      if (match.index! >= end) continue;
      const fragment = document.createDocumentFragment();
      while (match && match.index! < end) {
        const at = match.index!, after = at + match[0].length;
        if (at > start) fragment.append(text.slice(start, at));
        const mark = document.createElement("mark");
        if (at >= start) marks.push(mark);
        else {
          const first = marks[marks.length - 1]!;
          const pieces = continuations.get(first) ?? [];
          pieces.push(mark);
          continuations.set(first, pieces);
        }
        mark.dataset.findMatch = String(marks.length - 1);
        mark.textContent = text.slice(Math.max(at, start), Math.min(after, end));
        fragment.append(mark);
        start = after;
        if (after > end) break;
        match = matches.next().value;
      }
      if (start < end) fragment.append(text.slice(start, end));
      const parent = part[0]!.parentElement!, painted = [...fragment.childNodes];
      part[0]!.before(fragment);
      for (const node of part) node.remove();
      restore.push(() => {
        if (!root.contains(parent) || painted[0]!.parentElement !== parent) return;
        const colors = code && deferredCode.get(code);
        if (code && colors !== undefined) {
          deferredCode.delete(code);
          code.innerHTML = colors;
        } else {
          painted[0]!.before(...part);
          for (const node of painted) node.remove();
        }
      });
      if (!match) break;
    }
  }
  return { marks, clear() { for (const undo of restore) undo(); } };
}
