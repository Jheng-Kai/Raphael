// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";
vi.mock("./api", () => ({ core: vi.fn() }));
import * as api from "./api";
import { createMessageSearch } from "./message-search";
import { setLocale } from "./i18n";

test("results name only the member, escape markup, mark matches and navigate to the turn", async () => {
  setLocale("en");
  vi.mocked(api.core).mockResolvedValue({ turns: [{ id: 9, member_id: 3, conversation_id: 7, conversation_title: "Budget", question: "cobalt <script>", text: "A cobalt report", created_at_ms: 1000 }] });
  const host = document.createElement("div"), open = vi.fn();
  const search = createMessageSearch(host, { face: () => "", name: () => "Researcher <b>", open });
  search.draw("cobalt", "<button>Team member</button>");
  await vi.waitFor(() => expect(host.querySelector("mark")?.textContent).toBe("cobalt"));
  expect(host.querySelector("script")).toBeNull();
  expect(host.textContent).not.toContain("Budget");
  expect(host.querySelector(".message-search-title")?.textContent).toContain("Researcher <b>");
  expect(host.querySelector(".message-search-title b b")).toBeNull();
  host.querySelector<HTMLButtonElement>("[data-message-result]")!.click();
  expect(open).toHaveBeenCalledWith(3, 7, 9);
  search.draw("", "<b>Members again</b>");
  expect(host.textContent).toBe("Members again");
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
  expect(host.querySelector('.message-search-snippet')?.textContent).toBe("已建立 · Sample orchard");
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
