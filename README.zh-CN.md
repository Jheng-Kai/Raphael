<div align="center">

<img src="app/public/brand/raphael-portrait.png" width="112" alt="Raphael">

# Raphael

**你自己的史莱姆团队**

[English](README.md) &nbsp;·&nbsp; [繁體中文](README.zh-TW.md) &nbsp;·&nbsp; 简体中文

每位成员有自己的角色、模型和记忆，你允许时还有自己的电脑。你在对话里交代工作、看着它们做事，并决定它们可以做什么。
对话、记忆和设置都以文件形式存放在你的电脑上，可以直接阅读和编辑。

![Windows](https://img.shields.io/badge/Windows-10%20%C2%B7%2011-0078D4?logo=windows&logoColor=white)
![macOS](https://img.shields.io/badge/macOS-13%2B%20%C2%B7%20Apple%20%E8%8A%AF%E7%89%87-111111?logo=apple&logoColor=white)
[![Release](https://img.shields.io/github/v/release/Jheng-Kai/Raphael?label=release&color=3b82f6&cacheSeconds=300)](https://github.com/Jheng-Kai/Raphael/releases/latest)
[![License](https://img.shields.io/badge/license-MIT-22a06b)](LICENSE)

<br>

<a href="https://github.com/Jheng-Kai/Raphael/releases/latest">
  <img src="https://img.shields.io/github/v/release/Jheng-Kai/Raphael?style=for-the-badge&label=%E2%AC%87%EF%B8%8F%20%20%E4%B8%8B%E8%BD%BD%20Windows%20%E7%89%88&labelColor=070707&color=0078D4&cacheSeconds=300" alt="下载最新的 Raphael Windows 版" height="40">
</a>
&nbsp;
<a href="https://github.com/Jheng-Kai/Raphael/releases/latest">
  <img src="https://img.shields.io/github/v/release/Jheng-Kai/Raphael?style=for-the-badge&label=%E2%AC%87%EF%B8%8F%20%20%E4%B8%8B%E8%BD%BD%20macOS%20%E7%89%88&labelColor=070707&color=3b82f6&cacheSeconds=300" alt="下载最新的 Raphael macOS 版（Apple 芯片）" height="40">
</a>

<sub>Windows 10 或 11：x64 安装程序 &nbsp;·&nbsp; macOS 13 或更高版本：Apple 芯片 .dmg &nbsp;·&nbsp; [所有版本](https://github.com/Jheng-Kai/Raphael/releases)</sub>

https://github.com/user-attachments/assets/94f0c9a9-8427-4785-8725-7b629eb214db

</div>

## 功能

<table>
<tr>
<td width="50%" valign="top">

### 🤝 会做事的成员

给每位成员一个角色、一个模型和自己的记忆。成员会接下任务、把工作交给彼此、做完汇报；你去忙别的事时，它们也能连续工作好几个小时。

<img src=".github/readme/members.webp" alt="成员的对话和它的面板" width="100%">

</td>
<td width="50%" valign="top">

### 💬 群组对话

把成员放进同一个群组。每位成员都会读整段对话，自己决定要不要回复。

<img src=".github/readme/group-chats.webp" alt="两位成员在群组里回复" width="100%">

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🖥️ 成员自己的电脑

成员可以在自己的桌面上工作，桌面只有在你允许时才会启动，你也可以让它在这台电脑上工作。你能实时看着它操作，需要登录时由你接手，做完再把控制交还给它。

<img src=".github/readme/computer.webp" alt="成员的电脑画面，直接显示在对话里" width="100%">

</td>
<td width="50%" valign="top">

### 🧠 用你自己的模型

用 ChatGPT 登录、添加 OpenRouter 密钥，或让成员用你的 Claude Code、Codex 或 Antigravity 订阅。每位成员只用你为它选的模型，不会自行改用别的。

<img src=".github/readme/models.webp" alt="在对话里选择提供商：订阅账号和 API 密钥" width="100%">

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🎙️ 随处听写

按下按键、开口说话，整理好的文字就出现在光标的位置。赘字会被去掉，你的人名和用语照原样保留。

<img src=".github/readme/dictation.webp" alt="听写总览和快捷键" width="100%">

</td>
<td width="50%" valign="top">

### ⏰ 例行任务与消息平台

成员可以按计划或在事情发生时执行任务。你也可以从 Telegram、Slack 和 Discord 给它们发消息。

<img src=".github/readme/routines.webp" alt="日历里一周的例行任务" width="100%">

</td>
</tr>
</table>

### 🙋 由你决定何时先问

**手动**：每次变更前都先问你。**自动**：例行的事直接做，有风险时才问你。**计划**：动手前先给你看计划，你同意后才做。**全部允许**：不会停下来问你，除非是你设为“先问我”的安全规则。

## 安装

### Windows

从[最新版本](https://github.com/Jheng-Kai/Raphael/releases/latest)下载 `Raphael-<version>-windows-x64-setup.exe` 并运行。它只为当前用户安装，不需要管理员权限。

- Windows 10 或 11，x64。
- 至少一个模型：ChatGPT 帐号、[OpenRouter](https://openrouter.ai) 密钥，或已登录的 Claude Code、Codex 或 Antigravity CLI。
- [Docker Desktop](https://www.docker.com/products/docker-desktop/)：只有要让成员使用自己的电脑时才需要。

安装程序没有代码签名，Windows SmartScreen 可能会警告发布者未知。

### macOS

从[最新版本](https://github.com/Jheng-Kai/Raphael/releases/latest)下载 `Raphael-<version>-macos-arm64.dmg`，打开后把 Raphael 拖进“应用程序”。

- macOS 13 或更高版本，Apple 芯片。
- 第一次使用时，macOS 会询问**麦克风**（听写）和**辅助功能**（听写按键，以及粘贴到其他应用）的权限；成员操作你的桌面时，还会询问**输入监控**。不允许的话，Raphael 其他功能照常运行；到“系统设置 › 隐私与安全性”允许后，需要该权限的功能就会启用。
- 听写按键是**右 Option**（Windows 上是右 Alt），按住或点一下都行，可在设置里选择。
- 没有 Apple Developer ID 的版本未经公证，第一次请从“系统设置 › 隐私与安全性 › 仍要打开”打开。
- Raphael 录音时会暂停“音乐”、Spotify、TV 和 VLC。macOS 15.4 及之后的版本不允许应用暂停其他播放器，所以浏览器里的视频会继续播放。

## 从源代码构建

需要：[Node.js](https://nodejs.org) 22.12 以上、[Rust](https://rustup.rs) 1.98、[uv](https://docs.astral.sh/uv/)，以及 MSVC C++ 生成工具（Windows）或 Xcode 及其命令行工具（macOS）。

```powershell
git clone https://github.com/Jheng-Kai/Raphael.git
cd Raphael\core
uv sync --locked --dev
cd ..\app
npm ci
npm run tauri -- dev
```

在 macOS 上，同样的步骤在“终端”里执行（`cd Raphael/core`、`cd ../app`）。开发版从终端启动，所以 macOS 会以终端应用的名义询问麦克风和辅助功能的权限。

开发版把数据放在 `Raphael Dev` 文件夹，和安装版分开。设置 `RAPHAEL_DATA_DIR` 可以改用别的文件夹。

运行检查的说明在[英文版 README](README.md#build-from-source)，打包安装包和发布新版本的流程在 [docs/releasing.md](docs/releasing.md)（英文）。

## 项目结构

```text
app/src         界面（TypeScript）      窗口、设置、浮动窗口
app/src-tauri   外壳（Rust、Tauri 2）   快捷键、粘贴、托盘、窗口（src/macos：macOS 的部分）
core            核心（Python）          成员、记忆、语音、工具
```

界面通过 Tauri 命令和外壳通信，外壳通过 stdio 上的 JSON-RPC 和核心通信。

## 参与贡献

环境配置、检查和 pull request 的做法在 [CONTRIBUTING.md](CONTRIBUTING.md)（英文）。安全漏洞请按 [SECURITY.md](SECURITY.md) 的说明私下报告。

## 声明

Raphael 是独立的同人项目，与任何启发其名称或外观之作品的作者或权利人无关，未经他们认可或赞助，也不含任何官方素材。所有名称与角色均属于各自的权利人。

## 许可证

Raphael 以 [MIT 许可证](LICENSE)发布。第三方许可证在 [core/packaging/licenses](core/packaging/licenses)。
