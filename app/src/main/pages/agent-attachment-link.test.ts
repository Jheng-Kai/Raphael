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
  saveAttachment: vi.fn(async () => true),
}));
vi.mock("../api", () => api);
vi.mock("../ui", async original => ({ ...(await original<typeof import("../ui")>()), toaster: { info: vi.fn() } }));

import { Cleared } from "../cleared";
import { toaster } from "../ui";
import { panelLibraryHTML } from "../member-panel-work";
import { createAgent } from "./agent";

const ID = "4e43d6d3fd9d47fab8b552f849c3c48b.md";
const OTHER = "0123456789abcdef0123456789abcdef.md";
const flush = async (): Promise<void> => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const turn = (): AgentTurn => ({
  id: 7, created_at_ms: Date.parse("2026-11-14T08:00:00+08:00"), question: "Notion 專案進度同步與排期", route: "routine", prefix: "", text: "", detail: null, status: "done",
  session_id: "routine-7", source: "routine", member_id: 0, conversation_id: 1,
  messages: [
    { seq: 1, kind: "media", at_ms: 1, text: JSON.stringify({ attachment: { id: ID, name: "2026-11-14-notion-sync-partial.md", mime: "text/markdown", size: 12_000 } }) },
    { seq: 2, kind: "reply", at_ms: 2, text: `同步未完成；[已查核的部分紀錄](attachment:${ID})、[別的對話的檔案](attachment:${OTHER})` },
  ],
});

beforeEach(() => {
  document.body.innerHTML = "";
  for (const fn of Object.values(api)) fn.mockReset();
  api.agentQuestionOpen.mockResolvedValue(null);
  api.agentHistoryList.mockResolvedValue({ turns: [turn()] });
  api.core.mockImplementation(async method => method === "attachments.read" ? { kind: "external" } : null);
  api.openAttachment.mockResolvedValue(undefined);
});
afterEach(() => { document.body.innerHTML = ""; });

async function open() {
  const agent = createAgent({ go: vi.fn(), device: () => ({ dictation_mode: "hold" }), onEvent: (_handler: (event: MainEvent) => void) => () => {}, undo: { begin: vi.fn() }, cleared: new Cleared() } as unknown as AppContext);
  document.body.append(agent.el); agent.el.hidden = false; agent.show(); await flush();
  return agent;
}

test("the link opens a file of the conversation once and shows other files as words alone", async () => {
  const agent = await open();
  const message = agent.el.querySelector<HTMLElement>('.tn[data-id="7"] [data-message="2"]')!;
  expect(message.textContent).not.toContain("attachment:");
  expect(message.textContent).toContain("別的對話的檔案");
  const chips = [...message.querySelectorAll<HTMLElement>("button[data-attachment-link]")];
  expect(chips.map(chip => [chip.dataset.id, chip.textContent])).toEqual([[ID, "已查核的部分紀錄"]]);
  chips[0]!.click(); await flush();
  expect(api.openAttachment).toHaveBeenCalledExactlyOnceWith(ID);
  agent.hide();
});

test("code from a link, file card or library opens on the conversation stage with a save button and Escape restores the reading place", async () => {
  const text = 'def run():\n    return "<b>text</b>"\n';
  const id = ID.replace(".md", ".py");
  api.agentHistoryList.mockResolvedValue({ turns: [JSON.parse(JSON.stringify(turn()).replace(/\.md/g, ".py"))] });
  api.core.mockImplementation(async method => method === "attachments.read" ? { kind: "code", text, name: "daily.py", language: "py" } : null);
  const agent = await open();
  const library = document.createElement("div");
  library.innerHTML = panelLibraryHTML({ has_more: false, files: [{ id: "stored", kind: "file", title: "daily.py", attachment_id: id, day: "", at_ms: 20 }] }, false);
  agent.el.append(library);
  const scroll = agent.el.querySelector<HTMLElement>(".ra-scroll")!;
  Object.defineProperties(scroll, { clientHeight: { value: 400 }, scrollHeight: { value: 1200 } });
  await new Promise(requestAnimationFrame);
  scroll.scrollTop = 800;
  scroll.dispatchEvent(new WheelEvent("wheel", { deltaY: -616 }));
  scroll.scrollTop = 184;
  scroll.dispatchEvent(new Event("scroll"));
  await new Promise(requestAnimationFrame);
  let place = 0;
  for (const selector of ["[data-attachment-link]", ".attachment-file", "[data-panel-file]"]) {
    const button = agent.el.querySelector<HTMLButtonElement>(selector)!;
    button.click(); await flush();
    expect(api.core).toHaveBeenCalledWith("attachments.read", { id });
    expect(agent.el.querySelector(".pgv-pill")?.textContent).toBe("daily.py");
    const page = agent.el.querySelector(".ra-stage.is-page .pgv")!;
    const reader = page.querySelector<HTMLElement>(".file-source")!;
    expect(reader.scrollTop).toBe(place);
    place += 24;
    reader.scrollTop = place;
    expect(page.querySelector(".rp-doc, .file-card")).toBeNull();
    expect(page.querySelector(".file-numbers")!.textContent).toBe("1\n2");
    expect(page.querySelector("code")!.textContent).toBe(text.trimEnd());
    expect(page.querySelector("b, script, iframe")).toBeNull();
    await vi.waitFor(() => expect(page.querySelector(".hljs-keyword")).not.toBeNull());
    agent.el.querySelector<HTMLElement>("[data-page-act]")!.click();
    expect(api.saveAttachment).toHaveBeenCalledWith(id, "daily.py");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    expect(agent.el.querySelector(".ra-stage.is-page")).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(scroll.scrollTop).toBe(184);
  }
  expect(api.saveAttachment).toHaveBeenCalledTimes(3);
  expect(api.openAttachment).not.toHaveBeenCalled();
  agent.hide();
});

test("an unreadable file card gives the save alternative and a missing file asks for another copy", async () => {
  const agent = await open();
  const card = agent.el.querySelector<HTMLElement>(".attachment-file")!;
  for (const kind of ["binary", "unsupported"]) {
    api.core.mockResolvedValueOnce({ kind });
    card.click(); await flush();
    expect(toaster.info).toHaveBeenLastCalledWith("Raphael 看不了這種檔案。可以把它另存，再用別的程式打開。", expect.anything());
  }
  api.core.mockRejectedValueOnce(new Error("attachment is unavailable"));
  card.click(); await flush();
  expect(toaster.info).toHaveBeenLastCalledWith("這個檔案已經不在了。可以請成員再傳一次。", expect.anything());
  expect(api.openAttachment).not.toHaveBeenCalled();
  agent.hide();
});
