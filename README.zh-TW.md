<div align="center">

<img src="app/public/brand/raphael-portrait.png" width="112" alt="Raphael">

# Raphael

**你的 Windows 電腦或 Mac 上的 AI 成員團隊，以及在每個應用程式都能用的聽寫。**

[English](README.md) &nbsp;·&nbsp; 繁體中文 &nbsp;·&nbsp; [简体中文](README.zh-CN.md)

每位成員都有自己的角色、自己的模型、自己的記憶；你允許的話，還有自己的電腦。像在聊天軟體裡一樣跟它們說話。看著它們工作。重要的事由你決定。

![Windows](https://img.shields.io/badge/Windows-10%20%C2%B7%2011-0078D4?logo=windows&logoColor=white)
![macOS](https://img.shields.io/badge/macOS-13%2B%20%C2%B7%20Apple%20%E6%99%B6%E7%89%87-111111?logo=apple&logoColor=white)
[![Release](https://img.shields.io/github/v/release/Jheng-Kai/Raphael?label=release&color=3b82f6&cacheSeconds=300)](https://github.com/Jheng-Kai/Raphael/releases/latest)
[![License](https://img.shields.io/badge/license-MIT-22a06b)](LICENSE)

<br>

<a href="https://github.com/Jheng-Kai/Raphael/releases/latest">
  <img src="https://img.shields.io/github/v/release/Jheng-Kai/Raphael?style=for-the-badge&label=%E2%AC%87%EF%B8%8F%20%20%E4%B8%8B%E8%BC%89%20Windows%20%E7%89%88&labelColor=070707&color=0078D4&cacheSeconds=300" alt="下載最新的 Raphael Windows 版" height="40">
</a>
&nbsp;
<a href="https://github.com/Jheng-Kai/Raphael/releases/latest">
  <img src="https://img.shields.io/github/v/release/Jheng-Kai/Raphael?style=for-the-badge&label=%E2%AC%87%EF%B8%8F%20%20%E4%B8%8B%E8%BC%89%20macOS%20%E7%89%88&labelColor=070707&color=3b82f6&cacheSeconds=300" alt="下載最新的 Raphael macOS 版（Apple 晶片）" height="40">
</a>

<sub>Windows 10 或 11：x64 安裝程式 &nbsp;·&nbsp; macOS 13 或更新版本：Apple 晶片 .dmg &nbsp;·&nbsp; [所有版本](https://github.com/Jheng-Kai/Raphael/releases)</sub>

https://github.com/user-attachments/assets/94f0c9a9-8427-4785-8725-7b629eb214db

</div>

## 為什麼是 Raphael

- **用你自己的模型。** 成員用你已經在用的 Claude Code、Codex 或 Antigravity CLI，或是 ChatGPT 登入、OpenRouter 金鑰。成員不會自己換成別的模型。
- **在你的電腦上。** 對話、記憶和設定都存在本機的檔案裡，你可以直接閱讀和編輯。
- **成員動手，你來決定。** 成員在它自己的桌面上工作，你允許時也能用這台電腦；多常先問你，由你選。

## 功能

<table>
<tr>
<td width="50%" valign="top">

### 🤝 會做事的成員

給每位成員一個角色、一個模型和它自己的記憶。成員會接下任務、把工作交給彼此、做完再回報；你去忙別的事的時候，它們可以連續工作好幾個小時。

<img src=".github/readme/members.webp" alt="成員的對話和它的面板" width="100%">

</td>
<td width="50%" valign="top">

### 💬 群組對話

把成員放進同一個群組。每位成員都會讀對話，自己決定要不要開口。

<img src=".github/readme/group-chats.webp" alt="兩位成員在群組裡回覆" width="100%">

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🖥️ 自己的電腦

成員可以使用它自己的桌面，只有在你允許時才會啟動。你可以看著它操作，在需要登入時接手，再把控制交還給它。

<img src=".github/readme/computer.webp" alt="成員的電腦畫面，直接顯示在對話裡" width="100%">

</td>
<td width="50%" valign="top">

### 🧠 用你自己的模型

用 ChatGPT 登入、使用 OpenRouter 金鑰，或讓成員用你的 Claude Code、Codex 或 Antigravity 訂閱。成員不會自己換成別的模型。

<img src=".github/readme/models.webp" alt="在對話裡選擇供應商：訂閱帳號和 API 金鑰" width="100%">

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🎙️ 到處都能聽寫

按下按鍵、開口說話，整理好的文字就出現在游標所在的位置。贅字會去掉，你的人名和用語維持原本的寫法。

<img src=".github/readme/dictation.webp" alt="聽寫總覽和快捷鍵" width="100%">

</td>
<td width="50%" valign="top">

### ⏰ 例行任務與訊息平台

成員會按排程或在事情發生時執行任務，你也能從 Telegram、Slack 和 Discord 找到它們。

<img src=".github/readme/routines.webp" alt="行事曆裡一週的例行任務" width="100%">

</td>
</tr>
</table>

### 🙋 多常先問你，由你選

**手動**：每次變更前都會先問你。**自動**：一般操作直接做，有風險時才問你。**計畫**：動手前先給你看計畫，同意後才做。**全部允許**：除了安全規則設為「先問我」的事，不會停下來問你。

## 安裝

### Windows

從[最新版本](https://github.com/Jheng-Kai/Raphael/releases/latest)下載 `Raphael-<version>-windows-x64-setup.exe` 並執行。它只安裝給目前的使用者，不需要系統管理員權限。

- Windows 10 或 11，x64。
- 至少一個模型：ChatGPT 帳號、[OpenRouter](https://openrouter.ai) 金鑰，或已登入的 Claude Code、Codex 或 Antigravity CLI。
- [Docker Desktop](https://www.docker.com/products/docker-desktop/)：只有要讓成員使用自己的電腦時才需要。

安裝程式沒有程式碼簽章，Windows SmartScreen 可能會警告發行者不明。

### macOS

從[最新版本](https://github.com/Jheng-Kai/Raphael/releases/latest)下載 `Raphael-<version>-macos-arm64.dmg`，打開後把 Raphael 拖進「應用程式」。

- macOS 13 或更新版本，Apple 晶片。
- 第一次使用時，macOS 會詢問**麥克風**（聽寫）和**輔助使用**（聽寫按鍵，以及貼到其他應用程式）的權限；成員操作你的桌面時，還會詢問**輸入監控**。沒有這些權限，Raphael 一樣能用；需要權限的功能，在你到「系統設定 › 隱私權與安全性」允許之後就會開始運作。
- 聽寫按鍵是**右 Option**（Windows 上是右 Alt）：按住或點一下，在設定裡選擇。
- 沒有 Apple Developer ID 的版本沒有經過公證：第一次請從「系統設定 › 隱私權與安全性 › 強制打開」開啟。
- Raphael 錄音時會暫停「音樂」、Spotify、TV 和 VLC。macOS 15.4 與之後的版本不允許應用程式暫停其他播放器（瀏覽器裡的影片會繼續播放）。

## 從原始碼建置

需求：[Node.js](https://nodejs.org) 22.12 以上、[Rust](https://rustup.rs) 1.98、[uv](https://docs.astral.sh/uv/)，以及 MSVC C++ 建置工具（Windows）或 Xcode 與其命令列工具（macOS）。

```powershell
git clone https://github.com/Jheng-Kai/Raphael.git
cd Raphael\core
uv sync --locked --dev
cd ..\app
npm ci
npm run tauri -- dev
```

在 macOS 上，同樣的步驟在「終端機」裡執行（`cd Raphael/core`、`cd ../app`）。開發版從終端機啟動，所以 macOS 會以終端機應用程式的名義詢問麥克風和輔助使用的權限。

開發版把資料放在 `Raphael Dev` 資料夾，和安裝版分開。設定 `RAPHAEL_DATA_DIR` 可以改用別的資料夾。

打包 macOS 應用程式、執行檢查和發佈流程的說明，在[英文版 README](README.md#build-from-source)。

## 專案結構

```text
app/src         介面（TypeScript）      視窗、設定、浮動視窗
app/src-tauri   外殼（Rust、Tauri 2）   快捷鍵、貼上、系統匣、視窗（src/macos：macOS 的部分）
core            核心（Python）          成員、記憶、語音、工具
```

介面透過 Tauri 指令和外殼溝通，外殼透過 stdio 上的 JSON-RPC 和核心溝通。

## 參與貢獻

環境設定、檢查和 pull request 的做法在 [CONTRIBUTING.md](CONTRIBUTING.md)（英文）。安全漏洞請依 [SECURITY.md](SECURITY.md) 的說明私下回報。

## 聲明

Raphael 是獨立的同人專案，與啟發其名稱或外觀的任何作品的作者或權利人沒有關聯，也沒有獲得他們的認可或贊助，並且不含任何官方素材。所有名稱與角色皆屬於各自的權利人。

## 授權

Raphael 以 [MIT 授權](LICENSE)釋出。第三方授權條款在 [core/packaging/licenses](core/packaging/licenses)。
