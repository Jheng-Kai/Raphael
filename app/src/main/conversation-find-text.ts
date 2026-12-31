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

const holdsTogether = (node: Node | null): boolean => node instanceof Element && node.matches(".whole-word, .with-marks, .link-hold, .mark-pair");

function followingNode(node: Node): Node | null {
  let at = node;
  while (!at.nextSibling && holdsTogether(at.parentNode)) at = at.parentNode!;
  let next: Node | null = at.nextSibling;
  while (next?.nodeName === "WBR") next = next.nextSibling;
  while (holdsTogether(next)) next = next!.firstChild;
  return next;
}

function findRuns(root: HTMLElement | DocumentFragment): TextRun[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const runs: TextRun[] = [];
  let last: ChildNode | undefined;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text, parent = node.parentElement;
    if (!parent || parent.closest(".table-chart, .message-chart, svg, .rich-head, .rich-note, .diagram-view, .rich-form:not([data-product-list]), .katex-mathml")) continue;
    let hidden = parent.closest("[hidden]");
    if (hidden?.matches(".message-diagram > pre")) hidden = hidden.parentElement?.closest("[hidden]") ?? null;
    while (hidden?.matches(".rich-scroll, tr, tbody, thead") && hidden.closest(".message-table")) {
      hidden = hidden.parentElement?.closest("[hidden]") ?? null;
    }
    const event = parent.closest(".event-line");
    if (!event && (!parent.closest(".message-text, [data-product-list], .message-code code, .message-table td, .message-table th") || parent.closest("button, .work-section"))) continue;
    if (hidden && root.contains(hidden) && !(event && hidden.classList.contains("work-body"))) continue;
    const code = parent.closest(".message-code pre code") ?? parent.closest(".event-state") ?? event;
    if (code) {
      const run = runs[runs.length - 1];
      if (run?.code === code) {
        run.nodes.push(node);
        run.text += node.data;
      } else runs.push({ nodes: [node], text: node.data, code });
      last = undefined;
      continue;
    }
    if (last && followingNode(last) === node) {
      const run = runs[runs.length - 1]!;
      run.nodes.push(node);
      run.text += node.data;
    } else runs.push({ nodes: [node], text: node.data });
    last = node;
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
    for (const node of nodes) {
      const end = offset + node.textContent!.length;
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
      const parent = node.parentElement!, painted = [...fragment.childNodes];
      node.before(fragment);
      node.remove();
      restore.push(() => {
        if (!root.contains(parent) || painted[0]!.parentElement !== parent) return;
        const colors = code && deferredCode.get(code);
        if (code && colors !== undefined) {
          deferredCode.delete(code);
          code.innerHTML = colors;
        } else {
          painted[0]!.before(node);
          for (const node of painted) node.remove();
        }
      });
      if (!match) break;
    }
  }
  return { marks, clear() { for (const undo of restore) undo(); } };
}
