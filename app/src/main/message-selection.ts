import { clipboardHTML, plainElement } from "./message-content";

const OMIT = ".message-actions, .rich-head, .rich-note, .diagram-view, .table-chart, .message-quote, .reaction-row, button, svg";

function coversWords(message: HTMLElement, range: Range): boolean {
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
    .every(part => range.intersectsNode(part));
}

function selectedHTML(range: Range, message: HTMLElement): HTMLElement {
  const holder = document.createElement("div");
  holder.append(range.cloneContents());
  const common = range.commonAncestorContainer;
  let parent = common instanceof Element ? common : common.parentElement;
  while (parent && message.contains(parent) && parent !== message && !parent.matches(".message-text, td, th")) {
    if (parent.matches("li, ul, ol") && !holder.querySelector("li, input")) break;
    if (parent.matches("li, ul, ol, tr, tbody, thead, table, strong, em, b, i, u, s, a, code, pre, blockquote")) {
      const wrap = parent.cloneNode(false);
      while (holder.firstChild) wrap.appendChild(holder.firstChild);
      holder.append(wrap);
    }
    parent = parent.parentElement;
  }
  holder.querySelectorAll(OMIT).forEach(node => node.remove());
  const selected = [...message.querySelectorAll<HTMLInputElement>(".message-task > input")].filter(input => range.intersectsNode(input));
  holder.querySelectorAll<HTMLInputElement>(".message-task > input").forEach((input, index) => {
    if (selected[index]) input.toggleAttribute("checked", selected[index]!.checked);
  });
  return holder;
}

export function messageSelection(message: HTMLElement | null) {
  const selection = getSelection();
  if (!message || !selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const range = selection.getRangeAt(0).cloneRange();
  if (!range.intersectsNode(message)) return;
  const contained = message.contains(range.commonAncestorContainer);
  if (!message.contains(range.startContainer)) range.setStart(message, 0);
  if (!message.contains(range.endContainer)) range.setEnd(message, message.childNodes.length);
  const start = range.startContainer;
  const task = (start instanceof Element ? start : start.parentElement)?.closest<HTMLElement>(".message-task");
  if (task && coversWords(task, range)) range.setStart(task, 0);
  const holder = selectedHTML(range, message);
  const html = clipboardHTML(holder.innerHTML);
  const structured = !!holder.querySelector("input, table");
  const text = structured ? plainElement(holder) : contained ? selection.toString() : range.toString();
  if (text) return { text, html, structured, partial: !coversReply(message, range) };
}

export function copyMessageSelection(event: ClipboardEvent): void {
  const selection = getSelection();
  if (!event.clipboardData || !selection?.rangeCount || selection.isCollapsed) return;
  const node = selection.getRangeAt(0).commonAncestorContainer;
  const message = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(".chat-message");
  if (!message || !message.querySelector(".message-task, .message-table")) return;
  const copied = messageSelection(message);
  if (!copied?.structured) return;
  event.clipboardData.setData("text/plain", copied.text);
  event.clipboardData.setData("text/html", copied.html);
  event.preventDefault();
}
