interface TextRun { nodes: ChildNode[]; text: string }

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
  let last: ChildNode | undefined, previousCode: Element | null = null;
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
      if (code !== previousCode) runs.push({ nodes: [...code.childNodes], text: code.textContent ?? "" });
      previousCode = code;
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

export function markFindRuns(root: HTMLElement, query: string): { marks: HTMLElement[]; clear(): void } {
  const marks: HTMLElement[] = [], restore: (() => void)[] = [];
  const pattern = findPattern(query);
  for (const { nodes, text } of findRuns(root)) {
    let start = 0;
    const fragment = document.createDocumentFragment();
    for (const match of text.matchAll(pattern)) {
      const at = match.index!;
      if (at > start) fragment.append(text.slice(start, at));
      const mark = document.createElement("mark");
      mark.dataset.findMatch = String(marks.length);
      mark.textContent = match[0];
      marks.push(mark); fragment.append(mark);
      start = at + match[0].length;
    }
    if (!start) continue;
    if (start < text.length) fragment.append(text.slice(start));
    const parent = nodes[0]!.parentElement!, painted = [...fragment.childNodes];
    nodes[0]!.before(fragment);
    for (const node of nodes) node.remove();
    restore.push(() => {
      if (!root.contains(parent) || painted[0]!.parentElement !== parent) return;
      const colors = deferredCode.get(parent);
      if (colors !== undefined) {
        deferredCode.delete(parent);
        parent.innerHTML = colors;
      } else {
        painted[0]!.before(...nodes);
        for (const node of painted) node.remove();
      }
    });
  }
  return { marks, clear() { for (const undo of restore) undo(); } };
}
