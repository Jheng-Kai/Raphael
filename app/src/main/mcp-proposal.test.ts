// @vitest-environment happy-dom
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mcpProposalHTML } from "./mcp-proposal";
import { setLocale } from "./i18n";
import type { ConnectionProposal } from "./types";

const proposal = (extra: Partial<ConnectionProposal> = {}): ConnectionProposal => ({
  id: "sample", state: "draft", revision: 1, error: null, first_local: true, groups: [],
  fields: { name: "Sample", transport: "http", command: "", args: [], url: "https://example.invalid/mcp", env: [], headers: ["Authorization"] }, ...extra,
});

describe("conversation MCP proposals", () => {
  it("explains what reviewing a connection enables in each language", () => {
    for (const [locale, words] of [["zh-TW", "測試通過後就能啟用工具"], ["en", "enable its tools after a successful test"], ["ja", "テストに成功したらツールを有効にできます"]] as const) {
      setLocale(locale);
      expect(mcpProposalHTML(proposal())).toContain(words);
    }
    setLocale("zh-TW");
  });
  it("keeps the permission explanation out of its short pill and cancellation settled", () => {
    for (const locale of ["zh-TW", "en", "ja"] as const) {
      setLocale(locale);
      const html = mcpProposalHTML(proposal({ state: "approval" }));
      expect(html).toContain(`data-card-status-text>${locale === "zh-TW" ? "需要你允許" : locale === "en" ? "Approval needed" : "承認が必要"}</span>`);
      expect(html).toContain('<p class="card-body cc-state">');
      expect(mcpProposalHTML(proposal({ state: "cancelled" }))).toContain('card-status is-ready');
    }
    setLocale("zh-TW");
  });
  it("shows editable public fields and real actions without a raw JSON editor or secret values", () => {
    setLocale("zh-TW");
    const html = mcpProposalHTML(proposal());
    expect(html).toContain('data-mcp-field="name"');
    expect(html).toContain('data-mcp-field="url"');
    expect(html).toContain('data-mcp-operation="test"');
    expect(html).not.toContain('data-mcp-operation="enable"');
    expect(html).not.toContain("<pre");
    expect(html).not.toContain('type="password"');
    expect(html).toContain("Authorization");
  });

  it("shows both tool groups and enables only the tested revision", () => {
    const html = mcpProposalHTML(proposal({ state: "tested", groups: [{ kind: "read", tools: ["read_sample"] }, { kind: "write", tools: ["save_sample"] }] }));
    expect(html).toContain("read_sample");
    expect(html).toContain("save_sample");
    expect(html).toContain('data-mcp-operation="enable"');
    expect(html).toContain('data-mcp-revision="1"');
  });

  it("uses the shared local command decisions and escapes external tool names", () => {
    const html = mcpProposalHTML(proposal({ state: "approval", fields: { ...proposal().fields, transport: "stdio", command: "sample.exe" } }));
    expect(html).not.toContain('data-mcp-choice="always"');
    for (const choice of ["once", "never", "deny"]) expect(html).toContain(`data-mcp-choice="${choice}"`);
    expect(mcpProposalHTML(proposal({ state: "tested", groups: [{ kind: "write", tools: ['<img onerror="x">'] }] }))).not.toContain('<img onerror="x">');
  });
});

it("a long service name and approval can each take the full line without moving the mark or actions", () => {
  const style = document.createElement("style");
  style.textContent = readFileSync(resolve(import.meta.dirname, "card.css"), "utf8").replace(/\r\n/g, "\n");
  document.head.append(style);
  const card = proposal({ state: "approval" });
  card.fields.name = "A long service name ".repeat(6);
  document.body.innerHTML = mcpProposalHTML(card);
  try {
    const css = (selector: string) => getComputedStyle(document.querySelector(selector)!);
    expect(css(".card-head").display).toBe("flex");
    expect(css(".card-head").flexWrap).toBe("wrap");
    expect(css(".card-heading").flexBasis).toBe("auto");
    expect(css(".card-heading").flexGrow).toBe("1");
    expect(css(".card-head > .card-status").maxWidth).toBe("100%");
    expect(css(".card-status").overflowWrap).toBe("anywhere");
    expect(css(".card-heading > .mono").width).toBe("44px");
    expect(document.querySelector(".service-card > .card-actions [data-mcp-choice]")).toBeTruthy();
  } finally { style.remove(); document.body.replaceChildren(); }
});
