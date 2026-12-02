export const CLIS = [
  { id: "claude", name: "Claude Code", maker: "Anthropic", mark: "anthropic", install: "https://code.claude.com/docs/en/setup" },
  { id: "codex", name: "Codex", maker: "OpenAI", mark: "openai", install: "https://developers.openai.com/codex/cli/" },
  { id: "gemini", name: "Antigravity", maker: "Google", mark: "google", install: "https://antigravity.google/download" },
  { id: "cursor", name: "Cursor", maker: "Cursor", mark: "cursor", install: "https://cursor.com/cli" },
  { id: "copilot", name: "GitHub Copilot", maker: "GitHub", mark: "githubcopilot",
    install: "https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli" },
] as const;
