// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentTurn, AppContext, MainEvent } from "../types";

const api = vi.hoisted(() => ({
  agentHistoryList: vi.fn(),
  membersGreet: vi.fn(async () => ({ turn_id: 1 })),
  agentHistoryClear: vi.fn(),
  agentHistorySearch: vi.fn(),
  agentAskText: vi.fn(),
  agentQuestionOpen: vi.fn(),
  agentQuestionAnswer: vi.fn(),
  workerCancel: vi.fn(),
  workerRerun: vi.fn(),
  core: vi.fn(),
  openAttachment: vi.fn(),
  copyAttachment: vi.fn(),
  saveAttachment: vi.fn(),
  revealAttachment: vi.fn(),
}));
vi.mock("../api", () => api);
vi.mock("../ui", async original => ({ ...(await original<typeof import("../ui")>()), toaster: { info: vi.fn() } }));

import { Cleared } from "../cleared";
import { createAgent } from "./agent";
import { installContextMenus } from "../context-menu";
import { closeMenu, toaster } from "../ui";

const FIRST = `${"b".repeat(32)}.png`, SECOND = `${"c".repeat(32)}.jpg`, REPORT = `${"d".repeat(32)}.pdf`;
const PNG = btoa("synthetic png bytes");
const flush = async (): Promise<void> => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const media = (seq: number, id: string, name: string, mime: string, original?: true) => ({ seq, kind: "media" as const, at_ms: seq, text: JSON.stringify({ attachment: { id, name, mime, size: 1727, original } }) });
const turn = (): AgentTurn => ({
  id: 7, created_at_ms: Date.parse("2026-11-14T08:00:00+08:00"), question: "畫兩張辦公室的圖", route: "answer", prefix: "", text: "兩張都畫好了。", detail: null, status: "done",
  session_id: "pictures-7", source: "app", member_id: 0, conversation_id: 1, reactions: { "2": ["❤️"] },
  messages: [media(1, FIRST, "office.png", "image/png"), media(2, SECOND, "office-night.jpg", "image/jpeg"), media(3, REPORT, "report.pdf", "application/pdf"), { seq: 4, kind: "reply", at_ms: 4, text: "兩張都畫好了。" }],
});

let written: Record<string, Promise<Blob> | Blob>[] = [];
class FakeClipboardItem { constructor(readonly items: Record<string, Promise<Blob> | Blob>) { written.push(items); } }

beforeEach(() => {
  document.body.innerHTML = "";
  for (const fn of Object.values(api)) fn.mockReset();
  api.agentQuestionOpen.mockResolvedValue(null);
  api.agentHistoryList.mockResolvedValue({ turns: [turn()] });
  api.agentAskText.mockResolvedValue({});
  api.core.mockImplementation(async (method: string, params: { id?: string }) => method === "attachments.get" && params.id === FIRST ? { mime: "image/png", data: PNG } : null);
  written = [];
  vi.stubGlobal("ClipboardItem", FakeClipboardItem);
  Object.defineProperty(navigator, "clipboard", { value: { write: vi.fn(async () => {}), writeText: vi.fn(async () => {}) }, configurable: true });
});
afterEach(() => { document.body.innerHTML = ""; vi.unstubAllGlobals(); });

const open = async () => {
  const agent = createAgent({ go: vi.fn(), device: () => ({ dictation_mode: "hold" }), onEvent: (_handler: (event: MainEvent) => void) => () => {}, undo: { begin: vi.fn() }, cleared: new Cleared() } as unknown as AppContext);
  document.body.append(agent.el); agent.show(); await flush();
  return agent;
};
const actionRow = (message: Element): Element | null => message.querySelector(":scope > .message-actions, :scope > .ans-line > .message-actions:not(.part-actions)");
const acts = (message: Element): (string | undefined)[] => [...actionRow(message)?.querySelectorAll<HTMLElement>(":scope > button") ?? []].map(button => button.dataset.act);

test("a picture the member sent stands as a message with the actions of a reply beside it", async () => {
  const agent = await open();
  const pictures = [...agent.el.querySelectorAll<HTMLElement>('.tn[data-id="7"] .chat-message[data-picture]')];
  expect(pictures.map(picture => picture.dataset.message)).toEqual(["1", "2"]);
  const reply = agent.el.querySelector<HTMLElement>('.tn[data-id="7"] .chat-message[data-reply]')!;
  expect(acts(reply)).toEqual(["copy-message", "read-aloud", "more-message"]);
  for (const picture of pictures) {
    expect(acts(picture)).toEqual(acts(reply).filter(act => act !== "read-aloud"));
    expect(picture.querySelector('[data-act="copy-message"]')!.getAttribute("aria-label")).toBe("複製圖片");
    const row = (message: Element): string => {
      const actions = actionRow(message)!.cloneNode(true) as Element;
      actions.querySelector('[data-act="read-aloud"]')?.remove();
      actions.querySelector('[data-act="copy-message"]')?.remove();
      return actions.innerHTML.replace(/data-regenerate="\w+"/, "").replace(/(data-focus="[\w-]+:turn:7:)\d+:/g, "$1");
    };
    expect(row(picture)).toBe(row(reply));
    expect(picture.querySelector(":scope > .attachment-image .attachment-picture[data-act='attachment-image'] img[data-attachment]")).not.toBeNull();
  }
  expect(pictures[1]!.querySelector(":scope > .attachment-image > .message-reactions [data-reaction]")?.textContent).toBe("❤️");
  expect(pictures[0]!.querySelector(".message-reactions")).toBeNull();
  const report = agent.el.querySelector<HTMLElement>('.tn[data-id="7"] .chat-message[data-message="3"]')!;
  expect(report.hasAttribute("data-picture")).toBe(false);
  expect(acts(report)).toEqual(["more-message"]);
  agent.hide();
});

test("pictures sent one after another share a row and keep their own actions, and one alone or a document stands outside it", async () => {
  const third = `${"e".repeat(32)}.png`, last = `${"f".repeat(32)}.png`;
  const value = turn();
  value.messages = [...value.messages!.slice(0, 3), media(5, third, "plan.png", "image/png"), { seq: 6, kind: "reply", at_ms: 6, text: "兩張都畫好了。" }, media(7, FIRST, "a.png", "image/png"), media(8, SECOND, "b.jpg", "image/jpeg"), media(9, last, "c.png", "image/png")];
  api.agentHistoryList.mockResolvedValue({ turns: [value] });
  const agent = await open();
  const rows = [...agent.el.querySelectorAll<HTMLElement>('.tn[data-id="7"] .picture-row')];
  expect(rows.map(row => [...row.children].map(node => (node as HTMLElement).dataset.message))).toEqual([["1", "2"], ["7", "8", "9"]]);
  for (const node of rows.flatMap(row => [...row.children])) expect(acts(node)).toEqual(["copy-message", "more-message"]);
  for (const alone of ["3", "5"]) expect(agent.el.querySelector(`.chat-message[data-message="${alone}"]`)!.closest(".picture-row")).toBeNull();
  agent.hide();
});

test("replying to a picture quotes it in the composer as the picture, and the quote goes with the message", async () => {
  const agent = await open();
  agent.el.querySelector<HTMLElement>('.chat-message[data-message="1"] [data-act="more-message"]')!.click(); await flush();
  document.querySelector<HTMLElement>('#app-popover [data-pick="reply"]')!.click(); await flush();
  const card = agent.el.querySelector<HTMLElement>(".cmp-quote")!;
  expect(card.hidden).toBe(false);
  expect(card.querySelector(".message-quote.has-picture .quote-thumb")?.getAttribute("data-attachment")).toBe(FIRST);
  expect(card.querySelector(".quote-text")!.textContent).toBe("圖片");
  expect(card.textContent).not.toContain("attachment:");
  const input = agent.el.querySelector<HTMLTextAreaElement>(".composer .cmp-input")!;
  input.value = "第一張的燈光再暖一點"; input.dispatchEvent(new Event("input", { bubbles: true }));
  agent.el.querySelector<HTMLFormElement>(".composer")!.requestSubmit(); await flush();
  expect(api.agentAskText).toHaveBeenCalledOnce();
  const quote = api.agentAskText.mock.calls[0]![3].quote;
  expect(quote.text).toBe(`[office.png](attachment:${FIRST})`);
  expect(quote.author).toBeTruthy();
  agent.hide();
});

test("a picture's ⋯ offers 複製圖片, which puts the picture itself on the clipboard as PNG", async () => {
  const agent = await open();
  agent.el.querySelector<HTMLElement>('.chat-message[data-message="1"] [data-act="more-message"]')!.click(); await flush();
  const items = [...document.querySelectorAll<HTMLElement>("#app-popover [data-pick]")];
  expect(items.map(item => [item.dataset.pick, item.textContent])).toEqual([["reply", "回覆"], ["copy", "複製圖片"]]);
  expect(document.querySelector("#app-popover .menu-reactions")).not.toBeNull();
  items[1]!.click(); await flush();
  expect(api.core).toHaveBeenCalledWith("attachments.get", { id: FIRST });
  expect(navigator.clipboard.write).toHaveBeenCalledOnce();
  expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
  expect(written).toHaveLength(1);
  expect(Object.keys(written[0]!)).toEqual(["image/png"]);
  const blob = await written[0]!["image/png"]!;
  expect(blob.type).toBe("image/png");
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(Uint8Array.from(atob(PNG), c => c.charCodeAt(0)));
  agent.hide();
});

test("a right click on a picture the member sent offers one 複製圖片, and on a file the owner sent 複製檔案, which copies that file under its name", async () => {
  const stop = installContextMenus(document);
  api.copyAttachment.mockResolvedValue(undefined);
  api.agentHistoryList.mockResolvedValue({ turns: [{ ...turn(), attachments: [{ id: REPORT, name: "季度報告.pdf", mime: "application/pdf", size: 1727 }] }] });
  const agent = await open();
  const menuOn = async (target: Element): Promise<HTMLElement[]> => {
    target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 2, clientX: 50, clientY: 50 }));
    target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 50, clientY: 50 }));
    await flush();
    return [...document.querySelectorAll<HTMLElement>("#app-popover [data-pick]")];
  };
  const picture = agent.el.querySelector('.chat-message[data-message="1"] .attachment-picture, .chat-message[data-message="1"] img')!;
  const onPicture = await menuOn(picture);
  expect(onPicture.filter(item => item.textContent === "複製圖片")).toHaveLength(1);
  closeMenu(); await flush();
  const file = agent.el.querySelector('.chat-message[data-message="question"] .attachment-file[data-id]')!;
  const onFile = await menuOn(file);
  const copy = onFile.find(item => item.dataset.pick === "copy-attachment")!;
  expect(copy.textContent).toBe("複製檔案");
  copy.click(); await flush();
  expect(api.copyAttachment).toHaveBeenCalledWith(REPORT, "季度報告.pdf");
  agent.hide(); stop();
});

test("a file a member attached offers only its file actions on a right click, 另存新檔… and 在檔案總管中顯示 among them, and a file the owner sent no 在檔案總管中顯示", async () => {
  const stop = installContextMenus(document);
  api.saveAttachment.mockResolvedValue(true);
  api.revealAttachment.mockRejectedValue(new Error("file unavailable"));
  api.agentHistoryList.mockResolvedValue({ turns: [{ ...turn(), attachments: [{ id: FIRST, name: "草稿.png", mime: "image/png", size: 1727 }],
    messages: [media(3, REPORT, "report.pdf", "application/pdf", true), { seq: 4, kind: "reply", at_ms: 4, text: "報告在這裡。" }] }] });
  const agent = await open();
  const menuOn = async (target: Element): Promise<HTMLElement[]> => {
    closeMenu(); await flush();
    target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 2, clientX: 50, clientY: 50 }));
    target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 50, clientY: 50 }));
    await flush();
    return [...document.querySelectorAll<HTMLElement>("#app-popover [data-pick]")];
  };
  const report = agent.el.querySelector('.chat-message[data-message="3"] .attachment-file[data-id]')!;
  const picks = (items: HTMLElement[]) => items.filter(item => ["save-attachment", "show-original"].includes(item.dataset.pick!)).map(item => [item.dataset.pick, item.textContent]);
  const onReport = await menuOn(report);
  expect(onReport.map(item => item.dataset.pick)).toEqual(["copy-attachment", "save-attachment", "show-original"]);
  expect(picks(onReport)).toEqual([["save-attachment", "另存新檔…"], ["show-original", "在檔案總管中顯示"]]);
  expect(document.querySelector("#app-popover .menu-reactions")).toBeNull();
  (await menuOn(report)).find(item => item.dataset.pick === "save-attachment")!.click(); await flush();
  expect(api.saveAttachment).toHaveBeenCalledWith(REPORT, "report.pdf");
  (await menuOn(report)).find(item => item.dataset.pick === "show-original")!.click(); await flush();
  expect(api.revealAttachment).toHaveBeenCalledWith(REPORT);
  expect(toaster.info).toHaveBeenCalledWith("無法開啟這個路徑。");
  const sent = agent.el.querySelector('.chat-message[data-message="question"] .attachment-picture[data-attachment]')!;
  expect(picks(await menuOn(sent))).toEqual([["save-attachment", "另存新檔…"]]);
  agent.hide(); stop();
});

test("a reaction to a picture names that picture's message", async () => {
  const agent = await open();
  agent.el.querySelector<HTMLElement>('.chat-message[data-message="2"] [data-act="more-message"]')!.click(); await flush();
  document.querySelector<HTMLElement>('#app-popover .menu-reactions [data-lead="👍"]')!.click(); await flush();
  expect(api.core).toHaveBeenCalledWith("agent.react", { member_id: 0, conversation_id: 1, turn_id: 7, message_key: "2", emoji: "👍", active: true });
  agent.hide();
});

test("a video the member sent is a message whose reactions and reply wait in its right-click menu, no Copy, and a reply quotes it as the video", async () => {
  const CLIP = `${"e".repeat(32)}.mp4`;
  api.agentHistoryList.mockResolvedValue({ turns: [{ ...turn(), reactions: { "1": ["🔥"] }, messages: [media(1, CLIP, "tour.mp4", "video/mp4"), { seq: 2, kind: "reply", at_ms: 2, text: "影片做好了。" }] }] });
  const agent = await open();
  const video = agent.el.querySelector<HTMLElement>('.tn[data-id="7"] .chat-message[data-video][data-message="1"]')!;
  expect(acts(video)).toEqual(["more-message"]);
  expect(video.querySelector('[data-act="more-message"]')!.hasAttribute("data-overflow")).toBe(true);
  const player = video.querySelector<HTMLElement>(':scope > .attachment-video.mp[data-mp="video"]')!;
  expect(player.querySelector("video[controls]")).toBeNull();
  expect(player.querySelector("video")!.getAttribute("data-attachment")).toBe(CLIP);
  expect(player.querySelector('[data-act="attachment-open"]')).toBeNull();
  expect(player.querySelector(":scope > .message-reactions [data-reaction]")?.textContent).toBe("🔥");
  video.querySelector<HTMLElement>('[data-act="more-message"]')!.click(); await flush();
  expect([...document.querySelectorAll<HTMLElement>("#app-popover [data-pick]")].map(item => item.dataset.pick)).toEqual(["reply"]);
  expect(document.querySelector("#app-popover .menu-reactions [data-lead]")).not.toBeNull();
  document.querySelector<HTMLElement>('#app-popover [data-pick="reply"]')!.click(); await flush();
  const card = agent.el.querySelector<HTMLElement>(".cmp-quote")!;
  expect(card.querySelector(".message-quote .quote-mark svg")).not.toBeNull();
  const thumb = card.querySelector<HTMLVideoElement>(".message-quote video[muted][playsinline]")!;
  expect(thumb.dataset.attachment).toBe(CLIP);
  expect(thumb.hasAttribute("controls")).toBe(false);
  expect(card.querySelector(".quote-text")!.textContent).toBe("影片");
  expect(card.textContent).not.toContain("attachment:");
  const input = agent.el.querySelector<HTMLTextAreaElement>(".composer .cmp-input")!;
  input.value = "開頭剪短一點"; input.dispatchEvent(new Event("input", { bubbles: true }));
  agent.el.querySelector<HTMLFormElement>(".composer")!.requestSubmit(); await flush();
  expect(api.agentAskText.mock.calls[0]![3].quote.text).toBe(`[tour.mp4](attachment:${CLIP})`);
  agent.hide();
});
