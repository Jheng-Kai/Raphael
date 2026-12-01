import { type AnyExtension, getSchema, InputRule, Node, textblockTypeInputRule } from "@tiptap/core";
import { Blockquote } from "@tiptap/extension-blockquote";
import { Bold } from "@tiptap/extension-bold";
import { Code } from "@tiptap/extension-code";
import { CodeBlock } from "@tiptap/extension-code-block";
import { Document } from "@tiptap/extension-document";
import { HardBreak } from "@tiptap/extension-hard-break";
import { Heading } from "@tiptap/extension-heading";
import { Highlight } from "@tiptap/extension-highlight";
import { HorizontalRule } from "@tiptap/extension-horizontal-rule";
import { Italic } from "@tiptap/extension-italic";
import { Link } from "@tiptap/extension-link";
import { BulletList, ListItem, OrderedList } from "@tiptap/extension-list";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Strike } from "@tiptap/extension-strike";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import { Text } from "@tiptap/extension-text";
import { Underline } from "@tiptap/extension-underline";
import { UndoRedo } from "@tiptap/extensions";
import { Fragment, type MarkType, type Node as PMNode, type Schema } from "prosemirror-model";
import { messageUrl } from "./markdown-text";
import { ItemView, MathBlockView, MathInlineView, SummaryView, ToggleView } from "./composer-rich-views";

export type CellAlign = "left" | "center" | "right" | null;

const alignOf = (dom: HTMLElement): CellAlign => {
  const named = /\balign-(left|center|right)\b/.exec(dom.className)?.[1] ?? dom.getAttribute("align") ?? dom.style.textAlign;
  return named === "left" || named === "center" || named === "right" ? named : null;
};

export function markRule(find: RegExp, open: number, type: () => MarkType): InputRule {
  return new InputRule({
    find,
    handler: ({ state, range, match }) => {
      const mark = type();
      const lead = match[1]!.length, inner = match[2]!;
      const from = range.from + lead, innerFrom = from + open, innerTo = innerFrom + inner.length;
      state.tr.delete(innerTo, range.to).delete(from, innerFrom).addMark(from, from + inner.length, mark.create()).removeStoredMark(mark);
    },
  });
}

const AFTER = String.raw`(^|[^\w*\\])`, AFTER_WORD = String.raw`(^|[^\p{L}\p{N}_\\])`;
const pair = (mark: string, edge: string, prefix = AFTER, flags = ""): RegExp =>
  new RegExp(`${prefix}${mark}([^\\s${edge}](?:[^${edge}\\n]*[^\\s${edge}])?)${mark}$`, flags);

const BoldMark = Bold.extend({
  addInputRules() {
    return [markRule(pair(String.raw`\*\*`, "*"), 2, () => this.type), markRule(pair("__", "_", AFTER_WORD, "u"), 2, () => this.type)];
  },
});
const ItalicMark = Italic.extend({
  addInputRules() {
    return [markRule(pair(String.raw`\*`, "*"), 1, () => this.type), markRule(pair("_", "_", AFTER_WORD, "u"), 1, () => this.type)];
  },
});
const StrikeMark = Strike.extend({
  addInputRules() { return [markRule(pair("~~", "~"), 2, () => this.type)]; },
  addKeyboardShortcuts() { return { ...this.parent?.(), "Mod-Shift-x": () => this.editor.commands.toggleStrike() }; },
});
const UnderlineMark = Underline.extend({
  addInputRules() { return [markRule(/(^|[^\\])<u>([^<\n]+)<\/u>$/, 3, () => this.type)]; },
});
const HighlightMark = Highlight.extend({
  addInputRules() { return [markRule(pair("==", "="), 2, () => this.type)]; },
});
const CodeMark = Code.extend({
  excludes: "code",
  addInputRules() { return [markRule(/(^|[^`\\])`([^`\n]+)`$/, 1, () => this.type)]; },
});
const LinkMark = Link.configure({
  openOnClick: false, autolink: false, linkOnPaste: false, enableClickSelection: false, defaultProtocol: "https",
  isAllowedUri: url => !!messageUrl(url), HTMLAttributes: { class: "composer-link", rel: "noreferrer noopener", target: null },
});

const Item = ListItem.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      checked: {
        default: null,
        parseHTML: (element: HTMLElement) => { const task = element.getAttribute("data-task"); return task === "true" ? true : task === "false" ? false : null; },
        renderHTML: (attributes: { checked: boolean | null }) => (attributes.checked === null ? {} : { "data-task": String(attributes.checked) }),
      },
    };
  },
  addNodeView() { return ({ node, view, getPos }) => new ItemView(node, view, () => getPos()); },
});

const NumberedList = OrderedList.extend({ addProseMirrorPlugins: () => [] });

const CodeBlockWithLanguage = CodeBlock.configure({ exitOnTripleEnter: false, exitOnArrowDown: false, exitOnArrowUp: false, defaultLanguage: null }).extend({
  renderHTML({ node }) {
    const language = node.attrs.language as string | null;
    return ["pre", { "data-language": language || null }, ["code", language ? { class: `language-${language}` } : {}, 0]];
  },
  addInputRules() {
    return [textblockTypeInputRule({ find: /^```([\w#+.-]*)\s$/, type: this.type, getAttributes: match => ({ language: match[1]!.toLowerCase() }) })];
  },
  addProseMirrorPlugins: () => [],
});

const Divider = HorizontalRule.extend({ addInputRules: () => [] });

function cellOf<T extends typeof TableCell>(cell: T): T {
  return cell.extend({
    content: "inline*",
    addAttributes() {
      return {
        ...this.parent?.(),
        align: {
          default: null,
          parseHTML: (element: HTMLElement) => alignOf(element),
          renderHTML: (attributes: { align: CellAlign }) => (attributes.align ? { align: attributes.align } : {}),
        },
      };
    },
  }) as T;
}

const Details = Node.create({
  name: "details", group: "block", content: "summary block*", defining: true,
  addAttributes() {
    return { open: { default: true, parseHTML: (element: HTMLElement) => element.hasAttribute("open"), renderHTML: (attributes: { open: boolean }) => (attributes.open ? { open: "" } : {}) } };
  },
  parseHTML() { return [{ tag: "details" }]; },
  renderHTML({ HTMLAttributes }) { return ["details", HTMLAttributes, 0]; },
  addNodeView() { return ({ node }) => new ToggleView(node); },
});
const Summary = Node.create({
  name: "summary", content: "inline*", defining: true, isolating: true,
  parseHTML() { return [{ tag: "summary" }]; },
  renderHTML() { return ["summary", 0]; },
  addNodeView() { return ({ view, getPos }) => new SummaryView(view, () => getPos()); },
});

const MathInline = Node.create({
  name: "mathInline", group: "inline", inline: true, atom: true, selectable: true,
  addAttributes() { return { latex: { default: "", parseHTML: (element: HTMLElement) => element.getAttribute("data-math-inline") ?? "" } }; },
  parseHTML() { return [{ tag: "span[data-math-inline]" }]; },
  renderHTML({ node }) { return ["span", { "data-math-inline": node.attrs.latex, class: "math-inline" }, `$${node.attrs.latex}$`]; },
  addNodeView() { return ({ node }) => new MathInlineView(node); },
});
const MathBlock = Node.create({
  name: "mathBlock", group: "block", content: "text*", marks: "", code: true, defining: true, isolating: true,
  parseHTML() {
    return [{ tag: "div[data-math-block]", preserveWhitespace: "full", getContent: (dom: globalThis.Node, schema: Schema) => {
      const latex = (dom as HTMLElement).getAttribute("data-math-block") ?? "";
      return latex ? Fragment.from(schema.text(latex)) : Fragment.empty;
    } }];
  },
  renderHTML() { return ["div", { "data-math-source": "" }, 0]; },
  addNodeView() { return ({ node }) => new MathBlockView(node); },
});

export function composerExtensions(): AnyExtension[] {
  return [
    LinkMark, BoldMark, ItalicMark, UnderlineMark, StrikeMark, HighlightMark, CodeMark,
    UndoRedo,
    Document, Paragraph, Text,
    HardBreak.configure({ keepMarks: false }),
    Heading.configure({ levels: [1, 2, 3, 4, 5, 6] }),
    Blockquote, BulletList, NumberedList, Item, CodeBlockWithLanguage, Divider,
    Table.configure({ resizable: false, HTMLAttributes: {} }), TableRow, cellOf(TableHeader), cellOf(TableCell),
    Details, Summary, MathInline, MathBlock,
  ];
}

let standalone: Schema | undefined;
export function standaloneSchema(): Schema {
  return standalone ??= getSchema(composerExtensions());
}

export const isBlankLine = (node: PMNode): boolean => node.type.name === "paragraph" && node.content.size === 0;
