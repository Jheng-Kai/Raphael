<div align="center">

<img src="app/public/brand/raphael-portrait.png" width="112" alt="Raphael">

# Raphael

**A team of AI members on your Windows PC or Mac, and dictation that works in every app.**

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

To build the macOS app and disk image on a Mac, as the release workflow does:

```sh
cd Raphael/core
uv python install 3.12.14   # with uv 0.12.11, as in CI, so the notices match this Python build's libraries
uv sync --locked --group packaging
uv run --locked --no-sync python packaging/build.py
uv run --locked --no-sync python packaging/smoke.py --core dist/raphael-core/raphael-core
cd ../app
RAPHAEL_RELEASE_PLATFORM=macos-arm64 node scripts/collect-release-notices.mjs
CI=true APPLE_SIGNING_IDENTITY=- node scripts/tauri.mjs build --config src-tauri/tauri.release.conf.json \
  --config src-tauri/tauri.release.macos.conf.json --config src-tauri/tauri.release-no-updater.conf.json \
  --bundles app,dmg --ci -- --locked
```

The app and the `.dmg` are in `app/src-tauri/target/release/bundle/`. `CI=true` skips laying out the disk
image's Finder window, which needs Automation access to Finder. macOS treats every ad hoc–signed build (`-`)
as a new app, so grant Accessibility again after each rebuild, and remove the old entry first if the keys do not
respond.

Development builds keep their data in `Raphael Dev` folders, apart from an installed release. Set `RAPHAEL_DATA_DIR` to use another folder.

Run the checks from `app/`:

```powershell
npm run verify             # TypeScript, unit tests, contrast, Rust formatting
npm run verify -- --contract   # plus the core's scenario and prompt-budget tests (CI runs the whole core suite when a change reaches the core)
npm run verify -- --rust   # plus the Rust shell
```

### Windows and macOS releases

The release workflow is started by hand. It builds and verifies the Windows installer and the Apple silicon disk
image, with dependency notices and checksums. It starts only when a CI run has passed every layer on the same
commit, so the test suites run once, in CI. When no pull request did that for the commit, or its run skipped a
layer, run CI by hand on the commit first. Publishing requires the explicit `publish` input and a build of `main`
or a tag.

With both updater keys, the builders sign the Windows installer and Mac `.app.tar.gz`
with the release version. The Mac job verifies the archive against the public key and
checks the version inside the app. Publication collects both signatures in one
`latest.json`. If either key is absent, both installers still ship. The Windows job
warns once and records the skipped feed in `BUILD-INFO.txt`.

#### One-time updater key setup (release owner)

On Windows, install the locked dependencies in `app` and sign in to GitHub CLI with
permission to set Actions secrets for `Jheng-Kai/Raphael`. From the repository root run
the following command and enter a password at the hidden prompt.

```powershell
powershell -NoProfile -ExecutionPolicy RemoteSigned -File .\app\scripts\updater-key.ps1
```

The script creates the encrypted Tauri key in `%USERPROFILE%\.raphael-updater\` and uploads
`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` and
`RAPHAEL_UPDATER_PUBLIC_KEY` through standard input. If an upload fails, rerun with
`-UploadExisting` and the same password. Back up the private key and password securely.
Losing either prevents installed copies from updating. Use `-Force` only for an
intentional key replacement. Existing copies trust the public key they shipped with.

People on a build without an updater key install the first signed release by hand once
(Windows installer or Mac disk image). Subsequent signed releases are available from
About or through automatic updates. After an ad hoc–signed Mac update, Keychain asks
for access again because macOS sees a new signing identity.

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

Raphael is an independent, fan-made project. It is not affiliated with, endorsed by or sponsored by the authors or rights holders of any work that inspired its name or its look, and it ships no official assets. All names and characters belong to their respective owners.

## License

Raphael is released under the [MIT License](LICENSE). Third-party licenses are in [core/packaging/licenses](core/packaging/licenses).
