<div align="center">

<img src="app/public/brand/raphael-portrait.png" width="112" alt="Raphael">

# Raphael

**Your own Slime team**

English &nbsp;·&nbsp; [繁體中文](README.zh-TW.md) &nbsp;·&nbsp; [简体中文](README.zh-CN.md)

Each member has its own role, model and memory, and a computer of its own when you allow it.
You talk to them in a chat, watch them work, and decide what they may do.
Conversations, memory and settings are stored in local files that you can read and edit.

![Windows](https://img.shields.io/badge/Windows-10%20%C2%B7%2011-0078D4?logo=windows&logoColor=white)
![macOS](https://img.shields.io/badge/macOS-13%2B%20%C2%B7%20Apple%20silicon-111111?logo=apple&logoColor=white)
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

## Features

<table>
<tr>
<td width="50%" valign="top">

### 🤝 Members that work

Give each member a role, a model and a memory of its own. Members take on tasks, hand work to each other and report back, and keep going for hours while you do something else.

<img src=".github/readme/members.webp" alt="A member's conversation beside its panel" width="100%">

</td>
<td width="50%" valign="top">

### 💬 Group chats

Put members in a room. Each one reads the conversation and decides for itself whether to reply.

<img src=".github/readme/group-chats.webp" alt="Two members replying in a group chat" width="100%">

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🖥️ Computers of their own

A member can work on a desktop of its own, which starts only when you allow it, and you can also let it work on this computer. Watch it live, take over for a sign-in, and hand control back.

<img src=".github/readme/computer.webp" alt="A member's computer, live in the conversation" width="100%">

</td>
<td width="50%" valign="top">

### 🧠 Bring your own models

Sign in with ChatGPT, add an OpenRouter key, or run members on your Claude Code, Codex or Antigravity subscription. Each member answers with the model you chose for it, never a substitute.

<img src=".github/readme/models.webp" alt="Choosing a provider in a conversation: subscriptions and an API key" width="100%">

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🎙️ Dictation anywhere

Press a key and speak, and clean text appears at your cursor. Filler words are dropped, and your names and terms keep their spelling.

<img src=".github/readme/dictation.webp" alt="The dictation overview with its shortcuts" width="100%">

</td>
<td width="50%" valign="top">

### ⏰ Routines and messaging

Members run tasks on a schedule or when something happens. Reach them from Telegram, Slack and Discord.

<img src=".github/readme/routines.webp" alt="A week of routines in the calendar" width="100%">

</td>
</tr>
</table>

### 🙋 You decide when a member asks

**Manual** asks before every change. **Auto** goes ahead with routine work and asks when something is risky. **Plan**
shows a plan first and acts once you agree. **Allow all** never stops to ask, except for the safety rules you set to
“Ask me first”.

## Install

### Windows

Download `Raphael-<version>-windows-x64-setup.exe` from the [latest release](https://github.com/Jheng-Kai/Raphael/releases/latest) and run it. It installs for the current user and needs no administrator rights.

- Windows 10 or 11, x64.
- At least one model: a ChatGPT account, an [OpenRouter](https://openrouter.ai) key, or a signed-in Claude Code, Codex or Antigravity CLI.
- [Docker Desktop](https://www.docker.com/products/docker-desktop/), only if members should use computers of their own.

The installer is not code-signed, so Windows SmartScreen may warn about an unknown publisher.

### macOS

Download `Raphael-<version>-macos-arm64.dmg` from the [latest release](https://github.com/Jheng-Kai/Raphael/releases/latest), open it and drag Raphael to Applications.

- macOS 13 or later, Apple silicon.
- On first use macOS asks for **Microphone** (dictation) and **Accessibility** (the dictation key, and pasting into other apps) access, and for **Input Monitoring** when a member operates your desktop. Raphael works without them, and a feature starts as soon as you allow its permission in System Settings › Privacy & Security.
- The dictation key is **Right Option** (Right Alt on Windows): hold or tap it, as you choose in Settings.
- Releases built without an Apple Developer ID are not notarized. The first time, open Raphael from System Settings › Privacy & Security › Open Anyway.
- While Raphael records, it pauses Music, Spotify, TV and VLC. macOS 15.4 and later do not let apps pause other players, so a video in a browser keeps playing.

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
npm run verify             # TypeScript, unit tests, contrast, Rust formatting
npm run verify -- --contract   # plus the core's scenario and prompt-budget tests (CI runs the whole core suite when a change reaches the core)
npm run verify -- --rust   # plus the Rust shell
```

Building the installers and publishing a release are described in [docs/releasing.md](docs/releasing.md).

## Project layout

```text
app/src         UI (TypeScript)        windows, settings, overlay
app/src-tauri   Shell (Rust, Tauri 2)  hotkeys, paste, tray, windows (src/macos: the macOS side)
core            Core (Python)          members, memory, speech, tools
```

The UI talks to the shell through Tauri commands, and the shell talks to the core through JSON-RPC over stdio.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers the setup, the checks and pull requests. A vulnerability is reported privately, as [SECURITY.md](SECURITY.md) describes.

## Disclaimer

Raphael is an independent, fan-made project. It is not affiliated with, endorsed by or sponsored by the authors or rights holders of any work that inspired its name or its look, and it ships no official assets. Voice models and sounds sampled from any such work are for personal use only. All names and characters belong to their respective owners.

## License

Raphael is released under the [MIT License](LICENSE). Third-party licenses are in [core/packaging/licenses](core/packaging/licenses).
