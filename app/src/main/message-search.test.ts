// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";
vi.mock("./api", () => ({ core: vi.fn() }));
import * as api from "./api";
import { createMessageSearch } from "./message-search";
import { litRows } from "./lit-row";
import { setLocale } from "./i18n";

test("a result is its words over the member's name and the time, escapes markup, marks the match and navigates to the turn", async () => {
  setLocale("en");
  vi.mocked(api.core).mockResolvedValue({ turns: [{ id: 9, member_id: 3, conversation_id: 7, conversation_title: "Budget", question: "cobalt <script>", text: "A cobalt report", created_at_ms: 1000 }] });
  const host = document.createElement("div"), open = vi.fn();
  const search = createMessageSearch(host, { face: () => "", name: () => "Researcher <b>", open });
  search.draw("cobalt", "<button>Team member</button>");
  await vi.waitFor(() => expect(host.querySelector("mark")?.textContent).toBe("cobalt"));
  expect(host.querySelector("script")).toBeNull();
  expect(host.textContent).not.toContain("Budget");
  const result = host.querySelector<HTMLElement>(".nav.side-search-row[data-message-result]")!;
  expect(result.querySelector(".side-search-main > b")?.textContent).toBe("cobalt <script>");
  expect(result.querySelector(".side-search-main > span")?.textContent).toMatch(/^Researcher <b> · \S/);
  expect(result.querySelector("b b")).toBeNull();
  expect([...host.children].map(part => part.className || part.textContent)).toEqual(["Team member", "side-search-label", "nav side-search-row"]);
  host.querySelector<HTMLButtonElement>("[data-message-result]")!.click();
  expect(open).toHaveBeenCalledWith(3, 7, 9);
  search.draw("", "<b>Members again</b>");
  expect(host.textContent).toBe("Members again");
});

test("nothing found is said in one line, once the search has ended, and only when no other row is left", async () => {
  setLocale("en");
  let answer = (_: { turns: unknown[] }): void => {};
  vi.mocked(api.core).mockImplementation(() => new Promise(resolve => { answer = resolve as typeof answer; }));
  const host = document.createElement("div"), search = createMessageSearch(host, { face: () => "", name: () => "", open: vi.fn() });
  vi.mocked(api.core).mockClear();
  search.draw("zzqx", "");
  expect(host.innerHTML, "nothing is said while it still looks").toBe("");
  await vi.waitFor(() => expect(api.core).toHaveBeenCalledTimes(1));
  expect(host.innerHTML).toBe("");
  answer({ turns: [] });
  await vi.waitFor(() => expect(host.querySelector(".mb-none:only-child")?.textContent).toBe("No matches"));
  search.draw("zzqx", "<button>Team member</button>", "<button>New member</button>");
  expect(host.textContent).toBe("Team memberNew member");
  search.draw("", "<button>Team member</button>", "<button>New member</button>");
  expect(host.textContent).toBe("Team memberNew member");
});

test("an unchanged member column parses nothing, and leaving a search draws it again", async () => {
  vi.mocked(api.core).mockResolvedValue({ turns: [] });
  const host = document.createElement("div");
  const search = createMessageSearch(host, { face: () => "", name: () => "Sample", open: vi.fn() });
  const face = (delay: number): string => `<span data-slime-mounted="${Math.abs(delay)}" style="--slime-delay:${delay}ms;">Sample row</span>`;
  search.draw("", face(10));
  const parsed = vi.spyOn(document, "createElement");
  search.draw("", face(-250));
  expect(parsed).not.toHaveBeenCalledWith("template");
  search.draw("", `<span style="--slime-delay:10ms;">Changed row</span>`);
  expect(host.textContent).toBe("Changed row");
  search.draw("sample", face(10));
  search.draw("", face(10));
  expect(host.textContent).toBe("Sample row");
  parsed.mockRestore();
});

test.each(["routine", "calendar", "meeting", "skill_learned"])("%s search snippets use the event's words", async type => {
  const raw = JSON.stringify({type, action: "created", id: 987654321, name: "Sample orchard", text: "已建立 · Sample orchard"});
  vi.mocked(api.core).mockResolvedValue({turns: [{id: 1, member_id: 0, conversation_id: 1, conversation_title: "Samples", question: "", text: "", created_at_ms: 1000, messages: [{kind: "event", text: raw}]}]});
  const host = document.createElement("div");
  createMessageSearch(host, {face: () => "", name: () => "Sample", open: vi.fn()}).draw("orchard", "");
  await vi.waitFor(() => expect(host.querySelector("mark")?.textContent).toBe("orchard"));
  expect(host.querySelector(".side-search-main > b")?.textContent).toBe("已建立 · Sample orchard");
  expect(host.textContent).not.toContain('987654321');
});

test("a found reply that marks a teammate with a member link shows the teammate's name, never the link", async () => {
  vi.mocked(api.core).mockResolvedValue({ turns: [{ id: 9, member_id: 3, conversation_id: 7, question: "", text: "Ask [工程師](member:12) about cobalt", created_at_ms: 1000 }] });
  const host = document.createElement("div");
  createMessageSearch(host, { face: () => "", name: () => "Researcher", open: vi.fn() }).draw("cobalt", "");
  await vi.waitFor(() => expect(host.querySelector("mark")?.textContent).toBe("cobalt"));
  expect(host.textContent).toContain("Ask 工程師 about cobalt");
  expect(host.textContent).not.toContain("member:");
});

test.each(["data-member", "data-search-new"])("late messages keep the chosen %s result in place", async attr => {
  vi.mocked(api.core).mockResolvedValue({ turns: [{ id: 9, member_id: 3, question: "cobalt", text: "", created_at_ms: 1 }] });
  const host = document.body.appendChild(document.createElement("div"));
  const lit = litRows(host);
  const lookup = createMessageSearch(host, { face: () => "", name: () => "Sample", open: vi.fn(), drawn: query => lit.drawn(query) });
  lookup.draw("cobalt", '<button data-member="3">Member</button>', '<button data-search-new>New</button>');
  const selected = host.querySelector<HTMLElement>(`[${attr}]`)!;
  selected.focus();
  await vi.waitFor(() => expect(host.querySelector("mark")).not.toBeNull());
  expect(document.activeElement).toBe(selected);
  expect([...host.querySelectorAll("[data-lit]")]).toEqual([selected]);
  expect(host.querySelector<HTMLElement>("button:nth-of-type(2)")?.dataset.messageResult).toBe("9");
  host.remove();
});

test("a reply in search keeps event-shaped words while an event hides its fields", async () => {
  const text = JSON.stringify({ type: "action", text: "orchard" });
  vi.mocked(api.core).mockResolvedValue({ turns: [{
    id: 1, member_id: 2, conversation_id: 3, question: "", text: "", created_at_ms: 1000,
    messages: [{ kind: "event", text: JSON.stringify({ type: "action", text: "orchard event" }) }, { kind: "reply", text }],
  }] });
  const host = document.createElement("div");
  createMessageSearch(host, { face: () => "", name: () => "Sample", open: vi.fn() }).draw("action", "");
  await vi.waitFor(() => expect(host.querySelector(".side-search-main > b")?.textContent).toBe(text));
});
