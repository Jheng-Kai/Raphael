// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { MembersList } from "./types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, convertFileSrc: (path: string) => path, Channel: class { onmessage = null; } }));

import * as api from "./api";
import { writeDraftWords } from "./composer-drafts";
import { setLocale } from "./i18n";
import { createMemberActions } from "./member-actions";

const flush = async (): Promise<void> => { for (let i = 0; i < 60; i++) await Promise.resolve(); };
const SAID = "the sample project outline";
let members: { id: number; name: string }[];
let turns: { id: number; question: string }[];
let list: MembersList;

beforeEach(async () => {
  setLocale("en");
  localStorage.clear();
  members = [{ id: 0, name: "Raphael" }, { id: 3, name: "Moss" }, { id: 4, name: "Fern" }];
  turns = [{ id: 9, question: SAID }];
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args?: { method: string; params: { id?: number; member_id?: number } }) => {
    if (command !== "core_call") return undefined;
    switch (args!.method) {
      case "members.list": return structuredClone({ members, groups: [] });
      case "members.delete": members = members.filter(member => member.id !== args!.params.id); turns = []; return { deleted: true };
      case "agent.history.list": return { turns: args!.params.member_id === 3 ? structuredClone(turns) : [] };
      default: return {};
    }
  });
  list = await api.membersList("en");
  await api.agentHistoryList({ member_id: 3, limit: 50 });
});
afterEach(() => { document.body.innerHTML = ""; setLocale("zh-TW"); });

const kept = (): string => Object.keys(localStorage).map(key => localStorage.getItem(key)).join("\n");

async function deleteMoss(): Promise<string> {
  const actions = createMemberActions({
    list: () => list, current: () => 4, select: () => {}, update: async () => true, deleted: () => {},
    load: async () => { list = await api.membersList("en"); },
  });
  const deleting = actions.deleteMember(3); await flush();
  const promise = document.querySelector(".mb-delete p")!.textContent!;
  document.querySelector<HTMLElement>('.mb-delete [data-dlg="delete"]')!.click();
  await deleting; await flush();
  return promise;
}

test("a member deleted with its conversation, for good, leaves none of its words with the window", async () => {
  expect(kept()).toContain(SAID);
  expect(await deleteMoss()).toContain("for good");
  expect(list.members.map(member => member.id)).toEqual([0, 4]);
  await api.agentHistoryList({ member_id: 4, limit: 50 });
  expect(kept().includes(SAID)).toBe(false);
});

test("words never sent to a deleted member are not kept either", async () => {
  writeDraftWords("member:3:main", { text: "a note only for Moss" });
  await deleteMoss();
  expect(kept().includes("a note only for Moss")).toBe(false);
});

test("messages removed from a conversation that stays are gone from the window once it is read again", async () => {
  expect(kept()).toContain(SAID);
  turns = [];
  await api.agentHistoryList({ member_id: 3, limit: 50 });
  expect(kept().includes(SAID)).toBe(false);
});

test("a fresh roster drops missing members across languages and keeps room and other member drafts", async () => {
  await api.membersList("ja");
  writeDraftWords("member:3:17", { text: "old draft" });
  writeDraftWords("member:4:17", { text: "other draft" });
  writeDraftWords("room:3", { text: "room draft" });
  invoke.mockResolvedValueOnce({ conversations: [{ title: "old title" }] });
  await api.core("conversations.list", { member_id: 3 });
  members = members.filter(member => member.id !== 3);
  await api.membersList("en");
  writeDraftWords("member:3:main", { text: "late draft" });
  await api.agentHistoryList({ member_id: 3, limit: 50 });
  expect(kept()).not.toMatch(/Moss|old draft|late draft|old title|sample project/);
  expect(kept()).toContain("room draft");
  expect(kept()).toContain("other draft");
});

test("a confirmed deletion takes effect before the next roster and survives a late roster reply", async () => {
  const old = structuredClone(list);
  let finish!: (value: MembersList) => void;
  invoke.mockImplementationOnce(() => new Promise<MembersList>(resolve => { finish = resolve; }));
  const read = api.membersList("fr");
  await api.membersDelete(3);
  finish(old);
  await read;
  expect(kept()).not.toContain(SAID);
  expect(kept()).not.toContain("Moss");
});
