<div align="center">

<img src="app/public/brand/raphael-portrait.png" width="112" alt="Raphael">

# Raphael

**A desktop team of AI agents, each with its own model, memory and computer.**

English &nbsp;·&nbsp; [繁體中文](README.zh-TW.md) &nbsp;·&nbsp; [简体中文](README.zh-CN.md)

Hand your members work in a chat, watch them use a real desktop, and decide what they may do.<br>
No account and no server: conversations, memory and settings are files on your computer.

[![CI](https://github.com/Jheng-Kai/Raphael/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Jheng-Kai/Raphael/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Jheng-Kai/Raphael?label=release&color=3b82f6&cacheSeconds=300)](https://github.com/Jheng-Kai/Raphael/releases/latest)
[![License](https://img.shields.io/badge/license-MIT-22a06b)](LICENSE)

<br>

<a href="https://github.com/Jheng-Kai/Raphael/releases/latest">
  <img src="https://img.shields.io/github/v/release/Jheng-Kai/Raphael?style=for-the-badge&label=%E2%AC%87%EF%B8%8F%20%20Download%20for%20Windows&labelColor=070707&color=0078D4&cacheSeconds=300" alt="Download the latest Raphael for Windows" height="40">
</a>
&nbsp;
<a href="https://github.com/Jheng-Kai/Raphael/releases/latest">
  <img src="https://img.shields.io/github/v/release/Jheng-Kai/Raphael?style=for-the-badge&label=%E2%AC%87%EF%B8%8F%20%20Download%20for%20macOS&labelColor=070707&color=3b82f6&cacheSeconds=300" alt="Download the latest Raphael for macOS with Apple silicon" height="40">
</a>

<sub>Windows 10 or 11: x64 installer &nbsp;·&nbsp; macOS 13 or later: Apple silicon .dmg &nbsp;·&nbsp; [all releases](https://github.com/Jheng-Kai/Raphael/releases)</sub>

https://github.com/user-attachments/assets/94f0c9a9-8427-4785-8725-7b629eb214db

</div>

## Why Raphael

- **A team, not a single chatbot.** Each member has a role and a memory of its own. Members hand work to each other, talk in group chats and keep going while you do something else.
- **It finds the next piece of work.** Raphael looks around each morning and through the day, offers small tasks that would help you, and carries the ones you start to their end.
- **Real computers, with you in charge.** A member can work on a desktop of its own or on this computer. You watch it live, take over when a sign-in is needed, and choose how often it asks first.
- **Your models, your files.** Use a ChatGPT, Claude Code, Codex, Antigravity, Cursor or GitHub Copilot subscription, or an API key. There is no Raphael account, server or telemetry, and everything Raphael keeps is a file you can read.

## Features

<table>
<tr>
<td width="50%" valign="top">

### 🤝 Members that work

<img src=".github/readme/members.webp" alt="The member list beside a conversation" width="100%">

Give each member a role, a model and a memory of its own. Members take on tasks, hand work to each other and report back, and keep going for hours while you do something else.

</td>
<td width="50%" valign="top">

### 💬 Group chats

<img src=".github/readme/group-chats.webp" alt="Two members answering in a group chat, one with a finished review" width="100%">

Put members in a room. Each one reads the conversation and decides for itself whether to reply, and work it takes on comes back as a card with its result.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 💡 Ideas

<img src=".github/readme/ideas.webp" alt="The Ideas page: pieces of work Raphael found, each with its steps and Start" width="100%">

Each morning and every three hours of the day, Raphael looks for small work it could do for you: a review that waits, a question left unanswered, a deadline ahead. Every idea shows its steps, and nothing is done until you press **Start**. Both looks have a switch in Raphael's panel.

</td>
<td width="50%" valign="top">

### ✅ Tasks

<img src=".github/readme/tasks.webp" alt="The Tasks page: what waits for an answer, what is running and what is ready" width="100%">

What you start becomes a task with a conversation of its own. Its steps run one after another, each by the member that fits it, and it goes on after a restart. One page shows what is running, what waits for your answer and what is ready.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🖥️ Computers of their own

<img src=".github/readme/computer.webp" alt="A member's desktop, live in the conversation, with Take over" width="100%">

A member can work on a desktop of its own, which starts only when you allow it, or on this computer. Watch it live in the conversation, take over for a sign-in, and hand control back.

</td>
<td width="50%" valign="top">

### 🧠 Bring your own models

<img src=".github/readme/models.webp" alt="Choosing a provider in a conversation: subscriptions and an API key" width="100%">

Sign in with ChatGPT, add an OpenRouter key, or run members on your Claude Code, Codex, Antigravity, Cursor or GitHub Copilot subscription. Each member answers with the model you chose for it, never a substitute.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🎙️ Dictation anywhere

<img src=".github/readme/dictation.webp" alt="The dictation overview with its shortcuts and activity" width="100%">

Press a key and speak, and clean text appears at your cursor in any app. Filler words are dropped, and your names and terms keep their spelling.

Private chats, side chats, groups and threads use the microphone you choose in Settings. While you speak, a wave appears in the message box. When the box leaves view, look for the indicator in the corner of the screen. In toggle mode, press Stop to keep a draft or Send to post it. In hold mode, release to send. Esc cancels.

</td>
<td width="50%" valign="top">

### ⏰ Routines and messaging

Members run tasks on a schedule or when something happens. Reach them from Telegram, Slack and Discord.

</td>
</tr>
</table>

### 🙋 You decide when a member asks

| Mode | What it does |
| --- | --- |
| **Manual** | Asks before every change. |
| **Plan** | Shows a plan first and acts once you agree. |
| **Auto** | Goes ahead with routine work and asks when something is risky. |
| **Allow all** | Members work without routine prompts. Your “Ask me first” rules still apply. Flight and hotel searches also ask unless you have already allowed the service for all members. |

## Install

Raphael runs on Windows and on macOS with Apple silicon. There is no Linux build.

### Windows

Download `Raphael-<version>-windows-x64-setup.exe` from the [latest release](https://github.com/Jheng-Kai/Raphael/releases/latest) and run it. It installs for the current user and needs no administrator rights.

- Windows 10 or 11, x64.
- At least one model: a ChatGPT account, an [OpenRouter](https://openrouter.ai) key, or a signed-in Claude Code, Codex, Antigravity, Cursor or GitHub Copilot CLI.
- [Docker Desktop](https://www.docker.com/products/docker-desktop/), only if members should use computers of their own.

The installer is not code-signed, so Windows SmartScreen may warn about an unknown publisher. Choose **More info › Run anyway**.

### macOS

Download `Raphael-<version>-macos-arm64.dmg` from the [latest release](https://github.com/Jheng-Kai/Raphael/releases/latest), open it and drag Raphael to Applications.

- macOS 13 or later, Apple silicon.
- On first use macOS asks for **Microphone** (dictation) and **Accessibility** (the dictation key, and pasting into other apps) access, and for **Input Monitoring** when a member operates your desktop. Raphael works without them, and a feature starts as soon as you allow its permission in System Settings › Privacy & Security. From macOS 27.3 the second one is called **System & App Protection Override** and macOS no longer asks for it: Raphael says so and shows where to add it, and Settings › Dictation & shortcuts has the same button.
- The dictation key is **Right Option** (Right Alt on Windows): hold or tap it, as you choose in Settings.
- Releases built without an Apple Developer ID are not notarized. The first time, open Raphael from System Settings › Privacy & Security › Open Anyway.
- While Raphael records, it pauses Music, Spotify, TV and VLC. macOS 15.4 and later do not let apps pause other players, so a video in a browser keeps playing.

### First steps

1. Connect a model: sign in with ChatGPT, add an API key, or pick a Claude Code, Codex, Antigravity, Cursor or GitHub Copilot CLI you are signed in to. Raphael then says hello, and its first ideas are ready about two minutes later.
2. Press the **+** at the top of the sidebar and choose **New teammate**. Give it a name, and its conversation opens with a greeting and a card asking what it should take on first.
3. Give it work in the chat. Choose a project folder under the message box when it should work on your files, and turn on its computer from its panel when it should use a desktop.

## Privacy and security

- **Local first.** Raphael has no account, no server and no telemetry. Its data lives in `%APPDATA%\Raphael` on Windows and `~/Library/Application Support/Raphael` on macOS, or in `RAPHAEL_DATA_DIR` when you set it.
- **What leaves your computer?** Members send prompts to your chosen model provider. A side question includes the relevant conversation and recorded work. Members can send data to connected apps and messaging bots. To compare products, Raphael reads public pages directly from stores. Flight and hotel searches send the search details to the service you approve. Text for read-aloud and audio files goes to your chosen speech output provider. The default, Edge TTS, also runs online. Dictation audio leaves your computer only if you choose a cloud engine. Updates come from this repository's releases and must carry Raphael's signature.
- **Secrets** such as API keys and saved sign-ins stay in Windows Credential Manager or the macOS Keychain. Members refer to them by name and never see their values.
- **Member computers** are Docker containers on your machine. Project folders you choose are mounted read-only, and a change to your files goes through Raphael's permission checks.

Please report a vulnerability privately, as [SECURITY.md](SECURITY.md) describes.

## Build from source

Requirements: [Node.js](https://nodejs.org) 22.12+, [Rust](https://rustup.rs) 1.98, [uv](https://docs.astral.sh/uv/) and the MSVC C++ build tools (Windows) or Xcode with its command line tools (macOS).

```powershell
git clone https://github.com/Jheng-Kai/Raphael.git
cd Raphael\core
uv sync --locked --dev
cd ..\app
npm ci
npm run tauri -- dev
```

On macOS the same steps work in Terminal (`cd Raphael/core`, `cd ../app`). A development build runs from the terminal, so macOS asks for the microphone and Accessibility on behalf of the terminal app.

Development builds keep their data in `Raphael Dev` folders, apart from an installed release. Set `RAPHAEL_DATA_DIR` to use another folder.

Run the checks from `app/`:

```powershell
npm run verify               # TypeScript, unit tests, contrast, Rust formatting
npm run verify -- --contract # plus the core's scenario and prompt-budget tests
npm run verify -- --rust     # plus the Rust shell
```

CI runs the whole core suite when a change reaches the core. Building the installers and publishing a release are described in [docs/releasing.md](docs/releasing.md).

## Architecture

```mermaid
flowchart LR
  UI["UI<br>TypeScript"] -- "Tauri commands" --> Shell["Shell<br>Rust, Tauri 2"]
  Shell -- "JSON-RPC over stdio" --> Core["Core<br>Python"]
  Core --> Models["Model providers<br>API keys and CLI subscriptions"]
  Core --> Computers["Member computers<br>Docker desktops, this computer"]
  Core --> Apps["Connected apps<br>MCP servers, messaging bots"]
  Core --> Files[("Local files<br>SQLite, Markdown memory")]
```

- The **shell** owns what needs the operating system: global hotkeys, pasting into other apps, the tray, the windows and the dictation overlay. It starts the core as a child process.
- The **core** owns members, memory, tools, speech and the agent loop. A member on an API model runs in Raphael's own loop; a member on a CLI subscription runs that CLI, which reaches Raphael's tools over MCP.
- **Memory** is one shared `USER.md` about you and a `MEMORY.md` per member, plain Markdown you can open and edit.

### Project layout

```text
app/src         UI (TypeScript)        windows, settings, overlay
app/src-tauri   Shell (Rust, Tauri 2)  hotkeys, paste, tray, windows (src/macos: the macOS side)
core            Core (Python)          members, memory, speech, tools
```

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers the setup, the checks and pull requests. A vulnerability is reported privately, as [SECURITY.md](SECURITY.md) describes.

## Disclaimer

Raphael is an independent, fan-made project. It is not affiliated with, endorsed by or sponsored by the authors or rights holders of any work that inspired its name or its look, and it ships no official assets. Voice models and sounds sampled from any such work are for personal use only. All names and characters belong to their respective owners.

## License

Raphael is released under the [MIT License](LICENSE). Third-party licenses are in [core/packaging/licenses](core/packaging/licenses).
