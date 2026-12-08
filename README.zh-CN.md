<p align="center">
  <img src="app/public/brand/raphael-portrait.png" width="112" alt="Raphael">
</p>

<h1 align="center">Raphael</h1>

<p align="center">
  你的 Windows 电脑或 Mac 上的 AI 成员团队，以及在每个应用里都能用的听写。
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-TW.md">繁體中文</a> · 简体中文
</p>

<p align="center">
  <a href="https://github.com/Jheng-Kai/Raphael/releases/latest"><kbd><br>&nbsp;&nbsp;下载 Windows 版&nbsp;&nbsp;<br><br></kbd></a>&nbsp;
  <a href="https://github.com/Jheng-Kai/Raphael/releases/latest"><kbd><br>&nbsp;&nbsp;下载 macOS 版&nbsp;&nbsp;<br><br></kbd></a>
</p>

<!-- video -->

## 支持的系统

| 系统 | 版本 | 处理器 |
| --- | --- | --- |
| Windows | 10 或 11 | x64 |
| macOS | 13 或更高版本 | Apple 芯片 |

## 功能

### 会做事的成员

给每位成员一个角色、一个模型和它自己的记忆。成员会接下任务、把工作交给彼此、做完再汇报；你去忙别的事的时候，它们可以连续工作好几个小时。

<img src=".github/readme/members.webp" alt="成员的对话和它的面板">

### 群组对话

把成员放进同一个群组。每位成员都会读对话，自己决定要不要开口。

<img src=".github/readme/group-chats.webp" alt="两位成员在群组里回复">

### 自己的电脑

成员可以使用它自己的桌面，只有在你允许时才会启动。你可以看着它操作，在需要登录时接手，再把控制交还给它。

<img src=".github/readme/computer.webp" alt="成员的电脑画面，直接显示在对话里">

### 到处都能听写

按下按键、开口说话，整理好的文字就出现在光标所在的位置。赘字会去掉，你的人名和用语保持原来的写法。

<img src=".github/readme/dictation.webp" alt="听写总览和快捷键">

### 用你自己的模型

用 ChatGPT 登录、使用 OpenRouter 密钥，或让成员用你的 Claude Code、Codex 或 Antigravity 订阅。成员不会自己换成别的模型。

<img src=".github/readme/models.webp" alt="在对话里选择提供商：订阅账号和 API 密钥">

### 例行任务与消息平台

成员会按计划或在事情发生时执行任务，你也能从 Telegram、Slack 和 Discord 找到它们。

<img src=".github/readme/routines.webp" alt="日历里一周的例行任务">

### 留在你的电脑上

对话、记忆和设置都存在本机的文件里，你可以直接阅读和编辑。

## 安装

### Windows

从[最新版本](https://github.com/Jheng-Kai/Raphael/releases/latest)下载 `Raphael-<version>-windows-x64-setup.exe` 并运行。它只安装给当前用户，不需要管理员权限。

- Windows 10 或 11，x64。
- 至少一个模型：ChatGPT 帐号、[OpenRouter](https://openrouter.ai) 密钥，或已登录的 Claude Code、Codex 或 Antigravity CLI。
- [Docker Desktop](https://www.docker.com/products/docker-desktop/)：只有要让成员使用自己的电脑时才需要。

安装程序没有代码签名，Windows SmartScreen 可能会警告发布者未知。

### macOS

从[最新版本](https://github.com/Jheng-Kai/Raphael/releases/latest)下载 `Raphael-<version>-macos-arm64.dmg`，打开后把 Raphael 拖进“应用程序”。

- macOS 13 或更高版本，Apple 芯片。
- 第一次使用时，macOS 会询问**麦克风**（听写）和**辅助功能**（听写按键，以及粘贴到其他应用）的权限；成员操作你的桌面时，还会询问**输入监控**。没有这些权限，Raphael 一样能用；需要权限的功能，在你到“系统设置 › 隐私与安全性”允许之后就会开始运作。
- 听写按键是**右 Option**（Windows 上是右 Alt）：按住或点一下，在设置里选择。
- 没有 Apple Developer ID 的版本没有经过公证：第一次请从“系统设置 › 隐私与安全性 › 仍要打开”打开。
- Raphael 录音时会暂停“音乐”、Spotify、TV 和 VLC。macOS 15.4 及之后的版本不允许应用暂停其他播放器（浏览器里的视频会继续播放）。

## 从源代码构建

需求：[Node.js](https://nodejs.org) 22.12 以上、[Rust](https://rustup.rs) 1.98、[uv](https://docs.astral.sh/uv/)，以及 MSVC C++ 生成工具（Windows）或 Xcode 及其命令行工具（macOS）。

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

打包 macOS 应用、运行检查和发布流程的说明，在[英文版 README](README.md#build-from-source)。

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

Raphael 是独立的同人项目，与启发其名称或外观的任何作品的作者或权利人没有关联，也没有获得他们的认可或赞助，并且不含任何官方素材。所有名称与角色均属于各自的权利人。

## 许可证

Raphael 以 [MIT 许可证](LICENSE)发布。第三方许可证在 [core/packaging/licenses](core/packaging/licenses)。
