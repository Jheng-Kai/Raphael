import { scene, wait, check, click, scroll, member, room, hover, focus, key } from "./steps.mjs";
const table = '.rich-block.message-table';
const diagram = '.message-diagram[data-diagram-state="rendered"]';
// R-UI-173: the drawn chart under the card's header opens the larger view, which zooms and drags.
const chart = `${diagram} > .diagram-view`, larger = '.diagram-dialog .diagram-stage .diagram-pan > svg';
const zoomed = [{ action: "wheel", selector: ".diagram-dialog .diagram-stage", deltaY: -300 }, { action: "wheel", selector: ".diagram-dialog .diagram-stage", deltaY: -300 },
  { action: "pointer-drag", selector: ".diagram-dialog .diagram-stage", dx: -140, dy: -50 },
  { action: "pointer-drag", selector: ".diagram-dialog .diagram-stage", dx: 60, dy: 30, button: "right", expectMenuClosed: true }];
const ready = [wait(table), scroll('.message-code:not(.message-diagram)'), wait('.message-code[data-highlighted="true"]'), scroll('.message-diagram'), wait(diagram), check("rich-content"), check("reply-measure")];
const localPath = '.message-text code[data-message-path][role="link"]';
const localPathReply = [member(1), wait(localPath), scroll(localPath)];
const recovered = [wait('.thread a[data-url="https://example.com/reply"]'), wait('.thread .message-code[data-complete="false"]'), check("recovered-reply")];
export default [
  scene("recovered-member-reply", "A member's stored malformed reply keeps its later links, list and code", [member(1), ...recovered], { richReply: "brokenReply" }),
  scene("recovered-room-reply", "A room shows the words of a stored malformed reply", [room(1), ...recovered], { richReply: "brokenReply" }),
  scene("team-file-reply", "A file of the team folder is a real button in the reply", [wait('[data-act="team-file-open"]')], { richReply: "teamFile" }),
  scene("reply-local-path", "A member's checked local path looks like the other inline code at rest", [...localPathReply, check("reply-local-path")], { richReply: "clickablePaths" }),
  scene("reply-local-path-hover", "A checked local path gains only a thin underline and a pointer", [...localPathReply, hover(localPath), check("reply-local-path-hover")], { richReply: "clickablePaths" }),
  scene("reply-local-links", "Links written as [words](<D:\path>) or with a title read as words and a path, never raw markdown", [wait('.ra-scroll code')], { richReply: "localLinks" }),
  scene("rich-reply-html", "A reply draws Markdown and supported HTML together using its usual cards", [wait('.message-image'), check("reply-html-content")], { richReply: "html" }),
  scene("rich-chief", "Chief reply has ordered rich cards outside text bubbles", [...ready, scroll(table)], { richReply: true }),
  scene("rich-member", "Member reply shares the same typed rich content", [member(1), ...ready, scroll(table)], { richReply: true }),
  scene("rich-room", "Group reply shares the same rich cards", [room(1), ...ready, scroll(table)], { richReply: true }),
  scene("rich-code", "Code keeps its language header and local horizontal scrolling", [...ready, scroll('.message-code:not(.message-diagram)'), check("rich-code")], { richReply: true }),
  scene("rich-diagram", "Mermaid draws SVG without HTML or active links", [...ready, scroll(diagram), check("rich-diagram")], { richReply: true }),
  scene("rich-source", "Diagram source toggles inside its card", [...ready, click(`${diagram} [data-rich-act="view-source"]`), wait(`${diagram} pre:not([hidden])`), scroll(`${diagram} pre`), check("rich-source")], { richReply: true }),
  scene("rich-expand", "Diagram uses the shared large dialog and close controls", [...ready, click(`${diagram} [data-rich-act="expand"]`), wait('.rich-view-dialog svg'), check("rich-expand")], { richReply: true }),
  scene("rich-diagram-hover", "The pointer over a drawn diagram's chart shows it opens: a pointer and one calm grey step over the chart", [...ready, scroll(diagram), hover(chart), check("rich-diagram-hover")], { richReply: true }),
  scene("rich-diagram-press", "Pressing the chart opens the larger view fitted, with − + reset beside its × and one quiet line of how to use it", [...ready, scroll(diagram), click(chart), wait(larger), check("rich-diagram-view")], { richReply: true }),
  scene("rich-diagram-key", "Enter on the focused chart opens the same larger view", [...ready, scroll(diagram), focus(chart), key("Enter"), wait(larger), check("rich-diagram-view")], { richReply: true }),
  scene("rich-diagram-zoomed", "The larger diagram zooms with the wheel and moves when dragged with the left or the right button, with no menu", [...ready, scroll(diagram), click(chart), wait(larger), ...zoomed, check("rich-diagram-zoomed")], { richReply: true }),
  scene("rich-image", "Remote image is a consent card without an image request", [...ready, scroll('.message-image'), check("rich-image")], { richReply: true }),
  scene("rich-image-loaded", "Explicit image consent loads without referrer and can expand", [...ready, click('[data-rich-act="load-image"]'), wait('.message-image img'), check("rich-image-loaded"), click('[data-rich-act="expand-image"]'), wait('.rich-view-dialog img')], { richReply: true }),
  scene("rich-table-example", "Owner's three-column example wraps Chinese text and keeps inline links", [wait(table), scroll(table), check("rich-table-example")], { richReply: "table" }),
  scene("rich-invalid", "Invalid Mermaid keeps source with a quiet note", [wait('.message-diagram[data-diagram-state="source"]'), check("rich-fallback")], { richReply: "invalid" }),
  scene("rich-streaming", "Unclosed Mermaid stays readable source until finished", [wait('.message-diagram[data-complete="false"]'), check("rich-fallback")], { richReply: "streaming" }),
  scene("rich-sequence", "Sequence diagram uses the same token-derived theme", [wait(diagram), check("rich-diagram")], { richReply: "sequence" }),
  scene("rich-line-breaks", "A flowchart whose labels break a line with <br/> is drawn, each label on two lines", [wait(diagram), check("rich-diagram"), check("rich-line-breaks")], { richReply: "breaks" }),
  ...["class", "state", "er", "architecture"].map(type => scene(`rich-${type}`, `${type} Mermaid diagram uses the same strict renderer`, [wait(diagram), check("rich-diagram")], { richReply: type })),
  scene("rich-wide-table", "Wide tables scroll inside their card as a last resort", [wait(table), check("rich-wide-table")], { richReply: "wide" }),
  // A file linked by its file:// address stood as one long run of words and pushed the table's last columns out of the card.
  scene("rich-file-link-table", "A file linked by its file:// address shows its path, which wraps, and the whole table fits its card", [wait(table), scroll(table), check("rich-file-link-table")], { richReply: "fileLinkTable" }),
  // #307: four columns of short words beside one of long text once squeezed that column to one character a line.
  scene("rich-table-short-columns", "A long column beside many short ones keeps room for several words and never splits 12V or CAN", [wait(table), scroll(table), check("rich-table-short-columns")], { richReply: "shortColumns" }),
];
