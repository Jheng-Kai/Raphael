import { clipboardHTML, plainElement } from "./message-content";

const NON_TEXT = ".diagram-view, .table-chart, .message-chart, .message-reactions";
const OMIT = `${NON_TEXT}, [hidden], details:not([open]) > :not(summary), .message-actions, .rich-head, .rich-note, .message-quote, button, svg`;

function coversWords(message: Element, range: Range): boolean {
  const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    if (!text.data.trim() || text.parentElement?.closest(OMIT)) continue;
    if (!range.isPointInRange(text, 0) || !range.isPointInRange(text, text.length)) return false;
  }
  return true;
}

function coversReply(message: HTMLElement, range: Range): boolean {
  return coversWords(message, range) && [...message.querySelectorAll(".message-task > input, .message-image, .message-diagram, .rich-form")]
    .every(part => part.closest(OMIT) || range.intersectsNode(part));
}

function selectedHTML(range: Range, message: HTMLElement) {
  const holder = document.createElement("div");
  holder.append(range.cloneContents());
  const common = range.commonAncestorContainer;
  let parent = common instanceof Element ? common : common.parentElement;
  if (parent?.closest(OMIT)) return;
  while (parent && message.contains(parent) && parent !== message && !parent.matches(".message-text, td, th")) {
    if (parent.matches("summary")) break;
    if (parent.matches("li, ul, ol") && !holder.querySelector("li, input") && !(parent.matches("ol > li") && coversWords(parent, range))) break;
    if (parent.matches("li, ul, ol, tr, tbody, thead, table, details, [data-math], strong, em, b, i, u, s, a, code, pre, blockquote, mark.message-mark")) {
      const wrap = parent.cloneNode(false);
      while (holder.firstChild) wrap.appendChild(holder.firstChild);
      holder.append(wrap);
      if (parent.matches("ol, ul")) break;
    }
    parent = parent.parentElement;
  }
  const listRoot = parent?.matches("ol, ul") ? parent : message;
  const lists = [listRoot, ...listRoot.querySelectorAll("ol")].filter(list => list.matches("ol") && range.intersectsNode(list));
  holder.querySelectorAll("ol").forEach((copy, index) => {
    const list = lists[index];
    if (!list) return;
    const first = [...list.children].findIndex(item => range.intersectsNode(item));
    if (first > 0) copy.setAttribute("start", String(Number(list.getAttribute("start") ?? 1) + first));
  });
  const selected = [...message.querySelectorAll<HTMLInputElement>(".message-task > input")].filter(input => range.intersectsNode(input));
  holder.querySelectorAll<HTMLInputElement>(".message-task > input").forEach((input, index) => {
    if (selected[index]) input.toggleAttribute("checked", selected[index]!.checked);
  });
  const omitted = holder.querySelectorAll(OMIT);
  omitted.forEach(node => node.remove());
  const groups = holder.querySelectorAll("details");
  for (const group of groups) {
    const summary = group.querySelector(":scope > summary");
    if (summary) {
      const line = document.createElement("p");
      line.append(...summary.childNodes);
      summary.replaceWith(line);
    }
    group.replaceWith(...group.childNodes);
  }
  return { holder, filtered: omitted.length > 0 || groups.length > 0 };
}

export function messageSelection(message: HTMLElement | null) {
  const selection = getSelection();
  if (!message || !selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const range = selection.getRangeAt(0).cloneRange();
  if (!range.intersectsNode(message)) return;
  const contained = message.contains(range.commonAncestorContainer);
  if (!message.contains(range.startContainer)) range.setStart(message, 0);
  if (!message.contains(range.endContainer)) range.setEnd(message, message.childNodes.length);
  if (message.matches(".owner-message")) {
    const excluded = [...message.querySelectorAll(NON_TEXT)].some(node => range.intersectsNode(node));
    const selected = excluded ? selectedHTML(range, message) : undefined;
    if (excluded && !selected) return;
    const text = selected ? plainElement(selected.holder, true) : contained ? selection.toString() : range.toString();
    return text ? { text, html: "", structured: false, partial: !coversReply(message, range) } : undefined;
  }
  const start = range.startContainer;
  const task = (start instanceof Element ? start : start.parentElement)?.closest<HTMLElement>(".message-task");
  if (task && coversWords(task, range)) range.setStart(task, 0);
  const selected = selectedHTML(range, message);
  if (!selected) return;
  const { holder, filtered } = selected;
  const html = clipboardHTML(holder.innerHTML);
  const structured = filtered || !!holder.querySelector("input, table, ol, [data-math]");
  const text = structured ? plainElement(holder) : contained ? selection.toString() : range.toString();
  if (text && (!filtered || text.trim())) return { text, html, structured, partial: !coversReply(message, range) };
}

export function copyMessageSelection(event: ClipboardEvent): void {
  const selection = getSelection();
  if (!event.clipboardData || !selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0), node = range.commonAncestorContainer;
  const message = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(".chat-message");
  if (!message || message.matches("[data-msg-editor]")) return;
  const owner = message.matches(".owner-message");
  const marked = !owner && [...message.querySelectorAll("mark:not(.message-mark)")].some(mark => range.intersectsNode(mark));
  if (!owner && !marked && !message.querySelector(`${NON_TEXT}, .message-task, .message-table, ol, [data-math], details, .message-diagram, [hidden]`)) return;
  const copied = messageSelection(message);
  if (!copied) { event.preventDefault(); return; }
  if (!owner && !marked && !copied.structured) return;
  event.clipboardData.setData("text/plain", copied.text);
  if (copied.html) event.clipboardData.setData("text/html", copied.html);
  event.preventDefault();
}
