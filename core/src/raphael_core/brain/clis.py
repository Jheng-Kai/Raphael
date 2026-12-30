from dataclasses import dataclass


@dataclass(frozen=True)
class Cli:
    id: str
    name: str
    short: str
    aliases: tuple[str, ...]
    keys: tuple[str, ...]
    images: bool = False
    files: bool = False
    compacts: bool = False
    branches: bool = False


CLIS = (
    Cli("claude", "Claude Code", "Claude", ("claude", "claude code"), ("ANTHROPIC_API_KEY",), images=True, compacts=True, branches=True),
    Cli("codex", "Codex CLI", "Codex", ("codex", "codex cli"), ("OPENAI_API_KEY",), images=True, files=True, compacts=True, branches=True),
    Cli("gemini", "Antigravity", "Antigravity", ("antigravity", "gemini"), ("GEMINI_API_KEY", "GOOGLE_API_KEY")),
    Cli("cursor", "Cursor", "Cursor", ("cursor",), ("CURSOR_API_KEY", "CURSOR_AUTH_TOKEN")),
    Cli("copilot", "GitHub Copilot", "Copilot", ("copilot", "github copilot"), ("COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN")),
)
CLI_IDS = tuple(cli.id for cli in CLIS)
CLI = {cli.id: cli for cli in CLIS}
CLI_WORDS = ", ".join(cli.aliases[0] for cli in CLIS[:-1]) + " or " + CLIS[-1].aliases[0]
